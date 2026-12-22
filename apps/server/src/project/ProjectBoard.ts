/**
 * A Kanban board of the user's own notes about work to prompt next. Cards belong to a project and
 * never touch its threads, branches or worktrees. Pictures are files in the attachment store.
 */
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  ProjectBoardCardId,
  ProjectBoardCardNotFoundError,
  ProjectBoardProjectNotFoundError,
  ProjectBoardStorageError,
  type ProjectBoardAddPictureInput,
  type ProjectBoardCard,
  type ProjectBoardCardList,
  type ProjectBoardChanged,
  type ProjectBoardCreateCardInput,
  type ProjectBoardDeleteCardInput,
  type ProjectBoardError,
  type ProjectBoardMoveCardInput,
  type ProjectBoardRemovePictureInput,
  type ProjectBoardUpdateCardInput,
  type ProjectId,
} from "@t3tools/contracts";

import { deletePendingAttachment } from "../assets/AttachmentUpload.ts";
import { resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import {
  AttachmentClaimError,
  attachmentIsPendingUpload,
  claimPendingAttachments,
  releaseClaimedAttachments,
} from "../orchestration-v2/AttachmentClaims.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectBoardCards from "../persistence/ProjectBoardCards.ts";
import * as DocumentText from "../provider/DocumentText.ts";

export class ProjectBoard extends Context.Service<
  ProjectBoard,
  {
    readonly listCards: Effect.Effect<typeof ProjectBoardCardList.Type, ProjectBoardError>;
    readonly createCard: (
      input: ProjectBoardCreateCardInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    readonly updateCard: (
      input: ProjectBoardUpdateCardInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    readonly moveCard: (
      input: ProjectBoardMoveCardInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    readonly deleteCard: (
      input: ProjectBoardDeleteCardInput,
    ) => Effect.Effect<void, ProjectBoardError>;
    readonly addPicture: (
      input: ProjectBoardAddPictureInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    readonly removePicture: (
      input: ProjectBoardRemovePictureInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    readonly subscribeChanges: Stream.Stream<typeof ProjectBoardChanged.Type>;
  }
>()("t3/project/ProjectBoard") {}

/**
 * The card ID prefix of a project: up to four initials of its title's words (split on separators
 * and camelCase), else its first two letters, else `PB`.
 */
export function defaultCardPrefix(projectTitle: string): string {
  const initials = projectTitle
    .split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/)
    .map((word) => word.charAt(0))
    .join("")
    .slice(0, 4);
  const prefix =
    initials.length >= 2 ? initials : projectTitle.replace(/[^A-Za-z0-9]/g, "").slice(0, 2);
  return prefix.toUpperCase() || "PB";
}

const make = Effect.gen(function* () {
  const cards = yield* ProjectBoardCards.ProjectBoardCardsRepository;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const attachmentContext = yield* Effect.context<
    ServerConfig.ServerConfig | FileSystem.FileSystem | DocumentText.DocumentText
  >();

  // A failed backfill must not take the whole server down; it is retried at the next start.
  yield* Effect.gen(function* () {
    const missing = yield* cards.listWithoutRef;
    if (missing.length === 0) return;
    const rows = yield* projects.list({ includeDeleted: true });
    const titles = new Map(rows.map((row) => [row.projectId, row.title]));
    for (const { id: cardId, projectId } of missing) {
      const defaultPrefix = defaultCardPrefix(titles.get(projectId) ?? "");
      yield* cards.assignRef({ cardId, projectId, defaultPrefix });
    }
  }).pipe(
    Effect.catchCause((cause) => Effect.logError("Could not assign project board card IDs", cause)),
  );

  const storageError = (operation: string) => (cause: unknown) =>
    new ProjectBoardStorageError({ operation, cause });

  const revision = yield* SubscriptionRef.make(0);
  /** Tells subscribers the board changed, whatever the write's outcome. */
  const notifying = Effect.ensuring(SubscriptionRef.update(revision, (value) => value + 1));

  const requireProject = Effect.fn("ProjectBoard.requireProject")(function* (projectId: ProjectId) {
    const project = yield* projects
      .get(projectId)
      .pipe(Effect.mapError(storageError("ProjectBoard.requireProject")));
    if (Option.isNone(project)) {
      return yield* new ProjectBoardProjectNotFoundError({ projectId });
    }
    return project.value;
  });

  const removePictureFile = Effect.fn("ProjectBoard.removePictureFile")(function* (id: string) {
    const path = resolveAttachmentPathById({ attachmentsDir, attachmentId: id });
    if (path === null) return;
    yield* fileSystem
      .remove(path, { force: true })
      .pipe(
        Effect.catch((cause) =>
          Effect.logError("Could not delete a board picture's file", { path, cause }),
        ),
      );
  });

  const createCard: ProjectBoard["Service"]["createCard"] = Effect.fn("ProjectBoard.createCard")(
    function* (input) {
      const project = yield* requireProject(input.projectId);
      return yield* cards
        .insert({
          id: ProjectBoardCardId.make(yield* random.uuidV4()),
          projectId: input.projectId,
          defaultPrefix: defaultCardPrefix(project.title ?? ""),
          column: input.column,
          title: input.title,
          notes: input.notes ?? "",
          createdAt: DateTime.formatIso(yield* DateTime.now),
        })
        .pipe(Effect.mapError(storageError("ProjectBoard.createCard")));
    },
    notifying,
  );

  const updateCard: ProjectBoard["Service"]["updateCard"] = Effect.fn("ProjectBoard.updateCard")(
    function* (input) {
      if (input.projectId !== undefined) yield* requireProject(input.projectId);
      const updated = yield* cards
        .update({ ...input, updatedAt: DateTime.formatIso(yield* DateTime.now) })
        .pipe(Effect.mapError(storageError("ProjectBoard.updateCard")));
      if (Option.isNone(updated)) {
        return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
      }
      return updated.value;
    },
    notifying,
  );

  const moveCard: ProjectBoard["Service"]["moveCard"] = Effect.fn("ProjectBoard.moveCard")(
    function* (input) {
      const moved = yield* cards
        .move({ ...input, updatedAt: DateTime.formatIso(yield* DateTime.now) })
        .pipe(Effect.mapError(storageError("ProjectBoard.moveCard")));
      if (Option.isNone(moved)) {
        return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
      }
      return moved.value;
    },
    notifying,
  );

  const deleteCard: ProjectBoard["Service"]["deleteCard"] = Effect.fn("ProjectBoard.deleteCard")(
    function* (input) {
      const deleted = yield* cards
        .delete(input.cardId)
        .pipe(Effect.mapError(storageError("ProjectBoard.deleteCard")));
      if (Option.isNone(deleted)) {
        return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
      }
      yield* Effect.forEach(deleted.value.pictures, ({ id }) => removePictureFile(id));
    },
    Effect.uninterruptible,
    notifying,
  );

  const addPicture: ProjectBoard["Service"]["addPicture"] = Effect.fn("ProjectBoard.addPicture")(
    function* ({ cardId, picture }) {
      if (!attachmentIsPendingUpload(picture)) {
        return yield* storageError("ProjectBoard.addPicture")(
          new AttachmentClaimError({ message: "The picture is not a finished upload." }),
        );
      }
      // Under the card's own ID prefix no thread deletion or stale-upload sweep reaches the file.
      const claim = yield* claimPendingAttachments({
        threadId: `board-${cardId}`,
        attachments: [picture],
      }).pipe(Effect.mapError(storageError("ProjectBoard.addPicture")));
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      const card = yield* cards
        .addPicture({ cardId, picture: { ...picture, id: claim.attachments[0]!.id }, createdAt })
        .pipe(
          Effect.mapError(storageError("ProjectBoard.addPicture")),
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(new ProjectBoardCardNotFoundError({ cardId })),
              onSome: Effect.succeed,
            }),
          ),
          Effect.onError(() => releaseClaimedAttachments(claim.claimedPaths)),
        );
      yield* deletePendingAttachment(picture.id);
      return card;
    },
    Effect.uninterruptible,
    Effect.provide(attachmentContext),
    notifying,
  );

  const removePicture: ProjectBoard["Service"]["removePicture"] = Effect.fn(
    "ProjectBoard.removePicture",
  )(
    function* (input) {
      const { removed, card } = yield* cards
        .removePicture(input)
        .pipe(Effect.mapError(storageError("ProjectBoard.removePicture")));
      if (removed) yield* removePictureFile(input.pictureId);
      if (Option.isNone(card)) {
        return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
      }
      return card.value;
    },
    Effect.uninterruptible,
    notifying,
  );

  return ProjectBoard.of({
    listCards: cards.list.pipe(
      Effect.map((list) => ({ cards: list })),
      Effect.mapError(storageError("ProjectBoard.listCards")),
      Effect.withSpan("ProjectBoard.listCards"),
    ),
    createCard,
    updateCard,
    moveCard,
    deleteCard,
    addPicture,
    removePicture,
    subscribeChanges: SubscriptionRef.changes(revision).pipe(
      Stream.map((value) => ({ revision: value })),
    ),
  });
});

export const layer = Layer.effect(ProjectBoard, make);
