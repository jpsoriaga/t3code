import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectBoardCardId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type ProjectBoardCard,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ProjectBoardCards from "../persistence/ProjectBoardCards.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ProjectBoard from "./ProjectBoard.ts";
import * as ProjectBoardFactory from "./ProjectBoardFactory.ts";
import * as ProjectService from "./ProjectService.ts";

const PROJECT = ProjectId.make("project-a");
const MODEL = { instanceId: ProviderInstanceId.make("replay"), model: "replay-model" };

/** What the fakes saw and how they answer; reset per test. */
const world = {
  launches: [] as Array<ThreadLaunch.ThreadLaunchInput>,
  branchChecks: [] as Array<string>,
  takenBranches: new Set<string>(),
  launchGate: null as Deferred.Deferred<void> | null,
  launchFails: false,
  defaultModel: MODEL as typeof MODEL | null,
  shells: new Map<ThreadId, Partial<OrchestrationV2ThreadShell>>(),
};

const reset = () => {
  world.launches = [];
  world.branchChecks = [];
  world.takenBranches = new Set();
  world.launchGate = null;
  world.launchFails = false;
  world.defaultModel = MODEL;
  world.shells = new Map();
};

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
          Effect.succeedSome({ projectId, title: "T3" } as ProjectStore.ProjectRow),
        list: () =>
          Effect.succeed([{ projectId: PROJECT, title: "T3" } as ProjectStore.ProjectRow]),
      }),
    ),
  ),
);

const dependencies = Layer.mergeAll(
  Layer.mock(ThreadManagement.ThreadManagementService)({}),
  Layer.mock(ProjectionStore.ProjectionStoreV2)({
    getThreadShell: (threadId) => {
      const shell = world.shells.get(threadId);
      return Effect.succeed(
        shell === undefined
          ? null
          : ({
              id: threadId,
              projectId: PROJECT,
              status: "idle",
              activeRunId: null,
              pendingRuntimeRequest: null,
              latestRunCompletedAt: null,
              ...shell,
            } as OrchestrationV2ThreadShell),
      );
    },
  }),
  Layer.mock(ThreadLaunch.ThreadLaunchService)({
    isNonGitProject: () => Effect.succeed(false),
    checkWorktreeBase: (input) =>
      Effect.suspend(() => {
        const strategy = input.workspaceStrategy;
        const branch = strategy.type === "worktree" ? (strategy.branch ?? "") : "";
        world.branchChecks.push(branch);
        return world.takenBranches.has(branch)
          ? Effect.fail(
              new ThreadLaunch.ThreadLaunchBranchExistsError({
                projectId: PROJECT,
                projectTitle: "T3",
                branch,
              }),
            )
          : Effect.void;
      }),
    launch: (input) =>
      Effect.gen(function* () {
        world.launches.push(input);
        if (world.launchGate !== null) yield* Deferred.await(world.launchGate);
        if (world.launchFails) {
          return yield* new ThreadLaunch.ThreadLaunchError({
            operation: "create-thread",
            commandId: input.commandId,
            projectId: input.projectId,
            cause: new Error("provider is disabled"),
          });
        }
        return { threadId: input.threadId! } as ThreadLaunch.ThreadLaunchResult;
      }),
  }),
  Layer.mock(ProjectService.ProjectService)({
    getById: (projectId) =>
      Effect.succeedSome({ id: projectId, title: "T3", workspaceRoot: "/repo" } as never),
  }),
  Layer.mock(ServerSettings.ServerSettingsService)({
    getSettings: Effect.sync(() => ({
      ...DEFAULT_SERVER_SETTINGS,
      defaultModelSelection: world.defaultModel,
    })),
  }),
  Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
  Layer.mock(GitVcsDriver.GitVcsDriver)({ readCurrentBranch: () => Effect.succeed("main") }),
  Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
    latestApplicationSequence: Effect.succeed(0),
    streamApplicationEvents: () => Stream.never,
  }),
);

/** One server run: a fresh board service and factory over the shared database. */
const serverRun = ProjectBoardFactory.layer.pipe(
  Layer.provideMerge(boardLayer),
  Layer.provide(dependencies),
);

const layer = serverRun.pipe(Layer.provide(SqlitePersistence.layerMemory));

const startedCard = Effect.gen(function* () {
  const board = yield* ProjectBoard.ProjectBoard;
  const card = yield* board.createCard({
    projectId: PROJECT,
    column: "todo",
    title: "Fix login",
    notes: "Use the new API",
  });
  return yield* board.startCard({ cardId: card.id });
});

const findCard = (cardId: ProjectBoardCardId) =>
  ProjectBoard.ProjectBoard.pipe(
    Effect.flatMap((board) => board.listAllCards()),
    Effect.map(({ cards }) => cards.find((card) => card.id === cardId)!),
  );

const reconcileAndSettle = Effect.gen(function* () {
  const factory = yield* ProjectBoardFactory.ProjectBoardFactory;
  yield* factory.reconcile;
  yield* factory.awaitLaunches;
});

describe("ProjectBoardFactory launches", () => {
  it.effect("creates a worktree branch named after the card and a thread in it, once", () =>
    Effect.gen(function* () {
      reset();
      const started = yield* startedCard;
      yield* reconcileAndSettle;
      yield* reconcileAndSettle;

      expect(world.launches).toHaveLength(1);
      const launch = world.launches[0]!;
      expect(launch).toMatchObject({
        commandId: `project-board:launch:${started.threadId}`,
        threadId: started.threadId,
        projectId: PROJECT,
        title: "T3-1: Fix login",
        modelSelection: MODEL,
        interactionMode: "default",
        workspaceStrategy: {
          type: "worktree",
          baseRef: "main",
          branch: "t3-1",
          startFromOrigin: false,
        },
        createdBy: "user",
        creationSource: "server",
      });
      expect(launch.initialMessage?.text).toBe("Fix login\n\nUse the new API");

      expect(yield* findCard(started.id)).toMatchObject({
        threadId: started.threadId,
        branch: "t3-1",
        baseBranch: "main",
        launchState: null,
        launchError: null,
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("never launches twice while a launch is still running", () =>
    Effect.gen(function* () {
      reset();
      world.launchGate = yield* Deferred.make<void>();
      const started = yield* startedCard;
      const factory = yield* ProjectBoardFactory.ProjectBoardFactory;
      yield* factory.reconcile;
      yield* factory.reconcile;
      yield* ProjectBoard.ProjectBoard.pipe(
        Effect.flatMap((board) => board.startCard({ cardId: started.id })),
      );
      yield* factory.reconcile;
      yield* Deferred.succeed(world.launchGate, undefined);
      yield* factory.awaitLaunches;

      // Later reconciles skip a card whose launch is under way, so nothing is chosen twice.
      expect(world.branchChecks).toEqual(["t3-1"]);
      expect(world.launches).toHaveLength(1);
      expect((yield* findCard(started.id)).launchState).toBeNull();
    }).pipe(Effect.provide(layer)),
  );

  it.effect("resumes a launch a restart interrupted, with the same ids and branch", () =>
    Effect.gen(function* () {
      reset();
      // First server run: the branch is chosen, then the server stops before the launch ends.
      const firstRun = yield* Layer.build(serverRun);
      world.launchGate = yield* Deferred.make<void>();
      const started = yield* Effect.provide(
        Effect.gen(function* () {
          const card = yield* startedCard;
          yield* (yield* ProjectBoardFactory.ProjectBoardFactory).reconcile;
          return card;
        }),
        firstRun,
      );
      yield* Effect.yieldNow;
      expect(world.launches).toHaveLength(1);

      // Second server run over the same database.
      world.launchGate = null;
      world.branchChecks = [];
      world.takenBranches.add("t3-1");
      const secondRun = yield* Layer.build(serverRun);
      yield* Effect.provide(reconcileAndSettle, secondRun);

      expect(world.launches).toHaveLength(2);
      expect(world.launches[1]!.commandId).toBe(world.launches[0]!.commandId);
      expect(world.launches[1]!.threadId).toBe(started.threadId);
      expect(world.launches[1]!.workspaceStrategy).toMatchObject({ branch: "t3-1" });
      expect(world.branchChecks).toEqual([]);
      expect(yield* Effect.provide(findCard(started.id), secondRun)).toMatchObject({
        launchState: null,
        branch: "t3-1",
      });
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("picks the next free branch name when the card's is taken", () =>
    Effect.gen(function* () {
      reset();
      world.takenBranches.add("t3-1");
      world.takenBranches.add("t3-1-2");
      const started = yield* startedCard;
      yield* reconcileAndSettle;
      expect(world.branchChecks).toEqual(["t3-1", "t3-1-2", "t3-1-3"]);
      expect((yield* findCard(started.id)).branch).toBe("t3-1-3");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("marks the card failed when the project has no default model", () =>
    Effect.gen(function* () {
      reset();
      world.defaultModel = null;
      const started = yield* startedCard;
      yield* reconcileAndSettle;
      expect(world.launches).toHaveLength(0);
      expect(yield* findCard(started.id)).toMatchObject({
        launchState: "failed",
        launchError: "Choose a default model for this project before starting cards.",
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("marks the card failed when the launch fails, and retries with the same ids", () =>
    Effect.gen(function* () {
      reset();
      world.launchFails = true;
      const started = yield* startedCard;
      yield* reconcileAndSettle;
      expect((yield* findCard(started.id)).launchState).toBe("failed");

      world.launchFails = false;
      yield* ProjectBoard.ProjectBoard.pipe(
        Effect.flatMap((board) => board.startCard({ cardId: started.id })),
      );
      yield* reconcileAndSettle;
      expect(world.launches).toHaveLength(2);
      expect(world.launches[1]!.commandId).toBe(world.launches[0]!.commandId);
      expect((yield* findCard(started.id)).launchState).toBeNull();
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProjectBoardFactory auto-review", () => {
  const finishedAt = (card: ProjectBoardCard, seconds: number) =>
    DateTime.add(DateTime.makeUnsafe(card.buildingSince!), { seconds });

  const launchedCard = Effect.gen(function* () {
    const started = yield* startedCard;
    yield* reconcileAndSettle;
    return yield* findCard(started.id);
  });

  it.effect("moves a card whose agent finished to the bottom of Review", () =>
    Effect.gen(function* () {
      reset();
      const card = yield* launchedCard;
      world.shells.set(card.threadId!, {
        status: "completed",
        latestRunCompletedAt: finishedAt(card, 30),
      });
      yield* reconcileAndSettle;
      expect((yield* findCard(card.id)).column).toBe("review");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps running, waiting, failed and stale cards in Building", () =>
    Effect.gen(function* () {
      reset();
      const card = yield* launchedCard;
      const cases: ReadonlyArray<Partial<OrchestrationV2ThreadShell>> = [
        { status: "running", activeRunId: "run-1" as never },
        {
          status: "completed",
          latestRunCompletedAt: finishedAt(card, 30),
          pendingRuntimeRequest: { kind: "approval", blocking: true } as never,
        },
        {
          status: "completed",
          latestRunCompletedAt: finishedAt(card, 30),
          pendingRuntimeRequest: { kind: "user_input", blocking: false } as never,
        },
        { status: "waiting", latestRunCompletedAt: finishedAt(card, 30) },
        { status: "failed", latestRunCompletedAt: finishedAt(card, 30) },
        { status: "interrupted", latestRunCompletedAt: finishedAt(card, 30) },
        { status: "cancelled", latestRunCompletedAt: finishedAt(card, 30) },
        { status: "completed", latestRunCompletedAt: finishedAt(card, -30) },
      ];
      for (const shell of cases) {
        world.shells.set(card.threadId!, shell);
        yield* reconcileAndSettle;
        expect((yield* findCard(card.id)).column).toBe("building");
      }
    }).pipe(Effect.provide(layer)),
  );

  it.effect("moves cards whose run finished while the server was down, at the next start", () =>
    Effect.gen(function* () {
      reset();
      const firstRun = yield* Layer.build(serverRun);
      const card = yield* Effect.provide(launchedCard, firstRun);
      yield* TestClock.adjust("1 minute");
      world.shells.set(card.threadId!, {
        status: "completed",
        latestRunCompletedAt: finishedAt(card, 30),
      });
      const secondRun = yield* Layer.build(serverRun);
      yield* Effect.provide(reconcileAndSettle, secondRun);
      expect((yield* Effect.provide(findCard(card.id), secondRun)).column).toBe("review");
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("ProjectBoardFactory queue scheduler", () => {
  it.effect(
    "starts queued cards in order up to the concurrency limit across repeated reconciles",
    () =>
      Effect.gen(function* () {
        reset();
        const board = yield* ProjectBoard.ProjectBoard;
        yield* board.setConcurrencyLimit({ projectId: PROJECT, limit: 2 });
        const c1 = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "One" });
        const c2 = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "Two" });
        const c3 = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "Three" });

        yield* board.queueCards({ projectId: PROJECT, cardIds: [c1.id, c2.id, c3.id] });
        yield* reconcileAndSettle;
        // Repeated reconciles must never exceed the concurrency limit.
        yield* reconcileAndSettle;
        yield* reconcileAndSettle;

        expect((yield* findCard(c1.id)).column).toBe("building");
        expect((yield* findCard(c1.id)).queueOrder).toBeNull();
        expect((yield* findCard(c2.id)).column).toBe("building");
        expect((yield* findCard(c3.id)).column).toBe("todo");
        expect((yield* findCard(c3.id)).queueOrder).toBe(3);
        expect(world.launches).toHaveLength(2);

        // Moving c1 out of Building frees a slot for c3.
        yield* board.moveCard({ cardId: c1.id, column: "review", beforeCardId: null });
        yield* reconcileAndSettle;
        expect((yield* findCard(c3.id)).column).toBe("building");
        expect((yield* findCard(c3.id)).queueOrder).toBeNull();
        expect(world.launches).toHaveLength(3);
      }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps a blocked queued card waiting until its blocker moves to Done", () =>
    Effect.gen(function* () {
      reset();
      const board = yield* ProjectBoard.ProjectBoard;
      yield* board.setConcurrencyLimit({ projectId: PROJECT, limit: 3 });
      const blocker = yield* board.createCard({
        projectId: PROJECT,
        column: "todo",
        title: "Blocker",
      });
      const dependent = yield* board.createCard({
        projectId: PROJECT,
        column: "todo",
        title: "Dependent",
      });
      yield* board.updateCard({ cardId: dependent.id, blockedBy: [blocker.id] });
      yield* board.queueCards({ projectId: PROJECT, cardIds: [dependent.id] });

      yield* reconcileAndSettle;
      expect((yield* findCard(dependent.id)).column).toBe("todo");
      expect((yield* findCard(dependent.id)).queueOrder).toBe(1);
      expect(world.launches).toHaveLength(0);

      // Moving blocker to Done unblocks dependent, and reconcile starts it.
      yield* board.moveCard({ cardId: blocker.id, column: "done", beforeCardId: null });
      yield* reconcileAndSettle;
      expect((yield* findCard(dependent.id)).column).toBe("building");
      expect((yield* findCard(dependent.id)).queueOrder).toBeNull();
      expect(world.launches).toHaveLength(1);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("persists the queue across a server restart", () =>
    Effect.gen(function* () {
      reset();
      const firstRun = yield* Layer.build(serverRun);
      const { c1, c2 } = yield* Effect.provide(
        Effect.gen(function* () {
          const board = yield* ProjectBoard.ProjectBoard;
          yield* board.setConcurrencyLimit({ projectId: PROJECT, limit: 1 });
          const first = yield* board.createCard({
            projectId: PROJECT,
            column: "todo",
            title: "First",
          });
          const second = yield* board.createCard({
            projectId: PROJECT,
            column: "todo",
            title: "Second",
          });
          yield* board.queueCards({ projectId: PROJECT, cardIds: [first.id, second.id] });
          yield* reconcileAndSettle;
          return { c1: first, c2: second };
        }),
        firstRun,
      );
      expect(world.launches).toHaveLength(1);

      // Restart with a fresh ProjectBoard + ProjectBoardFactory layer over the same DB.
      const secondRun = yield* Layer.build(serverRun);
      yield* Effect.provide(
        Effect.gen(function* () {
          const board = yield* ProjectBoard.ProjectBoard;
          // c2 is still queued and waiting because c1 occupies the 1 slot.
          yield* reconcileAndSettle;
          expect((yield* findCard(c2.id)).column).toBe("todo");
          expect((yield* findCard(c2.id)).queueOrder).toBe(2);

          // Freeing c1 lets the restarted scheduler pick up c2.
          yield* board.moveCard({ cardId: c1.id, column: "done", beforeCardId: null });
          yield* reconcileAndSettle;
          expect((yield* findCard(c2.id)).column).toBe("building");
          expect((yield* findCard(c2.id)).queueOrder).toBeNull();
        }),
        secondRun,
      );
      expect(world.launches).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "queues a manual Start or a drag to Building at the limit instead of exceeding it",
    () =>
      Effect.gen(function* () {
        reset();
        const board = yield* ProjectBoard.ProjectBoard;
        yield* board.setConcurrencyLimit({ projectId: PROJECT, limit: 1 });
        const first = yield* startedCard;
        yield* reconcileAndSettle;
        const second = yield* board.createCard({
          projectId: PROJECT,
          column: "todo",
          title: "Two",
        });
        const third = yield* board.createCard({
          projectId: PROJECT,
          column: "todo",
          title: "Three",
        });

        const queued = yield* board.startCard({ cardId: second.id });
        expect(queued).toMatchObject({ column: "todo", threadId: null, queueOrder: 1 });
        const dragged = yield* board.moveCard({
          cardId: third.id,
          column: "building",
          beforeCardId: null,
        });
        expect(dragged).toMatchObject({ column: "todo", threadId: null, queueOrder: 2 });
        yield* reconcileAndSettle;
        expect(world.launches).toHaveLength(1);

        yield* board.moveCard({ cardId: first.id, column: "review", beforeCardId: null });
        yield* reconcileAndSettle;
        expect(yield* findCard(second.id)).toMatchObject({ column: "building", queueOrder: null });
        expect((yield* findCard(third.id)).column).toBe("todo");
        expect(world.launches).toHaveLength(2);
      }).pipe(Effect.provide(layer)),
  );

  it.effect("frees a failed card's slot at once, and re-queues its retry when full", () =>
    Effect.gen(function* () {
      reset();
      const board = yield* ProjectBoard.ProjectBoard;
      yield* board.setConcurrencyLimit({ projectId: PROJECT, limit: 1 });
      world.launchFails = true;
      const failed = yield* startedCard;
      yield* reconcileAndSettle;
      expect((yield* findCard(failed.id)).launchState).toBe("failed");

      world.launchFails = false;
      const other = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "Two" });
      const started = yield* board.startCard({ cardId: other.id });
      expect(started).toMatchObject({ column: "building", queueOrder: null });
      yield* reconcileAndSettle;

      const retried = yield* board.retryCard({ cardId: failed.id });
      expect(retried).toMatchObject({ column: "building", launchState: "failed", queueOrder: 1 });
      yield* reconcileAndSettle;
      expect(world.launches).toHaveLength(2);

      yield* board.moveCard({ cardId: other.id, column: "done", beforeCardId: null });
      yield* reconcileAndSettle;
      expect(yield* findCard(failed.id)).toMatchObject({ launchState: null, queueOrder: null });
      expect(world.launches).toHaveLength(3);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("does not count a card whose agent's run failed", () =>
    Effect.gen(function* () {
      reset();
      const board = yield* ProjectBoard.ProjectBoard;
      yield* board.setConcurrencyLimit({ projectId: PROJECT, limit: 1 });
      const first = yield* startedCard;
      yield* reconcileAndSettle;
      world.shells.set(first.threadId!, { status: "failed" });

      const other = yield* board.createCard({ projectId: PROJECT, column: "todo", title: "Two" });
      expect(yield* board.startCard({ cardId: other.id })).toMatchObject({
        column: "building",
        queueOrder: null,
      });
    }).pipe(Effect.provide(layer)),
  );
});
