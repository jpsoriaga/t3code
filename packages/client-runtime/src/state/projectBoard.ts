import {
  PROJECT_BOARD_COLUMNS,
  WS_METHODS,
  type EnvironmentId,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectBoardColumn,
  type ProjectBoardDeleteCardInput,
  type ProjectBoardLinkStartedThreadInput,
  type ProjectBoardMoveCardInput,
  type ProjectBoardMoveCardToProjectInput,
  type ProjectBoardUpdateCardInput,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { Atom } from "effect/reactivity";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { requestGuarded } from "../rpc/client.ts";

type WithProjectId<T> = T & { readonly projectId: ProjectId };

/** A move the board shows before the server's card list reflects it. */
export interface PendingProjectBoardMove {
  readonly cardId: ProjectBoardCardId;
  readonly projectId: ProjectId;
  readonly column: ProjectBoardColumn;
  readonly beforeCardId: ProjectBoardCardId | null;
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
  move: Pick<PendingProjectBoardMove, "cardId" | "column" | "beforeCardId">,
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
  const placed = card.column === move.column ? card : { ...card, column: move.column };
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
    const moved = { ...listed, projectId: move.projectId, threadId: null };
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

/**
 * A card's linked thread finished a turn the user has not reviewed yet: its latest run completed
 * after the card was last reviewed (or, never reviewed, after the thread was linked), and it is
 * not running now.
 */
export function isProjectBoardCardReadyToReview(
  card: Pick<ProjectBoardCard, "threadId" | "threadLinkedAt" | "reviewedAt">,
  thread: {
    readonly latestRunCompletedAt: string | null;
    readonly running: boolean;
  } | null,
): boolean {
  if (card.threadId === null || thread === null || thread.running) return false;
  const completedAt = thread.latestRunCompletedAt;
  if (completedAt === null) return false;
  const since = card.reviewedAt ?? card.threadLinkedAt;
  return since === null || Date.parse(completedAt) > Date.parse(since);
}

/** The first message of a thread started from a card: its prompt, else its title and notes. */
export function projectBoardCardThreadPrompt(
  card: Pick<ProjectBoardCard, "title" | "notes" | "prompt">,
): string {
  if (card.prompt?.trim()) return card.prompt;
  return card.notes?.trim() ? `${card.title}\n\n${card.notes}` : card.title;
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
  const cards = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:project-board:cards",
    tag: WS_METHODS.projectBoardListCards,
    onAnswer: (target, value, registry) =>
      Effect.sync(() => {
        registry.update(pendingMoves(target.environmentId), (moves) =>
          settledMoves(moves, value.cards, target.input.projectId),
        );
        registry.update(pendingProjectMoves(target.environmentId), (moves) =>
          settledProjectMoves(moves, value.cards, target.input.projectId),
        );
      }),
  });
  const allCards = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:project-board:all-cards",
    tag: WS_METHODS.projectBoardListAllCards,
    onAnswer: (target, value, registry) =>
      Effect.sync(() => {
        registry.update(pendingMoves(target.environmentId), (moves) =>
          settledMoves(moves, value.cards, null),
        );
        registry.update(pendingProjectMoves(target.environmentId), (moves) =>
          settledProjectMoves(moves, value.cards, null),
        );
      }),
  });
  const openCardCounts = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:project-board:open-card-counts",
    tag: WS_METHODS.projectBoardOpenCardCounts,
  });
  const refresh = (
    environmentId: Parameters<typeof cards>[0]["environmentId"],
    projectId: ProjectId,
  ) => cards({ environmentId, input: { projectId } });
  const refreshAll = (environmentId: Parameters<typeof cards>[0]["environmentId"]) =>
    allCards({ environmentId, input: {} });
  const refreshOpenCounts = (environmentId: Parameters<typeof cards>[0]["environmentId"]) =>
    openCardCounts({ environmentId, input: {} });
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

  const linkStartedThread = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:project-board:link-started-thread",
    tag: WS_METHODS.projectBoardLinkStartedThread,
    scheduler: commandScheduler,
    concurrency: serialPerProject,
    execute: ({
      projectId: _projectId,
      ...payload
    }: WithProjectId<ProjectBoardLinkStartedThreadInput>) =>
      requestGuarded(WS_METHODS.projectBoardLinkStartedThread, payload),
  });
  // Shows the card at the bottom of Doing at once and rolls it back if the link is rejected.
  const runLinkStartedThreadOptimistically: typeof linkStartedThread.run = (registry, target) =>
    Effect.suspend(() => {
      const atom = pendingMoves(target.environmentId);
      const move: PendingProjectBoardMove = {
        cardId: target.input.cardId,
        projectId: target.input.projectId,
        column: "doing",
        beforeCardId: null,
      };
      registry.update(atom, (moves) => [...moves, move]);
      return linkStartedThread.run(registry, target).pipe(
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

  return {
    cards,
    allCards,
    openCardCounts,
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
    linkStartedThread: { ...linkStartedThread, run: runLinkStartedThreadOptimistically },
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
  };
}
