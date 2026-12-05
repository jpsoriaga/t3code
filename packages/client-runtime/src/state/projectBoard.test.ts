import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ProjectBoardCardId,
  ProjectBoardInvalidMoveError,
  ProjectBoardProjectNotFoundError,
  ProjectId,
  type AuthSessionState,
  type ProjectBoardCard,
  type ProjectBoardColumn,
  WS_METHODS,
} from "@t3tools/contracts";
import { vi } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity";

import { AVAILABLE_CONNECTION_STATE, BearerConnectionTarget } from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  applyProjectBoardMoves,
  applyProjectBoardProjectMoves,
  createProjectBoardEnvironmentAtoms,
  placeProjectBoardCard,
} from "./projectBoard.ts";

vi.mock("./session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: sessions }),
}));
const sessions = Atom.family((_id: EnvironmentId) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState>>(AsyncResult.initial()),
);

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const PROJECT_ID = ProjectId.make("project-1");
const OTHER_PROJECT_ID = ProjectId.make("project-2");

const card = (id: string, column: ProjectBoardColumn, updatedAt = "2026-01-01T00:00:00.000Z") =>
  ({
    id: ProjectBoardCardId.make(id),
    projectId: PROJECT_ID,
    column,
    position: 0,
    title: id,
    notes: null,
    threadId: null,
    priority: "none",
    labels: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt,
  }) as ProjectBoardCard;

const BOARD = [card("a", "todo"), card("b", "todo"), card("c", "doing"), card("d", "done")];
const layout = (cards: ReadonlyArray<ProjectBoardCard>) =>
  cards.map((item) => `${item.column}:${item.id}`);
const id = ProjectBoardCardId.make;

describe("placeProjectBoardCard", () => {
  it("places a card above an anchor, at a column's end, or into an empty column", () => {
    expect(
      layout(
        placeProjectBoardCard(BOARD, { cardId: id("d"), column: "todo", beforeCardId: id("b") }),
      ),
    ).toEqual(["todo:a", "todo:d", "todo:b", "doing:c"]);
    expect(
      layout(placeProjectBoardCard(BOARD, { cardId: id("a"), column: "todo", beforeCardId: null })),
    ).toEqual(["todo:b", "todo:a", "doing:c", "done:d"]);
    expect(
      layout(
        placeProjectBoardCard(BOARD, { cardId: id("a"), column: "doing", beforeCardId: null }),
      ),
    ).toEqual(["todo:b", "doing:c", "doing:a", "done:d"]);
    const noDoing = BOARD.filter((item) => item.column !== "doing");
    expect(
      layout(
        placeProjectBoardCard(noDoing, { cardId: id("d"), column: "doing", beforeCardId: null }),
      ),
    ).toEqual(["todo:a", "todo:b", "doing:d"]);
  });

  it("falls back to the column's end for an anchor elsewhere, and ignores unknown cards", () => {
    expect(
      layout(
        placeProjectBoardCard(BOARD, { cardId: id("a"), column: "doing", beforeCardId: id("d") }),
      ),
    ).toEqual(["todo:b", "doing:c", "doing:a", "done:d"]);
    expect(
      placeProjectBoardCard(BOARD, { cardId: id("x"), column: "done", beforeCardId: null }),
    ).toBe(BOARD);
  });

  it("applies moves in the order they were made", () => {
    expect(
      layout(
        applyProjectBoardMoves(BOARD, [
          { cardId: id("a"), projectId: PROJECT_ID, column: "done", beforeCardId: null },
          { cardId: id("c"), projectId: PROJECT_ID, column: "done", beforeCardId: id("a") },
        ]),
      ),
    ).toEqual(["todo:b", "done:d", "done:c", "done:a"]);
  });
});

describe("applyProjectBoardProjectMoves", () => {
  const linked = { ...card("a", "todo"), threadId: "thread-1" } as ProjectBoardCard;
  const other = { ...card("x", "todo"), projectId: OTHER_PROJECT_ID } as ProjectBoardCard;
  const otherDone = { ...card("y", "done"), projectId: OTHER_PROJECT_ID } as ProjectBoardCard;
  const moves = [{ card: linked, projectId: OTHER_PROJECT_ID }];

  it("takes the card off its old board and adds it to the new one's column end, unlinked", () => {
    expect(
      layout(applyProjectBoardProjectMoves([linked, card("b", "todo")], moves, PROJECT_ID)),
    ).toEqual(["todo:b"]);
    const target = applyProjectBoardProjectMoves([other, otherDone], moves, OTHER_PROJECT_ID);
    expect(layout(target)).toEqual(["todo:x", "todo:a", "done:y"]);
    expect(target[1]).toMatchObject({ projectId: OTHER_PROJECT_ID, threadId: null });
  });

  it("changes the project in place on the all-projects board", () => {
    const all = applyProjectBoardProjectMoves([linked, other], moves, null);
    expect(layout(all)).toEqual(["todo:a", "todo:x"]);
    expect(all[0]).toMatchObject({ projectId: OTHER_PROJECT_ID, threadId: null });
  });
});

const makeHarness = Effect.fn("TestProjectBoard.makeHarness")(function* () {
  const server = {
    cards: BOARD as ReadonlyArray<ProjectBoardCard>,
    otherCards: [] as ReadonlyArray<ProjectBoardCard>,
    allCards: BOARD as ReadonlyArray<ProjectBoardCard>,
    openCountCalls: 0,
    move: Effect.succeed(card("a", "doing", "2026-01-02T00:00:00.000Z")) as Effect.Effect<
      ProjectBoardCard,
      ProjectBoardInvalidMoveError
    >,
    moveToProject: Effect.never as Effect.Effect<
      ProjectBoardCard,
      ProjectBoardProjectNotFoundError
    >,
  };
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new BearerConnectionTarget({
      environmentId: ENVIRONMENT_ID,
      label: "Test",
      connectionId: "test",
    }),
    session: yield* SubscriptionRef.make(
      Option.some({
        client: {
          [WS_METHODS.projectBoardListCards]: (input: { readonly projectId: ProjectId }) =>
            Effect.sync(() => ({
              cards: input.projectId === OTHER_PROJECT_ID ? server.otherCards : server.cards,
            })),
          [WS_METHODS.projectBoardListAllCards]: () =>
            Effect.sync(() => ({ cards: server.allCards })),
          [WS_METHODS.projectBoardOpenCardCounts]: () =>
            Effect.sync(() => {
              server.openCountCalls += 1;
              const open = server.cards.filter(
                (item) => item.column === "todo" || item.column === "doing",
              ).length;
              return { counts: open > 0 ? [{ projectId: PROJECT_ID, count: open }] : [] };
            }),
          [WS_METHODS.projectBoardMoveCard]: () => Effect.suspend(() => server.move),
          [WS_METHODS.projectBoardMoveCardToProject]: () =>
            Effect.suspend(() => server.moveToProject),
        },
      } as unknown as RpcSession),
    ),
    state: yield* SubscriptionRef.make({
      ...AVAILABLE_CONNECTION_STATE,
      phase: "connected" as const,
    }),
  } as EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const runtime = Atom.runtime(
    Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
      run: (_environmentId, effect) =>
        Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      followStream: (_environmentId, stream) =>
        Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    } as EnvironmentRegistry.EnvironmentRegistry["Service"]),
  );
  const atoms = createProjectBoardEnvironmentAtoms(runtime);
  const registry = AtomRegistry.make();
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  registry.set(
    sessions(ENVIRONMENT_ID),
    AsyncResult.success({
      authenticated: true,
      auth: {
        policy: "remote-reachable" as const,
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "test",
      },
      scopes: [AuthOrchestrationOperateScope],
      permissions: [AuthOrchestrationOperateScope],
    }),
  );
  const query = atoms.cards({ environmentId: ENVIRONMENT_ID, input: { projectId: PROJECT_ID } });
  const otherQuery = atoms.cards({
    environmentId: ENVIRONMENT_ID,
    input: { projectId: OTHER_PROJECT_ID },
  });
  const allQuery = atoms.allCards({ environmentId: ENVIRONMENT_ID, input: {} });
  const countsQuery = atoms.openCardCounts({ environmentId: ENVIRONMENT_ID, input: {} });
  const pending = atoms.pendingMoves(ENVIRONMENT_ID);
  const pendingProject = atoms.pendingProjectMoves(ENVIRONMENT_ID);
  registry.mount(query);
  registry.mount(otherQuery);
  registry.mount(allQuery);
  registry.mount(countsQuery);
  registry.mount(pending);
  registry.mount(pendingProject);
  const read = () => AtomRegistry.getResult(registry, query, { suspendOnWaiting: true });
  const readOther = () => AtomRegistry.getResult(registry, otherQuery, { suspendOnWaiting: true });
  const readAll = () => AtomRegistry.getResult(registry, allQuery, { suspendOnWaiting: true });
  const readCounts = () =>
    AtomRegistry.getResult(registry, countsQuery, { suspendOnWaiting: true });
  yield* read();
  yield* readOther();
  yield* readAll();
  yield* readCounts();
  const shown = () =>
    layout(
      applyProjectBoardMoves(
        registry.get(query).pipe(AsyncResult.getOrThrow).cards,
        registry.get(pending),
      ),
    );
  const move = (beforeCardId: ProjectBoardCardId | null = null) =>
    atoms.moveCard
      .run(registry, {
        environmentId: ENVIRONMENT_ID,
        input: { projectId: PROJECT_ID, cardId: id("a"), column: "doing", beforeCardId },
      })
      .pipe(Effect.exit, Effect.forkChild({ startImmediately: true }));
  const shownAfterProjectMoves = () =>
    layout(
      applyProjectBoardProjectMoves(
        registry.get(query).pipe(AsyncResult.getOrThrow).cards,
        registry.get(pendingProject),
        PROJECT_ID,
      ),
    );
  const moveToProject = () =>
    atoms.moveCardToProject
      .run(registry, {
        environmentId: ENVIRONMENT_ID,
        input: { cardId: id("a"), projectId: OTHER_PROJECT_ID, card: BOARD[0]! },
      })
      .pipe(Effect.exit, Effect.forkChild({ startImmediately: true }));
  return {
    server,
    registry,
    query,
    otherQuery,
    allQuery,
    pending,
    pendingProject,
    read,
    readOther,
    readAll,
    readCounts,
    shown,
    shownAfterProjectMoves,
    move,
    moveToProject,
  };
});

describe("moveCard", () => {
  it.effect("shows the move before the reply and keeps it until a newer list arrives", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const reply = yield* Deferred.make<void>();
      h.server.move = Deferred.await(reply).pipe(
        Effect.as(card("a", "doing", "2026-01-02T00:00:00.000Z")),
      );
      const fiber = yield* h.move();
      expect(h.shown()).toEqual(["todo:b", "doing:c", "doing:a", "done:d"]);

      h.server.cards = [
        card("b", "todo"),
        card("c", "doing"),
        card("a", "doing", "2026-01-02T00:00:00.000Z"),
        card("d", "done"),
      ];
      yield* Deferred.succeed(reply, undefined);
      expect(Exit.isSuccess(yield* Fiber.join(fiber))).toBe(true);
      yield* h.read();
      yield* h.readCounts();
      expect(h.server.openCountCalls).toBe(2);
      expect(h.registry.get(h.pending)).toEqual([]);
      expect(h.shown()).toEqual(["todo:b", "doing:c", "doing:a", "done:d"]);
    }),
  );

  it.effect("rolls the move back when the server rejects it", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const reply = yield* Deferred.make<void>();
      h.server.move = Deferred.await(reply).pipe(
        Effect.andThen(
          Effect.fail(new ProjectBoardInvalidMoveError({ cardId: id("a"), beforeCardId: id("c") })),
        ),
      );
      const fiber = yield* h.move(id("c"));
      expect(h.shown()).toEqual(["todo:b", "doing:a", "doing:c", "done:d"]);

      yield* Deferred.succeed(reply, undefined);
      expect(Exit.isFailure(yield* Fiber.join(fiber))).toBe(true);
      expect(h.registry.get(h.pending)).toEqual([]);
      expect(h.shown()).toEqual(layout(BOARD));
    }),
  );
});

describe("moveCardToProject", () => {
  it.effect(
    "takes the card off the board at once and retires the move once the list drops it",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const reply = yield* Deferred.make<void>();
        const moved = {
          ...card("a", "todo", "2026-01-02T00:00:00.000Z"),
          projectId: OTHER_PROJECT_ID,
        } as ProjectBoardCard;
        h.server.moveToProject = Deferred.await(reply).pipe(Effect.as(moved));
        const fiber = yield* h.moveToProject();
        expect(h.shownAfterProjectMoves()).toEqual(["todo:b", "doing:c", "done:d"]);

        h.server.cards = BOARD.slice(1);
        yield* Deferred.succeed(reply, undefined);
        expect(Exit.isSuccess(yield* Fiber.join(fiber))).toBe(true);
        yield* h.read();
        yield* h.readCounts();
        expect(h.server.openCountCalls).toBe(2);
        expect(h.registry.get(h.pendingProject)).toEqual([]);
        expect(h.shownAfterProjectMoves()).toEqual(["todo:b", "doing:c", "done:d"]);
      }),
  );

  it.effect("puts the card back when the server rejects the move", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const reply = yield* Deferred.make<void>();
      h.server.moveToProject = Deferred.await(reply).pipe(
        Effect.andThen(
          Effect.fail(new ProjectBoardProjectNotFoundError({ projectId: OTHER_PROJECT_ID })),
        ),
      );
      const fiber = yield* h.moveToProject();
      expect(h.shownAfterProjectMoves()).toEqual(["todo:b", "doing:c", "done:d"]);

      yield* Deferred.succeed(reply, undefined);
      expect(Exit.isFailure(yield* Fiber.join(fiber))).toBe(true);
      expect(h.registry.get(h.pendingProject)).toEqual([]);
      expect(h.shownAfterProjectMoves()).toEqual(layout(BOARD));
    }),
  );
});

describe("allCards settling", () => {
  it.effect("settles both pending column moves and pending project moves", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const moveReply = yield* Deferred.make<void>();
      const projectMoveReply = yield* Deferred.make<void>();
      const movedColumn = card("a", "doing", "2026-01-02T00:00:00.000Z");
      const movedProject = {
        ...card("a", "doing", "2026-01-03T00:00:00.000Z"),
        projectId: OTHER_PROJECT_ID,
      } as ProjectBoardCard;
      h.server.move = Deferred.await(moveReply).pipe(Effect.as(movedColumn));
      h.server.moveToProject = Deferred.await(projectMoveReply).pipe(Effect.as(movedProject));

      const moveFiber = yield* h.move();
      yield* Deferred.succeed(moveReply, undefined);
      expect(Exit.isSuccess(yield* Fiber.join(moveFiber))).toBe(true);

      const projectFiber = yield* h.moveToProject();
      // Keep per-project list stale so only allCards settles both moves.
      h.server.allCards = [card("b", "todo"), card("c", "doing"), movedProject, card("d", "done")];
      yield* Deferred.succeed(projectMoveReply, undefined);
      expect(Exit.isSuccess(yield* Fiber.join(projectFiber))).toBe(true);
      yield* h.readAll();

      expect(h.registry.get(h.pending)).toEqual([]);
      expect(h.registry.get(h.pendingProject)).toEqual([]);
    }),
  );

  it.effect("does not retire a confirmed column move when another project's list answers", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const reply = yield* Deferred.make<void>();
      h.server.move = Deferred.await(reply).pipe(
        Effect.as(card("a", "doing", "2026-01-02T00:00:00.000Z")),
      );
      const fiber = yield* h.move();

      // Keep PROJECT_ID and allCards stale so neither retires the move yet.
      yield* Deferred.succeed(reply, undefined);
      expect(Exit.isSuccess(yield* Fiber.join(fiber))).toBe(true);
      yield* h.read();
      yield* h.readAll();
      expect(h.registry.get(h.pending)).toHaveLength(1);

      // Another project's list does not contain card "a" and must not retire it.
      h.registry.refresh(h.otherQuery);
      yield* h.readOther();
      expect(h.registry.get(h.pending)).toHaveLength(1);
    }),
  );

  it.effect(
    "retires a confirmed project move when allCards omits a deleted card and does not show it",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const reply = yield* Deferred.make<void>();
        const moved = {
          ...card("a", "todo", "2026-01-02T00:00:00.000Z"),
          projectId: OTHER_PROJECT_ID,
        } as ProjectBoardCard;
        h.server.moveToProject = Deferred.await(reply).pipe(Effect.as(moved));

        const fiber = yield* h.moveToProject();
        // Card is deleted before allCards refreshes, so allCards no longer contains card "a".
        h.server.allCards = [card("b", "todo"), card("c", "doing"), card("d", "done")];
        yield* Deferred.succeed(reply, undefined);
        expect(Exit.isSuccess(yield* Fiber.join(fiber))).toBe(true);
        yield* h.readAll();

        expect(h.registry.get(h.pendingProject)).toEqual([]);
        const shownAll = layout(
          applyProjectBoardProjectMoves(
            h.registry.get(h.allQuery).pipe(AsyncResult.getOrThrow).cards,
            h.registry.get(h.pendingProject),
            null,
          ),
        );
        expect(shownAll).toEqual(["todo:b", "doing:c", "done:d"]);
      }),
  );
});
