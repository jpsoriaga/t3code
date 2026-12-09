import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  applyProjectBoardChecklistEdit,
  formatProjectBoardCardRef,
  PROJECT_BOARD_CARD_MAX_BLOCKERS,
  PROJECT_BOARD_CARD_MAX_LABELS,
  PROJECT_BOARD_CARD_NOTES_MAX_LENGTH,
  PROJECT_BOARD_CARD_PROMPT_MAX_LENGTH,
  PROJECT_BOARD_CARD_TITLE_MAX_LENGTH,
  PROJECT_BOARD_LABEL_MAX_LENGTH,
  PROJECT_BOARD_PRIORITIES,
  projectBoardBlockersCreateCycle,
  projectBoardCardAgentStatus,
  type EnvironmentId,
  type ProjectBoardCard,
  type ProjectBoardCardId,
  type ProjectBoardChecklist,
  type ProjectBoardColumn,
  type ProjectBoardMilestone,
  type ProjectBoardMilestoneId,
  type ProjectBoardPriority,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { XIcon } from "lucide-react";
import { useState, type FormEvent, type KeyboardEvent } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { Button } from "~/components/ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
} from "~/components/ui/combobox";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import type { Project } from "~/types";
import { BoardChecklistEditor } from "./BoardChecklist";
import { BOARD_COLUMN_LABELS, BOARD_PRIORITY_LABELS } from "./boardColumns";
import { labelColorClass } from "./boardLabels";
import { boardThreadActivity, computeQueueRanksByCardId } from "./boardPreferences";
import type { ProjectBoardLinkedThread } from "./ProjectBoardCardItem";
import { ProjectBoardCardStatusPill, useEditBoardChecklist } from "./ProjectBoardShared";

interface ThreadOption {
  readonly id: ThreadId | null;
  readonly label: string;
}

interface ProjectOption {
  readonly id: ProjectId;
  readonly label: string;
}

interface BlockerCardOption {
  readonly id: ProjectBoardCardId;
  readonly ref: string;
  readonly title: string;
  readonly label: string;
}

const NO_MILESTONE_VALUE = "__none__";

export interface ProjectBoardCardDraft {
  readonly title: string;
  readonly notes: string | null;
  readonly prompt: string | null;
  readonly threadId: ThreadId | null;
  readonly priority: ProjectBoardPriority;
  readonly labels: ReadonlyArray<string>;
  readonly milestoneId: ProjectBoardMilestoneId | null;
  readonly blockedBy: ReadonlyArray<ProjectBoardCardId>;
  /** A new card's checklist; an existing card's checklist saves as it is edited. */
  readonly checklist: ReadonlyArray<{ readonly text: string; readonly done: boolean }>;
  readonly projectId?: ProjectId;
}

function appendLabel(current: ReadonlyArray<string>, raw: string): ReadonlyArray<string> {
  if (current.length >= PROJECT_BOARD_CARD_MAX_LABELS) return current;
  const trimmed = raw.trim().slice(0, PROJECT_BOARD_LABEL_MAX_LENGTH);
  if (!trimmed) return current;
  const key = trimmed.toLowerCase();
  if (current.some((existing) => existing.toLowerCase() === key)) return current;
  return [...current, trimmed];
}

export function ProjectBoardCardDialog(props: {
  readonly environmentId: EnvironmentId;
  /** The edited card as the board shows it now, so checklist changes appear while open. */
  readonly liveCard?: ProjectBoardCard | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly mode: "create" | "edit";
  readonly column: ProjectBoardColumn;
  readonly card: ProjectBoardCard | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly threadsById: ReadonlyMap<ThreadId, ProjectBoardLinkedThread>;
  readonly milestonesByProject?: ReadonlyMap<ProjectId, ReadonlyArray<ProjectBoardMilestone>>;
  readonly projectCards?: ReadonlyArray<ProjectBoardCard>;
  readonly projects?: ReadonlyArray<Project>;
  readonly canMoveProject?: boolean;
  readonly showProjectPickerInCreate?: boolean;
  readonly defaultProjectId?: ProjectId | null;
  readonly submitting: boolean;
  readonly onSubmit: (draft: ProjectBoardCardDraft) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  const {
    environmentId,
    liveCard = null,
    open,
    onOpenChange,
    mode,
    column,
    card,
    threads,
    threadsById,
    milestonesByProject,
    projectCards = [],
    projects = [],
    canMoveProject = false,
    showProjectPickerInCreate = false,
    defaultProjectId = null,
    submitting,
    onSubmit,
  } = props;

  const noThreadLabel = gt`No thread`;
  const noMilestoneLabel = gt`No milestone`;
  const untitledThreadLabel = gt`Untitled thread`;
  const unavailableThreadLabel = gt`Thread unavailable`;

  const [title, setTitle] = useState(card?.title ?? "");
  const [notes, setNotes] = useState(card?.notes ?? "");
  const [notesTab, setNotesTab] = useState<"edit" | "preview">("edit");
  const [prompt, setPrompt] = useState(card?.prompt ?? "");
  const [priority, setPriority] = useState<ProjectBoardPriority>(card?.priority ?? "none");
  const [labels, setLabels] = useState<ReadonlyArray<string>>(card?.labels ?? []);
  const [labelInput, setLabelInput] = useState("");
  const [milestoneId, setMilestoneId] = useState<ProjectBoardMilestoneId | null>(
    card?.milestoneId ?? null,
  );
  const [blockedBy, setBlockedBy] = useState<ReadonlyArray<ProjectBoardCardId>>(
    card?.blockedBy ?? [],
  );
  const [newChecklist, setNewChecklist] = useState<ProjectBoardChecklist>([]);
  const editChecklist = useEditBoardChecklist(environmentId);
  const editedCard = liveCard ?? card;
  const checklist = mode === "edit" && editedCard !== null ? editedCard.checklist : newChecklist;
  const [selectedThreadId, setSelectedThreadId] = useState<ThreadId | null>(card?.threadId ?? null);
  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(
    card?.projectId ??
      defaultProjectId ??
      (showProjectPickerInCreate ? (projects[0]?.id ?? null) : null),
  );

  const showProjectPicker =
    projects.length > 0 &&
    ((mode === "edit" && card !== null && canMoveProject) ||
      (mode === "create" && showProjectPickerInCreate));
  const projectOptions: ProjectOption[] = projects.map((project) => ({
    id: project.id,
    label: project.title,
  }));
  const selectedProjectOption =
    selectedProjectId !== null
      ? (projectOptions.find((option) => option.id === selectedProjectId) ?? null)
      : null;
  const currentProjectName =
    card !== null
      ? (projects.find((project) => project.id === card.projectId)?.title ?? gt`Project`)
      : gt`Project`;
  const projectChanged =
    mode === "edit" &&
    card !== null &&
    selectedProjectId !== null &&
    selectedProjectId !== card.projectId;

  const availableThreads =
    mode === "create" && showProjectPicker && selectedProjectId !== null
      ? threads.filter((thread) => thread.projectId === selectedProjectId)
      : threads;

  const threadOptions: ThreadOption[] = [
    { id: null, label: noThreadLabel },
    ...availableThreads.map((thread) => ({
      id: thread.id,
      label: thread.title.trim() || untitledThreadLabel,
    })),
  ];

  // Keep an archived or missing linked thread selectable until the user explicitly changes or clears it.
  if (
    selectedThreadId !== null &&
    !threadOptions.some((option) => option.id === selectedThreadId)
  ) {
    const existingThread = threadsById.get(selectedThreadId);
    const label =
      existingThread !== undefined
        ? gt`${{ title: existingThread.title.trim() || untitledThreadLabel }} (archived)`
        : unavailableThreadLabel;
    threadOptions.push({
      id: selectedThreadId,
      label,
    });
  }

  const selectedOption =
    selectedThreadId === null
      ? null
      : (threadOptions.find((option) => option.id === selectedThreadId) ?? null);

  const activeProjectId = selectedProjectId ?? card?.projectId ?? defaultProjectId ?? null;
  const availableMilestones =
    activeProjectId !== null ? (milestonesByProject?.get(activeProjectId) ?? []) : [];
  const selectedMilestone =
    milestoneId !== null
      ? (availableMilestones.find((milestone) => milestone.id === milestoneId) ?? null)
      : null;

  const sameProjectCards =
    mode === "edit" && card !== null
      ? projectCards.filter((candidate) => candidate.projectId === card.projectId)
      : [];
  const sameProjectCardsById = new Map(
    sameProjectCards.map((candidate) => [candidate.id, candidate] as const),
  );
  const blockedBySet = new Set(blockedBy);
  const atBlockerLimit = blockedBy.length >= PROJECT_BOARD_CARD_MAX_BLOCKERS;
  const blockerOptions: BlockerCardOption[] =
    mode === "edit" && card !== null && !projectChanged && !atBlockerLimit
      ? sameProjectCards
          .filter(
            (candidate) =>
              candidate.id !== card.id &&
              !blockedBySet.has(candidate.id) &&
              !projectBoardBlockersCreateCycle(sameProjectCards, card.id, [
                ...blockedBy,
                candidate.id,
              ]),
          )
          .map((candidate) => {
            const ref = formatProjectBoardCardRef(candidate);
            return {
              id: candidate.id,
              ref,
              title: candidate.title,
              label: `${ref} · ${candidate.title}`,
            };
          })
      : [];

  const trimmedTitle = title.trim();
  const canSubmit =
    trimmedTitle.length > 0 && (!showProjectPicker || selectedProjectId !== null) && !submitting;
  const atLabelLimit = labels.length >= PROJECT_BOARD_CARD_MAX_LABELS;

  function commitLabelText(raw: string) {
    const parts = raw.split(",");
    let next = labels;
    for (const part of parts) {
      next = appendLabel(next, part);
    }
    setLabels(next);
    setLabelInput("");
  }

  function handleLabelKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === ",") {
      event.preventDefault();
      if (labelInput.trim()) {
        commitLabelText(labelInput);
      }
    } else if (event.key === "Enter") {
      if (labelInput.trim()) {
        event.preventDefault();
        commitLabelText(labelInput);
      }
    } else if (event.key === "Backspace" && labelInput === "" && labels.length > 0) {
      setLabels(labels.slice(0, -1));
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    let finalLabels = labels;
    if (labelInput.trim()) {
      for (const part of labelInput.split(",")) {
        finalLabels = appendLabel(finalLabels, part);
      }
    }
    const saved = await onSubmit({
      title: trimmedTitle,
      notes: notes.trim() ? notes : null,
      prompt: prompt.trim() ? prompt : null,
      threadId: projectChanged ? null : selectedThreadId,
      priority,
      labels: finalLabels,
      milestoneId: projectChanged ? null : milestoneId,
      blockedBy: projectChanged ? [] : blockedBy,
      checklist: newChecklist.map((item) => ({ text: item.text, done: item.done })),
      ...(selectedProjectId !== null ? { projectId: selectedProjectId } : {}),
    });
    if (saved) {
      onOpenChange(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogHeader>
            <DialogTitle>
              {mode === "create" ? (
                <T>
                  Add card to <Var>{m(BOARD_COLUMN_LABELS[column])}</Var>
                </T>
              ) : (
                <span className="inline-flex items-center gap-2">
                  <T>Edit card</T>
                  {card !== null ? (
                    <span
                      data-testid="project-board-card-dialog-ref"
                      className="font-mono text-xs font-normal text-muted-foreground"
                    >
                      {formatProjectBoardCardRef(card)}
                    </span>
                  ) : null}
                  {editedCard !== null ? (
                    <ProjectBoardCardStatusPill
                      status={projectBoardCardAgentStatus(
                        editedCard,
                        boardThreadActivity(
                          editedCard.threadId !== null
                            ? (threadsById.get(editedCard.threadId)?.shell ?? null)
                            : null,
                        ),
                      )}
                      queueRank={
                        projectCards !== undefined
                          ? (computeQueueRanksByCardId(projectCards).get(editedCard.id) ?? null)
                          : null
                      }
                    />
                  ) : null}
                </span>
              )}
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="project-board-card-title"
                  className="text-xs font-medium text-foreground"
                >
                  <T>Title</T>
                </label>
                <Input
                  id="project-board-card-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  maxLength={PROJECT_BOARD_CARD_TITLE_MAX_LENGTH}
                  placeholder={gt`What needs to be done?`}
                  autoFocus
                  required
                  disabled={submitting}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="project-board-card-notes"
                    className="text-xs font-medium text-foreground"
                  >
                    <T>Notes</T>
                  </label>
                  <ToggleGroup
                    value={[notesTab]}
                    onValueChange={(values) => {
                      const next = values[0];
                      if (next === "edit" || next === "preview") {
                        setNotesTab(next);
                      }
                    }}
                    aria-label={gt`Notes view`}
                  >
                    <ToggleGroupItem value="edit" data-testid="project-board-notes-edit-tab">
                      <T context="markdown notes view mode">Edit</T>
                    </ToggleGroupItem>
                    <ToggleGroupItem value="preview" data-testid="project-board-notes-preview-tab">
                      <T context="markdown notes view mode">Preview</T>
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>
                {notesTab === "edit" ? (
                  <Textarea
                    id="project-board-card-notes"
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                    maxLength={PROJECT_BOARD_CARD_NOTES_MAX_LENGTH}
                    placeholder={gt`Optional details or context`}
                    rows={4}
                    disabled={submitting}
                  />
                ) : (
                  <div
                    data-testid="project-board-notes-preview"
                    className="min-h-24 rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground"
                  >
                    {notes.trim() ? (
                      <ChatMarkdown
                        text={notes}
                        cwd={undefined}
                        environmentId={environmentId}
                        className="text-sm"
                      />
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        <T>Nothing to preview</T>
                      </p>
                    )}
                  </div>
                )}
              </div>

              <BoardChecklistEditor
                items={checklist}
                disabled={submitting}
                onEdit={(change) => {
                  if (mode === "edit" && editedCard !== null) {
                    void editChecklist(editedCard, change);
                  } else {
                    setNewChecklist((current) => applyProjectBoardChecklistEdit(current, change));
                  }
                }}
              />

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="project-board-card-prompt"
                  className="text-xs font-medium text-foreground"
                >
                  <T>Prompt</T>
                </label>
                <Textarea
                  id="project-board-card-prompt"
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  maxLength={PROJECT_BOARD_CARD_PROMPT_MAX_LENGTH}
                  placeholder={gt`The first message a thread started from this card sends`}
                  rows={8}
                  variant="mono"
                  disabled={submitting}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="project-board-card-priority"
                  className="text-xs font-medium text-foreground"
                >
                  <T>Priority</T>
                </label>
                <Select
                  value={priority}
                  onValueChange={(next) => {
                    if (next !== null) setPriority(next);
                  }}
                  disabled={submitting}
                >
                  <SelectTrigger id="project-board-card-priority" aria-label={gt`Priority`}>
                    <SelectValue>{m(BOARD_PRIORITY_LABELS[priority])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {PROJECT_BOARD_PRIORITIES.map((option) => (
                      <SelectItem key={option} value={option}>
                        {m(BOARD_PRIORITY_LABELS[option])}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="project-board-card-labels"
                  className="text-xs font-medium text-foreground"
                >
                  <T>Labels</T>
                </label>
                {labels.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {labels.map((label) => (
                      <span
                        key={label}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
                          labelColorClass(label),
                        )}
                      >
                        <span>{label}</span>
                        <button
                          type="button"
                          disabled={submitting}
                          aria-label={gt`Remove label ${{ label }}`}
                          onClick={() => setLabels(labels.filter((existing) => existing !== label))}
                          className="inline-flex cursor-pointer items-center justify-center rounded-full opacity-70 hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          <XIcon aria-hidden className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null}
                <Input
                  id="project-board-card-labels"
                  value={labelInput}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (next.includes(",")) {
                      commitLabelText(next);
                    } else {
                      setLabelInput(next);
                    }
                  }}
                  onKeyDown={handleLabelKeyDown}
                  maxLength={PROJECT_BOARD_LABEL_MAX_LENGTH}
                  placeholder={atLabelLimit ? gt`Maximum 5 labels` : gt`Add label and press Enter`}
                  disabled={submitting || atLabelLimit}
                />
              </div>

              {showProjectPicker ? (
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="project-board-card-project"
                    className="text-xs font-medium text-foreground"
                  >
                    <T>Project</T>
                  </label>
                  <Combobox
                    items={projectOptions}
                    value={selectedProjectOption}
                    itemToStringLabel={(option) => option.label}
                    isItemEqualToValue={(a, b) => a.id === b.id}
                    onValueChange={(next) => {
                      if (next !== null) {
                        setSelectedProjectId(next.id);
                        if (mode === "create") {
                          setSelectedThreadId(null);
                          setMilestoneId(null);
                        }
                      }
                    }}
                    disabled={submitting}
                  >
                    <ComboboxInput
                      id="project-board-card-project"
                      aria-label={gt`Project`}
                      placeholder={gt`Search projects`}
                    />
                    <ComboboxPopup>
                      <ComboboxEmpty>
                        <T>No matching projects</T>
                      </ComboboxEmpty>
                      <ComboboxList scrollAreaClassName="max-h-56">
                        {(option: ProjectOption) => (
                          <ComboboxItem key={option.id} value={option}>
                            <span className="truncate">{option.label}</span>
                          </ComboboxItem>
                        )}
                      </ComboboxList>
                    </ComboboxPopup>
                  </Combobox>
                  {projectChanged && card?.threadId !== null ? (
                    <p role="alert" className="text-xs text-warning-foreground">
                      <T>
                        The linked thread stays in <Var>{currentProjectName}</Var>, so this card
                        will be unlinked.
                      </T>
                    </p>
                  ) : null}
                </div>
              ) : null}

              {!projectChanged ? (
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="project-board-card-milestone"
                    className="text-xs font-medium text-foreground"
                  >
                    <T>Milestone</T>
                  </label>
                  <Select
                    value={milestoneId ?? NO_MILESTONE_VALUE}
                    onValueChange={(next) => {
                      if (next === null || next === NO_MILESTONE_VALUE) {
                        setMilestoneId(null);
                      } else {
                        setMilestoneId(next as ProjectBoardMilestoneId);
                      }
                    }}
                    disabled={submitting}
                  >
                    <SelectTrigger
                      id="project-board-card-milestone"
                      aria-label={gt`Milestone`}
                      data-testid="project-board-card-milestone-select"
                    >
                      <SelectValue>
                        {selectedMilestone !== null ? selectedMilestone.name : noMilestoneLabel}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={NO_MILESTONE_VALUE}>{noMilestoneLabel}</SelectItem>
                      {availableMilestones.map((milestone) => (
                        <SelectItem key={milestone.id} value={milestone.id}>
                          {milestone.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}

              {mode === "edit" && card !== null && !projectChanged ? (
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="project-board-card-blockers"
                    className="text-xs font-medium text-foreground"
                  >
                    <T>Blocked by</T>
                  </label>
                  {blockedBy.length > 0 ? (
                    <div
                      className="flex flex-wrap gap-1.5"
                      data-testid="project-board-blocker-chips"
                    >
                      {blockedBy.map((blockerId) => {
                        const blocker = sameProjectCardsById.get(blockerId);
                        const label =
                          blocker !== undefined
                            ? `${formatProjectBoardCardRef(blocker)} · ${blocker.title}`
                            : blockerId;
                        return (
                          <span
                            key={blockerId}
                            className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-xs text-foreground"
                          >
                            <span className="truncate">{label}</span>
                            <button
                              type="button"
                              disabled={submitting}
                              aria-label={gt`Remove blocker ${{ label }}`}
                              onClick={() =>
                                setBlockedBy(blockedBy.filter((id) => id !== blockerId))
                              }
                              className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full opacity-70 hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                            >
                              <XIcon aria-hidden className="size-3" />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  ) : null}
                  <Combobox
                    items={blockerOptions}
                    value={null as BlockerCardOption | null}
                    itemToStringLabel={(option) => option.label}
                    isItemEqualToValue={(a, b) => a.id === b.id}
                    onValueChange={(next) => {
                      if (next !== null && !blockedBySet.has(next.id)) {
                        setBlockedBy([...blockedBy, next.id]);
                      }
                    }}
                    disabled={submitting || atBlockerLimit}
                  >
                    <ComboboxInput
                      id="project-board-card-blockers"
                      aria-label={gt`Blocked by`}
                      placeholder={
                        atBlockerLimit ? gt`Maximum 20 blockers` : gt`Search cards by ID or title`
                      }
                    />
                    <ComboboxPopup>
                      <ComboboxEmpty>
                        <T>No matching cards</T>
                      </ComboboxEmpty>
                      <ComboboxList scrollAreaClassName="max-h-56">
                        {(option: BlockerCardOption) => (
                          <ComboboxItem key={option.id} value={option}>
                            <span className="font-mono text-xs text-muted-foreground">
                              {option.ref}
                            </span>
                            <span className="truncate">{option.title}</span>
                          </ComboboxItem>
                        )}
                      </ComboboxList>
                    </ComboboxPopup>
                  </Combobox>
                </div>
              ) : null}

              {!projectChanged ? (
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="project-board-card-thread"
                    className="text-xs font-medium text-foreground"
                  >
                    <T>Linked thread</T>
                  </label>
                  <Combobox
                    items={threadOptions}
                    value={selectedOption}
                    itemToStringLabel={(option) => (option.id === null ? "" : option.label)}
                    isItemEqualToValue={(a, b) => a.id === b.id}
                    onValueChange={(next) => {
                      setSelectedThreadId(next?.id ?? null);
                    }}
                    disabled={submitting}
                  >
                    <ComboboxInput
                      id="project-board-card-thread"
                      aria-label={gt`Linked thread`}
                      placeholder={gt`Search threads`}
                      showClear={selectedThreadId !== null}
                    />
                    <ComboboxPopup>
                      <ComboboxEmpty>
                        <T>No matching threads</T>
                      </ComboboxEmpty>
                      <ComboboxList scrollAreaClassName="max-h-56">
                        {(option: ThreadOption) => (
                          <ComboboxItem key={option.id ?? "__none__"} value={option}>
                            <span className="truncate">{option.label}</span>
                          </ComboboxItem>
                        )}
                      </ComboboxList>
                    </ComboboxPopup>
                  </Combobox>
                </div>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={submitting} />}>
              <T>Cancel</T>
            </DialogClose>
            <Button type="submit" disabled={!canSubmit}>
              {mode === "create" ? <T>Add card</T> : <T>Save</T>}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
