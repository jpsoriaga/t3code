import {
  PROJECT_BOARD_COLUMNS,
  WS_METHODS,
  type EnvironmentId,
  type ProjectBoardCard,
  type ProjectBoardMoveCardInput,
} from "@t3tools/contracts";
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

/** A move the board shows before the server's card list reflects it. */
export interface PendingProjectBoardMove extends ProjectBoardMoveCardInput {
  /** The moved card's `updatedAt` once the server accepted the move. */
  readonly confirmedAt?: string;
}

/**
 * Takes the card out and reinserts it in `column` above `beforeCardId`, or at that column's end.
 * Expects cards grouped by column in board order, as the server lists them.
 */
export function placeProjectBoardCard(
  cards: ReadonlyArray<ProjectBoardCard>,
  move: ProjectBoardMoveCardInput,
): ReadonlyArray<ProjectBoardCard> {
  const card = cards.find((candidate) => candidate.id === move.cardId);
  if (card === undefined) return cards;
  const rest = cards.filter((candidate) => candidate.id !== move.cardId);
  const anchorIndex = rest.findIndex(
    (candidate) => candidate.id === move.beforeCardId && candidate.column === move.column,
  );
  const columnOrder = PROJECT_BOARD_COLUMNS.indexOf(move.column);
  const columnEnd = rest.findIndex(
    (candidate) => PROJECT_BOARD_COLUMNS.indexOf(candidate.column) > columnOrder,
  );
  const index = anchorIndex !== -1 ? anchorIndex : columnEnd !== -1 ? columnEnd : rest.length;
  return [...rest.slice(0, index), { ...card, column: move.column }, ...rest.slice(index)];
}

/** The server's cards with the user's pending moves applied, in the order they were made. */
export function applyProjectBoardMoves(
  cards: ReadonlyArray<ProjectBoardCard>,
  moves: ReadonlyArray<ProjectBoardMoveCardInput>,
): ReadonlyArray<ProjectBoardCard> {
  return moves.reduce(placeProjectBoardCard, cards);
}

/** An accepted move retires once a list at least as new as its reply arrives. */
function unsettledMoves(
  moves: ReadonlyArray<PendingProjectBoardMove>,
  cards: ReadonlyArray<ProjectBoardCard>,
): ReadonlyArray<PendingProjectBoardMove> {
  if (moves.length === 0) return moves;
  const updatedAt = new Map(cards.map((card) => [card.id, card.updatedAt]));
  return moves.filter(
    (move) =>
      move.confirmedAt === undefined || (updatedAt.get(move.cardId) ?? "~") < move.confirmedAt,
  );
}

/** Every project's board cards, per environment. */
export function createProjectBoardEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const pendingMoves = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<PendingProjectBoardMove>>([]).pipe(Atom.keepAlive),
  );
  const changes = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:project-board:changes",
    tag: WS_METHODS.projectBoardSubscribeChanges,
  });
  const changeRevision = Atom.family((environmentId: EnvironmentId) => {
    const live = changes({ environmentId, input: {} });
    return Atom.make((get) => Option.getOrUndefined(AsyncResult.value(get(live)))?.revision);
  });
  const cards = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:project-board:cards",
    tag: WS_METHODS.projectBoardListCards,
    refreshTrigger: ({ environmentId }) => changeRevision(environmentId),
    onAnswer: (target, value, registry) =>
      Effect.sync(() =>
        registry.update(pendingMoves(target.environmentId), (moves) =>
          unsettledMoves(moves, value.cards),
        ),
      ),
  });

  // Board edits apply in the order the user made them.
  const options = {
    scheduler: createAtomCommandScheduler(),
    concurrency: {
      mode: "serial" as const,
      key: ({ environmentId }: { readonly environmentId: EnvironmentId }) => environmentId,
    },
    onSettled: (
      target: { readonly environmentId: EnvironmentId },
      registry: { readonly refresh: (atom: ReturnType<typeof cards>) => void },
    ) =>
      Effect.sync(() =>
        registry.refresh(cards({ environmentId: target.environmentId, input: {} })),
      ),
  };
  const moveCard = createEnvironmentRpcCommand(runtime, {
    ...options,
    label: "environment-data:project-board:move-card",
    tag: WS_METHODS.projectBoardMoveCard,
  });
  // Shows the move at once and takes it back if the server rejects it.
  const runMoveOptimistically: typeof moveCard.run = (registry, target) =>
    Effect.suspend(() => {
      const atom = pendingMoves(target.environmentId);
      const move: PendingProjectBoardMove = target.input;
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
            registry.refresh(cards({ environmentId: target.environmentId, input: {} }));
          }),
        ),
      );
    });

  return {
    cards,
    pendingMoves,
    moveCard: { ...moveCard, run: runMoveOptimistically },
    createCard: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "environment-data:project-board:create-card",
      tag: WS_METHODS.projectBoardCreateCard,
    }),
    updateCard: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "environment-data:project-board:update-card",
      tag: WS_METHODS.projectBoardUpdateCard,
    }),
    deleteCard: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "environment-data:project-board:delete-card",
      tag: WS_METHODS.projectBoardDeleteCard,
    }),
    addPicture: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "environment-data:project-board:add-picture",
      tag: WS_METHODS.projectBoardAddPicture,
    }),
    removePicture: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "environment-data:project-board:remove-picture",
      tag: WS_METHODS.projectBoardRemovePicture,
    }),
  };
}
