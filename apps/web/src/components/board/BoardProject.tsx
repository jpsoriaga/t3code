import type { ProjectId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { FolderXIcon } from "lucide-react";
import type { RefObject } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "~/components/ui/select";
import type { Project } from "~/types";

/** A project's icon and name as the sidebar shows them. Undefined is a project that was removed. */
export function BoardProjectLabel({ project }: { readonly project: Project | undefined }) {
  const gt = useGT();
  return (
    <span className="flex min-w-0 items-center gap-2">
      {project !== undefined ? (
        <ProjectFavicon project={project} className="size-4 shrink-0" />
      ) : (
        <FolderXIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
      )}
      <span className="truncate">{project?.title ?? gt`Removed project`}</span>
    </span>
  );
}

/** The small project picker of the add box and the card dialog. */
export function BoardProjectSelect(props: {
  readonly projects: ReadonlyArray<Project>;
  readonly value: ProjectId;
  readonly onChange: (projectId: ProjectId) => void;
  readonly onOpenChange?: (open: boolean) => void;
  readonly finalFocus?: RefObject<HTMLElement | null>;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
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
        <span className="flex min-w-0 max-w-40">
          <BoardProjectLabel
            project={props.projects.find((project) => project.id === props.value)}
          />
        </span>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false} finalFocus={props.finalFocus}>
        {props.projects.map((project) => (
          <SelectItem key={project.id} value={project.id}>
            <BoardProjectLabel project={project} />
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
