import { closestCorners, pointerWithin, type CollisionDetection } from "@dnd-kit/core";
import {
  PROJECT_BOARD_COLUMNS,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectBoardColumn,
  type ProjectBoardMoveCardInput,
} from "@t3tools/contracts";

/** The column a droppable stands for: the column itself, or the one its card is in. */
export function columnOfDroppable(
  cards: ReadonlyArray<ProjectBoardCard>,
  id: string,
): ProjectBoardColumn | null {
  return (
    PROJECT_BOARD_COLUMNS.find((column) => column === id) ??
    cards.find((card) => card.id === id)?.column ??
    null
  );
}

/**
 * Prefers another card under the pointer, then the column under it. Keyboard drags, and a pointer
 * outside every column, use the closest corners.
 */
export const boardCollisionDetection: CollisionDetection = (args) => {
  const hits = pointerWithin(args).filter(({ id }) => id !== args.active.id);
  if (hits.length === 0) return closestCorners(args);
  const cards = hits.filter(({ id }) => !PROJECT_BOARD_COLUMNS.some((column) => column === id));
  return cards.length > 0 ? cards : hits;
};

/** Where dropping `cardId` on `overId` puts it, or null when that is nowhere. */
export function boardDropTarget(input: {
  readonly cards: ReadonlyArray<ProjectBoardCard>;
  readonly cardId: ProjectBoardCardId;
  readonly overId: string;
  /** The dragged card's middle is below the middle of what it is over. */
  readonly below: boolean;
}): ProjectBoardMoveCardInput | null {
  const { cards, cardId, overId, below } = input;
  const column = columnOfDroppable(cards, overId);
  if (column === null) return null;
  const inColumn = cards.filter((card) => card.column === column);
  const overIndex = inColumn.findIndex((card) => card.id === overId);
  if (overIndex === -1) return { cardId, column, beforeCardId: null };
  const activeIndex = inColumn.findIndex((card) => card.id === cardId);
  // Within its own column the card takes the slot it is over, as the sortable list previews.
  const after = activeIndex === -1 ? below : overIndex >= activeIndex;
  const next = inColumn[after ? overIndex + 1 : overIndex];
  return { cardId, column, beforeCardId: next?.id ?? null };
}
