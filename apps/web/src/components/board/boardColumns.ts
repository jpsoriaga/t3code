import type { ProjectBoardColumn } from "@t3tools/contracts";
import { msg } from "gt-react";

export const BOARD_COLUMN_LABELS = {
  todo: msg({ context: "kanban column name" })`To do`,
  doing: msg({ context: "kanban column name" })`Doing`,
  done: msg({ context: "kanban column name" })`Done`,
} as const satisfies Record<ProjectBoardColumn, unknown>;
