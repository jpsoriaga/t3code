import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isProjectBoardCardReadyToReview } from "@t3tools/client-runtime/state/project-board";
import type { ProjectBoardCard, ProjectId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { resolveSidebarRowStatus } from "~/components/Sidebar.logic";
import type { Project } from "~/types";

export const BOARD_ADD_THREAD_COLUMN_STORAGE_KEY = "t3code:board-add-thread-column:v1";
export const BOARD_ALL_PROJECTS_LAST_PROJECT_STORAGE_KEY =
  "t3code:board-all-projects-last-project:v1";

export const BoardAddThreadColumnSchema = Schema.Literals(["todo", "doing"]);
export type BoardAddThreadColumn = typeof BoardAddThreadColumnSchema.Type;

export function resolveAddThreadColumn(stored: string | null | undefined): BoardAddThreadColumn {
  return stored === "doing" ? "doing" : "todo";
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
