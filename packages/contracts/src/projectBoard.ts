import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PROJECT_BOARD_CARD_TITLE_MAX_LENGTH = 200;
export const PROJECT_BOARD_CARD_NOTES_MAX_LENGTH = 10_000;
export const PROJECT_BOARD_CARD_PROMPT_MAX_LENGTH = 50_000;
export const PROJECT_BOARD_LABEL_MAX_LENGTH = 32;
export const PROJECT_BOARD_CARD_MAX_LABELS = 5;
export const PROJECT_BOARD_CHECKLIST_ITEM_MAX_LENGTH = 500;
export const PROJECT_BOARD_CARD_MAX_CHECKLIST_ITEMS = 100;
export const PROJECT_BOARD_AUTO_ARCHIVE_DAYS = 7;
export const PROJECT_BOARD_CARD_PREFIX_MAX_LENGTH = 6;
export const PROJECT_BOARD_CARD_PREFIX_PATTERN = /^[A-Z0-9]{1,6}$/;
export const PROJECT_BOARD_CARD_PREFIX_FALLBACK = "PB";
export const PROJECT_BOARD_MILESTONE_NAME_MAX_LENGTH = 64;
export const PROJECT_BOARD_CARD_MAX_BLOCKERS = 20;
export const PROJECT_BOARD_DEFAULT_CONCURRENCY_LIMIT = 3;
export const PROJECT_BOARD_MIN_CONCURRENCY_LIMIT = 1;
export const PROJECT_BOARD_MAX_CONCURRENCY_LIMIT = 10;
export const PROJECT_BOARD_SEND_BACK_MESSAGE_MAX_LENGTH = 50_000;

export const ProjectBoardConcurrencyLimit = Schema.Int.check(
  Schema.isBetween({
    minimum: PROJECT_BOARD_MIN_CONCURRENCY_LIMIT,
    maximum: PROJECT_BOARD_MAX_CONCURRENCY_LIMIT,
  }),
);
export type ProjectBoardConcurrencyLimit = typeof ProjectBoardConcurrencyLimit.Type;

export const ProjectBoardCardId = TrimmedNonEmptyString.check(Schema.isMaxLength(64)).pipe(
  Schema.brand("ProjectBoardCardId"),
);
export type ProjectBoardCardId = typeof ProjectBoardCardId.Type;

export const ProjectBoardCardPrefix = Schema.String.pipe(
  Schema.decodeTo(
    Schema.String.check(Schema.isPattern(PROJECT_BOARD_CARD_PREFIX_PATTERN)),
    SchemaTransformation.transformEffect({
      decode: (value) => Effect.succeed(value.trim().toUpperCase()),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
export type ProjectBoardCardPrefix = typeof ProjectBoardCardPrefix.Type;

export const ProjectBoardMilestoneId = TrimmedNonEmptyString.check(Schema.isMaxLength(64)).pipe(
  Schema.brand("ProjectBoardMilestoneId"),
);
export type ProjectBoardMilestoneId = typeof ProjectBoardMilestoneId.Type;

export const ProjectBoardMilestoneName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(PROJECT_BOARD_MILESTONE_NAME_MAX_LENGTH),
);
export type ProjectBoardMilestoneName = typeof ProjectBoardMilestoneName.Type;

export const ProjectBoardMilestone = Schema.Struct({
  id: ProjectBoardMilestoneId,
  projectId: ProjectId,
  name: ProjectBoardMilestoneName,
  position: Schema.Number,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ProjectBoardMilestone = typeof ProjectBoardMilestone.Type;

export const ProjectBoardCardBlockers = Schema.Array(ProjectBoardCardId).check(
  Schema.isMaxLength(PROJECT_BOARD_CARD_MAX_BLOCKERS),
);
export type ProjectBoardCardBlockers = typeof ProjectBoardCardBlockers.Type;

/**
 * Fixed columns, in board order. Building holds cards an agent is working on; Review holds cards
 * whose agent finished and wait on the user.
 */
export const PROJECT_BOARD_COLUMNS = ["todo", "building", "review", "done"] as const;
export const ProjectBoardColumn = Schema.Literals(PROJECT_BOARD_COLUMNS);
export type ProjectBoardColumn = typeof ProjectBoardColumn.Type;

export const PROJECT_BOARD_PRIORITIES = ["none", "low", "medium", "high"] as const;
export const ProjectBoardPriority = Schema.Literals(PROJECT_BOARD_PRIORITIES);
export type ProjectBoardPriority = typeof ProjectBoardPriority.Type;

export const ProjectBoardLabel = TrimmedNonEmptyString.check(
  Schema.isMaxLength(PROJECT_BOARD_LABEL_MAX_LENGTH),
);
export type ProjectBoardLabel = typeof ProjectBoardLabel.Type;

export const ProjectBoardCardLabels = Schema.Array(ProjectBoardLabel).check(
  Schema.isMaxLength(PROJECT_BOARD_CARD_MAX_LABELS),
);
export type ProjectBoardCardLabels = typeof ProjectBoardCardLabels.Type;

export const ProjectBoardCardTitle = TrimmedNonEmptyString.check(
  Schema.isMaxLength(PROJECT_BOARD_CARD_TITLE_MAX_LENGTH),
);
export const ProjectBoardCardNotes = Schema.String.check(
  Schema.isMaxLength(PROJECT_BOARD_CARD_NOTES_MAX_LENGTH),
);

/** The first message a thread started from the card sends. */
export const ProjectBoardCardPrompt = Schema.String.check(
  Schema.isMaxLength(PROJECT_BOARD_CARD_PROMPT_MAX_LENGTH),
);

export const ProjectBoardChecklistItemId = TrimmedNonEmptyString.check(Schema.isMaxLength(64)).pipe(
  Schema.brand("ProjectBoardChecklistItemId"),
);
export type ProjectBoardChecklistItemId = typeof ProjectBoardChecklistItemId.Type;

export const ProjectBoardChecklistItemText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(PROJECT_BOARD_CHECKLIST_ITEM_MAX_LENGTH),
);

export const ProjectBoardChecklistItem = Schema.Struct({
  id: ProjectBoardChecklistItemId,
  text: ProjectBoardChecklistItemText,
  done: Schema.Boolean,
});
export type ProjectBoardChecklistItem = typeof ProjectBoardChecklistItem.Type;

export const ProjectBoardChecklist = Schema.Array(ProjectBoardChecklistItem).check(
  Schema.isMaxLength(PROJECT_BOARD_CARD_MAX_CHECKLIST_ITEMS),
);
export type ProjectBoardChecklist = typeof ProjectBoardChecklist.Type;

/**
 * Where the server is in starting a card's agent. `pending`: the card has a thread id and waits
 * for the server to create its worktree and thread (also after a restart). `failed`: that launch
 * failed before the thread could start; `launchError` says why.
 */
const PROJECT_BOARD_LAUNCH_STATES = ["pending", "failed"] as const;
export const ProjectBoardLaunchState = Schema.Literals(PROJECT_BOARD_LAUNCH_STATES);
export type ProjectBoardLaunchState = typeof ProjectBoardLaunchState.Type;

export const ProjectBoardCard = Schema.Struct({
  id: ProjectBoardCardId,
  projectId: ProjectId,
  refPrefix: ProjectBoardCardPrefix,
  refNumber: Schema.Int,
  column: ProjectBoardColumn,
  /** Order within the column, ascending. Sparse, so a card can later slot between two others. */
  position: Schema.Number,
  title: ProjectBoardCardTitle,
  notes: Schema.NullOr(ProjectBoardCardNotes),
  prompt: Schema.NullOr(ProjectBoardCardPrompt),
  threadId: Schema.NullOr(ThreadId),
  /** When `threadId` was last set to its current thread. */
  threadLinkedAt: Schema.NullOr(IsoDateTime),
  /** When the user last marked the linked thread's work reviewed. */
  reviewedAt: Schema.NullOr(IsoDateTime),
  priority: ProjectBoardPriority,
  labels: ProjectBoardCardLabels,
  checklist: ProjectBoardChecklist,
  milestoneId: Schema.NullOr(ProjectBoardMilestoneId),
  blockedBy: ProjectBoardCardBlockers,
  /** The worktree branch the server created for the card's agent, e.g. `t3-12`. */
  branch: Schema.NullOr(Schema.String),
  /** The branch `branch` was cut from, which Merge merges back into. */
  baseBranch: Schema.NullOr(Schema.String),
  launchState: Schema.NullOr(ProjectBoardLaunchState),
  launchError: Schema.NullOr(Schema.String),
  /** When the card last entered Building; only runs finished after it move the card to Review. */
  buildingSince: Schema.NullOr(IsoDateTime),
  /** When merging this card's branch last hit a conflict in Review; cleared when leaving Review or merging. */
  mergeConflictAt: Schema.NullOr(IsoDateTime),
  /** Per-project FIFO queue position for To do cards waiting for a concurrency slot. */
  queueOrder: Schema.NullOr(Schema.Int),
  doneAt: Schema.NullOr(IsoDateTime),
  archivedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ProjectBoardCard = typeof ProjectBoardCard.Type;

export const ProjectBoardProjectSettings = Schema.Struct({
  projectId: ProjectId,
  cardPrefix: ProjectBoardCardPrefix,
  concurrencyLimit: ProjectBoardConcurrencyLimit,
  milestones: Schema.Array(ProjectBoardMilestone),
});
export type ProjectBoardProjectSettings = typeof ProjectBoardProjectSettings.Type;

export const ProjectBoardListProjectSettingsInput = Schema.Struct({});
export type ProjectBoardListProjectSettingsInput = typeof ProjectBoardListProjectSettingsInput.Type;

export const ProjectBoardProjectSettingsList = Schema.Struct({
  projects: Schema.Array(ProjectBoardProjectSettings),
});
export type ProjectBoardProjectSettingsList = typeof ProjectBoardProjectSettingsList.Type;

export const ProjectBoardSetCardPrefixInput = Schema.Struct({
  projectId: ProjectId,
  prefix: ProjectBoardCardPrefix,
});
export type ProjectBoardSetCardPrefixInput = typeof ProjectBoardSetCardPrefixInput.Type;

export const ProjectBoardSetConcurrencyLimitInput = Schema.Struct({
  projectId: ProjectId,
  limit: ProjectBoardConcurrencyLimit,
});
export type ProjectBoardSetConcurrencyLimitInput = typeof ProjectBoardSetConcurrencyLimitInput.Type;

export const ProjectBoardCreateMilestoneInput = Schema.Struct({
  projectId: ProjectId,
  name: ProjectBoardMilestoneName,
});
export type ProjectBoardCreateMilestoneInput = typeof ProjectBoardCreateMilestoneInput.Type;

export const ProjectBoardRenameMilestoneInput = Schema.Struct({
  milestoneId: ProjectBoardMilestoneId,
  name: ProjectBoardMilestoneName,
});
export type ProjectBoardRenameMilestoneInput = typeof ProjectBoardRenameMilestoneInput.Type;

export const ProjectBoardMoveMilestoneInput = Schema.Struct({
  milestoneId: ProjectBoardMilestoneId,
  beforeMilestoneId: Schema.NullOr(ProjectBoardMilestoneId),
});
export type ProjectBoardMoveMilestoneInput = typeof ProjectBoardMoveMilestoneInput.Type;

export const ProjectBoardDeleteMilestoneInput = Schema.Struct({
  milestoneId: ProjectBoardMilestoneId,
});
export type ProjectBoardDeleteMilestoneInput = typeof ProjectBoardDeleteMilestoneInput.Type;

export const ProjectBoardListCardsInput = Schema.Struct({
  projectId: ProjectId,
});
export type ProjectBoardListCardsInput = typeof ProjectBoardListCardsInput.Type;

export const ProjectBoardListAllCardsInput = Schema.Struct({});
export type ProjectBoardListAllCardsInput = typeof ProjectBoardListAllCardsInput.Type;

export const ProjectBoardCardList = Schema.Struct({
  cards: Schema.Array(ProjectBoardCard),
});
export type ProjectBoardCardList = typeof ProjectBoardCardList.Type;

export const ProjectBoardOpenCardCount = Schema.Struct({
  projectId: ProjectId,
  count: Schema.Int,
});
export type ProjectBoardOpenCardCount = typeof ProjectBoardOpenCardCount.Type;

export const ProjectBoardOpenCardCountsInput = Schema.Struct({});
export type ProjectBoardOpenCardCountsInput = typeof ProjectBoardOpenCardCountsInput.Type;

export const ProjectBoardOpenCardCounts = Schema.Struct({
  counts: Schema.Array(ProjectBoardOpenCardCount),
});
export type ProjectBoardOpenCardCounts = typeof ProjectBoardOpenCardCounts.Type;

/** A new card lands at the bottom of its column. */
export const ProjectBoardCreateCardInput = Schema.Struct({
  projectId: ProjectId,
  column: ProjectBoardColumn,
  title: ProjectBoardCardTitle,
  notes: Schema.optionalKey(Schema.NullOr(ProjectBoardCardNotes)),
  prompt: Schema.optionalKey(Schema.NullOr(ProjectBoardCardPrompt)),
  threadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  priority: Schema.optionalKey(ProjectBoardPriority),
  labels: Schema.optionalKey(ProjectBoardCardLabels),
  checklist: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ text: ProjectBoardChecklistItemText, done: Schema.Boolean }),
    ).check(Schema.isMaxLength(PROJECT_BOARD_CARD_MAX_CHECKLIST_ITEMS)),
  ),
  milestoneId: Schema.optionalKey(Schema.NullOr(ProjectBoardMilestoneId)),
});
export type ProjectBoardCreateCardInput = typeof ProjectBoardCreateCardInput.Type;

export const ProjectBoardUpdateCardInput = Schema.Struct({
  cardId: ProjectBoardCardId,
  title: Schema.optionalKey(ProjectBoardCardTitle),
  notes: Schema.optionalKey(Schema.NullOr(ProjectBoardCardNotes)),
  prompt: Schema.optionalKey(Schema.NullOr(ProjectBoardCardPrompt)),
  threadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  priority: Schema.optionalKey(ProjectBoardPriority),
  labels: Schema.optionalKey(ProjectBoardCardLabels),
  /** True stamps `reviewedAt` with the server's time; false clears it. */
  reviewed: Schema.optionalKey(Schema.Boolean),
  milestoneId: Schema.optionalKey(Schema.NullOr(ProjectBoardMilestoneId)),
  blockedBy: Schema.optionalKey(ProjectBoardCardBlockers),
});
export type ProjectBoardUpdateCardInput = typeof ProjectBoardUpdateCardInput.Type;

/**
 * Places a card in `column`, directly above `beforeCardId`. Omitted or null places it at the
 * bottom. Works within a column too, to reorder. When `milestoneId` is present, sets it in the
 * same transaction as the move.
 */
export const ProjectBoardMoveCardInput = Schema.Struct({
  cardId: ProjectBoardCardId,
  column: ProjectBoardColumn,
  beforeCardId: Schema.optionalKey(Schema.NullOr(ProjectBoardCardId)),
  milestoneId: Schema.optionalKey(Schema.NullOr(ProjectBoardMilestoneId)),
});
export type ProjectBoardMoveCardInput = typeof ProjectBoardMoveCardInput.Type;

/**
 * Moves a card to another project's board, at the bottom of the same column. A linked thread
 * always belongs to the card's old project, so the link is cleared.
 */
export const ProjectBoardMoveCardToProjectInput = Schema.Struct({
  cardId: ProjectBoardCardId,
  projectId: ProjectId,
});
export type ProjectBoardMoveCardToProjectInput = typeof ProjectBoardMoveCardToProjectInput.Type;

/**
 * Starts the card's agent on the server: links a new thread id, moves the card to the bottom of
 * Building, and leaves the server to create a worktree branch named after the card and a thread
 * in it that receives the card's prompt. A card that already has a thread is returned unchanged;
 * a card whose launch failed is launched again with the same ids.
 */
export const ProjectBoardStartCardInput = Schema.Struct({
  cardId: ProjectBoardCardId,
});
export type ProjectBoardStartCardInput = typeof ProjectBoardStartCardInput.Type;

export const ProjectBoardGetCardDiffStatsInput = Schema.Struct({
  cardId: ProjectBoardCardId,
});
export type ProjectBoardGetCardDiffStatsInput = typeof ProjectBoardGetCardDiffStatsInput.Type;

export const ProjectBoardCardDiffStats = Schema.Struct({
  filesChanged: Schema.Int,
  additions: Schema.Int,
  deletions: Schema.Int,
});
export type ProjectBoardCardDiffStats = typeof ProjectBoardCardDiffStats.Type;

export const ProjectBoardMergeCardInput = Schema.Struct({
  cardId: ProjectBoardCardId,
});
export type ProjectBoardMergeCardInput = typeof ProjectBoardMergeCardInput.Type;

export const ProjectBoardMergeCardResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("merged") }),
  Schema.Struct({ status: Schema.Literal("conflict") }),
]);
export type ProjectBoardMergeCardResult = typeof ProjectBoardMergeCardResult.Type;

export const ProjectBoardRemoveCardWorktreeInput = Schema.Struct({
  cardId: ProjectBoardCardId,
});
export type ProjectBoardRemoveCardWorktreeInput = typeof ProjectBoardRemoveCardWorktreeInput.Type;

export const ProjectBoardSendBackMessage = TrimmedNonEmptyString.check(
  Schema.isMaxLength(PROJECT_BOARD_SEND_BACK_MESSAGE_MAX_LENGTH),
);

export const ProjectBoardSendBackCardInput = Schema.Struct({
  cardId: ProjectBoardCardId,
  message: ProjectBoardSendBackMessage,
});
export type ProjectBoardSendBackCardInput = typeof ProjectBoardSendBackCardInput.Type;

export const ProjectBoardRetryCardInput = Schema.Struct({
  cardId: ProjectBoardCardId,
});
export type ProjectBoardRetryCardInput = typeof ProjectBoardRetryCardInput.Type;

export const ProjectBoardQueueCardsInput = Schema.Struct({
  projectId: ProjectId,
  cardIds: Schema.Array(ProjectBoardCardId),
});
export type ProjectBoardQueueCardsInput = typeof ProjectBoardQueueCardsInput.Type;

export const ProjectBoardUnqueueCardInput = Schema.Struct({
  cardId: ProjectBoardCardId,
});
export type ProjectBoardUnqueueCardInput = typeof ProjectBoardUnqueueCardInput.Type;

export const ProjectBoardSubscribeChangesInput = Schema.Struct({});
export type ProjectBoardSubscribeChangesInput = typeof ProjectBoardSubscribeChangesInput.Type;

/** Emitted whenever any board data changes, including server-side moves. Clients refetch. */
export const ProjectBoardChanged = Schema.Struct({
  revision: Schema.Int,
});
export type ProjectBoardChanged = typeof ProjectBoardChanged.Type;

/**
 * One change to a card's checklist, applied on its own so ticking an item never overwrites the
 * card's other fields. Ids of added items come from the client, so the change can show at once.
 */
export const ProjectBoardChecklistEdit = Schema.Union([
  Schema.TaggedStruct("add", {
    items: Schema.Array(ProjectBoardChecklistItem).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(PROJECT_BOARD_CARD_MAX_CHECKLIST_ITEMS),
    ),
  }),
  Schema.TaggedStruct("update", {
    itemId: ProjectBoardChecklistItemId,
    text: Schema.optionalKey(ProjectBoardChecklistItemText),
    done: Schema.optionalKey(Schema.Boolean),
  }),
  /** Places the item directly above `beforeItemId`, or at the bottom when null. */
  Schema.TaggedStruct("move", {
    itemId: ProjectBoardChecklistItemId,
    beforeItemId: Schema.NullOr(ProjectBoardChecklistItemId),
  }),
  Schema.TaggedStruct("delete", {
    itemId: ProjectBoardChecklistItemId,
  }),
]);
export type ProjectBoardChecklistEdit = typeof ProjectBoardChecklistEdit.Type;

export const ProjectBoardEditChecklistInput = Schema.Struct({
  cardId: ProjectBoardCardId,
  edit: ProjectBoardChecklistEdit,
});
export type ProjectBoardEditChecklistInput = typeof ProjectBoardEditChecklistInput.Type;

/**
 * Applies a checklist edit. Server and clients share it, so an optimistic edit shows exactly what
 * the server will store. Edits naming a missing item change nothing (another device may have
 * deleted it); added items past the limit or with a taken id are dropped.
 */
export function applyProjectBoardChecklistEdit(
  items: ProjectBoardChecklist,
  edit: ProjectBoardChecklistEdit,
): ProjectBoardChecklist {
  switch (edit._tag) {
    case "add": {
      const taken = new Set(items.map((item) => item.id));
      const added = edit.items.filter((item) => {
        if (taken.has(item.id)) return false;
        taken.add(item.id);
        return true;
      });
      const room = PROJECT_BOARD_CARD_MAX_CHECKLIST_ITEMS - items.length;
      return added.length === 0 || room <= 0 ? items : [...items, ...added.slice(0, room)];
    }
    case "update": {
      if (!items.some((item) => item.id === edit.itemId)) return items;
      return items.map((item) =>
        item.id === edit.itemId
          ? { ...item, text: edit.text ?? item.text, done: edit.done ?? item.done }
          : item,
      );
    }
    case "move": {
      const moved = items.find((item) => item.id === edit.itemId);
      if (moved === undefined || edit.beforeItemId === edit.itemId) return items;
      const rest = items.filter((item) => item.id !== edit.itemId);
      const anchor =
        edit.beforeItemId === null ? -1 : rest.findIndex((item) => item.id === edit.beforeItemId);
      const index = anchor === -1 ? rest.length : anchor;
      return [...rest.slice(0, index), moved, ...rest.slice(index)];
    }
    case "delete":
      return items.some((item) => item.id === edit.itemId)
        ? items.filter((item) => item.id !== edit.itemId)
        : items;
  }
}

/**
 * A card's linked thread finished a turn the user has not reviewed yet: its latest run completed
 * after the card was last reviewed (or, never reviewed, after the thread was linked), and it is
 * not running now. Server and clients share it, so the board and the startup column migration
 * agree on which cards wait for review.
 */
export function isProjectBoardCardReadyToReview(
  card: Pick<ProjectBoardCard, "threadId" | "threadLinkedAt" | "reviewedAt">,
  thread: {
    readonly latestRunCompletedAt: string | null;
    readonly running: boolean;
  } | null,
): boolean {
  if (card.threadId === null || thread === null || thread.running) return false;
  const completedAt = thread.latestRunCompletedAt;
  if (completedAt === null) return false;
  const since = card.reviewedAt ?? card.threadLinkedAt;
  return since === null || Date.parse(completedAt) > Date.parse(since);
}

/** The parts of a thread shell the board's agent states read. */
export interface ProjectBoardThreadActivity {
  /** The latest run's status, or "idle" when the thread has none. */
  readonly status: string;
  readonly activeRunId: string | null;
  readonly pendingRuntimeRequest: { readonly blocking?: boolean | undefined } | null;
  readonly latestRunCompletedAt: string | null;
}

/** A thread shell as the board's agent states read it. */
export function projectBoardThreadActivity(shell: {
  readonly status: string;
  readonly activeRunId: string | null;
  readonly pendingRuntimeRequest: { readonly blocking?: boolean | undefined } | null;
  readonly latestRunCompletedAt?: DateTime.Utc | null | undefined;
}): ProjectBoardThreadActivity {
  return {
    status: shell.status,
    activeRunId: shell.activeRunId,
    pendingRuntimeRequest: shell.pendingRuntimeRequest,
    latestRunCompletedAt:
      shell.latestRunCompletedAt == null ? null : DateTime.formatIso(shell.latestRunCompletedAt),
  };
}

/** The thread waits on the user: any pending approval or user-input request, or status "waiting". */
export function isProjectBoardThreadWaitingForInput(thread: ProjectBoardThreadActivity): boolean {
  return thread.pendingRuntimeRequest !== null || thread.status === "waiting";
}

/**
 * A Building card whose agent finished: its thread's latest run completed after the card entered
 * Building and after it was last reviewed, nothing runs and nothing waits on the user. The server
 * moves such cards to the bottom of Review.
 */
export function isProjectBoardCardReadyForAutoReview(
  card: Pick<
    ProjectBoardCard,
    "column" | "threadId" | "threadLinkedAt" | "reviewedAt" | "launchState" | "buildingSince"
  >,
  thread: ProjectBoardThreadActivity | null,
): boolean {
  if (card.column !== "building" || card.launchState !== null || thread === null) return false;
  if (thread.status !== "completed" || thread.activeRunId !== null) return false;
  if (isProjectBoardThreadWaitingForInput(thread)) return false;
  if (!isProjectBoardCardReadyToReview(card, { ...thread, running: false })) return false;
  return (
    card.buildingSince === null ||
    Date.parse(thread.latestRunCompletedAt ?? "") > Date.parse(card.buildingSince)
  );
}

/**
 * What a card's agent is doing, for its pill. Null when there is nothing to say.
 * Precedence: merge-conflict (Review + mergeConflictAt) > queued > failed launch > starting > thread states.
 */
export type ProjectBoardCardAgentStatus =
  | "queued"
  | "starting"
  | "running"
  | "needs-input"
  | "failed"
  | "merge-conflict";

export function projectBoardCardAgentStatus(
  card: Pick<
    ProjectBoardCard,
    "column" | "threadId" | "launchState" | "mergeConflictAt" | "queueOrder"
  >,
  thread: ProjectBoardThreadActivity | null,
): ProjectBoardCardAgentStatus | null {
  if (card.column === "review" && card.mergeConflictAt !== null) return "merge-conflict";
  if (card.queueOrder !== null) return "queued";
  if (card.launchState === "failed") return "failed";
  if (card.launchState === "pending") return "starting";
  if (card.threadId === null || thread === null) return null;
  // A Review card's thread can still ask for input (e.g. after a follow-up message).
  if (card.column === "review" && isProjectBoardThreadWaitingForInput(thread)) return "needs-input";
  if (card.column !== "building") return null;
  if (isProjectBoardThreadWaitingForInput(thread)) return "needs-input";
  if (thread.activeRunId !== null) return "running";
  if (
    thread.status === "failed" ||
    thread.status === "interrupted" ||
    thread.status === "cancelled"
  ) {
    return "failed";
  }
  return null;
}

/**
 * Whether the card takes one of its project's concurrency slots: a Building card with an agent
 * that has not failed. Failed cards free their slot at once.
 */
export function isProjectBoardCardHoldingSlot(
  card: Pick<
    ProjectBoardCard,
    "column" | "threadId" | "launchState" | "mergeConflictAt" | "queueOrder"
  >,
  thread: ProjectBoardThreadActivity | null,
): boolean {
  if (card.column !== "building" || card.threadId === null || card.queueOrder !== null) {
    return false;
  }
  return projectBoardCardAgentStatus(card, thread) !== "failed";
}

/**
 * A queued card whose agent failed, waiting to be retried when a slot frees up. Queued To do cards
 * without a thread start instead.
 */
export function isProjectBoardCardQueuedRetry(
  card: Pick<ProjectBoardCard, "threadId" | "queueOrder">,
): boolean {
  return card.queueOrder !== null && card.threadId !== null;
}

/**
 * The first message of a thread started from a card: its prompt, else its title, notes and
 * unchecked checklist items.
 */
export function projectBoardCardThreadPrompt(
  card: Pick<ProjectBoardCard, "title" | "notes" | "prompt" | "checklist">,
): string {
  if (card.prompt?.trim()) return card.prompt;
  const parts = [card.title];
  if (card.notes?.trim()) parts.push(card.notes);
  const open = card.checklist.filter((item) => !item.done);
  if (open.length > 0) parts.push(open.map((item) => `- [ ] ${item.text}`).join("\n"));
  return parts.join("\n\n");
}

/** The worktree branch name for a card: its ref in lowercase, e.g. `t3-12`. */
export function projectBoardCardBranchName(
  card: Pick<ProjectBoardCard, "refPrefix" | "refNumber">,
): string {
  return formatProjectBoardCardRef(card).toLowerCase();
}

export function formatProjectBoardCardRef(
  card: Pick<ProjectBoardCard, "refPrefix" | "refNumber">,
): string {
  return `${card.refPrefix}-${card.refNumber}`;
}

/**
 * Derives a default card prefix from a project title: uppercase initials of words (split on
 * whitespace, `-`, `_`, `.`, `/` and camelCase boundaries), alphanumerics only, max 4. When fewer
 * than 2 chars, uses the first 2 alphanumerics of the title uppercased; falls back to `"PB"`.
 */
export function defaultProjectBoardCardPrefix(projectTitle: string): ProjectBoardCardPrefix {
  const words = projectTitle
    .split(/[\s\-_./]+/)
    .flatMap((token) => token.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/))
    .map((word) => word.replace(/[^A-Za-z0-9]/g, ""))
    .filter((word) => word.length > 0);

  const initials = words
    .map((word) => word[0]!)
    .join("")
    .toUpperCase()
    .slice(0, 4);
  if (initials.length >= 2) {
    return initials;
  }

  const alnum = projectTitle.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (alnum.length > 0) {
    return alnum.slice(0, 2);
  }
  return PROJECT_BOARD_CARD_PREFIX_FALLBACK;
}

/**
 * Blockers of `card` that are not in Done (archived Done cards count as Done; unknown ids are
 * ignored). Preserves the order of `card.blockedBy`.
 */
export function openProjectBoardBlockers<T extends Pick<ProjectBoardCard, "column">>(
  card: Pick<ProjectBoardCard, "blockedBy">,
  cardsById: ReadonlyMap<ProjectBoardCardId, T>,
): ReadonlyArray<T> {
  const open: T[] = [];
  for (const blockerId of card.blockedBy) {
    const blocker = cardsById.get(blockerId);
    if (blocker !== undefined && blocker.column !== "done") {
      open.push(blocker);
    }
  }
  return open;
}

/**
 * True when setting `cardId.blockedBy = blockerIds` would introduce a cycle in the dependency
 * graph (including blocking a card on itself).
 */
export function projectBoardBlockersCreateCycle(
  cards: ReadonlyArray<Pick<ProjectBoardCard, "id" | "blockedBy">>,
  cardId: ProjectBoardCardId,
  blockerIds: ReadonlyArray<ProjectBoardCardId>,
): boolean {
  const edges = new Map<ProjectBoardCardId, ReadonlyArray<ProjectBoardCardId>>();
  for (const card of cards) {
    edges.set(card.id, card.blockedBy);
  }
  const visited = new Set<ProjectBoardCardId>();
  const stack: ProjectBoardCardId[] = [...blockerIds];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === cardId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    const next = edges.get(current);
    if (next !== undefined) {
      for (const dep of next) {
        if (!visited.has(dep)) {
          stack.push(dep);
        }
      }
    }
  }
  return false;
}

export const ProjectBoardDeleteCardInput = Schema.Struct({
  cardId: ProjectBoardCardId,
});
export type ProjectBoardDeleteCardInput = typeof ProjectBoardDeleteCardInput.Type;

export const ProjectBoardSetArchivedInput = Schema.Struct({
  cardId: ProjectBoardCardId,
  archived: Schema.Boolean,
});
export type ProjectBoardSetArchivedInput = typeof ProjectBoardSetArchivedInput.Type;

export class ProjectBoardCardNotFoundError extends Schema.TaggedError<ProjectBoardCardNotFoundError>()(
  "ProjectBoardCardNotFoundError",
  { cardId: ProjectBoardCardId },
) {
  override get message(): string {
    return "This card no longer exists.";
  }
}

export class ProjectBoardProjectNotFoundError extends Schema.TaggedError<ProjectBoardProjectNotFoundError>()(
  "ProjectBoardProjectNotFoundError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return "This project no longer exists.";
  }
}

/** A linked thread must exist and belong to the card's project. */
export class ProjectBoardThreadNotInProjectError extends Schema.TaggedError<ProjectBoardThreadNotInProjectError>()(
  "ProjectBoardThreadNotInProjectError",
  { projectId: ProjectId, threadId: ThreadId },
) {
  override get message(): string {
    return "That thread is not part of this project.";
  }
}

/** The card to place above is gone, is the moved card itself, or sits in another column. */
export class ProjectBoardInvalidMoveError extends Schema.TaggedError<ProjectBoardInvalidMoveError>()(
  "ProjectBoardInvalidMoveError",
  { cardId: ProjectBoardCardId, beforeCardId: ProjectBoardCardId },
) {
  override get message(): string {
    return "The board changed before this card could be placed there.";
  }
}

/** Only cards in Done can be archived. */
export class ProjectBoardCardNotDoneError extends Schema.TaggedError<ProjectBoardCardNotDoneError>()(
  "ProjectBoardCardNotDoneError",
  { cardId: ProjectBoardCardId, column: ProjectBoardColumn },
) {
  override get message(): string {
    return "Only cards in Done can be archived.";
  }
}

export class ProjectBoardMilestoneNotFoundError extends Schema.TaggedError<ProjectBoardMilestoneNotFoundError>()(
  "ProjectBoardMilestoneNotFoundError",
  { milestoneId: ProjectBoardMilestoneId },
) {
  override get message(): string {
    return "This milestone no longer exists.";
  }
}

export class ProjectBoardMilestoneNotInProjectError extends Schema.TaggedError<ProjectBoardMilestoneNotInProjectError>()(
  "ProjectBoardMilestoneNotInProjectError",
  { projectId: ProjectId, milestoneId: ProjectBoardMilestoneId },
) {
  override get message(): string {
    return "That milestone is not part of this project.";
  }
}

export class ProjectBoardInvalidBlockerError extends Schema.TaggedError<ProjectBoardInvalidBlockerError>()(
  "ProjectBoardInvalidBlockerError",
  { cardId: ProjectBoardCardId, blockerCardId: ProjectBoardCardId },
) {
  override get message(): string {
    return "A card can only be blocked by another card in the same project.";
  }
}

export class ProjectBoardDependencyCycleError extends Schema.TaggedError<ProjectBoardDependencyCycleError>()(
  "ProjectBoardDependencyCycleError",
  { cardId: ProjectBoardCardId, blockerCardId: ProjectBoardCardId },
) {
  override get message(): string {
    return "Adding that blocker would create a circular dependency.";
  }
}

export class ProjectBoardCardBlockedError extends Schema.TaggedError<ProjectBoardCardBlockedError>()(
  "ProjectBoardCardBlockedError",
  { cardId: ProjectBoardCardId, blockerCardIds: Schema.Array(ProjectBoardCardId) },
) {
  override get message(): string {
    return "This card is blocked by another card that is not done yet.";
  }
}

export class ProjectBoardMergeError extends Schema.TaggedError<ProjectBoardMergeError>()(
  "ProjectBoardMergeError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export class ProjectBoardActionError extends Schema.TaggedError<ProjectBoardActionError>()(
  "ProjectBoardActionError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export class ProjectBoardStorageError extends Schema.TaggedError<ProjectBoardStorageError>()(
  "ProjectBoardStorageError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return "The project board could not be saved or read.";
  }
}

export const ProjectBoardError = Schema.Union([
  ProjectBoardCardNotFoundError,
  ProjectBoardProjectNotFoundError,
  ProjectBoardThreadNotInProjectError,
  ProjectBoardInvalidMoveError,
  ProjectBoardCardNotDoneError,
  ProjectBoardMilestoneNotFoundError,
  ProjectBoardMilestoneNotInProjectError,
  ProjectBoardInvalidBlockerError,
  ProjectBoardDependencyCycleError,
  ProjectBoardCardBlockedError,
  ProjectBoardMergeError,
  ProjectBoardActionError,
  ProjectBoardStorageError,
]);
export type ProjectBoardError = typeof ProjectBoardError.Type;
