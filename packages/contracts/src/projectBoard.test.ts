import { describe, expect, it } from "vite-plus/test";
import { ThreadId } from "./baseSchemas.ts";
import {
  isProjectBoardCardReadyForAutoReview,
  isProjectBoardThreadWaitingForInput,
  projectBoardCardAgentStatus,
  type ProjectBoardThreadActivity,
} from "./projectBoard.ts";

const THREAD_ID = ThreadId.make("thread-1");

const runningThread: ProjectBoardThreadActivity = {
  status: "running",
  activeRunId: "run-1",
  pendingRuntimeRequest: null,
  latestRunCompletedAt: null,
};

const waitingThread: ProjectBoardThreadActivity = {
  status: "waiting",
  activeRunId: "run-1",
  pendingRuntimeRequest: { blocking: true },
  latestRunCompletedAt: null,
};

const failedThread: ProjectBoardThreadActivity = {
  status: "failed",
  activeRunId: null,
  pendingRuntimeRequest: null,
  latestRunCompletedAt: null,
};

describe("projectBoardCardAgentStatus", () => {
  it("prioritizes merge-conflict in Review over every other state", () => {
    expect(
      projectBoardCardAgentStatus(
        {
          column: "review",
          threadId: THREAD_ID,
          launchState: "failed",
          mergeConflictAt: "2026-01-01T00:00:00.000Z",
          queueOrder: 1,
        },
        waitingThread,
      ),
    ).toBe("merge-conflict");
  });

  it("ignores mergeConflictAt outside Review", () => {
    expect(
      projectBoardCardAgentStatus(
        {
          column: "building",
          threadId: THREAD_ID,
          launchState: null,
          mergeConflictAt: "2026-01-01T00:00:00.000Z",
          queueOrder: null,
        },
        runningThread,
      ),
    ).toBe("running");
  });

  it("prioritizes queued over failed launch and starting", () => {
    expect(
      projectBoardCardAgentStatus(
        {
          column: "todo",
          threadId: null,
          launchState: "failed",
          mergeConflictAt: null,
          queueOrder: 2,
        },
        null,
      ),
    ).toBe("queued");
  });

  it("prioritizes failed launch over starting and thread states", () => {
    expect(
      projectBoardCardAgentStatus(
        {
          column: "building",
          threadId: THREAD_ID,
          launchState: "failed",
          mergeConflictAt: null,
          queueOrder: null,
        },
        runningThread,
      ),
    ).toBe("failed");
  });

  it("prioritizes starting over thread states", () => {
    expect(
      projectBoardCardAgentStatus(
        {
          column: "building",
          threadId: THREAD_ID,
          launchState: "pending",
          mergeConflictAt: null,
          queueOrder: null,
        },
        failedThread,
      ),
    ).toBe("starting");
  });

  it("derives needs-input, running, failed, and null from the linked thread in Building", () => {
    const base = {
      column: "building" as const,
      threadId: THREAD_ID,
      launchState: null,
      mergeConflictAt: null,
      queueOrder: null,
    };
    expect(projectBoardCardAgentStatus(base, waitingThread)).toBe("needs-input");
    expect(projectBoardCardAgentStatus(base, runningThread)).toBe("running");
    expect(projectBoardCardAgentStatus(base, failedThread)).toBe("failed");
    expect(
      projectBoardCardAgentStatus(base, {
        status: "cancelled",
        activeRunId: null,
        pendingRuntimeRequest: { blocking: false },
        latestRunCompletedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe("needs-input");
    expect(
      projectBoardCardAgentStatus(base, {
        status: "interrupted",
        activeRunId: null,
        pendingRuntimeRequest: null,
        latestRunCompletedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe("failed");
    expect(
      projectBoardCardAgentStatus(base, {
        status: "cancelled",
        activeRunId: null,
        pendingRuntimeRequest: null,
        latestRunCompletedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe("failed");
    expect(
      projectBoardCardAgentStatus(base, {
        status: "completed",
        activeRunId: null,
        pendingRuntimeRequest: null,
        latestRunCompletedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBeNull();
    expect(projectBoardCardAgentStatus({ ...base, column: "review" }, runningThread)).toBeNull();
  });

  it("treats any pending runtime request as waiting for input and blocks auto-review", () => {
    const nonBlockingRequestThread: ProjectBoardThreadActivity = {
      status: "cancelled",
      activeRunId: null,
      pendingRuntimeRequest: { blocking: false },
      latestRunCompletedAt: "2026-01-01T00:05:00.000Z",
    };
    expect(isProjectBoardThreadWaitingForInput(nonBlockingRequestThread)).toBe(true);
    expect(
      isProjectBoardCardReadyForAutoReview(
        {
          column: "building",
          threadId: THREAD_ID,
          launchState: null,
          buildingSince: "2026-01-01T00:00:00.000Z",
          threadLinkedAt: "2026-01-01T00:00:00.000Z",
          reviewedAt: null,
        },
        {
          ...nonBlockingRequestThread,
          status: "completed",
        },
      ),
    ).toBe(false);
  });
});
