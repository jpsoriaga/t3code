import type { ProjectBoardColumn, ProjectBoardPriority } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";

export const BOARD_COLUMN_LABELS: Record<ProjectBoardColumn, string | Msg> = {
  todo: msg({ context: "board column" })`To Do`,
  building: msg({ context: "board column" })`In Progress`,
  review: msg({ context: "board column" })`In Review`,
  done: msg({ context: "board column" })`Done`,
};

export const BOARD_PRIORITY_LABELS: Record<ProjectBoardPriority, string | Msg> = {
  none: msg({ context: "card priority" })`None`,
  low: msg({ context: "card priority" })`Low`,
  medium: msg({ context: "card priority" })`Medium`,
  high: msg({ context: "card priority" })`High`,
};
