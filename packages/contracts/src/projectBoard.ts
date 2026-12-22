import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PROJECT_BOARD_CARD_TITLE_MAX_LENGTH = 500;
/** Fits the longest notes, prompt and checklist an earlier build could store, merged into one text. */
export const PROJECT_BOARD_CARD_NOTES_MAX_LENGTH = 120_000;

export const ProjectBoardCardId = TrimmedNonEmptyString.check(Schema.isMaxLength(64)).pipe(
  Schema.brand("ProjectBoardCardId"),
);
export type ProjectBoardCardId = typeof ProjectBoardCardId.Type;

/** Fixed columns, in board order, shown as To Do, In Progress, In Review and Done. */
export const PROJECT_BOARD_COLUMNS = ["todo", "building", "review", "done"] as const;
export const ProjectBoardColumn = Schema.Literals(PROJECT_BOARD_COLUMNS);
export type ProjectBoardColumn = typeof ProjectBoardColumn.Type;

export const PROJECT_BOARD_PRIORITIES = ["none", "low", "medium", "high"] as const;
export const ProjectBoardPriority = Schema.Literals(PROJECT_BOARD_PRIORITIES);
export type ProjectBoardPriority = typeof ProjectBoardPriority.Type;

export const ProjectBoardCardTitle = TrimmedNonEmptyString.check(
  Schema.isMaxLength(PROJECT_BOARD_CARD_TITLE_MAX_LENGTH),
);
export const ProjectBoardCardNotes = Schema.String.check(
  Schema.isMaxLength(PROJECT_BOARD_CARD_NOTES_MAX_LENGTH),
);

/** A note about work the user plans to prompt. It never starts or controls an agent. */
export const ProjectBoardCard = Schema.Struct({
  id: ProjectBoardCardId,
  projectId: ProjectId,
  /** The card's display ID, e.g. `T3-12`. */
  ref: Schema.String,
  column: ProjectBoardColumn,
  title: ProjectBoardCardTitle,
  notes: ProjectBoardCardNotes,
  priority: ProjectBoardPriority,
  updatedAt: IsoDateTime,
});
export type ProjectBoardCard = typeof ProjectBoardCard.Type;

export const ProjectBoardListCardsInput = Schema.Struct({});

/** Every project's cards, grouped by column in board order. */
export const ProjectBoardCardList = Schema.Struct({
  cards: Schema.Array(ProjectBoardCard),
});

/** A new card lands at the bottom of its column. */
export const ProjectBoardCreateCardInput = Schema.Struct({
  projectId: ProjectId,
  column: ProjectBoardColumn,
  title: ProjectBoardCardTitle,
  notes: Schema.optionalKey(ProjectBoardCardNotes),
});
export type ProjectBoardCreateCardInput = typeof ProjectBoardCreateCardInput.Type;

export const ProjectBoardUpdateCardInput = Schema.Struct({
  cardId: ProjectBoardCardId,
  title: Schema.optionalKey(ProjectBoardCardTitle),
  notes: Schema.optionalKey(ProjectBoardCardNotes),
  priority: Schema.optionalKey(ProjectBoardPriority),
  projectId: Schema.optionalKey(ProjectId),
});
export type ProjectBoardUpdateCardInput = typeof ProjectBoardUpdateCardInput.Type;

/** Places a card in `column`, directly above `beforeCardId`, or at the bottom when null. */
export const ProjectBoardMoveCardInput = Schema.Struct({
  cardId: ProjectBoardCardId,
  column: ProjectBoardColumn,
  beforeCardId: Schema.NullOr(ProjectBoardCardId),
});
export type ProjectBoardMoveCardInput = typeof ProjectBoardMoveCardInput.Type;

export const ProjectBoardDeleteCardInput = Schema.Struct({
  cardId: ProjectBoardCardId,
});
export type ProjectBoardDeleteCardInput = typeof ProjectBoardDeleteCardInput.Type;

export const ProjectBoardSubscribeChangesInput = Schema.Struct({});

/** Emitted whenever a card changes, so open boards refetch. */
export const ProjectBoardChanged = Schema.Struct({
  revision: Schema.Int,
});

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
  ProjectBoardStorageError,
]);
export type ProjectBoardError = typeof ProjectBoardError.Type;
