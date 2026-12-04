import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ProjectBoardCardId,
  ProjectBoardInvalidMoveError,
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

const card = (id: string, column: ProjectBoardColumn, updatedAt = "2026-01-01T00:00:00.000Z") =>
  ({
    id: ProjectBoardCardId.make(id),
    projectId: PROJECT_ID,
    column,
    position: 0,
    title: id,
    notes: null,
    threadId: null,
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
          { cardId: id("a"), column: "done", beforeCardId: null },
          { cardId: id("c"), column: "done", beforeCardId: id("a") },
        ]),
      ),
    ).toEqual(["todo:b", "done:d", "done:c", "done:a"]);
  });
});

const makeHarness = Effect.fn("TestProjectBoard.makeHarness")(function* () {
  const server = {
    cards: BOARD as ReadonlyArray<ProjectBoardCard>,
    openCountCalls: 0,
    move: Effect.succeed(card("a", "doing", "2026-01-02T00:00:00.000Z")) as Effect.Effect<
      ProjectBoardCard,
      ProjectBoardInvalidMoveError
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
          [WS_METHODS.projectBoardListCards]: () => Effect.sync(() => ({ cards: server.cards })),
          [WS_METHODS.projectBoardOpenCardCounts]: () =>
            Effect.sync(() => {
              server.openCountCalls += 1;
              const open = server.cards.filter(
                (item) => item.column === "todo" || item.column === "doing",
              ).length;
              return { counts: open > 0 ? [{ projectId: PROJECT_ID, count: open }] : [] };
            }),
          [WS_METHODS.projectBoardMoveCard]: () => Effect.suspend(() => server.move),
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
  const countsQuery = atoms.openCardCounts({ environmentId: ENVIRONMENT_ID, input: {} });
  const pending = atoms.pendingMoves(ENVIRONMENT_ID, PROJECT_ID);
  registry.mount(query);
  registry.mount(countsQuery);
  registry.mount(pending);
  const read = () => AtomRegistry.getResult(registry, query, { suspendOnWaiting: true });
  const readCounts = () =>
    AtomRegistry.getResult(registry, countsQuery, { suspendOnWaiting: true });
  yield* read();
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
  return { server, registry, pending, read, readCounts, shown, move };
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
