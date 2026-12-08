import { closestCorners, pointerWithin, type CollisionDetection } from "@dnd-kit/core";
import {
  PROJECT_BOARD_COLUMNS,
  ProjectBoardMilestoneId,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectBoardColumn,
  type ProjectId,
} from "@t3tools/contracts";

const COLUMN_DROPPABLE_PREFIX = "column:";
const MILESTONE_DROPPABLE_PREFIX = "milestone:";
const NO_MILESTONE_KEY = "none";

export interface ProjectBoardPlacement {
  readonly column: ProjectBoardColumn;
  readonly beforeCardId: ProjectBoardCardId | null;
  readonly milestoneId?: ProjectBoardMilestoneId | null | undefined;
}

export function boardColumnDroppableId(column: ProjectBoardColumn): string {
  return `${COLUMN_DROPPABLE_PREFIX}${column}`;
}

export function parseBoardColumnDroppableId(id: string): ProjectBoardColumn | null {
  if (!id.startsWith(COLUMN_DROPPABLE_PREFIX)) return null;
  const candidate = id.slice(COLUMN_DROPPABLE_PREFIX.length);
  return PROJECT_BOARD_COLUMNS.includes(candidate as ProjectBoardColumn)
    ? (candidate as ProjectBoardColumn)
    : null;
}

export function boardMilestoneDroppableId(milestoneId: ProjectBoardMilestoneId | null): string {
  return `${MILESTONE_DROPPABLE_PREFIX}${milestoneId ?? NO_MILESTONE_KEY}`;
}

export function parseBoardMilestoneDroppableId(
  id: string,
): { readonly milestoneId: ProjectBoardMilestoneId | null } | null {
  if (!id.startsWith(MILESTONE_DROPPABLE_PREFIX)) return null;
  const raw = id.slice(MILESTONE_DROPPABLE_PREFIX.length);
  if (!raw) return null;
  return {
    milestoneId: raw === NO_MILESTONE_KEY ? null : ProjectBoardMilestoneId.make(raw),
  };
}

/**
 * Prefers the pointer's direct target (a card other than the dragged card, else a milestone group,
 * else a column) so empty milestone groups in Todo receive drops instead of losing to a nearby
 * card or the enclosing column. Falls back to `closestCorners` for keyboard drags or when the
 * pointer is outside any droppable.
 */
export const boardCollisionDetection: CollisionDetection = (args) => {
  const pointerCollisions = pointerWithin(args);
  if (pointerCollisions.length > 0) {
    const activeId = String(args.active.id);
    const cardTargets = pointerCollisions.filter((collision) => {
      const id = String(collision.id);
      return (
        id !== activeId &&
        parseBoardColumnDroppableId(id) === null &&
        parseBoardMilestoneDroppableId(id) === null
      );
    });
    if (cardTargets.length > 0) return cardTargets;

    const milestoneTargets = pointerCollisions.filter(
      (collision) => parseBoardMilestoneDroppableId(String(collision.id)) !== null,
    );
    if (milestoneTargets.length > 0) return milestoneTargets;

    const columnTargets = pointerCollisions.filter(
      (collision) => parseBoardColumnDroppableId(String(collision.id)) !== null,
    );
    if (columnTargets.length > 0) return columnTargets;

    return pointerCollisions;
  }
  return closestCorners(args);
};

function currentCardPlacement(
  cards: ReadonlyArray<ProjectBoardCard>,
  cardId: ProjectBoardCardId,
): ProjectBoardPlacement | null {
  const card = cards.find((item) => item.id === cardId);
  if (card === undefined) return null;
  const columnCards = cards.filter((item) => item.column === card.column);
  const index = columnCards.findIndex((item) => item.id === cardId);
  const next = columnCards[index + 1];
  return {
    column: card.column,
    beforeCardId: next ? next.id : null,
    milestoneId: card.milestoneId,
  };
}

function placementsEqual(
  left: ProjectBoardPlacement | null,
  right: ProjectBoardPlacement | null,
): boolean {
  if (left === null || right === null) return left === right;
  if (left.column !== right.column || left.beforeCardId !== right.beforeCardId) {
    return false;
  }
  if (right.milestoneId !== undefined && left.milestoneId !== right.milestoneId) {
    return false;
  }
  return true;
}

export function computeBoardCardDropPlacement(input: {
  readonly displayCards: ReadonlyArray<ProjectBoardCard>;
  readonly activeCardId: ProjectBoardCardId;
  readonly overId: string | null;
  readonly isBelowOverCenter?: boolean;
}): ProjectBoardPlacement | null {
  const { displayCards, activeCardId, overId, isBelowOverCenter = false } = input;
  if (overId === null) return null;
  const activeCard = displayCards.find((card) => card.id === activeCardId);
  if (activeCard === undefined) return null;

  const overMilestone = parseBoardMilestoneDroppableId(overId);
  if (overMilestone !== null) {
    return {
      column: "todo",
      beforeCardId: null,
      milestoneId: overMilestone.milestoneId,
    };
  }

  const overColumn = parseBoardColumnDroppableId(overId);
  if (overColumn !== null) {
    return { column: overColumn, beforeCardId: null };
  }

  const overCard = displayCards.find((card) => card.id === overId);
  if (overCard === undefined) return null;

  const targetColumn = overCard.column;
  const milestoneUpdate =
    targetColumn === "todo" && overCard.projectId === activeCard.projectId
      ? { milestoneId: overCard.milestoneId }
      : {};
  const columnCards = displayCards.filter((card) => card.column === targetColumn);

  if (activeCard.column === targetColumn) {
    const oldIndex = columnCards.findIndex((card) => card.id === activeCardId);
    const newIndex = columnCards.findIndex((card) => card.id === overCard.id);
    if (oldIndex === -1 || newIndex === -1) return null;
    const reordered = [...columnCards];
    const [moved] = reordered.splice(oldIndex, 1);
    if (moved === undefined) return null;
    reordered.splice(newIndex, 0, moved);
    const next = reordered[newIndex + 1];
    return {
      column: targetColumn,
      beforeCardId: next ? next.id : null,
      ...milestoneUpdate,
    };
  }

  const overIndex = columnCards.findIndex((card) => card.id === overCard.id);
  if (overIndex === -1) {
    return { column: targetColumn, beforeCardId: null, ...milestoneUpdate };
  }
  const next = isBelowOverCenter ? columnCards[overIndex + 1] : columnCards[overIndex];
  return {
    column: targetColumn,
    beforeCardId: next ? next.id : null,
    ...milestoneUpdate,
  };
}

/**
 * Resolves the final `{ column, beforeCardId }` for a drop, or returns `null` when the card
 * ended up in the exact slot it started from.
 */
export function resolveBoardCardDrop(input: {
  readonly committedCards: ReadonlyArray<ProjectBoardCard>;
  readonly displayCards: ReadonlyArray<ProjectBoardCard>;
  readonly activeCardId: ProjectBoardCardId;
  readonly overId: string | null;
  readonly isBelowOverCenter?: boolean;
}): ProjectBoardPlacement | null {
  const computed = computeBoardCardDropPlacement(input);
  if (computed === null) return null;
  const current = currentCardPlacement(input.committedCards, input.activeCardId);
  const next: ProjectBoardPlacement =
    computed.milestoneId !== undefined &&
    current !== null &&
    computed.milestoneId === current.milestoneId
      ? { column: computed.column, beforeCardId: computed.beforeCardId }
      : computed;
  if (placementsEqual(current, next)) return null;
  return next;
}

/**
 * Translates a visual drop placement in a mixed-project column into the same-project anchor
 * `moveCard` expects: the first card of `projectId` at or below `placement.beforeCardId` in
 * `placement.column`, or null when none exists.
 */
export function resolveSameProjectBeforeCardId(input: {
  readonly displayCards: ReadonlyArray<ProjectBoardCard>;
  readonly activeCardId: ProjectBoardCardId;
  readonly projectId: ProjectId;
  readonly placement: ProjectBoardPlacement;
}): ProjectBoardCardId | null {
  const { displayCards, activeCardId, projectId, placement } = input;
  if (placement.beforeCardId === null) return null;
  const columnCards = displayCards.filter(
    (card) => card.column === placement.column && card.id !== activeCardId,
  );
  const startIndex = columnCards.findIndex((card) => card.id === placement.beforeCardId);
  if (startIndex === -1) return null;
  for (let index = startIndex; index < columnCards.length; index += 1) {
    const candidate = columnCards[index];
    if (candidate !== undefined && candidate.projectId === projectId) {
      return candidate.id;
    }
  }
  return null;
}
