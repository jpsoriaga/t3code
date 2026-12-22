import { createFileRoute } from "@tanstack/react-router";

import { BoardPage } from "../components/board/BoardPage";

function AllProjectsBoardRouteComponent() {
  const { environmentId } = Route.useParams();
  return <BoardPage environmentId={environmentId} projectId={null} />;
}

export const Route = createFileRoute("/_chat/board/$environmentId/")({
  component: AllProjectsBoardRouteComponent,
});
