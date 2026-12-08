import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  applyProjectBoardArchiveEdits,
  applyProjectBoardChecklistEdits,
  applyProjectBoardMoves,
  applyProjectBoardProjectMoves,
  isProjectBoardCardArchived,
  projectBoardCardMatchesSearch,
  type ParsedProjectBoardQuickAdd,
} from "@t3tools/client-runtime/state/project-board";
import {
  defaultProjectBoardCardPrefix,
  EnvironmentId,
  openProjectBoardBlockers,
  ProjectId,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectBoardColumn,
  type ProjectBoardMilestone,
  type ProjectBoardMilestoneId,
  type ThreadId,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, Var } from "gt-react";
import {
  CircleAlertIcon,
  FlagIcon,
  HashIcon,
  KanbanIcon,
  LayoutGridIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { sidebarProviderEntriesAtom } from "~/components/Sidebar";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { SidebarInset } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { resolveShortcutCommand } from "~/keybindings";
import { useArchivedThreadSnapshots } from "~/lib/archivedThreadsState";
import { isEditableFocused } from "~/lib/editableFocus";
import { isModelPickerOpen } from "~/modelPickerVisibility";
import { useProject, useProjects, useThreadShellsForProjectRefs } from "~/state/entities";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useEnvironmentQuery } from "~/state/query";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { ProjectBoardCardDialog, type ProjectBoardCardDraft } from "./ProjectBoardCardDialog";
import type { ProjectBoardLinkedThread } from "./ProjectBoardCardItem";
import { registerActiveBoardCopyHandler } from "./boardActionBus";
import {
  boardAllProjectsLastProjectStorageKey,
  isBoardLinkedThreadReadyToReview,
} from "./boardPreferences";
import {
  ProjectBoardMilestonesDialog,
  ProjectBoardPrefixDialog,
} from "./ProjectBoardSettingsDialogs";
import {
  BoardCopyMarkdownButton,
  BoardMultiSelectFilter,
  BoardReadyToReviewBadge,
  BoardSearchInput,
  collectBoardLabels,
  commandErrorMessage,
  filterCardsByLabels,
  ProjectBoardArchiveAllDialog,
  ProjectBoardColumnsView,
  ProjectBoardDeleteDialog,
  ProjectBoardSkeleton,
  useArchiveBoardCard,
  useBlockedMoveFeedback,
  useCopyBoardMarkdown,
  useReviewBoardCard,
  useSaveBoardCard,
} from "./ProjectBoardShared";
import { useStartBoardCardThread } from "./useStartBoardCardThread";

type DialogState =
  | { readonly mode: "create"; readonly column: ProjectBoardColumn }
  | { readonly mode: "edit"; readonly card: ProjectBoardCard };

const StringArraySchema = Schema.Array(Schema.String);
const NullableProjectIdSchema = Schema.NullOr(ProjectId);

export function ProjectBoardPage(props: {
  readonly environmentId: string;
  readonly projectId: string;
  readonly openNewCard?: boolean;
  readonly onConsumedOpenNewCard?: () => void;
}) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const environmentId = EnvironmentId.make(props.environmentId);
  const projectId = ProjectId.make(props.projectId);
  const projectRef = scopeProjectRef(environmentId, projectId);
  const providerEntryByInstanceId = providerEntriesByEnvironment.get(environmentId);

  const project = useProject(projectRef);
  const allProjects = useProjects();
  const environmentProjects = allProjects.filter(
    (candidate) => candidate.environmentId === environmentId,
  );
  const projectThreads = useThreadShellsForProjectRefs([projectRef]);
  const liveThreadsById = new Map(projectThreads.map((thread) => [thread.id, thread]));
  const linkableThreads = projectThreads
    .filter((thread) => thread.archivedAt === null)
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));

  const query = useEnvironmentQuery(
    projectBoardEnvironment.cards({ environmentId, input: { projectId } }),
  );
  const settingsQuery = useEnvironmentQuery(
    projectBoardEnvironment.projectSettings({ environmentId, input: {} }),
  );
  const projectSettingsEntry =
    settingsQuery.data?.projects.find((entry) => entry.projectId === projectId) ?? null;
  const projectCardPrefix =
    projectSettingsEntry?.cardPrefix ?? defaultProjectBoardCardPrefix(project?.title ?? "");
  const projectMilestones = projectSettingsEntry?.milestones ?? [];
  const milestonesByProject = new Map<ProjectId, ReadonlyArray<ProjectBoardMilestone>>([
    [projectId, projectMilestones],
  ]);
  const milestonesById = new Map<ProjectBoardMilestoneId, ProjectBoardMilestone>(
    projectMilestones.map((milestone) => [milestone.id, milestone]),
  );
  const pendingMoves = useAtomValue(projectBoardEnvironment.pendingMoves(environmentId));
  const pendingProjectMoves = useAtomValue(
    projectBoardEnvironment.pendingProjectMoves(environmentId),
  );
  const pendingChecklistEdits = useAtomValue(
    projectBoardEnvironment.pendingChecklistEdits(environmentId),
  );
  const pendingArchiveEdits = useAtomValue(
    projectBoardEnvironment.pendingArchiveEdits(environmentId),
  );
  const afterProjectMoves = applyProjectBoardProjectMoves(
    applyProjectBoardArchiveEdits(
      applyProjectBoardChecklistEdits(query.data?.cards ?? [], pendingChecklistEdits),
      pendingArchiveEdits,
    ),
    pendingProjectMoves,
    projectId,
  );
  const committedCards = applyProjectBoardMoves(afterProjectMoves, pendingMoves);
  const allCardsById = new Map<ProjectBoardCardId, ProjectBoardCard>(
    committedCards.map((card) => [card.id, card]),
  );

  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [showArchived, setShowArchived] = useLocalStorage(
    `t3code:board-show-archived:${environmentId}:${projectId}`,
    false,
    Schema.Boolean,
  );
  const [, setStoredLastProjectId] = useLocalStorage(
    boardAllProjectsLastProjectStorageKey(environmentId),
    null,
    NullableProjectIdSchema,
  );

  const availableLabels = collectBoardLabels(committedCards);
  const [storedSelectedLabels, setStoredSelectedLabels] = useLocalStorage(
    `t3code:board-label-filter:${environmentId}:${projectId}`,
    [],
    StringArraySchema,
  );
  const availableLabelKeys = new Set(availableLabels.map((label) => label.toLowerCase()));
  const selectedLabels = storedSelectedLabels.filter((label) =>
    availableLabelKeys.has(label.toLowerCase()),
  );
  const labelFilteredCards = filterCardsByLabels(committedCards, selectedLabels);
  const trimmedSearch = searchQuery.trim();
  const searchFilteredCards = trimmedSearch
    ? labelFilteredCards.filter((card) => projectBoardCardMatchesSearch(card, trimmedSearch))
    : labelFilteredCards;
  const archivedDoneCount = searchFilteredCards.reduce(
    (total, card) => total + (card.column === "done" && isProjectBoardCardArchived(card) ? 1 : 0),
    0,
  );
  const visibleCards = showArchived
    ? searchFilteredCards
    : searchFilteredCards.filter((card) => !isProjectBoardCardArchived(card));
  const visibleNonArchivedDoneCards = visibleCards.filter(
    (card) => card.column === "done" && !isProjectBoardCardArchived(card),
  );

  const hasMissingLinkedThread = committedCards.some(
    (card) => card.threadId !== null && !liveThreadsById.has(card.threadId),
  );
  const archived = useArchivedThreadSnapshots(hasMissingLinkedThread ? [environmentId] : []);
  const threadsById = new Map<ThreadId, ProjectBoardLinkedThread>(
    projectThreads.map((thread) => [
      thread.id,
      { id: thread.id, title: thread.title, archivedAt: thread.archivedAt, shell: thread },
    ]),
  );
  if (hasMissingLinkedThread) {
    const archivedThreads =
      archived.snapshots.find((entry) => entry.environmentId === environmentId)?.snapshot.threads ??
      [];
    for (const thread of archivedThreads) {
      if (thread.projectId === projectId && !threadsById.has(thread.id)) {
        threadsById.set(thread.id, {
          id: thread.id,
          title: thread.title,
          archivedAt: thread.archivedAt,
        });
      }
    }
  }

  const canCreate = useAtomValue(projectBoardEnvironment.createCard.permissionAtom(environmentId));
  const canEdit = useAtomValue(projectBoardEnvironment.updateCard.permissionAtom(environmentId));
  const canMove = useAtomValue(projectBoardEnvironment.moveCard.permissionAtom(environmentId));
  const canMoveProject = useAtomValue(
    projectBoardEnvironment.moveCardToProject.permissionAtom(environmentId),
  );
  const canDelete = useAtomValue(projectBoardEnvironment.deleteCard.permissionAtom(environmentId));
  const canArchive = useAtomValue(
    projectBoardEnvironment.setArchived.permissionAtom(environmentId),
  );
  const canManageProjectSettings = useAtomValue(
    projectBoardEnvironment.setCardPrefix.permissionAtom(environmentId),
  );

  const createCard = useAtomCommand(projectBoardEnvironment.createCard);
  const saveCard = useSaveBoardCard(environmentId);
  const { markReviewed, markDone } = useReviewBoardCard(environmentId);
  const { setArchived, archiveAllDone } = useArchiveBoardCard(environmentId);
  const moveCard = useAtomCommand(projectBoardEnvironment.moveCard);
  const deleteCard = useAtomCommand(projectBoardEnvironment.deleteCard);
  const { shakingCardId, notifyBlocked } = useBlockedMoveFeedback();
  const copyBoard = useCopyBoardMarkdown({
    cards: visibleCards,
    allCardsById,
    threadsById,
    milestonesById,
  });
  const canStartThread = useAtomValue(
    projectBoardEnvironment.linkStartedThread.permissionAtom(environmentId),
  );
  const startThread = useStartBoardCardThread(environmentId);

  const readyCount = committedCards.reduce(
    (total, card) =>
      total +
      (isBoardLinkedThreadReadyToReview(
        card,
        card.threadId !== null ? (liveThreadsById.get(card.threadId) ?? null) : null,
      )
        ? 1
        : 0),
    0,
  );

  const [dialogState, setDialogState] = useState<DialogState | null>(null);
  const [dialogSession, setDialogSession] = useState(0);
  const [prevOpenNewCard, setPrevOpenNewCard] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [deletingCard, setDeletingCard] = useState<ProjectBoardCard | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [archiveAllOpen, setArchiveAllOpen] = useState(false);
  const [archiveAllPending, setArchiveAllPending] = useState(false);
  const [prefixDialogOpen, setPrefixDialogOpen] = useState(false);
  const [prefixDialogSession, setPrefixDialogSession] = useState(0);
  const [milestonesDialogOpen, setMilestonesDialogOpen] = useState(false);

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

  const onCopyBoardAction = useEffectEvent(() => {
    copyBoard();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the active board's copy-as-markdown handler for the command palette
  useEffect(() => {
    return registerActiveBoardCopyHandler(() => onCopyBoardAction());
  }, []);

  const onBoardKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      isCommandPaletteOpen() ||
      isModelPickerOpen() ||
      dialogState !== null ||
      deletingCard !== null ||
      archiveAllOpen ||
      prefixDialogOpen ||
      milestonesDialogOpen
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
    if (command === "board.newCard") {
      if (!canCreate) return;
      event.preventDefault();
      event.stopPropagation();
      openCreateDialog("todo");
      return;
    }
    if (command === "board.search") {
      if (committedCards.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      searchInputRef.current?.focus();
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers a window keydown listener for board shortcuts
  useEffect(() => {
    window.addEventListener("keydown", onBoardKeyDown);
    return () => {
      window.removeEventListener("keydown", onBoardKeyDown);
    };
  }, []);

  const projectName = project?.title ?? gt`Project`;

  function handleToggleLabelFilter(label: string) {
    const key = label.toLowerCase();
    setStoredSelectedLabels((current) =>
      current.some((item) => item.toLowerCase() === key)
        ? current.filter((item) => item.toLowerCase() !== key)
        : [...current, label],
    );
  }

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
          prompt: draft.prompt,
          threadId: draft.threadId,
          priority: draft.priority,
          labels: draft.labels,
          checklist: draft.checklist,
          milestoneId: draft.milestoneId,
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
      setStoredLastProjectId(projectId);
      return true;
    }

    const saved = await saveCard(dialogState.card, draft);
    setSubmitting(false);
    return saved;
  }

  async function handleMoveCard(
    card: ProjectBoardCard,
    column: ProjectBoardColumn,
    beforeCardId: ProjectBoardCardId | null = null,
    milestoneId?: ProjectBoardMilestoneId | null,
  ) {
    if (column === "building") {
      const openBlockers = openProjectBoardBlockers(card, allCardsById);
      if (openBlockers.length > 0) {
        notifyBlocked(card, openBlockers);
        return;
      }
    }
    const result = await moveCard({
      environmentId,
      input: {
        projectId,
        cardId: card.id,
        column,
        beforeCardId,
        ...(milestoneId !== undefined ? { milestoneId } : {}),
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

  async function handleQuickAdd(
    column: ProjectBoardColumn,
    parsed: ParsedProjectBoardQuickAdd,
  ): Promise<boolean> {
    const result = await createCard({
      environmentId,
      input: {
        projectId,
        column,
        title: parsed.title,
        priority: parsed.priority,
        labels: parsed.labels,
      },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not add card`,
        description: commandErrorMessage(result, gt`Failed to add card.`),
      });
      return false;
    }
    setStoredLastProjectId(projectId);
    return true;
  }

  async function handleConfirmArchiveAll() {
    setArchiveAllPending(true);
    const archivedAll = await archiveAllDone(visibleNonArchivedDoneCards);
    setArchiveAllPending(false);
    if (archivedAll) {
      setArchiveAllOpen(false);
    }
  }

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <WorkspaceBreadcrumb
            ariaLabel={gt`Board breadcrumb`}
            className="min-w-0 flex-1 overflow-clip [overflow-clip-margin:2px]"
          >
            <WorkspaceBreadcrumbItem className="shrink">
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
          <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
            <BoardReadyToReviewBadge count={readyCount} />
            {committedCards.length > 0 ? (
              <BoardSearchInput
                value={searchQuery}
                onChange={setSearchQuery}
                inputRef={searchInputRef}
              />
            ) : null}
            <SharedTooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="outline"
                  aria-label={gt`All projects`}
                  render={<Link to="/board/$environmentId" params={{ environmentId }} />}
                />
              }
              label={gt`All projects`}
            >
              <LayoutGridIcon aria-hidden />
              <span className="hidden sm:inline">
                <T>All projects</T>
              </span>
            </SharedTooltipTrigger>
            {committedCards.length > 0 ? <BoardCopyMarkdownButton onClick={copyBoard} /> : null}
            {committedCards.length > 0 ? (
              <BoardMultiSelectFilter
                icon="label"
                label={gt`Labels`}
                options={availableLabels.map((label) => ({ id: label, label }))}
                selectedIds={selectedLabels}
                onToggle={handleToggleLabelFilter}
                onClear={() => setStoredSelectedLabels([])}
                testId="project-board-label-filter"
              />
            ) : null}
            {canCreate && committedCards.length > 0 ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={gt`Add card`}
                    onClick={() => openCreateDialog("todo")}
                  />
                }
                label={gt`Add card`}
              >
                <PlusIcon aria-hidden />
                <span className="hidden sm:inline">
                  <T>Add card</T>
                </span>
              </SharedTooltipTrigger>
            ) : null}
            {canManageProjectSettings ? (
              <Menu>
                <SharedTooltipTrigger
                  render={
                    <MenuTrigger
                      render={
                        <Button
                          size="icon-xs"
                          variant="outline"
                          aria-label={gt`Project board settings`}
                          data-testid="project-board-project-menu"
                        />
                      }
                    />
                  }
                  label={gt`Project board settings`}
                >
                  <MoreHorizontalIcon aria-hidden />
                </SharedTooltipTrigger>
                <MenuPopup align="end">
                  <MenuItem
                    data-testid="project-board-menu-prefix"
                    onClick={() => {
                      setPrefixDialogSession((count) => count + 1);
                      setPrefixDialogOpen(true);
                    }}
                  >
                    <HashIcon aria-hidden />
                    <T>
                      Card ID prefix (<Var>{projectCardPrefix}</Var>)…
                    </T>
                  </MenuItem>
                  <MenuItem
                    data-testid="project-board-menu-milestones"
                    onClick={() => setMilestonesDialogOpen(true)}
                  >
                    <FlagIcon aria-hidden />
                    <T>Milestones…</T>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ) : null}
          </div>
        </WorkspacePageHeader>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:overflow-hidden">
          {query.data === null && query.isPending ? (
            <ProjectBoardSkeleton />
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
          ) : trimmedSearch.length > 0 && visibleCards.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <Empty data-testid="project-board-search-empty">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SearchIcon aria-hidden />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>No cards match</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>
                      No cards match &ldquo;<Var>{trimmedSearch}</Var>&rdquo;.
                    </T>
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button variant="outline" size="sm" onClick={() => setSearchQuery("")}>
                    <T>Clear search</T>
                  </Button>
                </EmptyContent>
              </Empty>
            </div>
          ) : (
            <ProjectBoardColumnsView
              environmentId={environmentId}
              committedCards={visibleCards}
              allCardsById={allCardsById}
              milestones={projectMilestones}
              milestonesById={milestonesById}
              showEmptyMilestones
              shakingCardId={shakingCardId}
              onBlockedMove={notifyBlocked}
              archivedDoneCount={archivedDoneCount}
              showArchived={showArchived}
              onToggleShowArchived={() => setShowArchived((current) => !current)}
              onArchiveAllDone={() => setArchiveAllOpen(true)}
              searchQuery={searchQuery}
              threadsById={threadsById}
              providerEntryByInstanceId={providerEntryByInstanceId}
              openOnClick
              canCreate={canCreate}
              canEdit={canEdit}
              canMove={canMove}
              canDelete={canDelete}
              canArchive={canArchive}
              onCreate={openCreateDialog}
              onQuickAdd={handleQuickAdd}
              onEdit={openEditDialog}
              onMove={(target, nextColumn) => void handleMoveCard(target, nextColumn)}
              onDropCard={(card, placement) =>
                void handleMoveCard(
                  card,
                  placement.column,
                  placement.beforeCardId,
                  placement.milestoneId,
                )
              }
              onDelete={setDeletingCard}
              onArchive={(card) => void setArchived(card, true)}
              onRestore={(card) => void setArchived(card, false)}
              onStartThread={canStartThread ? (card) => void startThread(card) : undefined}
              onMarkReviewed={(card) => void markReviewed(card)}
              onMarkDone={(card) => void markDone(card)}
            />
          )}
        </div>
      </div>

      {dialogState !== null ? (
        <ProjectBoardCardDialog
          environmentId={environmentId}
          liveCard={
            dialogState.mode === "edit"
              ? (committedCards.find((candidate) => candidate.id === dialogState.card.id) ?? null)
              : null
          }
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
          milestonesByProject={milestonesByProject}
          projectCards={committedCards}
          projects={environmentProjects}
          canMoveProject={canMoveProject}
          submitting={submitting}
          onSubmit={handleDialogSubmit}
        />
      ) : null}

      <ProjectBoardDeleteDialog
        card={deletingCard}
        pending={deletePending}
        onOpenChange={(open) => {
          if (!open) setDeletingCard(null);
        }}
        onConfirm={() => void handleConfirmDelete()}
      />

      <ProjectBoardArchiveAllDialog
        count={visibleNonArchivedDoneCards.length}
        open={archiveAllOpen}
        pending={archiveAllPending}
        onOpenChange={(open) => {
          if (!open) setArchiveAllOpen(false);
        }}
        onConfirm={() => void handleConfirmArchiveAll()}
      />

      {prefixDialogOpen ? (
        <ProjectBoardPrefixDialog
          key={prefixDialogSession}
          environmentId={environmentId}
          projectId={projectId}
          projectTitle={projectName}
          currentPrefix={projectCardPrefix}
          open
          onOpenChange={setPrefixDialogOpen}
        />
      ) : null}

      <ProjectBoardMilestonesDialog
        environmentId={environmentId}
        projectId={projectId}
        projectTitle={projectName}
        milestones={projectMilestones}
        open={milestonesDialogOpen}
        onOpenChange={setMilestonesDialogOpen}
      />
    </SidebarInset>
  );
}
