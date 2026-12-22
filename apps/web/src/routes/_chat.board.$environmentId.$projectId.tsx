import { createFileRoute, redirect } from "@tanstack/react-router";

/** Each project used to have its own board. */
export const Route = createFileRoute("/_chat/board/$environmentId/$projectId")({
  beforeLoad: ({ params: { environmentId } }) => {
    throw redirect({ to: "/board/$environmentId", params: { environmentId }, replace: true });
  },
});
