import { applyProjectBoardMoves } from "@t3tools/client-runtime/state/project-board";
import {
  ProjectBoardCardId,
  ProjectId,
  type ProjectBoardCard,
  type ProjectBoardColumn,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  boardColumnDroppableId,
  computeBoardCardDropPlacement,
  resolveBoardCardDrop,
} from "./projectBoardDnd";

const PROJECT_ID = ProjectId.make("project-1");
const id = ProjectBoardCardId.make;

function makeCard(cardId: string, column: ProjectBoardColumn): ProjectBoardCard {
  return {
    id: id(cardId),
    projectId: PROJECT_ID,
    column,
    position: 0,
    title: cardId,
    notes: null,
    threadId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const BOARD: ReadonlyArray<ProjectBoardCard> = [
  makeCard("a", "todo"),
  makeCard("b", "todo"),
  makeCard("c", "todo"),
  makeCard("d", "doing"),
  makeCard("e", "doing"),
];

describe("projectBoardDnd", () => {
  it("computes beforeCardId for within-column reorder up, down, and to bottom", () => {
    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards: BOARD,
        activeCardId: id("c"),
        overId: id("a"),
      }),
    ).toEqual({ column: "todo", beforeCardId: id("a") });

    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards: BOARD,
        activeCardId: id("a"),
        overId: id("b"),
      }),
    ).toEqual({ column: "todo", beforeCardId: id("c") });

    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards: BOARD,
        activeCardId: id("a"),
        overId: id("c"),
      }),
    ).toEqual({ column: "todo", beforeCardId: null });
  });

  it("skips no-op drops that leave the card in the same placement", () => {
    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards: BOARD,
        activeCardId: id("a"),
        overId: id("a"),
      }),
    ).toBeNull();

    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards: BOARD,
        activeCardId: id("c"),
        overId: boardColumnDroppableId("todo"),
      }),
    ).toBeNull();

    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards: BOARD,
        activeCardId: id("a"),
        overId: null,
      }),
    ).toBeNull();
  });

  it("supports dropping into another column above/below a card and into an empty column", () => {
    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards: BOARD,
        activeCardId: id("a"),
        overId: id("d"),
        isBelowOverCenter: false,
      }),
    ).toEqual({ column: "doing", beforeCardId: id("d") });

    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards: BOARD,
        activeCardId: id("a"),
        overId: id("d"),
        isBelowOverCenter: true,
      }),
    ).toEqual({ column: "doing", beforeCardId: id("e") });

    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards: BOARD,
        activeCardId: id("a"),
        overId: id("e"),
        isBelowOverCenter: true,
      }),
    ).toEqual({ column: "doing", beforeCardId: null });

    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards: BOARD,
        activeCardId: id("a"),
        overId: boardColumnDroppableId("done"),
      }),
    ).toEqual({ column: "done", beforeCardId: null });
  });

  it("resolves cross-column preview drops accurately even when overId is the dragged card", () => {
    const preview = computeBoardCardDropPlacement({
      displayCards: BOARD,
      activeCardId: id("a"),
      overId: id("d"),
      isBelowOverCenter: false,
    });
    expect(preview).toEqual({ column: "doing", beforeCardId: id("d") });

    const displayCards = applyProjectBoardMoves(BOARD, [
      { cardId: id("a"), column: preview!.column, beforeCardId: preview!.beforeCardId },
    ]);

    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards,
        activeCardId: id("a"),
        overId: id("a"),
      }),
    ).toEqual({ column: "doing", beforeCardId: id("d") });

    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards,
        activeCardId: id("a"),
        overId: id("e"),
      }),
    ).toEqual({ column: "doing", beforeCardId: null });
  });
});
