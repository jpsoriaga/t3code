import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, ChevronDownIcon, KanbanIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { projectBoardEnvironment } from "~/state/projectBoard";
import { useEnvironmentQuery } from "~/state/query";
import { BOARD_COLUMN_LABELS } from "./boardColumns";
import type { BoardAddThreadColumn } from "./boardPreferences";
import { useAddThreadToBoard } from "./useAddThreadToBoard";

const ADD_THREAD_COLUMNS: ReadonlyArray<BoardAddThreadColumn> = ["todo", "building"];

function AddThreadToBoardSplitButton(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, projectId, threadId, threadTitle } = props;
  const query = useEnvironmentQuery(
    projectBoardEnvironment.cards({ environmentId, input: { projectId } }),
  );
  const { column, addThreadToBoard } = useAddThreadToBoard();
  const [pending, setPending] = useState(false);

  const alreadyOnBoard = (query.data?.cards ?? []).some((card) => card.threadId === threadId);
  const disabled = alreadyOnBoard || pending;

  async function handleAdd(columnOverride?: BoardAddThreadColumn) {
    if (disabled) return;
    setPending(true);
    await addThreadToBoard(
      environmentId,
      { id: threadId, projectId, title: threadTitle },
      columnOverride,
    );
    setPending(false);
  }

  if (alreadyOnBoard) {
    return (
      <SharedTooltipTrigger
        render={<span className="inline-flex shrink-0 items-center" />}
        label={gt`Already on the board`}
      >
        <Button
          size="icon-xs"
          variant="ghost-muted"
          disabled
          aria-label={gt`Already on the board`}
          data-testid="chat-header-add-to-board"
        >
          <KanbanIcon aria-hidden />
        </Button>
      </SharedTooltipTrigger>
    );
  }

  const columnLabel = m(BOARD_COLUMN_LABELS[column]);

  return (
    <div
      className="inline-flex shrink-0 items-center [-webkit-app-region:no-drag]"
      data-testid="chat-header-add-to-board"
    >
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            disabled={disabled}
            aria-label={gt`Add to board`}
            onClick={() => void handleAdd()}
          />
        }
        label={gt`Add to board (${{ column: columnLabel }})`}
      >
        <KanbanIcon aria-hidden />
      </SharedTooltipTrigger>
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              disabled={disabled}
              aria-label={gt`Choose board column`}
            />
          }
        >
          <ChevronDownIcon aria-hidden className="size-3" />
        </MenuTrigger>
        <MenuPopup align="end">
          {ADD_THREAD_COLUMNS.map((option) => (
            <MenuItem key={option} onClick={() => void handleAdd(option)}>
              <span className="flex flex-1 items-center justify-between gap-3">
                <span>{m(BOARD_COLUMN_LABELS[option])}</span>
                {option === column ? <CheckIcon aria-hidden className="size-3.5" /> : null}
              </span>
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    </div>
  );
}

export function AddThreadToBoardControl(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
}) {
  const canCreate = useAtomValue(
    projectBoardEnvironment.createCard.permissionAtom(props.environmentId),
  );
  if (!canCreate) return null;
  return <AddThreadToBoardSplitButton {...props} />;
}
