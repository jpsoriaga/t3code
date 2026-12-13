import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { ProjectBoardPage } from "../components/board/ProjectBoardPage";

interface ProjectBoardSearch {
  readonly new?: boolean;
  readonly card?: string;
}

function validateProjectBoardSearch(search: Record<string, unknown>): ProjectBoardSearch {
  const rawNew = search.new;
  const isNew = rawNew === true || rawNew === "true" || rawNew === "1" || rawNew === 1;
  const rawCard =
    typeof search.card === "string" && search.card.trim().length > 0
      ? search.card.trim()
      : undefined;
  return {
    ...(isNew ? { new: true } : {}),
    ...(rawCard !== undefined ? { card: rawCard } : {}),
  };
}

function ProjectBoardRouteComponent() {
  const { environmentId, projectId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate();

  return (
    <ProjectBoardPage
      environmentId={environmentId}
      projectId={projectId}
      openNewCard={search.new === true}
      selectedCardId={search.card ?? null}
      onSelectCardId={(cardId) =>
        navigate({
          to: "/board/$environmentId/$projectId",
          params: { environmentId, projectId },
          search: cardId !== null ? { card: cardId } : {},
          replace: true,
        })
      }
      onConsumedOpenNewCard={() => {
        void navigate({
          to: "/board/$environmentId/$projectId",
          params: { environmentId, projectId },
          search: search.card !== undefined ? { card: search.card } : {},
          replace: true,
        });
      }}
    />
  );
}

export const Route = createFileRoute("/_chat/board/$environmentId/$projectId")({
  validateSearch: validateProjectBoardSearch,
  component: ProjectBoardRouteComponent,
});
