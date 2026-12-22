import type { ProjectBoardColumn, ProjectId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { CornerDownLeftIcon, PlusIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";

import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon } from "~/components/ui/input-group";
import { Textarea } from "~/components/ui/textarea";
import type { Project } from "~/types";
import { BOARD_COLUMN_LABELS } from "./boardLabels";
import { BoardProjectSelect } from "./BoardProjectSelect";

export function BoardAddCardButton(props: {
  readonly column: ProjectBoardColumn;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <button
      type="button"
      data-testid={`board-add-${props.column}`}
      aria-label={gt`Add card to ${{ column: m(BOARD_COLUMN_LABELS[props.column]) }}`}
      onClick={props.onClick}
      className="flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-dashed border-foreground/20 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:h-11"
    >
      <PlusIcon aria-hidden className="size-4" />
    </button>
  );
}

/** The inline box that replaces a column's "+" while the user adds cards to it. */
export function BoardAddCardBox(props: {
  readonly text: string;
  readonly onTextChange: (text: string) => void;
  /** How many cards sit above the box, so it stays in view as they are added. */
  readonly cardCount: number;
  /** Set on the All projects board, where the user picks the new card's project. */
  readonly projects: ReadonlyArray<Project> | null;
  readonly projectId: ProjectId | null;
  readonly onProjectChange: (projectId: ProjectId) => void;
  /** Saves the text as a card, if there is any. */
  readonly onSave: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const closedRef = useRef(false);
  const [picking, setPicking] = useState(false);
  const empty = props.text.trim() === "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the DOM box back into view when a saved card pushes it down
  useEffect(() => {
    if (props.cardCount > 0) boxRef.current?.scrollIntoView({ block: "nearest" });
  }, [props.cardCount]);

  const saveOnUnmount = useEffectEvent(() => {
    if (!closedRef.current) props.onSave();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaving the board by shortcut removes the box without a blur, which must not drop the text
  useEffect(() => () => saveOnUnmount(), []);

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      props.onSave();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.blur();
    }
  }

  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    if (picking || event.currentTarget.contains(event.relatedTarget)) return;
    // Switching to another app or window is not clicking away.
    if (!document.hasFocus()) return;
    closedRef.current = true;
    props.onSave();
    props.onClose();
  }

  return (
    <div ref={boxRef} className="shrink-0" onBlur={handleBlur}>
      <InputGroup>
        <Textarea
          ref={textareaRef}
          autoFocus
          unstyled
          rows={2}
          data-testid="board-add-input"
          aria-label={gt`What needs to be done?`}
          placeholder={gt`What needs to be done?`}
          value={props.text}
          onChange={(event) => props.onTextChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <InputGroupAddon align="block-end">
          {props.projects !== null ? (
            <BoardProjectSelect
              projects={props.projects}
              value={props.projectId}
              onChange={props.onProjectChange}
              onOpenChange={setPicking}
              finalFocus={textareaRef}
            />
          ) : null}
          <span className="ml-auto">
            <Button
              size="icon-sm"
              variant="secondary"
              aria-label={gt`Add card`}
              disabled={empty}
              onClick={() => {
                props.onSave();
                textareaRef.current?.focus();
              }}
            >
              <CornerDownLeftIcon aria-hidden />
            </Button>
          </span>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}
