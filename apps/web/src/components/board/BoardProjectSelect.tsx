import type { ProjectId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import type { RefObject } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "~/components/ui/select";
import type { Project } from "~/types";

/** The small project picker of the add box and the card dialog. */
export function BoardProjectSelect(props: {
  readonly projects: ReadonlyArray<Project>;
  readonly value: ProjectId | null;
  readonly onChange: (projectId: ProjectId) => void;
  readonly onOpenChange?: (open: boolean) => void;
  readonly finalFocus?: RefObject<HTMLElement | null>;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const selected = props.projects.find((project) => project.id === props.value);
  return (
    <Select
      value={props.value}
      onValueChange={(projectId) => {
        if (projectId !== null) props.onChange(projectId);
      }}
      onOpenChange={props.onOpenChange}
      disabled={props.disabled}
    >
      <SelectTrigger size="compact" variant="ghost" aria-label={gt`Project`}>
        {selected ? (
          <span className="flex min-w-0 max-w-40 items-center gap-1.5">
            <ProjectFavicon project={selected} className="size-3.5 shrink-0" />
            <span className="truncate">{selected.title}</span>
          </span>
        ) : (
          gt`Project`
        )}
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false} finalFocus={props.finalFocus}>
        {props.projects.map((project) => (
          <SelectItem key={project.id} value={project.id}>
            <span className="flex min-w-0 items-center gap-2">
              <ProjectFavicon project={project} className="size-4 shrink-0" />
              <span className="truncate">{project.title}</span>
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
