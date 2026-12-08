type BoardCopyHandler = () => void;

let activeBoardCopyHandler: BoardCopyHandler | null = null;

/**
 * Registers the currently mounted board page's "Copy board as Markdown" action so the command
 * palette can surface and run it against the visible board.
 */
export function registerActiveBoardCopyHandler(handler: BoardCopyHandler): () => void {
  activeBoardCopyHandler = handler;
  return () => {
    if (activeBoardCopyHandler === handler) {
      activeBoardCopyHandler = null;
    }
  };
}

export function hasActiveBoardCopyHandler(): boolean {
  return activeBoardCopyHandler !== null;
}

export function triggerActiveBoardCopy(): void {
  activeBoardCopyHandler?.();
}
