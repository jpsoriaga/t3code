import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  BOARD_ADD_THREAD_COLUMN_STORAGE_KEY,
  BoardAddThreadColumnSchema,
  resolveAddThreadColumn,
  type BoardAddThreadColumn,
} from "./boardPreferences";
import { commandErrorMessage } from "./ProjectBoardShared";

export interface AddThreadToBoardTarget {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
}

export function useAddThreadToBoard() {
  const gt = useGT();
  const navigate = useNavigate();
  const createCard = useAtomCommand(projectBoardEnvironment.createCard);
  const [storedColumn, setStoredColumn] = useLocalStorage(
    BOARD_ADD_THREAD_COLUMN_STORAGE_KEY,
    "todo",
    BoardAddThreadColumnSchema,
  );
  const column = resolveAddThreadColumn(storedColumn);

  async function addThreadToBoard(
    environmentId: EnvironmentId,
    thread: AddThreadToBoardTarget,
    columnOverride?: BoardAddThreadColumn,
  ): Promise<boolean> {
    const targetColumn = columnOverride ?? column;
    if (columnOverride !== undefined && columnOverride !== storedColumn) {
      setStoredColumn(columnOverride);
    }
    const result = await createCard({
      environmentId,
      input: {
        projectId: thread.projectId,
        column: targetColumn,
        title: thread.title.trim() || gt`Untitled thread`,
        threadId: thread.id,
      },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not add to board`,
        description: commandErrorMessage(result, gt`Failed to add card.`),
      });
      return false;
    }

    toastManager.add({
      type: "success",
      title: gt`Added to board`,
      actionProps: {
        children: gt`Open board`,
        onClick: () => {
          void navigate({
            to: "/board/$environmentId/$projectId",
            params: {
              environmentId,
              projectId: thread.projectId,
            },
          });
        },
      },
    });
    return true;
  }

  return {
    column,
    addThreadToBoard,
  };
}
