import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import {
  IsoDateTime,
  PROJECT_BOARD_CARD_PREFIX_FALLBACK,
  ProjectBoardCard,
  ProjectBoardCardBlockers,
  ProjectBoardCardId,
  ProjectBoardCardLabels,
  ProjectBoardCardNotes,
  ProjectBoardCardPrefix,
  ProjectBoardCardPrompt,
  ProjectBoardCardTitle,
  ProjectBoardChecklist,
  ProjectBoardColumn,
  ProjectBoardMilestone,
  ProjectBoardMilestoneId,
  ProjectBoardMilestoneName,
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
  refPrefix: ProjectBoardCardPrefix,
  refNumber: Schema.Int,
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
  milestoneId: Schema.NullOr(ProjectBoardMilestoneId),
  doneAt: Schema.NullOr(IsoDateTime),
  archivedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
type ProjectBoardCardRow = typeof ProjectBoardCardRow.Type;

const CardBlockerEdgeRow = Schema.Struct({
  cardId: ProjectBoardCardId,
  blockerCardId: ProjectBoardCardId,
});

const BlockerIdRow = Schema.Struct({
  blockerCardId: ProjectBoardCardId,
});

const ProjectSettingsRow = Schema.Struct({
  projectId: ProjectId,
  cardPrefix: ProjectBoardCardPrefix,
  nextCardNumber: Schema.Int,
});
export type ProjectBoardProjectSettingsRow = typeof ProjectSettingsRow.Type;

const MissingRefCardRow = Schema.Struct({
  id: ProjectBoardCardId,
  projectId: ProjectId,
});

const MaxRefNumberRow = Schema.Struct({
  maxNum: Schema.Int,
});

const MilestoneSlotRow = Schema.Struct({
  id: ProjectBoardMilestoneId,
  position: Schema.Number,
});

const MilestoneIdRow = Schema.Struct({
  id: ProjectBoardMilestoneId,
});

const InsertCardRequest = Schema.Struct({
  id: ProjectBoardCardId,
  projectId: ProjectId,
  defaultPrefix: ProjectBoardCardPrefix,
  column: ProjectBoardColumn,
  title: ProjectBoardCardTitle,
  notes: Schema.NullOr(ProjectBoardCardNotes),
  prompt: Schema.NullOr(ProjectBoardCardPrompt),
  threadId: Schema.NullOr(ThreadId),
  priority: ProjectBoardPriority,
  labels: CardLabelsJson,
  checklist: ChecklistJson,
  milestoneId: Schema.NullOr(ProjectBoardMilestoneId),
  createdAt: Schema.String,
});

const InsertCardRowRequest = Schema.Struct({
  id: ProjectBoardCardId,
  projectId: ProjectId,
  refPrefix: ProjectBoardCardPrefix,
  refNumber: Schema.Int,
  column: ProjectBoardColumn,
  title: ProjectBoardCardTitle,
  notes: Schema.NullOr(ProjectBoardCardNotes),
  prompt: Schema.NullOr(ProjectBoardCardPrompt),
  threadId: Schema.NullOr(ThreadId),
  priority: ProjectBoardPriority,
  labels: CardLabelsJson,
  checklist: ChecklistJson,
  milestoneId: Schema.NullOr(ProjectBoardMilestoneId),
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
  milestoneId: Schema.NullOr(ProjectBoardMilestoneId),
  blockedBy: Schema.optional(ProjectBoardCardBlockers),
  updatedAt: Schema.String,
});

const UpdateCardRowRequest = Schema.Struct({
  cardId: ProjectBoardCardId,
  title: ProjectBoardCardTitle,
  notes: Schema.NullOr(ProjectBoardCardNotes),
  prompt: Schema.NullOr(ProjectBoardCardPrompt),
  threadId: Schema.NullOr(ThreadId),
  threadLinkedAt: Schema.NullOr(Schema.String),
  reviewedAt: Schema.NullOr(Schema.String),
  priority: ProjectBoardPriority,
  labels: CardLabelsJson,
  milestoneId: Schema.NullOr(ProjectBoardMilestoneId),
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
  milestoneId: Schema.optional(Schema.NullOr(ProjectBoardMilestoneId)),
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
  updateMilestone: Schema.Boolean,
  milestoneId: Schema.NullOr(ProjectBoardMilestoneId),
  updatedAt: Schema.String,
});

const SetCardMilestoneRequest = Schema.Struct({
  cardId: ProjectBoardCardId,
  milestoneId: Schema.NullOr(ProjectBoardMilestoneId),
  updatedAt: Schema.String,
});

const CreateMilestoneRequest = Schema.Struct({
  id: ProjectBoardMilestoneId,
  projectId: ProjectId,
  name: ProjectBoardMilestoneName,
  createdAt: Schema.String,
});

const RenameMilestoneRequest = Schema.Struct({
  milestoneId: ProjectBoardMilestoneId,
  name: ProjectBoardMilestoneName,
  updatedAt: Schema.String,
});

const MoveMilestoneRequest = Schema.Struct({
  milestoneId: ProjectBoardMilestoneId,
  projectId: ProjectId,
  beforeMilestoneId: Schema.NullOr(ProjectBoardMilestoneId),
  updatedAt: Schema.String,
});

const PlaceMilestoneRequest = Schema.Struct({
  milestoneId: ProjectBoardMilestoneId,
  position: Schema.Number,
  updatedAt: Schema.String,
});

const SetMilestonePositionRequest = Schema.Struct({
  milestoneId: ProjectBoardMilestoneId,
  position: Schema.Number,
});

const SetPositionRequest = Schema.Struct({
  cardId: ProjectBoardCardId,
  position: Schema.Number,
});

const CardIdRow = Schema.Struct({
  id: ProjectBoardCardId,
});

const LegacyDoingCardRow = Schema.Struct({
  id: ProjectBoardCardId,
  threadId: Schema.NullOr(ThreadId),
  threadLinkedAt: Schema.NullOr(IsoDateTime),
  reviewedAt: Schema.NullOr(IsoDateTime),
});
export type LegacyDoingCard = typeof LegacyDoingCardRow.Type;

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
    /** Links a just-started thread and moves the card to the bottom of Building. */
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
    /** Cards still in the old three-column board's Doing column. */
    readonly listLegacyDoingCards: () => Effect.Effect<
      ReadonlyArray<LegacyDoingCard>,
      ProjectBoardCardsRepositoryError
    >;
    /**
     * In one transaction, moves the Doing cards named in `reviewCardIds` to Review and every
     * other Doing card to Building, keeping each card's position. A no-op once no Doing card is left.
     */
    readonly migrateLegacyDoingCards: (
      reviewCardIds: ReadonlyArray<ProjectBoardCardId>,
    ) => Effect.Effect<number, ProjectBoardCardsRepositoryError>;
    readonly hasCardsMissingRef: () => Effect.Effect<boolean, ProjectBoardCardsRepositoryError>;
    /**
     * In one transaction, assigns sequential ref prefix + number per project (in created_at,
     * card_id order) to every card with a NULL ref, and advances `next_card_number` past the max.
     */
    readonly backfillCardRefs: (
      defaultPrefixByProject: ReadonlyMap<ProjectId, ProjectBoardCardPrefix>,
    ) => Effect.Effect<number, ProjectBoardCardsRepositoryError>;
    readonly listProjectSettings: () => Effect.Effect<
      ReadonlyArray<ProjectBoardProjectSettingsRow>,
      ProjectBoardCardsRepositoryError
    >;
    readonly setCardPrefix: (input: {
      readonly projectId: ProjectId;
      readonly prefix: ProjectBoardCardPrefix;
    }) => Effect.Effect<void, ProjectBoardCardsRepositoryError>;
    readonly listAllMilestones: () => Effect.Effect<
      ReadonlyArray<ProjectBoardMilestone>,
      ProjectBoardCardsRepositoryError
    >;
    readonly listMilestonesByProject: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<ProjectBoardMilestone>, ProjectBoardCardsRepositoryError>;
    readonly getMilestone: (
      milestoneId: ProjectBoardMilestoneId,
    ) => Effect.Effect<Option.Option<ProjectBoardMilestone>, ProjectBoardCardsRepositoryError>;
    readonly createMilestone: (
      input: typeof CreateMilestoneRequest.Type,
    ) => Effect.Effect<ProjectBoardMilestone, ProjectBoardCardsRepositoryError>;
    readonly renameMilestone: (
      input: typeof RenameMilestoneRequest.Type,
    ) => Effect.Effect<Option.Option<ProjectBoardMilestone>, ProjectBoardCardsRepositoryError>;
    readonly moveMilestone: (
      input: typeof MoveMilestoneRequest.Type,
    ) => Effect.Effect<Option.Option<ProjectBoardMilestone>, ProjectBoardCardsRepositoryError>;
    readonly deleteMilestone: (
      milestoneId: ProjectBoardMilestoneId,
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
      ref_prefix TEXT,
      ref_number INTEGER,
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
      milestone_id TEXT,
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
  if (!columns.has("ref_prefix")) {
    yield* sql`ALTER TABLE project_board_cards ADD COLUMN ref_prefix TEXT`;
  }
  if (!columns.has("ref_number")) {
    yield* sql`ALTER TABLE project_board_cards ADD COLUMN ref_number INTEGER`;
  }
  if (!columns.has("milestone_id")) {
    yield* sql`ALTER TABLE project_board_cards ADD COLUMN milestone_id TEXT`;
  }
  yield* sql`
    CREATE INDEX IF NOT EXISTS project_board_cards_project_column_position_idx
    ON project_board_cards(project_id, column_key, position)
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS project_board_projects (
      project_id TEXT PRIMARY KEY,
      card_prefix TEXT NOT NULL,
      next_card_number INTEGER NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS project_board_milestones (
      milestone_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      position REAL NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS project_board_milestones_project_position_idx
    ON project_board_milestones(project_id, position)
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS project_board_card_blockers (
      card_id TEXT NOT NULL,
      blocker_card_id TEXT NOT NULL,
      PRIMARY KEY (card_id, blocker_card_id)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS project_board_card_blockers_blocker_idx
    ON project_board_card_blockers(blocker_card_id)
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
    card_id AS "id", project_id AS "projectId",
    COALESCE(ref_prefix, ${PROJECT_BOARD_CARD_PREFIX_FALLBACK}) AS "refPrefix",
    COALESCE(ref_number, 0) AS "refNumber",
    column_key AS "column", position AS "position",
    title AS "title", notes AS "notes", prompt AS "prompt", thread_id AS "threadId",
    thread_linked_at AS "threadLinkedAt", reviewed_at AS "reviewedAt",
    priority AS "priority", labels AS "labels", checklist AS "checklist",
    milestone_id AS "milestoneId",
    done_at AS "doneAt", archived_at AS "archivedAt",
    created_at AS "createdAt", updated_at AS "updatedAt"
  `;

  const milestoneColumns = sql`
    milestone_id AS "id", project_id AS "projectId", name AS "name",
    position AS "position", created_at AS "createdAt", updated_at AS "updatedAt"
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
          WHEN 'building' THEN 1
          WHEN 'review' THEN 2
          ELSE 3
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
          WHEN 'building' THEN 1
          WHEN 'review' THEN 2
          ELSE 3
        END,
        position ASC,
        card_id ASC
    `,
  });

  const listBlockersByProjectRows = SqlSchema.findAll({
    Request: ProjectId,
    Result: CardBlockerEdgeRow,
    execute: (projectId) => sql`
      SELECT b.card_id AS "cardId", b.blocker_card_id AS "blockerCardId"
      FROM project_board_card_blockers AS b
      INNER JOIN project_board_cards AS c ON c.card_id = b.card_id
      WHERE c.project_id = ${projectId}
      ORDER BY b.rowid ASC
    `,
  });

  const listAllBlockerRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: CardBlockerEdgeRow,
    execute: () => sql`
      SELECT card_id AS "cardId", blocker_card_id AS "blockerCardId"
      FROM project_board_card_blockers
      ORDER BY rowid ASC
    `,
  });

  const listCardBlockerRows = SqlSchema.findAll({
    Request: ProjectBoardCardId,
    Result: BlockerIdRow,
    execute: (cardId) => sql`
      SELECT blocker_card_id AS "blockerCardId"
      FROM project_board_card_blockers
      WHERE card_id = ${cardId}
      ORDER BY rowid ASC
    `,
  });

  const attachBlockersToList = (
    rows: ReadonlyArray<ProjectBoardCardRow>,
    edges: ReadonlyArray<typeof CardBlockerEdgeRow.Type>,
  ): ReadonlyArray<ProjectBoardCard> => {
    const byCard = new Map<ProjectBoardCardId, ProjectBoardCardId[]>();
    for (const edge of edges) {
      const existing = byCard.get(edge.cardId);
      if (existing !== undefined) {
        existing.push(edge.blockerCardId);
      } else {
        byCard.set(edge.cardId, [edge.blockerCardId]);
      }
    }
    return rows.map((row) => ({ ...row, blockedBy: byCard.get(row.id) ?? [] }));
  };

  // Untraced helper shared by single-card repository operations that already own a span.
  const attachBlockersOption = Effect.fnUntraced(function* (
    rowOption: Option.Option<ProjectBoardCardRow>,
  ) {
    if (Option.isNone(rowOption)) return Option.none<ProjectBoardCard>();
    const blockers = yield* listCardBlockerRows(rowOption.value.id);
    return Option.some<ProjectBoardCard>({
      ...rowOption.value,
      blockedBy: blockers.map((row) => row.blockerCardId),
    });
  });

  const openCardCountRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectBoardOpenCardCount,
    execute: () => sql`
      SELECT project_id AS "projectId", COUNT(*) AS "count"
      FROM project_board_cards
      WHERE column_key <> 'done'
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

  const getProjectSettingsRow = SqlSchema.findOneOption({
    Request: ProjectId,
    Result: ProjectSettingsRow,
    execute: (projectId) => sql`
      SELECT
        project_id AS "projectId",
        card_prefix AS "cardPrefix",
        next_card_number AS "nextCardNumber"
      FROM project_board_projects
      WHERE project_id = ${projectId}
    `,
  });

  const listProjectSettingsRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectSettingsRow,
    execute: () => sql`
      SELECT
        project_id AS "projectId",
        card_prefix AS "cardPrefix",
        next_card_number AS "nextCardNumber"
      FROM project_board_projects
      ORDER BY project_id ASC
    `,
  });

  const insertRow = SqlSchema.findOne({
    Request: InsertCardRowRequest,
    Result: ProjectBoardCardRow,
    execute: (card) => sql`
      INSERT INTO project_board_cards (
        card_id, project_id, ref_prefix, ref_number, column_key, position, title, notes, prompt,
        thread_id, thread_linked_at, priority, labels, checklist, milestone_id,
        done_at, archived_at, created_at, updated_at
      )
      VALUES (
        ${card.id}, ${card.projectId}, ${card.refPrefix}, ${card.refNumber}, ${card.column},
        (
          SELECT COALESCE(MAX(position), 0) + ${POSITION_STEP}
          FROM project_board_cards
          WHERE project_id = ${card.projectId} AND column_key = ${card.column}
        ),
        ${card.title}, ${card.notes}, ${card.prompt}, ${card.threadId},
        ${card.threadId === null ? null : card.createdAt},
        ${card.priority}, ${card.labels}, ${card.checklist}, ${card.milestoneId},
        ${card.column === "done" ? card.createdAt : null}, NULL,
        ${card.createdAt}, ${card.createdAt}
      )
      RETURNING ${cardColumns}
    `,
  });

  const updateRow = SqlSchema.findOneOption({
    Request: UpdateCardRowRequest,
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
        milestone_id = ${card.milestoneId},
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
        milestone_id = CASE
          WHEN ${card.updateMilestone ? 1 : 0} = 1 THEN ${card.milestoneId}
          ELSE milestone_id
        END,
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

  const setCardMilestoneRow = SqlSchema.findOneOption({
    Request: SetCardMilestoneRequest,
    Result: ProjectBoardCardRow,
    execute: (card) => sql`
      UPDATE project_board_cards
      SET milestone_id = ${card.milestoneId}, updated_at = ${card.updatedAt}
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
      if (input.milestoneId === undefined) {
        return yield* attachBlockersOption(yield* getRow(input.cardId));
      }
      const updated = yield* setCardMilestoneRow({
        cardId: input.cardId,
        milestoneId: input.milestoneId,
        updatedAt: input.updatedAt,
      });
      return yield* attachBlockersOption(updated);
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
    const placed = yield* placeRow({
      cardId: input.cardId,
      column: input.column,
      position,
      updateMilestone: input.milestoneId !== undefined,
      milestoneId: input.milestoneId ?? null,
      updatedAt: input.updatedAt,
    });
    return yield* attachBlockersOption(placed);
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
        milestone_id = NULL,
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
        column_key = 'building',
        done_at = NULL,
        archived_at = NULL,
        position = (
          SELECT COALESCE(MAX(target.position), 0) + ${POSITION_STEP}
          FROM project_board_cards AS target
          WHERE target.project_id = project_board_cards.project_id
            AND target.column_key = 'building'
            AND target.card_id <> project_board_cards.card_id
        ),
        updated_at = ${card.updatedAt}
      WHERE card_id = ${card.cardId}
      RETURNING ${cardColumns}
    `,
  });

  const listLegacyDoingRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: LegacyDoingCardRow,
    execute: () => sql`
      SELECT
        card_id AS "id", thread_id AS "threadId",
        thread_linked_at AS "threadLinkedAt", reviewed_at AS "reviewedAt"
      FROM project_board_cards
      WHERE column_key = 'doing'
      ORDER BY project_id ASC, position ASC
    `,
  });

  const moveLegacyDoingToReview = SqlSchema.findAll({
    Request: ProjectBoardCardId,
    Result: CardIdRow,
    execute: (cardId) => sql`
      UPDATE project_board_cards
      SET column_key = 'review'
      WHERE card_id = ${cardId} AND column_key = 'doing'
      RETURNING card_id AS "id"
    `,
  });

  const moveRemainingLegacyDoingToBuilding = SqlSchema.findAll({
    Request: Schema.Void,
    Result: CardIdRow,
    execute: () => sql`
      UPDATE project_board_cards
      SET column_key = 'building'
      WHERE column_key = 'doing'
      RETURNING card_id AS "id"
    `,
  });

  const listMissingRefCardRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: MissingRefCardRow,
    execute: () => sql`
      SELECT card_id AS "id", project_id AS "projectId"
      FROM project_board_cards
      WHERE ref_prefix IS NULL OR ref_number IS NULL
      ORDER BY project_id ASC, created_at ASC, card_id ASC
    `,
  });

  const maxRefNumberForProject = SqlSchema.findOne({
    Request: ProjectId,
    Result: MaxRefNumberRow,
    execute: (projectId) => sql`
      SELECT COALESCE(MAX(ref_number), 0) AS "maxNum"
      FROM project_board_cards
      WHERE project_id = ${projectId} AND ref_number IS NOT NULL
    `,
  });

  const deleteRow = SqlSchema.findOneOption({
    Request: ProjectBoardCardId,
    Result: CardIdRow,
    execute: (cardId) => sql`
      DELETE FROM project_board_cards
      WHERE card_id = ${cardId}
      RETURNING card_id AS "id"
    `,
  });

  const listAllMilestoneRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectBoardMilestone,
    execute: () => sql`
      SELECT ${milestoneColumns}
      FROM project_board_milestones
      ORDER BY project_id ASC, position ASC, milestone_id ASC
    `,
  });

  const listMilestonesByProjectRows = SqlSchema.findAll({
    Request: ProjectId,
    Result: ProjectBoardMilestone,
    execute: (projectId) => sql`
      SELECT ${milestoneColumns}
      FROM project_board_milestones
      WHERE project_id = ${projectId}
      ORDER BY position ASC, milestone_id ASC
    `,
  });

  const getMilestoneRow = SqlSchema.findOneOption({
    Request: ProjectBoardMilestoneId,
    Result: ProjectBoardMilestone,
    execute: (milestoneId) => sql`
      SELECT ${milestoneColumns}
      FROM project_board_milestones
      WHERE milestone_id = ${milestoneId}
    `,
  });

  const insertMilestoneRow = SqlSchema.findOne({
    Request: CreateMilestoneRequest,
    Result: ProjectBoardMilestone,
    execute: (milestone) => sql`
      INSERT INTO project_board_milestones (
        milestone_id, project_id, name, position, created_at, updated_at
      )
      VALUES (
        ${milestone.id}, ${milestone.projectId}, ${milestone.name},
        (
          SELECT COALESCE(MAX(position), 0) + ${POSITION_STEP}
          FROM project_board_milestones
          WHERE project_id = ${milestone.projectId}
        ),
        ${milestone.createdAt}, ${milestone.createdAt}
      )
      RETURNING ${milestoneColumns}
    `,
  });

  const renameMilestoneRow = SqlSchema.findOneOption({
    Request: RenameMilestoneRequest,
    Result: ProjectBoardMilestone,
    execute: (milestone) => sql`
      UPDATE project_board_milestones
      SET name = ${milestone.name}, updated_at = ${milestone.updatedAt}
      WHERE milestone_id = ${milestone.milestoneId}
      RETURNING ${milestoneColumns}
    `,
  });

  const listMilestoneSlots = SqlSchema.findAll({
    Request: ProjectId,
    Result: MilestoneSlotRow,
    execute: (projectId) => sql`
      SELECT milestone_id AS "id", position AS "position"
      FROM project_board_milestones
      WHERE project_id = ${projectId}
      ORDER BY position ASC, milestone_id ASC
    `,
  });

  const placeMilestoneRow = SqlSchema.findOneOption({
    Request: PlaceMilestoneRequest,
    Result: ProjectBoardMilestone,
    execute: (milestone) => sql`
      UPDATE project_board_milestones
      SET position = ${milestone.position}, updated_at = ${milestone.updatedAt}
      WHERE milestone_id = ${milestone.milestoneId}
      RETURNING ${milestoneColumns}
    `,
  });

  const setMilestonePosition = SqlSchema.void({
    Request: SetMilestonePositionRequest,
    execute: (milestone) => sql`
      UPDATE project_board_milestones
      SET position = ${milestone.position}
      WHERE milestone_id = ${milestone.milestoneId}
    `,
  });

  const deleteMilestoneRow = SqlSchema.findOneOption({
    Request: ProjectBoardMilestoneId,
    Result: MilestoneIdRow,
    execute: (milestoneId) => sql`
      DELETE FROM project_board_milestones
      WHERE milestone_id = ${milestoneId}
      RETURNING milestone_id AS "id"
    `,
  });

  const moveMilestoneInTransaction = Effect.fn(
    "ProjectBoardCardsRepository.moveMilestoneInTransaction",
  )(function* (input: typeof MoveMilestoneRequest.Type) {
    const slots = yield* listMilestoneSlots(input.projectId);
    const currentIndex = slots.findIndex((slot) => slot.id === input.milestoneId);
    const others = slots.filter((slot) => slot.id !== input.milestoneId);
    const anchorIndex =
      input.beforeMilestoneId === null
        ? -1
        : others.findIndex((slot) => slot.id === input.beforeMilestoneId);
    const index = anchorIndex === -1 ? others.length : anchorIndex;
    if (currentIndex === index) {
      return yield* getMilestoneRow(input.milestoneId);
    }

    const below = others[index - 1]?.position ?? 0;
    const above = others[index]?.position ?? below + 2 * POSITION_STEP;
    let position = (below + above) / 2;
    if (!(position > below && position < above)) {
      yield* Effect.forEach(
        others,
        (slot, slotIndex) =>
          setMilestonePosition({
            milestoneId: slot.id,
            position: (slotIndex < index ? slotIndex + 1 : slotIndex + 2) * POSITION_STEP,
          }),
        { discard: true },
      );
      position = (index + 1) * POSITION_STEP;
    }
    return yield* placeMilestoneRow({
      milestoneId: input.milestoneId,
      position,
      updatedAt: input.updatedAt,
    });
  });

  return ProjectBoardCardsRepository.of({
    listByProject: Effect.fn("ProjectBoardCardsRepository.listByProject")(
      function* (projectId) {
        const [rows, edges] = yield* Effect.all([
          listByProjectRows(projectId),
          listBlockersByProjectRows(projectId),
        ]);
        return attachBlockersToList(rows, edges);
      },
      Effect.mapError(toSqlOrDecodeError("listByProject")),
    ),
    listAll: Effect.fn("ProjectBoardCardsRepository.listAll")(
      function* () {
        const [rows, edges] = yield* Effect.all([
          listAllRows(undefined),
          listAllBlockerRows(undefined),
        ]);
        return attachBlockersToList(rows, edges);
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
        return yield* attachBlockersOption(yield* getRow(cardId));
      },
      Effect.mapError(toSqlOrDecodeError("get")),
    ),
    insert: Effect.fn("ProjectBoardCardsRepository.insert")(
      function* (input) {
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`
              INSERT OR IGNORE INTO project_board_projects (
                project_id, card_prefix, next_card_number
              )
              VALUES (${input.projectId}, ${input.defaultPrefix}, 1)
            `;
            const settings = yield* getProjectSettingsRow(input.projectId);
            const refPrefix = Option.isSome(settings)
              ? settings.value.cardPrefix
              : input.defaultPrefix;
            const refNumber = Option.isSome(settings) ? settings.value.nextCardNumber : 1;
            yield* sql`
              UPDATE project_board_projects
              SET next_card_number = ${refNumber + 1}
              WHERE project_id = ${input.projectId}
            `;
            const { defaultPrefix: _defaultPrefix, ...cardInput } = input;
            const inserted = yield* insertRow({ ...cardInput, refPrefix, refNumber });
            return { ...inserted, blockedBy: [] };
          }),
        );
      },
      Effect.mapError(toSqlOrDecodeError("insert")),
    ),
    update: Effect.fn("ProjectBoardCardsRepository.update")(
      function* (input) {
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { blockedBy, ...rowInput } = input;
            const updated = yield* updateRow(rowInput);
            if (Option.isNone(updated)) return Option.none<ProjectBoardCard>();
            if (blockedBy !== undefined) {
              yield* sql`
                DELETE FROM project_board_card_blockers WHERE card_id = ${input.cardId}
              `;
              for (const blockerCardId of blockedBy) {
                yield* sql`
                  INSERT OR IGNORE INTO project_board_card_blockers (card_id, blocker_card_id)
                  VALUES (${input.cardId}, ${blockerCardId})
                `;
              }
              return Option.some<ProjectBoardCard>({
                ...updated.value,
                blockedBy: [...blockedBy],
              });
            }
            return yield* attachBlockersOption(updated);
          }),
        );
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
            if (Option.isNone(existing)) return Option.none<ProjectBoardCard>();
            const checklist = input.edit(existing.value.checklist);
            if (checklist === existing.value.checklist) {
              return yield* attachBlockersOption(existing);
            }
            const updated = yield* setChecklistRow({
              cardId: input.cardId,
              checklist,
              updatedAt: input.updatedAt,
            });
            return yield* attachBlockersOption(updated);
          }),
        );
      },
      Effect.mapError(toSqlOrDecodeError("editChecklist")),
    ),
    setArchived: Effect.fn("ProjectBoardCardsRepository.setArchived")(
      function* (input) {
        return yield* attachBlockersOption(yield* setArchivedRow(input));
      },
      Effect.mapError(toSqlOrDecodeError("setArchived")),
    ),
    moveToProject: Effect.fn("ProjectBoardCardsRepository.moveToProject")(
      function* (input) {
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const moved = yield* moveToProjectRow(input);
            if (Option.isNone(moved)) return Option.none<ProjectBoardCard>();
            yield* sql`
              DELETE FROM project_board_card_blockers
              WHERE card_id = ${input.cardId} OR blocker_card_id = ${input.cardId}
            `;
            return Option.some<ProjectBoardCard>({ ...moved.value, blockedBy: [] });
          }),
        );
      },
      Effect.mapError(toSqlOrDecodeError("moveToProject")),
    ),
    linkStartedThread: Effect.fn("ProjectBoardCardsRepository.linkStartedThread")(
      function* (input) {
        return yield* attachBlockersOption(yield* linkStartedThreadRow(input));
      },
      Effect.mapError(toSqlOrDecodeError("linkStartedThread")),
    ),
    delete: Effect.fn("ProjectBoardCardsRepository.delete")(
      function* (cardId) {
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`
              DELETE FROM project_board_card_blockers
              WHERE card_id = ${cardId} OR blocker_card_id = ${cardId}
            `;
            return Option.isSome(yield* deleteRow(cardId));
          }),
        );
      },
      Effect.mapError(toSqlOrDecodeError("delete")),
    ),
    listLegacyDoingCards: Effect.fn("ProjectBoardCardsRepository.listLegacyDoingCards")(
      function* () {
        return yield* listLegacyDoingRows(undefined);
      },
      Effect.mapError(toSqlOrDecodeError("listLegacyDoingCards")),
    ),
    migrateLegacyDoingCards: Effect.fn("ProjectBoardCardsRepository.migrateLegacyDoingCards")(
      function* (reviewCardIds) {
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            let moved = 0;
            for (const cardId of reviewCardIds) {
              moved += (yield* moveLegacyDoingToReview(cardId)).length;
            }
            moved += (yield* moveRemainingLegacyDoingToBuilding(undefined)).length;
            return moved;
          }),
        );
      },
      Effect.mapError(toSqlOrDecodeError("migrateLegacyDoingCards")),
    ),
    hasCardsMissingRef: Effect.fn("ProjectBoardCardsRepository.hasCardsMissingRef")(
      function* () {
        const rows = yield* sql`
          SELECT 1 AS "present"
          FROM project_board_cards
          WHERE ref_prefix IS NULL OR ref_number IS NULL
          LIMIT 1
        `;
        return rows.length > 0;
      },
      Effect.mapError(toSqlOrDecodeError("hasCardsMissingRef")),
    ),
    backfillCardRefs: Effect.fn("ProjectBoardCardsRepository.backfillCardRefs")(
      function* (defaultPrefixByProject) {
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const missing = yield* listMissingRefCardRows(undefined);
            if (missing.length === 0) return 0;

            const byProject = new Map<ProjectId, ProjectBoardCardId[]>();
            for (const row of missing) {
              const list = byProject.get(row.projectId);
              if (list !== undefined) {
                list.push(row.id);
              } else {
                byProject.set(row.projectId, [row.id]);
              }
            }

            let updatedCount = 0;
            for (const [projectId, cardIds] of byProject) {
              const existingSettings = yield* getProjectSettingsRow(projectId);
              const { maxNum } = yield* maxRefNumberForProject(projectId);
              const prefix = Option.isSome(existingSettings)
                ? existingSettings.value.cardPrefix
                : (defaultPrefixByProject.get(projectId) ?? PROJECT_BOARD_CARD_PREFIX_FALLBACK);
              let nextNumber = Math.max(
                Option.isSome(existingSettings) ? existingSettings.value.nextCardNumber : 1,
                maxNum + 1,
              );
              for (const cardId of cardIds) {
                yield* sql`
                  UPDATE project_board_cards
                  SET ref_prefix = ${prefix}, ref_number = ${nextNumber}
                  WHERE card_id = ${cardId}
                `;
                nextNumber += 1;
                updatedCount += 1;
              }
              yield* sql`
                INSERT INTO project_board_projects (project_id, card_prefix, next_card_number)
                VALUES (${projectId}, ${prefix}, ${nextNumber})
                ON CONFLICT(project_id) DO UPDATE SET next_card_number = excluded.next_card_number
              `;
            }
            return updatedCount;
          }),
        );
      },
      Effect.mapError(toSqlOrDecodeError("backfillCardRefs")),
    ),
    listProjectSettings: Effect.fn("ProjectBoardCardsRepository.listProjectSettings")(
      function* () {
        return yield* listProjectSettingsRows(undefined);
      },
      Effect.mapError(toSqlOrDecodeError("listProjectSettings")),
    ),
    setCardPrefix: Effect.fn("ProjectBoardCardsRepository.setCardPrefix")(
      function* ({ projectId, prefix }) {
        yield* sql`
          INSERT INTO project_board_projects (project_id, card_prefix, next_card_number)
          VALUES (${projectId}, ${prefix}, 1)
          ON CONFLICT(project_id) DO UPDATE SET card_prefix = excluded.card_prefix
        `;
      },
      Effect.mapError(toSqlOrDecodeError("setCardPrefix")),
    ),
    listAllMilestones: Effect.fn("ProjectBoardCardsRepository.listAllMilestones")(
      function* () {
        return yield* listAllMilestoneRows(undefined);
      },
      Effect.mapError(toSqlOrDecodeError("listAllMilestones")),
    ),
    listMilestonesByProject: Effect.fn("ProjectBoardCardsRepository.listMilestonesByProject")(
      function* (projectId) {
        return yield* listMilestonesByProjectRows(projectId);
      },
      Effect.mapError(toSqlOrDecodeError("listMilestonesByProject")),
    ),
    getMilestone: Effect.fn("ProjectBoardCardsRepository.getMilestone")(
      function* (milestoneId) {
        return yield* getMilestoneRow(milestoneId);
      },
      Effect.mapError(toSqlOrDecodeError("getMilestone")),
    ),
    createMilestone: Effect.fn("ProjectBoardCardsRepository.createMilestone")(
      function* (input) {
        return yield* insertMilestoneRow(input);
      },
      Effect.mapError(toSqlOrDecodeError("createMilestone")),
    ),
    renameMilestone: Effect.fn("ProjectBoardCardsRepository.renameMilestone")(
      function* (input) {
        return yield* renameMilestoneRow(input);
      },
      Effect.mapError(toSqlOrDecodeError("renameMilestone")),
    ),
    moveMilestone: Effect.fn("ProjectBoardCardsRepository.moveMilestone")(
      function* (input) {
        return yield* sql.withTransaction(moveMilestoneInTransaction(input));
      },
      Effect.mapError(toSqlOrDecodeError("moveMilestone")),
    ),
    deleteMilestone: Effect.fn("ProjectBoardCardsRepository.deleteMilestone")(
      function* (milestoneId) {
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`
              UPDATE project_board_cards
              SET milestone_id = NULL
              WHERE milestone_id = ${milestoneId}
            `;
            return Option.isSome(yield* deleteMilestoneRow(milestoneId));
          }),
        );
      },
      Effect.mapError(toSqlOrDecodeError("deleteMilestone")),
    ),
  });
});

export const layer = Layer.effect(ProjectBoardCardsRepository, make);
