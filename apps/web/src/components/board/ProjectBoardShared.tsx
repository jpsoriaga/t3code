import {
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
  formatProjectBoardMarkdown,
  isProjectBoardCardArchived,
  parseProjectBoardQuickAdd,
  type ParsedProjectBoardQuickAdd,
  type PendingProjectBoardMove,
  type ProjectBoardMarkdownThreadInfo,
} from "@t3tools/client-runtime/state/project-board";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  formatProjectBoardCardRef,
  openProjectBoardBlockers,
  PROJECT_BOARD_COLUMNS,
  PROJECT_BOARD_SEND_BACK_MESSAGE_MAX_LENGTH,
  projectBoardCardAgentStatus,
  ProjectBoardCardId,
  type EnvironmentId,
  type ProjectBoardCard,
  type ProjectBoardCardAgentStatus,
  type ProjectBoardChecklistEdit,
  type ProjectBoardColumn,
  type ProjectBoardMilestone,
  type ProjectBoardMilestoneId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  ChevronDownIcon,
  CircleHelpIcon,
  ClipboardCopyIcon,
  FilterIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchIcon,
  TagIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  type ComponentProps,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { resolveSidebarRowStatus } from "~/components/Sidebar.logic";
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
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Kbd } from "~/components/ui/kbd";
import { Textarea } from "~/components/ui/textarea";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { ScrollArea } from "~/components/ui/scroll-area";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Skeleton } from "~/components/ui/skeleton";
import { toastManager } from "~/components/ui/toast";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useAtomCommand } from "~/state/use-atom-command";
import type { Project } from "~/types";
import {
  boardThreadActivity,
  computeQueueRanksByCardId,
  isBoardLinkedThreadReadyToReview,
} from "./boardPreferences";
import { BOARD_COLUMN_LABELS, BOARD_PRIORITY_LABELS } from "./boardColumns";
import type { ProjectBoardCardDraft } from "./ProjectBoardCardDialog";
import {
  ProjectBoardCardItem,
  ProjectBoardCardOverlay,
  ProjectBoardExitingCard,
  type ProjectBoardLinkedThread,
} from "./ProjectBoardCardItem";
import {
  boardCollisionDetection,
  boardColumnDroppableId,
  boardMilestoneDroppableId,
  computeBoardCardDropPlacement,
  parseBoardColumnDroppableId,
  parseBoardMilestoneDroppableId,
  resolveBoardCardDrop,
  type ProjectBoardPlacement,
} from "./projectBoardDnd";

const BOARD_MILESTONE_COLLAPSED_STORAGE_KEY = "t3code:board-milestone-collapsed:v1";
const StringArraySchema = Schema.Array(Schema.String);
const NO_MILESTONE_COLLAPSE_KEY = "none";

export function useBlockedMoveFeedback() {
  const gt = useGT();
  const m = useMessages();
  const [shakingCardId, setShakingCardId] = useState<ProjectBoardCardId | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the one-shot CSS shake class after its 320ms animation completes
  useEffect(() => {
    if (shakingCardId === null) return;
    const timer = window.setTimeout(() => {
      setShakingCardId(null);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [shakingCardId]);

  function notifyBlocked(card: ProjectBoardCard, openBlockers: ReadonlyArray<ProjectBoardCard>) {
    setShakingCardId(card.id);
    const first = openBlockers[0];
    if (first === undefined) return;
    const cardRef = formatProjectBoardCardRef(card);
    const blockerRef = formatProjectBoardCardRef(first);
    const blockerColumn = m(BOARD_COLUMN_LABELS[first.column]);
    toastManager.add({
      type: "warning",
      title: gt`${{ cardRef }} is blocked by ${{ blockerRef }} (${{ column: blockerColumn }})`,
    });
  }

  return { shakingCardId, notifyBlocked };
}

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
        ...(projectChanged
          ? {}
          : {
              threadId: draft.threadId,
              milestoneId: draft.milestoneId,
              blockedBy: draft.blockedBy,
            }),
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

/** Applies one checklist change at once, shown before the server answers; a failure toasts. */
export function useEditBoardChecklist(environmentId: EnvironmentId) {
  const gt = useGT();
  const editChecklist = useAtomCommand(projectBoardEnvironment.editChecklist);

  return async function edit(
    card: Pick<ProjectBoardCard, "id" | "projectId">,
    change: ProjectBoardChecklistEdit,
  ): Promise<boolean> {
    const result = await editChecklist({
      environmentId,
      input: { projectId: card.projectId, cardId: card.id, edit: change },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update checklist`,
        description: commandErrorMessage(result, gt`Failed to update card.`),
      });
      return false;
    }
    return true;
  };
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

export function useArchiveBoardCard(environmentId: EnvironmentId) {
  const gt = useGT();
  const setArchivedCommand = useAtomCommand(projectBoardEnvironment.setArchived);

  async function setArchived(card: ProjectBoardCard, archived: boolean): Promise<boolean> {
    const result = await setArchivedCommand({
      environmentId,
      input: {
        projectId: card.projectId,
        cardId: card.id,
        archived,
      },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: archived ? gt`Could not archive card` : gt`Could not restore card`,
        description: commandErrorMessage(
          result,
          archived ? gt`Failed to archive card.` : gt`Failed to restore card.`,
        ),
      });
      return false;
    }
    return true;
  }

  async function archiveAllDone(cards: ReadonlyArray<ProjectBoardCard>): Promise<boolean> {
    if (cards.length === 0) return true;
    let failed = 0;
    for (const card of cards) {
      const result = await setArchivedCommand({
        environmentId,
        input: {
          projectId: card.projectId,
          cardId: card.id,
          archived: true,
        },
      });
      if (result._tag === "Failure") {
        failed += 1;
      }
    }
    if (failed > 0) {
      toastManager.add({
        type: "error",
        title: gt`Could not archive all cards`,
        description: gt`${plural(
          { count: failed },
          {
            one: part`${{ count: failed }} card failed to archive.`,
            other: part`${{ count: failed }} cards failed to archive.`,
          },
        )}`,
      });
      return false;
    }
    toastManager.add({
      type: "success",
      title: gt`${plural(
        { count: cards.length },
        {
          one: part`Archived ${{ count: cards.length }} card`,
          other: part`Archived ${{ count: cards.length }} cards`,
        },
      )}`,
    });
    return true;
  }

  return { setArchived, archiveAllDone };
}

function buildMergeConflictResolveMessage(
  card: Pick<ProjectBoardCard, "branch" | "baseBranch">,
): string {
  const branch = card.branch ?? "";
  const baseBranch = card.baseBranch ?? "";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- prompt sent to the linked coding agent stays in English
  return `Merging \`${branch}\` into \`${baseBranch}\` conflicts. Rebase \`${branch}\` onto \`${baseBranch}\` (or merge \`${baseBranch}\` into it), resolve every conflict, commit, and stop.`;
}

/** Toasts when the server queued a card it was asked to start, because the project is full. */
export function useNotifyQueuedStart() {
  const gt = useGT();
  return (card: ProjectBoardCard): void => {
    if (card.queueOrder === null) return;
    const cardRef = formatProjectBoardCardRef(card);
    toastManager.add({
      type: "info",
      title: gt`${{ cardRef }} queued`,
      description: gt`This project is at its limit of running agents. The card starts when one finishes.`,
    });
  };
}

export function useBoardCardActions(environmentId: EnvironmentId) {
  const gt = useGT();
  const mergeCardCommand = useAtomCommand(projectBoardEnvironment.mergeCard);
  const removeWorktreeCommand = useAtomCommand(projectBoardEnvironment.removeCardWorktree);
  const sendBackCommand = useAtomCommand(projectBoardEnvironment.sendBackCard);
  const retryCommand = useAtomCommand(projectBoardEnvironment.retryCard);
  const queueCardsCommand = useAtomCommand(projectBoardEnvironment.queueCards);
  const unqueueCardCommand = useAtomCommand(projectBoardEnvironment.unqueueCard);
  const notifyQueuedStart = useNotifyQueuedStart();

  async function removeWorktree(card: ProjectBoardCard): Promise<boolean> {
    const result = await removeWorktreeCommand({
      environmentId,
      input: { projectId: card.projectId, cardId: card.id },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not remove worktree`,
        description: commandErrorMessage(result, gt`Failed to remove worktree.`),
      });
      return false;
    }
    toastManager.add({
      type: "success",
      title: gt`Worktree removed`,
    });
    return true;
  }

  async function mergeCard(card: ProjectBoardCard): Promise<boolean> {
    const result = await mergeCardCommand({
      environmentId,
      input: { projectId: card.projectId, cardId: card.id },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not merge card`,
        description: commandErrorMessage(result, gt`Failed to merge card.`),
      });
      return false;
    }
    if (result.value.status === "conflict") {
      toastManager.add({
        type: "warning",
        title: gt`Merge conflict`,
        description: gt`Send back to resolve the conflict before merging.`,
      });
      return false;
    }
    const cardRef = formatProjectBoardCardRef(card);
    toastManager.add({
      type: "success",
      title: gt`Merged ${{ cardRef }}`,
      actionProps: {
        children: gt`Remove worktree`,
        onClick: () => {
          void removeWorktree(card);
        },
      },
    });
    return true;
  }

  async function sendBackCard(card: ProjectBoardCard, message: string): Promise<boolean> {
    const result = await sendBackCommand({
      environmentId,
      input: { projectId: card.projectId, cardId: card.id, message },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not send card back`,
        description: commandErrorMessage(result, gt`Failed to send feedback to the linked thread.`),
      });
      return false;
    }
    return true;
  }

  async function sendBackToResolve(card: ProjectBoardCard): Promise<boolean> {
    return sendBackCard(card, buildMergeConflictResolveMessage(card));
  }

  async function retryCard(card: ProjectBoardCard): Promise<boolean> {
    const result = await retryCommand({
      environmentId,
      input: { projectId: card.projectId, cardId: card.id },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not retry card`,
        description: commandErrorMessage(result, gt`Failed to retry card.`),
      });
      return false;
    }
    notifyQueuedStart(result.value);
    return true;
  }

  async function queueCards(
    projectId: ProjectId,
    cardIds: ReadonlyArray<ProjectBoardCardId>,
  ): Promise<boolean> {
    const result = await queueCardsCommand({
      environmentId,
      input: { projectId, cardIds },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not queue cards`,
        description: commandErrorMessage(result, gt`Failed to queue cards.`),
      });
      return false;
    }
    return true;
  }

  async function unqueueCard(card: ProjectBoardCard): Promise<boolean> {
    const result = await unqueueCardCommand({
      environmentId,
      input: { projectId: card.projectId, cardId: card.id },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not un-queue card`,
        description: commandErrorMessage(result, gt`Failed to un-queue card.`),
      });
      return false;
    }
    return true;
  }

  return {
    mergeCard,
    removeWorktree,
    sendBackCard,
    sendBackToResolve,
    retryCard,
    queueCards,
    unqueueCard,
  };
}

export function useCopyBoardMarkdown(input: {
  readonly cards: ReadonlyArray<ProjectBoardCard>;
  readonly allCardsById?: ReadonlyMap<ProjectBoardCardId, ProjectBoardCard> | undefined;
  readonly threadsById: ReadonlyMap<ThreadId, ProjectBoardLinkedThread>;
  readonly milestonesById?: ReadonlyMap<ProjectBoardMilestoneId, ProjectBoardMilestone> | undefined;
  readonly projects?: ReadonlyArray<Project> | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => {
      toastManager.add({
        type: "success",
        title: gt`Board copied as Markdown`,
      });
    },
    onError: () => {
      toastManager.add({
        type: "error",
        title: gt`Could not copy board`,
      });
    },
  });

  const untitledThreadLabel = gt`Untitled thread`;
  const runningLabel = gt({ context: "linked thread status in markdown" })`running`;
  const waitingLabel = gt({ context: "linked thread status in markdown" })`waiting for input`;
  const erroredLabel = gt({ context: "linked thread status in markdown" })`errored`;
  const idleLabel = gt({ context: "linked thread status in markdown" })`idle`;
  const emptyColumnLabel = gt`No cards`;

  function copyBoard() {
    const markdownThreads = new Map<ThreadId, ProjectBoardMarkdownThreadInfo>();
    for (const [id, thread] of input.threadsById) {
      const title = thread.title.trim() || untitledThreadLabel;
      let status: string | null = null;
      if (thread.archivedAt === null && thread.shell !== undefined) {
        const rowStatus = resolveSidebarRowStatus(thread.shell);
        if (rowStatus === "preparing" || rowStatus === "working") {
          status = runningLabel;
        } else if (
          rowStatus === "input" ||
          rowStatus === "approval" ||
          rowStatus === "request" ||
          rowStatus === "waiting"
        ) {
          status = waitingLabel;
        } else if (rowStatus === "failed" || rowStatus === "limited") {
          status = erroredLabel;
        } else {
          status = idleLabel;
        }
      }
      markdownThreads.set(id, { title, status });
    }

    const markdown = formatProjectBoardMarkdown({
      cards: input.cards,
      allCardsById: input.allCardsById,
      threadsById: markdownThreads,
      milestonesById: input.milestonesById,
      projects: input.projects,
      labels: {
        columns: {
          todo: m(BOARD_COLUMN_LABELS.todo),
          building: m(BOARD_COLUMN_LABELS.building),
          review: m(BOARD_COLUMN_LABELS.review),
          done: m(BOARD_COLUMN_LABELS.done),
        },
        priorities: {
          low: m(BOARD_PRIORITY_LABELS.low).toLowerCase(),
          medium: m(BOARD_PRIORITY_LABELS.medium).toLowerCase(),
          high: m(BOARD_PRIORITY_LABELS.high).toLowerCase(),
        },
        emptyColumn: emptyColumnLabel,
        checklist: (done, total) => gt`checklist ${{ done }}/${{ total }}`,
        thread: (title, status) =>
          status ? gt`thread: ${{ title }} · ${{ status }}` : gt`thread: ${{ title }}`,
        milestone: (name) => gt`milestone: ${{ name }}`,
        blockedBy: (refs) => gt`blocked by ${{ refs: refs.join(", ") }}`,
      },
    });
    copyToClipboard(markdown, undefined);
  }

  return copyBoard;
}

export function BoardCopyMarkdownButton(props: { readonly onClick: () => void }) {
  const gt = useGT();
  const label = gt`Copy board as Markdown`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={label}
          data-testid="project-board-copy-markdown"
          onClick={props.onClick}
        />
      }
      label={label}
    >
      <ClipboardCopyIcon aria-hidden />
    </SharedTooltipTrigger>
  );
}

export function BoardSearchInput(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly inputRef: RefObject<HTMLInputElement | null>;
}) {
  const gt = useGT();
  const { value, onChange, inputRef } = props;
  const [expanded, setExpanded] = useState(false);
  const showExpanded = expanded || value.length > 0;

  function handleExpand() {
    setExpanded(true);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (value.length > 0) {
      onChange("");
    } else {
      setExpanded(false);
      event.currentTarget.blur();
    }
  }

  return (
    <div className="flex items-center">
      {!showExpanded ? (
        <span className="sm:hidden">
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={gt`Search cards`}
                data-testid="project-board-search-trigger"
                onClick={handleExpand}
              />
            }
            label={gt`Search cards`}
          >
            <SearchIcon aria-hidden />
          </SharedTooltipTrigger>
        </span>
      ) : null}
      <div
        className={cn(
          "relative items-center rounded-lg border border-input bg-background text-xs transition-colors duration-150 ease-out focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring motion-reduce:transition-none",
          showExpanded ? "flex w-28 sm:w-36" : "hidden sm:flex sm:w-36",
        )}
      >
        <SearchIcon
          aria-hidden
          className="pointer-events-none ml-2 size-3.5 shrink-0 text-muted-foreground"
        />
        <input
          ref={inputRef}
          type="search"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={() => {
            if (value.length === 0) setExpanded(false);
          }}
          onKeyDown={handleKeyDown}
          placeholder={gt`Search cards`}
          aria-label={gt`Search cards`}
          data-testid="project-board-search-input"
          className="h-7 min-w-0 flex-1 bg-transparent px-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
        />
        <span className="flex size-6 shrink-0 items-center justify-center">
          {value.length > 0 ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Clear search`}
                  data-testid="project-board-search-clear"
                  onClick={() => {
                    onChange("");
                    inputRef.current?.focus();
                  }}
                />
              }
              label={gt`Clear search`}
            >
              <XIcon aria-hidden />
            </SharedTooltipTrigger>
          ) : (
            <span className="pointer-events-none hidden sm:inline-flex">
              <Kbd>/</Kbd>
            </span>
          )}
        </span>
      </div>
    </div>
  );
}

function BoardQuickAdd(props: {
  readonly column: ProjectBoardColumn;
  readonly columnLabel: string;
  readonly onQuickAdd: (
    column: ProjectBoardColumn,
    parsed: ParsedProjectBoardQuickAdd,
    projectId?: ProjectId,
  ) => Promise<boolean>;
  readonly projects?: ReadonlyArray<Project> | undefined;
  readonly selectedProjectId?: ProjectId | null | undefined;
  readonly onSelectProject?: ((projectId: ProjectId) => void) | undefined;
}) {
  const gt = useGT();
  const { column, columnLabel, onQuickAdd, projects, selectedProjectId, onSelectProject } = props;
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const selectedProject =
    projects && selectedProjectId
      ? (projects.find((project) => project.id === selectedProjectId) ?? projects[0] ?? null)
      : (projects?.[0] ?? null);

  async function submit() {
    if (submitting) return;
    const parsed = parseProjectBoardQuickAdd(text);
    if (parsed === null) return;
    setSubmitting(true);
    const created = await onQuickAdd(column, parsed, selectedProject?.id);
    setSubmitting(false);
    if (created) {
      setText("");
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void submit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setText("");
      event.currentTarget.blur();
    }
  }

  return (
    <div className="px-3 pb-1.5">
      <div className="flex items-center gap-1 rounded-lg border border-border/70 bg-background/80 pl-2 pr-1 focus-within:border-ring/70 focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring">
        <PlusIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          ref={inputRef}
          value={text}
          disabled={submitting}
          onChange={(event) => setText(event.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={handleKeyDown}
          placeholder={gt`Add a card…`}
          aria-label={gt`Quick add card to ${{ column: columnLabel }}`}
          data-testid={`project-board-quick-add-${column}`}
          className="h-7 min-w-0 flex-1 bg-transparent px-1 text-xs text-foreground outline-none placeholder:text-muted-foreground/80 disabled:opacity-50"
        />
        {projects && projects.length > 0 && selectedProject && onSelectProject ? (
          <Menu>
            <SharedTooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Quick add project: ${{ project: selectedProject.title }}`}
                      data-testid={`project-board-quick-add-project-${column}`}
                    />
                  }
                />
              }
              label={gt`Project: ${{ project: selectedProject.title }}`}
            >
              <ProjectFavicon project={selectedProject} className="size-3.5 shrink-0" />
            </SharedTooltipTrigger>
            <MenuPopup align="end">
              {projects.map((project) => (
                <MenuItem key={project.id} onClick={() => onSelectProject(project.id)}>
                  <ProjectFavicon project={project} className="size-3.5 shrink-0" />
                  <span className="truncate">{project.title}</span>
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
      <div
        aria-hidden
        className={cn(
          "pointer-events-none mt-1 flex h-5 items-center gap-1 overflow-hidden px-0.5 text-2xs text-muted-foreground transition-opacity duration-150 motion-reduce:transition-none",
          focused ? "opacity-100" : "opacity-0",
        )}
      >
        <Kbd>#label</Kbd>
        <Kbd>!high</Kbd>
        <Kbd>!med</Kbd>
        <Kbd>!low</Kbd>
      </div>
    </div>
  );
}

const BOARD_CARD_PILL_TONE_CLASS = {
  info: "bg-info/12 text-info-foreground",
  warning: "bg-warning/12 text-warning-foreground",
  danger: "bg-destructive/12 text-destructive-foreground",
  success: "bg-success/12 text-success-foreground",
  neutral: "bg-muted text-foreground/85 dark:bg-white/6",
} as const;

const BOARD_CARD_PILL_DOT_CLASS = {
  info: "bg-info",
  warning: "bg-warning",
  danger: "bg-destructive",
  success: "bg-success",
  neutral: "bg-muted-foreground/60",
} as const;

/** The one pill shape cards use for agent status, blockers and other card states. */
export function BoardCardPill(
  props: Omit<ComponentProps<"span">, "className"> & {
    readonly tone: keyof typeof BOARD_CARD_PILL_TONE_CLASS;
    readonly dot?: boolean | undefined;
  },
) {
  const { tone, dot = false, children, ...rest } = props;
  return (
    <span
      {...rest}
      data-tone={tone}
      className={cn(
        "inline-flex h-6 max-w-full items-center gap-1.5 rounded-md px-2 text-xs font-medium",
        BOARD_CARD_PILL_TONE_CLASS[tone],
      )}
    >
      {dot ? (
        <span
          aria-hidden
          className={cn("size-1.5 shrink-0 rounded-full", BOARD_CARD_PILL_DOT_CLASS[tone])}
        />
      ) : null}
      {children}
    </span>
  );
}

export function ProjectBoardCardStatusPill(props: {
  readonly status: ProjectBoardCardAgentStatus | null;
  readonly queueRank?: number | null | undefined;
}) {
  const gt = useGT();
  const { status, queueRank } = props;
  if (status === null) return null;
  const pillProps = { "data-testid": "project-board-card-status-pill", "data-status": status };

  if (status === "merge-conflict") {
    return (
      <BoardCardPill tone="danger" dot {...pillProps}>
        <T>Merge conflict</T>
      </BoardCardPill>
    );
  }
  if (status === "queued") {
    const label =
      queueRank != null
        ? gt`Queued #${{ rank: queueRank }}`
        : gt({ context: "board card status" })`Queued`;
    return (
      <BoardCardPill tone="neutral" dot {...pillProps}>
        {label}
      </BoardCardPill>
    );
  }
  if (status === "starting") {
    return (
      <BoardCardPill tone="info" dot {...pillProps}>
        <T context="board card status">Starting</T>
      </BoardCardPill>
    );
  }
  if (status === "running") {
    return (
      <BoardCardPill tone="info" dot {...pillProps}>
        <T context="board card status">Running</T>
      </BoardCardPill>
    );
  }
  if (status === "needs-input") {
    return (
      <BoardCardPill tone="warning" dot {...pillProps}>
        <T context="board card status">Needs input</T>
      </BoardCardPill>
    );
  }
  return (
    <BoardCardPill tone="danger" dot {...pillProps}>
      <T context="board card status">Failed</T>
    </BoardCardPill>
  );
}

export function BoardWaitingForInputBadge(props: {
  readonly cards: ReadonlyArray<Pick<ProjectBoardCard, "refPrefix" | "refNumber">>;
  readonly active: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const { cards, active, onToggle } = props;
  if (cards.length === 0) return null;
  const refs = cards.map((card) => formatProjectBoardCardRef(card)).join(", ");
  const ariaLabel = gt`Filter cards waiting for input (${{ refs }})`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="sm"
          variant={active ? "secondary" : "outline"}
          aria-pressed={active}
          aria-label={ariaLabel}
          data-testid="project-board-waiting-input-badge"
          onClick={onToggle}
        />
      }
      label={refs}
    >
      <CircleHelpIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="tabular-nums">
        <span className="sr-only">?</span>
        {cards.length}
      </span>
    </SharedTooltipTrigger>
  );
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
              <Button
                size="sm"
                variant={activeCount > 0 ? "secondary" : "ghost-muted"}
                aria-label={label}
                data-testid={testId}
              >
                {icon === "project" ? (
                  <FilterIcon aria-hidden className="size-3.5" />
                ) : (
                  <TagIcon aria-hidden className="size-3.5" />
                )}
                <span className="hidden lg:inline">{label}</span>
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

export function BoardFilterMenuSub(props: {
  readonly icon: "project" | "label";
  readonly label: string;
  readonly options: ReadonlyArray<BoardFilterOption>;
  readonly selectedIds: ReadonlyArray<string>;
  readonly onToggle: (id: string) => void;
  readonly onClear: () => void;
  readonly testId?: string;
}) {
  const { icon, label, options, selectedIds, onToggle, onClear, testId } = props;
  if (options.length === 0) return null;
  const selectedSet = new Set(selectedIds);
  const activeCount = options.filter((option) => selectedSet.has(option.id)).length;

  return (
    <MenuSub>
      <MenuSubTrigger data-testid={testId}>
        {icon === "project" ? (
          <FilterIcon aria-hidden className="size-3.5" />
        ) : (
          <TagIcon aria-hidden className="size-3.5" />
        )}
        <span>{label}</span>
        {activeCount > 0 ? (
          <Badge variant="secondary" size="sm">
            {activeCount}
          </Badge>
        ) : null}
      </MenuSubTrigger>
      <MenuSubPopup>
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
      </MenuSubPopup>
    </MenuSub>
  );
}

export function ProjectBoardSkeleton() {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 auto-rows-max gap-3 overflow-x-hidden overflow-y-auto p-4 sm:p-5 md:auto-rows-auto md:grid-cols-[repeat(4,minmax(17.5rem,1fr))] md:overflow-x-auto md:overflow-y-hidden">
      {PROJECT_BOARD_COLUMNS.map((column) => (
        <div
          key={column}
          className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-muted/25 p-3"
        >
          <Skeleton className="h-5 w-24" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ))}
    </div>
  );
}

function cancelCardEnterAnimation(element: HTMLElement) {
  if (typeof element.getAnimations !== "function") return;
  for (const animation of element.getAnimations()) {
    if (animation instanceof CSSAnimation && animation.animationName === "board-card-enter") {
      animation.cancel();
    }
  }
}

function currentTranslate(element: HTMLElement): { x: number; y: number } {
  const transform = getComputedStyle(element).transform;
  if (!transform || transform === "none") return { x: 0, y: 0 };
  const matrix = new DOMMatrixReadOnly(transform);
  return { x: matrix.m41, y: matrix.m42 };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function TodoMilestoneGroup(props: {
  readonly milestoneId: ProjectBoardMilestoneId | null;
  readonly name: string;
  readonly projectTitle?: string | undefined;
  readonly count: number;
  readonly startAllCount?: number | undefined;
  readonly onStartAll?: (() => void) | undefined;
  readonly collapsed: boolean;
  readonly onToggleCollapse: () => void;
  readonly canMove: boolean;
  readonly isEmpty: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const {
    milestoneId,
    name,
    projectTitle,
    count,
    startAllCount = 0,
    onStartAll,
    collapsed,
    onToggleCollapse,
    canMove,
    isEmpty,
    children,
  } = props;
  const { setNodeRef, isOver } = useDroppable({
    id: boardMilestoneDroppableId(milestoneId),
    disabled: !canMove,
  });

  const headerTitle = projectTitle ? `${name} · ${count} (${projectTitle})` : `${name} · ${count}`;

  return (
    <div
      ref={setNodeRef}
      data-testid="project-board-milestone-group"
      data-milestone-id={milestoneId ?? NO_MILESTONE_COLLAPSE_KEY}
      className={cn(
        "flex flex-col gap-2 rounded-xl transition-colors",
        isOver && "bg-muted/50 ring-1 ring-ring/60",
      )}
    >
      <div className="flex h-7 items-center justify-between gap-2">
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              data-testid="project-board-milestone-header"
              data-milestone-id={milestoneId ?? NO_MILESTONE_COLLAPSE_KEY}
              aria-expanded={!collapsed}
              onClick={onToggleCollapse}
              className="-ml-1 flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
          label={headerTitle}
        >
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
              collapsed && "-rotate-90",
            )}
          />
          <span className="truncate font-medium">{name}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground/80">{count}</span>
          {projectTitle ? (
            <span className="truncate text-2xs font-normal text-muted-foreground/80">
              ({projectTitle})
            </span>
          ) : null}
        </SharedTooltipTrigger>
        {onStartAll !== undefined && startAllCount > 0 ? (
          <button
            type="button"
            data-testid="project-board-milestone-start-all"
            aria-label={gt`Start all`}
            onClick={onStartAll}
            className="shrink-0 cursor-pointer rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <T context="board milestone action">Start all</T>
          </button>
        ) : null}
      </div>
      {!collapsed ? (
        isEmpty ? (
          <div className="rounded-xl border border-dashed border-border px-2.5 py-3 text-center text-xs text-muted-foreground">
            <T>Drop cards here</T>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">{children}</div>
        )
      ) : null}
    </div>
  );
}

function ProjectBoardColumnSection(props: {
  readonly environmentId: EnvironmentId;
  readonly column: ProjectBoardColumn;
  readonly columnLabel: string;
  readonly cards: ReadonlyArray<ProjectBoardCard>;
  readonly allCardsById: ReadonlyMap<ProjectBoardCardId, ProjectBoardCard>;
  readonly milestones?: ReadonlyArray<ProjectBoardMilestone> | undefined;
  readonly milestonesById?: ReadonlyMap<ProjectBoardMilestoneId, ProjectBoardMilestone> | undefined;
  readonly showEmptyMilestones?: boolean | undefined;
  readonly collapsedMilestoneKeys?: ReadonlySet<string> | undefined;
  readonly onToggleMilestoneCollapse?: ((key: string) => void) | undefined;
  readonly shakingCardId?: ProjectBoardCardId | null | undefined;
  readonly activeCount: number;
  readonly isDraggingAny: boolean;
  /** Every card on the board, so a card that moved to another column leaves no exit ghost. */
  readonly boardCardIds: ReadonlySet<ProjectBoardCardId>;
  readonly archivedDoneCount?: number | undefined;
  readonly showArchived?: boolean | undefined;
  readonly onToggleShowArchived?: (() => void) | undefined;
  readonly onArchiveAllDone?: (() => void) | undefined;
  readonly searchQuery?: string | undefined;
  readonly threadsById: ReadonlyMap<ThreadId, ProjectBoardLinkedThread>;
  readonly providerEntryByInstanceId?: ReadonlyMap<string, SidebarProviderEntry> | undefined;
  readonly projectsById?: ReadonlyMap<ProjectId, Project> | undefined;
  readonly quickAddProjects?: ReadonlyArray<Project> | undefined;
  readonly quickAddProjectId?: ProjectId | null | undefined;
  readonly onSelectQuickAddProject?: ((projectId: ProjectId) => void) | undefined;
  readonly openOnClick?: boolean | undefined;
  readonly canCreate: boolean;
  readonly canEdit: boolean;
  readonly canMove: boolean;
  readonly canDelete: boolean;
  readonly canArchive?: boolean | undefined;
  readonly onCreate?: ((column: ProjectBoardColumn) => void) | undefined;
  readonly onQuickAdd?:
    | ((
        column: ProjectBoardColumn,
        parsed: ParsedProjectBoardQuickAdd,
        projectId?: ProjectId,
      ) => Promise<boolean>)
    | undefined;
  readonly onEdit: (card: ProjectBoardCard) => void;
  readonly onSelect?: ((card: ProjectBoardCard) => void) | undefined;
  readonly selectedCardId?: ProjectBoardCardId | null | undefined;
  readonly onMove: (card: ProjectBoardCard, column: ProjectBoardColumn) => void;
  readonly onDelete: (card: ProjectBoardCard) => void;
  readonly onArchive?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onRestore?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onStartThread?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkReviewed?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkDone?: ((card: ProjectBoardCard) => void) | undefined;
  readonly queueRankByCardId?: ReadonlyMap<ProjectBoardCardId, number> | undefined;
  readonly onMergeCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onRemoveWorktree?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onSendBackCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onSendBackToResolve?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onRetryCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onQueueCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onUnqueueCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onStartAllMilestone?:
    | ((group: {
        readonly milestoneId: ProjectBoardMilestoneId | null;
        readonly name: string;
        readonly cards: ReadonlyArray<ProjectBoardCard>;
      }) => void)
    | undefined;
  /** Shown at the right of the header, e.g. the agents working on the column's cards. */
  readonly headerAccessory?: ReactNode;
}) {
  const gt = useGT();
  const {
    environmentId,
    column,
    headerAccessory,
    columnLabel,
    cards,
    allCardsById,
    milestones = [],
    milestonesById,
    showEmptyMilestones = false,
    collapsedMilestoneKeys,
    onToggleMilestoneCollapse,
    shakingCardId = null,
    activeCount,
    isDraggingAny,
    boardCardIds,
    archivedDoneCount = 0,
    showArchived = false,
    onToggleShowArchived,
    onArchiveAllDone,
    searchQuery = "",
    threadsById,
    providerEntryByInstanceId,
    projectsById,
    quickAddProjects,
    quickAddProjectId,
    onSelectQuickAddProject,
    openOnClick = false,
    canCreate,
    canEdit,
    canMove,
    canDelete,
    canArchive = false,
    onCreate,
    onQuickAdd,
    onEdit,
    onSelect,
    selectedCardId = null,
    onMove,
    onDelete,
    onArchive,
    onRestore,
    onStartThread,
    onMarkReviewed,
    onMarkDone,
    queueRankByCardId,
    onMergeCard,
    onRemoveWorktree,
    onSendBackCard,
    onSendBackToResolve,
    onRetryCard,
    onQueueCard,
    onUnqueueCard,
    onStartAllMilestone,
  } = props;

  const { setNodeRef, isOver } = useDroppable({
    id: boardColumnDroppableId(column),
    disabled: !canMove,
  });

  const [prevCards, setPrevCards] = useState(cards);
  const [prevSearchQuery, setPrevSearchQuery] = useState(searchQuery);
  const [exitingCards, setExitingCards] = useState<ReadonlyArray<ProjectBoardCard>>([]);

  if (cards !== prevCards || searchQuery !== prevSearchQuery) {
    const searchChanged = searchQuery !== prevSearchQuery;
    setPrevCards(cards);
    setPrevSearchQuery(searchQuery);
    if (isDraggingAny || searchChanged || prefersReducedMotion()) {
      if (exitingCards.length > 0) setExitingCards([]);
    } else {
      const nextIds = new Set(cards.map((card) => card.id));
      const newlyRemoved = prevCards.filter(
        (card) => !nextIds.has(card.id) && !boardCardIds.has(card.id),
      );
      if (newlyRemoved.length > 0) {
        const newlyRemovedIds = new Set(newlyRemoved.map((card) => card.id));
        setExitingCards((current) => [
          ...current.filter((card) => !nextIds.has(card.id) && !newlyRemovedIds.has(card.id)),
          ...newlyRemoved,
        ]);
      } else if (exitingCards.some((card) => nextIds.has(card.id))) {
        setExitingCards((current) => current.filter((card) => !nextIds.has(card.id)));
      }
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- removes exiting cards after the 150ms CSS exit animation completes
  useEffect(() => {
    if (exitingCards.length === 0) return;
    const timer = window.setTimeout(() => {
      setExitingCards([]);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [exitingCards]);

  const showArchivedLabel = showArchived
    ? gt`Hide archived (${{ count: archivedDoneCount }})`
    : gt`Show archived (${{ count: archivedDoneCount }})`;
  const noMilestoneLabel = gt`No milestone`;

  function renderCardItem(card: ProjectBoardCard) {
    return (
      <ProjectBoardCardItem
        key={card.id}
        environmentId={environmentId}
        card={card}
        linkedThread={card.threadId ? (threadsById.get(card.threadId) ?? null) : null}
        milestone={card.milestoneId ? (milestonesById?.get(card.milestoneId) ?? null) : null}
        openBlockers={openProjectBoardBlockers(card, allCardsById)}
        isShaking={shakingCardId === card.id}
        providerEntryByInstanceId={providerEntryByInstanceId}
        project={projectsById ? (projectsById.get(card.projectId) ?? null) : null}
        openOnClick={openOnClick}
        searchQuery={searchQuery}
        isArchived={isProjectBoardCardArchived(card)}
        canEdit={canEdit}
        canMove={canMove}
        canDelete={canDelete}
        canArchive={canArchive}
        onEdit={onEdit}
        onSelect={onSelect}
        isSelected={selectedCardId === card.id}
        onMove={onMove}
        onDelete={onDelete}
        onArchive={onArchive}
        onRestore={onRestore}
        onStartThread={onStartThread}
        onMarkReviewed={onMarkReviewed}
        onMarkDone={onMarkDone}
        queueRank={queueRankByCardId?.get(card.id) ?? null}
        onMergeCard={onMergeCard}
        onRemoveWorktree={onRemoveWorktree}
        onSendBackCard={onSendBackCard}
        onSendBackToResolve={onSendBackToResolve}
        onRetryCard={onRetryCard}
        onQueueCard={onQueueCard}
        onUnqueueCard={onUnqueueCard}
      />
    );
  }

  const todoMilestoneGroups =
    column === "todo"
      ? (() => {
          const cardsByMilestone = new Map<ProjectBoardMilestoneId | null, ProjectBoardCard[]>();
          for (const card of cards) {
            const key =
              card.milestoneId !== null && milestonesById?.has(card.milestoneId)
                ? card.milestoneId
                : null;
            const bucket = cardsByMilestone.get(key);
            if (bucket !== undefined) {
              bucket.push(card);
            } else {
              cardsByMilestone.set(key, [card]);
            }
          }
          const groups: Array<{
            readonly key: string;
            readonly milestoneId: ProjectBoardMilestoneId | null;
            readonly name: string;
            readonly projectTitle: string | undefined;
            readonly cards: ReadonlyArray<ProjectBoardCard>;
          }> = [];
          for (const milestone of milestones) {
            const groupCards = cardsByMilestone.get(milestone.id) ?? [];
            if (!showEmptyMilestones && groupCards.length === 0) continue;
            groups.push({
              key: milestone.id,
              milestoneId: milestone.id,
              name: milestone.name,
              projectTitle: projectsById?.get(milestone.projectId)?.title,
              cards: groupCards,
            });
          }
          const ungroupedCards = cardsByMilestone.get(null) ?? [];
          if (ungroupedCards.length > 0 || (showEmptyMilestones && milestones.length > 0)) {
            groups.push({
              key: NO_MILESTONE_COLLAPSE_KEY,
              milestoneId: null,
              name: noMilestoneLabel,
              projectTitle: undefined,
              cards: ungroupedCards,
            });
          }
          return groups;
        })()
      : null;

  const useTodoGrouping = todoMilestoneGroups !== null && todoMilestoneGroups.length > 0;

  return (
    <section
      ref={setNodeRef}
      aria-label={columnLabel}
      data-testid={`project-board-column-${column}`}
      data-board-column={column}
      className={cn(
        "flex min-h-0 min-w-0 flex-col rounded-2xl border border-border/70 [--column-bg:color-mix(in_srgb,var(--muted)_50%,var(--background))] dark:[--column-bg:color-mix(in_srgb,white_3%,var(--background))] bg-muted/50 transition-colors dark:bg-white/[0.025]",
        isOver && "border-ring/60 bg-muted/70 dark:bg-white/[0.04]",
      )}
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 px-4">
        <div className="flex shrink-0 items-baseline gap-2">
          <h2 className="shrink-0 text-base font-semibold leading-5 text-foreground">
            {columnLabel}
          </h2>
          <span
            data-testid={`project-board-column-count-${column}`}
            className="text-sm tabular-nums text-muted-foreground"
          >
            {activeCount}
          </span>
        </div>
        <div className="flex min-w-0 shrink items-center gap-1">
          {column === "todo" && canMove ? (
            <span
              data-testid="project-board-column-hint"
              className="hidden truncate text-xs text-muted-foreground sm:inline"
            >
              <T>Drag to Building to start</T>
            </span>
          ) : null}
          {headerAccessory}
          {column === "done" && archivedDoneCount > 0 && onToggleShowArchived !== undefined ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost-muted"
                  aria-label={showArchivedLabel}
                  aria-pressed={showArchived}
                  data-testid="project-board-toggle-archived"
                  onClick={onToggleShowArchived}
                />
              }
              label={showArchivedLabel}
            >
              <ArchiveIcon aria-hidden />
              <span className="tabular-nums">
                {showArchived ? (
                  <T>
                    Hide archived (<Var>{archivedDoneCount}</Var>)
                  </T>
                ) : (
                  <T>
                    Show archived (<Var>{archivedDoneCount}</Var>)
                  </T>
                )}
              </span>
            </SharedTooltipTrigger>
          ) : null}
          {column === "done" && canArchive && activeCount > 0 && onArchiveAllDone !== undefined ? (
            <Menu>
              <SharedTooltipTrigger
                render={
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt`Done column actions`}
                        data-testid="project-board-done-actions"
                      />
                    }
                  />
                }
                label={gt`Column actions`}
              >
                <MoreHorizontalIcon aria-hidden />
              </SharedTooltipTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={onArchiveAllDone}>
                  <ArchiveIcon aria-hidden />
                  <T>Archive all done</T>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
          {canCreate && onCreate !== undefined ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Add card to ${{ column: columnLabel }}`}
                  onClick={() => onCreate(column)}
                />
              }
              label={gt`Add card to ${{ column: columnLabel }}`}
            >
              <PlusIcon aria-hidden />
            </SharedTooltipTrigger>
          ) : null}
        </div>
      </div>

      {canCreate && onQuickAdd !== undefined ? (
        <BoardQuickAdd
          column={column}
          columnLabel={columnLabel}
          onQuickAdd={onQuickAdd}
          projects={quickAddProjects}
          selectedProjectId={quickAddProjectId}
          onSelectProject={onSelectQuickAddProject}
        />
      ) : null}

      <ScrollArea className="min-h-0 flex-1">
        <SortableContext
          items={cards.map((card) => card.id)}
          strategy={verticalListSortingStrategy}
        >
          <div className="flex min-h-16 flex-col gap-2.5 px-3 pt-1 pb-3">
            {useTodoGrouping ? (
              <>
                {todoMilestoneGroups.map((group) => {
                  const eligibleCards = group.cards.filter(
                    (card) =>
                      card.column === "todo" && card.threadId === null && card.queueOrder === null,
                  );
                  return (
                    <TodoMilestoneGroup
                      key={group.key}
                      milestoneId={group.milestoneId}
                      name={group.name}
                      projectTitle={group.projectTitle}
                      count={group.cards.reduce(
                        (total, card) => total + (isProjectBoardCardArchived(card) ? 0 : 1),
                        0,
                      )}
                      startAllCount={eligibleCards.length}
                      onStartAll={
                        onStartAllMilestone !== undefined && eligibleCards.length > 0
                          ? () =>
                              onStartAllMilestone({
                                milestoneId: group.milestoneId,
                                name: group.name,
                                cards: eligibleCards,
                              })
                          : undefined
                      }
                      collapsed={collapsedMilestoneKeys?.has(group.key) ?? false}
                      onToggleCollapse={() => onToggleMilestoneCollapse?.(group.key)}
                      canMove={canMove}
                      isEmpty={group.cards.length === 0}
                    >
                      {group.cards.map(renderCardItem)}
                    </TodoMilestoneGroup>
                  );
                })}
                {exitingCards.map((card) => (
                  <ProjectBoardExitingCard
                    key={`exiting:${card.id}`}
                    environmentId={environmentId}
                    card={card}
                    linkedThread={card.threadId ? (threadsById.get(card.threadId) ?? null) : null}
                    milestone={
                      card.milestoneId ? (milestonesById?.get(card.milestoneId) ?? null) : null
                    }
                    providerEntryByInstanceId={providerEntryByInstanceId}
                    project={projectsById ? (projectsById.get(card.projectId) ?? null) : null}
                    searchQuery={searchQuery}
                    isArchived={isProjectBoardCardArchived(card)}
                    canEdit={false}
                    canMove={false}
                    canDelete={false}
                    onEdit={onEdit}
                    onMove={onMove}
                    onDelete={onDelete}
                  />
                ))}
              </>
            ) : cards.length === 0 && exitingCards.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border px-3 py-6 text-center">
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
              <>
                {cards.map(renderCardItem)}
                {exitingCards.map((card) => (
                  <ProjectBoardExitingCard
                    key={`exiting:${card.id}`}
                    environmentId={environmentId}
                    card={card}
                    linkedThread={card.threadId ? (threadsById.get(card.threadId) ?? null) : null}
                    milestone={
                      card.milestoneId ? (milestonesById?.get(card.milestoneId) ?? null) : null
                    }
                    providerEntryByInstanceId={providerEntryByInstanceId}
                    project={projectsById ? (projectsById.get(card.projectId) ?? null) : null}
                    searchQuery={searchQuery}
                    isArchived={isProjectBoardCardArchived(card)}
                    canEdit={false}
                    canMove={false}
                    canDelete={false}
                    onEdit={onEdit}
                    onMove={onMove}
                    onDelete={onDelete}
                  />
                ))}
              </>
            )}
          </div>
        </SortableContext>
      </ScrollArea>
    </section>
  );
}

const MAX_COLUMN_AVATARS = 4;

function collectColumnProviders(input: {
  readonly column: ProjectBoardColumn;
  readonly cards: ReadonlyArray<ProjectBoardCard>;
  readonly threadsById: ReadonlyMap<ThreadId, ProjectBoardLinkedThread>;
  readonly providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry> | undefined;
}): ReadonlyArray<SidebarProviderEntry> {
  const { column, cards, threadsById, providerEntryByInstanceId } = input;
  if (providerEntryByInstanceId === undefined || (column !== "building" && column !== "review")) {
    return [];
  }
  const seen = new Map<string, SidebarProviderEntry>();
  for (const card of cards) {
    if (card.threadId === null) continue;
    const liveShell = threadsById.get(card.threadId)?.shell ?? null;
    if (liveShell === null) continue;
    const activity = boardThreadActivity(liveShell);
    const agentStatus = projectBoardCardAgentStatus(card, activity);
    if (column === "building") {
      const rowStatus = resolveSidebarRowStatus(liveShell);
      const isRunning =
        agentStatus === "running" ||
        agentStatus === "starting" ||
        rowStatus === "preparing" ||
        rowStatus === "working";
      if (!isRunning) continue;
    } else {
      const isWaiting =
        agentStatus === "needs-input" || isBoardLinkedThreadReadyToReview(card, liveShell);
      if (!isWaiting) continue;
    }
    const runtimeInstanceId = liveShell.runtime?.providerInstanceId;
    const entry =
      (runtimeInstanceId !== undefined
        ? providerEntryByInstanceId.get(runtimeInstanceId)
        : undefined) ?? providerEntryByInstanceId.get(liveShell.modelSelection.instanceId);
    if (entry !== undefined && !seen.has(entry.instanceId)) {
      seen.set(entry.instanceId, entry);
    }
  }
  return [...seen.values()];
}

function ColumnProviderAvatarStack(props: {
  readonly column: "building" | "review";
  readonly providers: ReadonlyArray<SidebarProviderEntry>;
}) {
  const { column, providers } = props;
  if (providers.length === 0) return null;
  const visible = providers.slice(0, MAX_COLUMN_AVATARS);
  const overflow = providers.length - visible.length;
  return (
    <div
      data-testid={`project-board-column-avatars-${column}`}
      className="flex min-w-0 shrink items-center gap-1.5"
    >
      <div className="flex shrink-0 items-center -space-x-1.5">
        {visible.map((entry) => (
          <SharedTooltipTrigger
            key={entry.instanceId}
            render={
              <span
                data-testid="project-board-column-avatar"
                className="inline-flex size-6 items-center justify-center rounded-full bg-card ring-2 ring-(--column-bg)"
              />
            }
            label={entry.displayName}
          >
            <ProviderInstanceIcon
              driverKind={entry.driverKind}
              displayName={entry.displayName}
              accentColor={entry.accentColor}
              acpRegistryAgentId={entry.acpRegistryAgentId}
              acpRegistryIconUrl={entry.acpRegistryIconUrl}
              size="compact"
            />
          </SharedTooltipTrigger>
        ))}
        {overflow > 0 ? (
          <span
            data-testid="project-board-column-avatar-overflow"
            className="inline-flex size-6 items-center justify-center rounded-full bg-muted text-2xs font-medium text-muted-foreground ring-2 ring-(--column-bg) tabular-nums"
          >
            +{overflow}
          </span>
        ) : null}
      </div>
      <span className="truncate text-xs text-muted-foreground">
        {column === "building" ? (
          <T context="board column header label for running agent avatars">Builders</T>
        ) : (
          <T context="board column header label for review waiting agent avatars">Waiting</T>
        )}
      </span>
    </div>
  );
}

const BOARD_KEYBOARD_CODES = {
  start: ["Space"],
  cancel: ["Escape"],
  end: ["Space", "Enter"],
};

export function ProjectBoardColumnsView(props: {
  readonly environmentId: EnvironmentId;
  readonly committedCards: ReadonlyArray<ProjectBoardCard>;
  /** Unfiltered cards by id so blocker status stays accurate when filters/search hide a blocker. */
  readonly allCardsById?: ReadonlyMap<ProjectBoardCardId, ProjectBoardCard> | undefined;
  readonly milestones?: ReadonlyArray<ProjectBoardMilestone> | undefined;
  readonly milestonesById?: ReadonlyMap<ProjectBoardMilestoneId, ProjectBoardMilestone> | undefined;
  readonly showEmptyMilestones?: boolean | undefined;
  readonly shakingCardId?: ProjectBoardCardId | null | undefined;
  readonly onBlockedMove?:
    | ((card: ProjectBoardCard, openBlockers: ReadonlyArray<ProjectBoardCard>) => void)
    | undefined;
  readonly archivedDoneCount?: number | undefined;
  readonly showArchived?: boolean | undefined;
  readonly onToggleShowArchived?: (() => void) | undefined;
  readonly onArchiveAllDone?: (() => void) | undefined;
  readonly searchQuery?: string | undefined;
  readonly threadsById: ReadonlyMap<ThreadId, ProjectBoardLinkedThread>;
  readonly providerEntryByInstanceId?: ReadonlyMap<string, SidebarProviderEntry> | undefined;
  readonly projectsById?: ReadonlyMap<ProjectId, Project> | undefined;
  readonly quickAddProjects?: ReadonlyArray<Project> | undefined;
  readonly quickAddProjectId?: ProjectId | null | undefined;
  readonly onSelectQuickAddProject?: ((projectId: ProjectId) => void) | undefined;
  readonly openOnClick?: boolean | undefined;
  readonly canCreate: boolean;
  readonly canEdit: boolean;
  readonly canMove: boolean;
  readonly canDelete: boolean;
  readonly canArchive?: boolean | undefined;
  readonly onCreate?: ((column: ProjectBoardColumn) => void) | undefined;
  readonly onQuickAdd?:
    | ((
        column: ProjectBoardColumn,
        parsed: ParsedProjectBoardQuickAdd,
        projectId?: ProjectId,
      ) => Promise<boolean>)
    | undefined;
  readonly onEdit: (card: ProjectBoardCard) => void;
  readonly onSelect?: ((card: ProjectBoardCard) => void) | undefined;
  readonly selectedCardId?: ProjectBoardCardId | null | undefined;
  readonly onMove: (card: ProjectBoardCard, column: ProjectBoardColumn) => void;
  readonly onDropCard: (
    card: ProjectBoardCard,
    placement: ProjectBoardPlacement,
    displayCards: ReadonlyArray<ProjectBoardCard>,
  ) => void;
  readonly onDelete: (card: ProjectBoardCard) => void;
  readonly onArchive?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onRestore?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onStartThread?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkReviewed?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMarkDone?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onMergeCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onRemoveWorktree?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onSendBackCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onSendBackToResolve?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onRetryCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onQueueCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onUnqueueCard?: ((card: ProjectBoardCard) => void) | undefined;
  readonly onStartAllMilestone?:
    | ((group: {
        readonly milestoneId: ProjectBoardMilestoneId | null;
        readonly name: string;
        readonly cards: ReadonlyArray<ProjectBoardCard>;
      }) => void)
    | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const {
    environmentId,
    committedCards,
    allCardsById: providedAllCardsById,
    milestones = [],
    milestonesById,
    showEmptyMilestones = false,
    shakingCardId = null,
    onBlockedMove,
    archivedDoneCount = 0,
    showArchived = false,
    onToggleShowArchived,
    onArchiveAllDone,
    searchQuery = "",
    threadsById,
    providerEntryByInstanceId,
    projectsById,
    quickAddProjects,
    quickAddProjectId,
    onSelectQuickAddProject,
    openOnClick = false,
    canCreate,
    canEdit,
    canMove,
    canDelete,
    canArchive = false,
    onCreate,
    onQuickAdd,
    onEdit,
    onSelect,
    selectedCardId = null,
    onMove,
    onDropCard,
    onDelete,
    onArchive,
    onRestore,
    onStartThread,
    onMarkReviewed,
    onMarkDone,
    onMergeCard,
    onRemoveWorktree,
    onSendBackCard,
    onSendBackToResolve,
    onRetryCard,
    onQueueCard,
    onUnqueueCard,
    onStartAllMilestone,
  } = props;

  const [activeCardId, setActiveCardId] = useState<ProjectBoardCardId | null>(null);
  const [dragPreview, setDragPreview] = useState<PendingProjectBoardMove | null>(null);
  const [collapsedMilestoneIds, setCollapsedMilestoneIds] = useLocalStorage(
    BOARD_MILESTONE_COLLAPSED_STORAGE_KEY,
    [],
    StringArraySchema,
  );
  const collapsedMilestoneKeys = new Set(collapsedMilestoneIds);
  const columnsContainerRef = useRef<HTMLDivElement | null>(null);
  const cardRectsRef = useRef<Map<string, DOMRect>>(new Map());
  const flipAnimationsRef = useRef<WeakMap<HTMLElement, Animation>>(new WeakMap());

  const allCardsById =
    providedAllCardsById ?? new Map(committedCards.map((card) => [card.id, card] as const));
  const queueRankByCardId = computeQueueRanksByCardId(allCardsById.values());

  function handleToggleMilestoneCollapse(key: string) {
    setCollapsedMilestoneIds((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    );
  }

  const displayCards =
    dragPreview !== null ? applyProjectBoardMoves(committedCards, [dragPreview]) : committedCards;
  const activeCard =
    activeCardId !== null ? (displayCards.find((card) => card.id === activeCardId) ?? null) : null;
  const boardCardIds = new Set(displayCards.map((card) => card.id));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- FLIP animates non-drag card reorders and cross-column moves via WAAPI
  useLayoutEffect(() => {
    const container = columnsContainerRef.current;
    if (container === null) return;
    const elements = container.querySelectorAll<HTMLElement>(
      '[data-testid="project-board-card"][data-card-id]',
    );
    const nextRects = new Map<string, DOMRect>();
    const animateMoves = activeCardId === null && !prefersReducedMotion();

    for (const element of elements) {
      const id = element.dataset.cardId;
      if (!id || !boardCardIds.has(ProjectBoardCardId.make(id))) continue;
      // Measure the layout box without any in-flight transform: an optimistic move and its
      // server echo re-run this effect mid-animation, and a transformed rect reads as a new move.
      const visual = element.getBoundingClientRect();
      const offset = currentTranslate(element);
      const rect = new DOMRect(
        visual.left - offset.x,
        visual.top - offset.y,
        visual.width,
        visual.height,
      );
      nextRects.set(id, rect);
      const previous = cardRectsRef.current.get(id);
      if (previous === undefined) continue;
      if (Math.abs(previous.left - rect.left) < 1 && Math.abs(previous.top - rect.top) < 1) {
        continue;
      }
      // A known card remounting in another column is a move, not a new card: slide only.
      cancelCardEnterAnimation(element);
      if (!animateMoves || typeof element.animate !== "function") continue;
      const running = flipAnimationsRef.current.get(element);
      const inFlight = running?.playState === "running";
      running?.cancel();
      const dx = previous.left - rect.left + (inFlight ? offset.x : 0);
      const dy = previous.top - rect.top + (inFlight ? offset.y : 0);
      flipAnimationsRef.current.set(
        element,
        element.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
          { duration: 160, easing: "cubic-bezier(0.2, 0, 0, 1)" },
        ),
      );
    }

    cardRectsRef.current = nextRects;
  }, [boardCardIds, activeCardId]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: BOARD_KEYBOARD_CODES,
    }),
  );

  function handleColumnsKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      activeCardId !== null ||
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return;
    }
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.dataset.testid !== "project-board-card") {
      return;
    }
    const cardId = target.dataset.cardId;
    if (!cardId) return;

    if (event.key === "Enter") {
      if (onSelect === undefined && !canEdit) return;
      const card = displayCards.find((item) => item.id === cardId);
      if (card === undefined) return;
      event.preventDefault();
      if (onSelect !== undefined) {
        onSelect(card);
      } else {
        onEdit(card);
      }
      return;
    }

    if (
      event.key !== "ArrowUp" &&
      event.key !== "ArrowDown" &&
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight"
    ) {
      return;
    }

    const container = columnsContainerRef.current;
    if (container === null) return;

    const columnSections = PROJECT_BOARD_COLUMNS.map((column) => {
      const section = container.querySelector<HTMLElement>(`[data-board-column="${column}"]`);
      if (section === null) return [];
      return [...section.querySelectorAll<HTMLElement>('[data-testid="project-board-card"]')];
    });

    let colIndex = -1;
    let cardIndex = -1;
    for (let c = 0; c < columnSections.length; c += 1) {
      const idx = columnSections[c]!.indexOf(target);
      if (idx !== -1) {
        colIndex = c;
        cardIndex = idx;
        break;
      }
    }
    if (colIndex === -1 || cardIndex === -1) return;

    let nextTarget: HTMLElement | undefined;
    if (event.key === "ArrowUp") {
      nextTarget = columnSections[colIndex]![cardIndex - 1];
    } else if (event.key === "ArrowDown") {
      nextTarget = columnSections[colIndex]![cardIndex + 1];
    } else {
      const step = event.key === "ArrowLeft" ? -1 : 1;
      for (let c = colIndex + step; c >= 0 && c < columnSections.length; c += step) {
        const cardsInCol = columnSections[c]!;
        if (cardsInCol.length > 0) {
          nextTarget = cardsInCol[Math.min(cardIndex, cardsInCol.length - 1)];
          break;
        }
      }
    }

    if (nextTarget !== undefined) {
      event.preventDefault();
      nextTarget.focus();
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
    const overMilestone = parseBoardMilestoneDroppableId(overId);
    const overColumn =
      overMilestone !== null
        ? "todo"
        : (parseBoardColumnDroppableId(overId) ??
          displayCards.find((card) => card.id === overId)?.column ??
          null);
    if (overColumn === null) return;
    const milestoneChanged =
      overMilestone !== null && overMilestone.milestoneId !== currentCard.milestoneId;
    // Let SortableContext handle within-column displacement; preview column or milestone changes.
    if (overColumn === currentCard.column && !milestoneChanged) return;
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
      ...(placement.milestoneId !== undefined ? { milestoneId: placement.milestoneId } : {}),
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
    if (placement.column === "building") {
      const openBlockers = openProjectBoardBlockers(card, allCardsById);
      if (openBlockers.length > 0) {
        onBlockedMove?.(card, openBlockers);
        return;
      }
    }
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
        parseBoardMilestoneDroppableId(overId) !== null
          ? "todo"
          : (parseBoardColumnDroppableId(overId) ??
            displayCards.find((item) => item.id === overId)?.column ??
            null);
      if (!card || !overColumn) return undefined;
      return gt`Card ${{ title: card.title }} is over ${{ column: m(BOARD_COLUMN_LABELS[overColumn]) }}`;
    },
    onDragEnd({ active, over }) {
      const card = committedCards.find((item) => item.id === active.id);
      if (!card || !over) return undefined;
      const overId = String(over.id);
      const overColumn =
        parseBoardMilestoneDroppableId(overId) !== null
          ? "todo"
          : (parseBoardColumnDroppableId(overId) ??
            displayCards.find((item) => item.id === overId)?.column ??
            null);
      if (!overColumn) return undefined;
      if (overColumn === "building") {
        const openBlockers = openProjectBoardBlockers(card, allCardsById);
        const firstBlocker = openBlockers[0];
        if (firstBlocker !== undefined) {
          return gt`${{ cardRef: formatProjectBoardCardRef(card) }} is blocked by ${{ blockerRef: formatProjectBoardCardRef(firstBlocker) }} (${{ column: m(BOARD_COLUMN_LABELS[firstBlocker.column]) }})`;
        }
      }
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
      collisionDetection={boardCollisionDetection}
      accessibility={{ announcements: dndAnnouncements }}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <div
        ref={columnsContainerRef}
        onKeyDown={handleColumnsKeyDown}
        className="grid min-h-0 flex-1 grid-cols-1 auto-rows-max gap-3 overflow-x-hidden overflow-y-auto p-4 sm:p-5 md:auto-rows-auto md:grid-cols-[repeat(4,minmax(17.5rem,1fr))] md:overflow-x-auto md:overflow-y-hidden"
      >
        {PROJECT_BOARD_COLUMNS.map((column) => {
          const columnCards = displayCards.filter((card) => card.column === column);
          const activeCount = columnCards.reduce(
            (total, card) => total + (isProjectBoardCardArchived(card) ? 0 : 1),
            0,
          );
          const columnProviders =
            column === "building" || column === "review"
              ? collectColumnProviders({
                  column,
                  cards: columnCards,
                  threadsById,
                  providerEntryByInstanceId,
                })
              : [];
          const headerAccessory =
            (column === "building" || column === "review") && columnProviders.length > 0 ? (
              <ColumnProviderAvatarStack column={column} providers={columnProviders} />
            ) : undefined;
          return (
            <ProjectBoardColumnSection
              key={column}
              environmentId={environmentId}
              column={column}
              columnLabel={m(BOARD_COLUMN_LABELS[column])}
              headerAccessory={headerAccessory}
              cards={columnCards}
              allCardsById={allCardsById}
              milestones={column === "todo" ? milestones : undefined}
              milestonesById={milestonesById}
              showEmptyMilestones={showEmptyMilestones}
              collapsedMilestoneKeys={collapsedMilestoneKeys}
              onToggleMilestoneCollapse={handleToggleMilestoneCollapse}
              shakingCardId={shakingCardId}
              activeCount={activeCount}
              isDraggingAny={activeCardId !== null}
              boardCardIds={boardCardIds}
              archivedDoneCount={column === "done" ? archivedDoneCount : 0}
              showArchived={column === "done" ? showArchived : false}
              onToggleShowArchived={column === "done" ? onToggleShowArchived : undefined}
              onArchiveAllDone={column === "done" ? onArchiveAllDone : undefined}
              searchQuery={searchQuery}
              threadsById={threadsById}
              providerEntryByInstanceId={providerEntryByInstanceId}
              projectsById={projectsById}
              quickAddProjects={quickAddProjects}
              quickAddProjectId={quickAddProjectId}
              onSelectQuickAddProject={onSelectQuickAddProject}
              openOnClick={openOnClick}
              canCreate={canCreate}
              canEdit={canEdit}
              canMove={canMove}
              canDelete={canDelete}
              canArchive={canArchive}
              onCreate={onCreate}
              onQuickAdd={onQuickAdd}
              onEdit={onEdit}
              onSelect={onSelect}
              selectedCardId={selectedCardId}
              onMove={onMove}
              onDelete={onDelete}
              onArchive={onArchive}
              onRestore={onRestore}
              onStartThread={onStartThread}
              onMarkReviewed={onMarkReviewed}
              onMarkDone={onMarkDone}
              queueRankByCardId={queueRankByCardId}
              onMergeCard={onMergeCard}
              onRemoveWorktree={onRemoveWorktree}
              onSendBackCard={onSendBackCard}
              onSendBackToResolve={onSendBackToResolve}
              onRetryCard={onRetryCard}
              onQueueCard={onQueueCard}
              onUnqueueCard={onUnqueueCard}
              onStartAllMilestone={column === "todo" ? onStartAllMilestone : undefined}
            />
          );
        })}
      </div>
      <DragOverlay dropAnimation={null}>
        {activeCard !== null ? (
          <ProjectBoardCardOverlay
            environmentId={environmentId}
            card={activeCard}
            linkedThread={
              activeCard.threadId ? (threadsById.get(activeCard.threadId) ?? null) : null
            }
            milestone={
              activeCard.milestoneId ? (milestonesById?.get(activeCard.milestoneId) ?? null) : null
            }
            openBlockers={openProjectBoardBlockers(activeCard, allCardsById)}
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

export function ProjectBoardArchiveAllDialog(props: {
  readonly count: number;
  readonly open: boolean;
  readonly pending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  const { count, open, pending, onOpenChange, onConfirm } = props;
  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !pending) onOpenChange(nextOpen);
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {gt`${plural(
              { count },
              {
                one: part`Archive ${{ count }} card?`,
                other: part`Archive ${{ count }} cards?`,
              },
            )}`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>Archived cards are hidden from Done by default and can be restored at any time.</T>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button type="button" variant="outline" disabled={pending} />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button type="button" disabled={pending} onClick={onConfirm}>
            <T context="board card action, archive done card">Archive</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

export function ProjectBoardSendBackDialog(props: {
  readonly card: ProjectBoardCard | null;
  readonly pending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (message: string) => void;
}) {
  const gt = useGT();
  const { card, pending, onOpenChange, onSubmit } = props;
  const [message, setMessage] = useState("");
  const [prevCardId, setPrevCardId] = useState<ProjectBoardCardId | null>(card?.id ?? null);
  const currentCardId = card?.id ?? null;
  if (currentCardId !== prevCardId) {
    setPrevCardId(currentCardId);
    setMessage("");
  }

  const trimmed = message.trim();
  const canSubmit = trimmed.length > 0 && !pending;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    onSubmit(trimmed);
  }

  return (
    <Dialog
      open={card !== null}
      onOpenChange={(open) => {
        if (!open && !pending) onOpenChange(open);
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader>
            <DialogTitle>
              <T>Send back to Building</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              {card !== null ? (
                <p className="text-xs text-muted-foreground">
                  <T>
                    Send feedback to <Var>{formatProjectBoardCardRef(card)}</Var> and move it back
                    to Building.
                  </T>
                </p>
              ) : null}
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="project-board-send-back-message"
                  className="text-xs font-medium text-foreground"
                >
                  <T>Feedback</T>
                </label>
                <Textarea
                  id="project-board-send-back-message"
                  data-testid="project-board-send-back-input"
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  maxLength={PROJECT_BOARD_SEND_BACK_MESSAGE_MAX_LENGTH}
                  placeholder={gt`Describe what needs to change…`}
                  rows={4}
                  autoFocus
                  disabled={pending}
                />
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={pending} />}>
              <T>Cancel</T>
            </DialogClose>
            <Button
              type="submit"
              data-testid="project-board-send-back-submit"
              disabled={!canSubmit}
            >
              <T>Send back</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function ProjectBoardStartAllDialog(props: {
  readonly open: boolean;
  readonly count: number;
  readonly modelName: string | null;
  readonly concurrencyLimit: number;
  readonly pending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  const { open, count, modelName, concurrencyLimit, pending, onOpenChange, onConfirm } = props;
  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !pending) onOpenChange(nextOpen);
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Start all cards</T>
          </AlertDialogTitle>
          <AlertDialogDescription data-testid="project-board-start-all-description">
            {modelName !== null ? (
              gt`${plural(
                { count },
                {
                  one: part`Start ${{ count }} card with ${{ model: modelName }}? Up to ${{ limit: concurrencyLimit }} run at once.`,
                  other: part`Start ${{ count }} cards with ${{ model: modelName }}? Up to ${{ limit: concurrencyLimit }} run at once.`,
                },
              )}`
            ) : (
              <T>Choose a default model for this project before starting cards.</T>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button type="button" variant="outline" disabled={pending} />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            type="button"
            data-testid="project-board-start-all-confirm"
            disabled={modelName === null || count === 0 || pending}
            onClick={onConfirm}
          >
            <T>Start all</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
