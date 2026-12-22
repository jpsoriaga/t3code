import type { ProjectBoardCard, ProjectBoardColumn } from "@t3tools/contracts";
import { ProjectBoardCardId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { boardDropTarget } from "./boardDnd";

const card = (id: string, column: ProjectBoardColumn) => ({ id, column }) as ProjectBoardCard;
const cards = [card("a", "todo"), card("b", "todo"), card("c", "todo"), card("d", "review")];

function drop(cardId: string, overId: string, below = false) {
  const target = boardDropTarget({ cards, cardId: ProjectBoardCardId.make(cardId), overId, below });
  return target && [target.column, target.beforeCardId];
}

describe("boardDropTarget", () => {
  it("takes the slot of the card it is over within its column", () => {
    expect(drop("a", "b")).toEqual(["todo", "c"]);
    expect(drop("a", "c")).toEqual(["todo", null]);
    expect(drop("c", "a")).toEqual(["todo", "a"]);
    expect(drop("b", "b")).toEqual(["todo", "c"]);
  });

  it("lands above or below a card in another column, or at the end of a column", () => {
    expect(drop("d", "b")).toEqual(["todo", "b"]);
    expect(drop("d", "b", true)).toEqual(["todo", "c"]);
    expect(drop("a", "review")).toEqual(["review", null]);
    expect(drop("a", "done")).toEqual(["done", null]);
    expect(drop("a", "gone")).toBeNull();
  });
});
