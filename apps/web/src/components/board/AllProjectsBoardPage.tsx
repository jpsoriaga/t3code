import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  applyProjectBoardMoves,
  applyProjectBoardProjectMoves,
} from "@t3tools/client-runtime/state/project-board";
import {
  EnvironmentId,
  ProjectId,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectBoardColumn,
  type ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { CircleAlertIcon, KanbanIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { sidebarProviderEntriesAtom } from "~/components/Sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "~/components/WorkspaceBreadcrumb";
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
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { SidebarInset } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useArchivedThreadSnapshots } from "~/lib/archivedThreadsState";
import { useProjects, useThreadShellsForProjectRefs } from "~/state/entities";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import type { Project } from "~/types";
import { ProjectBoardCardDialog, type ProjectBoardCardDraft } from "./ProjectBoardCardDialog";
import type { ProjectBoardLinkedThread } from "./ProjectBoardCardItem";
import {
  BOARD_ALL_PROJECTS_LAST_PROJECT_STORAGE_KEY,
  isBoardLinkedThreadReadyToReview,
  resolveAllProjectsDefaultProjectId,
} from "./boardPreferences";
import { resolveSameProjectBeforeCardId } from "./projectBoardDnd";
import {
  BoardMultiSelectFilter,
  BoardReadyToReviewBadge,
  collectBoardLabels,
  commandErrorMessage,
  filterCardsByLabels,
  ProjectBoardColumnsView,
  ProjectBoardDeleteDialog,
  ProjectBoardSkeleton,
  useReviewBoardCard,
  useSaveBoardCard,
} from "./ProjectBoardShared";
import { useStartBoardCardThread } from "./useStartBoardCardThread";

type DialogState =
  | { readonly mode: "create"; readonly column: ProjectBoardColumn }
  | { readonly mode: "edit"; readonly card: ProjectBoardCard };

const StringArraySchema = Schema.Array(Schema.String);
const ProjectIdArraySchema = Schema.Array(ProjectId);
const NullableProjectIdSchema = Schema.NullOr(ProjectId);

export function AllProjectsBoardPage(props: { readonly environmentId: string }) {
  const gt = useGT();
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
  const pendingMoves = useAtomValue(projectBoardEnvironment.pendingMoves(environmentId));
  const pendingProjectMoves = useAtomValue(
    projectBoardEnvironment.pendingProjectMoves(environmentId),
  );
  const afterProjectMoves = applyProjectBoardProjectMoves(
    query.data?.cards ?? [],
    pendingProjectMoves,
    null,
  );
  const committedCards = applyProjectBoardMoves(afterProjectMoves, pendingMoves).filter((card) =>
    projectsById.has(card.projectId),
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
  const visibleCards = filterCardsByLabels(projectFilteredCards, selectedLabels);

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
  const canCreateCard = canCreate && environmentProjects.length > 0;

  const createCard = useAtomCommand(projectBoardEnvironment.createCard);
  const saveCard = useSaveBoardCard(environmentId);
  const { markReviewed, markDone } = useReviewBoardCard(environmentId);
  const moveCard = useAtomCommand(projectBoardEnvironment.moveCard);
  const deleteCard = useAtomCommand(projectBoardEnvironment.deleteCard);
  const canStartThread = useAtomValue(
    projectBoardEnvironment.linkStartedThread.permissionAtom(environmentId),
  );
  const startThread = useStartBoardCardThread(environmentId);

  const [storedLastProjectId, setStoredLastProjectId] = useLocalStorage(
    BOARD_ALL_PROJECTS_LAST_PROJECT_STORAGE_KEY,
    null,
    NullableProjectIdSchema,
  );
  const defaultCreateProjectId = resolveAllProjectsDefaultProjectId(
    storedLastProjectId,
    environmentProjects,
  );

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

  function openCreateDialog(column: ProjectBoardColumn) {
    setDialogSession((count) => count + 1);
    setDialogState({ mode: "create", column });
  }

  function openEditDialog(card: ProjectBoardCard) {
    setDialogSession((count) => count + 1);
    setDialogState({ mode: "edit", card });
  }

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
  ) {
    const result = await moveCard({
      environmentId,
      input: {
        projectId: card.projectId,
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
    setDeletingCard(null);
  }

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <WorkspaceBreadcrumb
            ariaLabel={gt`Board breadcrumb`}
            className="min-w-0 flex-1 overflow-clip [overflow-clip-margin:2px]"
          >
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T context="page title, all projects kanban board">All boards</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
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
            {canCreateCard && committedCards.length > 0 ? (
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
                    <T>Cards from every project in this environment will appear here.</T>
                  </EmptyDescription>
                </EmptyHeader>
                {canCreateCard ? (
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
            <ProjectBoardColumnsView
              environmentId={environmentId}
              committedCards={visibleCards}
              threadsById={threadsById}
              providerEntryByInstanceId={providerEntryByInstanceId}
              projectsById={projectsById}
              openOnClick
              canCreate={canCreateCard}
              canEdit={canEdit}
              canMove={canMove}
              canDelete={canDelete}
              onCreate={openCreateDialog}
              onEdit={openEditDialog}
              onMove={(target, nextColumn) => void handleMoveCard(target, nextColumn)}
              onDropCard={(card, placement, displayCards) => {
                const beforeCardId = resolveSameProjectBeforeCardId({
                  displayCards,
                  activeCardId: card.id,
                  projectId: card.projectId,
                  placement,
                });
                void handleMoveCard(card, placement.column, beforeCardId);
              }}
              onDelete={setDeletingCard}
              onStartThread={canStartThread ? (card) => void startThread(card) : undefined}
              onMarkReviewed={(card) => void markReviewed(card)}
              onMarkDone={(card) => void markDone(card)}
            />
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
          threads={dialogThreads}
          threadsById={threadsById}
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
    </SidebarInset>
  );
}
