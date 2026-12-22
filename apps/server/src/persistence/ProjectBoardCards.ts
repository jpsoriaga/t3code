import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import {
  ProjectBoardCard,
  ProjectBoardCardId,
  ProjectBoardPicture,
  ProjectId,
  type ProjectBoardColumn,
  type ProjectBoardPriority,
} from "@t3tools/contracts";

import {
  PersistenceDecodeError,
  PersistenceSqlError,
  type ProjectBoardCardsRepositoryError,
} from "./Errors.ts";

/** Gap between neighbouring positions, so a card can later be placed between two without renumbering. */
const POSITION_STEP = 1024;

const CardRow = ProjectBoardCard.mapFields(
  Struct.assign({ pictures: Schema.fromJsonString(Schema.Array(ProjectBoardPicture)) }),
);
const CardWithoutRefRow = Schema.Struct({ id: ProjectBoardCardId, projectId: ProjectId });

const LegacyChecklistJson = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ text: Schema.String, done: Schema.Boolean })),
);
const decodeLegacyChecklist = Schema.decodeUnknownOption(LegacyChecklistJson);

/** Persisted cards of every project's board. Columns and positions are shared by all projects. */
export class ProjectBoardCardsRepository extends Context.Service<
  ProjectBoardCardsRepository,
  {
    /** Every card, grouped by column in board order. */
    readonly list: Effect.Effect<ReadonlyArray<ProjectBoardCard>, ProjectBoardCardsRepositoryError>;
    /** Inserts a card at the bottom of its column. `defaultPrefix` starts a project's card IDs. */
    readonly insert: (input: {
      readonly id: ProjectBoardCardId;
      readonly projectId: ProjectId;
      readonly defaultPrefix: string;
      readonly column: ProjectBoardColumn;
      readonly title: string;
      readonly notes: string;
      readonly createdAt: string;
    }) => Effect.Effect<ProjectBoardCard, ProjectBoardCardsRepositoryError>;
    /** Changes the given fields. None when the card is gone. */
    readonly update: (input: {
      readonly cardId: ProjectBoardCardId;
      readonly title?: string | undefined;
      readonly notes?: string | undefined;
      readonly priority?: ProjectBoardPriority | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly updatedAt: string;
    }) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardCardsRepositoryError>;
    /**
     * Places a card directly above `beforeCardId` in the column, or at its bottom when null or
     * when that card is not in the column. None when the card is gone.
     */
    readonly move: (input: {
      readonly cardId: ProjectBoardCardId;
      readonly column: ProjectBoardColumn;
      readonly beforeCardId: ProjectBoardCardId | null;
      readonly updatedAt: string;
    }) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardCardsRepositoryError>;
    /** The deleted card, whose picture files are the caller's to remove. None when it is gone. */
    readonly delete: (
      cardId: ProjectBoardCardId,
    ) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardCardsRepositoryError>;
    /** None when the card is gone; the picture is then not recorded. */
    readonly addPicture: (input: {
      readonly cardId: ProjectBoardCardId;
      readonly picture: ProjectBoardPicture;
      readonly createdAt: string;
    }) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardCardsRepositoryError>;
    /** `removed` is false when the card has no such picture. */
    readonly removePicture: (input: {
      readonly cardId: ProjectBoardCardId;
      readonly pictureId: string;
    }) => Effect.Effect<
      { readonly removed: boolean; readonly card: Option.Option<ProjectBoardCard> },
      ProjectBoardCardsRepositoryError
    >;
    /** Cards created before card IDs existed, oldest first. */
    readonly listWithoutRef: Effect.Effect<
      ReadonlyArray<typeof CardWithoutRefRow.Type>,
      ProjectBoardCardsRepositoryError
    >;
    readonly assignRef: (input: {
      readonly cardId: ProjectBoardCardId;
      readonly projectId: ProjectId;
      readonly defaultPrefix: string;
    }) => Effect.Effect<void, ProjectBoardCardsRepositoryError>;
  }
>()("t3/persistence/ProjectBoardCards/ProjectBoardCardsRepository") {}

function toSqlOrDecodeError(operation: string) {
  return (cause: unknown): ProjectBoardCardsRepositoryError =>
    Schema.isSchemaError(cause)
      ? PersistenceDecodeError.fromSchemaError(`ProjectBoardCardsRepository.${operation}`, cause)
      : new PersistenceSqlError({ operation: `ProjectBoardCardsRepository.${operation}`, cause });
}

/**
 * The board is a fork-only feature, so its table lives outside the numbered migration ledger: the
 * migrator skips every id below the highest recorded one, so any fork id would block upstream's.
 * Databases from earlier builds also hold agent, milestone and archive columns; they stay unread.
 */
const ensureSchema = Effect.fn("ProjectBoardCardsRepository.ensureSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS project_board_cards (
      card_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      column_key TEXT NOT NULL,
      position REAL NOT NULL,
      title TEXT NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  const tableInfo = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(project_board_cards)
  `;
  const columns = new Set(tableInfo.map((column) => column.name));
  for (const [name, definition] of [
    ["priority", "TEXT NOT NULL DEFAULT 'none'"],
    ["prompt", "TEXT"],
    ["checklist", "TEXT NOT NULL DEFAULT '[]'"],
    ["ref_prefix", "TEXT"],
    ["ref_number", "INTEGER"],
    ["notes_merged_at", "TEXT"],
  ] as const) {
    if (!columns.has(name)) {
      yield* sql`ALTER TABLE project_board_cards ADD COLUMN ${sql(name)} ${sql.literal(definition)}`;
    }
  }
  yield* sql`
    CREATE TABLE IF NOT EXISTS project_board_projects (
      project_id TEXT PRIMARY KEY,
      card_prefix TEXT NOT NULL,
      next_card_number INTEGER NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS project_board_card_pictures (
      picture_id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL,
      name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  // The first builds had one Doing column.
  yield* sql`UPDATE project_board_cards SET column_key = 'building' WHERE column_key = 'doing'`;
  // Early builds recorded the table as migration 128, which upstream's own 128 would collide with.
  const ledger = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (ledger.length > 0) {
    yield* sql`
      DELETE FROM effect_sql_migrations WHERE migration_id = 128 AND name = 'ProjectBoardCards'
    `;
  }
});

/**
 * Cards used to keep a prompt and a checklist apart from their notes. Appends both to the notes
 * once per card; the old columns keep their values.
 */
const mergePromptAndChecklistIntoNotes = Effect.fn(
  "ProjectBoardCardsRepository.mergePromptAndChecklistIntoNotes",
)(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly id: string;
    readonly notes: string | null;
    readonly prompt: string | null;
    readonly checklist: string;
  }>`
    SELECT card_id AS "id", notes, prompt, checklist
    FROM project_board_cards
    WHERE notes_merged_at IS NULL
      AND (TRIM(COALESCE(prompt, '')) <> '' OR checklist <> '[]')
  `;
  for (const row of rows) {
    // An unreadable checklist is kept as its raw text.
    const checklist = Option.match(decodeLegacyChecklist(row.checklist), {
      onNone: () => row.checklist,
      onSome: (items) =>
        items.map((item) => `- [${item.done ? "x" : " "}] ${item.text}`).join("\n"),
    });
    const notes = [row.notes, row.prompt, checklist].filter((part) => part?.trim()).join("\n\n");
    yield* sql`
      UPDATE project_board_cards
      SET notes = ${notes}, notes_merged_at = CURRENT_TIMESTAMP
      WHERE card_id = ${row.id}
    `;
  }
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* ensureSchema().pipe(Effect.orDie);
  yield* sql.withTransaction(mergePromptAndChecklistIntoNotes()).pipe(Effect.orDie);

  const cardColumns = sql`
    card_id AS "id", project_id AS "projectId",
    COALESCE(ref_prefix || '-' || ref_number, '') AS "ref",
    column_key AS "column", title, COALESCE(notes, '') AS "notes", priority,
    (
      SELECT json_group_array(
        json_object(
          'type', 'image', 'id', picture_id, 'name', name, 'mimeType', mime_type,
          'sizeBytes', size_bytes
        )
        ORDER BY pictures.created_at, picture_id
      )
      FROM project_board_card_pictures AS pictures
      WHERE pictures.card_id = project_board_cards.card_id
    ) AS "pictures",
    updated_at AS "updatedAt"
  `;

  const listRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: CardRow,
    execute: () => sql`
      SELECT ${cardColumns}
      FROM project_board_cards
      ORDER BY
        CASE column_key WHEN 'todo' THEN 0 WHEN 'building' THEN 1 WHEN 'review' THEN 2 ELSE 3 END,
        position, card_id
    `,
  });

  const getRow = SqlSchema.findOneOption({
    Request: ProjectBoardCardId,
    Result: CardRow,
    execute: (cardId) => sql`
      SELECT ${cardColumns} FROM project_board_cards WHERE card_id = ${cardId}
    `,
  });

  const listWithoutRef = SqlSchema.findAll({
    Request: Schema.Void,
    Result: CardWithoutRefRow,
    execute: () => sql`
      SELECT card_id AS "id", project_id AS "projectId"
      FROM project_board_cards
      WHERE ref_prefix IS NULL OR ref_number IS NULL
      ORDER BY created_at, card_id
    `,
  });

  /** Gives the card its project's next number. Run inside a transaction. */
  const assignRefInTransaction = Effect.fn("ProjectBoardCardsRepository.assignRefInTransaction")(
    function* (input: {
      readonly cardId: ProjectBoardCardId;
      readonly projectId: ProjectId;
      readonly defaultPrefix: string;
    }) {
      yield* sql`
        INSERT OR IGNORE INTO project_board_projects (project_id, card_prefix, next_card_number)
        VALUES (${input.projectId}, ${input.defaultPrefix}, 1)
      `;
      yield* sql`
        UPDATE project_board_cards
        SET (ref_prefix, ref_number) = (
          SELECT card_prefix, next_card_number
          FROM project_board_projects WHERE project_id = ${input.projectId}
        )
        WHERE card_id = ${input.cardId}
      `;
      yield* sql`
        UPDATE project_board_projects
        SET next_card_number = next_card_number + 1
        WHERE project_id = ${input.projectId}
      `;
    },
  );

  const moveInTransaction = Effect.fn("ProjectBoardCardsRepository.moveInTransaction")(function* (
    input: Parameters<ProjectBoardCardsRepository["Service"]["move"]>[0],
  ) {
    const slots = yield* sql<{ readonly id: string; readonly position: number }>`
      SELECT card_id AS "id", position
      FROM project_board_cards
      WHERE column_key = ${input.column}
      ORDER BY position, card_id
    `;
    const currentIndex = slots.findIndex((slot) => slot.id === input.cardId);
    const others = slots.filter((slot) => slot.id !== input.cardId);
    const anchorIndex = others.findIndex((slot) => slot.id === input.beforeCardId);
    const index = anchorIndex === -1 ? others.length : anchorIndex;
    if (currentIndex === index) return yield* getRow(input.cardId);

    const below = others[index - 1]?.position ?? 0;
    const above = others[index]?.position ?? below + 2 * POSITION_STEP;
    let position = (below + above) / 2;
    // Two neighbours can share a position, and halving runs out of float precision after ~50
    // inserts into one gap; respace the column then.
    if (!(position > below && position < above)) {
      yield* Effect.forEach(
        others,
        (slot, slotIndex) => sql`
          UPDATE project_board_cards
          SET position = ${(slotIndex < index ? slotIndex + 1 : slotIndex + 2) * POSITION_STEP}
          WHERE card_id = ${slot.id}
        `,
        { discard: true },
      );
      position = (index + 1) * POSITION_STEP;
    }
    yield* sql`
      UPDATE project_board_cards
      SET column_key = ${input.column}, position = ${position}, updated_at = ${input.updatedAt}
      WHERE card_id = ${input.cardId}
    `;
    return yield* getRow(input.cardId);
  });

  return ProjectBoardCardsRepository.of({
    list: listRows(undefined).pipe(
      Effect.mapError(toSqlOrDecodeError("list")),
      Effect.withSpan("ProjectBoardCardsRepository.list"),
    ),
    insert: Effect.fn("ProjectBoardCardsRepository.insert")(
      function* (input) {
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`
              INSERT INTO project_board_cards (
                card_id, project_id, column_key, position, title, notes, created_at, updated_at
              )
              VALUES (
                ${input.id}, ${input.projectId}, ${input.column},
                (
                  SELECT COALESCE(MAX(position), 0) + ${POSITION_STEP}
                  FROM project_board_cards WHERE column_key = ${input.column}
                ),
                ${input.title}, ${input.notes}, ${input.createdAt}, ${input.createdAt}
              )
            `;
            yield* assignRefInTransaction({ ...input, cardId: input.id });
            return Option.getOrThrow(yield* getRow(input.id));
          }),
        );
      },
      Effect.mapError(toSqlOrDecodeError("insert")),
    ),
    update: Effect.fn("ProjectBoardCardsRepository.update")(
      function* (input) {
        yield* sql`
          UPDATE project_board_cards
          SET
            title = COALESCE(${input.title ?? null}, title),
            notes = COALESCE(${input.notes ?? null}, notes),
            priority = COALESCE(${input.priority ?? null}, priority),
            project_id = COALESCE(${input.projectId ?? null}, project_id),
            updated_at = ${input.updatedAt}
          WHERE card_id = ${input.cardId}
        `;
        return yield* getRow(input.cardId);
      },
      Effect.mapError(toSqlOrDecodeError("update")),
    ),
    move: Effect.fn("ProjectBoardCardsRepository.move")(
      function* (input) {
        return yield* sql.withTransaction(moveInTransaction(input));
      },
      Effect.mapError(toSqlOrDecodeError("move")),
    ),
    delete: Effect.fn("ProjectBoardCardsRepository.delete")(
      function* (cardId) {
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const card = yield* getRow(cardId);
            yield* sql`DELETE FROM project_board_card_pictures WHERE card_id = ${cardId}`;
            yield* sql`DELETE FROM project_board_cards WHERE card_id = ${cardId}`;
            return card;
          }),
        );
      },
      Effect.mapError(toSqlOrDecodeError("delete")),
    ),
    addPicture: Effect.fn("ProjectBoardCardsRepository.addPicture")(
      function* ({ cardId, picture, createdAt }) {
        yield* sql`
          INSERT INTO project_board_card_pictures (
            picture_id, card_id, name, mime_type, size_bytes, created_at
          )
          SELECT
            ${picture.id}, card_id, ${picture.name}, ${picture.mimeType}, ${picture.sizeBytes},
            ${createdAt}
          FROM project_board_cards WHERE card_id = ${cardId}
        `;
        return yield* getRow(cardId);
      },
      Effect.mapError(toSqlOrDecodeError("addPicture")),
    ),
    removePicture: Effect.fn("ProjectBoardCardsRepository.removePicture")(
      function* ({ cardId, pictureId }) {
        const removed = yield* sql`
          DELETE FROM project_board_card_pictures
          WHERE picture_id = ${pictureId} AND card_id = ${cardId}
          RETURNING picture_id
        `;
        return { removed: removed.length > 0, card: yield* getRow(cardId) };
      },
      Effect.mapError(toSqlOrDecodeError("removePicture")),
    ),
    listWithoutRef: listWithoutRef(undefined).pipe(
      Effect.mapError(toSqlOrDecodeError("listWithoutRef")),
      Effect.withSpan("ProjectBoardCardsRepository.listWithoutRef"),
    ),
    assignRef: Effect.fn("ProjectBoardCardsRepository.assignRef")(
      function* (input) {
        yield* sql.withTransaction(assignRefInTransaction(input));
      },
      Effect.mapError(toSqlOrDecodeError("assignRef")),
    ),
  });
});

export const layer = Layer.effect(ProjectBoardCardsRepository, make);
