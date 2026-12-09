import type { ClientRect, DroppableContainer } from "@dnd-kit/core";
import { applyProjectBoardMoves } from "@t3tools/client-runtime/state/project-board";
import {
  ProjectBoardCardId,
  ProjectBoardMilestoneId,
  ProjectId,
  type ProjectBoardCard,
  type ProjectBoardColumn,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  boardCollisionDetection,
  boardColumnDroppableId,
  boardMilestoneDroppableId,
  computeBoardCardDropPlacement,
  resolveBoardCardDrop,
  resolveSameProjectBeforeCardId,
} from "./projectBoardDnd";

const PROJECT_ID = ProjectId.make("project-1");
const OTHER_PROJECT_ID = ProjectId.make("project-2");
const id = ProjectBoardCardId.make;

function makeCard(
  cardId: string,
  column: ProjectBoardColumn,
  projectId: ProjectId = PROJECT_ID,
): ProjectBoardCard {
  return {
    id: id(cardId),
    projectId,
    refPrefix: "T3",
    refNumber: 1,
    column,
    position: 0,
    title: cardId,
    notes: null,
    prompt: null,
    threadLinkedAt: null,
    reviewedAt: null,
    threadId: null,
    priority: "none",
    labels: [],
    checklist: [],
    milestoneId: null,
    blockedBy: [],
    branch: null,
    baseBranch: null,
    launchState: null,
    launchError: null,
    buildingSince: null,
    mergeConflictAt: null,
    queueOrder: null,
    doneAt: null,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const BOARD: ReadonlyArray<ProjectBoardCard> = [
  makeCard("a", "todo"),
  makeCard("b", "todo"),
  makeCard("c", "todo"),
  makeCard("d", "building"),
  makeCard("e", "building"),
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
    ).toEqual({ column: "building", beforeCardId: id("d") });

    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards: BOARD,
        activeCardId: id("a"),
        overId: id("d"),
        isBelowOverCenter: true,
      }),
    ).toEqual({ column: "building", beforeCardId: id("e") });

    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards: BOARD,
        activeCardId: id("a"),
        overId: id("e"),
        isBelowOverCenter: true,
      }),
    ).toEqual({ column: "building", beforeCardId: null });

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
    expect(preview).toEqual({ column: "building", beforeCardId: id("d") });

    const displayCards = applyProjectBoardMoves(BOARD, [
      {
        cardId: id("a"),
        projectId: PROJECT_ID,
        column: preview!.column,
        beforeCardId: preview!.beforeCardId,
      },
    ]);

    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards,
        activeCardId: id("a"),
        overId: id("a"),
      }),
    ).toEqual({ column: "building", beforeCardId: id("d") });

    expect(
      resolveBoardCardDrop({
        committedCards: BOARD,
        displayCards,
        activeCardId: id("a"),
        overId: id("e"),
      }),
    ).toEqual({ column: "building", beforeCardId: null });
  });

  it("resolves same-project beforeCardId in a mixed-project column", () => {
    const mixed: ReadonlyArray<ProjectBoardCard> = [
      makeCard("a0", "todo", PROJECT_ID),
      makeCard("b1", "building", OTHER_PROJECT_ID),
      makeCard("a1", "building", PROJECT_ID),
      makeCard("b2", "building", OTHER_PROJECT_ID),
      makeCard("a2", "building", PROJECT_ID),
      makeCard("b3", "building", OTHER_PROJECT_ID),
    ];

    expect(
      resolveSameProjectBeforeCardId({
        displayCards: mixed,
        activeCardId: id("a0"),
        projectId: PROJECT_ID,
        placement: { column: "building", beforeCardId: id("b1") },
      }),
    ).toBe(id("a1"));

    expect(
      resolveSameProjectBeforeCardId({
        displayCards: mixed,
        activeCardId: id("a0"),
        projectId: PROJECT_ID,
        placement: { column: "building", beforeCardId: id("b2") },
      }),
    ).toBe(id("a2"));

    expect(
      resolveSameProjectBeforeCardId({
        displayCards: mixed,
        activeCardId: id("a0"),
        projectId: PROJECT_ID,
        placement: { column: "building", beforeCardId: id("b3") },
      }),
    ).toBeNull();

    expect(
      resolveSameProjectBeforeCardId({
        displayCards: mixed,
        activeCardId: id("a0"),
        projectId: PROJECT_ID,
        placement: { column: "building", beforeCardId: null },
      }),
    ).toBeNull();
  });

  it("prefers empty milestone droppables over the column and ignores the dragged card itself", () => {
    const milestoneId = ProjectBoardMilestoneId.make("m-empty");
    const makeRect = (top: number, bottom: number): ClientRect => ({
      top,
      bottom,
      left: 0,
      right: 300,
      width: 300,
      height: bottom - top,
    });
    const makeContainer = (droppableId: string): DroppableContainer =>
      ({ id: droppableId }) as unknown as DroppableContainer;

    const droppableRects = new Map<string, ClientRect>([
      [boardColumnDroppableId("todo"), makeRect(0, 600)],
      [boardMilestoneDroppableId(milestoneId), makeRect(100, 180)],
      [id("a"), makeRect(120, 170)],
      [id("b"), makeRect(220, 300)],
    ]);
    const droppableContainers = [...droppableRects.keys()].map(makeContainer);
    const active = { id: id("a") } as unknown as Parameters<
      typeof boardCollisionDetection
    >[0]["active"];
    const collisionRect = makeRect(120, 170);

    // Pointer inside empty milestone group (even if active card preview is there) picks the milestone group.
    const overEmptyMilestone = boardCollisionDetection({
      active,
      collisionRect,
      droppableRects,
      droppableContainers,
      pointerCoordinates: { x: 150, y: 140 },
    });
    expect(overEmptyMilestone[0]?.id).toBe(boardMilestoneDroppableId(milestoneId));

    // Pointer inside another card prefers that card over the column.
    const overOtherCard = boardCollisionDetection({
      active,
      collisionRect,
      droppableRects,
      droppableContainers,
      pointerCoordinates: { x: 150, y: 250 },
    });
    expect(overOtherCard[0]?.id).toBe(id("b"));

    // Keyboard drag (no pointerCoordinates) falls back to closestCorners.
    const keyboardCollisions = boardCollisionDetection({
      active,
      collisionRect: makeRect(220, 300),
      droppableRects,
      droppableContainers,
      pointerCoordinates: null,
    });
    expect(keyboardCollisions.length).toBeGreaterThan(0);
  });

  it("resolves dropping a card into an empty milestone group (and after dragPreview moved it there)", () => {
    const m1 = ProjectBoardMilestoneId.make("m-1");
    const m2 = ProjectBoardMilestoneId.make("m-2");
    const committed: ReadonlyArray<ProjectBoardCard> = [
      { ...makeCard("a", "todo"), milestoneId: m1 },
      { ...makeCard("b", "todo"), milestoneId: m1 },
    ];

    // Direct drop onto empty milestone group m2
    expect(
      resolveBoardCardDrop({
        committedCards: committed,
        displayCards: committed,
        activeCardId: id("a"),
        overId: boardMilestoneDroppableId(m2),
      }),
    ).toEqual({ column: "todo", beforeCardId: null, milestoneId: m2 });

    // Even if dragPreview already moved card a into m2 and overId lands on a itself
    const previewed = applyProjectBoardMoves(committed, [
      {
        cardId: id("a"),
        projectId: PROJECT_ID,
        column: "todo",
        beforeCardId: null,
        milestoneId: m2,
      },
    ]);
    expect(
      resolveBoardCardDrop({
        committedCards: committed,
        displayCards: previewed,
        activeCardId: id("a"),
        overId: id("a"),
      }),
    ).toEqual({ column: "todo", beforeCardId: null, milestoneId: m2 });

    // Drop into "No milestone" clears milestoneId to null
    expect(
      resolveBoardCardDrop({
        committedCards: committed,
        displayCards: committed,
        activeCardId: id("a"),
        overId: boardMilestoneDroppableId(null),
      }),
    ).toEqual({ column: "todo", beforeCardId: null, milestoneId: null });
  });
});
