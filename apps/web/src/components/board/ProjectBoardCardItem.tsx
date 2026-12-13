import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  projectBoardCardThreadPrompt,
  projectBoardNotesPreview,
} from "@t3tools/client-runtime/state/project-board";
import {
  formatProjectBoardCardRef,
  PROJECT_BOARD_COLUMNS,
  projectBoardCardAgentStatus,
  type EnvironmentId,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectBoardColumn,
  type ProjectBoardMilestone,
  type ProjectBoardPriority,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowRightLeftIcon,
  CheckCheckIcon,
  CheckIcon,
  CopyIcon,
  FileDiffIcon,
  FlagIcon,
  FolderMinusIcon,
  GitBranchIcon,
  HourglassIcon,
  ListMinusIcon,
  ListPlusIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  RotateCcwIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
import {
  Fragment,
  useId,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "~/components/chat/providerIconUtils";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { RelativeTime } from "~/components/RelativeTime";
import { resolveSidebarRowStatus } from "~/components/Sidebar.logic";
import type { SidebarProviderEntry } from "~/components/sidebar/SidebarThreadRow";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useEnvironmentQuery } from "~/state/query";
import type { Project } from "~/types";
import { BoardChecklistProgress } from "./BoardChecklist";
import { BOARD_COLUMN_LABELS } from "./boardColumns";
import { labelColorClass } from "./boardLabels";
import { boardThreadActivity, isBoardLinkedThreadReadyToReview } from "./boardPreferences";
import { BoardCardPill, ProjectBoardCardStatusPill } from "./ProjectBoardShared";
import { useEnvironmentPresentation } from "~/state/presentation";

export interface ProjectBoardLinkedThread {
  readonly id: ThreadId;
  readonly title: string;
  readonly archivedAt: unknown;
  /** Present for live threads; archived snapshots omit it and show no model/status badge. */
  readonly shell?: EnvironmentThreadShell | undefined;
}

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();

function CardDiffStats(props: {
  readonly environmentId: EnvironmentId;
  readonly cardId: ProjectBoardCardId;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    projectBoardEnvironment.cardDiffStats({
      environmentId: props.environmentId,
      input: { cardId: props.cardId },
    }),
  );
  const stats = query.data;
  if (stats === null || stats === undefined) return null;
  if (stats.filesChanged === 0 && stats.additions === 0 && stats.deletions === 0) {
    return (
      <span
        data-testid="project-board-card-diff-stats"
        className="inline-flex items-center text-2xs text-muted-foreground"
      >
        <T context="board card diff stats when branch has no changes">No changes</T>
      </span>
    );
  }
  const filesLabel = gt`${plural(
    { count: stats.filesChanged },
    {
      one: part`${{ count: stats.filesChanged }} file`,
      other: part`${{ count: stats.filesChanged }} files`,
    },
  )}`;
  return (
    <span
      data-testid="project-board-card-diff-stats"
      className="inline-flex items-center gap-1 font-mono text-2xs text-muted-foreground tabular-nums"
    >
      <span>{filesLabel}</span>
      <span aria-hidden>·</span>
      <span className="text-success-foreground">+{stats.additions}</span>
      <span className="text-destructive-foreground">−{stats.deletions}</span>
    </span>
  );
}

const PRIORITY_DOT_CLASS: Record<Exclude<ProjectBoardPriority, "none">, string> = {
  low: "bg-info",
  medium: "bg-warning",
  high: "bg-destructive",
};

function renderHighlightedText(text: string, query: string): ReactNode {
  const needle = query.trim();
  if (!needle) return text;
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: Array<{ readonly key: number; readonly node: ReactNode }> = [];
  let cursor = 0;
  let matchIndex = lowerText.indexOf(lowerNeedle, cursor);
  if (matchIndex === -1) return text;
  while (matchIndex !== -1) {
    if (matchIndex > cursor) {
      parts.push({ key: cursor, node: text.slice(cursor, matchIndex) });
    }
    const end = matchIndex + needle.length;
    parts.push({
      key: matchIndex,
      node: (
        <mark className="rounded-xs bg-warning/25 text-foreground">
          {text.slice(matchIndex, end)}
        </mark>
      ),
    });
    cursor = end;
    matchIndex = lowerText.indexOf(lowerNeedle, cursor);
  }
  if (cursor < text.length) {
    parts.push({ key: cursor, node: text.slice(cursor) });
  }
  return parts.map((segment) => <Fragment key={segment.key}>{segment.node}</Fragment>);
}

interface ProjectBoardCardItemProps {
  readonly environmentId: EnvironmentId;
  readonly card: ProjectBoardCard;
  readonly linkedThread: ProjectBoardLinkedThread | null;
  readonly milestone?: ProjectBoardMilestone | null | undefined;
  readonly openBlockers?: ReadonlyArray<ProjectBoardCard> | undefined;
  readonly isShaking?: boolean | undefined;
  readonly providerEntryByInstanceId?: ReadonlyMap<string, SidebarProviderEntry> | undefined;
  readonly project?: Project | null | undefined;
  readonly openOnClick?: boolean | undefined;
  readonly searchQuery?: string | undefined;
  readonly isArchived?: boolean | undefined;
  readonly canEdit: boolean;
  readonly canMove: boolean;
  readonly canDelete: boolean;
  readonly canArchive?: boolean | undefined;
  readonly onEdit: (card: ProjectBoardCard) => void;
  readonly onSelect?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMove: (card: ProjectBoardCard, column: ProjectBoardColumn) => void;
  readonly onDelete: (card: ProjectBoardCard) => void;
  readonly onArchive?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onRestore?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onStartThread?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkReviewed?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkDone?: ((card: ProjectBoardCard) => void) | undefined;
  readonly queueRank?: number | null | undefined;
  readonly onMergeCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onRemoveWorktree?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onSendBackCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onSendBackToResolve?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onRetryCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onQueueCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onUnqueueCard?: ((card: ProjectBoardCard) => void) | undefined;
  /** The card open in the side panel: outlined in the accent color. */
  readonly isSelected?: boolean | undefined;
}

function ProjectBoardCardSurface(
  props: ProjectBoardCardItemProps & {
    readonly cardRef?: Ref<HTMLElement>;
    readonly style?: CSSProperties;
    readonly isDragging?: boolean;
    readonly isOverlay?: boolean;
    readonly isExiting?: boolean;
    readonly dragAttributes?: ReturnType<typeof useSortable>["attributes"] | undefined;
    readonly dragListeners?: ReturnType<typeof useSortable>["listeners"] | undefined;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const titleId = useId();
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => {
      toastManager.add({
        type: "success",
        title: gt`Prompt copied`,
      });
    },
    onError: () => {
      toastManager.add({
        type: "error",
        title: gt`Could not copy prompt`,
      });
    },
  });
  const {
    environmentId,
    card,
    linkedThread,
    milestone = null,
    openBlockers = [],
    isShaking = false,
    providerEntryByInstanceId = EMPTY_PROVIDER_ENTRIES,
    project = null,
    openOnClick = false,
    searchQuery = "",
    isArchived = false,
    canEdit,
    canMove,
    canDelete,
    canArchive = false,
    onEdit,
    onSelect,
    onMove,
    onDelete,
    onArchive,
    onRestore,
    onStartThread,
    onMarkReviewed,
    onMarkDone,
    queueRank = null,
    onMergeCard,
    onRemoveWorktree,
    onSendBackCard,
    onSendBackToResolve,
    onRetryCard,
    onQueueCard,
    onUnqueueCard,
    isSelected = false,
    cardRef,
    style,
    isDragging = false,
    isOverlay = false,
    isExiting = false,
    dragAttributes,
    dragListeners,
  } = props;

  const otherColumns = PROJECT_BOARD_COLUMNS.filter((column) => column !== card.column);
  const untitledThreadLabel = gt`Untitled thread`;
  const linkedThreadLabel =
    linkedThread !== null
      ? linkedThread.archivedAt !== null
        ? gt`${{ title: linkedThread.title.trim() || untitledThreadLabel }} (archived)`
        : linkedThread.title.trim() || untitledThreadLabel
      : null;

  const liveShell = linkedThread?.shell ?? null;
  const threadActivity = boardThreadActivity(liveShell);
  const agentStatus = projectBoardCardAgentStatus(card, threadActivity);
  const ready = isBoardLinkedThreadReadyToReview(card, liveShell);
  const showReadyBadge = ready && agentStatus === null;
  const showMarkReviewed = ready && canEdit && onMarkReviewed !== undefined;
  const showMarkDone =
    ready && canEdit && canMove && onMarkDone !== undefined && card.column !== "done";
  const showArchiveAction =
    canArchive && card.column === "done" && !isArchived && onArchive !== undefined;
  const showRestoreAction = canArchive && isArchived && onRestore !== undefined;
  const isReviewWithBranch =
    card.column === "review" && card.threadId !== null && card.branch !== null;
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
  const showQueue =
    card.column === "todo" &&
    card.threadId === null &&
    card.queueOrder === null &&
    onQueueCard !== undefined;
  const showUnqueue = card.queueOrder !== null && onUnqueueCard !== undefined;

  function handleOpenDiff() {
    if (linkedThread === null) return;
    useRightPanelStore.getState().open(scopeThreadRef(environmentId, linkedThread.id), "diff");
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: linkedThread.id },
    });
  }

  const trimmedQuery = searchQuery.trim();
  const lowerQuery = trimmedQuery.toLowerCase();
  const notesPreview = card.notes ? projectBoardNotesPreview(card.notes) : [];
  const codeChipLabel = gt({
    context: "chip standing in for a code block in a card preview",
  })`code`;
  const matchingChecklistItem =
    lowerQuery.length > 0
      ? (card.checklist.find((item) => item.text.toLowerCase().includes(lowerQuery)) ?? null)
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
  const priorityLabel =
    card.priority === "high"
      ? gt`High priority`
      : card.priority === "medium"
        ? gt`Medium priority`
        : gt`Low priority`;
  const cardRefText = formatProjectBoardCardRef(card);
  const firstBlocker = openBlockers[0] ?? null;
  const extraBlockerCount = openBlockers.length > 1 ? openBlockers.length - 1 : 0;
  const isBlocked = firstBlocker !== null;
  const firstBlockerRef = firstBlocker !== null ? formatProjectBoardCardRef(firstBlocker) : "";
  const firstBlockerColumn =
    firstBlocker !== null ? m(BOARD_COLUMN_LABELS[firstBlocker.column]) : "";
  const blockedTooltip =
    firstBlocker !== null
      ? extraBlockerCount > 0
        ? gt`Blocked by ${{ ref: firstBlockerRef }} (${{ column: firstBlockerColumn }}) +${{ count: extraBlockerCount }}`
        : gt`Blocked by ${{ ref: firstBlockerRef }} (${{ column: firstBlockerColumn }})`
      : null;
  const startThreadLabel = gt`Start thread`;
  // A card's agent starts once; only a launch that failed can be started again.
  const showStart =
    onStartThread !== undefined && (card.threadId === null || card.launchState === "failed");

  function handleCopyPrompt() {
    copyToClipboard(projectBoardCardThreadPrompt(card), undefined);
  }

  function handleCardClick(event: MouseEvent<HTMLElement>) {
    if (!openOnClick || isOverlay) return;
    if (onSelect === undefined && !canEdit) return;
    const target = event.target;
    if (target instanceof Element && target.closest("button, a, [role='menuitem']")) {
      return;
    }
    if (onSelect !== undefined) {
      onSelect(card);
    } else {
      onEdit(card);
    }
  }

  return (
    <article
      ref={cardRef}
      style={style}
      data-testid={isExiting ? "project-board-card-exiting" : "project-board-card"}
      data-card-id={isExiting ? undefined : card.id}
      data-priority={card.priority}
      data-ready={ready ? "true" : undefined}
      data-archived={isArchived ? "true" : undefined}
      data-shaking={isShaking ? "true" : undefined}
      aria-hidden={isExiting ? true : undefined}
      tabIndex={isExiting || canMove ? undefined : 0}
      onClick={!isExiting && openOnClick ? handleCardClick : undefined}
      {...(!isExiting && canMove ? dragAttributes : undefined)}
      {...(!isExiting && canMove ? dragListeners : undefined)}
      aria-labelledby={isExiting ? undefined : titleId}
      data-selected={isSelected ? "true" : undefined}
      className={cn(
        "group/board-card relative flex flex-col gap-2.5 rounded-xl border border-border/70 [--board-card-surface:var(--card)] dark:[--board-card-surface:var(--background)] bg-(--board-card-surface) p-3.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        !isOverlay && !isExiting && "board-card-enter",
        isExiting && "board-card-exit pointer-events-none select-none",
        isShaking && "board-card-shake",
        isArchived && "opacity-65",
        showReadyBadge &&
          !isArchived &&
          "[--board-card-surface:color-mix(in_srgb,var(--success)_4%,var(--card))] dark:[--board-card-surface:color-mix(in_srgb,var(--success)_5%,var(--background))] border-success/50",
        isSelected && "border-primary ring-1 ring-primary",
        !isOverlay &&
          !isDragging &&
          !isExiting &&
          "transition-[transform,box-shadow,border-color] duration-150 ease-out hover:-translate-y-0.5 hover:shadow-md/10 motion-reduce:transition-none motion-reduce:hover:translate-y-0",
        !isOverlay && !isDragging && !isExiting && !isSelected && "hover:border-border",
        !isExiting && canMove && "cursor-grab touch-none active:cursor-grabbing",
        !isExiting &&
          !canMove &&
          openOnClick &&
          (onSelect !== undefined || canEdit) &&
          "cursor-pointer",
        isDragging && "opacity-40",
        isOverlay && "rotate-1 cursor-grabbing border-ring/60 shadow-lg ring-1 ring-ring/40",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span
              data-testid="project-board-card-ref"
              className="font-mono text-2xs font-medium uppercase leading-4 tracking-wide text-muted-foreground"
            >
              {renderHighlightedText(cardRefText, trimmedQuery)}
            </span>
            {card.priority !== "none" ? (
              <span
                role="img"
                aria-label={priorityLabel}
                data-testid="project-board-card-priority"
                className={cn("size-1.5 shrink-0 rounded-full", PRIORITY_DOT_CLASS[card.priority])}
              />
            ) : null}
          </span>
          <h3
            id={titleId}
            className="mt-1 line-clamp-2 text-sm font-semibold leading-5 text-foreground break-words"
          >
            {renderHighlightedText(card.title, trimmedQuery)}
          </h3>
        </div>
        {!isOverlay ? (
          <div
            className="-mt-1.5 -mr-1.5 shrink-0"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <Menu>
              <SharedTooltipTrigger
                render={
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt`Card actions for ${{ title: card.title }}`}
                      />
                    }
                  />
                }
                label={gt`Card actions`}
              >
                <MoreHorizontalIcon aria-hidden />
              </SharedTooltipTrigger>
              <MenuPopup align="end">
                {showMarkReviewed ? (
                  <MenuItem onClick={() => onMarkReviewed(card)}>
                    <CheckIcon aria-hidden />
                    <T>Mark reviewed</T>
                  </MenuItem>
                ) : null}
                {showMarkDone ? (
                  <MenuItem onClick={() => onMarkDone(card)}>
                    <CheckCheckIcon aria-hidden />
                    <T context="board card action, mark reviewed and move to done">Done</T>
                  </MenuItem>
                ) : null}
                {showMarkReviewed || showMarkDone ? <MenuSeparator /> : null}
                {showStart ? (
                  <MenuItem
                    disabled={isBlocked}
                    title={blockedTooltip ?? undefined}
                    onClick={() => onStartThread?.(card)}
                  >
                    <PlayIcon aria-hidden />
                    <T>Start thread</T>
                  </MenuItem>
                ) : null}
                {showQueue ? (
                  <MenuItem
                    data-testid="project-board-card-queue"
                    onClick={() => onQueueCard(card)}
                  >
                    <ListPlusIcon aria-hidden />
                    <T context="board card action, add to run queue">Queue</T>
                  </MenuItem>
                ) : null}
                {showUnqueue ? (
                  <MenuItem
                    data-testid="project-board-card-unqueue"
                    onClick={() => onUnqueueCard(card)}
                  >
                    <ListMinusIcon aria-hidden />
                    <T context="board card action, remove from run queue">Un-queue</T>
                  </MenuItem>
                ) : null}
                {showRetry ? (
                  <MenuItem onClick={() => onRetryCard(card)}>
                    <RotateCcwIcon aria-hidden />
                    <T>Retry</T>
                  </MenuItem>
                ) : null}
                {showOpenDiff ? (
                  <MenuItem onClick={handleOpenDiff}>
                    <FileDiffIcon aria-hidden />
                    <T>Open diff</T>
                  </MenuItem>
                ) : null}
                {showMerge ? (
                  <MenuItem onClick={() => onMergeCard(card)}>
                    <PullRequestGlyph.merged aria-hidden />
                    <T context="board card action, merge branch">Merge</T>
                  </MenuItem>
                ) : null}
                {showSendBackToResolve ? (
                  <MenuItem onClick={() => onSendBackToResolve(card)}>
                    <Undo2Icon aria-hidden />
                    <T>Send back to resolve</T>
                  </MenuItem>
                ) : null}
                {showSendBack ? (
                  <MenuItem onClick={() => onSendBackCard(card)}>
                    <Undo2Icon aria-hidden />
                    <T>Send back</T>
                  </MenuItem>
                ) : null}
                {showRemoveWorktree ? (
                  <MenuItem onClick={() => onRemoveWorktree(card)}>
                    <FolderMinusIcon aria-hidden />
                    <T>Remove worktree</T>
                  </MenuItem>
                ) : null}
                <MenuItem onClick={handleCopyPrompt}>
                  <CopyIcon aria-hidden />
                  <T>Copy prompt</T>
                </MenuItem>
                {canEdit ? (
                  <MenuItem onClick={() => onEdit(card)}>
                    <PencilIcon aria-hidden />
                    <T>Edit</T>
                  </MenuItem>
                ) : null}
                {canMove ? (
                  <MenuSub>
                    <MenuSubTrigger>
                      <ArrowRightLeftIcon aria-hidden />
                      <T>Move to</T>
                    </MenuSubTrigger>
                    <MenuSubPopup>
                      {otherColumns.map((column) => (
                        <MenuItem key={column} onClick={() => onMove(card, column)}>
                          {m(BOARD_COLUMN_LABELS[column])}
                        </MenuItem>
                      ))}
                    </MenuSubPopup>
                  </MenuSub>
                ) : null}
                {showArchiveAction ? (
                  <MenuItem onClick={() => onArchive(card)}>
                    <ArchiveIcon aria-hidden />
                    <T context="board card action, archive done card">Archive</T>
                  </MenuItem>
                ) : null}
                {showRestoreAction ? (
                  <MenuItem onClick={() => onRestore(card)}>
                    <ArchiveRestoreIcon aria-hidden />
                    <T context="board card action, restore archived card">Restore</T>
                  </MenuItem>
                ) : null}
                {canDelete ? <MenuSeparator /> : null}
                {canDelete ? (
                  <MenuItem variant="destructive" onClick={() => onDelete(card)}>
                    <Trash2Icon aria-hidden />
                    <T>Delete</T>
                  </MenuItem>
                ) : null}
              </MenuPopup>
            </Menu>
          </div>
        ) : null}
      </div>

      {!isOverlay ? (
        <div
          onPointerDown={(event) => event.stopPropagation()}
          className="pointer-events-none absolute top-2 right-10 z-10 flex items-center gap-0.5 rounded-md bg-linear-to-r from-transparent via-(--board-card-surface) via-20% to-(--board-card-surface) pl-3 pr-0.5 opacity-0 transition-opacity group-hover/board-card:pointer-events-auto group-hover/board-card:opacity-100 group-focus-within/board-card:pointer-events-auto group-focus-within/board-card:opacity-100 motion-reduce:transition-none"
        >
          {showRestoreAction ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Restore card ${{ title: card.title }}`}
                  onClick={() => onRestore(card)}
                />
              }
              label={gt({ context: "board card action, restore archived card" })`Restore`}
            >
              <ArchiveRestoreIcon aria-hidden />
            </SharedTooltipTrigger>
          ) : null}
          {showMarkReviewed ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Mark reviewed`}
                  onClick={() => onMarkReviewed(card)}
                />
              }
              label={gt`Mark reviewed`}
            >
              <CheckIcon aria-hidden />
            </SharedTooltipTrigger>
          ) : null}
          {showMarkDone ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Mark done`}
                  onClick={() => onMarkDone(card)}
                />
              }
              label={gt({ context: "board card action, mark reviewed and move to done" })`Done`}
            >
              <CheckCheckIcon aria-hidden />
            </SharedTooltipTrigger>
          ) : null}
          {showStart ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={isBlocked}
                  aria-label={blockedTooltip ?? startThreadLabel}
                  onClick={() => onStartThread?.(card)}
                />
              }
              label={blockedTooltip ?? startThreadLabel}
            >
              <PlayIcon aria-hidden />
            </SharedTooltipTrigger>
          ) : null}
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Copy prompt`}
                onClick={handleCopyPrompt}
              />
            }
            label={gt`Copy prompt`}
          >
            <CopyIcon aria-hidden />
          </SharedTooltipTrigger>
          {canMove ? (
            <Menu>
              <SharedTooltipTrigger
                render={
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt`Move card ${{ title: card.title }}`}
                      />
                    }
                  />
                }
                label={gt`Move to`}
              >
                <ArrowRightLeftIcon aria-hidden />
              </SharedTooltipTrigger>
              <MenuPopup align="end">
                {otherColumns.map((column) => (
                  <MenuItem key={column} onClick={() => onMove(card, column)}>
                    {m(BOARD_COLUMN_LABELS[column])}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      ) : null}

      {notesPreview.length > 0 ? (
        <p
          data-testid="project-board-card-notes"
          className="-mt-1 line-clamp-1 text-xs leading-relaxed text-muted-foreground break-words"
        >
          {notesPreview.map((part, index) => (
            <Fragment key={part.line}>
              {index > 0 ? " " : null}
              {part.type === "code" ? (
                <span
                  data-testid="project-board-card-notes-code"
                  className="inline-block rounded-sm bg-muted px-1 align-[1px] font-mono text-2xs leading-4 text-muted-foreground"
                >
                  {codeChipLabel}
                </span>
              ) : (
                renderHighlightedText(part.text, trimmedQuery)
              )}
            </Fragment>
          ))}
        </p>
      ) : null}

      {matchingChecklistItem !== null ? (
        <p
          data-testid="project-board-card-checklist-match"
          className="truncate text-2xs text-muted-foreground"
        >
          <T>
            Checklist: <Var>{renderHighlightedText(matchingChecklistItem.text, trimmedQuery)}</Var>
          </T>
        </p>
      ) : null}

      <div className="flex min-w-0 flex-col gap-1.5 text-xs text-muted-foreground">
        <span data-testid="project-board-card-branch" className="flex min-w-0 items-center gap-1.5">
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
          {isReviewWithBranch && !isOverlay && !isExiting ? (
            <span className="ml-auto shrink-0">
              <CardDiffStats environmentId={environmentId} cardId={card.id} />
            </span>
          ) : null}
        </span>
        {showRuntime ? (
          <span
            data-testid="project-board-card-agent-badge"
            className="flex min-w-0 items-center gap-1.5"
          >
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
        {!showRuntime &&
        card.threadId !== null &&
        (linkedThread !== null || card.launchState !== "failed") ? (
          <div className="min-w-0">
            {linkedThread !== null ? (
              <button
                type="button"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: { environmentId, threadId: linkedThread.id },
                  })
                }
                className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <MessageSquareIcon aria-hidden className="size-3.5 shrink-0 opacity-80" />
                <span className="truncate">{linkedThreadLabel}</span>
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
        <p
          data-testid="project-board-card-launch-error"
          className="line-clamp-2 text-xs text-destructive-foreground"
        >
          {card.launchError}
        </p>
      ) : null}

      {agentStatus !== null || isArchived || showReadyBadge || firstBlocker !== null ? (
        <div className="flex flex-wrap items-center gap-1.5" data-testid="project-board-card-meta">
          <ProjectBoardCardStatusPill status={agentStatus} queueRank={queueRank} />
          {isArchived ? (
            <BoardCardPill tone="neutral" data-testid="project-board-card-archived-badge">
              <ArchiveIcon aria-hidden className="size-3.5 shrink-0" />
              <T context="board card state">Archived</T>
            </BoardCardPill>
          ) : null}
          {showReadyBadge ? (
            <BoardCardPill tone="success" dot data-testid="project-board-card-ready-pill">
              <T>Ready to review</T>
            </BoardCardPill>
          ) : null}
          {firstBlocker !== null ? (
            <BoardCardPill tone="neutral" data-testid="project-board-card-blocked-badge">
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
        </div>
      ) : null}

      {!isOverlay &&
      !isExiting &&
      (showOpenDiff ||
        showMerge ||
        showSendBackToResolve ||
        showSendBack ||
        showRetry ||
        showRemoveWorktree) ? (
        <div
          onPointerDown={(event) => event.stopPropagation()}
          className="flex flex-wrap items-center gap-1.5 pt-0.5"
        >
          {showSendBackToResolve ? (
            <Button
              type="button"
              size="xs"
              variant="destructive"
              data-testid="project-board-card-send-back-resolve"
              onClick={() => onSendBackToResolve(card)}
            >
              <Undo2Icon aria-hidden />
              <T>Send back to resolve</T>
            </Button>
          ) : null}
          {showMerge && !showSendBackToResolve ? (
            <Button
              type="button"
              size="xs"
              variant="default"
              data-testid="project-board-card-merge"
              onClick={() => onMergeCard(card)}
            >
              <PullRequestGlyph.merged aria-hidden />
              <T context="board card action, merge branch">Merge</T>
            </Button>
          ) : null}
          {showOpenDiff ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="project-board-card-open-diff"
              onClick={handleOpenDiff}
            >
              <FileDiffIcon aria-hidden />
              <T>Open diff</T>
            </Button>
          ) : null}
          {showSendBack ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="project-board-card-send-back"
              onClick={() => onSendBackCard(card)}
            >
              <Undo2Icon aria-hidden />
              <T>Send back</T>
            </Button>
          ) : null}
          {showRetry ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="project-board-card-retry"
              onClick={() => onRetryCard(card)}
            >
              <RotateCcwIcon aria-hidden />
              <T>Retry</T>
            </Button>
          ) : null}
          {showRemoveWorktree ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="project-board-card-remove-worktree"
              onClick={() => onRemoveWorktree(card)}
            >
              <FolderMinusIcon aria-hidden />
              <T>Remove worktree</T>
            </Button>
          ) : null}
        </div>
      ) : null}

      <div
        className="flex min-w-0 items-end justify-between gap-2"
        data-testid="project-board-card-footer"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {milestone !== null ? (
            <span
              data-testid="project-board-card-milestone-chip"
              className="inline-flex h-6 min-w-0 max-w-full items-center gap-1 rounded-md border border-border px-1.5 text-xs font-medium text-foreground"
            >
              <FlagIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{milestone.name}</span>
            </span>
          ) : null}
          {project !== null ? (
            <span
              data-testid="project-board-card-project-chip"
              className="inline-flex h-6 min-w-0 max-w-full items-center gap-1 rounded-md border border-border px-1.5 text-xs text-muted-foreground"
            >
              <ProjectFavicon project={project} className="size-3.5 shrink-0" />
              <span className="truncate">{project.title}</span>
            </span>
          ) : null}
          {card.labels.map((label) => {
            const labelMatches = lowerQuery.length > 0 && label.toLowerCase().includes(lowerQuery);
            return (
              <span
                key={label}
                data-testid="project-board-card-label"
                data-search-match={labelMatches ? "true" : undefined}
                className={cn(
                  "inline-flex h-5 max-w-24 items-center rounded-full px-1.5 text-2xs font-medium",
                  labelColorClass(label),
                  labelMatches && "ring-1 ring-warning/80",
                )}
              >
                <span className="truncate">{label}</span>
              </span>
            );
          })}
          <BoardChecklistProgress items={card.checklist} />
        </div>
        <span className="shrink-0 whitespace-nowrap pb-0.5 text-xs text-muted-foreground">
          <T>
            Updated <Var>{<RelativeTime timestamp={card.updatedAt} />}</Var>
          </T>
        </span>
      </div>
    </article>
  );
}

export function ProjectBoardCardItem(props: ProjectBoardCardItemProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.card.id,
    disabled: !props.canMove,
  });

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition: isDragging ? undefined : transition,
  };

  return (
    <ProjectBoardCardSurface
      {...props}
      cardRef={setNodeRef}
      style={style}
      isDragging={isDragging}
      dragAttributes={attributes}
      dragListeners={listeners}
    />
  );
}

export function ProjectBoardCardOverlay(props: ProjectBoardCardItemProps) {
  return <ProjectBoardCardSurface {...props} isOverlay />;
}

export function ProjectBoardExitingCard(props: ProjectBoardCardItemProps) {
  return <ProjectBoardCardSurface {...props} isExiting />;
}
