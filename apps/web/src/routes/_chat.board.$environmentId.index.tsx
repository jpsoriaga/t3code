import { createFileRoute } from "@tanstack/react-router";

import { AllProjectsBoardPage } from "../components/board/AllProjectsBoardPage";

function AllProjectsBoardRouteComponent() {
  const { environmentId } = Route.useParams();
  return <AllProjectsBoardPage environmentId={environmentId} />;
}

export const Route = createFileRoute("/_chat/board/$environmentId/")({
  component: AllProjectsBoardRouteComponent,
});
