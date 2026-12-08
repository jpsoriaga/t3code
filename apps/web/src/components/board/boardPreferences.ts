import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isProjectBoardCardReadyToReview } from "@t3tools/client-runtime/state/project-board";
import type { EnvironmentId, ProjectBoardCard, ProjectId } from "@t3tools/contracts";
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
  const rowStatus = resolveSidebarRowStatus(shell);
  return isProjectBoardCardReadyToReview(card, {
    latestRunCompletedAt: shell.latestRun?.completedAt ?? null,
    running: rowStatus === "preparing" || rowStatus === "working",
  });
}
