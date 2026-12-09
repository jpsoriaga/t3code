import {
  applyProjectBoardChecklistEdit,
  formatProjectBoardCardRef,
  isProjectBoardCardReadyToReview,
  projectBoardCardThreadPrompt,
  openProjectBoardBlockers,
  PROJECT_BOARD_AUTO_ARCHIVE_DAYS,
  PROJECT_BOARD_CARD_MAX_CHECKLIST_ITEMS,
  PROJECT_BOARD_CARD_MAX_LABELS,
  PROJECT_BOARD_CARD_TITLE_MAX_LENGTH,
  PROJECT_BOARD_CHECKLIST_ITEM_MAX_LENGTH,
  PROJECT_BOARD_COLUMNS,
  PROJECT_BOARD_LABEL_MAX_LENGTH,
  WS_METHODS,
  type EnvironmentId,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectBoardChecklistEdit,
  type ProjectBoardColumn,
  type ProjectBoardDeleteCardInput,
  type ProjectBoardDeleteMilestoneInput,
  type ProjectBoardEditChecklistInput,
  type ProjectBoardMergeCardInput,
  type ProjectBoardMilestone,
  type ProjectBoardMilestoneId,
  type ProjectBoardMoveCardInput,
  type ProjectBoardMoveCardToProjectInput,
  type ProjectBoardMoveMilestoneInput,
  type ProjectBoardPriority,
  type ProjectBoardQueueCardsInput,
  type ProjectBoardRemoveCardWorktreeInput,
  type ProjectBoardRenameMilestoneInput,
  type ProjectBoardRetryCardInput,
  type ProjectBoardSendBackCardInput,
  type ProjectBoardSetArchivedInput,
  type ProjectBoardSetConcurrencyLimitInput,
  type ProjectBoardStartCardInput,
  type ProjectBoardUnqueueCardInput,
  type ProjectBoardUpdateCardInput,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { requestGuarded } from "../rpc/client.ts";

export { isProjectBoardCardReadyToReview, projectBoardCardThreadPrompt };

type WithProjectId<T> = T & { readonly projectId: ProjectId };

/** A move the board shows before the server's card list reflects it. */
export interface PendingProjectBoardMove {
  readonly cardId: ProjectBoardCardId;
  readonly projectId: ProjectId;
  readonly column: ProjectBoardColumn;
  readonly beforeCardId: ProjectBoardCardId | null;
  readonly milestoneId?: ProjectBoardMilestoneId | null | undefined;
  /** The moved card's `updatedAt` once the server accepted the move. */
  readonly confirmedAt?: string;
}

/**
 * Takes the card out and reinserts it in `column` above `beforeCardId`, or at that column's end.
 * Expects cards grouped by column in board order, as the server lists them; `position` of the
 * moved card is left stale, so render by list order.
 */
export function placeProjectBoardCard(
  cards: ReadonlyArray<ProjectBoardCard>,
  move: Pick<PendingProjectBoardMove, "cardId" | "column" | "beforeCardId" | "milestoneId">,
): ReadonlyArray<ProjectBoardCard> {
  const card = cards.find((candidate) => candidate.id === move.cardId);
  if (card === undefined) return cards;
  const rest = cards.filter((candidate) => candidate.id !== move.cardId);
  const anchorIndex =
    move.beforeCardId === null
      ? -1
      : rest.findIndex(
          (candidate) => candidate.id === move.beforeCardId && candidate.column === move.column,
        );
  const columnOrder = PROJECT_BOARD_COLUMNS.indexOf(move.column);
  const columnEnd = rest.findIndex(
    (candidate) => PROJECT_BOARD_COLUMNS.indexOf(candidate.column) > columnOrder,
  );
  const index = anchorIndex !== -1 ? anchorIndex : columnEnd !== -1 ? columnEnd : rest.length;
  const withMilestone =
    move.milestoneId !== undefined && card.milestoneId !== move.milestoneId
      ? { ...card, milestoneId: move.milestoneId }
      : card;
  const placed =
    withMilestone.column === move.column
      ? withMilestone
      : move.column === "done"
        ? { ...withMilestone, column: move.column, mergeConflictAt: null, queueOrder: null }
        : {
            ...withMilestone,
            column: move.column,
            doneAt: null,
            archivedAt: null,
            mergeConflictAt: move.column === "review" ? withMilestone.mergeConflictAt : null,
            queueOrder: move.column === "todo" ? withMilestone.queueOrder : null,
          };
  return [...rest.slice(0, index), placed, ...rest.slice(index)];
}

/** The server's cards with the user's pending moves applied, in the order they were made. */
export function applyProjectBoardMoves(
  cards: ReadonlyArray<ProjectBoardCard>,
  moves: ReadonlyArray<PendingProjectBoardMove>,
): ReadonlyArray<ProjectBoardCard> {
  return moves.reduce(placeProjectBoardCard, cards);
}

function settledMoves(
  moves: ReadonlyArray<PendingProjectBoardMove>,
  cards: ReadonlyArray<ProjectBoardCard>,
  boardProjectId: ProjectId | null,
): ReadonlyArray<PendingProjectBoardMove> {
  const updatedAt = new Map(cards.map((card) => [card.id, card.updatedAt]));
  // An accepted move retires once a list at least as new as its reply arrives, or once its own
  // project's (or all-projects) list no longer includes the card.
  const remaining = moves.filter((move) => {
    if (move.confirmedAt === undefined) return true;
    const listed = updatedAt.get(move.cardId);
    if (listed !== undefined) return listed < move.confirmedAt;
    return boardProjectId !== null && boardProjectId !== move.projectId;
  });
  return remaining.length === moves.length ? moves : remaining;
}

/** A card the user moved to another project's board, shown there before the server lists it. */
export interface PendingProjectBoardProjectMove {
  /** The card as it was when moved. */
  readonly card: ProjectBoardCard;
  readonly projectId: ProjectId;
  /** The moved card's `updatedAt` once the server accepted the move. */
  readonly confirmedAt?: string;
}

/** Carries the whole card, so the move can show before the server replies. */
export type ProjectBoardMoveCardToProjectCommandInput = ProjectBoardMoveCardToProjectInput & {
  readonly card: ProjectBoardCard;
};

/**
 * The cards of one project's board (`boardProjectId`), or of every project's board (null), with
 * pending project moves applied: a card leaves its old board, joins the bottom of its column on
 * the new one, and loses its thread link, which always belonged to the old project.
 */
export function applyProjectBoardProjectMoves(
  cards: ReadonlyArray<ProjectBoardCard>,
  moves: ReadonlyArray<PendingProjectBoardProjectMove>,
  boardProjectId: ProjectId | null,
): ReadonlyArray<ProjectBoardCard> {
  let shown = cards;
  for (const move of moves) {
    const listed = shown.find((candidate) => candidate.id === move.card.id) ?? move.card;
    const moved = {
      ...listed,
      projectId: move.projectId,
      threadId: null,
      milestoneId: null,
      blockedBy: [],
      mergeConflictAt: null,
      queueOrder: null,
    };
    if (boardProjectId === null) {
      shown = shown.some((candidate) => candidate.id === moved.id)
        ? shown.map((candidate) => (candidate.id === moved.id ? moved : candidate))
        : [...shown, moved];
      continue;
    }
    const rest = shown.filter((candidate) => candidate.id !== moved.id);
    if (boardProjectId !== move.projectId) {
      shown = rest;
      continue;
    }
    shown = placeProjectBoardCard([...rest, moved], {
      cardId: moved.id,
      column: moved.column,
      beforeCardId: null,
    });
  }
  return shown;
}

function settledProjectMoves(
  moves: ReadonlyArray<PendingProjectBoardProjectMove>,
  cards: ReadonlyArray<ProjectBoardCard>,
  boardProjectId: ProjectId | null,
): ReadonlyArray<PendingProjectBoardProjectMove> {
  const updatedAt = new Map(cards.map((card) => [card.id, card.updatedAt]));
  // An accepted move retires once a list shows the card on its new board, or gone from another.
  const remaining = moves.filter((move) => {
    if (move.confirmedAt === undefined) return true;
    const listed = updatedAt.get(move.card.id);
    if (listed !== undefined) return listed < move.confirmedAt;
    return boardProjectId === move.projectId;
  });
  return remaining.length === moves.length ? moves : remaining;
}

/** Carries the card as the user saw it, so a start can show the card in Building at once. */
export type ProjectBoardStartCardCommandInput = WithProjectId<ProjectBoardStartCardInput> & {
  readonly card: Pick<ProjectBoardCard, "column" | "threadId">;
};

/** A checklist change the board shows before the server's card list reflects it. */
export interface PendingProjectBoardChecklistEdit {
  readonly cardId: ProjectBoardCardId;
  readonly projectId: ProjectId;
  readonly edit: ProjectBoardChecklistEdit;
  /** The card's `updatedAt` once the server accepted the edit. */
  readonly confirmedAt?: string;
}

/** The server's cards with the user's pending checklist edits applied, in the order they were made. */
export function applyProjectBoardChecklistEdits(
  cards: ReadonlyArray<ProjectBoardCard>,
  edits: ReadonlyArray<PendingProjectBoardChecklistEdit>,
): ReadonlyArray<ProjectBoardCard> {
  if (edits.length === 0) return cards;
  return cards.map((card) => {
    let checklist = card.checklist;
    for (const pending of edits) {
      if (pending.cardId === card.id) {
        checklist = applyProjectBoardChecklistEdit(checklist, pending.edit);
      }
    }
    return checklist === card.checklist ? card : { ...card, checklist };
  });
}

function settledChecklistEdits(
  edits: ReadonlyArray<PendingProjectBoardChecklistEdit>,
  cards: ReadonlyArray<ProjectBoardCard>,
  boardProjectId: ProjectId | null,
): ReadonlyArray<PendingProjectBoardChecklistEdit> {
  const updatedAt = new Map(cards.map((card) => [card.id, card.updatedAt]));
  // An accepted edit retires once a list shows the card at least as new as the reply, or once
  // its own project's (or the all-projects) list no longer has the card.
  const remaining = edits.filter((edit) => {
    if (edit.confirmedAt === undefined) return true;
    const listed = updatedAt.get(edit.cardId);
    if (listed !== undefined) return listed < edit.confirmedAt;
    return boardProjectId !== null && boardProjectId !== edit.projectId;
  });
  return remaining.length === edits.length ? edits : remaining;
}

export interface ParsedProjectBoardChecklistItem {
  readonly text: string;
  readonly done: boolean;
}

const MARKDOWN_CHECKLIST_LINE = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.*\S)\s*$/;

/**
 * Items from Markdown task-list lines ("- [ ] item", "- [x] item"); other lines are skipped.
 * Null when there are none, so the caller can treat the text as a plain item.
 */
export function parseMarkdownChecklist(
  text: string,
): ReadonlyArray<ParsedProjectBoardChecklistItem> | null {
  const items: ParsedProjectBoardChecklistItem[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = MARKDOWN_CHECKLIST_LINE.exec(line);
    if (match === null) continue;
    items.push({
      text: match[2]!.slice(0, PROJECT_BOARD_CHECKLIST_ITEM_MAX_LENGTH),
      done: match[1] !== " ",
    });
    if (items.length === PROJECT_BOARD_CARD_MAX_CHECKLIST_ITEMS) break;
  }
  return items.length > 0 ? items : null;
}

export interface ParsedProjectBoardQuickAdd {
  readonly title: string;
  readonly labels: ReadonlyArray<string>;
  readonly priority: ProjectBoardPriority;
}

const QUICK_ADD_PRIORITY_TOKENS: Readonly<Record<string, ProjectBoardPriority>> = {
  "!high": "high",
  "!med": "medium",
  "!medium": "medium",
  "!low": "low",
};

/**
 * Parses inline quick-add syntax: `#label` tokens (up to 5, case-insensitive dedupe, ≤32 chars)
 * and `!high` / `!med` / `!medium` / `!low` (last one wins). Remaining text forms the title;
 * returns null when no title text remains.
 */
export function parseProjectBoardQuickAdd(text: string): ParsedProjectBoardQuickAdd | null {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  const titleParts: string[] = [];
  const labels: string[] = [];
  const seenLabels = new Set<string>();
  let priority: ProjectBoardPriority = "none";

  for (const token of tokens) {
    const lower = token.toLowerCase();
    const mappedPriority = QUICK_ADD_PRIORITY_TOKENS[lower];
    if (mappedPriority !== undefined) {
      priority = mappedPriority;
      continue;
    }
    if (token.startsWith("#") && token.length > 1) {
      const label = token.slice(1).trim().slice(0, PROJECT_BOARD_LABEL_MAX_LENGTH);
      if (label.length > 0 && labels.length < PROJECT_BOARD_CARD_MAX_LABELS) {
        const key = label.toLowerCase();
        if (!seenLabels.has(key)) {
          seenLabels.add(key);
          labels.push(label);
        }
      }
      continue;
    }
    titleParts.push(token);
  }

  const title = titleParts.join(" ").trim().slice(0, PROJECT_BOARD_CARD_TITLE_MAX_LENGTH);
  if (!title) return null;
  return { title, labels, priority };
}

const CODE_FENCE_LINE = /^\s*(?:`{3,}|~{3,})/;
const TABLE_SEPARATOR_LINE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;

function stripInlineMarkdown(line: string): string {
  return line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__|~~)(.*?)\1/g, "$2")
    .replace(/(^|[^\w])(\*|_)(?=\S)(.+?)(?<=\S)\2(?!\w)/g, "$1$3")
    .replace(/^\s*#{1,6}\s+/, "")
    .replace(/^\s*(?:>\s*)+/, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+/, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Strips Markdown formatting line by line into non-empty plain-text lines. Drops code fence
 * delimiter lines (keeping code text) and table divider rows.
 */
function stripMarkdownLines(text: string): ReadonlyArray<string> {
  const lines: string[] = [];
  let inFence = false;
  for (const rawLine of text.split(/\r?\n/)) {
    if (CODE_FENCE_LINE.test(rawLine)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      const cleaned = rawLine.replace(/\s+/g, " ").trim();
      if (cleaned) lines.push(cleaned);
      continue;
    }
    if (TABLE_SEPARATOR_LINE.test(rawLine)) continue;
    const cleaned = stripInlineMarkdown(rawLine);
    if (cleaned) lines.push(cleaned);
  }
  return lines;
}

/** Plain text with Markdown syntax removed and whitespace collapsed. */
export function stripMarkdown(text: string): string {
  return stripMarkdownLines(text).join(" ");
}

/** `line` is the notes line the part starts on, a stable key for rendering. */
export type ProjectBoardNotesPreviewPart =
  | { readonly type: "text"; readonly line: number; readonly text: string }
  | { readonly type: "code"; readonly line: number };

/** Notes as plain text for a short preview, with each fenced code block collapsed to one part. */
export function projectBoardNotesPreview(
  text: string,
): ReadonlyArray<ProjectBoardNotesPreviewPart> {
  const parts: ProjectBoardNotesPreviewPart[] = [];
  let inFence = false;
  for (const [line, rawLine] of text.split(/\r?\n/).entries()) {
    if (CODE_FENCE_LINE.test(rawLine)) {
      if (!inFence) parts.push({ type: "code", line });
      inFence = !inFence;
      continue;
    }
    if (inFence || TABLE_SEPARATOR_LINE.test(rawLine)) continue;
    const cleaned = stripInlineMarkdown(rawLine);
    if (!cleaned) continue;
    const last = parts.at(-1);
    if (last?.type === "text") {
      parts[parts.length - 1] = { ...last, text: `${last.text} ${cleaned}` };
    } else {
      parts.push({ type: "text", line, text: cleaned });
    }
  }
  return parts;
}

/** Case-insensitive substring search across card ref, title, notes, labels, and checklist items. */
export function projectBoardCardMatchesSearch(
  card: Pick<
    ProjectBoardCard,
    "refPrefix" | "refNumber" | "title" | "notes" | "labels" | "checklist"
  >,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  if (formatProjectBoardCardRef(card).toLowerCase().includes(needle)) return true;
  if (card.title.toLowerCase().includes(needle)) return true;
  if (
    card.notes !== null &&
    (card.notes.toLowerCase().includes(needle) ||
      stripMarkdown(card.notes).toLowerCase().includes(needle))
  ) {
    return true;
  }
  if (card.labels.some((label) => label.toLowerCase().includes(needle))) return true;
  return card.checklist.some((item) => item.text.toLowerCase().includes(needle));
}

const AUTO_ARCHIVE_MS = PROJECT_BOARD_AUTO_ARCHIVE_DAYS * 24 * 60 * 60 * 1000;

/**
 * A Done card is archived when manually archived (`archivedAt !== null`) or when it has been in
 * Done for at least `PROJECT_BOARD_AUTO_ARCHIVE_DAYS` days.
 */
export function isProjectBoardCardArchived(
  card: Pick<ProjectBoardCard, "doneAt" | "archivedAt"> & {
    readonly column?: ProjectBoardColumn;
  },
  now: number | Date = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): boolean {
  if (card.column !== undefined && card.column !== "done") return false;
  if (card.archivedAt !== null) return true;
  if (card.doneAt === null) return false;
  const doneMs = Date.parse(card.doneAt);
  if (Number.isNaN(doneMs)) return false;
  const nowMs = typeof now === "number" ? now : now.getTime();
  return nowMs - doneMs >= AUTO_ARCHIVE_MS;
}

/** An archive/restore change the board shows before the server's card list reflects it. */
export interface PendingProjectBoardArchiveEdit {
  readonly cardId: ProjectBoardCardId;
  readonly projectId: ProjectId;
  readonly archived: boolean;
  readonly timestamp: string;
  /** The card's `updatedAt` once the server accepted the change. */
  readonly confirmedAt?: string;
}

/** The server's cards with the user's pending archive/restore edits applied. */
export function applyProjectBoardArchiveEdits(
  cards: ReadonlyArray<ProjectBoardCard>,
  edits: ReadonlyArray<PendingProjectBoardArchiveEdit>,
): ReadonlyArray<ProjectBoardCard> {
  if (edits.length === 0) return cards;
  return cards.map((card) => {
    let next = card;
    for (const pending of edits) {
      if (pending.cardId !== card.id) continue;
      next = pending.archived
        ? { ...next, archivedAt: pending.timestamp, doneAt: next.doneAt ?? pending.timestamp }
        : {
            ...next,
            archivedAt: null,
            doneAt: next.column === "done" ? pending.timestamp : null,
          };
    }
    return next;
  });
}

function settledArchiveEdits(
  edits: ReadonlyArray<PendingProjectBoardArchiveEdit>,
  cards: ReadonlyArray<ProjectBoardCard>,
  boardProjectId: ProjectId | null,
): ReadonlyArray<PendingProjectBoardArchiveEdit> {
  const updatedAt = new Map(cards.map((card) => [card.id, card.updatedAt]));
  const remaining = edits.filter((edit) => {
    if (edit.confirmedAt === undefined) return true;
    const listed = updatedAt.get(edit.cardId);
    if (listed !== undefined) return listed < edit.confirmedAt;
    return boardProjectId !== null && boardProjectId !== edit.projectId;
  });
  return remaining.length === edits.length ? edits : remaining;
}

export interface ProjectBoardMarkdownThreadInfo {
  readonly title: string;
  /** Localized status word (e.g. "running"), or null for archived threads. */
  readonly status: string | null;
}

export interface ProjectBoardMarkdownLabels {
  readonly columns: Readonly<Record<ProjectBoardColumn, string>>;
  readonly priorities: Readonly<Record<Exclude<ProjectBoardPriority, "none">, string>>;
  readonly emptyColumn: string;
  readonly checklist: (done: number, total: number) => string;
  readonly thread: (title: string, status: string | null) => string;
  readonly milestone: (name: string) => string;
  readonly blockedBy: (refs: ReadonlyArray<string>) => string;
}

const DEFAULT_MARKDOWN_LABELS: ProjectBoardMarkdownLabels = {
  columns: { todo: "To do", building: "Building", review: "Review", done: "Done" },
  priorities: { low: "low", medium: "medium", high: "high" },
  emptyColumn: "No cards",
  checklist: (done, total) => `checklist ${done}/${total}`,
  thread: (title, status) => (status ? `thread: ${title} · ${status}` : `thread: ${title}`),
  milestone: (name) => `milestone: ${name}`,
  blockedBy: (refs) => `blocked by ${refs.join(", ")}`,
};

function formatBoardCardMarkdown(
  card: ProjectBoardCard,
  threadsById: ReadonlyMap<ThreadId, ProjectBoardMarkdownThreadInfo> | undefined,
  milestonesById: ReadonlyMap<ProjectBoardMilestoneId, ProjectBoardMilestone> | undefined,
  cardsById: ReadonlyMap<ProjectBoardCardId, ProjectBoardCard>,
  labels: ProjectBoardMarkdownLabels,
): string {
  const checkbox = card.column === "done" ? "[x]" : "[ ]";
  const parts: string[] = [];
  if (card.priority !== "none") {
    parts.push(labels.priorities[card.priority]);
  }
  for (const label of card.labels) {
    parts.push(`#${label}`);
  }
  if (card.milestoneId !== null) {
    const milestone = milestonesById?.get(card.milestoneId);
    if (milestone !== undefined) {
      parts.push(labels.milestone(milestone.name));
    }
  }
  const openBlockers = openProjectBoardBlockers(card, cardsById);
  if (openBlockers.length > 0) {
    parts.push(labels.blockedBy(openBlockers.map((blocker) => formatProjectBoardCardRef(blocker))));
  }
  if (card.checklist.length > 0) {
    const done = card.checklist.reduce((sum, item) => sum + (item.done ? 1 : 0), 0);
    parts.push(labels.checklist(done, card.checklist.length));
  }
  if (card.threadId !== null) {
    const thread = threadsById?.get(card.threadId);
    if (thread !== undefined) {
      parts.push(labels.thread(thread.title, thread.status));
    }
  }

  const meta = parts.length > 0 ? ` (${parts.join(", ")})` : "";
  const ref = formatProjectBoardCardRef(card);
  const lines = [`- ${checkbox} ${ref} ${card.title}${meta}`];
  if (card.notes) {
    const noteLines = stripMarkdownLines(card.notes).slice(0, 3);
    for (const noteLine of noteLines) {
      lines.push(`  ${noteLine}`);
    }
  }
  return lines.join("\n");
}

function formatBoardColumnsMarkdown(
  cards: ReadonlyArray<ProjectBoardCard>,
  threadsById: ReadonlyMap<ThreadId, ProjectBoardMarkdownThreadInfo> | undefined,
  milestonesById: ReadonlyMap<ProjectBoardMilestoneId, ProjectBoardMilestone> | undefined,
  cardsById: ReadonlyMap<ProjectBoardCardId, ProjectBoardCard>,
  labels: ProjectBoardMarkdownLabels,
): string {
  const sections: string[] = [];
  for (const column of PROJECT_BOARD_COLUMNS) {
    const columnCards = cards.filter((card) => card.column === column);
    const heading = `## ${labels.columns[column]}`;
    if (columnCards.length === 0) {
      sections.push(`${heading}\n_${labels.emptyColumn}_`);
    } else {
      const rendered = columnCards.map((card) =>
        formatBoardCardMarkdown(card, threadsById, milestonesById, cardsById, labels),
      );
      sections.push(`${heading}\n${rendered.join("\n")}`);
    }
  }
  return sections.join("\n\n");
}

/**
 * Formats the visible board cards as Markdown. When `projects` is supplied (all-projects board),
 * groups cards under `# Project title` headings in project order, omitting projects with no
 * visible cards.
 */
export function formatProjectBoardMarkdown(input: {
  readonly cards: ReadonlyArray<ProjectBoardCard>;
  readonly allCardsById?: ReadonlyMap<ProjectBoardCardId, ProjectBoardCard> | undefined;
  readonly threadsById?: ReadonlyMap<ThreadId, ProjectBoardMarkdownThreadInfo> | undefined;
  readonly milestonesById?: ReadonlyMap<ProjectBoardMilestoneId, ProjectBoardMilestone> | undefined;
  readonly projects?: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }> | undefined;
  readonly labels?: Partial<ProjectBoardMarkdownLabels> | undefined;
}): string {
  const labels: ProjectBoardMarkdownLabels = {
    ...DEFAULT_MARKDOWN_LABELS,
    ...input.labels,
    columns: { ...DEFAULT_MARKDOWN_LABELS.columns, ...input.labels?.columns },
    priorities: { ...DEFAULT_MARKDOWN_LABELS.priorities, ...input.labels?.priorities },
  };
  const cardsById =
    input.allCardsById ?? new Map(input.cards.map((card) => [card.id, card] as const));
  if (input.projects !== undefined) {
    const sections: string[] = [];
    for (const project of input.projects) {
      const projectCards = input.cards.filter((card) => card.projectId === project.id);
      if (projectCards.length === 0) continue;
      sections.push(
        `# ${project.title}\n\n${formatBoardColumnsMarkdown(projectCards, input.threadsById, input.milestonesById, cardsById, labels)}`,
      );
    }
    return sections.join("\n\n");
  }
  return formatBoardColumnsMarkdown(
    input.cards,
    input.threadsById,
    input.milestonesById,
    cardsById,
    labels,
  );
}

/** Each project's Kanban board, per environment. */
export function createProjectBoardEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const pendingMoves = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<PendingProjectBoardMove>>([]).pipe(Atom.keepAlive),
  );
  const pendingProjectMoves = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<PendingProjectBoardProjectMove>>([]).pipe(Atom.keepAlive),
  );
  const pendingChecklistEdits = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<PendingProjectBoardChecklistEdit>>([]).pipe(Atom.keepAlive),
  );
  const pendingArchiveEdits = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<PendingProjectBoardArchiveEdit>>([]).pipe(Atom.keepAlive),
  );
  // The server says when any board changed, including its own moves, so open boards refetch.
  const changes = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:project-board:changes",
    tag: WS_METHODS.projectBoardSubscribeChanges,
  });
  const changeRevision = Atom.family((environmentId: EnvironmentId) => {
    const live = changes({ environmentId, input: {} });
    return Atom.make((get) => Option.getOrUndefined(AsyncResult.value(get(live)))?.revision);
  });
  const refreshOnChange = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    changeRevision(environmentId);
  const cards = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:project-board:cards",
    tag: WS_METHODS.projectBoardListCards,
    refreshTrigger: refreshOnChange,
    onAnswer: (target, value, registry) =>
      Effect.sync(() => {
        registry.update(pendingMoves(target.environmentId), (moves) =>
          settledMoves(moves, value.cards, target.input.projectId),
        );
        registry.update(pendingProjectMoves(target.environmentId), (moves) =>
          settledProjectMoves(moves, value.cards, target.input.projectId),
        );
        registry.update(pendingChecklistEdits(target.environmentId), (edits) =>
          settledChecklistEdits(edits, value.cards, target.input.projectId),
        );
        registry.update(pendingArchiveEdits(target.environmentId), (edits) =>
          settledArchiveEdits(edits, value.cards, target.input.projectId),
        );
      }),
  });
  const allCards = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:project-board:all-cards",
    tag: WS_METHODS.projectBoardListAllCards,
    refreshTrigger: refreshOnChange,
    onAnswer: (target, value, registry) =>
      Effect.sync(() => {
        registry.update(pendingMoves(target.environmentId), (moves) =>
          settledMoves(moves, value.cards, null),
        );
        registry.update(pendingProjectMoves(target.environmentId), (moves) =>
          settledProjectMoves(moves, value.cards, null),
        );
        registry.update(pendingChecklistEdits(target.environmentId), (edits) =>
          settledChecklistEdits(edits, value.cards, null),
        );
        registry.update(pendingArchiveEdits(target.environmentId), (edits) =>
          settledArchiveEdits(edits, value.cards, null),
        );
      }),
  });
  const openCardCounts = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:project-board:open-card-counts",
    tag: WS_METHODS.projectBoardOpenCardCounts,
    refreshTrigger: refreshOnChange,
  });
  const projectSettings = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:project-board:project-settings",
    tag: WS_METHODS.projectBoardListProjectSettings,
    refreshTrigger: refreshOnChange,
  });
  const cardDiffStats = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:project-board:card-diff-stats",
    tag: WS_METHODS.projectBoardGetCardDiffStats,
    refreshTrigger: refreshOnChange,
  });
  const refresh = (
    environmentId: Parameters<typeof cards>[0]["environmentId"],
    projectId: ProjectId,
  ) => cards({ environmentId, input: { projectId } });
  const refreshAll = (environmentId: Parameters<typeof cards>[0]["environmentId"]) =>
    allCards({ environmentId, input: {} });
  const refreshOpenCounts = (environmentId: Parameters<typeof cards>[0]["environmentId"]) =>
    openCardCounts({ environmentId, input: {} });
  const refreshProjectSettings = (environmentId: Parameters<typeof cards>[0]["environmentId"]) =>
    projectSettings({ environmentId, input: {} });
  // Board edits apply in the order the user made them, one project at a time.
  const serialPerProject = {
    mode: "serial" as const,
    key: ({
      environmentId,
      input,
    }: {
      readonly environmentId: string;
      readonly input: { readonly projectId: string };
    }) => `${environmentId}:${input.projectId}`,
  };
  const moveCard = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:project-board:move-card",
    tag: WS_METHODS.projectBoardMoveCard,
    scheduler: commandScheduler,
    concurrency: serialPerProject,
    execute: ({ projectId: _projectId, ...payload }: WithProjectId<ProjectBoardMoveCardInput>) =>
      requestGuarded(WS_METHODS.projectBoardMoveCard, payload),
  });
  // Shows the move at once, even while earlier board edits are still queued, and rolls it back
  // if the server rejects it.
  const runMoveOptimistically: typeof moveCard.run = (registry, target) =>
    Effect.suspend(() => {
      const atom = pendingMoves(target.environmentId);
      const move: PendingProjectBoardMove = {
        cardId: target.input.cardId,
        projectId: target.input.projectId,
        column: target.input.column,
        beforeCardId: target.input.beforeCardId ?? null,
        ...(target.input.milestoneId !== undefined
          ? { milestoneId: target.input.milestoneId }
          : {}),
      };
      registry.update(atom, (moves) => [...moves, move]);
      return moveCard.run(registry, target).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            registry.update(atom, (moves) =>
              Exit.isSuccess(exit)
                ? moves.map((item) =>
                    item === move ? { ...move, confirmedAt: exit.value.updatedAt } : item,
                  )
                : moves.filter((item) => item !== move),
            );
            registry.refresh(refresh(target.environmentId, target.input.projectId));
            registry.refresh(refreshAll(target.environmentId));
            registry.refresh(refreshOpenCounts(target.environmentId));
          }),
        ),
      );
    });

  const moveCardToProject = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:project-board:move-card-to-project",
    tag: WS_METHODS.projectBoardMoveCardToProject,
    scheduler: commandScheduler,
    // Keyed by the card's current project, so it waits for that board's earlier edits.
    concurrency: {
      mode: "serial" as const,
      key: ({
        environmentId,
        input,
      }: {
        readonly environmentId: EnvironmentId;
        readonly input: ProjectBoardMoveCardToProjectCommandInput;
      }) => `${environmentId}:${input.card.projectId}`,
    },
    execute: ({ card: _card, ...payload }: ProjectBoardMoveCardToProjectCommandInput) =>
      requestGuarded(WS_METHODS.projectBoardMoveCardToProject, payload),
  });
  const runMoveToProjectOptimistically: typeof moveCardToProject.run = (registry, target) =>
    Effect.suspend(() => {
      const atom = pendingProjectMoves(target.environmentId);
      const move: PendingProjectBoardProjectMove = {
        card: target.input.card,
        projectId: target.input.projectId,
      };
      registry.update(atom, (moves) => [...moves, move]);
      return moveCardToProject.run(registry, target).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            registry.update(atom, (moves) =>
              Exit.isSuccess(exit)
                ? moves.map((item) =>
                    item === move ? { ...move, confirmedAt: exit.value.updatedAt } : item,
                  )
                : moves.filter((item) => item !== move),
            );
            registry.refresh(refresh(target.environmentId, target.input.card.projectId));
            registry.refresh(refresh(target.environmentId, target.input.projectId));
            registry.refresh(refreshAll(target.environmentId));
            registry.refresh(refreshOpenCounts(target.environmentId));
          }),
        ),
      );
    });

  const startCard = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:project-board:start-card",
    tag: WS_METHODS.projectBoardStartCard,
    scheduler: commandScheduler,
    concurrency: serialPerProject,
    execute: ({
      projectId: _projectId,
      card: _card,
      ...payload
    }: ProjectBoardStartCardCommandInput) =>
      requestGuarded(WS_METHODS.projectBoardStartCard, payload),
  });
  // A card without an agent shows at the bottom of Building at once; the server starts it there.
  const runStartCardOptimistically: typeof startCard.run = (registry, target) =>
    Effect.suspend(() => {
      const { card } = target.input;
      const moves = card.threadId === null && card.column !== "building";
      const atom = pendingMoves(target.environmentId);
      const move: PendingProjectBoardMove = {
        cardId: target.input.cardId,
        projectId: target.input.projectId,
        column: "building",
        beforeCardId: null,
      };
      if (moves) registry.update(atom, (current) => [...current, move]);
      return startCard.run(registry, target).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (moves) {
              registry.update(atom, (current) =>
                Exit.isSuccess(exit)
                  ? current.map((item) =>
                      item === move ? { ...move, confirmedAt: exit.value.updatedAt } : item,
                    )
                  : current.filter((item) => item !== move),
              );
            }
            registry.refresh(refresh(target.environmentId, target.input.projectId));
            registry.refresh(refreshAll(target.environmentId));
            registry.refresh(refreshOpenCounts(target.environmentId));
          }),
        ),
      );
    });

  const editChecklist = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:project-board:edit-checklist",
    tag: WS_METHODS.projectBoardEditChecklist,
    scheduler: commandScheduler,
    concurrency: serialPerProject,
    execute: ({
      projectId: _projectId,
      ...payload
    }: WithProjectId<ProjectBoardEditChecklistInput>) =>
      requestGuarded(WS_METHODS.projectBoardEditChecklist, payload),
  });
  // Shows the change at once and takes it back if the server rejects it.
  const runEditChecklistOptimistically: typeof editChecklist.run = (registry, target) =>
    Effect.suspend(() => {
      const atom = pendingChecklistEdits(target.environmentId);
      const pending: PendingProjectBoardChecklistEdit = {
        cardId: target.input.cardId,
        projectId: target.input.projectId,
        edit: target.input.edit,
      };
      registry.update(atom, (edits) => [...edits, pending]);
      return editChecklist.run(registry, target).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            registry.update(atom, (edits) =>
              Exit.isSuccess(exit)
                ? edits.map((item) =>
                    item === pending ? { ...pending, confirmedAt: exit.value.updatedAt } : item,
                  )
                : edits.filter((item) => item !== pending),
            );
            registry.refresh(refresh(target.environmentId, target.input.projectId));
            registry.refresh(refreshAll(target.environmentId));
          }),
        ),
      );
    });

  const setArchived = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:project-board:set-archived",
    tag: WS_METHODS.projectBoardSetArchived,
    scheduler: commandScheduler,
    concurrency: serialPerProject,
    execute: ({ projectId: _projectId, ...payload }: WithProjectId<ProjectBoardSetArchivedInput>) =>
      requestGuarded(WS_METHODS.projectBoardSetArchived, payload),
  });
  const runSetArchivedOptimistically: typeof setArchived.run = (registry, target) =>
    Effect.suspend(() => {
      const atom = pendingArchiveEdits(target.environmentId);
      const pending: PendingProjectBoardArchiveEdit = {
        cardId: target.input.cardId,
        projectId: target.input.projectId,
        archived: target.input.archived,
        timestamp: DateTime.formatIso(DateTime.nowUnsafe()),
      };
      registry.update(atom, (edits) => [...edits, pending]);
      return setArchived.run(registry, target).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            registry.update(atom, (edits) =>
              Exit.isSuccess(exit)
                ? edits.map((item) =>
                    item === pending ? { ...pending, confirmedAt: exit.value.updatedAt } : item,
                  )
                : edits.filter((item) => item !== pending),
            );
            registry.refresh(refresh(target.environmentId, target.input.projectId));
            registry.refresh(refreshAll(target.environmentId));
          }),
        ),
      );
    });

  const sendBackCard = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:project-board:send-back-card",
    tag: WS_METHODS.projectBoardSendBackCard,
    scheduler: commandScheduler,
    concurrency: serialPerProject,
    execute: ({
      projectId: _projectId,
      ...payload
    }: WithProjectId<ProjectBoardSendBackCardInput>) =>
      requestGuarded(WS_METHODS.projectBoardSendBackCard, payload),
  });
  const runSendBackCardOptimistically: typeof sendBackCard.run = (registry, target) =>
    Effect.suspend(() => {
      const atom = pendingMoves(target.environmentId);
      const move: PendingProjectBoardMove = {
        cardId: target.input.cardId,
        projectId: target.input.projectId,
        column: "building",
        beforeCardId: null,
      };
      registry.update(atom, (current) => [...current, move]);
      return sendBackCard.run(registry, target).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            registry.update(atom, (current) =>
              Exit.isSuccess(exit)
                ? current.map((item) =>
                    item === move ? { ...move, confirmedAt: exit.value.updatedAt } : item,
                  )
                : current.filter((item) => item !== move),
            );
            registry.refresh(refresh(target.environmentId, target.input.projectId));
            registry.refresh(refreshAll(target.environmentId));
            registry.refresh(refreshOpenCounts(target.environmentId));
          }),
        ),
      );
    });

  return {
    cards,
    allCards,
    openCardCounts,
    projectSettings,
    cardDiffStats,
    createCard: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:create-card",
      tag: WS_METHODS.projectBoardCreateCard,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refresh(target.environmentId, target.input.projectId));
          registry.refresh(refreshAll(target.environmentId));
          registry.refresh(refreshOpenCounts(target.environmentId));
        }),
    }),
    updateCard: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:update-card",
      tag: WS_METHODS.projectBoardUpdateCard,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      execute: ({
        projectId: _projectId,
        ...payload
      }: WithProjectId<ProjectBoardUpdateCardInput>) =>
        requestGuarded(WS_METHODS.projectBoardUpdateCard, payload),
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refresh(target.environmentId, target.input.projectId));
          registry.refresh(refreshAll(target.environmentId));
        }),
    }),
    pendingMoves,
    moveCard: { ...moveCard, run: runMoveOptimistically },
    pendingProjectMoves,
    moveCardToProject: { ...moveCardToProject, run: runMoveToProjectOptimistically },
    startCard: { ...startCard, run: runStartCardOptimistically },
    mergeCard: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:merge-card",
      tag: WS_METHODS.projectBoardMergeCard,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      execute: ({ projectId: _projectId, ...payload }: WithProjectId<ProjectBoardMergeCardInput>) =>
        requestGuarded(WS_METHODS.projectBoardMergeCard, payload),
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refresh(target.environmentId, target.input.projectId));
          registry.refresh(refreshAll(target.environmentId));
          registry.refresh(refreshOpenCounts(target.environmentId));
          registry.refresh(
            cardDiffStats({
              environmentId: target.environmentId,
              input: { cardId: target.input.cardId },
            }),
          );
        }),
    }),
    removeCardWorktree: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:remove-card-worktree",
      tag: WS_METHODS.projectBoardRemoveCardWorktree,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      execute: ({
        projectId: _projectId,
        ...payload
      }: WithProjectId<ProjectBoardRemoveCardWorktreeInput>) =>
        requestGuarded(WS_METHODS.projectBoardRemoveCardWorktree, payload),
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refresh(target.environmentId, target.input.projectId));
          registry.refresh(refreshAll(target.environmentId));
          registry.refresh(
            cardDiffStats({
              environmentId: target.environmentId,
              input: { cardId: target.input.cardId },
            }),
          );
        }),
    }),
    sendBackCard: { ...sendBackCard, run: runSendBackCardOptimistically },
    retryCard: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:retry-card",
      tag: WS_METHODS.projectBoardRetryCard,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      execute: ({ projectId: _projectId, ...payload }: WithProjectId<ProjectBoardRetryCardInput>) =>
        requestGuarded(WS_METHODS.projectBoardRetryCard, payload),
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refresh(target.environmentId, target.input.projectId));
          registry.refresh(refreshAll(target.environmentId));
          registry.refresh(refreshOpenCounts(target.environmentId));
        }),
    }),
    queueCards: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:queue-cards",
      tag: WS_METHODS.projectBoardQueueCards,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      execute: (payload: ProjectBoardQueueCardsInput) =>
        requestGuarded(WS_METHODS.projectBoardQueueCards, payload),
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refresh(target.environmentId, target.input.projectId));
          registry.refresh(refreshAll(target.environmentId));
          registry.refresh(refreshOpenCounts(target.environmentId));
        }),
    }),
    unqueueCard: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:unqueue-card",
      tag: WS_METHODS.projectBoardUnqueueCard,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      execute: ({
        projectId: _projectId,
        ...payload
      }: WithProjectId<ProjectBoardUnqueueCardInput>) =>
        requestGuarded(WS_METHODS.projectBoardUnqueueCard, payload),
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refresh(target.environmentId, target.input.projectId));
          registry.refresh(refreshAll(target.environmentId));
          registry.refresh(refreshOpenCounts(target.environmentId));
        }),
    }),
    setConcurrencyLimit: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:set-concurrency-limit",
      tag: WS_METHODS.projectBoardSetConcurrencyLimit,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      execute: (payload: ProjectBoardSetConcurrencyLimitInput) =>
        requestGuarded(WS_METHODS.projectBoardSetConcurrencyLimit, payload),
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refreshProjectSettings(target.environmentId));
        }),
    }),
    pendingChecklistEdits,
    editChecklist: { ...editChecklist, run: runEditChecklistOptimistically },
    pendingArchiveEdits,
    setArchived: { ...setArchived, run: runSetArchivedOptimistically },
    deleteCard: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:delete-card",
      tag: WS_METHODS.projectBoardDeleteCard,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      execute: ({
        projectId: _projectId,
        ...payload
      }: WithProjectId<ProjectBoardDeleteCardInput>) =>
        requestGuarded(WS_METHODS.projectBoardDeleteCard, payload),
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refresh(target.environmentId, target.input.projectId));
          registry.refresh(refreshAll(target.environmentId));
          registry.refresh(refreshOpenCounts(target.environmentId));
        }),
    }),
    setCardPrefix: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:set-card-prefix",
      tag: WS_METHODS.projectBoardSetCardPrefix,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refreshProjectSettings(target.environmentId));
        }),
    }),
    createMilestone: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:create-milestone",
      tag: WS_METHODS.projectBoardCreateMilestone,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refreshProjectSettings(target.environmentId));
        }),
    }),
    renameMilestone: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:rename-milestone",
      tag: WS_METHODS.projectBoardRenameMilestone,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      execute: ({
        projectId: _projectId,
        ...payload
      }: WithProjectId<ProjectBoardRenameMilestoneInput>) =>
        requestGuarded(WS_METHODS.projectBoardRenameMilestone, payload),
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refreshProjectSettings(target.environmentId));
        }),
    }),
    moveMilestone: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:move-milestone",
      tag: WS_METHODS.projectBoardMoveMilestone,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      execute: ({
        projectId: _projectId,
        ...payload
      }: WithProjectId<ProjectBoardMoveMilestoneInput>) =>
        requestGuarded(WS_METHODS.projectBoardMoveMilestone, payload),
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refreshProjectSettings(target.environmentId));
        }),
    }),
    deleteMilestone: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:delete-milestone",
      tag: WS_METHODS.projectBoardDeleteMilestone,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      execute: ({
        projectId: _projectId,
        ...payload
      }: WithProjectId<ProjectBoardDeleteMilestoneInput>) =>
        requestGuarded(WS_METHODS.projectBoardDeleteMilestone, payload),
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refreshProjectSettings(target.environmentId));
          registry.refresh(refresh(target.environmentId, target.input.projectId));
          registry.refresh(refreshAll(target.environmentId));
        }),
    }),
  };
}
