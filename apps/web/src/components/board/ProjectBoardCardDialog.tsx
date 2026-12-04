import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  PROJECT_BOARD_CARD_NOTES_MAX_LENGTH,
  PROJECT_BOARD_CARD_TITLE_MAX_LENGTH,
  type ProjectBoardCard,
  type ProjectBoardColumn,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState, type FormEvent } from "react";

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
import { Textarea } from "~/components/ui/textarea";
import { BOARD_COLUMN_LABELS } from "./boardColumns";
import type { ProjectBoardLinkedThread } from "./ProjectBoardCardItem";

interface ThreadOption {
  readonly id: ThreadId | null;
  readonly label: string;
}

export interface ProjectBoardCardDraft {
  readonly title: string;
  readonly notes: string | null;
  readonly threadId: ThreadId | null;
}

export function ProjectBoardCardDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly mode: "create" | "edit";
  readonly column: ProjectBoardColumn;
  readonly card: ProjectBoardCard | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly threadsById: ReadonlyMap<ThreadId, ProjectBoardLinkedThread>;
  readonly submitting: boolean;
  readonly onSubmit: (draft: ProjectBoardCardDraft) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { open, onOpenChange, mode, column, card, threads, threadsById, submitting, onSubmit } =
    props;

  const noThreadLabel = gt`No thread`;
  const untitledThreadLabel = gt`Untitled thread`;
  const unavailableThreadLabel = gt`Thread unavailable`;

  const [title, setTitle] = useState(card?.title ?? "");
  const [notes, setNotes] = useState(card?.notes ?? "");
  const [selectedThreadId, setSelectedThreadId] = useState<ThreadId | null>(card?.threadId ?? null);

  const threadOptions: ThreadOption[] = [
    { id: null, label: noThreadLabel },
    ...threads.map((thread) => ({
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

  const trimmedTitle = title.trim();
  const canSubmit = trimmedTitle.length > 0 && !submitting;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    const saved = await onSubmit({
      title: trimmedTitle,
      notes: notes.trim() ? notes : null,
      threadId: selectedThreadId,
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
                <T>Edit card</T>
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
                <label
                  htmlFor="project-board-card-notes"
                  className="text-xs font-medium text-foreground"
                >
                  <T>Notes</T>
                </label>
                <Textarea
                  id="project-board-card-notes"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  maxLength={PROJECT_BOARD_CARD_NOTES_MAX_LENGTH}
                  placeholder={gt`Optional details or context`}
                  rows={4}
                  disabled={submitting}
                />
              </div>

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
