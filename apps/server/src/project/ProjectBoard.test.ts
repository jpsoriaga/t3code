import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import {
  ProjectBoardCardId,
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
});
