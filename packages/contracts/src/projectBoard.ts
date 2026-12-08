import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PROJECT_BOARD_CARD_TITLE_MAX_LENGTH = 200;
export const PROJECT_BOARD_CARD_NOTES_MAX_LENGTH = 10_000;
export const PROJECT_BOARD_CARD_PROMPT_MAX_LENGTH = 50_000;
export const PROJECT_BOARD_LABEL_MAX_LENGTH = 32;
export const PROJECT_BOARD_CARD_MAX_LABELS = 5;
export const PROJECT_BOARD_CHECKLIST_ITEM_MAX_LENGTH = 500;
export const PROJECT_BOARD_CARD_MAX_CHECKLIST_ITEMS = 100;
export const PROJECT_BOARD_AUTO_ARCHIVE_DAYS = 7;

export const ProjectBoardCardId = TrimmedNonEmptyString.check(Schema.isMaxLength(64)).pipe(
  Schema.brand("ProjectBoardCardId"),
);
export type ProjectBoardCardId = typeof ProjectBoardCardId.Type;

/** Fixed columns, in board order. */
export const PROJECT_BOARD_COLUMNS = ["todo", "doing", "done"] as const;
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

export const ProjectBoardCard = Schema.Struct({
  id: ProjectBoardCardId,
  projectId: ProjectId,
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
  doneAt: Schema.NullOr(IsoDateTime),
  archivedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ProjectBoardCard = typeof ProjectBoardCard.Type;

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
});
export type ProjectBoardUpdateCardInput = typeof ProjectBoardUpdateCardInput.Type;

/**
 * Places a card in `column`, directly above `beforeCardId`. Omitted or null places it at the
 * bottom. Works within a column too, to reorder.
 */
export const ProjectBoardMoveCardInput = Schema.Struct({
  cardId: ProjectBoardCardId,
  column: ProjectBoardColumn,
  beforeCardId: Schema.optionalKey(Schema.NullOr(ProjectBoardCardId)),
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
 * Records a thread just started from the card: links it and moves the card to the bottom of
 * Doing, in one step.
 */
export const ProjectBoardLinkStartedThreadInput = Schema.Struct({
  cardId: ProjectBoardCardId,
  threadId: ThreadId,
});
export type ProjectBoardLinkStartedThreadInput = typeof ProjectBoardLinkStartedThreadInput.Type;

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
  ProjectBoardStorageError,
]);
export type ProjectBoardError = typeof ProjectBoardError.Type;
