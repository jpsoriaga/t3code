import { useDroppable } from "@dnd-kit/core";
import type { ProjectBoardColumn } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import type { ReactNode } from "react";

import { BOARD_COLUMN_LABELS } from "./boardLabels";

export function BoardColumn(props: {
  readonly column: ProjectBoardColumn;
  readonly count: number;
  readonly children: ReactNode;
}) {
  const m = useMessages();
  const { setNodeRef } = useDroppable({ id: props.column });
  const label = m(BOARD_COLUMN_LABELS[props.column]);
  return (
    <section
      ref={setNodeRef}
      aria-label={label}
      data-testid={`board-column-${props.column}`}
      className="flex min-h-0 w-[80vw] max-w-96 shrink-0 flex-col rounded-xl bg-foreground/5 sm:w-auto sm:min-w-64 sm:max-w-none sm:flex-1 sm:basis-0"
    >
      <h2 className="flex shrink-0 gap-2.5 px-5 pt-4 pb-3 text-sm text-muted-foreground">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums">{props.count}</span>
      </h2>
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-2 pt-0.5 pb-2">
        {props.children}
      </div>
    </section>
  );
}
