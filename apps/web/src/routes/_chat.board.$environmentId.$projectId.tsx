import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { ProjectBoardPage } from "../components/board/ProjectBoardPage";

interface ProjectBoardSearch {
  readonly new?: boolean;
}

function validateProjectBoardSearch(search: Record<string, unknown>): ProjectBoardSearch {
  const raw = search.new;
  return raw === true || raw === "true" || raw === "1" || raw === 1 ? { new: true } : {};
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
      onConsumedOpenNewCard={() => {
        void navigate({
          to: "/board/$environmentId/$projectId",
          params: { environmentId, projectId },
          search: {},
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
