import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, KanbanIcon } from "lucide-react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";

const SIDEBAR_BOARD_EXPANDED_KEY = "t3code:sidebar:board-expanded";

export type SidebarActiveBoardRoute =
  | { readonly kind: "all"; readonly environmentId: string }
  | { readonly kind: "project"; readonly environmentId: string; readonly projectId: string };

export function parseSidebarBoardRoute(pathname: string): SidebarActiveBoardRoute | null {
  const match = /^\/board\/([^/]+)(?:\/([^/]+))?\/?$/.exec(pathname);
  if (!match) return null;
  const environmentId = decodeURIComponent(match[1]!);
  const projectId = match[2] !== undefined ? decodeURIComponent(match[2]) : null;
  if (projectId !== null) {
    return { kind: "project", environmentId, projectId };
  }
  return { kind: "all", environmentId };
}

function projectGroupOpenCount(
  group: SidebarProjectSnapshot,
  openCardCountsByProjectKey: ReadonlyMap<string, number>,
): number {
  let total = 0;
  for (const ref of group.memberProjectRefs) {
    total += openCardCountsByProjectKey.get(`${ref.environmentId}:${ref.projectId}`) ?? 0;
  }
  return total;
}

export function SidebarBoardSection(props: {
  readonly allBoardsEnvironmentId: EnvironmentId | null;
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly openCardCountsByProjectKey: ReadonlyMap<string, number>;
  readonly activeBoardRoute: SidebarActiveBoardRoute | null;
  readonly resolveProjectTarget?: (group: SidebarProjectSnapshot) => {
    readonly environmentId: EnvironmentId;
    readonly id: ProjectId;
  };
  readonly onNavigate?: () => void;
}) {
  const gt = useGT();
  const {
    allBoardsEnvironmentId,
    projectGroups,
    openCardCountsByProjectKey,
    activeBoardRoute,
    resolveProjectTarget,
    onNavigate,
  } = props;
  const [expanded, setExpanded] = useLocalStorage(SIDEBAR_BOARD_EXPANDED_KEY, true, Schema.Boolean);

  if (allBoardsEnvironmentId === null && projectGroups.length === 0) {
    return null;
  }

  let totalOpenCount = 0;
  for (const group of projectGroups) {
    totalOpenCount += projectGroupOpenCount(group, openCardCountsByProjectKey);
  }

  const isAllActive = activeBoardRoute?.kind === "all";
  const canOpenAll = allBoardsEnvironmentId !== null;

  return (
    <nav
      aria-label={gt({ context: "sidebar section heading, kanban board" })`Board`}
      data-testid="sidebar-board-section"
      className="flex flex-col gap-0.5 border-b border-sidebar-border/60 pb-2"
    >
      <div className="flex items-center gap-0.5">
        {canOpenAll ? (
          <Link
            to="/board/$environmentId"
            params={{ environmentId: allBoardsEnvironmentId }}
            data-testid="sidebar-board-header"
            onClick={onNavigate}
            className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm font-medium text-sidebar-foreground transition-colors duration-150 ease-out hover:bg-sidebar-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
          >
            <KanbanIcon aria-hidden className="size-4 shrink-0 text-(--sidebar-icon-color)" />
            <span className="min-w-0 flex-1 truncate">
              <T context="sidebar section heading, kanban board">Board</T>
            </span>
            <span
              data-testid="sidebar-board-total-count"
              className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground"
            >
              {totalOpenCount}
            </span>
          </Link>
        ) : (
          <div
            data-testid="sidebar-board-header"
            className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm font-medium text-sidebar-foreground opacity-60"
          >
            <KanbanIcon aria-hidden className="size-4 shrink-0 text-(--sidebar-icon-color)" />
            <span className="min-w-0 flex-1 truncate">
              <T context="sidebar section heading, kanban board">Board</T>
            </span>
            <span
              data-testid="sidebar-board-total-count"
              className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground"
            >
              {totalOpenCount}
            </span>
          </div>
        )}
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              data-testid="sidebar-board-toggle"
              aria-expanded={expanded}
              aria-label={expanded ? gt`Collapse board list` : gt`Expand board list`}
              onClick={() => setExpanded((current) => !current)}
              className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors duration-150 ease-out hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
            />
          }
          label={expanded ? gt`Collapse board list` : gt`Expand board list`}
        >
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none",
              !expanded && "-rotate-90",
            )}
          />
        </SharedTooltipTrigger>
      </div>

      {expanded ? (
        <ul className="flex flex-col gap-0.5 pl-2">
          {canOpenAll ? (
            <li className="list-none">
              <Link
                to="/board/$environmentId"
                params={{ environmentId: allBoardsEnvironmentId }}
                data-testid="sidebar-board-all-projects"
                data-active={isAllActive ? "true" : undefined}
                aria-current={isAllActive ? "page" : undefined}
                onClick={onNavigate}
                className={cn(
                  "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
                  isAllActive
                    ? "bg-sidebar-row-active font-medium text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
                    : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
              >
                <span className="min-w-0 flex-1 truncate">
                  <T>All projects</T>
                </span>
                <span className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground">
                  {totalOpenCount}
                </span>
              </Link>
            </li>
          ) : null}
          {projectGroups.map((group) => {
            const count = projectGroupOpenCount(group, openCardCountsByProjectKey);
            const target = resolveProjectTarget ? resolveProjectTarget(group) : group;
            const isProjectActive =
              activeBoardRoute?.kind === "project" &&
              group.memberProjectRefs.some(
                (ref) =>
                  ref.environmentId === activeBoardRoute.environmentId &&
                  ref.projectId === activeBoardRoute.projectId,
              );
            return (
              <li key={group.projectKey} className="list-none">
                <Link
                  to="/board/$environmentId/$projectId"
                  params={{ environmentId: target.environmentId, projectId: target.id }}
                  data-testid="sidebar-board-project-row"
                  data-project-key={group.projectKey}
                  data-active={isProjectActive ? "true" : undefined}
                  aria-current={isProjectActive ? "page" : undefined}
                  onClick={onNavigate}
                  className={cn(
                    "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
                    isProjectActive
                      ? "bg-sidebar-row-active font-medium text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
                      : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                  )}
                >
                  <ProjectFavicon
                    project={group}
                    fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
                    className="size-3.5 shrink-0"
                  />
                  <span className="min-w-0 flex-1 truncate">{group.displayName}</span>
                  <span
                    className={cn(
                      "shrink-0 text-xs tabular-nums",
                      count > 0
                        ? "text-sidebar-muted-foreground"
                        : "text-sidebar-muted-foreground/60",
                    )}
                  >
                    {count}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </nav>
  );
}
