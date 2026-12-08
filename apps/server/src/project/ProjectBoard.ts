/**
 * A per-project Kanban board of the user's own notes about pending work: fixed columns, cards with
 * a title, optional notes, and an optional link to one of the project's threads.
 */
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  applyProjectBoardChecklistEdit,
  ProjectBoardCardId,
  ProjectBoardCardNotDoneError,
  ProjectBoardChecklistItemId,
  ProjectBoardCardNotFoundError,
  ProjectBoardInvalidMoveError,
  ProjectBoardProjectNotFoundError,
  ProjectBoardStorageError,
  ProjectBoardThreadNotInProjectError,
  type ProjectBoardCard,
  type ProjectBoardCardList,
  type ProjectBoardCreateCardInput,
  type ProjectBoardDeleteCardInput,
  type ProjectBoardEditChecklistInput,
  type ProjectBoardError,
  type ProjectBoardLinkStartedThreadInput,
  type ProjectBoardListCardsInput,
  type ProjectBoardMoveCardInput,
  type ProjectBoardMoveCardToProjectInput,
  type ProjectBoardOpenCardCounts,
  type ProjectBoardSetArchivedInput,
  type ProjectBoardUpdateCardInput,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectBoardCards from "../persistence/ProjectBoardCards.ts";

export class ProjectBoard extends Context.Service<
  ProjectBoard,
  {
    readonly listCards: (
      input: ProjectBoardListCardsInput,
    ) => Effect.Effect<ProjectBoardCardList, ProjectBoardError>;
    readonly listAllCards: () => Effect.Effect<ProjectBoardCardList, ProjectBoardError>;
    readonly openCardCounts: () => Effect.Effect<ProjectBoardOpenCardCounts, ProjectBoardError>;
    readonly createCard: (
      input: ProjectBoardCreateCardInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    readonly updateCard: (
      input: ProjectBoardUpdateCardInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    readonly moveCard: (
      input: ProjectBoardMoveCardInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    readonly moveCardToProject: (
      input: ProjectBoardMoveCardToProjectInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    /** Links a thread just started from the card and moves the card to the bottom of Doing. */
    readonly linkStartedThread: (
      input: ProjectBoardLinkStartedThreadInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    readonly deleteCard: (
      input: ProjectBoardDeleteCardInput,
    ) => Effect.Effect<void, ProjectBoardError>;
    /** Applies one checklist change without touching the card's other fields. */
    readonly editChecklist: (
      input: ProjectBoardEditChecklistInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    /** Archives a Done card, or restores an archived card by clearing `archivedAt` and re-stamping `doneAt`. */
    readonly setArchived: (
      input: ProjectBoardSetArchivedInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
  }
>()("t3/project/ProjectBoard") {}

function normalizeLabels(labels: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of labels) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

const make = Effect.gen(function* () {
  const cards = yield* ProjectBoardCards.ProjectBoardCardsRepository;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const projection = yield* ProjectionStore.ProjectionStoreV2;
  const random = yield* SecureRandom.SecureRandom;

  const storageError = (operation: string) => (cause: unknown) =>
    new ProjectBoardStorageError({ operation, cause });

  const requireProject = Effect.fn("ProjectBoard.requireProject")(function* (projectId: ProjectId) {
    const project = yield* projects
      .get(projectId)
      .pipe(Effect.mapError(storageError("ProjectBoard.requireProject")));
    if (Option.isNone(project)) {
      return yield* new ProjectBoardProjectNotFoundError({ projectId });
    }
  });

  const requireThreadInProject = Effect.fn("ProjectBoard.requireThreadInProject")(function* (
    projectId: ProjectId,
    threadId: ThreadId,
  ) {
    const thread = yield* projection
      .getThreadShell(threadId)
      .pipe(Effect.mapError(storageError("ProjectBoard.requireThreadInProject")));
    if (thread === null || thread.projectId !== projectId) {
      return yield* new ProjectBoardThreadNotInProjectError({ projectId, threadId });
    }
  });

  const requireCard = Effect.fn("ProjectBoard.requireCard")(function* (cardId: ProjectBoardCardId) {
    const existing = yield* cards
      .get(cardId)
      .pipe(Effect.mapError(storageError("ProjectBoard.requireCard")));
    if (Option.isNone(existing)) {
      return yield* new ProjectBoardCardNotFoundError({ cardId });
    }
    return existing.value;
  });

  const listCards: ProjectBoard["Service"]["listCards"] = Effect.fn("ProjectBoard.listCards")(
    function* (input) {
      yield* requireProject(input.projectId);
      const list = yield* cards
        .listByProject(input.projectId)
        .pipe(Effect.mapError(storageError("ProjectBoard.listCards")));
      return { cards: list };
    },
  );

  const listAllCards: ProjectBoard["Service"]["listAllCards"] = Effect.fn(
    "ProjectBoard.listAllCards",
  )(function* () {
    const list = yield* cards
      .listAll()
      .pipe(Effect.mapError(storageError("ProjectBoard.listAllCards")));
    return { cards: list };
  });

  const openCardCounts: ProjectBoard["Service"]["openCardCounts"] = Effect.fn(
    "ProjectBoard.openCardCounts",
  )(function* () {
    const counts = yield* cards
      .openCardCounts()
      .pipe(Effect.mapError(storageError("ProjectBoard.openCardCounts")));
    return { counts };
  });

  const createCard: ProjectBoard["Service"]["createCard"] = Effect.fn("ProjectBoard.createCard")(
    function* (input) {
      yield* requireProject(input.projectId);
      const threadId = input.threadId ?? null;
      if (threadId !== null) yield* requireThreadInProject(input.projectId, threadId);
      const notes = input.notes?.trim() ? input.notes : null;
      const prompt = input.prompt?.trim() ? input.prompt : null;
      const priority = input.priority ?? "none";
      const labels = normalizeLabels(input.labels ?? []);
      const checklist = yield* Effect.forEach(input.checklist ?? [], (item) =>
        random
          .uuidV4()
          .pipe(
            Effect.map((itemId) => ({ ...item, id: ProjectBoardChecklistItemId.make(itemId) })),
          ),
      );
      const id = ProjectBoardCardId.make(yield* random.uuidV4());
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      return yield* cards
        .insert({
          id,
          projectId: input.projectId,
          column: input.column,
          title: input.title,
          notes,
          prompt,
          threadId,
          priority,
          labels,
          checklist,
          createdAt,
        })
        .pipe(Effect.mapError(storageError("ProjectBoard.createCard")));
    },
  );

  const updateCard: ProjectBoard["Service"]["updateCard"] = Effect.fn("ProjectBoard.updateCard")(
    function* (input) {
      const existing = yield* requireCard(input.cardId);
      if (input.threadId !== undefined && input.threadId !== null) {
        yield* requireThreadInProject(existing.projectId, input.threadId);
      }
      const title = input.title ?? existing.title;
      const notes =
        input.notes === undefined ? existing.notes : input.notes?.trim() ? input.notes : null;
      const prompt =
        input.prompt === undefined ? existing.prompt : input.prompt?.trim() ? input.prompt : null;
      const threadId = input.threadId === undefined ? existing.threadId : input.threadId;
      const priority = input.priority ?? existing.priority;
      const labels = input.labels === undefined ? existing.labels : normalizeLabels(input.labels);
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      const threadLinkedAt =
        threadId === null
          ? null
          : threadId === existing.threadId
            ? existing.threadLinkedAt
            : updatedAt;
      const reviewedAt =
        input.reviewed === undefined ? existing.reviewedAt : input.reviewed ? updatedAt : null;
      const updated = yield* cards
        .update({
          cardId: input.cardId,
          title,
          notes,
          prompt,
          threadId,
          threadLinkedAt,
          reviewedAt,
          priority,
          labels,
          updatedAt,
        })
        .pipe(Effect.mapError(storageError("ProjectBoard.updateCard")));
      if (Option.isNone(updated)) {
        return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
      }
      return updated.value;
    },
  );

  const moveCard: ProjectBoard["Service"]["moveCard"] = Effect.fn("ProjectBoard.moveCard")(
    function* (input) {
      const existing = yield* requireCard(input.cardId);
      const beforeCardId = input.beforeCardId ?? null;
      if (beforeCardId !== null) {
        const anchor = yield* cards
          .get(beforeCardId)
          .pipe(Effect.mapError(storageError("ProjectBoard.moveCard")));
        if (
          beforeCardId === input.cardId ||
          Option.isNone(anchor) ||
          anchor.value.projectId !== existing.projectId ||
          anchor.value.column !== input.column
        ) {
          return yield* new ProjectBoardInvalidMoveError({ cardId: input.cardId, beforeCardId });
        }
      }
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      const moved = yield* cards
        .move({
          cardId: input.cardId,
          projectId: existing.projectId,
          column: input.column,
          beforeCardId,
          updatedAt,
        })
        .pipe(Effect.mapError(storageError("ProjectBoard.moveCard")));
      if (Option.isNone(moved)) {
        return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
      }
      return moved.value;
    },
  );

  const moveCardToProject: ProjectBoard["Service"]["moveCardToProject"] = Effect.fn(
    "ProjectBoard.moveCardToProject",
  )(function* (input) {
    const existing = yield* requireCard(input.cardId);
    if (existing.projectId === input.projectId) return existing;
    yield* requireProject(input.projectId);
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const moved = yield* cards
      .moveToProject({ cardId: input.cardId, projectId: input.projectId, updatedAt })
      .pipe(Effect.mapError(storageError("ProjectBoard.moveCardToProject")));
    if (Option.isNone(moved)) {
      return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
    }
    return moved.value;
  });

  const linkStartedThread: ProjectBoard["Service"]["linkStartedThread"] = Effect.fn(
    "ProjectBoard.linkStartedThread",
  )(function* (input) {
    const existing = yield* requireCard(input.cardId);
    yield* requireThreadInProject(existing.projectId, input.threadId);
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const linked = yield* cards
      .linkStartedThread({ cardId: input.cardId, threadId: input.threadId, updatedAt })
      .pipe(Effect.mapError(storageError("ProjectBoard.linkStartedThread")));
    if (Option.isNone(linked)) {
      return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
    }
    return linked.value;
  });

  const deleteCard: ProjectBoard["Service"]["deleteCard"] = Effect.fn("ProjectBoard.deleteCard")(
    function* (input) {
      const deleted = yield* cards
        .delete(input.cardId)
        .pipe(Effect.mapError(storageError("ProjectBoard.deleteCard")));
      if (!deleted) {
        return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
      }
    },
  );

  const editChecklist: ProjectBoard["Service"]["editChecklist"] = Effect.fn(
    "ProjectBoard.editChecklist",
  )(function* (input) {
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const edited = yield* cards
      .editChecklist({
        cardId: input.cardId,
        edit: (checklist) => applyProjectBoardChecklistEdit(checklist, input.edit),
        updatedAt,
      })
      .pipe(Effect.mapError(storageError("ProjectBoard.editChecklist")));
    if (Option.isNone(edited)) {
      return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
    }
    return edited.value;
  });

  const setArchived: ProjectBoard["Service"]["setArchived"] = Effect.fn("ProjectBoard.setArchived")(
    function* (input) {
      const existing = yield* requireCard(input.cardId);
      if (input.archived && existing.column !== "done") {
        return yield* new ProjectBoardCardNotDoneError({
          cardId: input.cardId,
          column: existing.column,
        });
      }
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      const archivedAt = input.archived ? updatedAt : null;
      const doneAt = input.archived
        ? (existing.doneAt ?? updatedAt)
        : existing.column === "done"
          ? updatedAt
          : null;
      const updated = yield* cards
        .setArchived({ cardId: input.cardId, archivedAt, doneAt, updatedAt })
        .pipe(Effect.mapError(storageError("ProjectBoard.setArchived")));
      if (Option.isNone(updated)) {
        return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
      }
      return updated.value;
    },
  );

  return ProjectBoard.of({
    listCards,
    listAllCards,
    openCardCounts,
    createCard,
    updateCard,
    moveCard,
    moveCardToProject,
    linkStartedThread,
    deleteCard,
    editChecklist,
    setArchived,
  });
});

export const layer = Layer.effect(ProjectBoard, make);
