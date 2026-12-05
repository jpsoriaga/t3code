import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  applyProjectBoardMoves,
  type PendingProjectBoardMove,
} from "@t3tools/client-runtime/state/project-board";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  PROJECT_BOARD_COLUMNS,
  ProjectBoardCardId,
  type EnvironmentId,
  type ProjectBoardCard,
  type ProjectBoardColumn,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { FilterIcon, PlusIcon, TagIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { SidebarProviderEntry } from "~/components/sidebar/SidebarThreadRow";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { ScrollArea } from "~/components/ui/scroll-area";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Skeleton } from "~/components/ui/skeleton";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useAtomCommand } from "~/state/use-atom-command";
import type { Project } from "~/types";
import { BOARD_COLUMN_LABELS } from "./boardColumns";
import type { ProjectBoardCardDraft } from "./ProjectBoardCardDialog";
import {
  ProjectBoardCardItem,
  ProjectBoardCardOverlay,
  type ProjectBoardLinkedThread,
} from "./ProjectBoardCardItem";
import {
  boardColumnDroppableId,
  computeBoardCardDropPlacement,
  parseBoardColumnDroppableId,
  resolveBoardCardDrop,
  type ProjectBoardPlacement,
} from "./projectBoardDnd";

export function commandErrorMessage(
  result: { readonly cause: Cause.Cause<unknown> },
  fallback: string,
): string {
  const failure = squashAtomCommandFailure(result);
  if (failure instanceof Error && failure.message.trim()) {
    return failure.message;
  }
  return fallback;
}

export function useSaveBoardCard(environmentId: EnvironmentId) {
  const gt = useGT();
  const updateCard = useAtomCommand(projectBoardEnvironment.updateCard);
  const moveCardToProject = useAtomCommand(projectBoardEnvironment.moveCardToProject);

  async function save(card: ProjectBoardCard, draft: ProjectBoardCardDraft): Promise<boolean> {
    const projectChanged = draft.projectId !== undefined && draft.projectId !== card.projectId;
    const updateResult = await updateCard({
      environmentId,
      input: {
        projectId: card.projectId,
        cardId: card.id,
        title: draft.title,
        notes: draft.notes,
        prompt: draft.prompt,
        priority: draft.priority,
        labels: draft.labels,
        ...(projectChanged ? {} : { threadId: draft.threadId }),
      },
    });
    if (updateResult._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update card`,
        description: commandErrorMessage(updateResult, gt`Failed to update card.`),
      });
      return false;
    }

    if (projectChanged && draft.projectId !== undefined) {
      const moveResult = await moveCardToProject({
        environmentId,
        input: {
          cardId: card.id,
          projectId: draft.projectId,
          card: {
            ...card,
            title: draft.title,
            notes: draft.notes,
            prompt: draft.prompt,
            priority: draft.priority,
            labels: draft.labels,
          },
        },
      });
      if (moveResult._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt`Could not move card`,
          description: commandErrorMessage(moveResult, gt`Failed to move card.`),
        });
        return false;
      }
    }

    return true;
  }

  return save;
}

export function useReviewBoardCard(environmentId: EnvironmentId) {
  const gt = useGT();
  const updateCard = useAtomCommand(projectBoardEnvironment.updateCard);
  const moveCard = useAtomCommand(projectBoardEnvironment.moveCard);

  async function markReviewed(card: ProjectBoardCard): Promise<boolean> {
    const result = await updateCard({
      environmentId,
      input: {
        projectId: card.projectId,
        cardId: card.id,
        reviewed: true,
      },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not mark card reviewed`,
        description: commandErrorMessage(result, gt`Failed to update card.`),
      });
      return false;
    }
    return true;
  }

  async function markDone(card: ProjectBoardCard): Promise<boolean> {
    const reviewed = await markReviewed(card);
    if (!reviewed) return false;
    const moveResult = await moveCard({
      environmentId,
      input: {
        projectId: card.projectId,
        cardId: card.id,
        column: "done",
        beforeCardId: null,
      },
    });
    if (moveResult._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not move card`,
        description: commandErrorMessage(moveResult, gt`Failed to move card.`),
      });
      return false;
    }
    return true;
  }

  return { markReviewed, markDone };
}

export function BoardReadyToReviewBadge(props: { readonly count: number }) {
  const gt = useGT();
  if (props.count <= 0) return null;
  const label = gt`${plural(
    { count: props.count },
    {
      one: part`${{ count: props.count }} ready to review`,
      other: part`${{ count: props.count }} ready to review`,
    },
  )}`;
  return (
    <SharedTooltipTrigger
      render={
        <Badge
          variant="success"
          size="sm"
          data-testid="project-board-ready-count"
          aria-label={label}
        />
      }
      label={label}
    >
      <span className="hidden sm:inline">{label}</span>
      <span aria-hidden className="tabular-nums sm:hidden">
        {props.count}
      </span>
    </SharedTooltipTrigger>
  );
}

function isDraggedBelowOverCenter(event: DragOverEvent | DragEndEvent): boolean {
  const translated = event.active.rect.current.translated;
  const overRect = event.over?.rect;
  if (!translated || !overRect) return false;
  return translated.top + translated.height / 2 > overRect.top + overRect.height / 2;
}

export function collectBoardLabels(cards: ReadonlyArray<ProjectBoardCard>): ReadonlyArray<string> {
  const seen = new Map<string, string>();
  for (const card of cards) {
    for (const label of card.labels) {
      const key = label.toLowerCase();
      if (!seen.has(key)) {
        seen.set(key, label);
      }
    }
  }
  return [...seen.values()].toSorted((left, right) => left.localeCompare(right));
}

export function filterCardsByLabels(
  cards: ReadonlyArray<ProjectBoardCard>,
  selectedLabels: ReadonlyArray<string>,
): ReadonlyArray<ProjectBoardCard> {
  if (selectedLabels.length === 0) return cards;
  const selectedKeys = new Set(selectedLabels.map((label) => label.toLowerCase()));
  return cards.filter((card) => card.labels.some((label) => selectedKeys.has(label.toLowerCase())));
}

export interface BoardFilterOption {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
}

export function BoardMultiSelectFilter(props: {
  readonly icon: "project" | "label";
  readonly label: string;
  readonly options: ReadonlyArray<BoardFilterOption>;
  readonly selectedIds: ReadonlyArray<string>;
  readonly onToggle: (id: string) => void;
  readonly onClear: () => void;
  readonly testId: string;
}) {
  const { icon, label, options, selectedIds, onToggle, onClear, testId } = props;
  if (options.length === 0) return null;
  const selectedSet = new Set(selectedIds);
  const activeCount = options.filter((option) => selectedSet.has(option.id)).length;

  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <Button size="xs" variant="outline" aria-label={label} data-testid={testId}>
                {icon === "project" ? (
                  <FilterIcon aria-hidden className="size-3.5" />
                ) : (
                  <TagIcon aria-hidden className="size-3.5" />
                )}
                <span className="hidden sm:inline">{label}</span>
                {activeCount > 0 ? (
                  <Badge variant="secondary" size="sm">
                    {activeCount}
                  </Badge>
                ) : null}
              </Button>
            }
          />
        }
        label={label}
      />
      <MenuPopup align="end">
        {options.map((option) => (
          <MenuCheckboxItem
            key={option.id}
            checked={selectedSet.has(option.id)}
            closeOnClick={false}
            onCheckedChange={() => onToggle(option.id)}
          >
            <span className="inline-flex min-w-0 items-center gap-1.5">
              {option.icon}
              <span className="truncate">{option.label}</span>
            </span>
          </MenuCheckboxItem>
        ))}
        {activeCount > 0 ? (
          <>
            <MenuSeparator />
            <MenuItem onClick={onClear}>
              <T>Clear filters</T>
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

export function ProjectBoardSkeleton() {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-5 sm:p-6 md:grid-cols-3">
      {PROJECT_BOARD_COLUMNS.map((column) => (
        <div
          key={column}
          className="flex flex-col gap-3 rounded-xl border border-border/60 bg-muted/25 p-3"
        >
          <Skeleton className="h-5 w-24" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ))}
    </div>
  );
}

function ProjectBoardColumnSection(props: {
  readonly environmentId: EnvironmentId;
  readonly column: ProjectBoardColumn;
  readonly columnLabel: string;
  readonly cards: ReadonlyArray<ProjectBoardCard>;
  readonly threadsById: ReadonlyMap<ThreadId, ProjectBoardLinkedThread>;
  readonly providerEntryByInstanceId?: ReadonlyMap<string, SidebarProviderEntry> | undefined;
  readonly projectsById?: ReadonlyMap<ProjectId, Project> | undefined;
  readonly openOnClick?: boolean | undefined;
  readonly canCreate: boolean;
  readonly canEdit: boolean;
  readonly canMove: boolean;
  readonly canDelete: boolean;
  readonly onCreate?: ((column: ProjectBoardColumn) => void) | undefined;
  readonly onEdit: (card: ProjectBoardCard) => void;
  readonly onMove: (card: ProjectBoardCard, column: ProjectBoardColumn) => void;
  readonly onDelete: (card: ProjectBoardCard) => void;
  readonly onStartThread?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkReviewed?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkDone?: ((card: ProjectBoardCard) => void) | undefined;
}) {
  const gt = useGT();
  const {
    environmentId,
    column,
    columnLabel,
    cards,
    threadsById,
    providerEntryByInstanceId,
    projectsById,
    openOnClick = false,
    canCreate,
    canEdit,
    canMove,
    canDelete,
    onCreate,
    onEdit,
    onMove,
    onDelete,
    onStartThread,
    onMarkReviewed,
    onMarkDone,
  } = props;

  const { setNodeRef, isOver } = useDroppable({
    id: boardColumnDroppableId(column),
    disabled: !canMove,
  });

  return (
    <section
      ref={setNodeRef}
      aria-label={columnLabel}
      data-testid={`project-board-column-${column}`}
      className={cn(
        "flex min-h-0 flex-col rounded-xl border border-border/60 bg-muted/25",
        isOver && "border-ring/60 bg-muted/40",
      )}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate text-sm font-medium text-foreground">{columnLabel}</h2>
          <Badge variant="secondary" size="sm">
            {cards.length}
          </Badge>
        </div>
        {canCreate && onCreate !== undefined ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Add card to ${{ column: columnLabel }}`}
            onClick={() => onCreate(column)}
          >
            <PlusIcon aria-hidden />
          </Button>
        ) : null}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <SortableContext
          items={cards.map((card) => card.id)}
          strategy={verticalListSortingStrategy}
        >
          <div className="flex min-h-16 flex-col gap-2.5 px-3 pb-3">
            {cards.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border/70 px-3 py-6 text-center">
                <p className="text-xs text-muted-foreground">
                  <T>No cards</T>
                </p>
                {canCreate && onCreate !== undefined ? (
                  <Button size="xs" variant="ghost-muted" onClick={() => onCreate(column)}>
                    <PlusIcon aria-hidden />
                    <T>Add card</T>
                  </Button>
                ) : null}
              </div>
            ) : (
              cards.map((card) => (
                <ProjectBoardCardItem
                  key={card.id}
                  environmentId={environmentId}
                  card={card}
                  linkedThread={card.threadId ? (threadsById.get(card.threadId) ?? null) : null}
                  providerEntryByInstanceId={providerEntryByInstanceId}
                  project={projectsById ? (projectsById.get(card.projectId) ?? null) : null}
                  openOnClick={openOnClick}
                  canEdit={canEdit}
                  canMove={canMove}
                  canDelete={canDelete}
                  onEdit={onEdit}
                  onMove={onMove}
                  onDelete={onDelete}
                  onStartThread={onStartThread}
                  onMarkReviewed={onMarkReviewed}
                  onMarkDone={onMarkDone}
                />
              ))
            )}
          </div>
        </SortableContext>
      </ScrollArea>
    </section>
  );
}

export function ProjectBoardColumnsView(props: {
  readonly environmentId: EnvironmentId;
  readonly committedCards: ReadonlyArray<ProjectBoardCard>;
  readonly threadsById: ReadonlyMap<ThreadId, ProjectBoardLinkedThread>;
  readonly providerEntryByInstanceId?: ReadonlyMap<string, SidebarProviderEntry> | undefined;
  readonly projectsById?: ReadonlyMap<ProjectId, Project> | undefined;
  readonly openOnClick?: boolean | undefined;
  readonly canCreate: boolean;
  readonly canEdit: boolean;
  readonly canMove: boolean;
  readonly canDelete: boolean;
  readonly onCreate?: ((column: ProjectBoardColumn) => void) | undefined;
  readonly onEdit: (card: ProjectBoardCard) => void;
  readonly onMove: (card: ProjectBoardCard, column: ProjectBoardColumn) => void;
  readonly onDropCard: (
    card: ProjectBoardCard,
    placement: ProjectBoardPlacement,
    displayCards: ReadonlyArray<ProjectBoardCard>,
  ) => void;
  readonly onDelete: (card: ProjectBoardCard) => void;
  readonly onStartThread?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkReviewed?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkDone?: ((card: ProjectBoardCard) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const {
    environmentId,
    committedCards,
    threadsById,
    providerEntryByInstanceId,
    projectsById,
    openOnClick = false,
    canCreate,
    canEdit,
    canMove,
    canDelete,
    onCreate,
    onEdit,
    onMove,
    onDropCard,
    onDelete,
    onStartThread,
    onMarkReviewed,
    onMarkDone,
  } = props;

  const [activeCardId, setActiveCardId] = useState<ProjectBoardCardId | null>(null);
  const [dragPreview, setDragPreview] = useState<PendingProjectBoardMove | null>(null);

  const displayCards =
    dragPreview !== null ? applyProjectBoardMoves(committedCards, [dragPreview]) : committedCards;
  const activeCard =
    activeCardId !== null ? (displayCards.find((card) => card.id === activeCardId) ?? null) : null;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function handleDragStart(event: DragStartEvent) {
    if (!canMove) return;
    const cardId = ProjectBoardCardId.make(String(event.active.id));
    setActiveCardId(cardId);
    setDragPreview(null);
  }

  function handleDragOver(event: DragOverEvent) {
    if (!canMove || event.over === null) return;
    const cardId = ProjectBoardCardId.make(String(event.active.id));
    const overId = String(event.over.id);
    const currentCard = displayCards.find((card) => card.id === cardId);
    if (currentCard === undefined) return;
    const overColumn =
      parseBoardColumnDroppableId(overId) ??
      displayCards.find((card) => card.id === overId)?.column ??
      null;
    // Let SortableContext handle within-column displacement; only preview column changes.
    if (overColumn === null || overColumn === currentCard.column) return;
    const placement = computeBoardCardDropPlacement({
      displayCards,
      activeCardId: cardId,
      overId,
      isBelowOverCenter: isDraggedBelowOverCenter(event),
    });
    if (placement === null) return;
    setDragPreview({
      cardId,
      projectId: currentCard.projectId,
      column: placement.column,
      beforeCardId: placement.beforeCardId,
    });
  }

  function handleDragEnd(event: DragEndEvent) {
    const cardId = ProjectBoardCardId.make(String(event.active.id));
    const overId = event.over ? String(event.over.id) : null;
    const placement = canMove
      ? resolveBoardCardDrop({
          committedCards,
          displayCards,
          activeCardId: cardId,
          overId,
          isBelowOverCenter: isDraggedBelowOverCenter(event),
        })
      : null;
    setActiveCardId(null);
    setDragPreview(null);
    if (placement === null) return;
    const card = committedCards.find((item) => item.id === cardId);
    if (card === undefined) return;
    onDropCard(card, placement, displayCards);
  }

  function handleDragCancel() {
    setActiveCardId(null);
    setDragPreview(null);
  }

  const dndAnnouncements: Announcements = {
    onDragStart({ active }) {
      const card = committedCards.find((item) => item.id === active.id);
      return card ? gt`Picked up card ${{ title: card.title }}` : gt`Picked up card`;
    },
    onDragOver({ active, over }) {
      if (!over) return undefined;
      const card = committedCards.find((item) => item.id === active.id);
      const overId = String(over.id);
      const overColumn =
        parseBoardColumnDroppableId(overId) ??
        displayCards.find((item) => item.id === overId)?.column ??
        null;
      if (!card || !overColumn) return undefined;
      return gt`Card ${{ title: card.title }} is over ${{ column: m(BOARD_COLUMN_LABELS[overColumn]) }}`;
    },
    onDragEnd({ active, over }) {
      const card = committedCards.find((item) => item.id === active.id);
      if (!card || !over) return undefined;
      const overId = String(over.id);
      const overColumn =
        parseBoardColumnDroppableId(overId) ??
        displayCards.find((item) => item.id === overId)?.column ??
        null;
      if (!overColumn) return undefined;
      return gt`Dropped card ${{ title: card.title }} in ${{ column: m(BOARD_COLUMN_LABELS[overColumn]) }}`;
    },
    onDragCancel({ active }) {
      const card = committedCards.find((item) => item.id === active.id);
      return card
        ? gt`Dragging cancelled for card ${{ title: card.title }}`
        : gt`Dragging cancelled`;
    },
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      accessibility={{ announcements: dndAnnouncements }}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-5 sm:p-6 md:grid-cols-3 md:overflow-hidden">
        {PROJECT_BOARD_COLUMNS.map((column) => (
          <ProjectBoardColumnSection
            key={column}
            environmentId={environmentId}
            column={column}
            columnLabel={m(BOARD_COLUMN_LABELS[column])}
            cards={displayCards.filter((card) => card.column === column)}
            threadsById={threadsById}
            providerEntryByInstanceId={providerEntryByInstanceId}
            projectsById={projectsById}
            openOnClick={openOnClick}
            canCreate={canCreate}
            canEdit={canEdit}
            canMove={canMove}
            canDelete={canDelete}
            onCreate={onCreate}
            onEdit={onEdit}
            onMove={onMove}
            onDelete={onDelete}
            onStartThread={onStartThread}
            onMarkReviewed={onMarkReviewed}
            onMarkDone={onMarkDone}
          />
        ))}
      </div>
      <DragOverlay dropAnimation={null}>
        {activeCard !== null ? (
          <ProjectBoardCardOverlay
            environmentId={environmentId}
            card={activeCard}
            linkedThread={
              activeCard.threadId ? (threadsById.get(activeCard.threadId) ?? null) : null
            }
            providerEntryByInstanceId={providerEntryByInstanceId}
            project={projectsById ? (projectsById.get(activeCard.projectId) ?? null) : null}
            canEdit={canEdit}
            canMove={canMove}
            canDelete={canDelete}
            onEdit={onEdit}
            onMove={onMove}
            onDelete={onDelete}
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

export function ProjectBoardDeleteDialog(props: {
  readonly card: ProjectBoardCard | null;
  readonly pending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  const { card, pending, onOpenChange, onConfirm } = props;
  return (
    <AlertDialog
      open={card !== null}
      onOpenChange={(open) => {
        if (!open && !pending) onOpenChange(open);
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Delete card?</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {card ? (
              <T>
                This will permanently remove <Var>{card.title}</Var> from the board.
              </T>
            ) : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button type="button" variant="outline" disabled={pending} />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button type="button" variant="destructive" disabled={pending} onClick={onConfirm}>
            <T>Delete</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
