import {
  PROJECT_BOARD_CARD_NOTES_MAX_LENGTH,
  PROJECT_BOARD_CARD_TITLE_MAX_LENGTH,
  PROJECT_BOARD_PRIORITIES,
  type ProjectBoardCard,
  type ProjectBoardUpdateCardInput,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon, Trash2Icon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import type { Project } from "~/types";
import { BOARD_PRIORITY_LABELS } from "./boardLabels";
import { BoardPriorityIcon } from "./BoardPriorityIcon";
import { BoardProjectSelect } from "./BoardProjectSelect";

const AUTOSAVE_DELAY_MS = 400;

export function BoardCardDialog(props: {
  readonly card: ProjectBoardCard;
  readonly projects: ReadonlyArray<Project>;
  readonly canEdit: boolean;
  /** Resolves false when the change could not be saved. */
  readonly onSave: (patch: Omit<ProjectBoardUpdateCardInput, "cardId">) => Promise<boolean>;
  /** Asks first; resolves true once the card is gone. */
  readonly onDelete: () => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { card, canEdit } = props;
  const [draft, setDraft] = useState({ title: card.title, notes: card.notes });
  const latestRef = useRef(draft);
  const savedRef = useRef(draft);
  const timerRef = useRef<number | undefined>(undefined);
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  async function saveDraft(): Promise<boolean> {
    window.clearTimeout(timerRef.current);
    const previous = savedRef.current;
    const next = {
      // A card always has a title, so an emptied one keeps its last.
      title: latestRef.current.title.trim() || previous.title,
      notes: latestRef.current.notes,
    };
    const patch = {
      ...(next.title !== previous.title ? { title: next.title } : {}),
      ...(next.notes !== previous.notes ? { notes: next.notes } : {}),
    };
    if (Object.keys(patch).length === 0) return true;
    savedRef.current = next;
    const saved = await props.onSave(patch);
    if (!saved) savedRef.current = previous;
    return saved;
  }

  function edit(change: Partial<typeof draft>) {
    latestRef.current = { ...latestRef.current, ...change };
    setDraft(latestRef.current);
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => void saveDraft(), AUTOSAVE_DELAY_MS);
  }

  const saveOnUnmount = useEffectEvent(() => void saveDraft());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaving the board within the autosave delay must not drop the last edit
  useEffect(() => () => saveOnUnmount(), []);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        // An edit that could not be saved keeps the dialog, and so the text, open.
        void saveDraft().then((saved) => {
          if (saved) props.onClose();
        });
      }}
    >
      <DialogPopup data-testid="board-card-dialog" closeButtonSize="icon-sm">
        <DialogHeader>
          <DialogTitle>
            <span className="block text-xs font-medium text-muted-foreground">{card.ref}</span>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <Textarea
            rows={1}
            aria-label={gt`Title`}
            maxLength={PROJECT_BOARD_CARD_TITLE_MAX_LENGTH}
            readOnly={!canEdit}
            value={draft.title}
            onChange={(event) => edit({ title: event.target.value })}
            onBlur={() => void saveDraft()}
          />
          <Textarea
            rows={8}
            aria-label={gt`Notes`}
            placeholder={gt`Write your prompt or notes…`}
            maxLength={PROJECT_BOARD_CARD_NOTES_MAX_LENGTH}
            readOnly={!canEdit}
            value={draft.notes}
            onChange={(event) => edit({ notes: event.target.value })}
            onBlur={() => void saveDraft()}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={card.priority}
              onValueChange={(priority) => {
                if (priority !== null) void props.onSave({ priority });
              }}
              disabled={!canEdit}
            >
              <SelectTrigger size="compact" variant="ghost" aria-label={gt`Priority`}>
                <span className="flex items-center gap-1.5">
                  <BoardPriorityIcon priority={card.priority} />
                  {card.priority === "none"
                    ? gt`Priority`
                    : m(BOARD_PRIORITY_LABELS[card.priority])}
                </span>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                {PROJECT_BOARD_PRIORITIES.map((priority) => (
                  <SelectItem key={priority} value={priority}>
                    <span className="flex items-center gap-2">
                      <BoardPriorityIcon priority={priority} />
                      {m(BOARD_PRIORITY_LABELS[priority])}
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <BoardProjectSelect
              projects={props.projects}
              value={card.projectId}
              onChange={(projectId) => void props.onSave({ projectId })}
              disabled={!canEdit}
            />
            <span className="ml-auto flex gap-2">
              {canEdit ? (
                <Button
                  size="sm"
                  variant="ghost-destructive"
                  onClick={() => {
                    void props.onDelete().then((deleted) => {
                      if (!deleted) return;
                      window.clearTimeout(timerRef.current);
                      savedRef.current = latestRef.current;
                      props.onClose();
                    });
                  }}
                >
                  <Trash2Icon aria-hidden />
                  <T>Delete</T>
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                onClick={() => copyToClipboard(draft.notes.trim() ? draft.notes : draft.title)}
              >
                {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                {isCopied ? <T>Copied</T> : <T>Copy</T>}
              </Button>
            </span>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
