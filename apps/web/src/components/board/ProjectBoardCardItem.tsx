import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { projectBoardCardThreadPrompt } from "@t3tools/client-runtime/state/project-board";
import {
  PROJECT_BOARD_COLUMNS,
  type EnvironmentId,
  type ProjectBoardCard,
  type ProjectBoardColumn,
  type ProjectBoardPriority,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowRightLeftIcon,
  CheckCheckIcon,
  CheckIcon,
  CopyIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
} from "lucide-react";
import { useId, type CSSProperties, type MouseEvent, type Ref } from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "~/components/chat/providerIconUtils";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { RelativeTime } from "~/components/RelativeTime";
import { resolveSidebarRowStatus } from "~/components/Sidebar.logic";
import type { SidebarProviderEntry } from "~/components/sidebar/SidebarThreadRow";
import { Badge } from "~/components/ui/badge";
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
import type { Project } from "~/types";
import { BOARD_COLUMN_LABELS } from "./boardColumns";
import { labelColorClass } from "./boardLabels";
import { isBoardLinkedThreadReadyToReview } from "./boardPreferences";

export interface ProjectBoardLinkedThread {
  readonly id: ThreadId;
  readonly title: string;
  readonly archivedAt: unknown;
  /** Present for live threads; archived snapshots omit it and show no model/status badge. */
  readonly shell?: EnvironmentThreadShell | undefined;
}

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();

const PRIORITY_EDGE_CLASS: Record<ProjectBoardPriority, string> = {
  none: "",
  low: "border-l-2 border-l-info",
  medium: "border-l-2 border-l-warning",
  high: "border-l-2 border-l-destructive",
};

interface ProjectBoardCardItemProps {
  readonly environmentId: EnvironmentId;
  readonly card: ProjectBoardCard;
  readonly linkedThread: ProjectBoardLinkedThread | null;
  readonly providerEntryByInstanceId?: ReadonlyMap<string, SidebarProviderEntry> | undefined;
  readonly project?: Project | null | undefined;
  readonly openOnClick?: boolean | undefined;
  readonly canEdit: boolean;
  readonly canMove: boolean;
  readonly canDelete: boolean;
  readonly onEdit: (card: ProjectBoardCard) => void;
  readonly onMove: (card: ProjectBoardCard, column: ProjectBoardColumn) => void;
  readonly onDelete: (card: ProjectBoardCard) => void;
  readonly onStartThread?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkReviewed?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkDone?: ((card: ProjectBoardCard) => void) | undefined;
}

function ProjectBoardCardSurface(
  props: ProjectBoardCardItemProps & {
    readonly cardRef?: Ref<HTMLElement>;
    readonly style?: CSSProperties;
    readonly isDragging?: boolean;
    readonly isOverlay?: boolean;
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
    providerEntryByInstanceId = EMPTY_PROVIDER_ENTRIES,
    project = null,
    openOnClick = false,
    canEdit,
    canMove,
    canDelete,
    onEdit,
    onMove,
    onDelete,
    onStartThread,
    onMarkReviewed,
    onMarkDone,
    cardRef,
    style,
    isDragging = false,
    isOverlay = false,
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
  const ready = isBoardLinkedThreadReadyToReview(card, liveShell);
  const showMarkReviewed = ready && canEdit && onMarkReviewed !== undefined;
  const showMarkDone =
    ready && canEdit && canMove && onMarkDone !== undefined && card.column !== "done";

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

  let linkedThreadRunning = false;
  let statusDotClass = "bg-muted-foreground/50";
  let statusLabel = gt({ context: "linked thread status" })`Idle`;
  if (liveShell !== null) {
    const rowStatus = resolveSidebarRowStatus(liveShell);
    if (rowStatus === "preparing" || rowStatus === "working") {
      linkedThreadRunning = true;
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

  function handleCopyPrompt() {
    copyToClipboard(projectBoardCardThreadPrompt(card), undefined);
  }

  function handleCardClick(event: MouseEvent<HTMLElement>) {
    if (!openOnClick || !canEdit || isOverlay) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest("button, a, [role='menuitem']")) {
      return;
    }
    onEdit(card);
  }

  return (
    <article
      ref={cardRef}
      style={style}
      data-testid="project-board-card"
      data-card-id={card.id}
      data-priority={card.priority}
      data-ready={ready ? "true" : undefined}
      onClick={openOnClick ? handleCardClick : undefined}
      {...(canMove ? dragAttributes : undefined)}
      {...(canMove ? dragListeners : undefined)}
      aria-labelledby={titleId}
      className={cn(
        "group/board-card relative flex flex-col gap-2 rounded-lg border border-border/70 [--board-card-surface:var(--card)] bg-(--board-card-surface) p-3 shadow-xs/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        PRIORITY_EDGE_CLASS[card.priority],
        ready &&
          "[--board-card-surface:color-mix(in_srgb,var(--success)_4%,var(--card))] ring-1 ring-success/50",
        !isOverlay &&
          !isDragging &&
          "transition-[transform,box-shadow] duration-150 hover:-translate-y-px hover:shadow-sm",
        canMove && "cursor-grab touch-none active:cursor-grabbing",
        !canMove && openOnClick && canEdit && "cursor-pointer",
        isDragging && "opacity-40",
        isOverlay && "rotate-1 cursor-grabbing border-ring/60 shadow-lg ring-1 ring-ring/40",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <h3
          id={titleId}
          className="min-w-0 flex-1 line-clamp-2 text-sm font-medium leading-snug text-foreground break-words"
        >
          {card.title}
        </h3>
        {!isOverlay ? (
          <div className="-mt-1 -mr-1 shrink-0" onPointerDown={(event) => event.stopPropagation()}>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Card actions for ${{ title: card.title }}`}
                  />
                }
              >
                <MoreHorizontalIcon aria-hidden />
              </MenuTrigger>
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
                {onStartThread !== undefined ? (
                  <MenuItem disabled={linkedThreadRunning} onClick={() => onStartThread(card)}>
                    <PlayIcon aria-hidden />
                    <T>Start thread</T>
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
          className="pointer-events-none absolute top-2 right-9 z-10 flex items-center gap-0.5 rounded-md bg-linear-to-r from-transparent via-(--board-card-surface) via-20% to-(--board-card-surface) pl-3 pr-0.5 opacity-0 transition-opacity group-hover/board-card:pointer-events-auto group-hover/board-card:opacity-100 group-focus-within/board-card:pointer-events-auto group-focus-within/board-card:opacity-100"
        >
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
          {onStartThread !== undefined ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={linkedThreadRunning}
                  aria-label={gt`Start thread`}
                  onClick={() => onStartThread(card)}
                />
              }
              label={gt`Start thread`}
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
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Move card ${{ title: card.title }}`}
                    title={gt`Move to`}
                  />
                }
              >
                <ArrowRightLeftIcon aria-hidden />
              </MenuTrigger>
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

      {card.notes ? (
        <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words">
          {card.notes}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5" data-testid="project-board-card-meta">
        {ready ? (
          <Badge variant="success" size="sm" data-testid="project-board-card-ready-pill">
            <T>Ready to review</T>
          </Badge>
        ) : null}
        {card.labels.length > 0 ? (
          <div className="flex flex-wrap gap-1" data-testid="project-board-card-labels">
            {card.labels.map((label) => (
              <span
                key={label}
                className={cn(
                  "inline-flex max-w-full items-center rounded-full px-1.5 py-0.5 text-2xs font-medium leading-none",
                  labelColorClass(label),
                )}
              >
                <span className="truncate">{label}</span>
              </span>
            ))}
          </div>
        ) : null}
        {liveShell !== null ? (
          <span
            data-testid="project-board-card-agent-badge"
            className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted/60 px-1.5 py-0.5 text-2xs text-muted-foreground"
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
            ) : null}
            {agentLabel !== null ? <span className="truncate">{agentLabel}</span> : null}
            <span
              role="img"
              aria-label={statusLabel}
              className={cn("inline-block size-2 shrink-0 rounded-full", statusDotClass)}
            />
          </span>
        ) : null}
        {project !== null ? (
          <span
            data-testid="project-board-card-project-chip"
            className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 text-2xs text-muted-foreground"
          >
            <ProjectFavicon project={project} className="size-3 shrink-0" />
            <span className="truncate">{project.title}</span>
          </span>
        ) : null}
        <span className="text-2xs text-muted-foreground/80">
          <T>
            updated <Var>{<RelativeTime timestamp={card.updatedAt} />}</Var>
          </T>
        </span>
      </div>

      {card.threadId !== null ? (
        <div>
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
              <MessageSquareIcon aria-hidden className="size-3 shrink-0 opacity-75" />
              <span className="truncate">{linkedThreadLabel}</span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground/75">
              <MessageSquareIcon aria-hidden className="size-3 shrink-0 opacity-60" />
              <T>Thread unavailable</T>
            </span>
          )}
        </div>
      ) : null}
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
