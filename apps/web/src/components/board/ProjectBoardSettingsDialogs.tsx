import {
  PROJECT_BOARD_CARD_PREFIX_MAX_LENGTH,
  PROJECT_BOARD_CARD_PREFIX_PATTERN,
  PROJECT_BOARD_MAX_CONCURRENCY_LIMIT,
  PROJECT_BOARD_MILESTONE_NAME_MAX_LENGTH,
  PROJECT_BOARD_MIN_CONCURRENCY_LIMIT,
  type EnvironmentId,
  type ProjectBoardMilestone,
  type ProjectId,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState, type FormEvent } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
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
import { Input } from "~/components/ui/input";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useAtomCommand } from "~/state/use-atom-command";
import { commandErrorMessage } from "./ProjectBoardShared";

export function ProjectBoardPrefixDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly currentPrefix: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const { environmentId, projectId, projectTitle, currentPrefix, open, onOpenChange } = props;
  const setCardPrefix = useAtomCommand(projectBoardEnvironment.setCardPrefix);
  const [value, setValue] = useState(currentPrefix);
  const [submitting, setSubmitting] = useState(false);

  const normalized = value.trim().toUpperCase();
  const isValid = PROJECT_BOARD_CARD_PREFIX_PATTERN.test(normalized);
  const hasChanged = normalized !== currentPrefix;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isValid || submitting) return;
    if (!hasChanged) {
      onOpenChange(false);
      return;
    }
    setSubmitting(true);
    const result = await setCardPrefix({
      environmentId,
      input: { projectId, prefix: normalized },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update card prefix`,
        description: commandErrorMessage(result, gt`Failed to update card prefix.`),
      });
      return;
    }
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) onOpenChange(false);
      }}
    >
      <DialogPopup className="sm:max-w-sm">
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogHeader>
            <DialogTitle>
              <T>Card ID prefix</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <p className="text-xs text-muted-foreground">
                <T>
                  New cards in <Var>{projectTitle}</Var> will use this prefix. Existing card IDs do
                  not change.
                </T>
              </p>
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="project-board-prefix-input"
                  className="text-xs font-medium text-foreground"
                >
                  <T>Prefix</T>
                </label>
                <Input
                  id="project-board-prefix-input"
                  data-testid="project-board-prefix-input"
                  value={value}
                  onChange={(event) => setValue(event.target.value.toUpperCase())}
                  maxLength={PROJECT_BOARD_CARD_PREFIX_MAX_LENGTH}
                  placeholder={gt`e.g. T3`}
                  autoFocus
                  disabled={submitting}
                />
                {value.length > 0 && !isValid ? (
                  <p
                    role="alert"
                    data-testid="project-board-prefix-error"
                    className="text-xs text-destructive"
                  >
                    <T>Use 1 to 6 letters or numbers (A–Z, 0–9).</T>
                  </p>
                ) : null}
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={submitting} />}>
              <T>Cancel</T>
            </DialogClose>
            <Button
              type="submit"
              data-testid="project-board-prefix-save"
              disabled={!isValid || submitting}
            >
              <T>Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function ProjectBoardMilestonesDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly milestones: ReadonlyArray<ProjectBoardMilestone>;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const { environmentId, projectId, projectTitle, milestones, open, onOpenChange } = props;
  const createMilestone = useAtomCommand(projectBoardEnvironment.createMilestone);
  const renameMilestone = useAtomCommand(projectBoardEnvironment.renameMilestone);
  const moveMilestone = useAtomCommand(projectBoardEnvironment.moveMilestone);
  const deleteMilestone = useAtomCommand(projectBoardEnvironment.deleteMilestone);

  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deletingMilestone, setDeletingMilestone] = useState<ProjectBoardMilestone | null>(null);
  const [deletePending, setDeletePending] = useState(false);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    const result = await createMilestone({
      environmentId,
      input: { projectId, name: trimmed },
    });
    setCreating(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not create milestone`,
        description: commandErrorMessage(result, gt`Failed to create milestone.`),
      });
      return;
    }
    setNewName("");
  }

  async function handleRename(milestone: ProjectBoardMilestone) {
    const trimmed = editingName.trim();
    if (!trimmed || busyId !== null) return;
    if (trimmed === milestone.name) {
      setEditingId(null);
      return;
    }
    setBusyId(milestone.id);
    const result = await renameMilestone({
      environmentId,
      input: { projectId, milestoneId: milestone.id, name: trimmed },
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not rename milestone`,
        description: commandErrorMessage(result, gt`Failed to rename milestone.`),
      });
      return;
    }
    setEditingId(null);
  }

  async function handleMove(milestone: ProjectBoardMilestone, direction: "up" | "down") {
    if (busyId !== null) return;
    const index = milestones.findIndex((item) => item.id === milestone.id);
    if (index === -1) return;
    const beforeMilestoneId =
      direction === "up"
        ? (milestones[index - 1]?.id ?? null)
        : (milestones[index + 2]?.id ?? null);
    if (direction === "up" && index === 0) return;
    if (direction === "down" && index === milestones.length - 1) return;

    setBusyId(milestone.id);
    const result = await moveMilestone({
      environmentId,
      input: { projectId, milestoneId: milestone.id, beforeMilestoneId },
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not reorder milestone`,
        description: commandErrorMessage(result, gt`Failed to reorder milestone.`),
      });
    }
  }

  async function handleConfirmDelete() {
    if (deletingMilestone === null || deletePending) return;
    setDeletePending(true);
    const result = await deleteMilestone({
      environmentId,
      input: { projectId, milestoneId: deletingMilestone.id },
    });
    setDeletePending(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not delete milestone`,
        description: commandErrorMessage(result, gt`Failed to delete milestone.`),
      });
      return;
    }
    setDeletingMilestone(null);
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogPopup className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>
                Milestones (<Var>{projectTitle}</Var>)
              </T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <form
                onSubmit={(event) => void handleCreate(event)}
                className="flex items-center gap-2"
              >
                <Input
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  maxLength={PROJECT_BOARD_MILESTONE_NAME_MAX_LENGTH}
                  placeholder={gt`New milestone name (e.g. v1.2)`}
                  aria-label={gt`New milestone name`}
                  data-testid="project-board-milestone-create-input"
                  disabled={creating}
                />
                <Button
                  type="submit"
                  size="sm"
                  data-testid="project-board-milestone-create-submit"
                  disabled={!newName.trim() || creating}
                >
                  <PlusIcon aria-hidden />
                  <T>Add</T>
                </Button>
              </form>

              {milestones.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted-foreground">
                  <T>No milestones yet. Create one to group cards in To do.</T>
                </p>
              ) : (
                <ul className="flex flex-col gap-1.5" data-testid="project-board-milestones-list">
                  {milestones.map((milestone, index) => {
                    const isEditing = editingId === milestone.id;
                    const isBusy = busyId === milestone.id;
                    return (
                      <li
                        key={milestone.id}
                        data-testid="project-board-milestone-row"
                        className="flex items-center gap-1.5 rounded-lg border border-border/70 bg-muted/20 px-2.5 py-1.5"
                      >
                        {isEditing ? (
                          <div className="flex min-w-0 flex-1 items-center gap-1">
                            <Input
                              value={editingName}
                              onChange={(event) => setEditingName(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  void handleRename(milestone);
                                } else if (event.key === "Escape") {
                                  event.preventDefault();
                                  setEditingId(null);
                                }
                              }}
                              maxLength={PROJECT_BOARD_MILESTONE_NAME_MAX_LENGTH}
                              aria-label={gt`Rename milestone`}
                              autoFocus
                              disabled={isBusy}
                            />
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost-muted"
                              aria-label={gt`Save milestone name`}
                              disabled={!editingName.trim() || isBusy}
                              onClick={() => void handleRename(milestone)}
                            >
                              <CheckIcon aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost-muted"
                              aria-label={gt`Cancel rename`}
                              disabled={isBusy}
                              onClick={() => setEditingId(null)}
                            >
                              <XIcon aria-hidden />
                            </Button>
                          </div>
                        ) : (
                          <>
                            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                              {milestone.name}
                            </span>
                            <div className="flex shrink-0 items-center gap-0.5">
                              <SharedTooltipTrigger
                                render={
                                  <Button
                                    type="button"
                                    size="icon-xs"
                                    variant="ghost-muted"
                                    aria-label={gt`Move ${{ name: milestone.name }} up`}
                                    disabled={index === 0 || busyId !== null}
                                    onClick={() => void handleMove(milestone, "up")}
                                  />
                                }
                                label={gt`Move up`}
                              >
                                <ArrowUpIcon aria-hidden />
                              </SharedTooltipTrigger>
                              <SharedTooltipTrigger
                                render={
                                  <Button
                                    type="button"
                                    size="icon-xs"
                                    variant="ghost-muted"
                                    aria-label={gt`Move ${{ name: milestone.name }} down`}
                                    disabled={index === milestones.length - 1 || busyId !== null}
                                    onClick={() => void handleMove(milestone, "down")}
                                  />
                                }
                                label={gt`Move down`}
                              >
                                <ArrowDownIcon aria-hidden />
                              </SharedTooltipTrigger>
                              <SharedTooltipTrigger
                                render={
                                  <Button
                                    type="button"
                                    size="icon-xs"
                                    variant="ghost-muted"
                                    aria-label={gt`Rename ${{ name: milestone.name }}`}
                                    disabled={busyId !== null}
                                    onClick={() => {
                                      setEditingId(milestone.id);
                                      setEditingName(milestone.name);
                                    }}
                                  />
                                }
                                label={gt`Rename`}
                              >
                                <PencilIcon aria-hidden />
                              </SharedTooltipTrigger>
                              <SharedTooltipTrigger
                                render={
                                  <Button
                                    type="button"
                                    size="icon-xs"
                                    variant="ghost-muted"
                                    aria-label={gt`Delete ${{ name: milestone.name }}`}
                                    disabled={busyId !== null}
                                    onClick={() => setDeletingMilestone(milestone)}
                                  />
                                }
                                label={gt`Delete`}
                              >
                                <Trash2Icon aria-hidden />
                              </SharedTooltipTrigger>
                            </div>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>
              <T>Done</T>
            </DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <AlertDialog
        open={deletingMilestone !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deletePending) setDeletingMilestone(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Delete milestone?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deletingMilestone !== null ? (
                <T>
                  Cards in <Var>{deletingMilestone.name}</Var> will move to &ldquo;No
                  milestone&rdquo;.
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
    </>
  );
}

export function ProjectBoardConcurrencyDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly currentLimit: number;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const { environmentId, projectId, projectTitle, currentLimit, open, onOpenChange } = props;
  const setConcurrencyLimit = useAtomCommand(projectBoardEnvironment.setConcurrencyLimit);
  const [value, setValue] = useState(String(currentLimit));
  const [submitting, setSubmitting] = useState(false);

  const parsed = Number.parseInt(value.trim(), 10);
  const isValid =
    Number.isInteger(parsed) &&
    parsed >= PROJECT_BOARD_MIN_CONCURRENCY_LIMIT &&
    parsed <= PROJECT_BOARD_MAX_CONCURRENCY_LIMIT;
  const hasChanged = isValid && parsed !== currentLimit;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isValid || submitting) return;
    if (!hasChanged) {
      onOpenChange(false);
      return;
    }
    setSubmitting(true);
    const result = await setConcurrencyLimit({
      environmentId,
      input: { projectId, limit: parsed },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update concurrency limit`,
        description: commandErrorMessage(result, gt`Failed to update concurrency limit.`),
      });
      return;
    }
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) onOpenChange(false);
      }}
    >
      <DialogPopup className="sm:max-w-sm">
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogHeader>
            <DialogTitle>
              <T>Concurrency limit</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <p className="text-xs text-muted-foreground">
                <T>
                  Maximum queued cards running at once in <Var>{projectTitle}</Var>.
                </T>
              </p>
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="project-board-concurrency-input"
                  className="text-xs font-medium text-foreground"
                >
                  <T>Parallel cards</T>
                </label>
                <Input
                  id="project-board-concurrency-input"
                  data-testid="project-board-concurrency-input"
                  type="number"
                  min={PROJECT_BOARD_MIN_CONCURRENCY_LIMIT}
                  max={PROJECT_BOARD_MAX_CONCURRENCY_LIMIT}
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                  autoFocus
                  disabled={submitting}
                />
                {value.length > 0 && !isValid ? (
                  <p
                    role="alert"
                    data-testid="project-board-concurrency-error"
                    className="text-xs text-destructive"
                  >
                    <T>
                      Enter a number between <Var>{PROJECT_BOARD_MIN_CONCURRENCY_LIMIT}</Var> and{" "}
                      <Var>{PROJECT_BOARD_MAX_CONCURRENCY_LIMIT}</Var>.
                    </T>
                  </p>
                ) : null}
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={submitting} />}>
              <T>Cancel</T>
            </DialogClose>
            <Button
              type="submit"
              data-testid="project-board-concurrency-save"
              disabled={!isValid || submitting}
            >
              <T>Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
