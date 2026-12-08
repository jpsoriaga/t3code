import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import {
  IsoDateTime,
  ProjectBoardCard,
  ProjectBoardCardId,
  ProjectBoardCardLabels,
  ProjectBoardCardNotes,
  ProjectBoardCardPrompt,
  ProjectBoardCardTitle,
  ProjectBoardChecklist,
  ProjectBoardColumn,
  ProjectBoardOpenCardCount,
  ProjectBoardPriority,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";

import {
  PersistenceDecodeError,
  PersistenceSqlError,
  type ProjectBoardCardsRepositoryError,
} from "./Errors.ts";

/** Gap between neighbouring positions, so a card can later be placed between two without renumbering. */
const POSITION_STEP = 1024;

const CardLabelsJson = Schema.fromJsonString(ProjectBoardCardLabels);
const ChecklistJson = Schema.fromJsonString(ProjectBoardChecklist);

const ProjectBoardCardRow = Schema.Struct({
  id: ProjectBoardCardId,
  projectId: ProjectId,
  column: ProjectBoardColumn,
  position: Schema.Number,
  title: ProjectBoardCardTitle,
  notes: Schema.NullOr(ProjectBoardCardNotes),
  prompt: Schema.NullOr(ProjectBoardCardPrompt),
  threadId: Schema.NullOr(ThreadId),
  threadLinkedAt: Schema.NullOr(IsoDateTime),
  reviewedAt: Schema.NullOr(IsoDateTime),
  priority: ProjectBoardPriority,
  labels: CardLabelsJson,
  checklist: ChecklistJson,
  doneAt: Schema.NullOr(IsoDateTime),
  archivedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

const InsertCardRequest = Schema.Struct({
  id: ProjectBoardCardId,
  projectId: ProjectId,
  column: ProjectBoardColumn,
  title: ProjectBoardCardTitle,
  notes: Schema.NullOr(ProjectBoardCardNotes),
  prompt: Schema.NullOr(ProjectBoardCardPrompt),
  threadId: Schema.NullOr(ThreadId),
  priority: ProjectBoardPriority,
  labels: CardLabelsJson,
  checklist: ChecklistJson,
  createdAt: Schema.String,
});

const UpdateCardRequest = Schema.Struct({
  cardId: ProjectBoardCardId,
  title: ProjectBoardCardTitle,
  notes: Schema.NullOr(ProjectBoardCardNotes),
  prompt: Schema.NullOr(ProjectBoardCardPrompt),
  threadId: Schema.NullOr(ThreadId),
  threadLinkedAt: Schema.NullOr(Schema.String),
  reviewedAt: Schema.NullOr(Schema.String),
  priority: ProjectBoardPriority,
  labels: CardLabelsJson,
  updatedAt: Schema.String,
});

const SetChecklistRequest = Schema.Struct({
  cardId: ProjectBoardCardId,
  checklist: ChecklistJson,
  updatedAt: Schema.String,
});

const SetArchivedRequest = Schema.Struct({
  cardId: ProjectBoardCardId,
  archivedAt: Schema.NullOr(Schema.String),
  doneAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});

const MoveCardRequest = Schema.Struct({
  cardId: ProjectBoardCardId,
  projectId: ProjectId,
  column: ProjectBoardColumn,
  beforeCardId: Schema.NullOr(ProjectBoardCardId),
  updatedAt: Schema.String,
});

const MoveCardToProjectRequest = Schema.Struct({
  cardId: ProjectBoardCardId,
  projectId: ProjectId,
  updatedAt: Schema.String,
});

const LinkStartedThreadRequest = Schema.Struct({
  cardId: ProjectBoardCardId,
  threadId: ThreadId,
  updatedAt: Schema.String,
});

const ColumnRequest = Schema.Struct({
  projectId: ProjectId,
  column: ProjectBoardColumn,
});

const ColumnSlotRow = Schema.Struct({
  id: ProjectBoardCardId,
  position: Schema.Number,
});

const PlaceCardRequest = Schema.Struct({
  cardId: ProjectBoardCardId,
  column: ProjectBoardColumn,
  position: Schema.Number,
  updatedAt: Schema.String,
});

const SetPositionRequest = Schema.Struct({
  cardId: ProjectBoardCardId,
  position: Schema.Number,
});

const DeletedCardRow = Schema.Struct({
  id: ProjectBoardCardId,
});

/** Persisted cards of every project's board. Each project's board is the rows with its id. */
export class ProjectBoardCardsRepository extends Context.Service<
  ProjectBoardCardsRepository,
  {
    readonly listByProject: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<ProjectBoardCard>, ProjectBoardCardsRepositoryError>;
    readonly listAll: () => Effect.Effect<
      ReadonlyArray<ProjectBoardCard>,
      ProjectBoardCardsRepositoryError
    >;
    readonly openCardCounts: () => Effect.Effect<
      ReadonlyArray<ProjectBoardOpenCardCount>,
      ProjectBoardCardsRepositoryError
    >;
    readonly get: (
      cardId: ProjectBoardCardId,
    ) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardCardsRepositoryError>;
    /** Inserts a card at the bottom of its column. */
    readonly insert: (
      input: typeof InsertCardRequest.Type,
    ) => Effect.Effect<ProjectBoardCard, ProjectBoardCardsRepositoryError>;
    readonly update: (
      input: typeof UpdateCardRequest.Type,
    ) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardCardsRepositoryError>;
    /**
     * Places a card directly above `beforeCardId` in the target column, or at its bottom when
     * null or when that card is not in the column. Leaves a card already in that slot untouched.
     */
    readonly move: (
      input: typeof MoveCardRequest.Type,
    ) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardCardsRepositoryError>;
    /**
     * Rewrites a card's checklist from its current one in a single transaction, so concurrent
     * edits to the same card never lose each other. None when the card is gone.
     */
    readonly editChecklist: (input: {
      readonly cardId: ProjectBoardCardId;
      readonly edit: (checklist: ProjectBoardChecklist) => ProjectBoardChecklist;
      readonly updatedAt: string;
    }) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardCardsRepositoryError>;
    readonly setArchived: (
      input: typeof SetArchivedRequest.Type,
    ) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardCardsRepositoryError>;
    /** Links a just-started thread and moves the card to the bottom of Doing. */
    readonly linkStartedThread: (
      input: typeof LinkStartedThreadRequest.Type,
    ) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardCardsRepositoryError>;
    /** Moves a card to the bottom of the same column on another project's board, unlinking its thread. */
    readonly moveToProject: (
      input: typeof MoveCardToProjectRequest.Type,
    ) => Effect.Effect<Option.Option<ProjectBoardCard>, ProjectBoardCardsRepositoryError>;
    readonly delete: (
      cardId: ProjectBoardCardId,
    ) => Effect.Effect<boolean, ProjectBoardCardsRepositoryError>;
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
      prompt TEXT,
      thread_id TEXT,
      thread_linked_at TEXT,
      reviewed_at TEXT,
      priority TEXT NOT NULL DEFAULT 'none',
      labels TEXT NOT NULL DEFAULT '[]',
      checklist TEXT NOT NULL DEFAULT '[]',
      done_at TEXT,
      archived_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  const tableInfo = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(project_board_cards)
  `;
  const columns = new Set(tableInfo.map((column) => column.name));
  if (!columns.has("priority")) {
    yield* sql`
      ALTER TABLE project_board_cards ADD COLUMN priority TEXT NOT NULL DEFAULT 'none'
    `;
  }
  if (!columns.has("labels")) {
    yield* sql`
      ALTER TABLE project_board_cards ADD COLUMN labels TEXT NOT NULL DEFAULT '[]'
    `;
  }
  if (!columns.has("prompt")) {
    yield* sql`ALTER TABLE project_board_cards ADD COLUMN prompt TEXT`;
  }
  if (!columns.has("thread_linked_at")) {
    yield* sql`ALTER TABLE project_board_cards ADD COLUMN thread_linked_at TEXT`;
    // Cards linked before this column existed count as linked when last edited.
    yield* sql`
      UPDATE project_board_cards SET thread_linked_at = updated_at WHERE thread_id IS NOT NULL
    `;
  }
  if (!columns.has("reviewed_at")) {
    yield* sql`ALTER TABLE project_board_cards ADD COLUMN reviewed_at TEXT`;
  }
  if (!columns.has("checklist")) {
    yield* sql`
      ALTER TABLE project_board_cards ADD COLUMN checklist TEXT NOT NULL DEFAULT '[]'
    `;
  }
  if (!columns.has("done_at")) {
    yield* sql`ALTER TABLE project_board_cards ADD COLUMN done_at TEXT`;
    // Cards already in Done before this column existed count as completed when last edited.
    yield* sql`
      UPDATE project_board_cards SET done_at = updated_at WHERE column_key = 'done'
    `;
  }
  if (!columns.has("archived_at")) {
    yield* sql`ALTER TABLE project_board_cards ADD COLUMN archived_at TEXT`;
  }
  yield* sql`
    CREATE INDEX IF NOT EXISTS project_board_cards_project_column_position_idx
    ON project_board_cards(project_id, column_key, position)
  `;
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

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* ensureSchema().pipe(Effect.orDie);

  const cardColumns = sql`
    card_id AS "id", project_id AS "projectId", column_key AS "column", position AS "position",
    title AS "title", notes AS "notes", prompt AS "prompt", thread_id AS "threadId",
    thread_linked_at AS "threadLinkedAt", reviewed_at AS "reviewedAt",
    priority AS "priority", labels AS "labels", checklist AS "checklist",
    done_at AS "doneAt", archived_at AS "archivedAt",
    created_at AS "createdAt", updated_at AS "updatedAt"
  `;

  const listByProjectRows = SqlSchema.findAll({
    Request: ProjectId,
    Result: ProjectBoardCardRow,
    execute: (projectId) => sql`
      SELECT ${cardColumns}
      FROM project_board_cards
      WHERE project_id = ${projectId}
      ORDER BY
        CASE column_key
          WHEN 'todo' THEN 0
          WHEN 'doing' THEN 1
          ELSE 2
        END,
        position ASC
    `,
  });

  const listAllRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectBoardCardRow,
    execute: () => sql`
      SELECT ${cardColumns}
      FROM project_board_cards
      ORDER BY
        CASE column_key
          WHEN 'todo' THEN 0
          WHEN 'doing' THEN 1
          ELSE 2
        END,
        position ASC,
        card_id ASC
    `,
  });

  const openCardCountRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectBoardOpenCardCount,
    execute: () => sql`
      SELECT project_id AS "projectId", COUNT(*) AS "count"
      FROM project_board_cards
      WHERE column_key IN ('todo', 'doing')
      GROUP BY project_id
    `,
  });

  const getRow = SqlSchema.findOneOption({
    Request: ProjectBoardCardId,
    Result: ProjectBoardCardRow,
    execute: (cardId) => sql`
      SELECT ${cardColumns}
      FROM project_board_cards
      WHERE card_id = ${cardId}
    `,
  });

  const insertRow = SqlSchema.findOne({
    Request: InsertCardRequest,
    Result: ProjectBoardCardRow,
    execute: (card) => sql`
      INSERT INTO project_board_cards (
        card_id, project_id, column_key, position, title, notes, prompt, thread_id, thread_linked_at,
        priority, labels, checklist, done_at, archived_at, created_at, updated_at
      )
      VALUES (
        ${card.id}, ${card.projectId}, ${card.column},
        (
          SELECT COALESCE(MAX(position), 0) + ${POSITION_STEP}
          FROM project_board_cards
          WHERE project_id = ${card.projectId} AND column_key = ${card.column}
        ),
        ${card.title}, ${card.notes}, ${card.prompt}, ${card.threadId},
        ${card.threadId === null ? null : card.createdAt},
        ${card.priority}, ${card.labels}, ${card.checklist},
        ${card.column === "done" ? card.createdAt : null}, NULL,
        ${card.createdAt}, ${card.createdAt}
      )
      RETURNING ${cardColumns}
    `,
  });

  const updateRow = SqlSchema.findOneOption({
    Request: UpdateCardRequest,
    Result: ProjectBoardCardRow,
    execute: (card) => sql`
      UPDATE project_board_cards
      SET
        title = ${card.title},
        notes = ${card.notes},
        prompt = ${card.prompt},
        thread_id = ${card.threadId},
        thread_linked_at = ${card.threadLinkedAt},
        reviewed_at = ${card.reviewedAt},
        priority = ${card.priority},
        labels = ${card.labels},
        updated_at = ${card.updatedAt}
      WHERE card_id = ${card.cardId}
      RETURNING ${cardColumns}
    `,
  });

  const setChecklistRow = SqlSchema.findOneOption({
    Request: SetChecklistRequest,
    Result: ProjectBoardCardRow,
    execute: (card) => sql`
      UPDATE project_board_cards
      SET checklist = ${card.checklist}, updated_at = ${card.updatedAt}
      WHERE card_id = ${card.cardId}
      RETURNING ${cardColumns}
    `,
  });

  const setArchivedRow = SqlSchema.findOneOption({
    Request: SetArchivedRequest,
    Result: ProjectBoardCardRow,
    execute: (card) => sql`
      UPDATE project_board_cards
      SET archived_at = ${card.archivedAt}, done_at = ${card.doneAt}, updated_at = ${card.updatedAt}
      WHERE card_id = ${card.cardId}
      RETURNING ${cardColumns}
    `,
  });

  const listColumnSlots = SqlSchema.findAll({
    Request: ColumnRequest,
    Result: ColumnSlotRow,
    execute: (column) => sql`
      SELECT card_id AS "id", position AS "position"
      FROM project_board_cards
      WHERE project_id = ${column.projectId} AND column_key = ${column.column}
      ORDER BY position ASC
    `,
  });

  const placeRow = SqlSchema.findOneOption({
    Request: PlaceCardRequest,
    Result: ProjectBoardCardRow,
    execute: (card) => sql`
      UPDATE project_board_cards
      SET
        column_key = ${card.column},
        position = ${card.position},
        done_at = CASE
          WHEN ${card.column} = 'done' THEN COALESCE(done_at, ${card.updatedAt})
          ELSE NULL
        END,
        archived_at = CASE
          WHEN ${card.column} = 'done' THEN archived_at
          ELSE NULL
        END,
        updated_at = ${card.updatedAt}
      WHERE card_id = ${card.cardId}
      RETURNING ${cardColumns}
    `,
  });

  const setPosition = SqlSchema.void({
    Request: SetPositionRequest,
    execute: (card) => sql`
      UPDATE project_board_cards SET position = ${card.position} WHERE card_id = ${card.cardId}
    `,
  });

  const moveInTransaction = Effect.fn("ProjectBoardCardsRepository.moveInTransaction")(function* (
    input: typeof MoveCardRequest.Type,
  ) {
    const slots = yield* listColumnSlots({ projectId: input.projectId, column: input.column });
    const currentIndex = slots.findIndex((slot) => slot.id === input.cardId);
    const others = slots.filter((slot) => slot.id !== input.cardId);
    const anchorIndex =
      input.beforeCardId === null ? -1 : others.findIndex((slot) => slot.id === input.beforeCardId);
    const index = anchorIndex === -1 ? others.length : anchorIndex;
    if (currentIndex === index) {
      return yield* getRow(input.cardId);
    }

    const below = others[index - 1]?.position ?? 0;
    const above = others[index]?.position ?? below + 2 * POSITION_STEP;
    let position = (below + above) / 2;
    // Halving runs out of float precision after ~50 inserts into one gap; respace the column then.
    if (!(position > below && position < above)) {
      yield* Effect.forEach(
        others,
        (slot, slotIndex) =>
          setPosition({
            cardId: slot.id,
            position: (slotIndex < index ? slotIndex + 1 : slotIndex + 2) * POSITION_STEP,
          }),
        { discard: true },
      );
      position = (index + 1) * POSITION_STEP;
    }
    return yield* placeRow({
      cardId: input.cardId,
      column: input.column,
      position,
      updatedAt: input.updatedAt,
    });
  });

  const moveToProjectRow = SqlSchema.findOneOption({
    Request: MoveCardToProjectRequest,
    Result: ProjectBoardCardRow,
    execute: (card) => sql`
      UPDATE project_board_cards
      SET
        project_id = ${card.projectId},
        thread_id = NULL,
        thread_linked_at = NULL,
        position = (
          SELECT COALESCE(MAX(target.position), 0) + ${POSITION_STEP}
          FROM project_board_cards AS target
          WHERE target.project_id = ${card.projectId}
            AND target.column_key = project_board_cards.column_key
        ),
        updated_at = ${card.updatedAt}
      WHERE card_id = ${card.cardId}
      RETURNING ${cardColumns}
    `,
  });

  const linkStartedThreadRow = SqlSchema.findOneOption({
    Request: LinkStartedThreadRequest,
    Result: ProjectBoardCardRow,
    execute: (card) => sql`
      UPDATE project_board_cards
      SET
        thread_id = ${card.threadId},
        thread_linked_at = ${card.updatedAt},
        column_key = 'doing',
        done_at = NULL,
        archived_at = NULL,
        position = (
          SELECT COALESCE(MAX(target.position), 0) + ${POSITION_STEP}
          FROM project_board_cards AS target
          WHERE target.project_id = project_board_cards.project_id
            AND target.column_key = 'doing'
            AND target.card_id <> project_board_cards.card_id
        ),
        updated_at = ${card.updatedAt}
      WHERE card_id = ${card.cardId}
      RETURNING ${cardColumns}
    `,
  });

  const deleteRow = SqlSchema.findOneOption({
    Request: ProjectBoardCardId,
    Result: DeletedCardRow,
    execute: (cardId) => sql`
      DELETE FROM project_board_cards
      WHERE card_id = ${cardId}
      RETURNING card_id AS "id"
    `,
  });

  return ProjectBoardCardsRepository.of({
    listByProject: Effect.fn("ProjectBoardCardsRepository.listByProject")(
      function* (projectId) {
        return yield* listByProjectRows(projectId);
      },
      Effect.mapError(toSqlOrDecodeError("listByProject")),
    ),
    listAll: Effect.fn("ProjectBoardCardsRepository.listAll")(
      function* () {
        return yield* listAllRows(undefined);
      },
      Effect.mapError(toSqlOrDecodeError("listAll")),
    ),
    openCardCounts: Effect.fn("ProjectBoardCardsRepository.openCardCounts")(
      function* () {
        return yield* openCardCountRows(undefined);
      },
      Effect.mapError(toSqlOrDecodeError("openCardCounts")),
    ),
    get: Effect.fn("ProjectBoardCardsRepository.get")(
      function* (cardId) {
        return yield* getRow(cardId);
      },
      Effect.mapError(toSqlOrDecodeError("get")),
    ),
    insert: Effect.fn("ProjectBoardCardsRepository.insert")(
      function* (input) {
        return yield* insertRow(input);
      },
      Effect.mapError(toSqlOrDecodeError("insert")),
    ),
    update: Effect.fn("ProjectBoardCardsRepository.update")(
      function* (input) {
        return yield* updateRow(input);
      },
      Effect.mapError(toSqlOrDecodeError("update")),
    ),
    move: Effect.fn("ProjectBoardCardsRepository.move")(
      function* (input) {
        return yield* sql.withTransaction(moveInTransaction(input));
      },
      Effect.mapError(toSqlOrDecodeError("move")),
    ),
    editChecklist: Effect.fn("ProjectBoardCardsRepository.editChecklist")(
      function* (input) {
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const existing = yield* getRow(input.cardId);
            if (Option.isNone(existing)) return existing;
            const checklist = input.edit(existing.value.checklist);
            if (checklist === existing.value.checklist) return existing;
            return yield* setChecklistRow({
              cardId: input.cardId,
              checklist,
              updatedAt: input.updatedAt,
            });
          }),
        );
      },
      Effect.mapError(toSqlOrDecodeError("editChecklist")),
    ),
    setArchived: Effect.fn("ProjectBoardCardsRepository.setArchived")(
      function* (input) {
        return yield* setArchivedRow(input);
      },
      Effect.mapError(toSqlOrDecodeError("setArchived")),
    ),
    moveToProject: Effect.fn("ProjectBoardCardsRepository.moveToProject")(
      function* (input) {
        return yield* moveToProjectRow(input);
      },
      Effect.mapError(toSqlOrDecodeError("moveToProject")),
    ),
    linkStartedThread: Effect.fn("ProjectBoardCardsRepository.linkStartedThread")(
      function* (input) {
        return yield* linkStartedThreadRow(input);
      },
      Effect.mapError(toSqlOrDecodeError("linkStartedThread")),
    ),
    delete: Effect.fn("ProjectBoardCardsRepository.delete")(
      function* (cardId) {
        return Option.isSome(yield* deleteRow(cardId));
      },
      Effect.mapError(toSqlOrDecodeError("delete")),
    ),
  });
});

export const layer = Layer.effect(ProjectBoardCardsRepository, make);
