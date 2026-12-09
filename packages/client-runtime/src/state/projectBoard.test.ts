import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  defaultProjectBoardCardPrefix,
  EnvironmentId,
  formatProjectBoardCardRef,
  openProjectBoardBlockers,
  projectBoardBlockersCreateCycle,
  ProjectBoardCardId,
  ProjectBoardCardNotFoundError,
  ProjectBoardChecklistItemId,
  ProjectBoardInvalidMoveError,
  ProjectBoardMilestoneId,
  ProjectBoardProjectNotFoundError,
  ProjectBoardCardBlockedError,
  ProjectId,
  ThreadId,
  type AuthSessionState,
  type ProjectBoardCard,
  type ProjectBoardColumn,
  type ProjectBoardMilestone,
  WS_METHODS,
} from "@t3tools/contracts";
import { vi } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity";

import { AVAILABLE_CONNECTION_STATE, BearerConnectionTarget } from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  applyProjectBoardArchiveEdits,
  applyProjectBoardChecklistEdits,
  applyProjectBoardMoves,
  applyProjectBoardProjectMoves,
  createProjectBoardEnvironmentAtoms,
  formatProjectBoardMarkdown,
  isProjectBoardCardArchived,
  parseMarkdownChecklist,
  parseProjectBoardQuickAdd,
  isProjectBoardCardReadyToReview,
  placeProjectBoardCard,
  projectBoardCardMatchesSearch,
  projectBoardCardThreadPrompt,
  projectBoardNotesPreview,
  stripMarkdown,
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
    refPrefix: "T3",
    refNumber: 1,
    column,
    position: 0,
    title: id,
    notes: null,
    prompt: null,
    threadId: null,
    threadLinkedAt: null,
    reviewedAt: null,
    priority: "none",
    labels: [],
    checklist: [],
    milestoneId: null,
    blockedBy: [],
    branch: null,
    baseBranch: null,
    launchState: null,
    launchError: null,
    buildingSince: null,
    mergeConflictAt: null,
    queueOrder: null,
    doneAt: null,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt,
  }) as ProjectBoardCard;

const BOARD = [card("a", "todo"), card("b", "todo"), card("c", "building"), card("d", "done")];
const layout = (cards: ReadonlyArray<ProjectBoardCard>) =>
  cards.map((item) => `${item.column}:${item.id}`);
const id = ProjectBoardCardId.make;

describe("placeProjectBoardCard", () => {
  it("places a card above an anchor, at a column's end, or into an empty column", () => {
    expect(
      layout(
        placeProjectBoardCard(BOARD, { cardId: id("d"), column: "todo", beforeCardId: id("b") }),
      ),
    ).toEqual(["todo:a", "todo:d", "todo:b", "building:c"]);
    expect(
      layout(placeProjectBoardCard(BOARD, { cardId: id("a"), column: "todo", beforeCardId: null })),
    ).toEqual(["todo:b", "todo:a", "building:c", "done:d"]);
    expect(
      layout(
        placeProjectBoardCard(BOARD, { cardId: id("a"), column: "building", beforeCardId: null }),
      ),
    ).toEqual(["todo:b", "building:c", "building:a", "done:d"]);
    const noBuilding = BOARD.filter((item) => item.column !== "building");
    expect(
      layout(
        placeProjectBoardCard(noBuilding, {
          cardId: id("d"),
          column: "building",
          beforeCardId: null,
        }),
      ),
    ).toEqual(["todo:a", "todo:b", "building:d"]);
  });

  it("falls back to the column's end for an anchor elsewhere, and ignores unknown cards", () => {
    expect(
      layout(
        placeProjectBoardCard(BOARD, {
          cardId: id("a"),
          column: "building",
          beforeCardId: id("d"),
        }),
      ),
    ).toEqual(["todo:b", "building:c", "building:a", "done:d"]);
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
  const changes = yield* Queue.unbounded<{ readonly revision: number }>();
  const server = {
    cards: BOARD as ReadonlyArray<ProjectBoardCard>,
    otherCards: [] as ReadonlyArray<ProjectBoardCard>,
    allCards: BOARD as ReadonlyArray<ProjectBoardCard>,
    openCountCalls: 0,
    move: Effect.succeed(card("a", "building", "2026-01-02T00:00:00.000Z")) as Effect.Effect<
      ProjectBoardCard,
      ProjectBoardInvalidMoveError
    >,
    moveToProject: Effect.never as Effect.Effect<
      ProjectBoardCard,
      ProjectBoardProjectNotFoundError
    >,
    startCard: Effect.never as Effect.Effect<ProjectBoardCard, ProjectBoardCardBlockedError>,
    diffStats: Effect.succeed(null) as Effect.Effect<
      {
        readonly filesChanged: number;
        readonly additions: number;
        readonly deletions: number;
      } | null,
      ProjectBoardCardNotFoundError
    >,
    mergeCard: Effect.succeed({ status: "merged" as const }) as Effect.Effect<
      { readonly status: "merged" } | { readonly status: "conflict" },
      ProjectBoardCardNotFoundError
    >,
    removeCardWorktree: Effect.void as Effect.Effect<void, ProjectBoardCardNotFoundError>,
    sendBackCard: Effect.never as Effect.Effect<ProjectBoardCard, ProjectBoardCardNotFoundError>,
    retryCard: Effect.never as Effect.Effect<ProjectBoardCard, ProjectBoardCardNotFoundError>,
    queueCards: Effect.succeed({ cards: BOARD }) as Effect.Effect<
      { readonly cards: ReadonlyArray<ProjectBoardCard> },
      ProjectBoardProjectNotFoundError
    >,
    unqueueCard: Effect.never as Effect.Effect<ProjectBoardCard, ProjectBoardCardNotFoundError>,
    setConcurrencyLimit: Effect.succeed({
      projectId: PROJECT_ID,
      cardPrefix: "T3",
      concurrencyLimit: 3,
      milestones: [],
    }) as Effect.Effect<
      {
        readonly projectId: ProjectId;
        readonly cardPrefix: string;
        readonly concurrencyLimit: number;
        readonly milestones: ReadonlyArray<ProjectBoardMilestone>;
      },
      ProjectBoardProjectNotFoundError
    >,
    listCalls: 0,
    onList: (): void => undefined,
    editChecklist: Effect.never as Effect.Effect<ProjectBoardCard, ProjectBoardCardNotFoundError>,
    setArchived: Effect.never as Effect.Effect<ProjectBoardCard, ProjectBoardCardNotFoundError>,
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
            Effect.sync(() => {
              if (input.projectId === PROJECT_ID) {
                server.listCalls += 1;
                server.onList();
              }
              return {
                cards: input.projectId === OTHER_PROJECT_ID ? server.otherCards : server.cards,
              };
            }),
          [WS_METHODS.projectBoardSubscribeChanges]: () => Stream.fromQueue(changes),
          [WS_METHODS.projectBoardListAllCards]: () =>
            Effect.sync(() => ({ cards: server.allCards })),
          [WS_METHODS.projectBoardOpenCardCounts]: () =>
            Effect.sync(() => {
              server.openCountCalls += 1;
              const open = server.cards.filter(
                (item) => item.column === "todo" || item.column === "building",
              ).length;
              return { counts: open > 0 ? [{ projectId: PROJECT_ID, count: open }] : [] };
            }),
          [WS_METHODS.projectBoardMoveCard]: () => Effect.suspend(() => server.move),
          [WS_METHODS.projectBoardMoveCardToProject]: () =>
            Effect.suspend(() => server.moveToProject),
          [WS_METHODS.projectBoardStartCard]: () => Effect.suspend(() => server.startCard),
          [WS_METHODS.projectBoardGetCardDiffStats]: () => Effect.suspend(() => server.diffStats),
          [WS_METHODS.projectBoardMergeCard]: () => Effect.suspend(() => server.mergeCard),
          [WS_METHODS.projectBoardRemoveCardWorktree]: () =>
            Effect.suspend(() => server.removeCardWorktree),
          [WS_METHODS.projectBoardSendBackCard]: () => Effect.suspend(() => server.sendBackCard),
          [WS_METHODS.projectBoardRetryCard]: () => Effect.suspend(() => server.retryCard),
          [WS_METHODS.projectBoardQueueCards]: () => Effect.suspend(() => server.queueCards),
          [WS_METHODS.projectBoardUnqueueCard]: () => Effect.suspend(() => server.unqueueCard),
          [WS_METHODS.projectBoardSetConcurrencyLimit]: () =>
            Effect.suspend(() => server.setConcurrencyLimit),
          [WS_METHODS.projectBoardEditChecklist]: () => Effect.suspend(() => server.editChecklist),
          [WS_METHODS.projectBoardSetArchived]: () => Effect.suspend(() => server.setArchived),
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
  const pendingChecklist = atoms.pendingChecklistEdits(ENVIRONMENT_ID);
  const pendingArchive = atoms.pendingArchiveEdits(ENVIRONMENT_ID);
  registry.mount(pendingChecklist);
  registry.mount(pendingArchive);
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
        input: { projectId: PROJECT_ID, cardId: id("a"), column: "building", beforeCardId },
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
  const startCard = () =>
    atoms.startCard
      .run(registry, {
        environmentId: ENVIRONMENT_ID,
        input: { projectId: PROJECT_ID, cardId: id("a"), card: BOARD[0]! },
      })
      .pipe(Effect.exit, Effect.forkChild({ startImmediately: true }));
  const checklistShown = () =>
    applyProjectBoardChecklistEdits(
      registry.get(query).pipe(AsyncResult.getOrThrow).cards,
      registry.get(pendingChecklist),
    )[0]!.checklist;
  const tick = (done: boolean) =>
    atoms.editChecklist
      .run(registry, {
        environmentId: ENVIRONMENT_ID,
        input: {
          projectId: PROJECT_ID,
          cardId: id("a"),
          edit: { _tag: "update", itemId: ProjectBoardChecklistItemId.make("step"), done },
        },
      })
      .pipe(Effect.exit, Effect.forkChild({ startImmediately: true }));
  const archiveShown = (cardIdToRead: ProjectBoardCardId) =>
    applyProjectBoardArchiveEdits(
      registry.get(query).pipe(AsyncResult.getOrThrow).cards,
      registry.get(pendingArchive),
    ).find((item) => item.id === cardIdToRead)!;
  const setArchived = (cardIdToEdit: ProjectBoardCardId, archived: boolean) =>
    atoms.setArchived
      .run(registry, {
        environmentId: ENVIRONMENT_ID,
        input: { projectId: PROJECT_ID, cardId: cardIdToEdit, archived },
      })
      .pipe(Effect.exit, Effect.forkChild({ startImmediately: true }));
  return {
    atoms,
    server,
    registry,
    pendingChecklist,
    pendingArchive,
    checklistShown,
    archiveShown,
    tick,
    setArchived,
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
    startCard,
    changes,
  };
});

const THREAD_ID = ThreadId.make("thread-1");

describe("startCard", () => {
  it.effect("shows the card at the bottom of Building before the reply", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const reply = yield* Deferred.make<void>();
      h.server.startCard = Deferred.await(reply).pipe(
        Effect.as({ ...card("a", "building", "2026-01-02T00:00:00.000Z"), threadId: THREAD_ID }),
      );
      const fiber = yield* h.startCard();
      expect(h.shown()).toEqual(["todo:b", "building:c", "building:a", "done:d"]);

      yield* Deferred.succeed(reply, undefined);
      expect(Exit.isSuccess(yield* Fiber.join(fiber))).toBe(true);
      expect(h.registry.get(h.pending)).toEqual([
        expect.objectContaining({ cardId: id("a"), confirmedAt: "2026-01-02T00:00:00.000Z" }),
      ]);
    }),
  );

  it.effect("puts the card back when the server refuses to start it", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const reply = yield* Deferred.make<void>();
      h.server.startCard = Deferred.await(reply).pipe(
        Effect.andThen(
          Effect.fail(new ProjectBoardCardBlockedError({ cardId: id("a"), blockerCardIds: [] })),
        ),
      );
      const fiber = yield* h.startCard();
      expect(h.shown()).toEqual(["todo:b", "building:c", "building:a", "done:d"]);

      yield* Deferred.succeed(reply, undefined);
      expect(Exit.isFailure(yield* Fiber.join(fiber))).toBe(true);
      expect(h.registry.get(h.pending)).toEqual([]);
      expect(h.shown()).toEqual(layout(BOARD));
    }),
  );
});

describe("subscribeChanges", () => {
  it.effect("refetches an open board when the server says a board changed", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* Queue.offer(h.changes, { revision: 0 });
      yield* h.read();
      const refetched = yield* Deferred.make<void>();
      h.server.onList = () => Deferred.doneUnsafe(refetched, Exit.void);
      h.server.cards = [card("a", "review", "2026-01-03T00:00:00.000Z"), ...BOARD.slice(1)];
      yield* Queue.offer(h.changes, { revision: 1 });
      yield* Deferred.await(refetched);
      // The refetch answers on the next turn; reading waits for it.
      yield* Effect.yieldNow;
      yield* h.read();
      expect(h.shown()).toContain("review:a");
    }),
  );
});

describe("editChecklist", () => {
  const step = { id: ProjectBoardChecklistItemId.make("step"), text: "Step", done: false };
  const withStep = (updatedAt?: string, done = false) =>
    ({ ...card("a", "todo", updatedAt), checklist: [{ ...step, done }] }) as ProjectBoardCard;

  it.effect("shows a tick before the reply and keeps it until a newer list arrives", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      h.server.cards = [withStep(), ...BOARD.slice(1)];
      h.registry.refresh(h.query);
      yield* h.read();
      const reply = yield* Deferred.make<void>();
      h.server.editChecklist = Deferred.await(reply).pipe(
        Effect.as(withStep("2026-01-02T00:00:00.000Z", true)),
      );
      const fiber = yield* h.tick(true);
      expect(h.checklistShown()).toEqual([{ ...step, done: true }]);

      yield* Deferred.succeed(reply, undefined);
      expect(Exit.isSuccess(yield* Fiber.join(fiber))).toBe(true);
      expect(h.registry.get(h.pendingChecklist)).toEqual([
        expect.objectContaining({ confirmedAt: "2026-01-02T00:00:00.000Z" }),
      ]);
      expect(h.checklistShown()).toEqual([{ ...step, done: true }]);

      h.server.cards = [withStep("2026-01-02T00:00:00.000Z", true), ...BOARD.slice(1)];
      h.registry.refresh(h.query);
      yield* h.read();
      expect(h.registry.get(h.pendingChecklist)).toEqual([]);
      expect(h.checklistShown()).toEqual([{ ...step, done: true }]);
    }),
  );

  it.effect("unticks the item again when the server rejects the edit", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      h.server.cards = [withStep(), ...BOARD.slice(1)];
      h.registry.refresh(h.query);
      yield* h.read();
      const reply = yield* Deferred.make<void>();
      h.server.editChecklist = Deferred.await(reply).pipe(
        Effect.andThen(Effect.fail(new ProjectBoardCardNotFoundError({ cardId: id("a") }))),
      );
      const fiber = yield* h.tick(true);
      expect(h.checklistShown()).toEqual([{ ...step, done: true }]);

      yield* Deferred.succeed(reply, undefined);
      expect(Exit.isFailure(yield* Fiber.join(fiber))).toBe(true);
      expect(h.registry.get(h.pendingChecklist)).toEqual([]);
      expect(h.checklistShown()).toEqual([step]);
    }),
  );
});

describe("parseMarkdownChecklist", () => {
  it("reads open and done task-list lines, skipping everything else", () => {
    expect(
      parseMarkdownChecklist(
        ["## Plan", "- [ ] Write the test", "  * [x] Reproduce", "1. [X] Ship it", "plain"].join(
          "\r\n",
        ),
      ),
    ).toEqual([
      { text: "Write the test", done: false },
      { text: "Reproduce", done: true },
      { text: "Ship it", done: true },
    ]);
  });

  it("returns null for text without task-list lines or with empty items", () => {
    expect(parseMarkdownChecklist("Just a sentence")).toBeNull();
    expect(parseMarkdownChecklist("- plain bullet\n- [ ]   ")).toBeNull();
  });
});

describe("isProjectBoardCardReadyToReview", () => {
  const linked = {
    threadId: THREAD_ID,
    threadLinkedAt: "2026-01-01T10:00:00.000Z",
    reviewedAt: null as string | null,
  };
  const finished = (latestRunCompletedAt: string | null, running = false) => ({
    latestRunCompletedAt,
    running,
  });

  it("flags a turn that completed after the link while the thread is idle", () => {
    expect(isProjectBoardCardReadyToReview(linked, finished("2026-01-01T11:00:00.000Z"))).toBe(
      true,
    );
    expect(isProjectBoardCardReadyToReview(linked, finished("2026-01-01T09:00:00.000Z"))).toBe(
      false,
    );
    expect(
      isProjectBoardCardReadyToReview(linked, finished("2026-01-01T11:00:00.000Z", true)),
    ).toBe(false);
    expect(isProjectBoardCardReadyToReview(linked, finished(null))).toBe(false);
    expect(isProjectBoardCardReadyToReview(linked, null)).toBe(false);
  });

  it("measures from the last review once there is one", () => {
    const reviewed = { ...linked, reviewedAt: "2026-01-01T12:00:00.000Z" };
    expect(isProjectBoardCardReadyToReview(reviewed, finished("2026-01-01T11:00:00.000Z"))).toBe(
      false,
    );
    expect(isProjectBoardCardReadyToReview(reviewed, finished("2026-01-01T13:00:00.000Z"))).toBe(
      true,
    );
  });
});

describe("projectBoardCardThreadPrompt", () => {
  const item = (text: string, done: boolean) => ({
    id: ProjectBoardChecklistItemId.make(text),
    text,
    done,
  });
  it("prefers the prompt, else the title, notes and unchecked checklist items", () => {
    expect(
      projectBoardCardThreadPrompt({ title: "T", notes: "N", prompt: "P", checklist: [] }),
    ).toBe("P");
    expect(
      projectBoardCardThreadPrompt({ title: "T", notes: "N", prompt: "  ", checklist: [] }),
    ).toBe("T\n\nN");
    expect(
      projectBoardCardThreadPrompt({ title: "T", notes: null, prompt: null, checklist: [] }),
    ).toBe("T");
    expect(
      projectBoardCardThreadPrompt({
        title: "T",
        notes: null,
        prompt: null,
        checklist: [item("a", false), item("b", true), item("c", false)],
      }),
    ).toBe("T\n\n- [ ] a\n- [ ] c");
  });
});

describe("parseProjectBoardQuickAdd", () => {
  it("extracts #labels and priority tokens and collapses title whitespace", () => {
    expect(parseProjectBoardQuickAdd("  Fix   login #Bug !low #ui #bug !HIGH  ")).toEqual({
      title: "Fix login",
      labels: ["Bug", "ui"],
      priority: "high",
    });
    expect(parseProjectBoardQuickAdd("Ship docs !med")).toEqual({
      title: "Ship docs",
      labels: [],
      priority: "medium",
    });
    expect(parseProjectBoardQuickAdd("Check !unknown #a #b #c #d #e #f")).toEqual({
      title: "Check !unknown",
      labels: ["a", "b", "c", "d", "e"],
      priority: "none",
    });
  });

  it("returns null when no title remains", () => {
    expect(parseProjectBoardQuickAdd("   ")).toBeNull();
    expect(parseProjectBoardQuickAdd("#bug !high")).toBeNull();
  });
});

describe("stripMarkdown", () => {
  it("strips headings, emphasis, code fences, links, lists, blockquotes and tables", () => {
    const md = [
      "# Heading",
      "Some **bold** and *italic* and `inline` with [link](https://example.com) and ![alt](img.png)",
      "> quoted line",
      "- [x] task item",
      "1. numbered item",
      "```ts",
      "const x = 1;",
      "```",
      "| Col A | Col B |",
      "| --- | --- |",
      "| val 1 | val 2 |",
    ].join("\n");
    expect(stripMarkdown(md)).toBe(
      "Heading Some bold and italic and inline with link and alt quoted line task item numbered item const x = 1; Col A Col B val 1 val 2",
    );
  });
});

describe("projectBoardNotesPreview", () => {
  it("collapses each fenced code block into one code part and merges text around it", () => {
    const md = [
      "Repro **steps**:",
      "run this",
      "```ts",
      "const x = 1;",
      "const y = 2;",
      "```",
      "then `check` it",
      "~~~",
      "unclosed fence",
    ].join("\n");
    expect(projectBoardNotesPreview(md)).toEqual([
      { type: "text", line: 0, text: "Repro steps: run this" },
      { type: "code", line: 2 },
      { type: "text", line: 6, text: "then check it" },
      { type: "code", line: 7 },
    ]);
  });

  it("returns no parts for empty notes", () => {
    expect(projectBoardNotesPreview("\n  \n")).toEqual([]);
  });
});

describe("projectBoardCardMatchesSearch", () => {
  const sample = {
    refPrefix: "T3",
    refNumber: 12,
    title: "Fix OAuth callback",
    notes: "Check **token refresh** flow",
    labels: ["Backend", "Auth"],
    checklist: [{ id: ProjectBoardChecklistItemId.make("c1"), text: "Add PKCE test", done: false }],
  };

  it("matches case-insensitively across card ref, title, stripped notes, labels, and checklist", () => {
    expect(projectBoardCardMatchesSearch(sample, "")).toBe(true);
    expect(projectBoardCardMatchesSearch(sample, "t3-12")).toBe(true);
    expect(projectBoardCardMatchesSearch(sample, "T3-1")).toBe(true);
    expect(projectBoardCardMatchesSearch(sample, "oauth")).toBe(true);
    expect(projectBoardCardMatchesSearch(sample, "token refresh")).toBe(true);
    expect(projectBoardCardMatchesSearch(sample, "auth")).toBe(true);
    expect(projectBoardCardMatchesSearch(sample, "pkce")).toBe(true);
    expect(projectBoardCardMatchesSearch(sample, "nonexistent")).toBe(false);
  });
});

describe("card prefix and blocker helpers", () => {
  it("derives default prefixes from project titles", () => {
    expect(defaultProjectBoardCardPrefix("t3code")).toBe("T3");
    expect(defaultProjectBoardCardPrefix("notchy")).toBe("NO");
    expect(defaultProjectBoardCardPrefix("My Cool App")).toBe("MCA");
    expect(defaultProjectBoardCardPrefix("my-cool_app.v2/web")).toBe("MCAV");
    expect(defaultProjectBoardCardPrefix("fooBarBaz")).toBe("FBB");
    expect(defaultProjectBoardCardPrefix("---")).toBe("PB");
    expect(defaultProjectBoardCardPrefix("")).toBe("PB");
    expect(formatProjectBoardCardRef({ refPrefix: "T3", refNumber: 12 })).toBe("T3-12");
  });

  it("identifies open blockers and detects dependency cycles", () => {
    const a: ProjectBoardCard = { ...card("a", "todo"), blockedBy: [id("b"), id("c"), id("gone")] };
    const b: ProjectBoardCard = { ...card("b", "building"), blockedBy: [id("c")] };
    const c: ProjectBoardCard = {
      ...card("c", "done"),
      archivedAt: "2026-01-02T00:00:00.000Z",
      blockedBy: [],
    };
    const byId = new Map([a, b, c].map((item) => [item.id, item]));

    // Done (even archived) and unknown blockers are ignored; Building blocker is open.
    expect(openProjectBoardBlockers(a, byId).map((item) => item.id)).toEqual([id("b")]);

    // Direct self-loop and transitive cycle detected.
    expect(projectBoardBlockersCreateCycle([a, b, c], id("a"), [id("a")])).toBe(true);
    expect(projectBoardBlockersCreateCycle([a, b, c], id("c"), [id("a")])).toBe(true);
    expect(projectBoardBlockersCreateCycle([a, b, c], id("b"), [id("c")])).toBe(false);
  });

  it("applies pending milestoneId in optimistic card placement", () => {
    const m1 = ProjectBoardMilestoneId.make("m-1");
    const moved = placeProjectBoardCard(BOARD, {
      cardId: id("a"),
      column: "todo",
      beforeCardId: id("b"),
      milestoneId: m1,
    });
    expect(moved.find((c) => c.id === id("a"))?.milestoneId).toBe(m1);
  });
});

describe("isProjectBoardCardArchived", () => {
  const now = Date.parse("2026-01-15T00:00:00.000Z");

  it("treats manually archived cards and 7-day-old done cards as archived", () => {
    expect(
      isProjectBoardCardArchived(
        {
          column: "done",
          doneAt: "2026-01-14T00:00:00.000Z",
          archivedAt: "2026-01-14T12:00:00.000Z",
        },
        now,
      ),
    ).toBe(true);
    expect(
      isProjectBoardCardArchived(
        { column: "done", doneAt: "2026-01-08T00:00:00.000Z", archivedAt: null },
        now,
      ),
    ).toBe(true);
    expect(
      isProjectBoardCardArchived(
        { column: "done", doneAt: "2026-01-08T00:00:01.000Z", archivedAt: null },
        now,
      ),
    ).toBe(false);
    expect(
      isProjectBoardCardArchived(
        {
          column: "todo",
          doneAt: "2026-01-01T00:00:00.000Z",
          archivedAt: "2026-01-01T00:00:00.000Z",
        },
        now,
      ),
    ).toBe(false);
  });
});

describe("formatProjectBoardMarkdown", () => {
  const item = ProjectBoardChecklistItemId.make;
  const milestoneId = ProjectBoardMilestoneId.make("m-1");
  const milestone: ProjectBoardMilestone = {
    id: milestoneId,
    projectId: PROJECT_ID,
    name: "v1.2",
    position: 1024,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const blockerCard: ProjectBoardCard = {
    ...card("c0", "building"),
    refPrefix: "T3",
    refNumber: 45,
    title: "Auth backend",
  };
  const todoCard: ProjectBoardCard = {
    ...card("c1", "todo"),
    refPrefix: "T3",
    refNumber: 12,
    title: "Fix login",
    priority: "high",
    labels: ["bug", "ui"],
    milestoneId,
    blockedBy: [blockerCard.id],
    prompt: "Secret agent prompt that must not appear",
    notes: "# Heading\nLine **two**\nLine three\nLine four",
    checklist: [
      { id: item("1"), text: "A", done: true },
      { id: item("2"), text: "B", done: false },
    ],
    threadId: THREAD_ID,
  };
  const doneCard: ProjectBoardCard = {
    ...card("c2", "done"),
    refPrefix: "T3",
    refNumber: 2,
    title: "Ship v1",
  };
  const otherCard: ProjectBoardCard = {
    ...card("c3", "building"),
    projectId: OTHER_PROJECT_ID,
    refPrefix: "BE",
    refNumber: 7,
    title: "Beta task",
  };

  it("formats a single project board with refs, milestones, blockers, stripped notes, and empty columns", () => {
    const md = formatProjectBoardMarkdown({
      cards: [todoCard, blockerCard, doneCard],
      threadsById: new Map([[THREAD_ID, { title: "Login thread", status: "running" }]]),
      milestonesById: new Map([[milestoneId, milestone]]),
    });
    expect(md).toBe(
      [
        "## To do",
        "- [ ] T3-12 Fix login (high, #bug, #ui, milestone: v1.2, blocked by T3-45, checklist 1/2, thread: Login thread · running)",
        "  Heading",
        "  Line two",
        "  Line three",
        "",
        "## Building",
        "- [ ] T3-45 Auth backend",
        "",
        "## Review",
        "_No cards_",
        "",
        "## Done",
        "- [x] T3-2 Ship v1",
      ].join("\n"),
    );
    expect(md).not.toContain("Secret agent prompt");
    expect(md).not.toContain("Line four");
  });

  it("formats an all-projects board grouped by project and omits empty projects", () => {
    const md = formatProjectBoardMarkdown({
      cards: [doneCard, otherCard],
      projects: [
        { id: PROJECT_ID, title: "Alpha" },
        { id: ProjectId.make("empty-proj"), title: "Empty" },
        { id: OTHER_PROJECT_ID, title: "Beta" },
      ],
    });
    expect(md).toContain(
      "# Alpha\n\n## To do\n_No cards_\n\n## Building\n_No cards_\n\n## Review\n_No cards_\n\n## Done\n- [x] T3-2 Ship v1",
    );
    expect(md).toContain(
      "# Beta\n\n## To do\n_No cards_\n\n## Building\n- [ ] BE-7 Beta task\n\n## Review\n_No cards_\n\n## Done\n_No cards_",
    );
    expect(md).not.toContain("# Empty");
  });
});

describe("setArchived", () => {
  it.effect(
    "archives optimistically, settles when a newer list arrives, and rolls back on failure",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const reply = yield* Deferred.make<void>();
        h.server.setArchived = Deferred.await(reply).pipe(
          Effect.as({
            ...card("d", "done", "2026-01-02T00:00:00.000Z"),
            doneAt: "2026-01-01T00:00:00.000Z",
            archivedAt: "2026-01-02T00:00:00.000Z",
          }),
        );
        const fiber = yield* h.setArchived(id("d"), true);
        expect(h.archiveShown(id("d")).archivedAt).not.toBeNull();

        yield* Deferred.succeed(reply, undefined);
        expect(Exit.isSuccess(yield* Fiber.join(fiber))).toBe(true);
        expect(h.registry.get(h.pendingArchive)).toEqual([
          expect.objectContaining({ cardId: id("d"), confirmedAt: "2026-01-02T00:00:00.000Z" }),
        ]);

        h.server.cards = [
          ...BOARD.slice(0, 3),
          {
            ...card("d", "done", "2026-01-02T00:00:00.000Z"),
            doneAt: "2026-01-01T00:00:00.000Z",
            archivedAt: "2026-01-02T00:00:00.000Z",
          },
        ];
        h.registry.refresh(h.query);
        yield* h.read();
        expect(h.registry.get(h.pendingArchive)).toEqual([]);

        // Rollback on failure
        const failReply = yield* Deferred.make<void>();
        h.server.setArchived = Deferred.await(failReply).pipe(
          Effect.andThen(Effect.fail(new ProjectBoardCardNotFoundError({ cardId: id("d") }))),
        );
        const failFiber = yield* h.setArchived(id("d"), false);
        expect(h.archiveShown(id("d")).archivedAt).toBeNull();
        yield* Deferred.succeed(failReply, undefined);
        expect(Exit.isFailure(yield* Fiber.join(failFiber))).toBe(true);
        expect(h.registry.get(h.pendingArchive)).toEqual([]);
        expect(h.archiveShown(id("d")).archivedAt).toBe("2026-01-02T00:00:00.000Z");
      }),
  );
});

describe("moveCard", () => {
  it.effect("shows the move before the reply and keeps it until a newer list arrives", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const reply = yield* Deferred.make<void>();
      h.server.move = Deferred.await(reply).pipe(
        Effect.as(card("a", "building", "2026-01-02T00:00:00.000Z")),
      );
      const fiber = yield* h.move();
      expect(h.shown()).toEqual(["todo:b", "building:c", "building:a", "done:d"]);

      h.server.cards = [
        card("b", "todo"),
        card("c", "building"),
        card("a", "building", "2026-01-02T00:00:00.000Z"),
        card("d", "done"),
      ];
      yield* Deferred.succeed(reply, undefined);
      expect(Exit.isSuccess(yield* Fiber.join(fiber))).toBe(true);
      yield* h.read();
      yield* h.readCounts();
      expect(h.server.openCountCalls).toBe(2);
      expect(h.registry.get(h.pending)).toEqual([]);
      expect(h.shown()).toEqual(["todo:b", "building:c", "building:a", "done:d"]);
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
      expect(h.shown()).toEqual(["todo:b", "building:a", "building:c", "done:d"]);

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
        expect(h.shownAfterProjectMoves()).toEqual(["todo:b", "building:c", "done:d"]);

        h.server.cards = BOARD.slice(1);
        yield* Deferred.succeed(reply, undefined);
        expect(Exit.isSuccess(yield* Fiber.join(fiber))).toBe(true);
        yield* h.read();
        yield* h.readCounts();
        expect(h.server.openCountCalls).toBe(2);
        expect(h.registry.get(h.pendingProject)).toEqual([]);
        expect(h.shownAfterProjectMoves()).toEqual(["todo:b", "building:c", "done:d"]);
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
      expect(h.shownAfterProjectMoves()).toEqual(["todo:b", "building:c", "done:d"]);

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
      const movedColumn = card("a", "building", "2026-01-02T00:00:00.000Z");
      const movedProject = {
        ...card("a", "building", "2026-01-03T00:00:00.000Z"),
        projectId: OTHER_PROJECT_ID,
      } as ProjectBoardCard;
      h.server.move = Deferred.await(moveReply).pipe(Effect.as(movedColumn));
      h.server.moveToProject = Deferred.await(projectMoveReply).pipe(Effect.as(movedProject));

      const moveFiber = yield* h.move();
      yield* Deferred.succeed(moveReply, undefined);
      expect(Exit.isSuccess(yield* Fiber.join(moveFiber))).toBe(true);

      const projectFiber = yield* h.moveToProject();
      // Keep per-project list stale so only allCards settles both moves.
      h.server.allCards = [
        card("b", "todo"),
        card("c", "building"),
        movedProject,
        card("d", "done"),
      ];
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
        Effect.as(card("a", "building", "2026-01-02T00:00:00.000Z")),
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
        h.server.allCards = [card("b", "todo"), card("c", "building"), card("d", "done")];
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
        expect(shownAll).toEqual(["todo:b", "building:c", "done:d"]);
      }),
  );

  it.effect("fetches cardDiffStats and refetches on board changes", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      h.server.diffStats = Effect.succeed({ filesChanged: 3, additions: 40, deletions: 2 });
      const statsAtom = h.atoms.cardDiffStats({
        environmentId: ENVIRONMENT_ID,
        input: { cardId: ProjectBoardCardId.make("a") },
      });
      const unmount = h.registry.mount(statsAtom);
      yield* Effect.addFinalizer(() => Effect.sync(unmount));

      const first = yield* AtomRegistry.getResult(h.registry, statsAtom, {
        suspendOnWaiting: true,
      });
      expect(first).toEqual({ filesChanged: 3, additions: 40, deletions: 2 });

      h.server.diffStats = Effect.succeed({ filesChanged: 4, additions: 50, deletions: 5 });
      yield* Queue.offer(h.changes, { revision: 2 });
      yield* Effect.yieldNow;
      h.registry.refresh(statsAtom);
      const second = yield* AtomRegistry.getResult(h.registry, statsAtom, {
        suspendOnWaiting: true,
      });
      expect(second).toEqual({ filesChanged: 4, additions: 50, deletions: 5 });
    }),
  );

  it.effect(
    "optimistically moves a card to Building on sendBackCard and rolls back on failure",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        h.server.cards = [card("a", "review"), card("c", "building")];
        h.registry.refresh(h.query);
        yield* h.read();

        const reply = yield* Deferred.make<void>();
        h.server.sendBackCard = Deferred.await(reply).pipe(
          Effect.andThen(
            Effect.fail(
              new ProjectBoardCardNotFoundError({ cardId: ProjectBoardCardId.make("a") }),
            ),
          ),
        );

        const fiber = yield* h.atoms.sendBackCard
          .run(h.registry, {
            environmentId: ENVIRONMENT_ID,
            input: {
              projectId: PROJECT_ID,
              cardId: ProjectBoardCardId.make("a"),
              message: "Fix tests",
            },
          })
          .pipe(Effect.exit, Effect.forkChild({ startImmediately: true }));

        expect(
          layout(
            applyProjectBoardMoves(
              h.registry.get(h.query).pipe(AsyncResult.getOrThrow).cards,
              h.registry.get(h.pending),
            ),
          ),
        ).toEqual(["building:c", "building:a"]);

        yield* Deferred.succeed(reply, undefined);
        expect(Exit.isFailure(yield* Fiber.join(fiber))).toBe(true);
        expect(h.registry.get(h.pending)).toEqual([]);
      }),
  );
});
