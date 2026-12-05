import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { part, plural, T, useGT, Var } from "gt-react";

import { Badge } from "~/components/ui/badge";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useThreadShellsForProjectRefs } from "~/state/entities";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useEnvironmentQuery } from "~/state/query";
import { isBoardLinkedThreadReadyToReview } from "./boardPreferences";

function useProjectBoardReadyCount(environmentId: EnvironmentId, projectId: ProjectId): number {
  const projectRef = scopeProjectRef(environmentId, projectId);
  const query = useEnvironmentQuery(
    projectBoardEnvironment.cards({ environmentId, input: { projectId } }),
  );
  const threads = useThreadShellsForProjectRefs([projectRef]);
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
  return (query.data?.cards ?? []).reduce(
    (total, card) =>
      total +
      (isBoardLinkedThreadReadyToReview(
        card,
        card.threadId !== null ? (threadsById.get(card.threadId) ?? null) : null,
      )
        ? 1
        : 0),
    0,
  );
}

function SidebarBoardCountTooltipContent(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly openCardCount: number;
}) {
  const gt = useGT();
  const { environmentId, projectId, openCardCount } = props;
  const readyCount = useProjectBoardReadyCount(environmentId, projectId);

  if (readyCount > 0) {
    return (
      <>
        {gt`${plural(
          { count: openCardCount },
          {
            one: part`${{ count: openCardCount }} open card`,
            other: part`${{ count: openCardCount }} open cards`,
          },
        )} · ${plural(
          { readyCount },
          {
            one: part`${{ readyCount }} ready to review`,
            other: part`${{ readyCount }} ready to review`,
          },
        )}`}
      </>
    );
  }

  return (
    <>
      {gt`${plural(
        { count: openCardCount },
        {
          one: part`${{ count: openCardCount }} open card`,
          other: part`${{ count: openCardCount }} open cards`,
        },
      )}`}
    </>
  );
}

function SidebarOpenBoardCountTooltipContent(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly openCardCount: number;
}) {
  const gt = useGT();
  const { environmentId, projectId, openCardCount } = props;
  const readyCount = useProjectBoardReadyCount(environmentId, projectId);

  if (readyCount > 0) {
    return (
      <>
        {gt`Open board · ${plural(
          { count: openCardCount },
          {
            one: part`${{ count: openCardCount }} open card`,
            other: part`${{ count: openCardCount }} open cards`,
          },
        )} · ${plural(
          { readyCount },
          {
            one: part`${{ readyCount }} ready to review`,
            other: part`${{ readyCount }} ready to review`,
          },
        )}`}
      </>
    );
  }

  return (
    <>
      {gt`Open board · ${plural(
        { count: openCardCount },
        {
          one: part`${{ count: openCardCount }} open card`,
          other: part`${{ count: openCardCount }} open cards`,
        },
      )}`}
    </>
  );
}

/** Mounted only inside the Open board tooltip popup so the sidebar never subscribes to card lists. */
export function SidebarOpenBoardTooltipContent(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectName: string;
  readonly openCardCount: number;
}) {
  const { environmentId, projectId, projectName, openCardCount } = props;
  if (openCardCount <= 0) {
    return (
      <T>
        Open board for <Var>{projectName}</Var>
      </T>
    );
  }
  return (
    <SidebarOpenBoardCountTooltipContent
      environmentId={environmentId}
      projectId={projectId}
      openCardCount={openCardCount}
    />
  );
}

export function SidebarBoardCountBadge(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly openCardCount: number;
}) {
  const gt = useGT();
  const { environmentId, projectId, openCardCount } = props;
  if (openCardCount <= 0) return null;

  const openLabel = gt`${plural(
    { count: openCardCount },
    {
      one: part`${{ count: openCardCount }} open card`,
      other: part`${{ count: openCardCount }} open cards`,
    },
  )}`;

  return (
    <SharedTooltipTrigger
      render={
        <Badge
          variant="secondary"
          size="sm"
          data-testid="sidebar-project-open-card-count"
          aria-label={openLabel}
        />
      }
      label={
        <SidebarBoardCountTooltipContent
          environmentId={environmentId}
          projectId={projectId}
          openCardCount={openCardCount}
        />
      }
    >
      <span className="tabular-nums">{openCardCount}</span>
    </SharedTooltipTrigger>
  );
}
