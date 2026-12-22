import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import {
  ChatAttachmentId,
  ProjectBoardCardId,
  ProjectId,
  type ProjectBoardColumn,
} from "@t3tools/contracts";

import { sweepStalePendingAttachments } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectBoardCards from "../persistence/ProjectBoardCards.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProjectBoard from "./ProjectBoard.ts";

const PROJECT = ProjectId.make("project-a");
const OTHER_PROJECT = ProjectId.make("project-b");
const MISSING_PROJECT = ProjectId.make("project-missing");
const MISSING_CARD = ProjectBoardCardId.make("card-missing");

const projectRow = (projectId: ProjectId, title: string): ProjectStore.ProjectRow => ({
  projectId,
  title,
  hasCustomTitle: false,
  workspaceRoot: `/tmp/${projectId}`,
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  autoPull: false,
  faviconPath: null,
  projectIcon: null,
  scripts: [],
  trackedFolders: [],
  pinnedAt: null,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
});
const projectRows = [projectRow(PROJECT, "t3code"), projectRow(OTHER_PROJECT, "My Cool App")];

let randomSeed = 0;

const boardLayer = ProjectBoard.layer.pipe(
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
            Option.fromUndefinedOr(projectRows.find((row) => row.projectId === projectId)),
          ),
        list: () => Effect.succeed(projectRows),
      }),
    ),
  ),
  Layer.provideMerge(
    Layer.merge(
      DocumentText.layer,
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-project-board-" }),
    ).pipe(Layer.provideMerge(NodeServices.layer)),
  ),
);
const layer = boardLayer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const makeBoard = Effect.fn(function* (
  titles: ReadonlyArray<string>,
  column: ProjectBoardColumn = "todo",
) {
  const board = yield* ProjectBoard.ProjectBoard;
  const cards = yield* Effect.forEach(titles, (title) =>
    board.createCard({ projectId: PROJECT, column, title }),
  );
  const shown = board.listCards.pipe(
    Effect.map((list) => list.cards.map((card) => `${card.column}:${card.title}`)),
  );
  return { board, cards, shown };
});

describe("ProjectBoard", () => {
  it.effect("adds cards to the bottom of their column with IDs numbered per project", () =>
    Effect.gen(function* () {
      const { board, shown } = yield* makeBoard(["One", "Two"]);
      const other = yield* board.createCard({
        projectId: OTHER_PROJECT,
        column: "todo",
        title: "Three\nlines",
        notes: "Prompt",
      });
      expect(other).toMatchObject({ ref: "MCA-1", notes: "Prompt", priority: "none" });
      const { cards } = yield* board.listCards;
      expect(cards.map((card) => card.ref)).toEqual(["T3-1", "T3-2", "MCA-1"]);
      expect(yield* shown).toEqual(["todo:One", "todo:Two", "todo:Three\nlines"]);

      const error = yield* board
        .createCard({ projectId: MISSING_PROJECT, column: "todo", title: "Lost" })
        .pipe(Effect.flip);
      expect(error._tag).toBe("ProjectBoardProjectNotFoundError");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("changes only the given fields and keeps the card's ID across projects", () =>
    Effect.gen(function* () {
      const { board, cards } = yield* makeBoard(["One"]);
      const cardId = cards[0]!.id;
      yield* board.updateCard({ cardId, notes: "Prompt", priority: "high" });
      expect(yield* board.updateCard({ cardId, title: "Renamed" })).toMatchObject({
        title: "Renamed",
        notes: "Prompt",
        priority: "high",
        projectId: PROJECT,
      });
      expect(
        yield* board.updateCard({ cardId, notes: "", projectId: OTHER_PROJECT }),
      ).toMatchObject({ ref: "T3-1", notes: "", projectId: OTHER_PROJECT });

      const noCard = yield* board
        .updateCard({ cardId: MISSING_CARD, title: "x" })
        .pipe(Effect.flip);
      expect(noCard._tag).toBe("ProjectBoardCardNotFoundError");
      const noProject = yield* board
        .updateCard({ cardId, projectId: MISSING_PROJECT })
        .pipe(Effect.flip);
      expect(noProject._tag).toBe("ProjectBoardProjectNotFoundError");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("moves cards between and within columns", () =>
    Effect.gen(function* () {
      const { board, cards, shown } = yield* makeBoard(["A", "B", "C"]);
      const [a, b, c] = cards.map((card) => card.id) as [
        ProjectBoardCardId,
        ProjectBoardCardId,
        ProjectBoardCardId,
      ];
      yield* board.moveCard({ cardId: c, column: "todo", beforeCardId: a });
      expect(yield* shown).toEqual(["todo:C", "todo:A", "todo:B"]);
      yield* board.moveCard({ cardId: a, column: "building", beforeCardId: null });
      yield* board.moveCard({ cardId: b, column: "building", beforeCardId: a });
      expect(yield* shown).toEqual(["todo:C", "building:B", "building:A"]);
      yield* board.moveCard({ cardId: a, column: "done", beforeCardId: null });
      yield* board.moveCard({ cardId: b, column: "review", beforeCardId: a });
      expect(yield* shown).toEqual(["todo:C", "review:B", "done:A"]);

      const error = yield* board
        .moveCard({ cardId: MISSING_CARD, column: "done", beforeCardId: null })
        .pipe(Effect.flip);
      expect(error._tag).toBe("ProjectBoardCardNotFoundError");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("respaces a column when neighbours leave no room between them", () =>
    Effect.gen(function* () {
      const { board, cards, shown } = yield* makeBoard(["A", "B", "C"]);
      const sql = yield* SqlClient.SqlClient;
      // Earlier builds numbered each project's column on its own, so positions can be equal.
      yield* sql`UPDATE project_board_cards SET position = 1024`;
      const [first, second, third] = (yield* board.listCards).cards;
      yield* board.moveCard({ cardId: third!.id, column: "todo", beforeCardId: second!.id });
      expect((yield* board.listCards).cards.map((card) => card.id)).toEqual([
        first!.id,
        third!.id,
        second!.id,
      ]);
      for (let index = 0; index < 60; index += 1) {
        const list = (yield* board.listCards).cards;
        yield* board.moveCard({
          cardId: list[2]!.id,
          column: "todo",
          beforeCardId: list[1]!.id,
        });
        expect((yield* board.listCards).cards[1]!.id).toBe(list[2]!.id);
      }
      expect(yield* shown).toHaveLength(cards.length);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("deletes a card and tells subscribers", () =>
    Effect.gen(function* () {
      const { board, cards, shown } = yield* makeBoard(["A"]);
      const changes = yield* board.subscribeChanges.pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* board.deleteCard({ cardId: cards[0]!.id });
      expect(yield* shown).toEqual([]);
      expect([...(yield* Fiber.join(changes))]).toHaveLength(2);
      const error = yield* board.deleteCard({ cardId: cards[0]!.id }).pipe(Effect.flip);
      expect(error._tag).toBe("ProjectBoardCardNotFoundError");
    }).pipe(Effect.provide(layer)),
  );
});

describe("pictures", () => {
  const upload = Effect.fn(function* (number: number) {
    const fileSystem = yield* FileSystem.FileSystem;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const id = ChatAttachmentId.make(`pending-00000000-0000-4000-8000-00000000000${number}`);
    yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
    yield* fileSystem.writeFileString(`${attachmentsDir}/${id}.png`, "pixels");
    return {
      type: "image" as const,
      id,
      name: `shot-${number}.png`,
      mimeType: "image/png",
      sizeBytes: 6,
    };
  });
  const files = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    return (yield* fileSystem.readDirectory(attachmentsDir)).toSorted();
  });

  it.effect("keeps a card's files through the upload sweep, until the picture or card goes", () =>
    Effect.gen(function* () {
      const { board, cards } = yield* makeBoard(["A", "B"]);
      const [a, b] = [cards[0]!.id, cards[1]!.id];
      expect(cards[0]!.pictures).toEqual([]);
      yield* board.addPicture({ cardId: a, picture: yield* upload(1) });
      yield* board.addPicture({ cardId: b, picture: yield* upload(2) });
      const both = yield* board.addPicture({ cardId: a, picture: yield* upload(3) });
      const other = (yield* board.listCards).cards[1]!.pictures[0]!;
      expect(both.pictures.map((picture) => picture.name).toSorted()).toEqual([
        "shot-1.png",
        "shot-3.png",
      ]);

      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      sweepStalePendingAttachments({ attachmentsDir, nowMs: Number.MAX_SAFE_INTEGER });
      const owned = [...both.pictures, other].map((picture) => `${picture.id}.png`);
      expect(yield* files).toEqual(owned.toSorted());

      const [first, second] = both.pictures;
      // Another card's picture is not this card's to remove.
      yield* board.removePicture({ cardId: b, pictureId: first!.id });
      expect(yield* files).toHaveLength(3);
      const left = yield* board.removePicture({ cardId: a, pictureId: first!.id });
      expect(left.pictures).toEqual([second]);
      expect(yield* files).toEqual([`${second!.id}.png`, `${other.id}.png`].toSorted());

      yield* board.deleteCard({ cardId: a });
      expect(yield* files).toEqual([`${other.id}.png`]);
      const sql = yield* SqlClient.SqlClient;
      expect(yield* sql`SELECT picture_id FROM project_board_card_pictures`).toHaveLength(1);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses pictures for a missing card and files it was not given as an upload", () =>
    Effect.gen(function* () {
      const { board, cards } = yield* makeBoard(["A"]);
      const picture = yield* upload(1);
      const noCard = yield* board.addPicture({ cardId: MISSING_CARD, picture }).pipe(Effect.flip);
      expect(noCard._tag).toBe("ProjectBoardCardNotFoundError");
      expect(yield* files).toEqual([`${picture.id}.png`]);

      const id = ChatAttachmentId.make("thread-1-00000000-0000-4000-8000-000000000009");
      const notUpload = yield* board
        .addPicture({ cardId: cards[0]!.id, picture: { ...picture, id } })
        .pipe(Effect.flip);
      expect(notUpload._tag).toBe("ProjectBoardStorageError");
      expect((yield* board.listCards).cards[0]!.pictures).toEqual([]);
    }).pipe(Effect.provide(layer)),
  );
});

describe("defaultCardPrefix", () => {
  it("uses initials, then the first letters, then PB", () => {
    const prefixes = [
      "My Cool App",
      "t3code",
      "camelCaseName",
      "x",
      "HTTPServer",
      "日本",
      "a-b_c.d/e",
    ];
    expect(prefixes.map(ProjectBoard.defaultCardPrefix)).toEqual([
      "MCA",
      "T3",
      "CCN",
      "X",
      "HS",
      "PB",
      "ABCD",
    ]);
  });
});

/** The board tables as the last agent-running build left them. */
const seedAgentBuild = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE project_board_cards (
      card_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, ref_prefix TEXT, ref_number INTEGER,
      column_key TEXT NOT NULL, position REAL NOT NULL, title TEXT NOT NULL, notes TEXT, prompt TEXT,
      thread_id TEXT, priority TEXT NOT NULL DEFAULT 'none', labels TEXT NOT NULL DEFAULT '[]',
      checklist TEXT NOT NULL DEFAULT '[]', branch TEXT, launch_state TEXT, queue_order INTEGER,
      archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE project_board_projects (
      project_id TEXT PRIMARY KEY, card_prefix TEXT NOT NULL, next_card_number INTEGER NOT NULL,
      concurrency_limit INTEGER NOT NULL DEFAULT 3
    )
  `;
  yield* sql`INSERT INTO project_board_projects VALUES (${PROJECT}, 'T3', 5, 3)`;
  const at = "2026-12-01T00:00:00.000Z";
  const add = (card: {
    readonly id: string;
    readonly column?: string;
    readonly ref?: number | null;
    readonly notes?: string;
    readonly prompt?: string;
    readonly checklist?: string;
    readonly archivedAt?: string;
  }) => sql`
    INSERT INTO project_board_cards (
      card_id, project_id, ref_prefix, ref_number, column_key, position, title, notes, prompt,
      thread_id, checklist, launch_state, queue_order, archived_at, created_at, updated_at
    ) VALUES (
      ${card.id}, ${PROJECT}, ${card.ref === null ? null : "T3"}, ${card.ref ?? null},
      ${card.column ?? "todo"}, 1024, ${card.id}, ${card.notes ?? null}, ${card.prompt ?? null},
      'thread-1', ${card.checklist ?? "[]"}, 'pending', 1, ${card.archivedAt ?? null}, ${at}, ${at}
    )
  `;
  yield* add({ id: "a-plain", ref: 1, notes: "Only notes" });
  yield* add({
    id: "b-all",
    ref: 2,
    notes: "Notes",
    prompt: "Do it",
    checklist: '[{"id":"1","text":"open","done":false},{"id":"2","text":"ticked","done":true}]',
  });
  yield* add({ id: "c-prompt", ref: 3, prompt: "Just a prompt" });
  yield* add({ id: "d-broken", ref: 4, checklist: "not json" });
  yield* add({ id: "e-doing", ref: null, column: "doing" });
  yield* add({ id: "f-archived", ref: null, column: "done", archivedAt: at });
});

describe("opening a database from an earlier build", () => {
  const list = Effect.gen(function* () {
    const board = yield* ProjectBoard.ProjectBoard;
    return (yield* board.listCards).cards;
  }).pipe(Effect.provide(boardLayer));

  it.effect("keeps every card and shows its prompt and checklist in the notes, once", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedAgentBuild;
      const first = yield* list;
      expect(first.map((card) => [card.id, card.column, card.ref, card.notes])).toEqual([
        ["a-plain", "todo", "T3-1", "Only notes"],
        ["b-all", "todo", "T3-2", "Notes\n\nDo it\n\n- [ ] open\n- [x] ticked"],
        ["c-prompt", "todo", "T3-3", "Just a prompt"],
        ["d-broken", "todo", "T3-4", "not json"],
        ["e-doing", "building", "T3-5", ""],
        ["f-archived", "done", "T3-6", ""],
      ]);

      yield* sql`UPDATE project_board_cards SET notes = 'Edited' WHERE card_id = 'b-all'`;
      const second = yield* list;
      expect(second.map((card) => card.notes)).toEqual(
        first.map((card) => (card.id === "b-all" ? "Edited" : card.notes)),
      );
      // The old columns stay as they were.
      expect(
        yield* sql`
          SELECT prompt, thread_id, launch_state, queue_order
          FROM project_board_cards WHERE card_id = 'b-all'
        `,
      ).toEqual([
        { prompt: "Do it", thread_id: "thread-1", launch_state: "pending", queue_order: 1 },
      ]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("drops the ledger row early builds recorded as migration 128", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = 128`;
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (128, 'ProjectBoardCards')
      `;
      yield* list;
      expect(
        yield* sql`SELECT name FROM effect_sql_migrations WHERE name = 'ProjectBoardCards'`,
      ).toEqual([]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
