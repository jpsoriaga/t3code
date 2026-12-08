import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { parseMarkdownChecklist } from "@t3tools/client-runtime/state/project-board";
import {
  PROJECT_BOARD_CARD_MAX_CHECKLIST_ITEMS,
  PROJECT_BOARD_CHECKLIST_ITEM_MAX_LENGTH,
  ProjectBoardChecklistItemId,
  type ProjectBoardChecklist,
  type ProjectBoardChecklistEdit,
  type ProjectBoardChecklistItem,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { GripVerticalIcon, ListChecksIcon, PlusIcon, XIcon } from "lucide-react";
import {
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type KeyboardEvent,
} from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn, randomUUID } from "~/lib/utils";

function checklistCounts(items: ProjectBoardChecklist) {
  const done = items.reduce((total, item) => total + (item.done ? 1 : 0), 0);
  return { done, total: items.length, complete: items.length > 0 && done === items.length };
}

function ProgressBar(props: { readonly done: number; readonly total: number; className?: string }) {
  const percent = props.total === 0 ? 0 : (props.done / props.total) * 100;
  const complete = props.total > 0 && props.done === props.total;
  return (
    <span
      aria-hidden
      className={cn(
        "block h-1 overflow-hidden rounded-full bg-muted-foreground/15",
        props.className,
      )}
    >
      <span
        className={cn(
          "block h-full rounded-full transition-[width,background-color] duration-300 ease-out motion-reduce:transition-none",
          complete ? "bg-success" : "bg-primary/70",
        )}
        style={{ width: `${percent}%` }}
      />
    </span>
  );
}

/** "3/8" with a thin bar, for a card's meta row. Renders nothing without items. */
export function BoardChecklistProgress(props: { readonly items: ProjectBoardChecklist }) {
  const gt = useGT();
  const { done, total, complete } = checklistCounts(props.items);
  if (total === 0) return null;
  const label = gt`${{ done }} of ${{ total }} checklist items done`;
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={label}
          data-testid="project-board-card-checklist-progress"
          data-complete={complete ? "true" : undefined}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-2xs tabular-nums",
            complete ? "text-success-foreground" : "text-muted-foreground",
          )}
        />
      }
      label={label}
    >
      <ListChecksIcon aria-hidden className="size-3 shrink-0" />
      <span>
        {done}/{total}
      </span>
      <ProgressBar done={done} total={total} className="w-8" />
    </SharedTooltipTrigger>
  );
}

function ChecklistItemRow(props: {
  readonly item: ProjectBoardChecklistItem;
  readonly index: number;
  readonly count: number;
  readonly disabled: boolean;
  readonly onEdit: (edit: ProjectBoardChecklistEdit) => void;
  readonly onMoveBy: (item: ProjectBoardChecklistItem, offset: -1 | 1) => void;
}) {
  const gt = useGT();
  const { item, index, count, disabled, onEdit, onMoveBy } = props;
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id, disabled });
  const [draft, setDraft] = useState(item.text);
  const [editing, setEditing] = useState(false);
  // Escape blurs the field; the blur must not save the draft it just dropped.
  const cancelledRef = useRef(false);
  const [prevText, setPrevText] = useState(item.text);
  if (item.text !== prevText) {
    setPrevText(item.text);
    if (!editing) setDraft(item.text);
  }

  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  function commit() {
    setEditing(false);
    if (cancelledRef.current) {
      cancelledRef.current = false;
      return;
    }
    const text = draft.trim();
    if (!text) {
      setDraft(item.text);
      return;
    }
    if (text !== item.text) onEdit({ _tag: "update", itemId: item.id, text });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      // Keep the dialog open: Escape only drops this edit.
      event.preventDefault();
      event.stopPropagation();
      cancelledRef.current = true;
      setDraft(item.text);
      event.currentTarget.blur();
    } else if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      onMoveBy(item, event.key === "ArrowUp" ? -1 : 1);
    }
  }

  return (
    <li
      ref={setNodeRef}
      style={style}
      data-testid="project-board-checklist-item"
      data-done={item.done ? "true" : undefined}
      className={cn(
        "group/checklist-item relative flex items-center gap-1.5 rounded-md py-0.5 pr-1 pl-0.5 hover:bg-muted/50 focus-within:bg-muted/50",
        isDragging && "z-10 bg-muted shadow-sm",
      )}
    >
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            ref={setActivatorNodeRef}
            disabled={disabled}
            aria-label={gt`Reorder ${{ item: item.text }}, item ${{ position: index + 1 }} of ${{ count }}`}
            className="inline-flex h-6 w-4 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground/60 opacity-0 transition-opacity group-hover/checklist-item:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing disabled:hidden pointer-coarse:opacity-100"
            {...attributes}
            {...listeners}
          />
        }
        label={gt`Drag to reorder (Alt+↑/↓)`}
      >
        <GripVerticalIcon aria-hidden className="size-3.5" />
      </SharedTooltipTrigger>
      <Checkbox
        checked={item.done}
        disabled={disabled}
        aria-label={
          item.done
            ? gt`Mark ${{ item: item.text }} not done`
            : gt`Mark ${{ item: item.text }} done`
        }
        onCheckedChange={(checked) => onEdit({ _tag: "update", itemId: item.id, done: checked })}
      />
      <input
        value={draft}
        disabled={disabled}
        maxLength={PROJECT_BOARD_CHECKLIST_ITEM_MAX_LENGTH}
        aria-label={gt`Checklist item`}
        onFocus={() => setEditing(true)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={handleKeyDown}
        className={cn(
          "h-7 min-w-0 flex-1 truncate rounded-sm bg-transparent px-1.5 text-sm outline-none transition-colors focus-visible:bg-background focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
          item.done &&
            !editing &&
            "text-muted-foreground line-through decoration-muted-foreground/60",
        )}
      />
      <span className="flex opacity-0 transition-opacity group-hover/checklist-item:opacity-100 group-focus-within/checklist-item:opacity-100 pointer-coarse:opacity-100">
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              disabled={disabled}
              aria-label={gt`Delete ${{ item: item.text }}`}
              onClick={() => onEdit({ _tag: "delete", itemId: item.id })}
            />
          }
          label={gt`Delete item`}
        >
          <XIcon aria-hidden />
        </SharedTooltipTrigger>
      </span>
    </li>
  );
}

function newItems(parsed: ReadonlyArray<{ readonly text: string; readonly done: boolean }>) {
  return parsed.map((entry) => ({
    id: ProjectBoardChecklistItemId.make(randomUUID()),
    text: entry.text,
    done: entry.done,
  }));
}

/**
 * Edits a card's checklist one change at a time. Each change goes to `onEdit` right away, so
 * ticking never waits for the card's Save.
 */
export function BoardChecklistEditor(props: {
  readonly items: ProjectBoardChecklist;
  readonly disabled?: boolean;
  readonly onEdit: (edit: ProjectBoardChecklistEdit) => void;
}) {
  const gt = useGT();
  const { items, disabled = false, onEdit } = props;
  const inputId = useId();
  const [newText, setNewText] = useState("");
  const { done, total } = checklistCounts(items);
  const full = total >= PROJECT_BOARD_CARD_MAX_CHECKLIST_ITEMS;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function addParsed(parsed: ReadonlyArray<{ readonly text: string; readonly done: boolean }>) {
    if (parsed.length === 0 || full) return;
    onEdit({ _tag: "add", items: newItems(parsed) });
  }

  function addFromInput() {
    const text = newText.trim();
    if (!text) return;
    addParsed(parseMarkdownChecklist(text) ?? [{ text, done: false }]);
    setNewText("");
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const parsed = parseMarkdownChecklist(event.clipboardData.getData("text/plain"));
    if (parsed === null) return;
    event.preventDefault();
    addParsed(parsed);
  }

  function handleMoveBy(item: ProjectBoardChecklistItem, offset: -1 | 1) {
    const index = items.findIndex((candidate) => candidate.id === item.id);
    const target = index + offset;
    if (index === -1 || target < 0 || target >= items.length) return;
    // Moving down means landing above the item two below; past the end means the bottom.
    const before = offset === -1 ? items[target] : items[target + 1];
    onEdit({ _tag: "move", itemId: item.id, beforeItemId: before?.id ?? null });
  }

  function handleDragEnd(event: DragEndEvent) {
    if (event.over === null || event.active.id === event.over.id) return;
    const from = items.findIndex((item) => item.id === event.active.id);
    const to = items.findIndex((item) => item.id === event.over?.id);
    if (from === -1 || to === -1) return;
    const before = from < to ? items[to + 1] : items[to];
    onEdit({
      _tag: "move",
      itemId: items[from]!.id,
      beforeItemId: before?.id ?? null,
    });
  }

  return (
    <div className="flex flex-col gap-1.5" data-testid="project-board-checklist">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="text-xs font-medium text-foreground">
          <T>Checklist</T>
        </label>
        {total > 0 ? (
          <span
            className="inline-flex items-center gap-2 text-2xs tabular-nums text-muted-foreground"
            data-testid="project-board-checklist-count"
          >
            <ProgressBar done={done} total={total} className="w-16 sm:w-24" />
            <span>
              {done}/{total}
            </span>
          </span>
        ) : null}
      </div>
      {total > 0 ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext
            items={items.map((item) => item.id)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="-mx-1 flex flex-col">
              {items.map((item, index) => (
                <ChecklistItemRow
                  key={item.id}
                  item={item}
                  index={index}
                  count={total}
                  disabled={disabled}
                  onEdit={onEdit}
                  onMoveBy={handleMoveBy}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      ) : null}
      <div className="flex items-center gap-1.5 rounded-md border border-dashed border-border/80 pl-2 focus-within:border-ring/70 focus-within:border-solid">
        <PlusIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          id={inputId}
          value={newText}
          disabled={disabled || full}
          maxLength={PROJECT_BOARD_CHECKLIST_ITEM_MAX_LENGTH}
          placeholder={
            full ? gt`Maximum 100 items` : gt`Add an item, or paste a Markdown checklist`
          }
          onChange={(event) => setNewText(event.target.value)}
          onPaste={handlePaste}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            addFromInput();
          }}
          data-testid="project-board-checklist-add"
          className="h-8 min-w-0 flex-1 bg-transparent pr-2 text-sm outline-none placeholder:text-muted-foreground/70 disabled:cursor-not-allowed"
        />
      </div>
    </div>
  );
}
