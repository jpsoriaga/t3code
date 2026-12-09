import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isProjectBoardCardReadyToReview } from "@t3tools/client-runtime/state/project-board";
import {
  isProjectBoardThreadWaitingForInput,
  projectBoardThreadActivity,
  type EnvironmentId,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectBoardThreadActivity,
  type ProjectId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { resolveSidebarRowStatus } from "~/components/Sidebar.logic";
import type { Project } from "~/types";

export const BOARD_ADD_THREAD_COLUMN_STORAGE_KEY = "t3code:board-add-thread-column:v1";

export function boardAllProjectsLastProjectStorageKey(environmentId: EnvironmentId): string {
  return `t3code:board-all-projects-last-project:v1:${environmentId}`;
}

export type BoardAddThreadColumn = "todo" | "building";
/** "doing" is what builds before the Building column stored for the same choice. */
export const BoardAddThreadColumnSchema = Schema.Literals(["todo", "building", "doing"]);

export function resolveAddThreadColumn(stored: string | null | undefined): BoardAddThreadColumn {
  return stored === "building" || stored === "doing" ? "building" : "todo";
}

export function resolveAllProjectsDefaultProjectId(
  storedProjectId: ProjectId | null | undefined,
  projects: ReadonlyArray<Pick<Project, "id">>,
): ProjectId | null {
  if (
    storedProjectId !== null &&
    storedProjectId !== undefined &&
    projects.some((project) => project.id === storedProjectId)
  ) {
    return storedProjectId;
  }
  return projects[0]?.id ?? null;
}

export function isBoardLinkedThreadReadyToReview(
  card: Pick<ProjectBoardCard, "threadId" | "threadLinkedAt" | "reviewedAt">,
  shell: EnvironmentThreadShell | null | undefined,
): boolean {
  if (!shell) return false;
  const activity = boardThreadActivity(shell);
  if (activity !== null && isProjectBoardThreadWaitingForInput(activity)) return false;
  const rowStatus = resolveSidebarRowStatus(shell);
  return isProjectBoardCardReadyToReview(card, {
    latestRunCompletedAt: shell.latestRun?.completedAt ?? null,
    running: rowStatus === "preparing" || rowStatus === "working",
  });
}

export function boardThreadActivity(
  shell: EnvironmentThreadShell | null | undefined,
): ProjectBoardThreadActivity | null {
  if (!shell) return null;
  if ("source" in shell && shell.source !== undefined) {
    const activity = projectBoardThreadActivity(shell.source);
    if (
      activity.pendingRuntimeRequest === null &&
      (shell.hasPendingApprovals || shell.hasPendingUserInput)
    ) {
      return { ...activity, pendingRuntimeRequest: { blocking: true } };
    }
    return activity;
  }
  return {
    status: shell.latestRun?.status ?? "idle",
    activeRunId: shell.latestRun?.completedAt === null ? shell.latestRun.runId : null,
    pendingRuntimeRequest:
      shell.hasPendingApprovals || shell.hasPendingUserInput ? { blocking: true } : null,
    latestRunCompletedAt: shell.latestRun?.completedAt ?? null,
  };
}

/** 1-based queue rank per project for queued To do cards, ordered by `queueOrder` ascending. */
export function computeQueueRanksByCardId(
  cards: Iterable<Pick<ProjectBoardCard, "id" | "projectId" | "column" | "queueOrder">>,
): ReadonlyMap<ProjectBoardCardId, number> {
  const byProject = new Map<
    ProjectId,
    Array<{ readonly id: ProjectBoardCardId; readonly order: number }>
  >();
  for (const card of cards) {
    if (card.column !== "todo" || card.queueOrder === null) continue;
    const list = byProject.get(card.projectId);
    const entry = { id: card.id, order: card.queueOrder };
    if (list !== undefined) {
      list.push(entry);
    } else {
      byProject.set(card.projectId, [entry]);
    }
  }
  const ranks = new Map<ProjectBoardCardId, number>();
  for (const list of byProject.values()) {
    list.sort((left, right) => left.order - right.order);
    for (let index = 0; index < list.length; index += 1) {
      ranks.set(list[index]!.id, index + 1);
    }
  }
  return ranks;
}
