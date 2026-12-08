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
  defaultProjectBoardCardPrefix,
  isProjectBoardCardReadyToReview,
  openProjectBoardBlockers,
  projectBoardBlockersCreateCycle,
  ProjectBoardCardBlockedError,
  ProjectBoardCardId,
  ProjectBoardCardNotDoneError,
  ProjectBoardCardNotFoundError,
  ProjectBoardChecklistItemId,
  ProjectBoardDependencyCycleError,
  ProjectBoardInvalidBlockerError,
  ProjectBoardInvalidMoveError,
  ProjectBoardMilestoneId,
  ProjectBoardMilestoneNotFoundError,
  ProjectBoardMilestoneNotInProjectError,
  ProjectBoardProjectNotFoundError,
  ProjectBoardStorageError,
  ProjectBoardThreadNotInProjectError,
  type ProjectBoardCard,
  type ProjectBoardCardList,
  type ProjectBoardCardPrefix,
  type ProjectBoardCreateCardInput,
  type ProjectBoardCreateMilestoneInput,
  type ProjectBoardDeleteCardInput,
  type ProjectBoardDeleteMilestoneInput,
  type ProjectBoardEditChecklistInput,
  type ProjectBoardError,
  type ProjectBoardLinkStartedThreadInput,
  type ProjectBoardListCardsInput,
  type ProjectBoardMilestone,
  type ProjectBoardMoveCardInput,
  type ProjectBoardMoveCardToProjectInput,
  type ProjectBoardMoveMilestoneInput,
  type ProjectBoardOpenCardCounts,
  type ProjectBoardProjectSettings,
  type ProjectBoardProjectSettingsList,
  type ProjectBoardRenameMilestoneInput,
  type ProjectBoardSetArchivedInput,
  type ProjectBoardSetCardPrefixInput,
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
    /** Links a thread just started from the card and moves the card to the bottom of Building. */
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
      if (input.milestoneId !== undefined && input.milestoneId !== null) {
        yield* requireMilestoneInProject(existing.projectId, input.milestoneId);
      }
      if (input.column === "building" && existing.blockedBy.length > 0) {
        const projectCards = yield* cards
          .listByProject(existing.projectId)
          .pipe(Effect.mapError(storageError("ProjectBoard.moveCard")));
        const cardsById = new Map(projectCards.map((card) => [card.id, card]));
        const openBlockers = openProjectBoardBlockers(existing, cardsById);
        if (openBlockers.length > 0) {
          return yield* new ProjectBoardCardBlockedError({
            cardId: existing.id,
            blockerCardIds: openBlockers.map((blocker) => blocker.id),
          });
        }
      }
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
          ...(input.milestoneId !== undefined ? { milestoneId: input.milestoneId } : {}),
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
    const prefixByProject = new Map(
      storedSettings.map((row) => [row.projectId, row.cardPrefix] as const),
    );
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
      projects: allProjects.map((project) => ({
        projectId: project.projectId,
        cardPrefix:
          prefixByProject.get(project.projectId) ??
          defaultProjectBoardCardPrefix(project.title ?? ""),
        milestones: milestonesByProject.get(project.projectId) ?? [],
      })),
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
    const milestones = yield* cards
      .listMilestonesByProject(input.projectId)
      .pipe(Effect.mapError(storageError("ProjectBoard.setCardPrefix")));
    return {
      projectId: input.projectId,
      cardPrefix: prefix,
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
    listProjectSettings,
    setCardPrefix,
    createMilestone,
    renameMilestone,
    moveMilestone,
    deleteMilestone,
  });
});

export const layer = Layer.effect(ProjectBoard, make);
