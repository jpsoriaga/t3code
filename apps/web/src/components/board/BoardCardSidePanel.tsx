import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isProjectBoardCardArchived } from "@t3tools/client-runtime/state/project-board";
import {
  formatProjectBoardCardRef,
  openProjectBoardBlockers,
  projectBoardCardAgentStatus,
  type EnvironmentId,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectBoardMilestone,
  type ProjectBoardPriority,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  CheckCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  FlagIcon,
  FolderMinusIcon,
  GitBranchIcon,
  HourglassIcon,
  MessageSquareIcon,
  PencilIcon,
  PlayIcon,
  RotateCcwIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { lazy, Suspense, useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { BackgroundThreadContext } from "~/components/chat/backgroundThread";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "~/components/chat/providerIconUtils";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { RelativeTime } from "~/components/RelativeTime";
import { resolveSidebarRowStatus } from "~/components/Sidebar.logic";
import type { SidebarProviderEntry } from "~/components/sidebar/SidebarThreadRow";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { Skeleton } from "~/components/ui/skeleton";
import { ComposerHandleContext } from "~/composerHandleContext";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { isEditableFocused } from "~/lib/editableFocus";
import type { SideChatParentPanel } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentPresentation } from "~/state/presentation";
import { buildThreadRouteParams } from "~/threadRoutes";
import type { Project } from "~/types";
import { BoardChecklistEditor } from "./BoardChecklist";
import { BOARD_COLUMN_LABELS } from "./boardColumns";
import { labelColorClass } from "./boardLabels";
import { boardThreadActivity, isBoardLinkedThreadReadyToReview } from "./boardPreferences";
import type { ProjectBoardLinkedThread } from "./ProjectBoardCardItem";
import {
  BoardCardPill,
  ProjectBoardCardStatusPill,
  useEditBoardChecklist,
} from "./ProjectBoardShared";

const LazyChatView = lazy(() => import("~/components/ChatView"));

const PRIORITY_DOT_CLASS: Record<Exclude<ProjectBoardPriority, "none">, string> = {
  low: "bg-info",
  medium: "bg-warning",
  high: "bg-destructive",
};

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();

export interface BoardCardSidePanelProps {
  readonly environmentId: EnvironmentId;
  readonly card: ProjectBoardCard | null;
  readonly allCardsById: ReadonlyMap<ProjectBoardCardId, ProjectBoardCard>;
  readonly linkedThread: ProjectBoardLinkedThread | null;
  readonly milestone: ProjectBoardMilestone | null;
  readonly project?: Project | null | undefined;
  readonly providerEntryByInstanceId?: ReadonlyMap<string, SidebarProviderEntry> | undefined;
  readonly queueRank?: number | null | undefined;
  readonly canEdit: boolean;
  readonly onClose: () => void;
  readonly onEdit: (card: ProjectBoardCard) => void;
  readonly onSelectCard?: ((cardId: ProjectBoardCardId) => void) | undefined;
  readonly onStartThread?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkReviewed?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkDone?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMergeCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onRemoveWorktree?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onSendBackCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onSendBackToResolve?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onRetryCard?: ((card: ProjectBoardCard) => void) | undefined;
}

export function BoardCardSidePanel(props: BoardCardSidePanelProps) {
  if (props.card === null) return null;
  return <BoardCardSidePanelOpen {...props} card={props.card} />;
}

function BoardCardSidePanelOpen(
  props: Omit<BoardCardSidePanelProps, "card"> & { readonly card: ProjectBoardCard },
) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const isMobileViewport = useMediaQuery("max-md");
  const editChecklist = useEditBoardChecklist(props.environmentId);

  const {
    environmentId,
    card,
    allCardsById,
    linkedThread,
    milestone,
    project = null,
    providerEntryByInstanceId = EMPTY_PROVIDER_ENTRIES,
    queueRank = null,
    canEdit,
    onClose,
    onEdit,
    onSelectCard,
    onStartThread,
    onMarkReviewed,
    onMarkDone,
    onMergeCard,
    onRemoveWorktree,
    onSendBackCard,
    onSendBackToResolve,
    onRetryCard,
  } = props;

  const [prevCardId, setPrevCardId] = useState(card.id);
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [detailsCollapsed, setDetailsCollapsed] = useState(false);
  if (card.id !== prevCardId) {
    setPrevCardId(card.id);
    setPromptExpanded(false);
    setDetailsCollapsed(false);
  }

  const liveShell = linkedThread?.archivedAt === null ? (linkedThread.shell ?? null) : null;
  const hasLiveThread = liveShell !== null;
  const threadActivity = boardThreadActivity(liveShell);
  const agentStatus = projectBoardCardAgentStatus(card, threadActivity);
  const ready = isBoardLinkedThreadReadyToReview(card, liveShell);
  const isArchived = isProjectBoardCardArchived(card);
  const showReadyBadge = ready && agentStatus === null;
  const openBlockers = openProjectBoardBlockers(card, allCardsById);
  const firstBlocker = openBlockers[0] ?? null;
  const isBlocked = firstBlocker !== null;
  const extraBlockerCount = openBlockers.length > 1 ? openBlockers.length - 1 : 0;
  const firstBlockerRef = firstBlocker !== null ? formatProjectBoardCardRef(firstBlocker) : "";
  const firstBlockerColumn =
    firstBlocker !== null ? m(BOARD_COLUMN_LABELS[firstBlocker.column]) : "";
  const blockedTooltip =
    firstBlocker !== null
      ? extraBlockerCount > 0
        ? gt`Blocked by ${{ ref: firstBlockerRef }} (${{ column: firstBlockerColumn }}) +${{ count: extraBlockerCount }}`
        : gt`Blocked by ${{ ref: firstBlockerRef }} (${{ column: firstBlockerColumn }})`
      : null;

  const modelInstanceId =
    liveShell !== null
      ? (liveShell.runtime?.providerInstanceId ?? liveShell.modelSelection.instanceId)
      : null;
  const providerEntry =
    modelInstanceId !== null ? (providerEntryByInstanceId.get(modelInstanceId) ?? null) : null;
  const modelSlug = liveShell?.modelSelection.model ?? null;
  const selectedModel =
    modelSlug !== null
      ? providerEntry?.models.find((model) => model.slug === modelSlug)
      : undefined;
  const modelLabel =
    selectedModel !== undefined
      ? getTriggerDisplayModelName(selectedModel, providerEntry?.driverKind)
      : modelSlug;
  const agentLabel =
    providerEntry !== null && modelLabel !== null
      ? `${providerEntry.displayName} · ${modelLabel}`
      : (modelLabel ?? providerEntry?.displayName ?? null);

  let liveThreadRunning = false;
  let statusDotClass = "bg-muted-foreground/50";
  let statusLabel = gt({ context: "linked thread status" })`Idle`;
  if (liveShell !== null) {
    const rowStatus = resolveSidebarRowStatus(liveShell);
    if (rowStatus === "preparing" || rowStatus === "working") {
      liveThreadRunning = true;
      statusDotClass = "bg-info";
      statusLabel = gt({ context: "linked thread status" })`Running`;
    } else if (
      rowStatus === "input" ||
      rowStatus === "approval" ||
      rowStatus === "request" ||
      rowStatus === "waiting"
    ) {
      statusDotClass = "bg-warning";
      statusLabel = gt({ context: "linked thread status" })`Waiting for input`;
    } else if (rowStatus === "failed" || rowStatus === "limited") {
      statusDotClass = "bg-destructive";
      statusLabel = gt({ context: "linked thread status" })`Errored`;
    }
  }

  const environmentLabel =
    useEnvironmentPresentation(environmentId).presentation?.entry.target.label;
  const showRuntime =
    liveShell !== null &&
    (liveThreadRunning ||
      agentStatus === "running" ||
      agentStatus === "needs-input" ||
      agentStatus === "starting");
  const runtimeLabel =
    environmentLabel !== undefined
      ? gt`Running on ${{ environment: environmentLabel }}`
      : (agentLabel ?? statusLabel);

  const untitledThreadLabel = gt`Untitled thread`;
  const linkedThreadLabel =
    linkedThread !== null
      ? linkedThread.archivedAt !== null
        ? gt`${{ title: linkedThread.title.trim() || untitledThreadLabel }} (archived)`
        : linkedThread.title.trim() || untitledThreadLabel
      : null;

  const isReviewWithBranch =
    card.column === "review" && card.threadId !== null && card.branch !== null;
  const showStart =
    onStartThread !== undefined && (card.threadId === null || card.launchState === "failed");
  const showMarkReviewed = ready && canEdit && onMarkReviewed !== undefined;
  const showMarkDone = ready && canEdit && onMarkDone !== undefined && card.column !== "done";
  const showOpenDiff = isReviewWithBranch && linkedThread !== null;
  const showMerge = isReviewWithBranch && onMergeCard !== undefined;
  const showSendBack =
    card.column === "review" && card.threadId !== null && onSendBackCard !== undefined;
  const showSendBackToResolve =
    isReviewWithBranch &&
    card.mergeConflictAt !== null &&
    card.baseBranch !== null &&
    onSendBackToResolve !== undefined;
  const showRetry = agentStatus === "failed" && onRetryCard !== undefined;
  const showRemoveWorktree =
    card.column === "done" && liveShell?.worktreePath != null && onRemoveWorktree !== undefined;

  function openFullThread() {
    if (linkedThread === null) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, linkedThread.id)),
    });
  }

  function handleOpenDiff() {
    if (linkedThread === null) return;
    const ref = scopeThreadRef(environmentId, linkedThread.id);
    useRightPanelStore.getState().open(ref, "diff");
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(ref),
    });
  }

  const priorityLabel =
    card.priority === "high"
      ? gt`High priority`
      : card.priority === "medium"
        ? gt`Medium priority`
        : gt`Low priority`;
  const cardRefText = formatProjectBoardCardRef(card);

  const embeddedPanel: SideChatParentPanel | null =
    liveShell !== null
      ? {
          hostRef: scopeThreadRef(environmentId, liveShell.id),
          openToolDiff: handleOpenDiff,
          runShellCommand: openFullThread,
        }
      : null;

  const actionButtons = (
    <div
      className="flex flex-wrap items-center gap-1.5"
      data-testid="board-card-side-panel-actions"
    >
      {showStart ? (
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={isBlocked}
              data-testid="board-card-side-panel-start"
              onClick={() => onStartThread(card)}
            >
              <PlayIcon aria-hidden />
              <T context="board card side panel action, start agent">Start</T>
            </Button>
          }
          label={blockedTooltip ?? gt`Start thread`}
        />
      ) : null}
      {showSendBackToResolve ? (
        <Button
          type="button"
          size="xs"
          variant="destructive"
          onClick={() => onSendBackToResolve(card)}
        >
          <Undo2Icon aria-hidden />
          <T>Send back to resolve</T>
        </Button>
      ) : null}
      {showMerge && !showSendBackToResolve ? (
        <Button type="button" size="xs" variant="default" onClick={() => onMergeCard(card)}>
          <PullRequestGlyph.merged aria-hidden />
          <T context="board card action, merge branch">Merge</T>
        </Button>
      ) : null}
      {showOpenDiff ? (
        <Button type="button" size="xs" variant="outline" onClick={handleOpenDiff}>
          <FileDiffIcon aria-hidden />
          <T>Open diff</T>
        </Button>
      ) : null}
      {showSendBack ? (
        <Button type="button" size="xs" variant="outline" onClick={() => onSendBackCard(card)}>
          <Undo2Icon aria-hidden />
          <T>Send back</T>
        </Button>
      ) : null}
      {showRetry ? (
        <Button type="button" size="xs" variant="outline" onClick={() => onRetryCard(card)}>
          <RotateCcwIcon aria-hidden />
          <T>Retry</T>
        </Button>
      ) : null}
      {showMarkReviewed ? (
        <Button type="button" size="xs" variant="outline" onClick={() => onMarkReviewed(card)}>
          <CheckIcon aria-hidden />
          <T>Mark reviewed</T>
        </Button>
      ) : null}
      {showMarkDone ? (
        <Button type="button" size="xs" variant="outline" onClick={() => onMarkDone(card)}>
          <CheckCheckIcon aria-hidden />
          <T context="board card action, mark reviewed and move to done">Done</T>
        </Button>
      ) : null}
      {showRemoveWorktree ? (
        <Button type="button" size="xs" variant="outline" onClick={() => onRemoveWorktree(card)}>
          <FolderMinusIcon aria-hidden />
          <T>Remove worktree</T>
        </Button>
      ) : null}
      {canEdit ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-testid="board-card-side-panel-edit"
          onClick={() => onEdit(card)}
        >
          <PencilIcon aria-hidden />
          <T>Edit</T>
        </Button>
      ) : null}
    </div>
  );

  const detailsBody = (
    <div className="flex flex-col gap-3.5">
      <h2
        data-testid="board-card-side-panel-title"
        className="text-base font-semibold leading-snug text-foreground break-words"
      >
        {card.title}
      </h2>

      <div className="flex min-w-0 flex-col gap-1.5 text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1.5">
          <GitBranchIcon aria-hidden className="size-3.5 shrink-0 opacity-80" />
          <span className="truncate">
            {card.branch === null ? (
              <T>No branch yet</T>
            ) : card.baseBranch !== null ? (
              <T>
                <Var>{card.branch}</Var> · from <Var>{card.baseBranch}</Var>
              </T>
            ) : (
              card.branch
            )}
          </span>
        </span>

        {showRuntime ? (
          <span className="flex min-w-0 items-center gap-1.5">
            {providerEntry !== null ? (
              <ProviderInstanceIcon
                driverKind={providerEntry.driverKind}
                displayName={providerEntry.displayName}
                accentColor={providerEntry.accentColor}
                acpRegistryAgentId={providerEntry.acpRegistryAgentId}
                acpRegistryIconUrl={providerEntry.acpRegistryIconUrl}
                size="compact"
                className="shrink-0"
              />
            ) : (
              <span
                role="img"
                aria-label={statusLabel}
                className={cn(
                  "ml-1 mr-0.5 inline-block size-2 shrink-0 rounded-full",
                  statusDotClass,
                )}
              />
            )}
            <span className="truncate">{runtimeLabel}</span>
          </span>
        ) : null}

        {card.threadId !== null && (linkedThread !== null || card.launchState !== "failed") ? (
          <div className="min-w-0">
            {linkedThread !== null ? (
              <button
                type="button"
                onClick={openFullThread}
                className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <MessageSquareIcon aria-hidden className="size-3.5 shrink-0 opacity-80" />
                <span className="truncate">{linkedThreadLabel}</span>
                <ExternalLinkIcon aria-hidden className="size-3 shrink-0 opacity-70" />
              </button>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground/75">
                <MessageSquareIcon aria-hidden className="size-3.5 shrink-0 opacity-60" />
                <T>Thread unavailable</T>
              </span>
            )}
          </div>
        ) : null}
      </div>

      {card.launchState === "failed" && card.launchError !== null ? (
        <p className="rounded-xl border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
          {card.launchError}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        {milestone !== null ? (
          <span className="inline-flex h-6 max-w-full items-center gap-1 rounded-md border border-border px-1.5 text-xs font-medium text-foreground">
            <FlagIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{milestone.name}</span>
          </span>
        ) : null}
        {project !== null ? (
          <span className="inline-flex h-6 max-w-full items-center gap-1 rounded-md border border-border px-1.5 text-xs text-muted-foreground">
            <ProjectFavicon project={project} className="size-3.5 shrink-0" />
            <span className="truncate">{project.title}</span>
          </span>
        ) : null}
        {card.labels.map((label) => (
          <span
            key={label}
            className={cn(
              "inline-flex h-5 max-w-28 items-center rounded-full px-1.5 text-2xs font-medium",
              labelColorClass(label),
            )}
          >
            <span className="truncate">{label}</span>
          </span>
        ))}
        <span className="ml-auto shrink-0 whitespace-nowrap text-xs text-muted-foreground">
          <T>
            Updated <Var>{<RelativeTime timestamp={card.updatedAt} />}</Var>
          </T>
        </span>
      </div>

      {actionButtons}

      {card.blockedBy.length > 0 ? (
        <div className="flex flex-col gap-1.5" data-testid="board-card-side-panel-blockers">
          <span className="text-xs font-medium text-foreground">
            <T>Blocked by</T>
          </span>
          <ul className="flex flex-col gap-1">
            {card.blockedBy.map((blockerId) => {
              const blocker = allCardsById.get(blockerId);
              if (blocker === undefined) {
                return (
                  <li
                    key={blockerId}
                    className="flex items-center gap-2 rounded-lg border border-border/70 px-2.5 py-1.5 text-xs text-muted-foreground"
                  >
                    <HourglassIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
                    <span className="font-mono text-2xs">{blockerId}</span>
                  </li>
                );
              }
              const isResolved = blocker.column === "done";
              const blockerRef = formatProjectBoardCardRef(blocker);
              const blockerColLabel = m(BOARD_COLUMN_LABELS[blocker.column]);
              return (
                <li key={blockerId} className="list-none">
                  <button
                    type="button"
                    disabled={onSelectCard === undefined}
                    onClick={() => onSelectCard?.(blocker.id)}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-border/70 bg-muted/25 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
                  >
                    {isResolved ? (
                      <CheckIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-success-foreground"
                      />
                    ) : (
                      <HourglassIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                    )}
                    <span className="shrink-0 font-mono text-2xs uppercase text-muted-foreground">
                      {blockerRef}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-foreground">{blocker.title}</span>
                    <span className="shrink-0 text-2xs text-muted-foreground">
                      {blockerColLabel}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {card.checklist.length > 0 ? (
        <BoardChecklistEditor
          items={card.checklist}
          disabled={!canEdit}
          onEdit={(change) => {
            void editChecklist(card, change);
          }}
        />
      ) : null}

      {card.notes !== null && card.notes.trim().length > 0 ? (
        <div className="flex flex-col gap-1.5" data-testid="board-card-side-panel-notes">
          <span className="text-xs font-medium text-foreground">
            <T>Notes</T>
          </span>
          <div className="rounded-xl border border-border/70 bg-muted/30 px-3 py-2.5 text-sm text-foreground">
            <ChatMarkdown
              text={card.notes}
              cwd={undefined}
              environmentId={environmentId}
              className="text-sm"
            />
          </div>
        </div>
      ) : null}

      {card.prompt !== null && card.prompt.trim().length > 0 ? (
        <div className="flex flex-col gap-1.5" data-testid="board-card-side-panel-prompt">
          <button
            type="button"
            aria-expanded={promptExpanded}
            onClick={() => setPromptExpanded((current) => !current)}
            className="-ml-1 inline-flex w-fit cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none",
                !promptExpanded && "-rotate-90",
              )}
            />
            <T>Prompt</T>
          </button>
          {promptExpanded ? (
            <pre className="whitespace-pre-wrap break-words rounded-xl border border-border/70 bg-muted/40 p-3 font-mono text-xs text-muted-foreground">
              {card.prompt}
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  const panelBody = (
    <div
      data-testid="board-card-side-panel"
      className="flex min-h-0 flex-1 flex-col bg-background text-foreground"
    >
      <div
        data-testid="board-card-side-panel-header"
        className={cn(
          "flex shrink-0 items-center justify-between gap-2 border-b border-border/70 py-2",
          // Clear the app's fixed top-left sidebar toggle button on full-width mobile sheets.
          isMobileViewport ? "min-h-13 pl-15 pr-3" : "min-h-12 px-4",
        )}
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <span className="flex shrink-0 items-center gap-1.5">
            <span
              data-testid="board-card-side-panel-ref"
              className="font-mono text-2xs font-medium uppercase leading-4 tracking-wide text-muted-foreground"
            >
              {cardRefText}
            </span>
            {card.priority !== "none" ? (
              <span
                role="img"
                aria-label={priorityLabel}
                className={cn("size-1.5 shrink-0 rounded-full", PRIORITY_DOT_CLASS[card.priority])}
              />
            ) : null}
          </span>
          <BoardCardPill tone="neutral">{m(BOARD_COLUMN_LABELS[card.column])}</BoardCardPill>
          <ProjectBoardCardStatusPill status={agentStatus} queueRank={queueRank} />
          {showReadyBadge ? (
            <BoardCardPill tone="success" dot>
              <T>Ready to review</T>
            </BoardCardPill>
          ) : null}
          {firstBlocker !== null ? (
            <BoardCardPill tone="neutral" data-testid="board-card-side-panel-blocked-badge">
              <HourglassIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate">
                {extraBlockerCount > 0 ? (
                  <T>
                    Blocked by <Var>{firstBlockerRef}</Var> · <Var>{firstBlockerColumn}</Var> +
                    <Var>{extraBlockerCount}</Var>
                  </T>
                ) : (
                  <T>
                    Blocked by <Var>{firstBlockerRef}</Var> · <Var>{firstBlockerColumn}</Var>
                  </T>
                )}
              </span>
            </BoardCardPill>
          ) : null}
          {isArchived ? (
            <BoardCardPill tone="neutral">
              <ArchiveIcon aria-hidden className="size-3.5 shrink-0" />
              <T context="board card state">Archived</T>
            </BoardCardPill>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {hasLiveThread ? (
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-expanded={!detailsCollapsed}
                  aria-label={
                    detailsCollapsed ? gt`Expand card details` : gt`Collapse card details`
                  }
                  onClick={() => setDetailsCollapsed((current) => !current)}
                />
              }
              label={detailsCollapsed ? gt`Expand card details` : gt`Collapse card details`}
            >
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "transition-transform duration-150 ease-out motion-reduce:transition-none",
                  detailsCollapsed && "-rotate-90",
                )}
              />
            </SharedTooltipTrigger>
          ) : null}
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt({ context: "button, closes the panel" })`Close`}
                data-testid="board-card-side-panel-close"
                onClick={onClose}
              />
            }
            label={gt({ context: "button, closes the panel" })`Close`}
          >
            <XIcon aria-hidden />
          </SharedTooltipTrigger>
        </div>
      </div>

      {hasLiveThread ? (
        <>
          {detailsCollapsed ? (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4 py-2">
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
                {card.title}
              </span>
              {canEdit ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  data-testid="board-card-side-panel-edit"
                  onClick={() => onEdit(card)}
                >
                  <PencilIcon aria-hidden />
                  <T>Edit</T>
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="max-h-72 shrink-0 overflow-y-auto border-b border-border/70 px-4 py-3.5">
              {detailsBody}
            </div>
          )}
          {embeddedPanel !== null ? (
            <div
              data-side-chat-pane
              data-testid="board-card-side-panel-thread"
              className="flex min-h-0 flex-1 flex-col"
            >
              <BackgroundThreadContext value>
                <ComposerHandleContext value={null}>
                  <Suspense
                    fallback={
                      <div className="flex flex-1 flex-col gap-2.5 p-4">
                        <Skeleton className="h-4 w-32" />
                        <Skeleton className="h-16 w-full" />
                      </div>
                    }
                  >
                    <LazyChatView
                      key={liveShell.id}
                      environmentId={environmentId}
                      threadId={liveShell.id}
                      routeKind="server"
                      embedded={embeddedPanel}
                    />
                  </Suspense>
                </ComposerHandleContext>
              </BackgroundThreadContext>
            </div>
          ) : null}
        </>
      ) : (
        <ScrollArea className="min-h-0 flex-1">
          <div className="px-4 py-4">{detailsBody}</div>
        </ScrollArea>
      )}
    </div>
  );

  if (isMobileViewport) {
    return (
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <SheetPopup
          side="right"
          showCloseButton={false}
          className="w-full max-w-none"
          onKeyDown={(event) => {
            if (event.key === "Escape" && isEditableFocused(event.target)) {
              event.stopPropagation();
            }
          }}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>{card.title}</SheetTitle>
          </SheetHeader>
          {panelBody}
        </SheetPopup>
      </Sheet>
    );
  }

  return (
    <aside
      aria-label={card.title}
      className="board-panel-enter flex min-h-0 w-96 shrink-0 flex-col border-l border-border/70 bg-background lg:w-112 xl:w-120"
    >
      {panelBody}
    </aside>
  );
}
