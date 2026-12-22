import { useAtomValue } from "@effect/atom-react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragOverEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  applyProjectBoardMoves,
  placeProjectBoardCard,
} from "@t3tools/client-runtime/state/project-board";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  PROJECT_BOARD_CARD_TITLE_MAX_LENGTH,
  PROJECT_BOARD_COLUMNS,
  ProjectId,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectBoardColumn,
  type ProjectBoardMoveCardInput,
  type ProjectBoardPicture,
  type ProjectBoardUpdateCardInput,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { SidebarInset } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { useProjects } from "~/state/entities";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { BoardAddCardBox, BoardAddCardButton } from "./BoardAddCard";
import { BoardCard, BoardCardFace } from "./BoardCard";
import { BoardCardDialog } from "./BoardCardDialog";
import { BoardColumn } from "./BoardColumn";
import { boardCollisionDetection, boardDropTarget, columnOfDroppable } from "./boardDnd";
import { BOARD_COLUMN_LABELS } from "./boardLabels";
import { uploadBoardPicture } from "./boardPictures";

const NullableProjectId = Schema.NullOr(ProjectId);
const KEYBOARD_CODES = { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] };

function isBelow(event: DragOverEvent | DragEndEvent): boolean {
  const dragged = event.active.rect.current.translated;
  const over = event.over?.rect;
  return (
    dragged != null &&
    over !== undefined &&
    dragged.top + dragged.height / 2 > over.top + over.height / 2
  );
}

/** The one board, with every project's cards. */
export function BoardPage(props: { readonly environmentId: string }) {
  const gt = useGT();
  const m = useMessages();
  const environmentId = EnvironmentId.make(props.environmentId);
  const projects = useProjects()
    .filter((project) => project.environmentId === environmentId)
    .toSorted((left, right) => left.title.localeCompare(right.title));
  const projectsById = new Map(projects.map((project) => [project.id, project]));

  const query = useEnvironmentQuery(projectBoardEnvironment.cards({ environmentId, input: {} }));
  const pendingMoves = useAtomValue(projectBoardEnvironment.pendingMoves(environmentId));
  const canEdit = useAtomValue(projectBoardEnvironment.updateCard.permissionAtom(environmentId));
  const createCard = useAtomCommand(projectBoardEnvironment.createCard);
  const updateCard = useAtomCommand(projectBoardEnvironment.updateCard);
  const moveCard = useAtomCommand(projectBoardEnvironment.moveCard);
  const deleteCard = useAtomCommand(projectBoardEnvironment.deleteCard);
  const addPicture = useAtomCommand(projectBoardEnvironment.addPicture);
  const removePicture = useAtomCommand(projectBoardEnvironment.removePicture);

  const [search, setSearch] = useState("");
  const [pickedFilter, setPickedFilter] = useState<ProjectId | null>(null);
  const [openCardId, setOpenCardId] = useState<ProjectBoardCardId | null>(null);
  const [adding, setAdding] = useState<{ column: ProjectBoardColumn; text: string } | null>(null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<ProjectBoardMoveCardInput | null>(null);
  const [lastProjectId, setLastProjectId] = useLocalStorage(
    `t3code:board-all-projects-last-project:v1:${environmentId}`,
    null,
    NullableProjectId,
  );

  const allCards = applyProjectBoardMoves(query.data?.cards ?? [], pendingMoves);
  const projectIdsWithCards = new Set(allCards.map((card) => card.projectId));
  const filterProjects = projects.filter((project) => projectIdsWithCards.has(project.id));
  // A filter whose project has no cards left has no icon to turn it off with.
  const filterId = filterProjects.find((project) => project.id === pickedFilter)?.id ?? null;
  const newCardProjectId =
    filterId ??
    (lastProjectId !== null && projectsById.has(lastProjectId)
      ? lastProjectId
      : (projects[0]?.id ?? null));
  const needle = search.trim().toLowerCase();
  const boardCards = allCards.filter(
    (card) =>
      (filterId === null || card.projectId === filterId) &&
      `${card.ref}\n${card.title}\n${card.notes}`.toLowerCase().includes(needle),
  );
  const shownCards =
    dragPreview === null ? boardCards : placeProjectBoardCard(boardCards, dragPreview);
  const draggedCard = shownCards.find((card) => card.id === draggedId);
  const openCard = allCards.find((card) => card.id === openCardId);

  function reportFailure(
    title: string,
    result: Parameters<typeof squashAtomCommandFailure>[0],
  ): void {
    const failure = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title,
      description: failure instanceof Error ? failure.message : undefined,
    });
  }

  async function addCard() {
    const text = adding?.text.trim() ?? "";
    if (adding === null || newCardProjectId === null || text === "") return;
    const { column } = adding;
    setAdding({ column, text: "" });
    setLastProjectId(newCardProjectId);
    const result = await createCard({
      environmentId,
      input: {
        projectId: newCardProjectId,
        column,
        title: text.slice(0, PROJECT_BOARD_CARD_TITLE_MAX_LENGTH).trim(),
        // Text too long for a title is kept whole in the notes.
        ...(text.length > PROJECT_BOARD_CARD_TITLE_MAX_LENGTH ? { notes: text } : {}),
      },
    });
    if (result._tag !== "Failure") return;
    setAdding((current) => ({
      column: current?.column ?? column,
      text: current?.text ? `${text}\n${current.text}` : text,
    }));
    reportFailure(gt`Could not add card`, result);
  }

  async function saveCard(
    cardId: ProjectBoardCardId,
    patch: Omit<ProjectBoardUpdateCardInput, "cardId">,
  ): Promise<boolean> {
    const result = await updateCard({ environmentId, input: { cardId, ...patch } });
    if (result._tag !== "Failure") return true;
    reportFailure(gt`Could not save card`, result);
    return false;
  }

  async function removeCard(card: ProjectBoardCard): Promise<boolean> {
    const confirmed = await readLocalApi()?.dialogs.confirm(
      gt`Delete card ${{ cardRef: card.ref }}? This cannot be undone.`,
    );
    if (!confirmed) return false;
    const result = await deleteCard({ environmentId, input: { cardId: card.id } });
    if (result._tag !== "Failure") return true;
    reportFailure(gt`Could not delete card`, result);
    return false;
  }

  async function addCardPicture(cardId: ProjectBoardCardId, file: File): Promise<void> {
    const upload = await settlePromise(() => uploadBoardPicture(environmentId, file));
    const result =
      upload._tag === "Failure"
        ? upload
        : await addPicture({ environmentId, input: { cardId, picture: upload.value } });
    if (result._tag === "Failure") reportFailure(gt`Could not add picture`, result);
  }

  async function removeCardPicture(cardId: ProjectBoardCardId, picture: ProjectBoardPicture) {
    const confirmed = await readLocalApi()?.dialogs.confirm(
      gt`Remove this picture? This cannot be undone.`,
    );
    if (!confirmed) return;
    const result = await removePicture({ environmentId, input: { cardId, pictureId: picture.id } });
    if (result._tag === "Failure") reportFailure(gt`Could not remove picture`, result);
  }

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: KEYBOARD_CODES,
    }),
  );

  function dropTarget(event: DragOverEvent | DragEndEvent): ProjectBoardMoveCardInput | null {
    const card = shownCards.find((candidate) => candidate.id === event.active.id);
    if (card === undefined || event.over === null) return null;
    return boardDropTarget({
      cards: shownCards,
      cardId: card.id,
      overId: String(event.over.id),
      below: isBelow(event),
    });
  }

  function handleDragOver(event: DragOverEvent) {
    const target = dropTarget(event);
    // Within a column the sortable list already previews the order.
    if (target === null || target.column === draggedCard?.column) return;
    setDragPreview(target);
  }

  async function handleDragEnd(event: DragEndEvent) {
    const target = dropTarget(event);
    endDrag();
    if (target === null) return;
    const before = boardCards.map((card) => `${card.id}:${card.column}`).join();
    const after = placeProjectBoardCard(boardCards, target);
    if (after.map((card) => `${card.id}:${card.column}`).join() === before) return;
    const result = await moveCard({ environmentId, input: target });
    if (result._tag === "Failure") reportFailure(gt`Could not move card`, result);
  }

  function endDrag() {
    setDraggedId(null);
    setDragPreview(null);
  }

  const cardTitle = (id: string | number) => shownCards.find((card) => card.id === id)?.title ?? "";
  const announceOver = ({ active, over }: Pick<DragOverEvent, "active" | "over">) => {
    const column = over === null ? null : columnOfDroppable(shownCards, String(over.id));
    if (column === null) return undefined;
    return gt`Card ${{ title: cardTitle(active.id) }} is over ${{ column: m(BOARD_COLUMN_LABELS[column]) }}`;
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => gt`Picked up card ${{ title: cardTitle(active.id) }}`,
    onDragOver: announceOver,
    onDragEnd: ({ active, over }) => {
      const column = over === null ? null : columnOfDroppable(shownCards, String(over.id));
      if (column === null) return undefined;
      return gt`Dropped card ${{ title: cardTitle(active.id) }} in ${{ column: m(BOARD_COLUMN_LABELS[column]) }}`;
    },
    onDragCancel: ({ active }) =>
      gt`Dragging cancelled for card ${{ title: cardTitle(active.id) }}`,
  };

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron}>
          <h1 className="shrink-0 font-semibold">
            <T>Board</T>
          </h1>
          <div
            role="group"
            aria-label={gt`Filter by project`}
            className="flex min-w-0 gap-1 overflow-x-auto [-webkit-app-region:no-drag] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {filterProjects.map((project) => (
              <SharedTooltipTrigger
                key={project.id}
                side="bottom"
                label={project.title}
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={project.title}
                    aria-pressed={filterId === project.id}
                    data-pressed={filterId === project.id ? "" : undefined}
                    onClick={() => setPickedFilter(filterId === project.id ? null : project.id)}
                  />
                }
              >
                <span
                  className={cn(
                    "flex",
                    filterId !== null && filterId !== project.id && "opacity-40",
                  )}
                >
                  <ProjectFavicon project={project} className="size-4 shrink-0" />
                </span>
              </SharedTooltipTrigger>
            ))}
          </div>
          <div className="ml-auto w-52 min-w-28 shrink-99 [-webkit-app-region:no-drag]">
            <InputGroup>
              <InputGroupAddon>
                <SearchIcon aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                size="sm"
                aria-label={gt`Search board`}
                placeholder={gt`Search board`}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </InputGroup>
          </div>
        </WorkspacePageHeader>

        {query.data === null ? (
          query.error !== null ? (
            <div role="alert" className="flex flex-col items-center gap-3 p-10 text-sm">
              <T>Could not load board</T>
              <Button size="sm" variant="outline" onClick={query.refresh}>
                <T>Retry</T>
              </Button>
            </div>
          ) : null
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={boardCollisionDetection}
            accessibility={{ announcements }}
            onDragStart={(event) => setDraggedId(String(event.active.id))}
            onDragOver={handleDragOver}
            onDragEnd={(event) => void handleDragEnd(event)}
            onDragCancel={endDrag}
          >
            <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4 sm:p-6">
              {PROJECT_BOARD_COLUMNS.map((column) => {
                const cards = shownCards.filter((card) => card.column === column);
                return (
                  <BoardColumn key={column} column={column} count={cards.length}>
                    <SortableContext items={cards} strategy={verticalListSortingStrategy}>
                      {cards.map((card) => (
                        <BoardCard
                          key={card.id}
                          card={card}
                          project={projectsById.get(card.projectId)}
                          canEdit={canEdit}
                          onOpen={() => setOpenCardId(card.id)}
                        />
                      ))}
                    </SortableContext>
                    {!canEdit || newCardProjectId === null ? null : adding?.column === column ? (
                      <BoardAddCardBox
                        text={adding.text}
                        onTextChange={(text) => setAdding({ column, text })}
                        cardCount={cards.length}
                        projects={projects}
                        projectId={newCardProjectId}
                        onProjectChange={(projectId) => {
                          setLastProjectId(projectId);
                          // Under another project's filter the new card would be hidden.
                          setPickedFilter(null);
                        }}
                        onSave={() => void addCard()}
                        onClose={() => setAdding(null)}
                      />
                    ) : (
                      <BoardAddCardButton
                        column={column}
                        onClick={() => setAdding({ column, text: "" })}
                      />
                    )}
                  </BoardColumn>
                );
              })}
            </div>
            <DragOverlay dropAnimation={null}>
              {draggedCard !== undefined ? (
                <div className="rounded-lg bg-background shadow-lg">
                  <BoardCardFace
                    card={draggedCard}
                    project={projectsById.get(draggedCard.projectId)}
                  />
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
        )}
      </div>

      {openCard !== undefined ? (
        <BoardCardDialog
          key={openCard.id}
          environmentId={environmentId}
          card={openCard}
          projects={projects}
          canEdit={canEdit}
          onSave={(patch) => saveCard(openCard.id, patch)}
          onAddPicture={(file) => addCardPicture(openCard.id, file)}
          onRemovePicture={(picture) => void removeCardPicture(openCard.id, picture)}
          onDelete={() => removeCard(openCard)}
          onClose={() => setOpenCardId(null)}
        />
      ) : null}
    </SidebarInset>
  );
}
