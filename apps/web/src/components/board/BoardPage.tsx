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
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  PROJECT_BOARD_CARD_TITLE_MAX_LENGTH,
  PROJECT_BOARD_COLUMNS,
  ProjectId,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectBoardColumn,
  type ProjectBoardMoveCardInput,
  type ProjectBoardUpdateCardInput,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "~/components/ui/select";
import { SidebarInset } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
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

const ALL_PROJECTS = "all";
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

/** One project's board, or every project's when `projectId` is null. */
export function BoardPage(props: {
  readonly environmentId: string;
  readonly projectId: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const environmentId = EnvironmentId.make(props.environmentId);
  const projects = useProjects()
    .filter((project) => project.environmentId === environmentId)
    .toSorted((left, right) => left.title.localeCompare(right.title));
  const projectsById = new Map(projects.map((project) => [project.id, project]));
  const boardProject =
    props.projectId === null ? null : (projectsById.get(ProjectId.make(props.projectId)) ?? null);

  const query = useEnvironmentQuery(projectBoardEnvironment.cards({ environmentId, input: {} }));
  const pendingMoves = useAtomValue(projectBoardEnvironment.pendingMoves(environmentId));
  const canEdit = useAtomValue(projectBoardEnvironment.updateCard.permissionAtom(environmentId));
  const createCard = useAtomCommand(projectBoardEnvironment.createCard);
  const updateCard = useAtomCommand(projectBoardEnvironment.updateCard);
  const moveCard = useAtomCommand(projectBoardEnvironment.moveCard);
  const deleteCard = useAtomCommand(projectBoardEnvironment.deleteCard);

  const [search, setSearch] = useState("");
  const [openCardId, setOpenCardId] = useState<ProjectBoardCardId | null>(null);
  const [adding, setAdding] = useState<{ column: ProjectBoardColumn; text: string } | null>(null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<ProjectBoardMoveCardInput | null>(null);
  const [lastProjectId, setLastProjectId] = useLocalStorage(
    `t3code:board-all-projects-last-project:v1:${environmentId}`,
    null,
    NullableProjectId,
  );
  const newCardProjectId =
    props.projectId !== null
      ? (boardProject?.id ?? null)
      : lastProjectId !== null && projectsById.has(lastProjectId)
        ? lastProjectId
        : (projects[0]?.id ?? null);

  const allCards = applyProjectBoardMoves(query.data?.cards ?? [], pendingMoves);
  const needle = search.trim().toLowerCase();
  const boardCards = allCards.filter(
    (card) =>
      (props.projectId === null || card.projectId === props.projectId) &&
      `${card.ref}\n${card.title}\n${card.notes}`.toLowerCase().includes(needle),
  );
  const shownCards =
    dragPreview === null ? boardCards : placeProjectBoardCard(boardCards, dragPreview);
  const draggedCard = shownCards.find((card) => card.id === draggedId);
  const openCard = allCards.find((card) => card.id === openCardId);
  const cardProject = (card: ProjectBoardCard) =>
    props.projectId === null ? (projectsById.get(card.projectId) ?? null) : null;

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
          <h1 className="min-w-0 [-webkit-app-region:no-drag]">
            <Select
              value={props.projectId ?? ALL_PROJECTS}
              onValueChange={(value) => {
                if (value === null) return;
                void (value === ALL_PROJECTS
                  ? navigate({ to: "/board/$environmentId", params: { environmentId } })
                  : navigate({
                      to: "/board/$environmentId/$projectId",
                      params: { environmentId, projectId: value },
                    }));
              }}
            >
              <SelectTrigger variant="ghost" size="sm" data-testid="board-project-switcher">
                <span className="flex min-w-0 items-center gap-2 text-foreground">
                  {boardProject !== null ? (
                    <ProjectFavicon project={boardProject} className="size-4 shrink-0" />
                  ) : null}
                  <span className="truncate font-semibold">
                    {props.projectId === null ? gt`All projects` : boardProject?.title}
                  </span>
                </span>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                <SelectItem value={ALL_PROJECTS}>
                  <T>All projects</T>
                </SelectItem>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    <span className="flex min-w-0 items-center gap-2">
                      <ProjectFavicon project={project} className="size-4 shrink-0" />
                      <span className="truncate">{project.title}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </h1>
          <div className="ml-auto w-52 min-w-28 shrink [-webkit-app-region:no-drag]">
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
                          project={cardProject(card)}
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
                        projects={props.projectId === null ? projects : null}
                        projectId={newCardProjectId}
                        onProjectChange={setLastProjectId}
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
                  <BoardCardFace card={draggedCard} project={cardProject(draggedCard)} />
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
        )}
      </div>

      {openCard !== undefined ? (
        <BoardCardDialog
          key={openCard.id}
          card={openCard}
          projects={projects}
          canEdit={canEdit}
          onSave={(patch) => saveCard(openCard.id, patch)}
          onDelete={() => removeCard(openCard)}
          onClose={() => setOpenCardId(null)}
        />
      ) : null}
    </SidebarInset>
  );
}
