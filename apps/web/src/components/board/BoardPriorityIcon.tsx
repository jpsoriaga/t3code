import type { ProjectBoardPriority } from "@t3tools/contracts";
import { ChevronDownIcon, ChevronUpIcon, EqualIcon } from "lucide-react";

export function BoardPriorityIcon({ priority }: { readonly priority: ProjectBoardPriority }) {
  switch (priority) {
    case "none":
      return null;
    case "low":
      return <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-info" />;
    case "medium":
      return <EqualIcon aria-hidden className="size-4 shrink-0 text-warning" />;
    case "high":
      return <ChevronUpIcon aria-hidden className="size-4 shrink-0 text-destructive" />;
  }
}
