import type { ProjectBoardColumn, ProjectBoardPriority } from "@t3tools/contracts";
import { msg } from "gt-react";

export const BOARD_COLUMN_LABELS = {
  todo: msg({ context: "kanban column name" })`To do`,
  doing: msg({ context: "kanban column name" })`Doing`,
  done: msg({ context: "kanban column name" })`Done`,
} as const satisfies Record<ProjectBoardColumn, unknown>;

export const BOARD_PRIORITY_LABELS = {
  none: msg({ context: "kanban card priority" })`None`,
  low: msg({ context: "kanban card priority" })`Low`,
  medium: msg({ context: "kanban card priority" })`Medium`,
  high: msg({ context: "kanban card priority" })`High`,
} as const satisfies Record<ProjectBoardPriority, unknown>;
