import {
  PROJECT_BOARD_COLUMNS,
  WS_METHODS,
  type EnvironmentId,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectBoardColumn,
  type ProjectBoardDeleteCardInput,
  type ProjectBoardMoveCardInput,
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
  move: Omit<PendingProjectBoardMove, "confirmedAt">,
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
): ReadonlyArray<PendingProjectBoardMove> {
  const updatedAt = new Map(cards.map((card) => [card.id, card.updatedAt]));
  // An accepted move retires once a list at least as new as its reply arrives.
  const remaining = moves.filter((move) => {
    if (move.confirmedAt === undefined) return true;
    const listed = updatedAt.get(move.cardId);
    return listed !== undefined && listed < move.confirmedAt;
  });
  return remaining.length === moves.length ? moves : remaining;
}

/** Each project's Kanban board, per environment. */
export function createProjectBoardEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const pendingMovesFamily = Atom.family((_key: string) =>
    Atom.make<ReadonlyArray<PendingProjectBoardMove>>([]).pipe(Atom.keepAlive),
  );
  const pendingMoves = (environmentId: EnvironmentId, projectId: ProjectId) =>
    pendingMovesFamily(JSON.stringify([environmentId, projectId]));
  const cards = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:project-board:cards",
    tag: WS_METHODS.projectBoardListCards,
    onAnswer: (target, value, registry) =>
      Effect.sync(() =>
        registry.update(pendingMoves(target.environmentId, target.input.projectId), (moves) =>
          settledMoves(moves, value.cards),
        ),
      ),
  });
  const openCardCounts = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:project-board:open-card-counts",
    tag: WS_METHODS.projectBoardOpenCardCounts,
  });
  const refresh = (
    environmentId: Parameters<typeof cards>[0]["environmentId"],
    projectId: ProjectId,
  ) => cards({ environmentId, input: { projectId } });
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
      const atom = pendingMoves(target.environmentId, target.input.projectId);
      const move: PendingProjectBoardMove = {
        cardId: target.input.cardId,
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
            registry.refresh(refreshOpenCounts(target.environmentId));
          }),
        ),
      );
    });

  return {
    cards,
    openCardCounts,
    createCard: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:create-card",
      tag: WS_METHODS.projectBoardCreateCard,
      scheduler: commandScheduler,
      concurrency: serialPerProject,
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(refresh(target.environmentId, target.input.projectId));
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
        Effect.sync(() => registry.refresh(refresh(target.environmentId, target.input.projectId))),
    }),
    pendingMoves,
    moveCard: { ...moveCard, run: runMoveOptimistically },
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
          registry.refresh(refreshOpenCounts(target.environmentId));
        }),
    }),
  };
}
