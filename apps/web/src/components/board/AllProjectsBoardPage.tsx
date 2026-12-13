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
  isProjectBoardThreadWaitingForInput,
  openProjectBoardBlockers,
  PROJECT_BOARD_DEFAULT_CONCURRENCY_LIMIT,
  ProjectBoardCardId,
  ProjectId,
  type ProjectBoardCard,
  type ProjectBoardColumn,
  type ProjectBoardMilestone,
  type ProjectBoardMilestoneId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { T, useGT, Var } from "gt-react";
import {
  CircleAlertIcon,
  ClipboardCopyIcon,
  FlagIcon,
  GaugeIcon,
  HashIcon,
  KanbanIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchIcon,
  SquarePlusIcon,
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
import { Kbd } from "~/components/ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { SidebarInset } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { resolveShortcutCommand } from "~/keybindings";
import { useArchivedThreadSnapshots } from "~/lib/archivedThreadsState";
import { isEditableFocused } from "~/lib/editableFocus";
import { isModelPickerOpen } from "~/modelPickerVisibility";
import { useProjects, useThreadShellsForProjectRefs } from "~/state/entities";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useEnvironmentQuery } from "~/state/query";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import type { Project } from "~/types";
import { BoardCardSidePanel } from "./BoardCardSidePanel";
import { ProjectBoardCardDialog, type ProjectBoardCardDraft } from "./ProjectBoardCardDialog";
import type { ProjectBoardLinkedThread } from "./ProjectBoardCardItem";
import { registerActiveBoardCopyHandler } from "./boardActionBus";
import {
  boardAllProjectsLastProjectStorageKey,
  boardThreadActivity,
  computeQueueRanksByCardId,
  isBoardLinkedThreadReadyToReview,
  resolveAllProjectsDefaultProjectId,
} from "./boardPreferences";
import { resolveSameProjectBeforeCardId } from "./projectBoardDnd";
import {
  ProjectBoardConcurrencyDialog,
  ProjectBoardMilestonesDialog,
  ProjectBoardPrefixDialog,
} from "./ProjectBoardSettingsDialogs";
import {
  BoardCopyMarkdownButton,
  BoardFilterMenuSub,
  BoardMultiSelectFilter,
  BoardReadyToReviewBadge,
  BoardSearchInput,
  BoardWaitingForInputBadge,
  collectBoardLabels,
  commandErrorMessage,
  filterCardsByLabels,
  ProjectBoardArchiveAllDialog,
  ProjectBoardColumnsView,
  ProjectBoardDeleteDialog,
  ProjectBoardSendBackDialog,
  ProjectBoardSkeleton,
  useArchiveBoardCard,
  useBlockedMoveFeedback,
  useBoardCardActions,
  useCopyBoardMarkdown,
  useReviewBoardCard,
  useSaveBoardCard,
  useNotifyQueuedStart,
} from "./ProjectBoardShared";
import { useStartBoardCard } from "./useStartBoardCard";

type DialogState =
  | { readonly mode: "create"; readonly column: ProjectBoardColumn }
  | { readonly mode: "edit"; readonly card: ProjectBoardCard };

const StringArraySchema = Schema.Array(Schema.String);
const ProjectIdArraySchema = Schema.Array(ProjectId);
const NullableProjectIdSchema = Schema.NullOr(ProjectId);

export function AllProjectsBoardPage(props: {
  readonly environmentId: string;
  readonly selectedCardId?: string | null;
  readonly onSelectCardId?: (cardId: ProjectBoardCardId | null) => void | Promise<unknown>;
}) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const environmentId = EnvironmentId.make(props.environmentId);
  const providerEntryByInstanceId = providerEntriesByEnvironment.get(environmentId);

  const allProjects = useProjects();
  const environmentProjects = allProjects.filter(
    (project) => project.environmentId === environmentId,
  );
  const projectsById = new Map<ProjectId, Project>(
    environmentProjects.map((project) => [project.id, project]),
  );
  const projectRefs = environmentProjects.map((project) =>
    scopeProjectRef(environmentId, project.id),
  );
  const environmentThreads = useThreadShellsForProjectRefs(projectRefs);
  const liveThreadsById = new Map(environmentThreads.map((thread) => [thread.id, thread]));

  const query = useEnvironmentQuery(projectBoardEnvironment.allCards({ environmentId, input: {} }));
  const settingsQuery = useEnvironmentQuery(
    projectBoardEnvironment.projectSettings({ environmentId, input: {} }),
  );
  const settingsByProject = new Map(
    (settingsQuery.data?.projects ?? []).map((entry) => [entry.projectId, entry] as const),
  );
  const milestonesByProject = new Map<ProjectId, ReadonlyArray<ProjectBoardMilestone>>(
    (settingsQuery.data?.projects ?? []).map((entry) => [entry.projectId, entry.milestones]),
  );
  const allMilestones: ProjectBoardMilestone[] = [];
  for (const project of environmentProjects) {
    const projectMilestones = milestonesByProject.get(project.id);
    if (projectMilestones !== undefined) {
      allMilestones.push(...projectMilestones);
    }
  }
  const milestonesById = new Map<ProjectBoardMilestoneId, ProjectBoardMilestone>(
    allMilestones.map((milestone) => [milestone.id, milestone]),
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
    null,
  );
  const committedCards = applyProjectBoardMoves(afterProjectMoves, pendingMoves).filter((card) =>
    projectsById.has(card.projectId),
  );
  const allCardsById = new Map<ProjectBoardCardId, ProjectBoardCard>(
    committedCards.map((card) => [card.id, card]),
  );
  const queueRankByCardId = computeQueueRanksByCardId(allCardsById.values());

  const [localSelectedCardId, setLocalSelectedCardId] = useState<ProjectBoardCardId | null>(null);
  const boardColumnsAreaRef = useRef<HTMLDivElement | null>(null);
  const isCompactHeader = useMediaQuery("max-sm");
  const controlledSelection = props.onSelectCardId !== undefined;
  const activeSelectedCardId = controlledSelection
    ? props.selectedCardId !== null && props.selectedCardId !== undefined
      ? ProjectBoardCardId.make(props.selectedCardId)
      : null
    : localSelectedCardId;
  function selectCardId(cardId: ProjectBoardCardId | null) {
    const pending = controlledSelection
      ? props.onSelectCardId?.(cardId)
      : setLocalSelectedCardId(cardId);
    if (cardId === null) return;
    void Promise.resolve(pending).then(() => {
      requestAnimationFrame(() => {
        const cardElement = boardColumnsAreaRef.current?.querySelector<HTMLElement>(
          `[data-testid="project-board-card"][data-card-id="${CSS.escape(cardId)}"]`,
        );
        cardElement?.scrollIntoView({
          block: "nearest",
          inline: "nearest",
          behavior: "instant",
        });
      });
    });
  }
  const selectedCard =
    activeSelectedCardId !== null ? (allCardsById.get(activeSelectedCardId) ?? null) : null;

  const [searchQuery, setSearchQuery] = useState("");
  const [filterWaitingForInput, setFilterWaitingForInput] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [showArchived, setShowArchived] = useLocalStorage(
    `t3code:board-show-archived:${environmentId}`,
    false,
    Schema.Boolean,
  );

  const [storedProjectIds, setStoredProjectIds] = useLocalStorage(
    `t3code:board-project-filter:${environmentId}`,
    [],
    ProjectIdArraySchema,
  );
  const selectedProjectIds = storedProjectIds.filter((id) => projectsById.has(id));
  const selectedProjectIdSet = new Set(selectedProjectIds);
  const projectFilteredCards =
    selectedProjectIdSet.size === 0
      ? committedCards
      : committedCards.filter((card) => selectedProjectIdSet.has(card.projectId));

  const availableLabels = collectBoardLabels(projectFilteredCards);
  const [storedSelectedLabels, setStoredSelectedLabels] = useLocalStorage(
    `t3code:board-label-filter:${environmentId}`,
    [],
    StringArraySchema,
  );
  const availableLabelKeys = new Set(availableLabels.map((label) => label.toLowerCase()));
  const selectedLabels = storedSelectedLabels.filter((label) =>
    availableLabelKeys.has(label.toLowerCase()),
  );
  const labelFilteredCards = filterCardsByLabels(projectFilteredCards, selectedLabels);
  const trimmedSearch = searchQuery.trim();
  const searchFilteredCards = trimmedSearch
    ? labelFilteredCards.filter((card) => projectBoardCardMatchesSearch(card, trimmedSearch))
    : labelFilteredCards;
  const archivedDoneCount = searchFilteredCards.reduce(
    (total, card) => total + (card.column === "done" && isProjectBoardCardArchived(card) ? 1 : 0),
    0,
  );
  const archiveFilteredCards = showArchived
    ? searchFilteredCards
    : searchFilteredCards.filter((card) => !isProjectBoardCardArchived(card));
  const waitingForInputCards = archiveFilteredCards.filter((card) => {
    if (card.threadId === null) return false;
    const activity = boardThreadActivity(liveThreadsById.get(card.threadId) ?? null);
    return activity !== null && isProjectBoardThreadWaitingForInput(activity);
  });
  const waitingForInputActive = filterWaitingForInput && waitingForInputCards.length > 0;
  const visibleCards = waitingForInputActive ? waitingForInputCards : archiveFilteredCards;
  const visibleNonArchivedDoneCards = visibleCards.filter(
    (card) => card.column === "done" && !isProjectBoardCardArchived(card),
  );

  const hasMissingLinkedThread = committedCards.some(
    (card) => card.threadId !== null && !liveThreadsById.has(card.threadId),
  );
  const archived = useArchivedThreadSnapshots(hasMissingLinkedThread ? [environmentId] : []);
  const threadsById = new Map<ThreadId, ProjectBoardLinkedThread>(
    environmentThreads.map((thread) => [
      thread.id,
      { id: thread.id, title: thread.title, archivedAt: thread.archivedAt, shell: thread },
    ]),
  );
  if (hasMissingLinkedThread) {
    const archivedThreads =
      archived.snapshots.find((entry) => entry.environmentId === environmentId)?.snapshot.threads ??
      [];
    for (const thread of archivedThreads) {
      if (projectsById.has(thread.projectId) && !threadsById.has(thread.id)) {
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
  const canCreateCard = canCreate && environmentProjects.length > 0;

  const createCard = useAtomCommand(projectBoardEnvironment.createCard);
  const saveCard = useSaveBoardCard(environmentId);
  const { markReviewed, markDone } = useReviewBoardCard(environmentId);
  const { setArchived, archiveAllDone } = useArchiveBoardCard(environmentId);
  const moveCard = useAtomCommand(projectBoardEnvironment.moveCard);
  const notifyQueuedStart = useNotifyQueuedStart();
  const deleteCard = useAtomCommand(projectBoardEnvironment.deleteCard);
  const { shakingCardId, notifyBlocked } = useBlockedMoveFeedback();
  const copyBoard = useCopyBoardMarkdown({
    cards: visibleCards,
    allCardsById,
    threadsById,
    milestonesById,
    projects: environmentProjects,
  });
  const canStartThread = useAtomValue(
    projectBoardEnvironment.startCard.permissionAtom(environmentId),
  );
  const canMerge = useAtomValue(projectBoardEnvironment.mergeCard.permissionAtom(environmentId));
  const canRemoveWorktree = useAtomValue(
    projectBoardEnvironment.removeCardWorktree.permissionAtom(environmentId),
  );
  const canSendBack = useAtomValue(
    projectBoardEnvironment.sendBackCard.permissionAtom(environmentId),
  );
  const canRetry = useAtomValue(projectBoardEnvironment.retryCard.permissionAtom(environmentId));
  const canQueue = useAtomValue(projectBoardEnvironment.queueCards.permissionAtom(environmentId));
  const canUnqueue = useAtomValue(
    projectBoardEnvironment.unqueueCard.permissionAtom(environmentId),
  );
  const startThread = useStartBoardCard(environmentId);
  const boardActions = useBoardCardActions(environmentId);

  const [storedLastProjectId, setStoredLastProjectId] = useLocalStorage(
    boardAllProjectsLastProjectStorageKey(environmentId),
    null,
    NullableProjectIdSchema,
  );
  const defaultCreateProjectId = resolveAllProjectsDefaultProjectId(
    storedLastProjectId,
    environmentProjects,
  );
  const activeSettingsProject =
    defaultCreateProjectId !== null ? (projectsById.get(defaultCreateProjectId) ?? null) : null;
  const activeSettingsPrefix =
    activeSettingsProject !== null
      ? (settingsByProject.get(activeSettingsProject.id)?.cardPrefix ??
        defaultProjectBoardCardPrefix(activeSettingsProject.title))
      : "";
  const activeSettingsConcurrencyLimit =
    activeSettingsProject !== null
      ? (settingsByProject.get(activeSettingsProject.id)?.concurrencyLimit ??
        PROJECT_BOARD_DEFAULT_CONCURRENCY_LIMIT)
      : PROJECT_BOARD_DEFAULT_CONCURRENCY_LIMIT;
  const activeSettingsMilestones =
    activeSettingsProject !== null ? (milestonesByProject.get(activeSettingsProject.id) ?? []) : [];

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
  const [submitting, setSubmitting] = useState(false);
  const [deletingCard, setDeletingCard] = useState<ProjectBoardCard | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [archiveAllOpen, setArchiveAllOpen] = useState(false);
  const [archiveAllPending, setArchiveAllPending] = useState(false);
  const [prefixDialogOpen, setPrefixDialogOpen] = useState(false);
  const [prefixDialogSession, setPrefixDialogSession] = useState(0);
  const [concurrencyDialogOpen, setConcurrencyDialogOpen] = useState(false);
  const [concurrencyDialogSession, setConcurrencyDialogSession] = useState(0);
  const [milestonesDialogOpen, setMilestonesDialogOpen] = useState(false);
  const [sendingBackCard, setSendingBackCard] = useState<ProjectBoardCard | null>(null);
  const [sendBackPending, setSendBackPending] = useState(false);

  function openCreateDialog(column: ProjectBoardColumn) {
    setDialogSession((count) => count + 1);
    setDialogState({ mode: "create", column });
  }

  function openEditDialog(card: ProjectBoardCard) {
    setDialogSession((count) => count + 1);
    setDialogState({ mode: "edit", card });
  }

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
      concurrencyDialogOpen ||
      milestonesDialogOpen ||
      sendingBackCard !== null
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
    if (event.key === "Escape" && selectedCard !== null) {
      event.preventDefault();
      event.stopPropagation();
      selectCardId(null);
      return;
    }
    const command = resolveShortcutCommand(event, keybindings, {
      context: { boardPageOpen: true },
    });
    if (command === "board.newCard") {
      if (!canCreateCard) return;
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

  function handleToggleProjectFilter(id: string) {
    const projectId = ProjectId.make(id);
    setStoredProjectIds((current) =>
      current.includes(projectId)
        ? current.filter((item) => item !== projectId)
        : [...current, projectId],
    );
  }

  function handleToggleLabelFilter(label: string) {
    const key = label.toLowerCase();
    setStoredSelectedLabels((current) =>
      current.some((item) => item.toLowerCase() === key)
        ? current.filter((item) => item.toLowerCase() !== key)
        : [...current, label],
    );
  }

  const dialogThreads =
    dialogState === null
      ? []
      : dialogState.mode === "edit"
        ? environmentThreads
            .filter(
              (thread) =>
                thread.projectId === dialogState.card.projectId && thread.archivedAt === null,
            )
            .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
        : environmentThreads
            .filter((thread) => thread.archivedAt === null)
            .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));

  async function handleDialogSubmit(draft: ProjectBoardCardDraft): Promise<boolean> {
    if (dialogState === null) return false;
    setSubmitting(true);
    if (dialogState.mode === "create") {
      const targetProjectId = draft.projectId ?? defaultCreateProjectId;
      if (targetProjectId === null) {
        setSubmitting(false);
        return false;
      }
      const result = await createCard({
        environmentId,
        input: {
          projectId: targetProjectId,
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
      setStoredLastProjectId(targetProjectId);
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
    const validMilestoneId =
      milestoneId === undefined
        ? undefined
        : milestoneId === null || milestonesById.get(milestoneId)?.projectId === card.projectId
          ? milestoneId
          : undefined;
    const result = await moveCard({
      environmentId,
      input: {
        projectId: card.projectId,
        cardId: card.id,
        column,
        beforeCardId,
        ...(validMilestoneId !== undefined ? { milestoneId: validMilestoneId } : {}),
      },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not move card`,
        description: commandErrorMessage(result, gt`Failed to move card.`),
      });
      return;
    }
    if (column === "building") notifyQueuedStart(result.value);
  }

  async function handleConfirmDelete() {
    if (deletingCard === null) return;
    setDeletePending(true);
    const result = await deleteCard({
      environmentId,
      input: {
        projectId: deletingCard.projectId,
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
    if (deletingCard.id === activeSelectedCardId) {
      selectCardId(null);
    }
    setDeletingCard(null);
  }

  async function handleQuickAdd(
    column: ProjectBoardColumn,
    parsed: ParsedProjectBoardQuickAdd,
    selectedProjectId?: ProjectId,
  ): Promise<boolean> {
    const targetProjectId = selectedProjectId ?? defaultCreateProjectId;
    if (targetProjectId === null) return false;
    const result = await createCard({
      environmentId,
      input: {
        projectId: targetProjectId,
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
    setStoredLastProjectId(targetProjectId);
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

  async function handleSubmitSendBack(message: string) {
    if (sendingBackCard === null || sendBackPending) return;
    setSendBackPending(true);
    const sent = await boardActions.sendBackCard(sendingBackCard, message);
    setSendBackPending(false);
    if (sent) {
      setSendingBackCard(null);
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
            <WorkspaceBreadcrumbItem className="min-w-16 shrink">
              <span data-testid="project-board-breadcrumb-name" className="min-w-0 truncate">
                <T>All projects</T>
              </span>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem current className="shrink-0">
              <h1>
                <T context="page title, project kanban board">Board</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
            {committedCards.length > 0 ? (
              <BoardSearchInput
                value={searchQuery}
                onChange={setSearchQuery}
                inputRef={searchInputRef}
              />
            ) : null}
            <span className="hidden items-center gap-1.5 sm:inline-flex">
              <BoardReadyToReviewBadge count={readyCount} />
              <BoardMultiSelectFilter
                icon="project"
                label={gt`Projects`}
                options={environmentProjects.map((project) => ({
                  id: project.id,
                  label: project.title,
                  icon: <ProjectFavicon project={project} className="size-3.5 shrink-0" />,
                }))}
                selectedIds={selectedProjectIds}
                onToggle={handleToggleProjectFilter}
                onClear={() => setStoredProjectIds([])}
                testId="all-boards-project-filter"
              />
              {committedCards.length > 0 ? (
                <BoardMultiSelectFilter
                  icon="label"
                  label={gt`Labels`}
                  options={availableLabels.map((label) => ({ id: label, label }))}
                  selectedIds={selectedLabels}
                  onToggle={handleToggleLabelFilter}
                  onClear={() => setStoredSelectedLabels([])}
                  testId="all-boards-label-filter"
                />
              ) : null}
              {committedCards.length > 0 ? <BoardCopyMarkdownButton onClick={copyBoard} /> : null}
            </span>
            {(canManageProjectSettings && activeSettingsProject !== null) ||
            (isCompactHeader && (environmentProjects.length > 0 || committedCards.length > 0)) ? (
              <Menu>
                <SharedTooltipTrigger
                  render={
                    <MenuTrigger
                      render={
                        <Button
                          size="icon-sm"
                          variant="ghost-muted"
                          aria-label={gt`Project board settings`}
                          data-testid="project-board-project-menu"
                        />
                      }
                    />
                  }
                  label={
                    activeSettingsProject !== null
                      ? gt`Project board settings (${{ project: activeSettingsProject.title }})`
                      : gt`Project board settings`
                  }
                >
                  <MoreHorizontalIcon aria-hidden />
                </SharedTooltipTrigger>
                <MenuPopup align="end">
                  {isCompactHeader &&
                  (environmentProjects.length > 0 || committedCards.length > 0) ? (
                    <>
                      <BoardFilterMenuSub
                        icon="project"
                        label={gt`Projects`}
                        options={environmentProjects.map((project) => ({
                          id: project.id,
                          label: project.title,
                          icon: <ProjectFavicon project={project} className="size-3.5 shrink-0" />,
                        }))}
                        selectedIds={selectedProjectIds}
                        onToggle={handleToggleProjectFilter}
                        onClear={() => setStoredProjectIds([])}
                      />
                      {committedCards.length > 0 ? (
                        <BoardFilterMenuSub
                          icon="label"
                          label={gt`Labels`}
                          options={availableLabels.map((label) => ({ id: label, label }))}
                          selectedIds={selectedLabels}
                          onToggle={handleToggleLabelFilter}
                          onClear={() => setStoredSelectedLabels([])}
                        />
                      ) : null}
                      {committedCards.length > 0 ? (
                        <MenuItem onClick={copyBoard}>
                          <ClipboardCopyIcon aria-hidden />
                          <T>Copy board as Markdown</T>
                        </MenuItem>
                      ) : null}
                      {canManageProjectSettings && activeSettingsProject !== null ? (
                        <MenuSeparator />
                      ) : null}
                    </>
                  ) : null}
                  {canManageProjectSettings && activeSettingsProject !== null ? (
                    <>
                      <MenuItem
                        data-testid="project-board-menu-prefix"
                        onClick={() => {
                          setPrefixDialogSession((count) => count + 1);
                          setPrefixDialogOpen(true);
                        }}
                      >
                        <HashIcon aria-hidden />
                        <T>
                          Card ID prefix (<Var>{activeSettingsPrefix}</Var>)…
                        </T>
                      </MenuItem>
                      <MenuItem
                        data-testid="project-board-menu-milestones"
                        onClick={() => setMilestonesDialogOpen(true)}
                      >
                        <FlagIcon aria-hidden />
                        <T>Milestones…</T>
                      </MenuItem>
                      <MenuItem
                        data-testid="project-board-menu-concurrency"
                        onClick={() => {
                          setConcurrencyDialogSession((count) => count + 1);
                          setConcurrencyDialogOpen(true);
                        }}
                      >
                        <GaugeIcon aria-hidden />
                        <T>
                          Concurrency limit (<Var>{activeSettingsConcurrencyLimit}</Var>)…
                        </T>
                      </MenuItem>
                    </>
                  ) : null}
                </MenuPopup>
              </Menu>
            ) : null}
            <BoardWaitingForInputBadge
              cards={waitingForInputCards}
              active={waitingForInputActive}
              onToggle={() => setFilterWaitingForInput((current) => !current)}
            />
            {canCreateCard ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="default"
                    aria-label={gt`Add card`}
                    data-testid="project-board-add-card"
                    onClick={() => openCreateDialog("todo")}
                  />
                }
                label={gt`Add card`}
              >
                <PlusIcon aria-hidden />
              </SharedTooltipTrigger>
            ) : null}
            {canManageProjectSettings && activeSettingsProject !== null ? (
              <span className="hidden sm:inline-flex">
                <SharedTooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="outline"
                      aria-label={gt`New milestone`}
                      data-testid="project-board-new-milestone"
                      onClick={() => setMilestonesDialogOpen(true)}
                    />
                  }
                  label={gt`New milestone`}
                >
                  <SquarePlusIcon aria-hidden />
                </SharedTooltipTrigger>
              </span>
            ) : null}
          </div>
        </WorkspacePageHeader>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
          <div
            ref={boardColumnsAreaRef}
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto md:overflow-hidden"
          >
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
                <Empty data-testid="all-boards-empty">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <KanbanIcon aria-hidden />
                    </EmptyMedia>
                    <EmptyTitle>
                      <T>Plan work across every project</T>
                    </EmptyTitle>
                    <EmptyDescription>
                      <T>
                        Keep upcoming tasks, active threads, and finished work organized in one
                        board across all your projects.
                      </T>
                    </EmptyDescription>
                  </EmptyHeader>
                  {canCreateCard ? (
                    <EmptyContent>
                      <div className="flex flex-col items-center gap-2">
                        <Button size="sm" onClick={() => openCreateDialog("todo")}>
                          <PlusIcon aria-hidden />
                          <T>Add your first card</T>
                        </Button>
                        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <T>
                            Press <Var>{<Kbd variant="outline">N</Kbd>}</Var> anytime to add a card
                          </T>
                        </p>
                      </div>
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
                milestones={allMilestones}
                milestonesById={milestonesById}
                shakingCardId={shakingCardId}
                onBlockedMove={notifyBlocked}
                archivedDoneCount={archivedDoneCount}
                showArchived={showArchived}
                onToggleShowArchived={() => setShowArchived((current) => !current)}
                onArchiveAllDone={() => setArchiveAllOpen(true)}
                searchQuery={searchQuery}
                threadsById={threadsById}
                providerEntryByInstanceId={providerEntryByInstanceId}
                projectsById={projectsById}
                quickAddProjects={environmentProjects}
                quickAddProjectId={defaultCreateProjectId}
                onSelectQuickAddProject={setStoredLastProjectId}
                openOnClick
                canCreate={canCreateCard}
                canEdit={canEdit}
                canMove={canMove}
                canDelete={canDelete}
                canArchive={canArchive}
                onCreate={openCreateDialog}
                onQuickAdd={handleQuickAdd}
                onEdit={openEditDialog}
                onSelect={(card) => selectCardId(card.id)}
                selectedCardId={selectedCard?.id ?? null}
                onMove={(target, nextColumn) => void handleMoveCard(target, nextColumn)}
                onDropCard={(card, placement, displayCards) => {
                  const beforeCardId = resolveSameProjectBeforeCardId({
                    displayCards,
                    activeCardId: card.id,
                    projectId: card.projectId,
                    placement,
                  });
                  void handleMoveCard(card, placement.column, beforeCardId, placement.milestoneId);
                }}
                onDelete={setDeletingCard}
                onArchive={(card) => void setArchived(card, true)}
                onRestore={(card) => void setArchived(card, false)}
                onStartThread={canStartThread ? (card) => void startThread(card) : undefined}
                onMarkReviewed={(card) => void markReviewed(card)}
                onMarkDone={(card) => void markDone(card)}
                onMergeCard={canMerge ? (card) => void boardActions.mergeCard(card) : undefined}
                onRemoveWorktree={
                  canRemoveWorktree ? (card) => void boardActions.removeWorktree(card) : undefined
                }
                onSendBackCard={canSendBack ? setSendingBackCard : undefined}
                onSendBackToResolve={
                  canSendBack ? (card) => void boardActions.sendBackToResolve(card) : undefined
                }
                onRetryCard={canRetry ? (card) => void boardActions.retryCard(card) : undefined}
                onQueueCard={
                  canQueue
                    ? (card) => void boardActions.queueCards(card.projectId, [card.id])
                    : undefined
                }
                onUnqueueCard={
                  canUnqueue ? (card) => void boardActions.unqueueCard(card) : undefined
                }
              />
            )}
          </div>
          <BoardCardSidePanel
            environmentId={environmentId}
            card={selectedCard}
            allCardsById={allCardsById}
            linkedThread={
              selectedCard?.threadId ? (threadsById.get(selectedCard.threadId) ?? null) : null
            }
            milestone={
              selectedCard?.milestoneId
                ? (milestonesById.get(selectedCard.milestoneId) ?? null)
                : null
            }
            project={
              selectedCard !== null ? (projectsById.get(selectedCard.projectId) ?? null) : null
            }
            providerEntryByInstanceId={providerEntryByInstanceId}
            queueRank={
              selectedCard !== null ? (queueRankByCardId.get(selectedCard.id) ?? null) : null
            }
            canEdit={canEdit}
            onClose={() => selectCardId(null)}
            onEdit={openEditDialog}
            onSelectCard={selectCardId}
            onStartThread={canStartThread ? (card) => void startThread(card) : undefined}
            onMarkReviewed={(card) => void markReviewed(card)}
            onMarkDone={canMove ? (card) => void markDone(card) : undefined}
            onMergeCard={canMerge ? (card) => void boardActions.mergeCard(card) : undefined}
            onRemoveWorktree={
              canRemoveWorktree ? (card) => void boardActions.removeWorktree(card) : undefined
            }
            onSendBackCard={canSendBack ? setSendingBackCard : undefined}
            onSendBackToResolve={
              canSendBack ? (card) => void boardActions.sendBackToResolve(card) : undefined
            }
            onRetryCard={canRetry ? (card) => void boardActions.retryCard(card) : undefined}
          />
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
          threads={dialogThreads}
          threadsById={threadsById}
          milestonesByProject={milestonesByProject}
          projectCards={committedCards}
          projects={environmentProjects}
          canMoveProject={canMoveProject}
          showProjectPickerInCreate
          defaultProjectId={defaultCreateProjectId}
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

      {prefixDialogOpen && activeSettingsProject !== null ? (
        <ProjectBoardPrefixDialog
          key={prefixDialogSession}
          environmentId={environmentId}
          projectId={activeSettingsProject.id}
          projectTitle={activeSettingsProject.title}
          currentPrefix={activeSettingsPrefix}
          open
          onOpenChange={setPrefixDialogOpen}
        />
      ) : null}

      {activeSettingsProject !== null ? (
        <ProjectBoardMilestonesDialog
          environmentId={environmentId}
          projectId={activeSettingsProject.id}
          projectTitle={activeSettingsProject.title}
          milestones={activeSettingsMilestones}
          open={milestonesDialogOpen}
          onOpenChange={setMilestonesDialogOpen}
        />
      ) : null}

      {concurrencyDialogOpen && activeSettingsProject !== null ? (
        <ProjectBoardConcurrencyDialog
          key={concurrencyDialogSession}
          environmentId={environmentId}
          projectId={activeSettingsProject.id}
          projectTitle={activeSettingsProject.title}
          currentLimit={activeSettingsConcurrencyLimit}
          open
          onOpenChange={setConcurrencyDialogOpen}
        />
      ) : null}

      <ProjectBoardSendBackDialog
        card={sendingBackCard}
        pending={sendBackPending}
        onOpenChange={(open) => {
          if (!open) setSendingBackCard(null);
        }}
        onSubmit={(message) => void handleSubmitSendBack(message)}
      />
    </SidebarInset>
  );
}
