import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import {
  ProjectBoardCardId,
  ProjectBoardCardLabels,
  ProjectBoardChecklistItemId,
  ProjectId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectBoardCards from "../persistence/ProjectBoardCards.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectBoard from "./ProjectBoard.ts";

const PROJECT = ProjectId.make("project-a");
const OTHER_PROJECT = ProjectId.make("project-b");
const MISSING_PROJECT = ProjectId.make("project-missing");
const THREAD = ThreadId.make("thread-a");
const OTHER_THREAD = ThreadId.make("thread-b");
const MISSING_CARD = ProjectBoardCardId.make("card-missing");

const projects = new Set<ProjectId>([PROJECT, OTHER_PROJECT]);
const threadProjects = new Map<ThreadId, ProjectId>([
  [THREAD, PROJECT],
  [OTHER_THREAD, OTHER_PROJECT],
]);

let randomSeed = 0;

const layer = ProjectBoard.layer.pipe(
  Layer.provide(ProjectBoardCards.layer),
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(
        SecureRandom.SecureRandom,
        SecureRandom.make((size) => new Uint8Array(size).fill(++randomSeed)),
      ),
      Layer.mock(ProjectStore.ProjectStoreV2)({
        get: (projectId) =>
          Effect.succeed(
            projects.has(projectId)
              ? Option.some({ projectId } as ProjectStore.ProjectRow)
              : Option.none(),
          ),
      }),
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadShell: (threadId) => {
          const projectId = threadProjects.get(threadId);
          return Effect.succeed(
            projectId === undefined
              ? null
              : ({ id: threadId, projectId } as OrchestrationV2ThreadShell),
          );
        },
      }),
    ),
  ),
  Layer.provide(SqlitePersistence.layerMemory),
);

describe("ProjectBoard.createCard", () => {
  it.effect("appends each card to the bottom of its own project's column", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const first = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "One" });
      const second = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "Two" });
      const doing = yield* board.createCard({
        projectId: PROJECT,
        column: "doing",
        title: "Three",
      });
      const elsewhere = yield* board.createCard({
        projectId: OTHER_PROJECT,
        column: "todo",
        title: "Other",
      });

      expect(first).toMatchObject({
        projectId: PROJECT,
        column: "todo",
        title: "One",
        notes: null,
        threadId: null,
        priority: "none",
        labels: [],
      });
      expect(first.createdAt).toBe(first.updatedAt);
      expect(second.position).toBeGreaterThan(first.position);
      expect(doing.position).toBe(first.position);
      expect(elsewhere.position).toBe(first.position);
      expect(new Set([first.id, second.id, doing.id, elsewhere.id]).size).toBe(4);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps notes and a thread of the same project, and drops blank notes", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const linked = yield* board.createCard({
        projectId: PROJECT,
        column: "doing",
        title: "Linked",
        notes: "Remember the edge case",
        threadId: THREAD,
      });
      const blank = yield* board.createCard({
        projectId: PROJECT,
        column: "todo",
        title: "Blank notes",
        notes: "   ",
      });

      expect(linked).toMatchObject({ notes: "Remember the edge case", threadId: THREAD });
      expect(blank.notes).toBeNull();
    }).pipe(Effect.provide(layer)),
  );

  it.effect("rejects a missing project and a thread from another project", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const missing = yield* board
        .createCard({ projectId: MISSING_PROJECT, column: "todo", title: "Lost" })
        .pipe(Effect.flip);
      const foreign = yield* board
        .createCard({ projectId: PROJECT, column: "todo", title: "Wrong", threadId: OTHER_THREAD })
        .pipe(Effect.flip);

      expect(missing._tag).toBe("ProjectBoardProjectNotFoundError");
      expect(foreign._tag).toBe("ProjectBoardThreadNotInProjectError");
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "stores priority and normalizes labels by trimming and deduplicating case-insensitively",
    () =>
      Effect.gen(function* () {
        const board = yield* ProjectBoard.ProjectBoard;
        const created = yield* board.createCard({
          projectId: PROJECT,
          column: "todo",
          title: "Tagged",
          priority: "high",
          labels: [" Bug ", "frontend", "BUG", "Frontend"],
        });

        expect(created.priority).toBe("high");
        expect(created.labels).toEqual(["Bug", "frontend"]);

        const kept = yield* board.updateCard({
          cardId: created.id,
          title: "Still tagged",
        });
        expect(kept.priority).toBe("high");
        expect(kept.labels).toEqual(["Bug", "frontend"]);

        const updated = yield* board.updateCard({
          cardId: created.id,
          priority: "low",
          labels: ["UX", "ux", "Backend"],
        });
        expect(updated.priority).toBe("low");
        expect(updated.labels).toEqual(["UX", "Backend"]);
      }).pipe(Effect.provide(layer)),
  );

  it("rejects more than 5 labels at the schema level", () => {
    const decode = Schema.decodeUnknownSync(ProjectBoardCardLabels);
    expect(decode(["a", "b", "c", "d", "e"])).toEqual(["a", "b", "c", "d", "e"]);
    expect(() => decode(["a", "b", "c", "d", "e", "f"])).toThrow();
  });
});

describe("ProjectBoard.listCards", () => {
  it.effect("lists cards ordered by column then position and isolates by project", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const done1 = yield* board.createCard({
        projectId: PROJECT,
        column: "done",
        title: "Done 1",
      });
      const todo1 = yield* board.createCard({
        projectId: PROJECT,
        column: "todo",
        title: "Todo 1",
      });
      const doing1 = yield* board.createCard({
        projectId: PROJECT,
        column: "doing",
        title: "Doing 1",
      });
      const todo2 = yield* board.createCard({
        projectId: PROJECT,
        column: "todo",
        title: "Todo 2",
      });
      yield* board.createCard({ projectId: OTHER_PROJECT, column: "todo", title: "Other" });

      const listed = yield* board.listCards({ projectId: PROJECT });
      expect(listed.cards.map((card) => card.id)).toEqual([
        todo1.id,
        todo2.id,
        doing1.id,
        done1.id,
      ]);

      const otherListed = yield* board.listCards({ projectId: OTHER_PROJECT });
      expect(otherListed.cards.map((card) => card.title)).toEqual(["Other"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("rejects listing a missing project", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const missing = yield* board.listCards({ projectId: MISSING_PROJECT }).pipe(Effect.flip);
      expect(missing._tag).toBe("ProjectBoardProjectNotFoundError");
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard.listAllCards", () => {
  it.effect("lists cards across all projects ordered by column, position, then card id", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const doneA = yield* board.createCard({
        projectId: PROJECT,
        column: "done",
        title: "Done A",
      });
      const todoB = yield* board.createCard({
        projectId: OTHER_PROJECT,
        column: "todo",
        title: "Todo B",
      });
      const doingA = yield* board.createCard({
        projectId: PROJECT,
        column: "doing",
        title: "Doing A",
      });
      const todoA = yield* board.createCard({
        projectId: PROJECT,
        column: "todo",
        title: "Todo A",
      });
      const todoA2 = yield* board.createCard({
        projectId: PROJECT,
        column: "todo",
        title: "Todo A2",
      });

      const listed = yield* board.listAllCards();
      const firstTodoIds = [todoB.id, todoA.id].toSorted();
      expect(listed.cards.map((card) => card.id)).toEqual([
        ...firstTodoIds,
        todoA2.id,
        doingA.id,
        doneA.id,
      ]);
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard.openCardCounts", () => {
  it.effect("counts todo and doing cards per project and omits done-only or empty projects", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      expect(yield* board.openCardCounts()).toEqual({ counts: [] });

      const todo1 = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "Todo" });
      yield* board.createCard({ projectId: PROJECT, column: "doing", title: "Doing" });
      yield* board.createCard({ projectId: PROJECT, column: "done", title: "Done" });
      yield* board.createCard({ projectId: OTHER_PROJECT, column: "done", title: "Other done" });

      expect(yield* board.openCardCounts()).toEqual({
        counts: [{ projectId: PROJECT, count: 2 }],
      });

      yield* board.moveCard({ cardId: todo1.id, column: "done" });
      yield* board.createCard({ projectId: OTHER_PROJECT, column: "todo", title: "Other todo" });

      const { counts } = yield* board.openCardCounts();
      expect(new Map(counts.map((entry) => [entry.projectId, entry.count]))).toEqual(
        new Map([
          [PROJECT, 1],
          [OTHER_PROJECT, 1],
        ]),
      );
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard.updateCard", () => {
  it.effect(
    "partially updates fields, clears notes, links/unlinks threads, and bumps updatedAt",
    () =>
      Effect.gen(function* () {
        const board = yield* ProjectBoard.ProjectBoard;
        const card = yield* board.createCard({
          projectId: PROJECT,
          column: "todo",
          title: "Original",
          notes: "Initial notes",
        });

        yield* TestClock.adjust("5 seconds");
        const renamed = yield* board.updateCard({
          cardId: card.id,
          title: "Renamed",
          threadId: THREAD,
        });
        expect(renamed).toMatchObject({
          id: card.id,
          title: "Renamed",
          notes: "Initial notes",
          threadId: THREAD,
        });
        expect(renamed.updatedAt).not.toBe(card.updatedAt);

        yield* TestClock.adjust("5 seconds");
        const cleared = yield* board.updateCard({
          cardId: card.id,
          notes: null,
          threadId: null,
        });
        expect(cleared).toMatchObject({
          title: "Renamed",
          notes: null,
          threadId: null,
        });

        const blanked = yield* board.updateCard({
          cardId: card.id,
          notes: "   ",
        });
        expect(blanked.notes).toBeNull();
      }).pipe(Effect.provide(layer)),
  );

  it.effect("rejects a foreign thread and an unknown card", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "Card" });

      const foreign = yield* board
        .updateCard({ cardId: card.id, threadId: OTHER_THREAD })
        .pipe(Effect.flip);
      const missing = yield* board
        .updateCard({ cardId: MISSING_CARD, title: "Nope" })
        .pipe(Effect.flip);

      expect(foreign._tag).toBe("ProjectBoardThreadNotInProjectError");
      expect(missing._tag).toBe("ProjectBoardCardNotFoundError");
    }).pipe(Effect.provide(layer)),
  );
});

const columnTitles = (
  board: ProjectBoard.ProjectBoard["Service"],
  column: "todo" | "doing" | "done",
) =>
  board
    .listCards({ projectId: PROJECT })
    .pipe(
      Effect.map(({ cards }) =>
        cards.filter((card) => card.column === column).map((card) => card.title),
      ),
    );

const createColumn = (
  board: ProjectBoard.ProjectBoard["Service"],
  column: "todo" | "doing" | "done",
  titles: ReadonlyArray<string>,
) => Effect.forEach(titles, (title) => board.createCard({ projectId: PROJECT, column, title }));

describe("ProjectBoard.moveCard", () => {
  it.effect("moves a card to the bottom of another column and bumps updatedAt", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const [todo] = yield* createColumn(board, "todo", ["Move me"]);
      const [doing] = yield* createColumn(board, "doing", ["Already doing"]);

      yield* TestClock.adjust("5 seconds");
      const moved = yield* board.moveCard({ cardId: todo!.id, column: "doing" });
      expect(moved.column).toBe("doing");
      expect(moved.position).toBeGreaterThan(doing!.position);
      expect(moved.updatedAt).not.toBe(todo!.updatedAt);
      expect(yield* columnTitles(board, "doing")).toEqual(["Already doing", "Move me"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("places a card above another card in a different column", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const [card] = yield* createColumn(board, "todo", ["Card"]);
      const [, b] = yield* createColumn(board, "doing", ["A", "B", "C"]);

      yield* board.moveCard({ cardId: card!.id, column: "doing", beforeCardId: b!.id });
      expect(yield* columnTitles(board, "doing")).toEqual(["A", "Card", "B", "C"]);
      expect(yield* columnTitles(board, "todo")).toEqual([]);

      const [top] = yield* createColumn(board, "todo", ["Top"]);
      const [a] = (yield* board.listCards({ projectId: PROJECT })).cards.filter(
        (c) => c.title === "A",
      );
      yield* board.moveCard({ cardId: top!.id, column: "doing", beforeCardId: a!.id });
      expect(yield* columnTitles(board, "doing")).toEqual(["Top", "A", "Card", "B", "C"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("reorders within a column up, down, and to the bottom", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const [a, b, c, d] = yield* createColumn(board, "todo", ["A", "B", "C", "D"]);

      yield* board.moveCard({ cardId: d!.id, column: "todo", beforeCardId: b!.id });
      expect(yield* columnTitles(board, "todo")).toEqual(["A", "D", "B", "C"]);

      yield* board.moveCard({ cardId: a!.id, column: "todo", beforeCardId: c!.id });
      expect(yield* columnTitles(board, "todo")).toEqual(["D", "B", "A", "C"]);

      yield* board.moveCard({ cardId: d!.id, column: "todo" });
      expect(yield* columnTitles(board, "todo")).toEqual(["B", "A", "C", "D"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("leaves a card that is already in the requested slot untouched", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const [a, b] = yield* createColumn(board, "todo", ["A", "B"]);

      yield* TestClock.adjust("5 seconds");
      expect(yield* board.moveCard({ cardId: a!.id, column: "todo", beforeCardId: b!.id })).toEqual(
        a,
      );
      expect(yield* board.moveCard({ cardId: b!.id, column: "todo" })).toEqual(b);
      expect(yield* board.moveCard({ cardId: b!.id, column: "todo", beforeCardId: null })).toEqual(
        b,
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("respaces the column once repeated inserts exhaust the gap", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const [first, second] = yield* createColumn(board, "todo", ["First", "Second"]);
      const titles = Array.from({ length: 80 }, (_, index) => `Wedge ${index}`);
      const wedges = yield* createColumn(board, "doing", titles);

      // Each wedge lands directly above "Second", halving the same gap every time.
      yield* Effect.forEach(wedges, (wedge) =>
        board.moveCard({ cardId: wedge.id, column: "todo", beforeCardId: second!.id }),
      );

      const listed = (yield* board.listCards({ projectId: PROJECT })).cards;
      expect(listed.map((card) => card.title)).toEqual([first!.title, ...titles, second!.title]);
      const positions = listed.map((card) => card.position);
      expect(new Set(positions).size).toBe(positions.length);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("rejects an unknown card and an anchor that is not in the target column", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const [todo] = yield* createColumn(board, "todo", ["Todo"]);
      const [doing] = yield* createColumn(board, "doing", ["Doing"]);
      const elsewhere = yield* board.createCard({
        projectId: OTHER_PROJECT,
        column: "todo",
        title: "Other project",
      });

      const missing = yield* board
        .moveCard({ cardId: MISSING_CARD, column: "done" })
        .pipe(Effect.flip);
      const wrongColumn = yield* board
        .moveCard({ cardId: todo!.id, column: "done", beforeCardId: doing!.id })
        .pipe(Effect.flip);
      const itself = yield* board
        .moveCard({ cardId: todo!.id, column: "todo", beforeCardId: todo!.id })
        .pipe(Effect.flip);
      const foreign = yield* board
        .moveCard({ cardId: todo!.id, column: "todo", beforeCardId: elsewhere.id })
        .pipe(Effect.flip);
      const gone = yield* board
        .moveCard({ cardId: todo!.id, column: "todo", beforeCardId: MISSING_CARD })
        .pipe(Effect.flip);

      expect(missing._tag).toBe("ProjectBoardCardNotFoundError");
      expect([wrongColumn, itself, foreign, gone].map((error) => error._tag)).toEqual(
        Array(4).fill("ProjectBoardInvalidMoveError"),
      );
      expect(yield* columnTitles(board, "todo")).toEqual(["Todo"]);
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard.moveCardToProject", () => {
  it.effect("moves a card to the bottom of the same column in the other project", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const [card, stays] = yield* createColumn(board, "doing", ["Move me", "Stays"]);
      const target = yield* board.createCard({
        projectId: OTHER_PROJECT,
        column: "doing",
        title: "Already there",
      });

      yield* TestClock.adjust("5 seconds");
      const moved = yield* board.moveCardToProject({ cardId: card!.id, projectId: OTHER_PROJECT });

      expect(moved).toMatchObject({ projectId: OTHER_PROJECT, column: "doing" });
      expect(moved.position).toBeGreaterThan(target.position);
      expect(moved.updatedAt).not.toBe(card!.updatedAt);
      expect((yield* board.listCards({ projectId: PROJECT })).cards.map((c) => c.id)).toEqual([
        stays!.id,
      ]);
      expect(
        (yield* board.listCards({ projectId: OTHER_PROJECT })).cards.map((c) => c.title),
      ).toEqual(["Already there", "Move me"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("clears a thread link of the old project", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({
        projectId: PROJECT,
        column: "todo",
        title: "Linked",
        threadId: THREAD,
      });

      const moved = yield* board.moveCardToProject({ cardId: card.id, projectId: OTHER_PROJECT });
      expect(moved.threadId).toBeNull();
      expect(moved.threadLinkedAt).toBeNull();
    }).pipe(Effect.provide(layer)),
  );

  it.effect("leaves a card already in the target project untouched", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({
        projectId: PROJECT,
        column: "todo",
        title: "Linked",
        threadId: THREAD,
      });

      yield* TestClock.adjust("5 seconds");
      expect(yield* board.moveCardToProject({ cardId: card.id, projectId: PROJECT })).toEqual(card);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("rejects an unknown card and a missing project", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "Card" });

      const missingCard = yield* board
        .moveCardToProject({ cardId: MISSING_CARD, projectId: OTHER_PROJECT })
        .pipe(Effect.flip);
      const missingProject = yield* board
        .moveCardToProject({ cardId: card.id, projectId: MISSING_PROJECT })
        .pipe(Effect.flip);

      expect(missingCard._tag).toBe("ProjectBoardCardNotFoundError");
      expect(missingProject._tag).toBe("ProjectBoardProjectNotFoundError");
      expect((yield* board.listCards({ projectId: PROJECT })).cards).toEqual([card]);
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard prompt, link time and review", () => {
  it.effect("keeps a prompt apart from notes and drops a blank one", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({
        projectId: PROJECT,
        column: "todo",
        title: "Phase 4",
        notes: "Why",
        prompt: "Build the thing",
      });
      expect(card).toMatchObject({ notes: "Why", prompt: "Build the thing" });

      const renamed = yield* board.updateCard({ cardId: card.id, title: "Phase 4b" });
      expect(renamed.prompt).toBe("Build the thing");

      const blanked = yield* board.updateCard({ cardId: card.id, prompt: "  " });
      expect(blanked.prompt).toBeNull();
    }).pipe(Effect.provide(layer)),
  );

  it.effect("stamps threadLinkedAt when the link changes and keeps it otherwise", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "A" });
      expect(card.threadLinkedAt).toBeNull();

      yield* TestClock.adjust("5 seconds");
      const linked = yield* board.updateCard({ cardId: card.id, threadId: THREAD });
      expect(linked.threadLinkedAt).toBe(linked.updatedAt);

      yield* TestClock.adjust("5 seconds");
      const edited = yield* board.updateCard({ cardId: card.id, threadId: THREAD, title: "B" });
      expect(edited.threadLinkedAt).toBe(linked.threadLinkedAt);

      const unlinked = yield* board.updateCard({ cardId: card.id, threadId: null });
      expect(unlinked.threadLinkedAt).toBeNull();
    }).pipe(Effect.provide(layer)),
  );

  it.effect("stamps reviewedAt with the server's time and clears it", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({ projectId: PROJECT, column: "doing", title: "A" });
      expect(card.reviewedAt).toBeNull();

      yield* TestClock.adjust("5 seconds");
      const reviewed = yield* board.updateCard({ cardId: card.id, reviewed: true });
      expect(reviewed.reviewedAt).toBe(reviewed.updatedAt);

      const untouched = yield* board.updateCard({ cardId: card.id, title: "B" });
      expect(untouched.reviewedAt).toBe(reviewed.reviewedAt);

      const cleared = yield* board.updateCard({ cardId: card.id, reviewed: false });
      expect(cleared.reviewedAt).toBeNull();
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard.linkStartedThread", () => {
  it.effect("links the thread and moves the card to the bottom of Doing", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const doing = yield* board.createCard({ projectId: PROJECT, column: "doing", title: "D" });
      const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "T" });

      yield* TestClock.adjust("5 seconds");
      const linked = yield* board.linkStartedThread({ cardId: card.id, threadId: THREAD });
      expect(linked).toMatchObject({ column: "doing", threadId: THREAD });
      expect(linked.threadLinkedAt).toBe(linked.updatedAt);
      expect(linked.position).toBeGreaterThan(doing.position);

      const { cards } = yield* board.listCards({ projectId: PROJECT });
      expect(cards.filter((item) => item.column === "doing").map((item) => item.id)).toEqual([
        doing.id,
        card.id,
      ]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("rejects a thread of another project and an unknown card, leaving the card", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "T" });

      const foreign = yield* board
        .linkStartedThread({ cardId: card.id, threadId: OTHER_THREAD })
        .pipe(Effect.flip);
      expect(foreign._tag).toBe("ProjectBoardThreadNotInProjectError");

      const missing = yield* board
        .linkStartedThread({ cardId: MISSING_CARD, threadId: THREAD })
        .pipe(Effect.flip);
      expect(missing._tag).toBe("ProjectBoardCardNotFoundError");

      const { cards } = yield* board.listCards({ projectId: PROJECT });
      expect(cards.find((item) => item.id === card.id)).toMatchObject({
        column: "todo",
        threadId: null,
      });
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard.deleteCard", () => {
  it.effect("deletes an existing card and fails when deleting a missing card", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "Delete" });

      yield* board.deleteCard({ cardId: card.id });

      const listed = yield* board.listCards({ projectId: PROJECT });
      expect(listed.cards).toEqual([]);

      const again = yield* board.deleteCard({ cardId: card.id }).pipe(Effect.flip);
      const missing = yield* board.deleteCard({ cardId: MISSING_CARD }).pipe(Effect.flip);
      expect(again._tag).toBe("ProjectBoardCardNotFoundError");
      expect(missing._tag).toBe("ProjectBoardCardNotFoundError");
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard.editChecklist", () => {
  const item = ProjectBoardChecklistItemId.make;

  it.effect("creates a card with a checklist and gives each item its own id", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const created = yield* board.createCard({
        projectId: PROJECT,
        column: "todo",
        title: "With steps",
        checklist: [
          { text: "Write the test", done: true },
          { text: "Fix the bug", done: false },
        ],
      });
      expect(created.checklist.map(({ text, done }) => ({ text, done }))).toEqual([
        { text: "Write the test", done: true },
        { text: "Fix the bug", done: false },
      ]);
      expect(new Set(created.checklist.map((entry) => entry.id)).size).toBe(2);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("adds, ticks, renames, reorders and deletes items, leaving the rest of the card", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const created = yield* board.createCard({
        projectId: PROJECT,
        column: "doing",
        title: "Steps",
        notes: "Keep me",
        labels: ["ui"],
      });
      yield* TestClock.adjust("1 second");
      const added = yield* board.editChecklist({
        cardId: created.id,
        edit: {
          _tag: "add",
          items: [
            { id: item("one"), text: "One", done: false },
            { id: item("two"), text: "Two", done: false },
            { id: item("three"), text: "Three", done: true },
          ],
        },
      });
      expect(added.updatedAt > created.updatedAt).toBe(true);
      const ticked = yield* board.editChecklist({
        cardId: created.id,
        edit: { _tag: "update", itemId: item("one"), done: true },
      });
      const renamed = yield* board.editChecklist({
        cardId: created.id,
        edit: { _tag: "update", itemId: item("two"), text: "Two, renamed" },
      });
      const moved = yield* board.editChecklist({
        cardId: created.id,
        edit: { _tag: "move", itemId: item("three"), beforeItemId: item("one") },
      });
      const deleted = yield* board.editChecklist({
        cardId: created.id,
        edit: { _tag: "delete", itemId: item("one") },
      });

      expect(ticked.checklist[0]).toEqual({ id: item("one"), text: "One", done: true });
      expect(renamed.checklist[1]).toEqual({ id: item("two"), text: "Two, renamed", done: false });
      expect(moved.checklist.map((entry) => entry.id)).toEqual([
        item("three"),
        item("one"),
        item("two"),
      ]);
      expect(deleted.checklist.map((entry) => entry.id)).toEqual([item("three"), item("two")]);
      const [listed] = (yield* board.listCards({ projectId: PROJECT })).cards.filter(
        (card) => card.id === created.id,
      );
      expect(listed).toMatchObject({
        notes: "Keep me",
        labels: ["ui"],
        column: "doing",
        checklist: deleted.checklist,
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("ignores edits to an item another device already deleted", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const created = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "A" });
      const unchanged = yield* board.editChecklist({
        cardId: created.id,
        edit: { _tag: "update", itemId: item("gone"), done: true },
      });
      expect(unchanged).toEqual(created);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("caps a checklist at its item limit and rejects a missing card", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const created = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "Big" });
      const many = (prefix: string) =>
        Array.from({ length: 60 }, (_, index) => ({
          id: item(`${prefix}-${index}`),
          text: `Item ${index}`,
          done: false,
        }));
      yield* board.editChecklist({ cardId: created.id, edit: { _tag: "add", items: many("a") } });
      const full = yield* board.editChecklist({
        cardId: created.id,
        edit: { _tag: "add", items: many("b") },
      });
      const missing = yield* board
        .editChecklist({ cardId: MISSING_CARD, edit: { _tag: "delete", itemId: item("x") } })
        .pipe(Effect.flip);

      expect(full.checklist).toHaveLength(100);
      expect(missing._tag).toBe("ProjectBoardCardNotFoundError");
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard.setArchived and doneAt lifecycle", () => {
  it.effect(
    "stamps doneAt on entering Done, keeps it within Done and across projects, and clears on leave",
    () =>
      Effect.gen(function* () {
        const board = yield* ProjectBoard.ProjectBoard;
        const createdInDone = yield* board.createCard({
          projectId: PROJECT,
          column: "done",
          title: "Already done",
        });
        expect(createdInDone.doneAt).toBe(createdInDone.createdAt);
        expect(createdInDone.archivedAt).toBeNull();

        const todo = yield* board.createCard({
          projectId: PROJECT,
          column: "todo",
          title: "Work item",
        });
        expect(todo.doneAt).toBeNull();

        yield* TestClock.adjust("10 seconds");
        const movedToDone = yield* board.moveCard({
          cardId: todo.id,
          column: "done",
          beforeCardId: null,
        });
        expect(movedToDone.doneAt).toBe(movedToDone.updatedAt);

        // Reordering within Done preserves doneAt
        yield* TestClock.adjust("10 seconds");
        const reorderedInDone = yield* board.moveCard({
          cardId: todo.id,
          column: "done",
          beforeCardId: createdInDone.id,
        });
        expect(reorderedInDone.doneAt).toBe(movedToDone.doneAt);

        // Moving to another project keeps the column and doneAt
        yield* TestClock.adjust("10 seconds");
        const movedProject = yield* board.moveCardToProject({
          cardId: todo.id,
          projectId: OTHER_PROJECT,
        });
        expect(movedProject.column).toBe("done");
        expect(movedProject.doneAt).toBe(movedToDone.doneAt);

        // Leaving Done clears doneAt and archivedAt
        const archived = yield* board.setArchived({ cardId: todo.id, archived: true });
        expect(archived.archivedAt).not.toBeNull();
        yield* TestClock.adjust("10 seconds");
        const backToDoing = yield* board.moveCard({
          cardId: todo.id,
          column: "doing",
          beforeCardId: null,
        });
        expect(backToDoing.doneAt).toBeNull();
        expect(backToDoing.archivedAt).toBeNull();

        // linkStartedThread moves a Done card to Doing and clears doneAt/archivedAt
        const archivedDone = yield* board.setArchived({ cardId: createdInDone.id, archived: true });
        expect(archivedDone.archivedAt).not.toBeNull();
        const linked = yield* board.linkStartedThread({
          cardId: createdInDone.id,
          threadId: THREAD,
        });
        expect(linked.column).toBe("doing");
        expect(linked.doneAt).toBeNull();
        expect(linked.archivedAt).toBeNull();
      }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "archives Done cards, rejects non-Done or missing cards, and re-stamps doneAt on restore",
    () =>
      Effect.gen(function* () {
        const board = yield* ProjectBoard.ProjectBoard;
        const todo = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "Open" });
        const done = yield* board.createCard({
          projectId: PROJECT,
          column: "done",
          title: "Shipped",
        });

        const notDone = yield* board
          .setArchived({ cardId: todo.id, archived: true })
          .pipe(Effect.flip);
        expect(notDone._tag).toBe("ProjectBoardCardNotDoneError");

        const missing = yield* board
          .setArchived({ cardId: MISSING_CARD, archived: true })
          .pipe(Effect.flip);
        expect(missing._tag).toBe("ProjectBoardCardNotFoundError");

        yield* TestClock.adjust("5 seconds");
        const archived = yield* board.setArchived({ cardId: done.id, archived: true });
        expect(archived.archivedAt).toBe(archived.updatedAt);
        expect(archived.doneAt).toBe(done.doneAt);

        yield* TestClock.adjust("8 days");
        const restored = yield* board.setArchived({ cardId: done.id, archived: false });
        expect(restored.archivedAt).toBeNull();
        expect(restored.doneAt).toBe(restored.updatedAt);
        expect(restored.doneAt! > done.doneAt!).toBe(true);
      }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoardCardsRepository schema", () => {
  it.effect("drops the ledger row early builds recorded as migration 128", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (128, 'ProjectBoardCards')
      `;
      yield* Layer.build(ProjectBoardCards.layer);
      const rows = yield* sql`SELECT name FROM effect_sql_migrations WHERE migration_id = 128`;
      expect(rows).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("adds priority and labels columns idempotently to an existing legacy table", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE project_board_cards (
          card_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          column_key TEXT NOT NULL,
          position REAL NOT NULL,
          title TEXT NOT NULL,
          notes TEXT,
          thread_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;
      yield* sql`
        INSERT INTO project_board_cards (
          card_id, project_id, column_key, position, title, notes, thread_id, created_at, updated_at
        )
        VALUES
          (
            'legacy-1', 'project-a', 'todo', 1024, 'Legacy card', NULL, NULL,
            '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
          ),
          (
            'legacy-done', 'project-a', 'done', 1024, 'Legacy done card', NULL, NULL,
            '2026-01-01T00:00:00.000Z', '2026-01-05T12:00:00.000Z'
          )
      `;

      yield* Layer.build(ProjectBoardCards.layer);
      const ctx = yield* Layer.build(ProjectBoardCards.layer);
      const repo = yield* ProjectBoardCards.ProjectBoardCardsRepository.pipe(Effect.provide(ctx));
      const all = yield* repo.listAll();
      expect(all).toHaveLength(2);
      expect(all[0]).toMatchObject({
        id: ProjectBoardCardId.make("legacy-1"),
        priority: "none",
        labels: [],
        prompt: null,
        threadLinkedAt: null,
        reviewedAt: null,
        checklist: [],
        doneAt: null,
        archivedAt: null,
      });
      expect(all[1]).toMatchObject({
        id: ProjectBoardCardId.make("legacy-done"),
        doneAt: "2026-01-05T12:00:00.000Z",
        archivedAt: null,
      });
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );
});
