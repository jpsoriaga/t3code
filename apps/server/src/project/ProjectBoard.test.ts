import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import {
  ProjectBoardCardId,
  ProjectBoardCardLabels,
  ProjectBoardChecklistItemId,
  ProjectBoardMilestoneId,
  ProjectBoardSetCardPrefixInput,
  ProjectBoardSetConcurrencyLimitInput,
  ProjectId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectBoardCards from "../persistence/ProjectBoardCards.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { ServerConfig } from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ProjectBoard from "./ProjectBoard.ts";

const PROJECT = ProjectId.make("project-a");
const OTHER_PROJECT = ProjectId.make("project-b");
const MISSING_PROJECT = ProjectId.make("project-missing");
const THREAD = ThreadId.make("thread-a");
const OTHER_THREAD = ThreadId.make("thread-b");
const MISSING_CARD = ProjectBoardCardId.make("card-missing");
const decodeSetCardPrefixInput = Schema.decodeUnknownSync(ProjectBoardSetCardPrefixInput);

const projectTitles = new Map<ProjectId, string>([
  [PROJECT, "t3code"],
  [OTHER_PROJECT, "My Cool App"],
]);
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
        get: (projectId) => {
          const title = projectTitles.get(projectId);
          return Effect.succeed(
            title !== undefined
              ? Option.some({ projectId, title } as ProjectStore.ProjectRow)
              : Option.none(),
          );
        },
        list: () =>
          Effect.succeed(
            [...projectTitles.entries()].map(
              ([projectId, title]) => ({ projectId, title }) as ProjectStore.ProjectRow,
            ),
          ),
      }),
      Layer.mock(GitVcsDriver.GitVcsDriver)({}),
      Layer.mock(ThreadManagement.ThreadManagementService)({}),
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
        column: "building",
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
        column: "building",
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
        column: "building",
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
        column: "building",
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
  it.effect("counts every card not in Done per project and omits done-only or empty projects", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      expect(yield* board.openCardCounts()).toEqual({ counts: [] });

      const todo1 = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "Todo" });
      yield* board.createCard({ projectId: PROJECT, column: "building", title: "Building" });
      yield* board.createCard({ projectId: PROJECT, column: "review", title: "Review" });
      yield* board.createCard({ projectId: PROJECT, column: "done", title: "Done" });
      yield* board.createCard({ projectId: OTHER_PROJECT, column: "done", title: "Other done" });

      expect(yield* board.openCardCounts()).toEqual({
        counts: [{ projectId: PROJECT, count: 3 }],
      });

      yield* board.moveCard({ cardId: todo1.id, column: "done" });
      yield* board.createCard({ projectId: OTHER_PROJECT, column: "todo", title: "Other todo" });

      const { counts } = yield* board.openCardCounts();
      expect(new Map(counts.map((entry) => [entry.projectId, entry.count]))).toEqual(
        new Map([
          [PROJECT, 2],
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
  column: "todo" | "building" | "done",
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
  column: "todo" | "building" | "done",
  titles: ReadonlyArray<string>,
) => Effect.forEach(titles, (title) => board.createCard({ projectId: PROJECT, column, title }));

describe("ProjectBoard.moveCard", () => {
  it.effect("moves a card to the bottom of another column and bumps updatedAt", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const [todo] = yield* createColumn(board, "todo", ["Move me"]);
      const [doing] = yield* createColumn(board, "building", ["Already doing"]);

      yield* TestClock.adjust("5 seconds");
      const moved = yield* board.moveCard({ cardId: todo!.id, column: "building" });
      expect(moved.column).toBe("building");
      expect(moved.position).toBeGreaterThan(doing!.position);
      expect(moved.updatedAt).not.toBe(todo!.updatedAt);
      expect(yield* columnTitles(board, "building")).toEqual(["Already doing", "Move me"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("places a card above another card in a different column", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const [card] = yield* createColumn(board, "todo", ["Card"]);
      const [, b] = yield* createColumn(board, "building", ["A", "B", "C"]);

      yield* board.moveCard({ cardId: card!.id, column: "building", beforeCardId: b!.id });
      expect(yield* columnTitles(board, "building")).toEqual(["A", "Card", "B", "C"]);
      expect(yield* columnTitles(board, "todo")).toEqual([]);

      const [top] = yield* createColumn(board, "todo", ["Top"]);
      const [a] = (yield* board.listCards({ projectId: PROJECT })).cards.filter(
        (c) => c.title === "A",
      );
      yield* board.moveCard({ cardId: top!.id, column: "building", beforeCardId: a!.id });
      expect(yield* columnTitles(board, "building")).toEqual(["Top", "A", "Card", "B", "C"]);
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
      const wedges = yield* createColumn(board, "building", titles);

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
      const [doing] = yield* createColumn(board, "building", ["Doing"]);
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
      const [card, stays] = yield* createColumn(board, "building", ["Move me", "Stays"]);
      const target = yield* board.createCard({
        projectId: OTHER_PROJECT,
        column: "building",
        title: "Already there",
      });

      yield* TestClock.adjust("5 seconds");
      const moved = yield* board.moveCardToProject({ cardId: card!.id, projectId: OTHER_PROJECT });

      expect(moved).toMatchObject({ projectId: OTHER_PROJECT, column: "building" });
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
      const card = yield* board.createCard({ projectId: PROJECT, column: "building", title: "A" });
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

describe("ProjectBoard.startCard", () => {
  it.effect(
    "links a new thread id, moves the card to the bottom of Building and marks it pending",
    () =>
      Effect.gen(function* () {
        const board = yield* ProjectBoard.ProjectBoard;
        const building = yield* board.createCard({
          projectId: PROJECT,
          column: "building",
          title: "B",
        });
        const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "T" });

        yield* TestClock.adjust("5 seconds");
        const started = yield* board.startCard({ cardId: card.id });
        expect(started).toMatchObject({
          column: "building",
          threadId: `project-board:${card.id}:1`,
          launchState: "pending",
          launchError: null,
          branch: null,
        });
        expect(started.threadLinkedAt).toBe(started.updatedAt);
        expect(started.buildingSince).toBe(started.updatedAt);
        expect(started.position).toBeGreaterThan(building.position);
      }).pipe(Effect.provide(layer)),
  );

  it.effect("is idempotent: starting twice keeps one thread id", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "T" });
      const first = yield* board.startCard({ cardId: card.id });
      yield* TestClock.adjust("5 seconds");
      const second = yield* board.startCard({ cardId: card.id });
      expect(second.threadId).toBe(first.threadId);
      expect(second.updatedAt).toBe(first.updatedAt);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("retries a failed launch with the same thread id", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "T" });
      const started = yield* board.startCard({ cardId: card.id });
      const failed = yield* board.finishLaunch({
        cardId: card.id,
        threadId: started.threadId!,
        error: "No default model",
      });
      expect(Option.getOrThrow(failed)).toMatchObject({
        launchState: "failed",
        launchError: "No default model",
      });
      const retried = yield* board.startCard({ cardId: card.id });
      expect(retried).toMatchObject({
        threadId: started.threadId,
        launchState: "pending",
        launchError: null,
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("starts a card dragged into Building, keeping where it was dropped", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const building = yield* board.createCard({
        projectId: PROJECT,
        column: "building",
        title: "B",
      });
      const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "T" });
      const moved = yield* board.moveCard({
        cardId: card.id,
        column: "building",
        beforeCardId: building.id,
      });
      expect(moved).toMatchObject({ column: "building", launchState: "pending" });
      expect(moved.threadId).not.toBeNull();
      const { cards } = yield* board.listCards({ projectId: PROJECT });
      expect(cards.filter((item) => item.column === "building").map((item) => item.id)).toEqual([
        card.id,
        building.id,
      ]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("does not start a card that already has a thread when it moves into Building", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({
        projectId: PROJECT,
        column: "review",
        title: "R",
        threadId: THREAD,
      });
      const moved = yield* board.moveCard({ cardId: card.id, column: "building" });
      expect(moved).toMatchObject({ threadId: THREAD, launchState: null });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses a blocked card and an unknown card, leaving the card in Todo", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const blocker = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "A" });
      const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "B" });
      yield* board.updateCard({ cardId: card.id, blockedBy: [blocker.id] });

      const blocked = yield* board.startCard({ cardId: card.id }).pipe(Effect.flip);
      expect(blocked._tag).toBe("ProjectBoardCardBlockedError");
      const missing = yield* board.startCard({ cardId: MISSING_CARD }).pipe(Effect.flip);
      expect(missing._tag).toBe("ProjectBoardCardNotFoundError");

      const { cards } = yield* board.listCards({ projectId: PROJECT });
      expect(cards.find((item) => item.id === card.id)).toMatchObject({
        column: "todo",
        threadId: null,
        launchState: null,
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("starts again with a new thread id after the thread was unlinked", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "T" });
      const first = yield* board.startCard({ cardId: card.id });
      yield* board.recordLaunchBranch({
        cardId: card.id,
        threadId: first.threadId!,
        branch: "pb-1",
        baseBranch: "main",
      });
      const unlinked = yield* board.updateCard({ cardId: card.id, threadId: null });
      expect(unlinked).toMatchObject({ branch: null, baseBranch: null, launchState: null });
      const second = yield* board.startCard({ cardId: card.id });
      expect(second.threadId).toBe(`project-board:${card.id}:2`);
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard launch bookkeeping", () => {
  it.effect("records the branch and finishes only the launch the card still waits on", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "T" });
      const started = yield* board.startCard({ cardId: card.id });
      const threadId = started.threadId!;

      const stale = yield* board.finishLaunch({ cardId: card.id, threadId: THREAD, error: null });
      expect(Option.isNone(stale)).toBe(true);

      const branched = yield* board.recordLaunchBranch({
        cardId: card.id,
        threadId,
        branch: "pb-1",
        baseBranch: "main",
      });
      expect(Option.getOrThrow(branched)).toMatchObject({ branch: "pb-1", baseBranch: "main" });
      const done = yield* board.finishLaunch({ cardId: card.id, threadId, error: null });
      expect(Option.getOrThrow(done)).toMatchObject({ launchState: null, branch: "pb-1" });

      const again = yield* board.finishLaunch({ cardId: card.id, threadId, error: "late" });
      expect(Option.isNone(again)).toBe(true);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("moves a finished card to the bottom of Review only while it is in Building", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const review = yield* board.createCard({ projectId: PROJECT, column: "review", title: "R" });
      const card = yield* board.createCard({
        projectId: PROJECT,
        column: "building",
        title: "B",
        threadId: THREAD,
      });
      const wrongThread = yield* board.moveFinishedToReview({
        cardId: card.id,
        threadId: OTHER_THREAD,
      });
      expect(Option.isNone(wrongThread)).toBe(true);

      const moved = yield* board.moveFinishedToReview({ cardId: card.id, threadId: THREAD });
      expect(Option.getOrThrow(moved).column).toBe("review");
      expect(Option.getOrThrow(moved).position).toBeGreaterThan(review.position);

      const twice = yield* board.moveFinishedToReview({ cardId: card.id, threadId: THREAD });
      expect(Option.isNone(twice)).toBe(true);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("tells subscribers about every change", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const seen = yield* board.subscribeChanges.pipe(
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Effect.yieldNow;
      const card = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "T" });
      yield* board.startCard({ cardId: card.id });
      const revisions = Array.from(yield* Fiber.join(seen)).map((change) => change.revision);
      expect(revisions).toEqual([0, 1, 2]);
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
        column: "building",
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
        column: "building",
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
        const backToBuilding = yield* board.moveCard({
          cardId: todo.id,
          column: "building",
          beforeCardId: null,
        });
        expect(backToBuilding.doneAt).toBeNull();
        expect(backToBuilding.archivedAt).toBeNull();

        // Starting a Done card moves it to Building and clears doneAt/archivedAt
        const archivedDone = yield* board.setArchived({ cardId: createdInDone.id, archived: true });
        expect(archivedDone.archivedAt).not.toBeNull();
        const linked = yield* board.startCard({ cardId: createdInDone.id });
        expect(linked.column).toBe("building");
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

describe("ProjectBoard Doing column migration", () => {
  const LINKED_AT = "2026-01-01T10:00:00.000Z";
  const thread = (name: string) => ThreadId.make(name);
  const shell = (
    threadId: ThreadId,
    latestRunCompletedAt: string | null,
    activeRunId: string | null = null,
  ) =>
    ({
      id: threadId,
      projectId: PROJECT,
      latestRunCompletedAt:
        latestRunCompletedAt === null ? null : DateTime.makeUnsafe(latestRunCompletedAt),
      activeRunId,
    }) as unknown as OrchestrationV2ThreadShell;
  const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
    [thread("finished"), shell(thread("finished"), "2026-01-01T11:00:00.000Z")],
    [thread("reviewed"), shell(thread("reviewed"), "2026-01-01T11:00:00.000Z")],
    [thread("running"), shell(thread("running"), "2026-01-01T11:00:00.000Z", "run-2")],
    [thread("never-ran"), shell(thread("never-ran"), null)],
  ]);

  const boardOverSql = ProjectBoard.layer.pipe(
    Layer.provide(ProjectBoardCards.layer),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          SecureRandom.SecureRandom,
          SecureRandom.make((size) => new Uint8Array(size).fill(++randomSeed)),
        ),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: (projectId) => Effect.succeedSome({ projectId } as ProjectStore.ProjectRow),
        }),
        Layer.mock(GitVcsDriver.GitVcsDriver)({}),
        Layer.mock(ThreadManagement.ThreadManagementService)({}),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadShell: (threadId) =>
            threadId === thread("unreadable")
              ? Effect.fail(new ProjectionStore.ProjectionStoreReadError({ threadId }))
              : Effect.succeed(shells.get(threadId) ?? null),
        }),
      ),
    ),
  );

  // A board written by the three-column build: Doing cards in several states, plus Todo and Done.
  const seedLegacyBoard = Effect.gen(function* () {
    yield* Layer.build(ProjectBoardCards.layer);
    const sql = yield* SqlClient.SqlClient;
    const row = (
      id: string,
      column: string,
      position: number,
      threadId: string | null,
      reviewedAt: string | null = null,
      projectId: string = "project-a",
    ) => sql`
      INSERT INTO project_board_cards (
        card_id, project_id, column_key, position, title, thread_id, thread_linked_at,
        reviewed_at, done_at, created_at, updated_at
      )
      VALUES (
        ${id}, ${projectId}, ${column}, ${position}, ${id}, ${threadId},
        ${threadId === null ? null : LINKED_AT}, ${reviewedAt},
        ${column === "done" ? "2026-01-02T00:00:00.000Z" : null},
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      )
    `;
    yield* row("todo", "todo", 1024, null);
    yield* row("plain", "doing", 1024, null);
    yield* row("finished", "doing", 2048, "finished");
    yield* row("reviewed", "doing", 3072, "reviewed", "2026-01-01T12:00:00.000Z");
    yield* row("running", "doing", 4096, "running");
    yield* row("never-ran", "doing", 5120, "never-ran");
    yield* row("missing-thread", "doing", 6144, "deleted-thread");
    yield* row("unreadable", "doing", 7168, "unreadable");
    yield* row("other-finished", "doing", 1024, "finished", null, "project-b");
    yield* row("done", "done", 1024, null);
  });

  const snapshot = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{
      readonly id: string;
      readonly column: string;
      readonly position: number;
      readonly updatedAt: string;
      readonly doneAt: string | null;
    }>`
      SELECT card_id AS "id", column_key AS "column", position, updated_at AS "updatedAt",
        done_at AS "doneAt"
      FROM project_board_cards
      ORDER BY card_id
    `;
  });

  it.effect("moves Doing cards to Review when ready and to Building otherwise", () =>
    Effect.gen(function* () {
      yield* seedLegacyBoard;
      const ctx = yield* Layer.build(boardOverSql);
      const board = yield* ProjectBoard.ProjectBoard.pipe(Effect.provide(ctx));

      const rows = yield* snapshot;
      expect(Object.fromEntries(rows.map((card) => [card.id, card.column]))).toEqual({
        todo: "todo",
        plain: "building",
        finished: "review",
        reviewed: "building",
        running: "building",
        "never-ran": "building",
        "missing-thread": "building",
        unreadable: "building",
        "other-finished": "review",
        done: "done",
      });
      // Positions, edit times and completion stamps are left as they were.
      for (const card of rows) {
        expect(card.updatedAt).toBe("2026-01-01T00:00:00.000Z");
      }
      expect(rows.find((card) => card.id === "done")?.doneAt).toBe("2026-01-02T00:00:00.000Z");

      const { cards } = yield* board.listCards({ projectId: PROJECT });
      expect(cards.map((card) => `${card.column}:${card.id}`)).toEqual([
        "todo:todo",
        "building:plain",
        "building:reviewed",
        "building:running",
        "building:never-ran",
        "building:missing-thread",
        "building:unreadable",
        "review:finished",
        "done:done",
      ]);
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("does nothing on later starts", () =>
    Effect.gen(function* () {
      yield* seedLegacyBoard;
      yield* Layer.build(boardOverSql);
      const first = yield* snapshot;
      yield* Layer.build(boardOverSql);
      expect(yield* snapshot).toEqual(first);
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("leaves every card in Doing when the column rewrite fails part way", () =>
    Effect.gen(function* () {
      yield* seedLegacyBoard;
      const sql = yield* SqlClient.SqlClient;
      // Makes the final Doing to Building update fail after the Review updates ran.
      yield* sql`
        CREATE TRIGGER fail_building BEFORE UPDATE OF column_key ON project_board_cards
        WHEN NEW.column_key = 'building'
        BEGIN SELECT RAISE(ABORT, 'boom'); END
      `;
      const before = yield* snapshot;
      yield* Layer.build(boardOverSql);
      expect(yield* snapshot).toEqual(before);

      yield* sql`DROP TRIGGER fail_building`;
      yield* Layer.build(boardOverSql);
      const after = yield* snapshot;
      expect(after.filter((card) => card.column === "doing")).toEqual([]);
      expect(after.find((card) => card.id === "finished")?.column).toBe("review");
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("ProjectBoard card IDs and prefix settings", () => {
  it.effect(
    "assigns sequential refs, never reuses numbers after delete, keeps refs on prefix edit and project move",
    () =>
      Effect.gen(function* () {
        const board = yield* ProjectBoard.ProjectBoard;
        const first = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "One" });
        const second = yield* board.createCard({
          projectId: PROJECT,
          column: "todo",
          title: "Two",
        });
        expect(first.refPrefix).toBe("T3");
        expect(first.refNumber).toBe(1);
        expect(second.refPrefix).toBe("T3");
        expect(second.refNumber).toBe(2);

        // Deleting never decrements the counter.
        yield* board.deleteCard({ cardId: second.id });
        const third = yield* board.createCard({
          projectId: PROJECT,
          column: "todo",
          title: "Three",
        });
        expect(third.refPrefix).toBe("T3");
        expect(third.refNumber).toBe(3);

        // Editing prefix affects only new cards.
        const updatedSettings = yield* board.setCardPrefix({ projectId: PROJECT, prefix: "app" });
        expect(updatedSettings.cardPrefix).toBe("APP");
        const fourth = yield* board.createCard({
          projectId: PROJECT,
          column: "todo",
          title: "Four",
        });
        expect(fourth.refPrefix).toBe("APP");
        expect(fourth.refNumber).toBe(4);
        const listed = (yield* board.listCards({ projectId: PROJECT })).cards;
        expect(listed.find((c) => c.id === first.id)?.refPrefix).toBe("T3");

        // Moving a card to another project preserves its ref.
        const moved = yield* board.moveCardToProject({
          cardId: first.id,
          projectId: OTHER_PROJECT,
        });
        expect(moved.refPrefix).toBe("T3");
        expect(moved.refNumber).toBe(1);

        // listProjectSettings includes default prefix for projects without a row yet.
        const allSettings = yield* board.listProjectSettings();
        expect(allSettings.projects).toEqual([
          { projectId: PROJECT, cardPrefix: "APP", concurrencyLimit: 3, milestones: [] },
          { projectId: OTHER_PROJECT, cardPrefix: "MCA", concurrencyLimit: 3, milestones: [] },
        ]);

        // Schema rejects invalid prefixes and normalizes lowercase.
        expect(
          decodeSetCardPrefixInput({
            projectId: PROJECT,
            prefix: "  ab1 ",
          }).prefix,
        ).toBe("AB1");
        expect(() =>
          decodeSetCardPrefixInput({
            projectId: PROJECT,
            prefix: "too-long",
          }),
        ).toThrow();
      }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard card ref backfill migration", () => {
  const boardOverSql = ProjectBoard.layer.pipe(
    Layer.provide(ProjectBoardCards.layer),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          SecureRandom.SecureRandom,
          SecureRandom.make((size) => new Uint8Array(size).fill(++randomSeed)),
        ),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: (projectId) => {
            const title = projectTitles.get(projectId);
            return Effect.succeed(
              title !== undefined
                ? Option.some({ projectId, title } as ProjectStore.ProjectRow)
                : Option.none(),
            );
          },
          list: () =>
            Effect.succeed(
              [...projectTitles.entries()].map(
                ([projectId, title]) => ({ projectId, title }) as ProjectStore.ProjectRow,
              ),
            ),
        }),
        Layer.mock(GitVcsDriver.GitVcsDriver)({}),
        Layer.mock(ThreadManagement.ThreadManagementService)({}),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadShell: () => Effect.succeed(null),
        }),
      ),
    ),
  );

  const seedLegacyRefCards = Effect.gen(function* () {
    yield* Layer.build(ProjectBoardCards.layer);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO project_board_cards (
        card_id, project_id, column_key, position, title, created_at, updated_at
      )
      VALUES
        ('card-b', 'project-a', 'todo', 2048, 'Second', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
        ('card-a', 'project-a', 'todo', 1024, 'First', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
        ('card-c', 'project-a', 'todo', 3072, 'Third', '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z'),
        ('orphan-1', 'project-gone', 'todo', 1024, 'Orphan', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    `;
  });

  const refSnapshot = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{
      readonly id: string;
      readonly refPrefix: string | null;
      readonly refNumber: number | null;
    }>`
      SELECT card_id AS "id", ref_prefix AS "refPrefix", ref_number AS "refNumber"
      FROM project_board_cards
      ORDER BY card_id ASC
    `;
  });

  it.effect(
    "backfills NULL refs in (created_at, card_id) order, uses PB for missing projects, and is idempotent",
    () =>
      Effect.gen(function* () {
        yield* seedLegacyRefCards;
        const ctx = yield* Layer.build(boardOverSql);
        const board = yield* ProjectBoard.ProjectBoard.pipe(Effect.provide(ctx));

        const first = yield* refSnapshot;
        expect(first).toEqual([
          { id: "card-a", refPrefix: "T3", refNumber: 1 },
          { id: "card-b", refPrefix: "T3", refNumber: 2 },
          { id: "card-c", refPrefix: "T3", refNumber: 3 },
          { id: "orphan-1", refPrefix: "PB", refNumber: 1 },
        ]);

        // Next created card starts after the backfilled max.
        const created = yield* board.createCard({
          projectId: PROJECT,
          column: "todo",
          title: "Fourth",
        });
        expect(created.refPrefix).toBe("T3");
        expect(created.refNumber).toBe(4);

        // Second start is a no-op.
        yield* Layer.build(boardOverSql);
        const second = yield* refSnapshot;
        expect(second.filter((r) => r.id !== created.id)).toEqual(first);
      }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("rolls back all ref updates when the backfill fails part way", () =>
    Effect.gen(function* () {
      yield* seedLegacyRefCards;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TRIGGER fail_ref_backfill BEFORE UPDATE OF ref_number ON project_board_cards
        WHEN NEW.card_id = 'card-c'
        BEGIN SELECT RAISE(ABORT, 'boom'); END
      `;
      const before = yield* refSnapshot;
      yield* Layer.build(boardOverSql);
      expect(yield* refSnapshot).toEqual(before);

      yield* sql`DROP TRIGGER fail_ref_backfill`;
      yield* Layer.build(boardOverSql);
      const after = yield* refSnapshot;
      expect(after.every((row) => row.refPrefix !== null && row.refNumber !== null)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("ProjectBoard milestones", () => {
  it.effect(
    "supports milestone CRUD, reorder, delete unsetting cards, moveCard milestoneId, and project boundaries",
    () =>
      Effect.gen(function* () {
        const board = yield* ProjectBoard.ProjectBoard;
        const m1 = yield* board.createMilestone({ projectId: PROJECT, name: "v1.0" });
        const m2 = yield* board.createMilestone({ projectId: PROJECT, name: "v1.1" });
        const otherM = yield* board.createMilestone({ projectId: OTHER_PROJECT, name: "Other" });

        // Rename & reorder
        const renamed = yield* board.renameMilestone({ milestoneId: m2.id, name: "v1.2" });
        expect(renamed.name).toBe("v1.2");
        yield* board.moveMilestone({ milestoneId: m2.id, beforeMilestoneId: m1.id });
        const settings = yield* board.listProjectSettings();
        const projectEntry = settings.projects.find((p) => p.projectId === PROJECT);
        expect(projectEntry?.milestones.map((m) => m.name)).toEqual(["v1.2", "v1.0"]);

        // Creating/updating/moving with another project's milestone fails
        const wrongCreate = yield* board
          .createCard({ projectId: PROJECT, column: "todo", title: "Bad", milestoneId: otherM.id })
          .pipe(Effect.flip);
        expect(wrongCreate._tag).toBe("ProjectBoardMilestoneNotInProjectError");

        const card = yield* board.createCard({
          projectId: PROJECT,
          column: "todo",
          title: "Feature",
          milestoneId: m1.id,
        });
        expect(card.milestoneId).toBe(m1.id);

        // moveCard sets milestoneId in the same transaction
        const moved = yield* board.moveCard({
          cardId: card.id,
          column: "todo",
          beforeCardId: null,
          milestoneId: m2.id,
        });
        expect(moved.milestoneId).toBe(m2.id);

        // deleteMilestone clears milestoneId on its cards
        yield* board.deleteMilestone({ milestoneId: m2.id });
        const afterDelete = (yield* board.listCards({ projectId: PROJECT })).cards.find(
          (c) => c.id === card.id,
        );
        expect(afterDelete?.milestoneId).toBeNull();

        // Deleting a missing milestone fails
        const missingDelete = yield* board
          .deleteMilestone({ milestoneId: ProjectBoardMilestoneId.make("missing") })
          .pipe(Effect.flip);
        expect(missingDelete._tag).toBe("ProjectBoardMilestoneNotFoundError");

        // moveCardToProject clears milestoneId
        yield* board.updateCard({ cardId: card.id, milestoneId: m1.id });
        const movedProject = yield* board.moveCardToProject({
          cardId: card.id,
          projectId: OTHER_PROJECT,
        });
        expect(movedProject.milestoneId).toBeNull();
      }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard dependencies (blockedBy)", () => {
  it.effect(
    "validates blockers, rejects cycles and blocked moves into Building, and cleans up edges on delete and project move",
    () =>
      Effect.gen(function* () {
        const board = yield* ProjectBoard.ProjectBoard;
        const a = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "A" });
        const b = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "B" });
        const c = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "C" });
        const other = yield* board.createCard({
          projectId: OTHER_PROJECT,
          column: "todo",
          title: "Other",
        });

        // Self-blocker rejected
        const selfErr = yield* board
          .updateCard({ cardId: a.id, blockedBy: [a.id] })
          .pipe(Effect.flip);
        expect(selfErr._tag).toBe("ProjectBoardInvalidBlockerError");

        // Cross-project blocker rejected
        const otherErr = yield* board
          .updateCard({ cardId: a.id, blockedBy: [other.id] })
          .pipe(Effect.flip);
        expect(otherErr._tag).toBe("ProjectBoardInvalidBlockerError");

        // Missing blocker rejected
        const missingErr = yield* board
          .updateCard({ cardId: a.id, blockedBy: [MISSING_CARD] })
          .pipe(Effect.flip);
        expect(missingErr._tag).toBe("ProjectBoardInvalidBlockerError");

        // Valid chain: A blocked by B, B blocked by C
        const aUpdated = yield* board.updateCard({ cardId: a.id, blockedBy: [b.id] });
        expect(aUpdated.blockedBy).toEqual([b.id]);
        yield* board.updateCard({ cardId: b.id, blockedBy: [c.id] });

        // Cycle C blocked by A rejected
        const cycleErr = yield* board
          .updateCard({ cardId: c.id, blockedBy: [a.id] })
          .pipe(Effect.flip);
        expect(cycleErr._tag).toBe("ProjectBoardDependencyCycleError");

        // Moving blocked card A into Building rejected
        const blockedErr = yield* board
          .moveCard({ cardId: a.id, column: "building", beforeCardId: null })
          .pipe(Effect.flip);
        expect(blockedErr._tag).toBe("ProjectBoardCardBlockedError");
        if (blockedErr._tag === "ProjectBoardCardBlockedError") {
          expect(blockedErr.blockerCardIds).toEqual([b.id]);
        }

        // Moving B to Done unblocks A so A can move into Building
        yield* board.moveCard({ cardId: b.id, column: "done", beforeCardId: null });
        const aBuilding = yield* board.moveCard({
          cardId: a.id,
          column: "building",
          beforeCardId: null,
        });
        expect(aBuilding.column).toBe("building");

        // Deleting C removes it from B's blockedBy
        yield* board.deleteCard({ cardId: c.id });
        const bAfterDelete = (yield* board.listCards({ projectId: PROJECT })).cards.find(
          (card) => card.id === b.id,
        );
        expect(bAfterDelete?.blockedBy).toEqual([]);

        // Moving B to another project removes B from A's blockedBy and clears B's own blockers
        const movedB = yield* board.moveCardToProject({
          cardId: b.id,
          projectId: OTHER_PROJECT,
        });
        expect(movedB.blockedBy).toEqual([]);
        const aAfterProjectMove = (yield* board.listCards({ projectId: PROJECT })).cards.find(
          (card) => card.id === a.id,
        );
        expect(aAfterProjectMove?.blockedBy).toEqual([]);
      }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard queue and concurrency limit", () => {
  const decodeSetConcurrencyLimit = Schema.decodeUnknownSync(ProjectBoardSetConcurrencyLimitInput);

  it("enforces concurrency limit bounds 1..10 in schema", () => {
    expect(decodeSetConcurrencyLimit({ projectId: PROJECT, limit: 1 }).limit).toBe(1);
    expect(decodeSetConcurrencyLimit({ projectId: PROJECT, limit: 10 }).limit).toBe(10);
    expect(() => decodeSetConcurrencyLimit({ projectId: PROJECT, limit: 0 })).toThrow();
    expect(() => decodeSetConcurrencyLimit({ projectId: PROJECT, limit: 11 })).toThrow();
  });

  it.effect(
    "queues eligible To do cards in order, skips ineligible cards, and supports un-queue",
    () =>
      Effect.gen(function* () {
        const board = yield* ProjectBoard.ProjectBoard;
        const a = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "A" });
        const b = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "B" });
        const inBuilding = yield* board.createCard({
          projectId: PROJECT,
          column: "building",
          title: "Building",
        });
        const withThread = yield* board.createCard({
          projectId: PROJECT,
          column: "todo",
          title: "Linked",
          threadId: THREAD,
        });

        const firstQueue = yield* board.queueCards({
          projectId: PROJECT,
          cardIds: [b.id, inBuilding.id, withThread.id, a.id],
        });
        const byId = new Map(firstQueue.cards.map((c) => [c.id, c] as const));
        expect(byId.get(b.id)?.queueOrder).toBe(1);
        expect(byId.get(a.id)?.queueOrder).toBe(2);
        expect(byId.get(inBuilding.id)?.queueOrder).toBeNull();
        expect(byId.get(withThread.id)?.queueOrder).toBeNull();

        // Re-queuing already queued card b does not change its queueOrder.
        const secondQueue = yield* board.queueCards({ projectId: PROJECT, cardIds: [b.id] });
        expect(secondQueue.cards.find((c) => c.id === b.id)?.queueOrder).toBe(1);

        // Un-queuing b clears its queueOrder.
        const unqueued = yield* board.unqueueCard({ cardId: b.id });
        expect(unqueued.queueOrder).toBeNull();

        // Moving a out of To do clears its queueOrder.
        const movedA = yield* board.moveCard({
          cardId: a.id,
          column: "done",
          beforeCardId: null,
        });
        expect(movedA.queueOrder).toBeNull();

        // Setting concurrency limit updates project settings.
        const updatedSettings = yield* board.setConcurrencyLimit({ projectId: PROJECT, limit: 5 });
        expect(updatedSettings.concurrencyLimit).toBe(5);
        const allSettings = yield* board.listProjectSettings();
        expect(allSettings.projects.find((p) => p.projectId === PROJECT)?.concurrencyLimit).toBe(5);
      }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoard sendBackCard, retryCard, and getCardDiffStats", () => {
  it.effect("sends feedback once with deterministic ids and moves card to Building", () =>
    Effect.gen(function* () {
      const sentCalls: Array<{
        readonly commandId: string;
        readonly messageId: string;
        readonly text: string;
      }> = [];
      let shouldFailNext = false;

      const customLayer = ProjectBoard.layer.pipe(
        Layer.provide(ProjectBoardCards.layer),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(
              SecureRandom.SecureRandom,
              SecureRandom.make((size) => new Uint8Array(size).fill(++randomSeed)),
            ),
            Layer.mock(ProjectStore.ProjectStoreV2)({
              get: (projectId) =>
                Effect.succeedSome({
                  projectId,
                  title: "T3",
                  workspaceRoot: "/repo",
                } as ProjectStore.ProjectRow),
              list: () => Effect.succeed([]),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadShell: (threadId) =>
                Effect.succeed({
                  id: threadId,
                  projectId: PROJECT,
                  status: "interrupted",
                  worktreePath: "/wt/card",
                } as OrchestrationV2ThreadShell),
              getThreadSnapshot: (_threadId) =>
                Effect.succeed({
                  schemaVersion: 1,
                  snapshotSequence: 1,
                  projection: {
                    runs: [{ id: RunId.make("run-failed-1") }],
                    messages: [
                      { role: "user", text: "Initial task" },
                      { role: "assistant", text: "Tried" },
                      { role: "user", text: "Please fix lint" },
                    ],
                  } as unknown as OrchestrationV2ThreadProjection,
                }),
            }),
            Layer.mock(GitVcsDriver.GitVcsDriver)({
              getReviewDiffPreview: () =>
                Effect.succeed({
                  cwd: "/wt/card",
                  generatedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
                  sources: [
                    {
                      id: "branch-range",
                      kind: "branch-range",
                      title: "Changes",
                      baseRef: "main",
                      headRef: "t3-1",
                      diff: "",
                      diffHash: "h1",
                      truncated: false,
                      files: [
                        { path: "a.ts", previousPath: null, additions: 10, deletions: 2 },
                        { path: "b.ts", previousPath: null, additions: 5, deletions: 0 },
                      ],
                    },
                    {
                      id: "working-tree",
                      kind: "working-tree",
                      title: "Uncommitted",
                      baseRef: "HEAD",
                      headRef: null,
                      diff: "",
                      diffHash: "h2",
                      truncated: false,
                      files: [
                        // Same path a.ts touched again; counted once in filesChanged.
                        { path: "a.ts", previousPath: null, additions: 3, deletions: 1 },
                        { path: "c.ts", previousPath: null, additions: 2, deletions: 0 },
                      ],
                    },
                  ],
                }),
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              sendToThread: (input) =>
                Effect.suspend(() => {
                  sentCalls.push({
                    commandId: input.commandId,
                    messageId: input.messageId,
                    text: input.text,
                  });
                  if (shouldFailNext) {
                    shouldFailNext = false;
                    return Effect.fail(new Error("transient") as never);
                  }
                  return Effect.succeed({} as never);
                }),
            }),
          ),
        ),
        Layer.provide(SqlitePersistence.layerMemory),
      );

      yield* Effect.gen(function* () {
        const board = yield* ProjectBoard.ProjectBoard;
        const created = yield* board.createCard({
          projectId: PROJECT,
          column: "todo",
          title: "Feature",
        });
        const started = yield* board.startCard({ cardId: created.id });
        yield* board.recordLaunchBranch({
          cardId: created.id,
          threadId: started.threadId!,
          branch: "t3-1",
          baseBranch: "main",
        });
        yield* board.finishLaunch({
          cardId: created.id,
          threadId: started.threadId!,
          error: null,
        });
        yield* board.moveCard({ cardId: created.id, column: "review", beforeCardId: null });

        // Diff stats reads branch-range only so working-tree changes are not double-counted.
        const stats = yield* board.getCardDiffStats({ cardId: created.id });
        expect(stats).toEqual({ filesChanged: 2, additions: 15, deletions: 2 });

        // First sendBack fails transiently; retry reuses exact same commandId & messageId.
        shouldFailNext = true;
        const failed = yield* board
          .sendBackCard({ cardId: created.id, message: "Add unit tests" })
          .pipe(Effect.flip);
        expect(failed._tag).toBe("ProjectBoardActionError");

        const sent = yield* board.sendBackCard({
          cardId: created.id,
          message: "Add unit tests",
        });
        expect(sent.column).toBe("building");
        expect(sent.reviewedAt).not.toBeNull();
        expect(sent.buildingSince).not.toBeNull();
        expect(sentCalls).toHaveLength(2);
        expect(sentCalls[0]!.commandId).toBe(sentCalls[1]!.commandId);
        expect(sentCalls[0]!.messageId).toBe(sentCalls[1]!.messageId);
        expect(sentCalls[1]!.text).toBe("Add unit tests");

        // Retry on a failed thread resends the last user message with deterministic ids.
        const retried1 = yield* board.retryCard({ cardId: created.id });
        const retried2 = yield* board.retryCard({ cardId: created.id });
        expect(retried1.id).toBe(created.id);
        expect(retried2.id).toBe(created.id);
        expect(sentCalls[2]!.text).toBe("Please fix lint");
        expect(sentCalls[2]!.commandId).toBe(sentCalls[3]!.commandId);
        expect(sentCalls[2]!.messageId).toBe(sentCalls[3]!.messageId);
      }).pipe(Effect.provide(customLayer));
    }),
  );
});

describe("ProjectBoard.mergeCard and removeCardWorktree (real git repos)", () => {
  const runGit = (cwd: string, args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const git = yield* GitVcsDriver.GitVcsDriver;
      const result = yield* git.execute({
        operation: "ProjectBoard.test.git",
        cwd,
        args,
        env: {
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      });
      return result.stdout.trim();
    });

  const makeGitFixture = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tmpDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-board-merge-" });
    const rootDir = path.join(tmpDir, "repo");
    const worktreeDir = path.join(tmpDir, "wt");
    yield* fileSystem.makeDirectory(rootDir, { recursive: true });

    const gitDriverLayer = GitVcsDriver.layer.pipe(
      Layer.provide(ServerConfig.layerTest(rootDir, { prefix: "t3-board-merge-cfg-" })),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );

    let currentWorktreePath: string | null = worktreeDir;
    const dispatchedCommands: Array<{
      readonly type: string;
      readonly threadId?: string;
      readonly worktreePath?: string | null;
    }> = [];

    const gitLayer = Layer.mergeAll(
      gitDriverLayer,
      NodeServices.layer,
      ProjectBoard.layer.pipe(
        Layer.provide(ProjectBoardCards.layer),
        Layer.provide(gitDriverLayer),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(
              SecureRandom.SecureRandom,
              SecureRandom.make((size) => new Uint8Array(size).fill(++randomSeed)),
            ),
            Layer.mock(ProjectStore.ProjectStoreV2)({
              get: (projectId) =>
                Effect.succeedSome({
                  projectId,
                  title: "T3",
                  workspaceRoot: rootDir,
                } as ProjectStore.ProjectRow),
              list: () => Effect.succeed([]),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadShell: (threadId) =>
                Effect.succeed({
                  id: threadId,
                  projectId: PROJECT,
                  worktreePath: currentWorktreePath,
                } as OrchestrationV2ThreadShell),
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              dispatch: (command) =>
                Effect.sync(() => {
                  dispatchedCommands.push(
                    command as {
                      readonly type: string;
                      readonly threadId?: string;
                      readonly worktreePath?: string | null;
                    },
                  );
                  if (command.type === "thread.metadata.update" && command.worktreePath === null) {
                    currentWorktreePath = null;
                  }
                  return {} as never;
                }),
            }),
          ),
        ),
        Layer.provide(SqlitePersistence.layerMemory),
      ),
    );

    yield* Effect.gen(function* () {
      yield* runGit(rootDir, ["init", "-b", "main"]);
      yield* runGit(rootDir, ["config", "user.name", "Test"]);
      yield* runGit(rootDir, ["config", "user.email", "test@example.com"]);
      yield* fileSystem.writeFileString(path.join(rootDir, "file.txt"), "base\n");
      yield* runGit(rootDir, ["add", "-A"]);
      yield* runGit(rootDir, ["commit", "-m", "initial"]);
      yield* runGit(rootDir, ["worktree", "add", "-b", "t3-1", worktreeDir, "main"]);
    }).pipe(Effect.provide(gitDriverLayer));

    return { rootDir, worktreeDir, gitLayer, dispatchedCommands };
  }).pipe(Effect.provide(NodeServices.layer));

  const seedReviewCard = Effect.gen(function* () {
    const board = yield* ProjectBoard.ProjectBoard;
    const created = yield* board.createCard({
      projectId: PROJECT,
      column: "todo",
      title: "Ship feature",
    });
    const started = yield* board.startCard({ cardId: created.id });
    yield* board.recordLaunchBranch({
      cardId: created.id,
      threadId: started.threadId!,
      branch: "t3-1",
      baseBranch: "main",
    });
    yield* board.finishLaunch({
      cardId: created.id,
      threadId: started.threadId!,
      error: null,
    });
    return yield* board.moveCard({ cardId: created.id, column: "review", beforeCardId: null });
  });

  it.live(
    "cleanly merges a branch into baseBranch, stamps reviewedAt, moves card to Done, and removes worktree idempotently",
    () =>
      Effect.gen(function* () {
        const { rootDir, worktreeDir, gitLayer, dispatchedCommands } = yield* makeGitFixture;
        yield* Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fileSystem.writeFileString(path.join(worktreeDir, "feature.txt"), "hello\n");
          yield* runGit(worktreeDir, ["add", "-A"]);
          yield* runGit(worktreeDir, ["commit", "-m", "add feature"]);

          const board = yield* ProjectBoard.ProjectBoard;
          const card = yield* seedReviewCard;
          const result = yield* board.mergeCard({ cardId: card.id });
          expect(result).toEqual({ status: "merged" });

          const updated = (yield* board.listCards({ projectId: PROJECT })).cards.find(
            (c) => c.id === card.id,
          );
          expect(updated?.column).toBe("done");
          expect(updated?.reviewedAt).not.toBeNull();
          expect(updated?.mergeConflictAt).toBeNull();
          expect(yield* fileSystem.readFileString(path.join(rootDir, "feature.txt"))).toBe(
            "hello\n",
          );

          // Remove worktree clears thread worktreePath, keeps branch t3-1, and is idempotent.
          yield* board.removeCardWorktree({ cardId: card.id });
          expect(yield* fileSystem.exists(worktreeDir)).toBe(false);
          expect(yield* runGit(rootDir, ["branch", "--list", "t3-1"])).toContain("t3-1");
          expect(dispatchedCommands).toEqual([
            expect.objectContaining({
              type: "thread.metadata.update",
              threadId: card.threadId,
              worktreePath: null,
            }),
          ]);

          // Second call is a no-op rather than an error.
          yield* board.removeCardWorktree({ cardId: card.id });
          expect(dispatchedCommands).toHaveLength(1);
        }).pipe(Effect.provide(gitLayer));
      }).pipe(Effect.scoped),
  );

  it.live("computes diff stats once per file for committed, uncommitted, and mixed changes", () =>
    Effect.gen(function* () {
      // Case 1: uncommitted only (must not double-count lines).
      {
        const { worktreeDir, gitLayer } = yield* makeGitFixture;
        yield* Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fileSystem.writeFileString(
            path.join(worktreeDir, "file.txt"),
            "base\nline1\nline2\nline3\nline4\n",
          );
          const board = yield* ProjectBoard.ProjectBoard;
          const card = yield* seedReviewCard;
          expect(yield* board.getCardDiffStats({ cardId: card.id })).toEqual({
            filesChanged: 1,
            additions: 4,
            deletions: 0,
          });
        }).pipe(Effect.provide(gitLayer));
      }

      // Case 2: committed only.
      {
        const { worktreeDir, gitLayer } = yield* makeGitFixture;
        yield* Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fileSystem.writeFileString(
            path.join(worktreeDir, "file.txt"),
            "base\nc1\nc2\nc3\n",
          );
          yield* runGit(worktreeDir, ["add", "-A"]);
          yield* runGit(worktreeDir, ["commit", "-m", "committed lines"]);
          const board = yield* ProjectBoard.ProjectBoard;
          const card = yield* seedReviewCard;
          expect(yield* board.getCardDiffStats({ cardId: card.id })).toEqual({
            filesChanged: 1,
            additions: 3,
            deletions: 0,
          });
        }).pipe(Effect.provide(gitLayer));
      }

      // Case 3: committed and uncommitted edits on the same file, plus an untracked file.
      {
        const { worktreeDir, gitLayer } = yield* makeGitFixture;
        yield* Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fileSystem.writeFileString(path.join(worktreeDir, "file.txt"), "base\nc1\nc2\n");
          yield* runGit(worktreeDir, ["add", "-A"]);
          yield* runGit(worktreeDir, ["commit", "-m", "committed part"]);
          yield* fileSystem.writeFileString(
            path.join(worktreeDir, "file.txt"),
            "base\nc1\nc2\nu1\nu2\nu3\n",
          );
          yield* fileSystem.writeFileString(path.join(worktreeDir, "untracked.txt"), "x\ny\n");
          const board = yield* ProjectBoard.ProjectBoard;
          const card = yield* seedReviewCard;
          expect(yield* board.getCardDiffStats({ cardId: card.id })).toEqual({
            filesChanged: 2,
            additions: 7,
            deletions: 0,
          });
        }).pipe(Effect.provide(gitLayer));
      }
    }).pipe(Effect.scoped),
  );

  it.live("auto-commits dirty worktree changes before merging", () =>
    Effect.gen(function* () {
      const { rootDir, worktreeDir, gitLayer } = yield* makeGitFixture;
      yield* Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fileSystem.writeFileString(path.join(worktreeDir, "dirty.txt"), "uncommitted\n");

        const board = yield* ProjectBoard.ProjectBoard;
        const card = yield* seedReviewCard;
        const result = yield* board.mergeCard({ cardId: card.id });
        expect(result).toEqual({ status: "merged" });
        expect(yield* fileSystem.readFileString(path.join(rootDir, "dirty.txt"))).toBe(
          "uncommitted\n",
        );
      }).pipe(Effect.provide(gitLayer));
    }).pipe(Effect.scoped),
  );

  it.live(
    "aborts on conflict, leaves root clean, sets mergeConflictAt, and keeps card in Review",
    () =>
      Effect.gen(function* () {
        const { rootDir, worktreeDir, gitLayer } = yield* makeGitFixture;
        yield* Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fileSystem.writeFileString(path.join(rootDir, "file.txt"), "main change\n");
          yield* runGit(rootDir, ["add", "-A"]);
          yield* runGit(rootDir, ["commit", "-m", "main edit"]);

          yield* fileSystem.writeFileString(path.join(worktreeDir, "file.txt"), "branch change\n");
          yield* runGit(worktreeDir, ["add", "-A"]);
          yield* runGit(worktreeDir, ["commit", "-m", "branch edit"]);

          const board = yield* ProjectBoard.ProjectBoard;
          const card = yield* seedReviewCard;
          const result = yield* board.mergeCard({ cardId: card.id });
          expect(result).toEqual({ status: "conflict" });

          expect(yield* runGit(rootDir, ["status", "--porcelain"])).toBe("");
          const updated = (yield* board.listCards({ projectId: PROJECT })).cards.find(
            (c) => c.id === card.id,
          );
          expect(updated?.column).toBe("review");
          expect(updated?.mergeConflictAt).not.toBeNull();
        }).pipe(Effect.provide(gitLayer));
      }).pipe(Effect.scoped),
  );

  it.live("refuses to merge when project root is on the wrong branch", () =>
    Effect.gen(function* () {
      const { rootDir, worktreeDir, gitLayer } = yield* makeGitFixture;
      yield* Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fileSystem.writeFileString(path.join(worktreeDir, "feature.txt"), "hello\n");
        yield* runGit(worktreeDir, ["add", "-A"]);
        yield* runGit(worktreeDir, ["commit", "-m", "add feature"]);
        yield* runGit(rootDir, ["checkout", "-b", "other-branch"]);

        const board = yield* ProjectBoard.ProjectBoard;
        const card = yield* seedReviewCard;
        const err = yield* board.mergeCard({ cardId: card.id }).pipe(Effect.flip);
        expect(err._tag).toBe("ProjectBoardMergeError");
        expect(err.message).toContain("main");
      }).pipe(Effect.provide(gitLayer));
    }).pipe(Effect.scoped),
  );
});
