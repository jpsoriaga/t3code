import { createFileRoute } from "@tanstack/react-router";

import { BoardPage } from "../components/board/BoardPage";

function ProjectBoardRouteComponent() {
  const { environmentId, projectId } = Route.useParams();
  return <BoardPage key={projectId} environmentId={environmentId} projectId={projectId} />;
}

export const Route = createFileRoute("/_chat/board/$environmentId/$projectId")({
  component: ProjectBoardRouteComponent,
});
