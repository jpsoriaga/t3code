// Cards hold all start state, so this only reconciles: launch pending cards, move finished
// Building cards to Review. Runs at start, on board changes and on run events, so restarts resume.
import {
  CommandId,
  formatProjectBoardCardRef,
  isProjectBoardCardHoldingSlot,
  isProjectBoardCardQueuedRetry,
  isProjectBoardCardReadyForAutoReview,
  MessageId,
  openProjectBoardBlockers,
  PROJECT_BOARD_DEFAULT_CONCURRENCY_LIMIT,
  projectBoardCardBranchName,
  projectBoardCardThreadPrompt,
  projectBoardThreadActivity,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveProjectBoardStartModelSelection } from "@t3tools/shared/usageLimits";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ProjectBoard from "./ProjectBoard.ts";
import * as ProjectService from "./ProjectService.ts";

/** Why a card's agent could not start; shown on the card. */
export class ProjectBoardLaunchError extends Schema.TaggedError<ProjectBoardLaunchError>()(
  "ProjectBoardLaunchError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

/** Suffixes tried after the card's own branch name is taken, e.g. `t3-12-2`. */
const BRANCH_SUFFIX_ATTEMPTS = 9;

export class ProjectBoardFactory extends Context.Service<
  ProjectBoardFactory,
  {
    /** Starts pending launches (in the background) and moves finished cards to Review. */
    readonly reconcile: Effect.Effect<void>;
    /** Waits for every launch `reconcile` started so far. */
    readonly awaitLaunches: Effect.Effect<void>;
    /** Reconciles now and whenever the boards or any run change, until the scope closes. */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/project/ProjectBoardFactory") {}

const failureMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
};

const backoff = Schedule.exponential("2 seconds").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(5))),
  ),
);

const make = Effect.gen(function* () {
  const board = yield* ProjectBoard.ProjectBoard;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const projection = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectService.ProjectService;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const events = yield* OrchestrationEventStore.OrchestrationEventStore;
  const layerScope = yield* Effect.scope;

  const inFlight = new Map<ProjectBoardCardId, Fiber.Fiber<void>>();

  /** The card's own branch name, or the first free suffixed one. */
  const chooseBranch = Effect.fn("ProjectBoardFactory.chooseBranch")(function* (
    card: ProjectBoardCard,
    baseRef: string,
  ) {
    const name = projectBoardCardBranchName(card);
    for (let attempt = 1; attempt <= BRANCH_SUFFIX_ATTEMPTS; attempt++) {
      const branch = attempt === 1 ? name : `${name}-${attempt}`;
      const free = yield* launches
        .checkWorktreeBase({
          projectId: card.projectId,
          workspaceStrategy: { type: "worktree", baseRef, branch },
        })
        .pipe(
          Effect.as(true),
          Effect.catchTags({
            ThreadLaunchBranchExistsError: () => Effect.succeed(false),
            ThreadLaunchBranchConflictError: () => Effect.succeed(false),
          }),
        );
      if (free) return branch;
    }
    return yield* new ProjectBoardLaunchError({
      reason: `Branches ${name} to ${name}-${BRANCH_SUFFIX_ATTEMPTS} already exist.`,
    });
  });

  const launch = Effect.fn("ProjectBoardFactory.launch")(function* (card: ProjectBoardCard) {
    const threadId = card.threadId;
    if (threadId === null) return;
    // The thread id is unique per start, so a retry or a restart replays the same launch.
    const commandId = CommandId.make(`project-board:launch:${threadId}`);
    const project = yield* projects.getById(card.projectId).pipe(Effect.map(Option.getOrNull));
    if (project === null)
      return yield* new ProjectBoardLaunchError({ reason: "This project no longer exists." });
    const settings = yield* settingsService.getSettings;
    const modelSelection = resolveProjectBoardStartModelSelection({
      settings,
      projectId: card.projectId,
      project,
      providers: yield* registry.getProviders,
      now: DateTime.toEpochMillis(yield* DateTime.now),
    });
    if (modelSelection === null) {
      return yield* new ProjectBoardLaunchError({
        reason: "Choose a default model for this project before starting cards.",
      });
    }
    const projectSettings = resolveProjectSettings(settings, card.projectId, project).settings;

    let workspaceStrategy: ThreadLaunch.ThreadLaunchWorkspaceStrategy = { type: "root" };
    if (!(yield* launches.isNonGitProject(card.projectId))) {
      let branch = card.branch;
      let baseBranch = card.baseBranch;
      if (branch === null || baseBranch === null) {
        baseBranch = yield* git.readCurrentBranch(project.workspaceRoot);
        if (baseBranch === null) {
          return yield* new ProjectBoardLaunchError({
            reason: "The project folder is not on a branch, so the card has nothing to start from.",
          });
        }
        branch = yield* chooseBranch(card, baseBranch);
        const recorded = yield* board.recordLaunchBranch({
          cardId: card.id,
          threadId,
          branch,
          baseBranch,
        });
        // The user moved or unlinked the card meanwhile; its launch is no longer wanted.
        if (Option.isNone(recorded)) return;
      }
      // Merges go into the local base branch, so the worktree starts from it too.
      workspaceStrategy = { type: "worktree", baseRef: baseBranch, branch, startFromOrigin: false };
    }

    yield* launches.launch({
      commandId,
      threadId,
      projectId: card.projectId,
      title: `${formatProjectBoardCardRef(card)}: ${card.title}`,
      titleRenamed: true,
      modelSelection,
      runtimeMode: projectSettings.defaultRuntimeMode,
      interactionMode: "default",
      workspaceStrategy,
      initialMessage: {
        messageId: MessageId.make(`project-board:message:${threadId}`),
        text: projectBoardCardThreadPrompt(card),
        attachments: [],
      },
      createdBy: "user",
      creationSource: "server",
    });
  });

  const launchAndRecord = (card: ProjectBoardCard) =>
    launch(card).pipe(
      Effect.exit,
      Effect.flatMap((exit) => {
        if (card.threadId === null) return Effect.void;
        if (exit._tag === "Failure") {
          return Effect.logWarning("Could not start a board card's agent", {
            cardId: card.id,
            cause: exit.cause,
          }).pipe(
            Effect.andThen(
              board.finishLaunch({
                cardId: card.id,
                threadId: card.threadId,
                error: failureMessage(exit.cause),
              }),
            ),
          );
        }
        return board.finishLaunch({ cardId: card.id, threadId: card.threadId, error: null });
      }),
      Effect.catchCause((cause) =>
        Effect.logError("Could not record a board card's launch", { cardId: card.id, cause }),
      ),
      Effect.ensuring(Effect.sync(() => inFlight.delete(card.id))),
      Effect.asVoid,
    );

  const threadActivity = (card: ProjectBoardCard) =>
    card.threadId === null
      ? Effect.succeed(null)
      : projection.getThreadShell(card.threadId).pipe(
          Effect.map((shell) => (shell === null ? null : projectBoardThreadActivity(shell))),
          Effect.orElseSucceed(() => null),
        );

  const moveIfFinished = Effect.fn("ProjectBoardFactory.moveIfFinished")(function* (
    card: ProjectBoardCard,
  ) {
    if (card.threadId === null) return;
    const thread = yield* threadActivity(card);
    if (!isProjectBoardCardReadyForAutoReview(card, thread)) return;
    yield* board.moveFinishedToReview({ cardId: card.id, threadId: card.threadId });
  });

  const scheduleQueued = Effect.fn("ProjectBoardFactory.scheduleQueued")(function* () {
    const [{ cards }, { projects: projectSettings }] = yield* Effect.all([
      board.listAllCards(),
      board.listProjectSettings(),
    ]);
    const limitByProject = new Map<ProjectId, number>(
      projectSettings.map((entry) => [entry.projectId, entry.concurrencyLimit] as const),
    );
    const cardsByProject = new Map<ProjectId, ProjectBoardCard[]>();
    for (const card of cards) {
      const list = cardsByProject.get(card.projectId);
      if (list !== undefined) {
        list.push(card);
      } else {
        cardsByProject.set(card.projectId, [card]);
      }
    }

    const startedCards: ProjectBoardCard[] = [];
    for (const [projectId, projectCards] of cardsByProject) {
      const limit = limitByProject.get(projectId) ?? PROJECT_BOARD_DEFAULT_CONCURRENCY_LIMIT;
      const queued = projectCards
        .filter((card) => card.queueOrder !== null)
        .toSorted((left, right) => left.queueOrder! - right.queueOrder!);
      if (queued.length === 0) continue;
      let running = 0;
      for (const card of projectCards) {
        if (card.column !== "building" || card.threadId === null) continue;
        if (isProjectBoardCardHoldingSlot(card, yield* threadActivity(card))) running += 1;
      }
      if (running >= limit) continue;

      const cardsById = new Map(projectCards.map((card) => [card.id, card] as const));
      for (const card of queued) {
        if (running >= limit) break;
        const retry = isProjectBoardCardQueuedRetry(card);
        if (!retry && openProjectBoardBlockers(card, cardsById).length > 0) continue;
        const started = yield* (
          retry ? board.retryCard({ cardId: card.id }) : board.startCard({ cardId: card.id })
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not start a queued board card", {
              cardId: card.id,
              cause,
            }).pipe(Effect.as(null)),
          ),
        );
        if (started !== null && started.queueOrder === null && started.threadId !== null) {
          running += 1;
          startedCards.push(started);
        }
      }
    }
    return startedCards;
  });

  const reconcile: ProjectBoardFactory["Service"]["reconcile"] = Effect.gen(function* () {
    const { cards } = yield* board.listAllCards();
    for (const card of cards) {
      if (card.column === "building" && card.launchState === null) {
        yield* moveIfFinished(card).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not check a board card's agent", { cardId: card.id, cause }),
          ),
        );
      }
    }
    const newlyStarted = yield* scheduleQueued();
    const { cards: currentCards } =
      newlyStarted.length > 0 ? yield* board.listAllCards() : { cards };
    for (const card of currentCards) {
      if (card.launchState === "pending" && !inFlight.has(card.id)) {
        inFlight.set(card.id, yield* Effect.forkIn(launchAndRecord(card), layerScope));
      }
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not reconcile the project boards", cause),
    ),
    Effect.withSpan("ProjectBoardFactory.reconcile"),
  );

  const awaitLaunches: ProjectBoardFactory["Service"]["awaitLaunches"] = Effect.suspend(() =>
    Fiber.joinAll([...inFlight.values()]),
  ).pipe(Effect.asVoid);

  const start: ProjectBoardFactory["Service"]["start"] = Effect.fn("ProjectBoardFactory.start")(
    function* () {
      const wake = yield* Queue.sliding<void>(1);
      const signal = Queue.offer(wake, undefined).pipe(Effect.asVoid);
      // The changes stream starts with the current revision, which wakes the first reconcile.
      yield* forkParked(board.subscribeChanges.pipe(Stream.runForEach(() => signal)));
      const runChanges = Stream.unwrap(
        events.latestApplicationSequence.pipe(
          Effect.map((afterSequence) =>
            events
              .streamApplicationEvents({ afterSequence })
              .pipe(
                Stream.filter(
                  (stored) =>
                    "event" in stored &&
                    (stored.event.type === "run.created" ||
                      stored.event.type === "run.updated" ||
                      stored.event.type === "runtime-request.updated"),
                ),
              ),
          ),
        ),
      ).pipe(
        Stream.tapCause((cause) =>
          Effect.logWarning("Project board run event stream failed", { cause }),
        ),
        Stream.retry(backoff),
      );
      yield* forkParked(
        runChanges.pipe(
          Stream.runForEach(() => signal),
          Effect.ignore,
        ),
      );
      yield* forkParked(Effect.forever(Queue.take(wake).pipe(Effect.andThen(reconcile))));
    },
  );

  return ProjectBoardFactory.of({ reconcile, awaitLaunches, start });
});

export const layer = Layer.effect(ProjectBoardFactory, make);

export const layerStarted = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* (yield* ProjectBoardFactory).start();
  }),
).pipe(Layer.provideMerge(layer));
