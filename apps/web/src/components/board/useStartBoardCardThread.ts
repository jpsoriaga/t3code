import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { projectBoardCardThreadPrompt } from "@t3tools/client-runtime/state/project-board";
import type { EnvironmentId, ProjectBoardCard } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { armDraftAutoSend } from "~/lib/draftAutoSend";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useAtomCommand } from "~/state/use-atom-command";
import { commandErrorMessage } from "./ProjectBoardShared";

/**
 * Starts a thread from a card the way a person would: a new draft in the card's project, with the
 * project's default provider, model and workspace, sends the card's prompt. Once the thread exists
 * the card links to it and moves to the bottom of Building. A send that fails leaves the draft open
 * with the prompt, as any failed send does, and the card untouched.
 */
export function useStartBoardCardThread(environmentId: EnvironmentId) {
  const gt = useGT();
  const handleNewThread = useNewThreadHandler();
  const linkStartedThread = useAtomCommand(projectBoardEnvironment.linkStartedThread);

  return async (card: ProjectBoardCard): Promise<void> => {
    const prompt = projectBoardCardThreadPrompt(card);
    const opened = await handleNewThread(scopeProjectRef(environmentId, card.projectId), {
      prompt,
    });
    if (opened === null) {
      toastManager.add({ type: "error", title: gt`Could not start thread` });
      return;
    }
    // A draft the user already wrote in keeps their text; never send that in the card's name.
    if (useComposerDraftStore.getState().getComposerDraft(opened.draftId)?.prompt !== prompt) {
      return;
    }
    armDraftAutoSend(opened.draftId, {
      prompt,
      onSettled: ({ started, threadId }) => {
        if (!started) return;
        void linkStartedThread({
          environmentId,
          input: { projectId: card.projectId, cardId: card.id, threadId },
        }).then((result) => {
          if (result._tag === "Success") return;
          toastManager.add({
            type: "error",
            title: gt`Thread started, but the card was not linked`,
            description: commandErrorMessage(result, gt`Failed to update card.`),
          });
        });
      },
    });
  };
}
