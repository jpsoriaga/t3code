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
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  applyProjectBoardChecklistEdit,
  CommandId,
  defaultProjectBoardCardPrefix,
  formatProjectBoardCardRef,
  isProjectBoardCardHoldingSlot,
  isProjectBoardCardReadyToReview,
  MessageId,
  openProjectBoardBlockers,
  PROJECT_BOARD_DEFAULT_CONCURRENCY_LIMIT,
  projectBoardBlockersCreateCycle,
  projectBoardThreadActivity,
  ProjectBoardActionError,
  ProjectBoardCardBlockedError,
  ProjectBoardCardId,
  ProjectBoardCardNotDoneError,
  ProjectBoardCardNotFoundError,
  ProjectBoardChecklistItemId,
  ProjectBoardDependencyCycleError,
  ProjectBoardInvalidBlockerError,
  ProjectBoardInvalidMoveError,
  ProjectBoardMergeError,
  ProjectBoardMilestoneId,
  ProjectBoardMilestoneNotFoundError,
  ProjectBoardMilestoneNotInProjectError,
  ProjectBoardProjectNotFoundError,
  ProjectBoardStorageError,
  ProjectBoardThreadNotInProjectError,
  ThreadId,
  type ProjectBoardCard,
  type ProjectBoardCardDiffStats,
  type ProjectBoardCardList,
  type ProjectBoardCardPrefix,
  type ProjectBoardChanged,
  type ProjectBoardCreateCardInput,
  type ProjectBoardCreateMilestoneInput,
  type ProjectBoardDeleteCardInput,
  type ProjectBoardDeleteMilestoneInput,
  type ProjectBoardEditChecklistInput,
  type ProjectBoardError,
  type ProjectBoardGetCardDiffStatsInput,
  type ProjectBoardListCardsInput,
  type ProjectBoardMergeCardInput,
  type ProjectBoardMergeCardResult,
  type ProjectBoardMilestone,
  type ProjectBoardMoveCardInput,
  type ProjectBoardMoveCardToProjectInput,
  type ProjectBoardMoveMilestoneInput,
  type ProjectBoardOpenCardCounts,
  type ProjectBoardProjectSettings,
  type ProjectBoardProjectSettingsList,
  type ProjectBoardQueueCardsInput,
  type ProjectBoardRemoveCardWorktreeInput,
  type ProjectBoardRenameMilestoneInput,
  type ProjectBoardRetryCardInput,
  type ProjectBoardSendBackCardInput,
  type ProjectBoardSetArchivedInput,
  type ProjectBoardSetCardPrefixInput,
  type ProjectBoardSetConcurrencyLimitInput,
  type ProjectBoardStartCardInput,
  type ProjectBoardUnqueueCardInput,
  type ProjectBoardUpdateCardInput,
  type ProjectId,
} from "@t3tools/contracts";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectBoardCards from "../persistence/ProjectBoardCards.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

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
    readonly listProjectSettings: () => Effect.Effect<
      ProjectBoardProjectSettingsList,
      ProjectBoardError
    >;
    readonly setCardPrefix: (
      input: ProjectBoardSetCardPrefixInput,
    ) => Effect.Effect<ProjectBoardProjectSettings, ProjectBoardError>;
    readonly createMilestone: (
      input: ProjectBoardCreateMilestoneInput,
    ) => Effect.Effect<ProjectBoardMilestone, ProjectBoardError>;
    readonly renameMilestone: (
      input: ProjectBoardRenameMilestoneInput,
    ) => Effect.Effect<ProjectBoardMilestone, ProjectBoardError>;
    readonly moveMilestone: (
      input: ProjectBoardMoveMilestoneInput,
    ) => Effect.Effect<ProjectBoardMilestone, ProjectBoardError>;
    readonly deleteMilestone: (
      input: ProjectBoardDeleteMilestoneInput,
    ) => Effect.Effect<void, ProjectBoardError>;
    /** Asks the server to start the card's agent; `ProjectBoardFactory` does the launch. */
    readonly startCard: (
      input: ProjectBoardStartCardInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    readonly getCardDiffStats: (
      input: ProjectBoardGetCardDiffStatsInput,
    ) => Effect.Effect<ProjectBoardCardDiffStats | null, ProjectBoardError>;
    readonly mergeCard: (
      input: ProjectBoardMergeCardInput,
    ) => Effect.Effect<ProjectBoardMergeCardResult, ProjectBoardError>;
    readonly removeCardWorktree: (
      input: ProjectBoardRemoveCardWorktreeInput,
    ) => Effect.Effect<void, ProjectBoardError>;
    readonly sendBackCard: (
      input: ProjectBoardSendBackCardInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    readonly retryCard: (
      input: ProjectBoardRetryCardInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    readonly queueCards: (
      input: ProjectBoardQueueCardsInput,
    ) => Effect.Effect<ProjectBoardCardList, ProjectBoardError>;
    readonly unqueueCard: (
      input: ProjectBoardUnqueueCardInput,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardError>;
    readonly setConcurrencyLimit: (
      input: ProjectBoardSetConcurrencyLimitInput,
    ) => Effect.Effect<ProjectBoardProjectSettings, ProjectBoardError>;
    /** Emits the current revision, then a new one after every change to any board. */
    readonly subscribeChanges: Stream.Stream<ProjectBoardChanged>;
    /** Stores the worktree branch a pending launch chose. None once the card no longer waits on it. */
    readonly recordLaunchBranch: (input: {
      readonly cardId: ProjectBoardCardId;
      readonly threadId: ThreadId;
      readonly branch: string;
      readonly baseBranch: string;
    }) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardError>;
    /** Ends a pending launch, as failed when `error` is set. */
    readonly finishLaunch: (input: {
      readonly cardId: ProjectBoardCardId;
      readonly threadId: ThreadId;
      readonly error: string | null;
    }) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardError>;
    /** Moves a card whose agent finished to the bottom of Review, if it still waits in Building. */
    readonly moveFinishedToReview: (input: {
      readonly cardId: ProjectBoardCardId;
      readonly threadId: ThreadId;
    }) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardError>;
  }
>()("t3/project/ProjectBoard") {}

/** A started card's thread id; the attempt changes only when a card without a thread starts again. */
const startedThreadId = (cardId: ProjectBoardCardId) => (attempt: number) =>
  ThreadId.make(`project-board:${cardId}:${attempt}`);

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

/**
 * Moves cards from the old three-column board's Doing into Building, or into Review when their
 * linked thread already finished work the user has not reviewed. Runs at every server start and
 * does nothing once no Doing card is left; the column rewrite is one transaction.
 */
const migrateLegacyDoingColumn = Effect.fn("ProjectBoard.migrateLegacyDoingColumn")(function* (
  cards: ProjectBoardCards.ProjectBoardCardsRepository["Service"],
  projection: ProjectionStore.ProjectionStoreV2["Service"],
) {
  const legacy = yield* cards.listLegacyDoingCards();
  if (legacy.length === 0) return;
  const reviewCardIds: ProjectBoardCardId[] = [];
  for (const card of legacy) {
    if (card.threadId === null) continue;
    // A thread that cannot be read is not known to be finished, so its card goes to Building.
    const shell = yield* projection
      .getThreadShell(card.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    const ready = isProjectBoardCardReadyToReview(
      card,
      shell === null
        ? null
        : {
            latestRunCompletedAt:
              shell.latestRunCompletedAt == null
                ? null
                : DateTime.formatIso(shell.latestRunCompletedAt),
            running: shell.activeRunId !== null,
          },
    );
    if (ready) reviewCardIds.push(card.id);
  }
  const moved = yield* cards.migrateLegacyDoingCards(reviewCardIds);
  yield* Effect.logInfo("Moved project board cards out of the old Doing column", {
    moved,
    toReview: reviewCardIds.length,
  });
});

/**
 * Assigns sequential card refs (`PREFIX-N`) to cards created before card IDs existed, in creation
 * order per project. Runs at server start and does nothing once every card has a ref.
 */
const backfillCardRefs = Effect.fn("ProjectBoard.backfillCardRefs")(function* (
  cards: ProjectBoardCards.ProjectBoardCardsRepository["Service"],
  projects: ProjectStore.ProjectStoreV2["Service"],
) {
  if (!(yield* cards.hasCardsMissingRef())) return;
  const rows = yield* projects.list({ includeDeleted: true }).pipe(Effect.orElseSucceed(() => []));
  const defaultPrefixByProject = new Map<ProjectId, ProjectBoardCardPrefix>();
  for (const row of rows) {
    defaultPrefixByProject.set(row.projectId, defaultProjectBoardCardPrefix(row.title));
  }
  const backfilled = yield* cards.backfillCardRefs(defaultPrefixByProject);
  if (backfilled > 0) {
    yield* Effect.logInfo("Backfilled project board card refs", { backfilled });
  }
});

const make = Effect.gen(function* () {
  const cards = yield* ProjectBoardCards.ProjectBoardCardsRepository;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const projection = yield* ProjectionStore.ProjectionStoreV2;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const threadManagement = yield* ThreadManagement.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  // A failed migration must not take the whole server down; it is retried at the next start.
  yield* migrateLegacyDoingColumn(cards, projection).pipe(
    Effect.catchCause((cause) =>
      Effect.logError("Could not move project board cards out of the old Doing column", cause),
    ),
  );
  yield* backfillCardRefs(cards, projects).pipe(
    Effect.catchCause((cause) =>
      Effect.logError("Could not backfill project board card refs", cause),
    ),
  );

  const storageError = (operation: string) => (cause: unknown) =>
    new ProjectBoardStorageError({ operation, cause });

  const revision = yield* SubscriptionRef.make(0);
  const notifyChanged = SubscriptionRef.update(revision, (value) => value + 1);
  /** Runs a mutation and tells subscribers the boards changed, whatever its outcome. */
  const notifying = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.ensuring(effect, notifyChanged);

  const requireProject = Effect.fn("ProjectBoard.requireProject")(function* (projectId: ProjectId) {
    const project = yield* projects
      .get(projectId)
      .pipe(Effect.mapError(storageError("ProjectBoard.requireProject")));
    if (Option.isNone(project)) {
      return yield* new ProjectBoardProjectNotFoundError({ projectId });
    }
    return project.value;
  });

  const requireMilestoneInProject = Effect.fn("ProjectBoard.requireMilestoneInProject")(function* (
    projectId: ProjectId,
    milestoneId: ProjectBoardMilestoneId,
  ) {
    const milestone = yield* cards
      .getMilestone(milestoneId)
      .pipe(Effect.mapError(storageError("ProjectBoard.requireMilestoneInProject")));
    if (Option.isNone(milestone) || milestone.value.projectId !== projectId) {
      return yield* new ProjectBoardMilestoneNotInProjectError({ projectId, milestoneId });
    }
    return milestone.value;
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
      const project = yield* requireProject(input.projectId);
      const threadId = input.threadId ?? null;
      if (threadId !== null) yield* requireThreadInProject(input.projectId, threadId);
      const milestoneId = input.milestoneId ?? null;
      if (milestoneId !== null) yield* requireMilestoneInProject(input.projectId, milestoneId);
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
          defaultPrefix: defaultProjectBoardCardPrefix(project.title ?? ""),
          column: input.column,
          title: input.title,
          notes,
          prompt,
          threadId,
          priority,
          labels,
          checklist,
          milestoneId,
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
      if (input.milestoneId !== undefined && input.milestoneId !== null) {
        yield* requireMilestoneInProject(existing.projectId, input.milestoneId);
      }
      let nextBlockedBy: ReadonlyArray<ProjectBoardCardId> | undefined;
      if (input.blockedBy !== undefined) {
        const deduped: ProjectBoardCardId[] = [];
        const seen = new Set<ProjectBoardCardId>();
        for (const blockerId of input.blockedBy) {
          if (!seen.has(blockerId)) {
            seen.add(blockerId);
            deduped.push(blockerId);
          }
        }
        const projectCards = yield* cards
          .listByProject(existing.projectId)
          .pipe(Effect.mapError(storageError("ProjectBoard.updateCard")));
        const projectCardIds = new Set(projectCards.map((card) => card.id));
        for (const blockerCardId of deduped) {
          if (blockerCardId === existing.id || !projectCardIds.has(blockerCardId)) {
            return yield* new ProjectBoardInvalidBlockerError({
              cardId: existing.id,
              blockerCardId,
            });
          }
        }
        for (const blockerCardId of deduped) {
          if (projectBoardBlockersCreateCycle(projectCards, existing.id, [blockerCardId])) {
            return yield* new ProjectBoardDependencyCycleError({
              cardId: existing.id,
              blockerCardId,
            });
          }
        }
        nextBlockedBy = deduped;
      }
      const title = input.title ?? existing.title;
      const notes =
        input.notes === undefined ? existing.notes : input.notes?.trim() ? input.notes : null;
      const prompt =
        input.prompt === undefined ? existing.prompt : input.prompt?.trim() ? input.prompt : null;
      const threadId = input.threadId === undefined ? existing.threadId : input.threadId;
      const priority = input.priority ?? existing.priority;
      const labels = input.labels === undefined ? existing.labels : normalizeLabels(input.labels);
      const milestoneId =
        input.milestoneId === undefined ? existing.milestoneId : input.milestoneId;
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      const threadLinkedAt =
        threadId === null
          ? null
          : threadId === existing.threadId
            ? existing.threadLinkedAt
            : updatedAt;
      const reviewedAt =
        input.reviewed === undefined ? existing.reviewedAt : input.reviewed ? updatedAt : null;
      const clearLaunch = threadId !== existing.threadId;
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
          milestoneId,
          ...(nextBlockedBy !== undefined ? { blockedBy: nextBlockedBy } : {}),
          clearLaunch,
          updatedAt,
        })
        .pipe(Effect.mapError(storageError("ProjectBoard.updateCard")));
      if (Option.isNone(updated)) {
        return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
      }
      return updated.value;
    },
  );

  const requireUnblocked = Effect.fn("ProjectBoard.requireUnblocked")(function* (
    card: ProjectBoardCard,
  ) {
    if (card.blockedBy.length === 0) return;
    const projectCards = yield* cards
      .listByProject(card.projectId)
      .pipe(Effect.mapError(storageError("ProjectBoard.requireUnblocked")));
    const cardsById = new Map(projectCards.map((candidate) => [candidate.id, candidate]));
    const openBlockers = openProjectBoardBlockers(card, cardsById);
    if (openBlockers.length > 0) {
      return yield* new ProjectBoardCardBlockedError({
        cardId: card.id,
        blockerCardIds: openBlockers.map((blocker) => blocker.id),
      });
    }
  });

  /** Whether the project runs fewer agents than its concurrency limit, not counting `cardId`. */
  const hasFreeSlot = Effect.fn("ProjectBoard.hasFreeSlot")(function* (
    projectId: ProjectId,
    cardId: ProjectBoardCardId,
  ) {
    const [projectCards, storedSettings] = yield* Effect.all([
      cards.listByProject(projectId),
      cards.listProjectSettings(),
    ]).pipe(Effect.mapError(storageError("ProjectBoard.hasFreeSlot")));
    const limit =
      storedSettings.find((row) => row.projectId === projectId)?.concurrencyLimit ??
      PROJECT_BOARD_DEFAULT_CONCURRENCY_LIMIT;
    let running = 0;
    for (const card of projectCards) {
      if (card.id === cardId || card.column !== "building" || card.threadId === null) continue;
      const shell = yield* projection
        .getThreadShell(card.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      const thread = shell === null ? null : projectBoardThreadActivity(shell);
      if (isProjectBoardCardHoldingSlot(card, thread)) running += 1;
    }
    return running < limit;
  });

  const enqueueCard = Effect.fn("ProjectBoard.enqueueCard")(function* (cardId: ProjectBoardCardId) {
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const queued = yield* cards
      .enqueueCard({ cardId, updatedAt })
      .pipe(Effect.mapError(storageError("ProjectBoard.enqueueCard")));
    if (Option.isNone(queued)) return yield* new ProjectBoardCardNotFoundError({ cardId });
    return queued.value;
  });

  const moveCard: ProjectBoard["Service"]["moveCard"] = Effect.fn("ProjectBoard.moveCard")(
    function* (input) {
      const existing = yield* requireCard(input.cardId);
      if (input.milestoneId !== undefined && input.milestoneId !== null) {
        yield* requireMilestoneInProject(existing.projectId, input.milestoneId);
      }
      if (input.column === "building") yield* requireUnblocked(existing);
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
      const move = {
        cardId: input.cardId,
        projectId: existing.projectId,
        column: input.column,
        beforeCardId,
        ...(input.milestoneId !== undefined ? { milestoneId: input.milestoneId } : {}),
        updatedAt,
      };
      // Dragging a card without an agent into Building starts one, on every client.
      const starts =
        input.column === "building" && existing.column !== "building" && existing.threadId === null;
      // At the project's limit it waits in To do instead, at the end of the queue.
      if (starts && !(yield* hasFreeSlot(existing.projectId, existing.id))) {
        if (existing.column !== "todo") {
          yield* cards
            .move({ ...move, column: "todo", beforeCardId: null })
            .pipe(Effect.mapError(storageError("ProjectBoard.moveCard")));
        }
        return yield* enqueueCard(existing.id);
      }
      const moved = yield* (
        starts
          ? cards.moveAndStart({ ...move, threadIdForAttempt: startedThreadId(existing.id) })
          : cards.move(move)
      ).pipe(Effect.mapError(storageError("ProjectBoard.moveCard")));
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

  const listProjectSettings: ProjectBoard["Service"]["listProjectSettings"] = Effect.fn(
    "ProjectBoard.listProjectSettings",
  )(function* () {
    const [allProjects, storedSettings, allMilestones] = yield* Effect.all([
      projects.list().pipe(Effect.mapError(storageError("ProjectBoard.listProjectSettings"))),
      cards
        .listProjectSettings()
        .pipe(Effect.mapError(storageError("ProjectBoard.listProjectSettings"))),
      cards
        .listAllMilestones()
        .pipe(Effect.mapError(storageError("ProjectBoard.listProjectSettings"))),
    ]);
    const settingsByProject = new Map(storedSettings.map((row) => [row.projectId, row] as const));
    const milestonesByProject = new Map<ProjectId, ProjectBoardMilestone[]>();
    for (const milestone of allMilestones) {
      const list = milestonesByProject.get(milestone.projectId);
      if (list !== undefined) {
        list.push(milestone);
      } else {
        milestonesByProject.set(milestone.projectId, [milestone]);
      }
    }
    return {
      projects: allProjects.map((project) => {
        const stored = settingsByProject.get(project.projectId);
        return {
          projectId: project.projectId,
          cardPrefix: stored?.cardPrefix ?? defaultProjectBoardCardPrefix(project.title ?? ""),
          concurrencyLimit: stored?.concurrencyLimit ?? PROJECT_BOARD_DEFAULT_CONCURRENCY_LIMIT,
          milestones: milestonesByProject.get(project.projectId) ?? [],
        };
      }),
    };
  });

  const setCardPrefix: ProjectBoard["Service"]["setCardPrefix"] = Effect.fn(
    "ProjectBoard.setCardPrefix",
  )(function* (input) {
    yield* requireProject(input.projectId);
    const prefix = input.prefix.trim().toUpperCase();
    yield* cards
      .setCardPrefix({ projectId: input.projectId, prefix })
      .pipe(Effect.mapError(storageError("ProjectBoard.setCardPrefix")));
    const [storedSettings, milestones] = yield* Effect.all([
      cards.listProjectSettings().pipe(Effect.mapError(storageError("ProjectBoard.setCardPrefix"))),
      cards
        .listMilestonesByProject(input.projectId)
        .pipe(Effect.mapError(storageError("ProjectBoard.setCardPrefix"))),
    ]);
    const stored = storedSettings.find((row) => row.projectId === input.projectId);
    return {
      projectId: input.projectId,
      cardPrefix: prefix,
      concurrencyLimit: stored?.concurrencyLimit ?? PROJECT_BOARD_DEFAULT_CONCURRENCY_LIMIT,
      milestones,
    };
  });

  const setConcurrencyLimit: ProjectBoard["Service"]["setConcurrencyLimit"] = Effect.fn(
    "ProjectBoard.setConcurrencyLimit",
  )(function* (input) {
    const project = yield* requireProject(input.projectId);
    const defaultPrefix = defaultProjectBoardCardPrefix(project.title ?? "");
    yield* cards
      .setConcurrencyLimit({
        projectId: input.projectId,
        defaultPrefix,
        limit: input.limit,
      })
      .pipe(Effect.mapError(storageError("ProjectBoard.setConcurrencyLimit")));
    const [storedSettings, milestones] = yield* Effect.all([
      cards
        .listProjectSettings()
        .pipe(Effect.mapError(storageError("ProjectBoard.setConcurrencyLimit"))),
      cards
        .listMilestonesByProject(input.projectId)
        .pipe(Effect.mapError(storageError("ProjectBoard.setConcurrencyLimit"))),
    ]);
    const stored = storedSettings.find((row) => row.projectId === input.projectId);
    return {
      projectId: input.projectId,
      cardPrefix: stored?.cardPrefix ?? defaultPrefix,
      concurrencyLimit: stored?.concurrencyLimit ?? input.limit,
      milestones,
    };
  });

  const createMilestone: ProjectBoard["Service"]["createMilestone"] = Effect.fn(
    "ProjectBoard.createMilestone",
  )(function* (input) {
    yield* requireProject(input.projectId);
    const id = ProjectBoardMilestoneId.make(yield* random.uuidV4());
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    return yield* cards
      .createMilestone({
        id,
        projectId: input.projectId,
        name: input.name,
        createdAt,
      })
      .pipe(Effect.mapError(storageError("ProjectBoard.createMilestone")));
  });

  const renameMilestone: ProjectBoard["Service"]["renameMilestone"] = Effect.fn(
    "ProjectBoard.renameMilestone",
  )(function* (input) {
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const updated = yield* cards
      .renameMilestone({
        milestoneId: input.milestoneId,
        name: input.name,
        updatedAt,
      })
      .pipe(Effect.mapError(storageError("ProjectBoard.renameMilestone")));
    if (Option.isNone(updated)) {
      return yield* new ProjectBoardMilestoneNotFoundError({ milestoneId: input.milestoneId });
    }
    return updated.value;
  });

  const moveMilestone: ProjectBoard["Service"]["moveMilestone"] = Effect.fn(
    "ProjectBoard.moveMilestone",
  )(function* (input) {
    const existing = yield* cards
      .getMilestone(input.milestoneId)
      .pipe(Effect.mapError(storageError("ProjectBoard.moveMilestone")));
    if (Option.isNone(existing)) {
      return yield* new ProjectBoardMilestoneNotFoundError({ milestoneId: input.milestoneId });
    }
    if (input.beforeMilestoneId !== null) {
      if (input.beforeMilestoneId === input.milestoneId) {
        return existing.value;
      }
      yield* requireMilestoneInProject(existing.value.projectId, input.beforeMilestoneId);
    }
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const moved = yield* cards
      .moveMilestone({
        milestoneId: input.milestoneId,
        projectId: existing.value.projectId,
        beforeMilestoneId: input.beforeMilestoneId,
        updatedAt,
      })
      .pipe(Effect.mapError(storageError("ProjectBoard.moveMilestone")));
    if (Option.isNone(moved)) {
      return yield* new ProjectBoardMilestoneNotFoundError({ milestoneId: input.milestoneId });
    }
    return moved.value;
  });

  const deleteMilestone: ProjectBoard["Service"]["deleteMilestone"] = Effect.fn(
    "ProjectBoard.deleteMilestone",
  )(function* (input) {
    const deleted = yield* cards
      .deleteMilestone(input.milestoneId)
      .pipe(Effect.mapError(storageError("ProjectBoard.deleteMilestone")));
    if (!deleted) {
      return yield* new ProjectBoardMilestoneNotFoundError({ milestoneId: input.milestoneId });
    }
  });

  const startCard: ProjectBoard["Service"]["startCard"] = Effect.fn("ProjectBoard.startCard")(
    function* (input) {
      const existing = yield* requireCard(input.cardId);
      if (existing.threadId !== null && existing.launchState !== "failed") return existing;
      if (existing.threadId === null) yield* requireUnblocked(existing);
      if (!(yield* hasFreeSlot(existing.projectId, existing.id))) {
        return yield* enqueueCard(existing.id);
      }
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      const started = yield* cards
        .requestStart({
          cardId: input.cardId,
          threadIdForAttempt: startedThreadId(existing.id),
          updatedAt,
        })
        .pipe(Effect.mapError(storageError("ProjectBoard.startCard")));
      if (Option.isNone(started)) {
        return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
      }
      return started.value;
    },
  );

  const recordLaunchBranch: ProjectBoard["Service"]["recordLaunchBranch"] = Effect.fn(
    "ProjectBoard.recordLaunchBranch",
  )(function* (input) {
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    return yield* cards
      .recordLaunchBranch({ ...input, updatedAt })
      .pipe(Effect.mapError(storageError("ProjectBoard.recordLaunchBranch")));
  });

  const finishLaunch: ProjectBoard["Service"]["finishLaunch"] = Effect.fn(
    "ProjectBoard.finishLaunch",
  )(function* (input) {
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    return yield* cards
      .finishLaunch({ ...input, updatedAt })
      .pipe(Effect.mapError(storageError("ProjectBoard.finishLaunch")));
  });

  const moveFinishedToReview: ProjectBoard["Service"]["moveFinishedToReview"] = Effect.fn(
    "ProjectBoard.moveFinishedToReview",
  )(function* (input) {
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    return yield* cards
      .moveFinishedToReview({ ...input, updatedAt })
      .pipe(Effect.mapError(storageError("ProjectBoard.moveFinishedToReview")));
  });

  const getCardDiffStats: ProjectBoard["Service"]["getCardDiffStats"] = Effect.fn(
    "ProjectBoard.getCardDiffStats",
  )(function* (input) {
    const card = yield* requireCard(input.cardId);
    if (card.branch === null || card.baseBranch === null || card.threadId === null) {
      return null;
    }
    const shell = yield* projection
      .getThreadShell(card.threadId)
      .pipe(Effect.mapError(storageError("ProjectBoard.getCardDiffStats")));
    const worktreePath = shell?.worktreePath ?? null;
    if (worktreePath === null) return null;
    // branch-range already diffs the merge base with baseBranch against the working tree + untracked files.
    const preview = yield* git
      .getReviewDiffPreview({
        cwd: worktreePath,
        baseRef: card.baseBranch,
        sourceKind: "branch-range",
        metadataOnly: true,
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (preview === null) return null;
    const source =
      preview.sources.find((entry) => entry.kind === "branch-range") ?? preview.sources[0] ?? null;
    const files = source?.files ?? [];
    const paths = new Set<string>();
    let additions = 0;
    let deletions = 0;
    for (const file of files) {
      paths.add(file.path);
      additions += file.additions;
      deletions += file.deletions;
    }
    return {
      filesChanged: paths.size,
      additions,
      deletions,
    };
  });

  const mergeCard: ProjectBoard["Service"]["mergeCard"] = Effect.fn("ProjectBoard.mergeCard")(
    function* (input) {
      const card = yield* requireCard(input.cardId);
      if (card.column !== "review") {
        return yield* new ProjectBoardMergeError({
          reason: "Only cards in Review can be merged.",
        });
      }
      if (card.branch === null || card.baseBranch === null || card.threadId === null) {
        return yield* new ProjectBoardMergeError({
          reason: "This card has no branch to merge.",
        });
      }
      const shell = yield* projection
        .getThreadShell(card.threadId)
        .pipe(Effect.mapError(storageError("ProjectBoard.mergeCard")));
      const worktreePath = shell?.worktreePath ?? null;
      if (worktreePath === null) {
        return yield* new ProjectBoardMergeError({
          reason: "This card's worktree is no longer available.",
        });
      }
      const project = yield* requireProject(card.projectId);
      const workspaceRoot = project.workspaceRoot;

      const mapMergeGitError = (fallback: string) => () =>
        new ProjectBoardMergeError({ reason: fallback });

      // 1. Auto-commit dirty worktree changes before merging.
      const worktreeStatus = yield* git
        .execute({
          operation: "ProjectBoard.mergeCard.worktreeStatus",
          cwd: worktreePath,
          args: ["status", "--porcelain"],
        })
        .pipe(Effect.mapError(mapMergeGitError("Could not inspect the card's worktree.")));
      if (worktreeStatus.stdout.trim().length > 0) {
        yield* git
          .execute({
            operation: "ProjectBoard.mergeCard.worktreeAdd",
            cwd: worktreePath,
            args: ["add", "-A"],
          })
          .pipe(
            Effect.mapError(mapMergeGitError("Could not stage changes in the card's worktree.")),
          );
        yield* git
          .execute({
            operation: "ProjectBoard.mergeCard.worktreeCommit",
            cwd: worktreePath,
            args: ["commit", "-m", `${formatProjectBoardCardRef(card)}: ${card.title}`],
          })
          .pipe(
            Effect.mapError(mapMergeGitError("Could not commit changes in the card's worktree.")),
          );
      }

      // 2. Verify project root is on baseBranch and has no tracked uncommitted changes.
      const currentBranch = yield* git
        .readCurrentBranch(workspaceRoot)
        .pipe(
          Effect.mapError(
            mapMergeGitError(`Could not read the current branch in ${workspaceRoot}.`),
          ),
        );
      if (currentBranch !== card.baseBranch) {
        return yield* new ProjectBoardMergeError({
          reason: `Switch ${workspaceRoot} to ${card.baseBranch} before merging`,
        });
      }
      const rootStatus = yield* git
        .execute({
          operation: "ProjectBoard.mergeCard.rootStatus",
          cwd: workspaceRoot,
          args: ["status", "--porcelain", "--untracked-files=no"],
        })
        .pipe(Effect.mapError(mapMergeGitError(`Could not inspect ${workspaceRoot}.`)));
      if (rootStatus.stdout.trim().length > 0) {
        return yield* new ProjectBoardMergeError({
          reason: `Commit or stash uncommitted changes in ${workspaceRoot} before merging.`,
        });
      }

      // 3. Attempt merge --no-ff --no-edit <branch>.
      const mergeResult = yield* git
        .execute({
          operation: "ProjectBoard.mergeCard.merge",
          cwd: workspaceRoot,
          args: ["merge", "--no-ff", "--no-edit", card.branch],
          allowNonZeroExit: true,
        })
        .pipe(
          Effect.mapError(
            mapMergeGitError(`Could not merge ${card.branch} into ${card.baseBranch}.`),
          ),
        );

      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      if (mergeResult.exitCode === 0) {
        const moved = yield* cards
          .completeMergeToDone({ cardId: card.id, updatedAt })
          .pipe(Effect.mapError(storageError("ProjectBoard.mergeCard")));
        if (Option.isNone(moved)) {
          return yield* new ProjectBoardCardNotFoundError({ cardId: card.id });
        }
        return { status: "merged" } as const;
      }

      yield* git
        .execute({
          operation: "ProjectBoard.mergeCard.abort",
          cwd: workspaceRoot,
          args: ["merge", "--abort"],
          allowNonZeroExit: true,
        })
        .pipe(
          Effect.mapError(mapMergeGitError("Merge conflicted and could not be aborted cleanly.")),
        );
      const postAbortStatus = yield* git
        .execute({
          operation: "ProjectBoard.mergeCard.postAbortStatus",
          cwd: workspaceRoot,
          args: ["status", "--porcelain", "--untracked-files=no"],
        })
        .pipe(
          Effect.mapError(
            mapMergeGitError("Could not verify repository cleanliness after aborting merge."),
          ),
        );
      if (postAbortStatus.stdout.trim().length > 0) {
        return yield* new ProjectBoardMergeError({
          reason: `Merge conflicted and ${workspaceRoot} still has uncommitted changes.`,
        });
      }
      const marked = yield* cards
        .setMergeConflict({ cardId: card.id, mergeConflictAt: updatedAt, updatedAt })
        .pipe(Effect.mapError(storageError("ProjectBoard.mergeCard")));
      if (Option.isNone(marked)) {
        return yield* new ProjectBoardCardNotFoundError({ cardId: card.id });
      }
      return { status: "conflict" } as const;
    },
  );

  const removeCardWorktree: ProjectBoard["Service"]["removeCardWorktree"] = Effect.fn(
    "ProjectBoard.removeCardWorktree",
  )(function* (input) {
    const card = yield* requireCard(input.cardId);
    if (card.column !== "done") {
      return yield* new ProjectBoardActionError({
        reason: "Only Done cards can have their worktree removed.",
      });
    }
    if (card.threadId === null) {
      return;
    }
    const shell = yield* projection
      .getThreadShell(card.threadId)
      .pipe(Effect.mapError(storageError("ProjectBoard.removeCardWorktree")));
    const worktreePath = shell?.worktreePath ?? null;
    if (worktreePath === null) {
      return;
    }
    const project = yield* requireProject(card.projectId);
    yield* git
      .removeWorktree({
        cwd: project.workspaceRoot,
        path: worktreePath,
        force: true,
      })
      .pipe(
        Effect.mapError(
          () => new ProjectBoardActionError({ reason: "Could not remove the card's worktree." }),
        ),
      );
    yield* threadManagement
      .dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`project-board:clear-worktree:${card.id}:${worktreePath}`),
        threadId: card.threadId,
        worktreePath: null,
      })
      .pipe(
        Effect.mapError(
          () =>
            new ProjectBoardActionError({
              reason: "Worktree was removed, but the thread metadata could not be updated.",
            }),
        ),
      );
  });

  const sendBackCard: ProjectBoard["Service"]["sendBackCard"] = Effect.fn(
    "ProjectBoard.sendBackCard",
  )(function* (input) {
    const card = yield* requireCard(input.cardId);
    if (card.threadId === null) {
      return yield* new ProjectBoardActionError({
        reason: "This card has no linked thread.",
      });
    }
    if (card.column !== "review") {
      return yield* new ProjectBoardActionError({
        reason: "Only cards in Review can be sent back.",
      });
    }
    const counter = Option.getOrElse(
      yield* cards
        .getSendCounter(card.id)
        .pipe(Effect.mapError(storageError("ProjectBoard.sendBackCard"))),
      () => 0,
    );
    yield* threadManagement
      .sendToThread({
        projectId: card.projectId,
        commandId: CommandId.make(`project-board:send-back:${card.id}:${counter}`),
        threadId: card.threadId,
        messageId: MessageId.make(`project-board:send-back-msg:${card.id}:${counter}`),
        text: input.message,
        attachments: [],
        mode: "auto",
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError(
          () =>
            new ProjectBoardActionError({
              reason: "Could not send feedback to the linked thread.",
            }),
        ),
      );
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const moved = yield* cards
      .moveSentBackToBuilding({ cardId: card.id, updatedAt })
      .pipe(Effect.mapError(storageError("ProjectBoard.sendBackCard")));
    if (Option.isNone(moved)) {
      return yield* new ProjectBoardCardNotFoundError({ cardId: card.id });
    }
    return moved.value;
  });

  const retryCard: ProjectBoard["Service"]["retryCard"] = Effect.fn("ProjectBoard.retryCard")(
    function* (input) {
      const card = yield* requireCard(input.cardId);
      if (card.launchState === "failed" || card.threadId === null) {
        return yield* startCard({ cardId: card.id });
      }
      if (!(yield* hasFreeSlot(card.projectId, card.id))) return yield* enqueueCard(card.id);
      const snapshot = yield* projection
        .getThreadSnapshot(card.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      const lastUserMessage =
        snapshot?.projection.messages
          .filter((msg) => msg.role === "user" && msg.text.trim().length > 0)
          .at(-1) ?? null;
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      if (lastUserMessage !== null) {
        const latestRunId = snapshot?.projection.runs.at(-1)?.id ?? null;
        const counter = Option.getOrElse(
          yield* cards
            .getSendCounter(card.id)
            .pipe(Effect.mapError(storageError("ProjectBoard.retryCard"))),
          () => 0,
        );
        const key = latestRunId ?? String(counter);
        yield* threadManagement
          .sendToThread({
            projectId: card.projectId,
            commandId: CommandId.make(`project-board:retry:${card.id}:${key}`),
            threadId: card.threadId,
            messageId: MessageId.make(`project-board:retry-msg:${card.id}:${key}`),
            text: lastUserMessage.text,
            attachments: [],
            mode: "auto",
            createdBy: "user",
            creationSource: "server",
          })
          .pipe(
            Effect.mapError(
              () =>
                new ProjectBoardActionError({
                  reason: "Could not retry the linked thread.",
                }),
            ),
          );
        const updated = yield* cards
          .incrementSendCounter({ cardId: card.id, updatedAt })
          .pipe(Effect.mapError(storageError("ProjectBoard.retryCard")));
        if (Option.isNone(updated)) {
          return yield* new ProjectBoardCardNotFoundError({ cardId: card.id });
        }
        return updated.value;
      }
      const restarted = yield* cards
        .unlinkAndRequestStart({
          cardId: card.id,
          threadIdForAttempt: startedThreadId(card.id),
          updatedAt,
        })
        .pipe(Effect.mapError(storageError("ProjectBoard.retryCard")));
      if (Option.isNone(restarted)) {
        return yield* new ProjectBoardCardNotFoundError({ cardId: card.id });
      }
      return restarted.value;
    },
  );

  const queueCards: ProjectBoard["Service"]["queueCards"] = Effect.fn("ProjectBoard.queueCards")(
    function* (input) {
      yield* requireProject(input.projectId);
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      const list = yield* cards
        .queueCards({ projectId: input.projectId, cardIds: input.cardIds, updatedAt })
        .pipe(Effect.mapError(storageError("ProjectBoard.queueCards")));
      return { cards: list };
    },
  );

  const unqueueCard: ProjectBoard["Service"]["unqueueCard"] = Effect.fn("ProjectBoard.unqueueCard")(
    function* (input) {
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      const updated = yield* cards
        .unqueueCard({ cardId: input.cardId, updatedAt })
        .pipe(Effect.mapError(storageError("ProjectBoard.unqueueCard")));
      if (Option.isNone(updated)) {
        return yield* new ProjectBoardCardNotFoundError({ cardId: input.cardId });
      }
      return updated.value;
    },
  );

  // Every write below notifies subscribers, so open boards refetch after server-side moves too.
  const write =
    <Args extends ReadonlyArray<unknown>, A, E, R>(f: (...args: Args) => Effect.Effect<A, E, R>) =>
    (...args: Args) =>
      notifying(f(...args));

  return ProjectBoard.of({
    listCards,
    listAllCards,
    openCardCounts,
    createCard: write(createCard),
    updateCard: write(updateCard),
    moveCard: write(moveCard),
    moveCardToProject: write(moveCardToProject),
    deleteCard: write(deleteCard),
    editChecklist: write(editChecklist),
    setArchived: write(setArchived),
    listProjectSettings,
    setCardPrefix: write(setCardPrefix),
    setConcurrencyLimit: write(setConcurrencyLimit),
    createMilestone: write(createMilestone),
    renameMilestone: write(renameMilestone),
    moveMilestone: write(moveMilestone),
    deleteMilestone: write(deleteMilestone),
    startCard: write(startCard),
    getCardDiffStats,
    mergeCard: write(mergeCard),
    removeCardWorktree: write(removeCardWorktree),
    sendBackCard: write(sendBackCard),
    retryCard: write(retryCard),
    queueCards: write(queueCards),
    unqueueCard: write(unqueueCard),
    subscribeChanges: SubscriptionRef.changes(revision).pipe(
      Stream.map((value) => ({ revision: value })),
    ),
    recordLaunchBranch: write(recordLaunchBranch),
    finishLaunch: write(finishLaunch),
    moveFinishedToReview: write(moveFinishedToReview),
  });
});

export const layer = Layer.effect(ProjectBoard, make);
