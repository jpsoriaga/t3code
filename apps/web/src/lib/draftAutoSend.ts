import type { ThreadId } from "@t3tools/contracts";

import type { DraftId } from "../composerDraftStore";

/** A draft opened to send `prompt` on its own once its composer can, as if the user pressed send. */
export interface DraftAutoSend {
  readonly prompt: string;
  readonly onSettled: (outcome: { readonly started: boolean; readonly threadId: ThreadId }) => void;
}

const armed = new Map<DraftId, DraftAutoSend>();

export function armDraftAutoSend(draftId: DraftId, autoSend: DraftAutoSend): void {
  armed.set(draftId, autoSend);
}

export function peekDraftAutoSend(draftId: DraftId | null): DraftAutoSend | null {
  return draftId === null ? null : (armed.get(draftId) ?? null);
}

export function takeDraftAutoSend(draftId: DraftId): DraftAutoSend | null {
  const autoSend = armed.get(draftId) ?? null;
  armed.delete(draftId);
  return autoSend;
}
