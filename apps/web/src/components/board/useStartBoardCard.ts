import type { EnvironmentId, ProjectBoardCard } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useAtomCommand } from "~/state/use-atom-command";
import { commandErrorMessage, useNotifyQueuedStart } from "./ProjectBoardShared";

/**
 * Asks the server to start the card's agent: a worktree branch named after the card and a thread
 * in it with the project's default model. The server does the rest, even with the board closed.
 */
export function useStartBoardCard(environmentId: EnvironmentId) {
  const gt = useGT();
  const startCard = useAtomCommand(projectBoardEnvironment.startCard);
  const notifyQueuedStart = useNotifyQueuedStart();

  return async (card: ProjectBoardCard): Promise<void> => {
    const result = await startCard({
      environmentId,
      input: { projectId: card.projectId, cardId: card.id, card },
    });
    if (result._tag === "Success") {
      notifyQueuedStart(result.value);
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Could not start the card`,
      description: commandErrorMessage(result, gt`Failed to update card.`),
    });
  };
}
