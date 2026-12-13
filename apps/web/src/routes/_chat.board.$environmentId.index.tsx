import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { AllProjectsBoardPage } from "../components/board/AllProjectsBoardPage";

interface AllProjectsBoardSearch {
  readonly card?: string;
}

function validateAllProjectsBoardSearch(search: Record<string, unknown>): AllProjectsBoardSearch {
  const rawCard =
    typeof search.card === "string" && search.card.trim().length > 0
      ? search.card.trim()
      : undefined;
  return rawCard !== undefined ? { card: rawCard } : {};
}

function AllProjectsBoardRouteComponent() {
  const { environmentId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate();
  return (
    <AllProjectsBoardPage
      environmentId={environmentId}
      selectedCardId={search.card ?? null}
      onSelectCardId={(cardId) =>
        navigate({
          to: "/board/$environmentId",
          params: { environmentId },
          search: cardId !== null ? { card: cardId } : {},
          replace: true,
        })
      }
    />
  );
}

export const Route = createFileRoute("/_chat/board/$environmentId/")({
  validateSearch: validateAllProjectsBoardSearch,
  component: AllProjectsBoardRouteComponent,
});
