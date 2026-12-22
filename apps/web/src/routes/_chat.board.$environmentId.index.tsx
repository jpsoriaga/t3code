import { createFileRoute } from "@tanstack/react-router";

import { BoardPage } from "../components/board/BoardPage";

function BoardRouteComponent() {
  return <BoardPage environmentId={Route.useParams().environmentId} />;
}

export const Route = createFileRoute("/_chat/board/$environmentId/")({
  component: BoardRouteComponent,
});
