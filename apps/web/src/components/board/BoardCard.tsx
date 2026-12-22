import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ProjectBoardCard } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import type { ComponentProps } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { cn } from "~/lib/utils";
import type { Project } from "~/types";
import { BOARD_PRIORITY_LABELS } from "./boardLabels";
import { BoardPriorityIcon } from "./BoardPriorityIcon";

interface BoardCardProps {
  readonly card: ProjectBoardCard;
  /** Set on the All projects board, where the card shows whose it is. */
  readonly project: Project | null;
}

export function BoardCardFace({
  card,
  project,
  className,
  ...props
}: BoardCardProps & ComponentProps<"div">) {
  const m = useMessages();
  return (
    <div
      className={cn(
        "flex cursor-pointer flex-col gap-3 rounded-lg border border-border/60 bg-card px-4 py-3 text-left text-card-foreground shadow-xs/5 outline-none dark:bg-foreground/8 hover:border-foreground/25 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        className,
      )}
      {...props}
    >
      <p className="whitespace-pre-wrap wrap-anywhere text-sm">{card.title}</p>
      <div className="flex h-5 items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate font-medium">{card.ref}</span>
        {card.priority !== "none" ? (
          <span role="img" aria-label={m(BOARD_PRIORITY_LABELS[card.priority])}>
            <BoardPriorityIcon priority={card.priority} />
          </span>
        ) : null}
        {project !== null ? (
          <span role="img" aria-label={project.title} className="flex">
            <ProjectFavicon project={project} className="size-4 shrink-0" />
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function BoardCard(
  props: BoardCardProps & {
    readonly canEdit: boolean;
    readonly onOpen: () => void;
  },
) {
  const { canEdit, onOpen, ...face } = props;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: face.card.id,
    disabled: !canEdit,
  });
  return (
    <BoardCardFace
      {...face}
      {...attributes}
      {...listeners}
      ref={setNodeRef}
      data-testid="board-card"
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("select-none", isDragging && "opacity-40")}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !isDragging) {
          event.preventDefault();
          onOpen();
          return;
        }
        listeners?.onKeyDown?.(event);
      }}
    />
  );
}
