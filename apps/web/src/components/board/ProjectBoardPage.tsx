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
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  applyProjectBoardMoves,
  type PendingProjectBoardMove,
} from "@t3tools/client-runtime/state/project-board";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  PROJECT_BOARD_COLUMNS,
  ProjectBoardCardId,
  ProjectId,
  type ProjectBoardCard,
  type ProjectBoardColumn,
  type ThreadId,
} from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import { T, useGT, useMessages, Var } from "gt-react";
import { CircleAlertIcon, KanbanIcon, PlusIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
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
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { ScrollArea } from "~/components/ui/scroll-area";
import { SidebarInset } from "~/components/ui/sidebar";
import { Skeleton } from "~/components/ui/skeleton";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { resolveShortcutCommand } from "~/keybindings";
import { useArchivedThreadSnapshots } from "~/lib/archivedThreadsState";
import { isEditableFocused } from "~/lib/editableFocus";
import { cn } from "~/lib/utils";
import { isModelPickerOpen } from "~/modelPickerVisibility";
import { useProject, useThreadShellsForProjectRefs } from "~/state/entities";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useEnvironmentQuery } from "~/state/query";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { BOARD_COLUMN_LABELS } from "./boardColumns";
import { ProjectBoardCardDialog, type ProjectBoardCardDraft } from "./ProjectBoardCardDialog";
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
} from "./projectBoardDnd";

type DialogState =
  | { readonly mode: "create"; readonly column: ProjectBoardColumn }
  | { readonly mode: "edit"; readonly card: ProjectBoardCard };

function commandErrorMessage(
  result: { readonly cause: Cause.Cause<unknown> },
  fallback: string,
): string {
  const failure = squashAtomCommandFailure(result);
  if (failure instanceof Error && failure.message.trim()) {
    return failure.message;
  }
  return fallback;
}

function isDraggedBelowOverCenter(event: DragOverEvent | DragEndEvent): boolean {
  const translated = event.active.rect.current.translated;
  const overRect = event.over?.rect;
  if (!translated || !overRect) return false;
  return translated.top + translated.height / 2 > overRect.top + overRect.height / 2;
}

function ProjectBoardColumnSection(props: {
  readonly environmentId: EnvironmentId;
  readonly column: ProjectBoardColumn;
  readonly columnLabel: string;
  readonly cards: ReadonlyArray<ProjectBoardCard>;
  readonly threadsById: ReadonlyMap<ThreadId, ProjectBoardLinkedThread>;
  readonly canCreate: boolean;
  readonly canEdit: boolean;
  readonly canMove: boolean;
  readonly canDelete: boolean;
  readonly onCreate: (column: ProjectBoardColumn) => void;
  readonly onEdit: (card: ProjectBoardCard) => void;
  readonly onMove: (card: ProjectBoardCard, column: ProjectBoardColumn) => void;
  readonly onDelete: (card: ProjectBoardCard) => void;
}) {
  const gt = useGT();
  const {
    environmentId,
    column,
    columnLabel,
    cards,
    threadsById,
    canCreate,
    canEdit,
    canMove,
    canDelete,
    onCreate,
    onEdit,
    onMove,
    onDelete,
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
        {canCreate ? (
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
              <p className="py-4 text-center text-xs text-muted-foreground">
                <T>No cards</T>
              </p>
            ) : (
              cards.map((card) => (
                <ProjectBoardCardItem
                  key={card.id}
                  environmentId={environmentId}
                  card={card}
                  linkedThread={card.threadId ? (threadsById.get(card.threadId) ?? null) : null}
                  canEdit={canEdit}
                  canMove={canMove}
                  canDelete={canDelete}
                  onEdit={onEdit}
                  onMove={onMove}
                  onDelete={onDelete}
                />
              ))
            )}
          </div>
        </SortableContext>
      </ScrollArea>
    </section>
  );
}

export function ProjectBoardPage(props: {
  readonly environmentId: string;
  readonly projectId: string;
  readonly openNewCard?: boolean;
  readonly onConsumedOpenNewCard?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const environmentId = EnvironmentId.make(props.environmentId);
  const projectId = ProjectId.make(props.projectId);
  const projectRef = scopeProjectRef(environmentId, projectId);

  const project = useProject(projectRef);
  const projectThreads = useThreadShellsForProjectRefs([projectRef]);
  const liveThreadsById = new Map(projectThreads.map((thread) => [thread.id, thread]));
  const linkableThreads = projectThreads
    .filter((thread) => thread.archivedAt === null)
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));

  const query = useEnvironmentQuery(
    projectBoardEnvironment.cards({ environmentId, input: { projectId } }),
  );
  const pendingMoves = useAtomValue(projectBoardEnvironment.pendingMoves(environmentId, projectId));
  const committedCards = applyProjectBoardMoves(query.data?.cards ?? [], pendingMoves);

  const hasMissingLinkedThread = committedCards.some(
    (card) => card.threadId !== null && !liveThreadsById.has(card.threadId),
  );
  const archived = useArchivedThreadSnapshots(hasMissingLinkedThread ? [environmentId] : []);
  const threadsById = new Map<ThreadId, ProjectBoardLinkedThread>(liveThreadsById);
  if (hasMissingLinkedThread) {
    const archivedThreads =
      archived.snapshots.find((entry) => entry.environmentId === environmentId)?.snapshot.threads ??
      [];
    for (const thread of archivedThreads) {
      if (thread.projectId === projectId && !threadsById.has(thread.id)) {
        threadsById.set(thread.id, thread);
      }
    }
  }

  const canCreate = useAtomValue(projectBoardEnvironment.createCard.permissionAtom(environmentId));
  const canEdit = useAtomValue(projectBoardEnvironment.updateCard.permissionAtom(environmentId));
  const canMove = useAtomValue(projectBoardEnvironment.moveCard.permissionAtom(environmentId));
  const canDelete = useAtomValue(projectBoardEnvironment.deleteCard.permissionAtom(environmentId));

  const createCard = useAtomCommand(projectBoardEnvironment.createCard);
  const updateCard = useAtomCommand(projectBoardEnvironment.updateCard);
  const moveCard = useAtomCommand(projectBoardEnvironment.moveCard);
  const deleteCard = useAtomCommand(projectBoardEnvironment.deleteCard);

  const [dialogState, setDialogState] = useState<DialogState | null>(null);
  const [dialogSession, setDialogSession] = useState(0);
  const [prevOpenNewCard, setPrevOpenNewCard] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [deletingCard, setDeletingCard] = useState<ProjectBoardCard | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [activeCardId, setActiveCardId] = useState<ProjectBoardCardId | null>(null);
  const [dragPreview, setDragPreview] = useState<PendingProjectBoardMove | null>(null);

  function openCreateDialog(column: ProjectBoardColumn) {
    setDialogSession((count) => count + 1);
    setDialogState({ mode: "create", column });
  }

  function openEditDialog(card: ProjectBoardCard) {
    setDialogSession((count) => count + 1);
    setDialogState({ mode: "edit", card });
  }

  const openNewCard = Boolean(props.openNewCard);
  if (openNewCard !== prevOpenNewCard) {
    setPrevOpenNewCard(openNewCard);
    if (openNewCard && canCreate) {
      setDialogSession((count) => count + 1);
      setDialogState({ mode: "create", column: "todo" });
    }
  }

  const clearOpenNewCardParam = useEffectEvent(() => {
    props.onConsumedOpenNewCard?.();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the external ?new=1 route search param after consuming it
  useEffect(() => {
    if (!openNewCard) return;
    clearOpenNewCardParam();
  }, [openNewCard]);

  const onBoardKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      isCommandPaletteOpen() ||
      isModelPickerOpen() ||
      !canCreate ||
      dialogState !== null ||
      deletingCard !== null
    ) {
      return;
    }
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (isEditableFocused(target) ||
        target.closest('[role="dialog"], [aria-modal="true"], [data-slot$="popup"]'))
    ) {
      return;
    }
    const command = resolveShortcutCommand(event, keybindings, {
      context: { boardPageOpen: true },
    });
    if (command !== "board.newCard") return;
    event.preventDefault();
    event.stopPropagation();
    openCreateDialog("todo");
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers a window keydown listener for the board.newCard shortcut
  useEffect(() => {
    window.addEventListener("keydown", onBoardKeyDown);
    return () => {
      window.removeEventListener("keydown", onBoardKeyDown);
    };
  }, []);

  const displayCards =
    dragPreview !== null ? applyProjectBoardMoves(committedCards, [dragPreview]) : committedCards;
  const activeCard =
    activeCardId !== null ? (displayCards.find((card) => card.id === activeCardId) ?? null) : null;
  const projectName = project?.title ?? gt`Project`;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  async function handleDialogSubmit(draft: ProjectBoardCardDraft): Promise<boolean> {
    if (dialogState === null) return false;
    setSubmitting(true);
    if (dialogState.mode === "create") {
      const result = await createCard({
        environmentId,
        input: {
          projectId,
          column: dialogState.column,
          title: draft.title,
          notes: draft.notes,
          threadId: draft.threadId,
        },
      });
      setSubmitting(false);
      if (result._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt`Could not add card`,
          description: commandErrorMessage(result, gt`Failed to add card.`),
        });
        return false;
      }
      return true;
    }

    const result = await updateCard({
      environmentId,
      input: {
        projectId,
        cardId: dialogState.card.id,
        title: draft.title,
        notes: draft.notes,
        threadId: draft.threadId,
      },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update card`,
        description: commandErrorMessage(result, gt`Failed to update card.`),
      });
      return false;
    }
    return true;
  }

  async function handleMoveCard(
    card: ProjectBoardCard,
    column: ProjectBoardColumn,
    beforeCardId: ProjectBoardCardId | null = null,
  ) {
    const result = await moveCard({
      environmentId,
      input: {
        projectId,
        cardId: card.id,
        column,
        beforeCardId,
      },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not move card`,
        description: commandErrorMessage(result, gt`Failed to move card.`),
      });
    }
  }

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
    void handleMoveCard(card, placement.column, placement.beforeCardId);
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

  async function handleConfirmDelete() {
    if (deletingCard === null) return;
    setDeletePending(true);
    const result = await deleteCard({
      environmentId,
      input: {
        projectId,
        cardId: deletingCard.id,
      },
    });
    setDeletePending(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not delete card`,
        description: commandErrorMessage(result, gt`Failed to delete card.`),
      });
      return;
    }
    setDeletingCard(null);
  }

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt`Board breadcrumb`}>
            <WorkspaceBreadcrumbItem>
              <span className="inline-flex min-w-0 items-center gap-2">
                {project ? <ProjectFavicon project={project} className="size-4 shrink-0" /> : null}
                <span className="truncate">{projectName}</span>
              </span>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T context="page title, project kanban board">Board</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="min-w-0 flex-1" />
          {canCreate && committedCards.length > 0 ? (
            <div className="flex items-center gap-1 [-webkit-app-region:no-drag]">
              <Button size="xs" variant="outline" onClick={() => openCreateDialog("todo")}>
                <PlusIcon aria-hidden />
                <T>Add card</T>
              </Button>
            </div>
          ) : null}
        </WorkspacePageHeader>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:overflow-hidden">
          {query.data === null && query.isPending ? (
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
          ) : query.data === null && query.error !== null ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <CircleAlertIcon aria-hidden />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>Could not load board</T>
                  </EmptyTitle>
                  <EmptyDescription>{query.error}</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button variant="outline" size="sm" onClick={query.refresh}>
                    <T>Retry</T>
                  </Button>
                </EmptyContent>
              </Empty>
            </div>
          ) : committedCards.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <KanbanIcon aria-hidden />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>No cards yet</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>Track pending work for this project.</T>
                  </EmptyDescription>
                </EmptyHeader>
                {canCreate ? (
                  <EmptyContent>
                    <Button size="sm" onClick={() => openCreateDialog("todo")}>
                      <PlusIcon aria-hidden />
                      <T>Add card</T>
                    </Button>
                  </EmptyContent>
                ) : null}
              </Empty>
            </div>
          ) : (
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
                    canCreate={canCreate}
                    canEdit={canEdit}
                    canMove={canMove}
                    canDelete={canDelete}
                    onCreate={openCreateDialog}
                    onEdit={openEditDialog}
                    onMove={(target, nextColumn) => void handleMoveCard(target, nextColumn)}
                    onDelete={setDeletingCard}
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
                    canEdit={canEdit}
                    canMove={canMove}
                    canDelete={canDelete}
                    onEdit={openEditDialog}
                    onMove={(target, nextColumn) => void handleMoveCard(target, nextColumn)}
                    onDelete={setDeletingCard}
                  />
                ) : null}
              </DragOverlay>
            </DndContext>
          )}
        </div>
      </div>

      {dialogState !== null ? (
        <ProjectBoardCardDialog
          key={`${dialogState.mode}:${dialogState.mode === "edit" ? dialogState.card.id : dialogState.column}:${dialogSession}`}
          open
          onOpenChange={(open) => {
            if (!open && !submitting) setDialogState(null);
          }}
          mode={dialogState.mode}
          column={dialogState.mode === "create" ? dialogState.column : dialogState.card.column}
          card={dialogState.mode === "edit" ? dialogState.card : null}
          threads={linkableThreads}
          threadsById={threadsById}
          submitting={submitting}
          onSubmit={handleDialogSubmit}
        />
      ) : null}

      <AlertDialog
        open={deletingCard !== null}
        onOpenChange={(open) => {
          if (!open && !deletePending) setDeletingCard(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Delete card?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deletingCard ? (
                <T>
                  This will permanently remove <Var>{deletingCard.title}</Var> from the board.
                </T>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              render={<Button type="button" variant="outline" disabled={deletePending} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              type="button"
              variant="destructive"
              disabled={deletePending}
              onClick={() => void handleConfirmDelete()}
            >
              <T>Delete</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SidebarInset>
  );
}
