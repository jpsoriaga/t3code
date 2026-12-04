import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  PROJECT_BOARD_COLUMNS,
  type EnvironmentId,
  type ProjectBoardCard,
  type ProjectBoardColumn,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowRightLeftIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";
import type { CSSProperties, Ref } from "react";

import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { cn } from "~/lib/utils";
import { BOARD_COLUMN_LABELS } from "./boardColumns";

export interface ProjectBoardLinkedThread {
  readonly id: ThreadId;
  readonly title: string;
  readonly archivedAt: unknown;
}

interface ProjectBoardCardItemProps {
  readonly environmentId: EnvironmentId;
  readonly card: ProjectBoardCard;
  readonly linkedThread: ProjectBoardLinkedThread | null;
  readonly canEdit: boolean;
  readonly canMove: boolean;
  readonly canDelete: boolean;
  readonly onEdit: (card: ProjectBoardCard) => void;
  readonly onMove: (card: ProjectBoardCard, column: ProjectBoardColumn) => void;
  readonly onDelete: (card: ProjectBoardCard) => void;
}

function ProjectBoardCardSurface(
  props: ProjectBoardCardItemProps & {
    readonly cardRef?: Ref<HTMLElement>;
    readonly style?: CSSProperties;
    readonly isDragging?: boolean;
    readonly isOverlay?: boolean;
    readonly dragAttributes?: ReturnType<typeof useSortable>["attributes"] | undefined;
    readonly dragListeners?: ReturnType<typeof useSortable>["listeners"] | undefined;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const {
    environmentId,
    card,
    linkedThread,
    canEdit,
    canMove,
    canDelete,
    onEdit,
    onMove,
    onDelete,
    cardRef,
    style,
    isDragging = false,
    isOverlay = false,
    dragAttributes,
    dragListeners,
  } = props;

  const otherColumns = PROJECT_BOARD_COLUMNS.filter((column) => column !== card.column);
  const showMenu = !isOverlay && (canEdit || canMove || canDelete);
  const untitledThreadLabel = gt`Untitled thread`;
  const linkedThreadLabel =
    linkedThread !== null
      ? linkedThread.archivedAt !== null
        ? gt`${{ title: linkedThread.title.trim() || untitledThreadLabel }} (archived)`
        : linkedThread.title.trim() || untitledThreadLabel
      : null;

  return (
    <article
      ref={cardRef}
      style={style}
      data-testid="project-board-card"
      data-card-id={card.id}
      {...(canMove ? dragAttributes : undefined)}
      {...(canMove ? dragListeners : undefined)}
      className={cn(
        "flex flex-col gap-2 rounded-lg border border-border/70 bg-card p-3 shadow-xs/5",
        canMove && "cursor-grab touch-none active:cursor-grabbing",
        isDragging && "opacity-40",
        isOverlay && "cursor-grabbing border-ring/60 shadow-md",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="min-w-0 flex-1 text-sm font-medium leading-snug text-foreground break-words">
          {card.title}
        </h3>
        {showMenu ? (
          <div className="-mt-1 -mr-1 shrink-0" onPointerDown={(event) => event.stopPropagation()}>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Card actions for ${{ title: card.title }}`}
                  />
                }
              >
                <MoreHorizontalIcon aria-hidden />
              </MenuTrigger>
              <MenuPopup align="end">
                {canEdit ? (
                  <MenuItem onClick={() => onEdit(card)}>
                    <PencilIcon aria-hidden />
                    <T>Edit</T>
                  </MenuItem>
                ) : null}
                {canMove ? (
                  <MenuSub>
                    <MenuSubTrigger>
                      <ArrowRightLeftIcon aria-hidden />
                      <T>Move to</T>
                    </MenuSubTrigger>
                    <MenuSubPopup>
                      {otherColumns.map((column) => (
                        <MenuItem key={column} onClick={() => onMove(card, column)}>
                          {m(BOARD_COLUMN_LABELS[column])}
                        </MenuItem>
                      ))}
                    </MenuSubPopup>
                  </MenuSub>
                ) : null}
                {(canEdit || canMove) && canDelete ? <MenuSeparator /> : null}
                {canDelete ? (
                  <MenuItem variant="destructive" onClick={() => onDelete(card)}>
                    <Trash2Icon aria-hidden />
                    <T>Delete</T>
                  </MenuItem>
                ) : null}
              </MenuPopup>
            </Menu>
          </div>
        ) : null}
      </div>

      {card.notes ? (
        <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words">
          {card.notes}
        </p>
      ) : null}

      {card.threadId !== null ? (
        <div className="pt-0.5">
          {linkedThread !== null ? (
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: { environmentId, threadId: linkedThread.id },
                })
              }
              className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <MessageSquareIcon aria-hidden className="size-3.5 shrink-0 opacity-75" />
              <span className="truncate">{linkedThreadLabel}</span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground/75">
              <MessageSquareIcon aria-hidden className="size-3.5 shrink-0 opacity-60" />
              <T>Thread unavailable</T>
            </span>
          )}
        </div>
      ) : null}
    </article>
  );
}

export function ProjectBoardCardItem(props: ProjectBoardCardItemProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.card.id,
    disabled: !props.canMove,
  });

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition: isDragging ? undefined : transition,
  };

  return (
    <ProjectBoardCardSurface
      {...props}
      cardRef={setNodeRef}
      style={style}
      isDragging={isDragging}
      dragAttributes={attributes}
      dragListeners={listeners}
    />
  );
}

export function ProjectBoardCardOverlay(props: ProjectBoardCardItemProps) {
  return <ProjectBoardCardSurface {...props} isOverlay />;
}
