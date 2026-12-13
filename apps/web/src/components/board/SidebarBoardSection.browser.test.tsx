import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { render } from "../../../test/render";
import { parseSidebarBoardRoute, SidebarBoardSection } from "./SidebarBoardSection";

const ENV_ID = EnvironmentId.make("env-1");
const PROJ_A = ProjectId.make("proj-a");
const PROJ_B = ProjectId.make("proj-b");

function makeGroup(id: ProjectId, title: string): SidebarProjectSnapshot {
  const project = {
    id,
    environmentId: ENV_ID,
    title,
    workspaceRoot: `/tmp/${id}`,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  return {
    ...project,
    projectKey: `${ENV_ID}:${id}`,
    displayName: title,
    pinned: false,
    memberProjects: [project],
    memberProjectRefs: [{ environmentId: ENV_ID, projectId: id }],
  } as unknown as SidebarProjectSnapshot;
}

describe("SidebarBoardSection", () => {
  it("parses board routes for all-projects and single-project boards", () => {
    expect(parseSidebarBoardRoute("/board/env-1")).toEqual({
      kind: "all",
      environmentId: "env-1",
    });
    expect(parseSidebarBoardRoute("/board/env-1/proj-a")).toEqual({
      kind: "project",
      environmentId: "env-1",
      projectId: "proj-a",
    });
    expect(parseSidebarBoardRoute("/env-1/thread-1")).toBeNull();
  });

  it("renders open counts including zero-card projects, highlights the active board, and navigates on click", async () => {
    window.localStorage.removeItem("t3code:sidebar:board-expanded");
    const groupA = makeGroup(PROJ_A, "Alpha App");
    const groupB = makeGroup(PROJ_B, "Fresh Project");
    const counts = new Map<string, number>([[`${ENV_ID}:${PROJ_A}`, 5]]);
    const onNavigate = vi.fn();

    await using screen = await render(
      <SidebarBoardSection
        allBoardsEnvironmentId={ENV_ID}
        projectGroups={[groupA, groupB]}
        openCardCountsByProjectKey={counts}
        activeBoardRoute={{ kind: "project", environmentId: ENV_ID, projectId: PROJ_A }}
        onNavigate={onNavigate}
      />,
      { router: `/board/${ENV_ID}/${PROJ_A}` },
    );

    await expect.element(screen.getByTestId("sidebar-board-total-count")).toHaveTextContent("5");
    await expect
      .element(screen.getByTestId("sidebar-board-all-projects"))
      .toHaveTextContent("All projects5");

    const projectRows = screen.container.querySelectorAll<HTMLAnchorElement>(
      '[data-testid="sidebar-board-project-row"]',
    );
    expect(projectRows).toHaveLength(2);
    expect(projectRows[0]?.dataset.active).toBe("true");
    expect(projectRows[0]?.getAttribute("aria-current")).toBe("page");
    expect(projectRows[1]?.dataset.active).toBeUndefined();
    expect(projectRows[1]?.textContent).toContain("Fresh Project");
    expect(projectRows[1]?.textContent).toContain("0");

    await userEvent.click(screen.getByTestId("sidebar-board-header"));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe(`/board/${ENV_ID}`));
    expect(onNavigate).toHaveBeenCalledTimes(1);

    await userEvent.click(projectRows[1]!);
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/board/${ENV_ID}/${PROJ_B}`),
    );
    expect(onNavigate).toHaveBeenCalledTimes(2);

    // Collapsing hides the rows; expanding restores them
    await userEvent.click(screen.getByTestId("sidebar-board-toggle"));
    await expect.element(screen.getByTestId("sidebar-board-all-projects")).not.toBeInTheDocument();
  });

  it("highlights All projects when on the all-projects board route", async () => {
    window.localStorage.removeItem("t3code:sidebar:board-expanded");
    const groupA = makeGroup(PROJ_A, "Alpha App");

    await using screen = await render(
      <SidebarBoardSection
        allBoardsEnvironmentId={ENV_ID}
        projectGroups={[groupA]}
        openCardCountsByProjectKey={new Map()}
        activeBoardRoute={{ kind: "all", environmentId: ENV_ID }}
      />,
      { router: `/board/${ENV_ID}` },
    );

    const allRow = screen.getByTestId("sidebar-board-all-projects");
    await expect.element(allRow).toHaveAttribute("data-active", "true");
    await expect.element(allRow).toHaveAttribute("aria-current", "page");
  });
});
