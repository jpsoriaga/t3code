import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  PROJECT_BOARD_COLUMNS,
  type EnvironmentId,
  type ProjectBoardCard,
  type ProjectBoardColumn,
  type ProjectBoardPriority,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowRightLeftIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";
import type { CSSProperties, MouseEvent, Ref } from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "~/components/chat/providerIconUtils";
import { ProjectFavicon } from "~/components/ProjectFavicon";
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
import { cn } from "~/lib/utils";
import type { Project } from "~/types";
import { BOARD_COLUMN_LABELS } from "./boardColumns";
import { labelColorClass } from "./boardLabels";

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
    cardRef,
    style,
    isDragging = false,
    isOverlay = false,
    dragAttributes,
    dragListeners,
  } = props;

  const otherColumns = PROJECT_BOARD_COLUMNS.filter((column) => column !== card.column);
  const showMenu = !isOverlay && (canEdit || canMove || canDelete);
  const untitledThreadLabel = gt`Untitled thread`;
  const linkedThreadLabel =
    linkedThread !== null
      ? linkedThread.archivedAt !== null
        ? gt`${{ title: linkedThread.title.trim() || untitledThreadLabel }} (archived)`
        : linkedThread.title.trim() || untitledThreadLabel
      : null;

  const liveShell = linkedThread?.shell ?? null;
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

  let statusDotClass = "bg-muted-foreground/50";
  let statusLabel = gt({ context: "linked thread status" })`Idle`;
  if (liveShell !== null) {
    const rowStatus = resolveSidebarRowStatus(liveShell);
    if (rowStatus === "preparing" || rowStatus === "working") {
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
      onClick={openOnClick ? handleCardClick : undefined}
      {...(canMove ? dragAttributes : undefined)}
      {...(canMove ? dragListeners : undefined)}
      className={cn(
        "flex flex-col gap-2 rounded-lg border border-border/70 bg-card p-3 shadow-xs/5",
        PRIORITY_EDGE_CLASS[card.priority],
        canMove && "cursor-grab touch-none active:cursor-grabbing",
        !canMove && openOnClick && canEdit && "cursor-pointer",
        isDragging && "opacity-40",
        isOverlay && "cursor-grabbing border-ring/60 shadow-md",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="min-w-0 flex-1 text-sm font-medium leading-snug text-foreground break-words">
          {card.title}
        </h3>
        {showMenu ? (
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
                {(canEdit || canMove) && canDelete ? <MenuSeparator /> : null}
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

      {project !== null || liveShell !== null ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {project !== null ? (
            <span
              data-testid="project-board-card-project-chip"
              className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 text-2xs text-muted-foreground"
            >
              <ProjectFavicon project={project} className="size-3 shrink-0" />
              <span className="truncate">{project.title}</span>
            </span>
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
        </div>
      ) : null}

      {card.notes ? (
        <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words">
          {card.notes}
        </p>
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

      {card.threadId !== null ? (
        <div className="pt-0.5">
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
              <MessageSquareIcon aria-hidden className="size-3.5 shrink-0 opacity-75" />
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
