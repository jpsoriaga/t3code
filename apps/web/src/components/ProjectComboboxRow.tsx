import type { ReactNode } from "react";

/** Board and settings show on highlight/focus; the pin keeps the far-right column. */
export function ProjectRowActions(props: {
  readonly board?: ReactNode;
  readonly settings?: ReactNode;
  readonly pin?: ReactNode;
}) {
  return (
    <span className="ml-auto flex shrink-0 items-center pointer-coarse:gap-1">
      {props.board ? (
        <span className="flex opacity-0 in-data-highlighted:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
          {props.board}
        </span>
      ) : null}
      {props.settings ? (
        <span className="flex pointer-fine:invisible pointer-fine:in-data-highlighted:visible">
          {props.settings}
        </span>
      ) : null}
      {props.pin ?? <span className="size-7 sm:size-6" />}
    </span>
  );
}
