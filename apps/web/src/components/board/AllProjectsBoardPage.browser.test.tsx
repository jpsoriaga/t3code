import { RegistryContext } from "@effect/atom-react";
import type {
  PendingProjectBoardMove,
  PendingProjectBoardProjectMove,
} from "@t3tools/client-runtime/state/project-board";
import {
  EnvironmentId,
  ProjectBoardCardId,
  ProjectId,
  type ProjectBoardCard,
  type ProjectBoardColumn,
} from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { SidebarProvider } from "~/components/ui/sidebar";
import { render } from "../../../test/render";
import { AllProjectsBoardPage } from "./AllProjectsBoardPage";

const ENVIRONMENT_ID = EnvironmentId.make("env-1");
const PROJECT_A = ProjectId.make("proj-a");
const PROJECT_B = ProjectId.make("proj-b");
const DELETED_PROJECT = ProjectId.make("proj-deleted");
const cardId = ProjectBoardCardId.make;

const PROJECTS = [
  {
    id: PROJECT_A,
    environmentId: ENVIRONMENT_ID,
    title: "Alpha App",
    workspaceRoot: "/tmp/alpha",
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: PROJECT_B,
    environmentId: ENVIRONMENT_ID,
    title: "Beta Service",
    workspaceRoot: "/tmp/beta",
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

const mockState = vi.hoisted(() => ({
  cards: [] as ReadonlyArray<ProjectBoardCard>,
  liveThreads: [] as ReadonlyArray<unknown>,
  pendingMovesAtom: null as unknown as Atom.Atom<ReadonlyArray<PendingProjectBoardMove>>,
  pendingProjectMovesAtom: null as unknown as Atom.Atom<
    ReadonlyArray<PendingProjectBoardProjectMove>
  >,
  createCard: vi.fn(async (_args: unknown) => ({ _tag: "Success" as const, value: undefined })),
  createCardToken: null as unknown,
}));

vi.mock("~/state/entities", () => ({
  useProjects: () => PROJECTS,
  useThreadShellsForProjectRefs: () => mockState.liveThreads,
}));

vi.mock("~/components/Sidebar", async () => {
  const { Atom: EffectAtom } = await import("effect/reactivity");
  return {
    sidebarProviderEntriesAtom: EffectAtom.make(new Map()),
  };
});

vi.mock("~/lib/archivedThreadsState", () => ({
  useArchivedThreadSnapshots: () => ({
    snapshots: [],
    error: null,
    isLoading: false,
    refresh: () => {},
  }),
}));

vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (atom: unknown) => ({
    data:
      atom && typeof atom === "object" && "kind" in atom && atom.kind === "projectSettings"
        ? { projects: [] }
        : { cards: mockState.cards },
    dataUpdatedAt: 1,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: () => {},
  }),
}));

vi.mock("~/state/projectBoard", async () => {
  const { Atom: EffectAtom } = await import("effect/reactivity");
  const allow = EffectAtom.make(true);
  const createCard = { permissionAtom: () => allow };
  const emptyChecklistEdits = EffectAtom.make([]);
  const emptyArchiveEdits = EffectAtom.make([]);
  mockState.createCardToken = createCard;
  return {
    projectBoardEnvironment: {
      allCards: () => ({ kind: "allCards" }),
      projectSettings: () => ({ kind: "projectSettings" }),
      cardDiffStats: () => ({ kind: "cardDiffStats" }),
      pendingMoves: () => mockState.pendingMovesAtom,
      pendingProjectMoves: () => mockState.pendingProjectMovesAtom,
      pendingChecklistEdits: () => emptyChecklistEdits,
      pendingArchiveEdits: () => emptyArchiveEdits,
      editChecklist: { permissionAtom: () => allow },
      setArchived: { permissionAtom: () => allow },
      createCard,
      updateCard: { permissionAtom: () => allow },
      moveCard: { permissionAtom: () => allow },
      moveCardToProject: { permissionAtom: () => allow },
      startCard: { permissionAtom: () => allow },
      mergeCard: { permissionAtom: () => allow },
      removeCardWorktree: { permissionAtom: () => allow },
      sendBackCard: { permissionAtom: () => allow },
      retryCard: { permissionAtom: () => allow },
      queueCards: { permissionAtom: () => allow },
      unqueueCard: { permissionAtom: () => allow },
      setConcurrencyLimit: { permissionAtom: () => allow },
      deleteCard: { permissionAtom: () => allow },
      setCardPrefix: { permissionAtom: () => allow },
      createMilestone: { permissionAtom: () => allow },
      renameMilestone: { permissionAtom: () => allow },
      moveMilestone: { permissionAtom: () => allow },
      deleteMilestone: { permissionAtom: () => allow },
    },
  };
});

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === mockState.createCardToken
      ? mockState.createCard
      : vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
}));

vi.mock("~/state/server", async (importOriginal) => {
  const [actual, { Atom: EffectAtom }, { compileResolvedKeybindingsConfig, DEFAULT_KEYBINDINGS }] =
    await Promise.all([
      importOriginal<typeof import("~/state/server")>(),
      import("effect/reactivity"),
      import("@t3tools/shared/keybindings"),
    ]);
  return {
    ...actual,
    primaryServerKeybindingsAtom: EffectAtom.make(
      compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS),
    ),
  };
});

function makeCard(
  id: string,
  title: string,
  projectId: ProjectId,
  column: ProjectBoardColumn,
  labels: ReadonlyArray<string> = [],
): ProjectBoardCard {
  return {
    id: cardId(id),
    projectId,
    refPrefix: "PB",
    refNumber: 1,
    column,
    position: 1024,
    title,
    notes: null,
    prompt: null,
    threadLinkedAt: null,
    reviewedAt: null,
    threadId: null,
    priority: "none",
    labels,
    checklist: [],
    milestoneId: null,
    blockedBy: [],
    branch: null,
    baseBranch: null,
    launchState: null,
    launchError: null,
    buildingSince: null,
    mergeConflictAt: null,
    queueOrder: null,
    doneAt: null,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function setup(cards: ReadonlyArray<ProjectBoardCard>) {
  window.localStorage.removeItem(`t3code:board-project-filter:${ENVIRONMENT_ID}`);
  window.localStorage.removeItem(`t3code:board-label-filter:${ENVIRONMENT_ID}`);
  window.localStorage.removeItem(`t3code:board-show-archived:${ENVIRONMENT_ID}`);
  window.localStorage.removeItem(`t3code:board-all-projects-last-project:v1:${ENVIRONMENT_ID}`);
  mockState.cards = cards;
  mockState.liveThreads = [];
  mockState.createCard.mockClear();
  mockState.pendingMovesAtom = Atom.make<ReadonlyArray<PendingProjectBoardMove>>([]);
  mockState.pendingProjectMovesAtom = Atom.make<ReadonlyArray<PendingProjectBoardProjectMove>>([]);
  const registry = AtomRegistry.make();
  return {
    registry,
    [Symbol.dispose]: () => registry.dispose(),
  };
}

describe("AllProjectsBoardPage", () => {
  it("renders project chips, skips deleted-project cards, and filters by project and label", async () => {
    using fixture = setup([
      makeCard("a", "Alpha UI", PROJECT_A, "todo", ["Frontend"]),
      makeCard("b", "Beta API", PROJECT_B, "building", ["Backend"]),
      makeCard("c", "Orphan card", DELETED_PROJECT, "todo", ["Old"]),
    ]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <AllProjectsBoardPage environmentId={ENVIRONMENT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}` },
    );

    await expect.element(screen.getByText("Alpha UI")).toBeVisible();
    await expect.element(screen.getByText("Beta API")).toBeVisible();
    await expect.element(screen.getByText("Orphan card")).not.toBeInTheDocument();

    const chips = Array.from(
      screen.container.querySelectorAll('[data-testid="project-board-card-project-chip"]'),
    ).map((node) => node.textContent ?? "");
    expect(chips[0]).toContain("Alpha App");
    expect(chips[1]).toContain("Beta Service");

    // Filter to Alpha App only
    await userEvent.click(screen.getByTestId("all-boards-project-filter"));
    const alphaOption = page.getByRole("menuitemcheckbox", { name: "Alpha App" });
    await expect.element(alphaOption).toBeVisible();
    await userEvent.click(alphaOption);
    await userEvent.keyboard("{Escape}");

    await expect.element(screen.getByText("Alpha UI")).toBeVisible();
    await expect.element(screen.getByText("Beta API")).not.toBeInTheDocument();

    // Clear project filter and filter by Backend label
    await userEvent.click(screen.getByTestId("all-boards-project-filter"));
    await userEvent.click(page.getByRole("menuitem", { name: "Clear filters" }));

    await expect.element(screen.getByText("Beta API")).toBeVisible();

    await userEvent.click(screen.getByTestId("all-boards-label-filter"));
    const backendOption = page.getByRole("menuitemcheckbox", { name: "Backend" });
    await expect.element(backendOption).toBeVisible();
    await userEvent.click(backendOption);

    await expect.element(screen.getByText("Beta API")).toBeVisible();
    await expect.element(screen.getByText("Alpha UI")).not.toBeInTheDocument();
  });

  it("shows the project picker in the create dialog and creates a card in the chosen project", async () => {
    using fixture = setup([makeCard("a", "Alpha UI", PROJECT_A, "todo", ["Frontend"])]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <AllProjectsBoardPage environmentId={ENVIRONMENT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}` },
    );

    await userEvent.click(screen.getByRole("button", { name: "Add card" }).first());
    const projectInput = page.getByRole("combobox", { name: "Project" });
    await expect.element(projectInput).toBeVisible();
    await expect.element(projectInput).toHaveValue("Alpha App");

    await userEvent.click(projectInput);
    await userEvent.click(page.getByRole("option", { name: "Beta Service" }));
    await userEvent.type(page.getByLabelText("Title"), "Add health endpoint{Enter}");

    await vi.waitFor(() => {
      expect(mockState.createCard).toHaveBeenCalledWith({
        environmentId: ENVIRONMENT_ID,
        input: {
          projectId: PROJECT_B,
          column: "todo",
          title: "Add health endpoint",
          notes: null,
          prompt: null,
          threadId: null,
          priority: "none",
          labels: [],
          checklist: [],
          milestoneId: null,
        },
      });
    });
  });

  it("quick adds using the last-used project and lets the switcher change it", async () => {
    using fixture = setup([makeCard("a", "Alpha UI", PROJECT_A, "todo")]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <AllProjectsBoardPage environmentId={ENVIRONMENT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}` },
    );

    await screen.getByTestId("project-board-quick-add-project-todo").click();
    await page.getByRole("menuitem", { name: "Beta Service" }).click();

    const quickAdd = screen.getByTestId("project-board-quick-add-todo");
    await userEvent.click(quickAdd);
    await userEvent.type(quickAdd, "Wire metrics !med #ops{Enter}");

    await vi.waitFor(() => {
      expect(mockState.createCard).toHaveBeenCalledWith({
        environmentId: ENVIRONMENT_ID,
        input: {
          projectId: PROJECT_B,
          column: "todo",
          title: "Wire metrics",
          priority: "medium",
          labels: ["ops"],
        },
      });
    });
  });

  it("renders a welcoming empty state with Add your first card and N shortcut hint", async () => {
    using fixture = setup([]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <AllProjectsBoardPage environmentId={ENVIRONMENT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}` },
    );

    await expect.element(screen.getByTestId("all-boards-empty")).toBeVisible();
    await expect.element(screen.getByText("Plan work across every project")).toBeVisible();
    await screen.getByRole("button", { name: "Add your first card" }).click();
    await expect.element(page.getByRole("dialog")).toBeVisible();
  });

  it("opens the side panel when clicking a card and closes on Escape", async () => {
    await page.viewport(1280, 800);
    using fixture = setup([makeCard("a", "Alpha UI", PROJECT_A, "todo", ["Frontend"])]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <AllProjectsBoardPage environmentId={ENVIRONMENT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}` },
    );

    await screen.getByText("Alpha UI").click();
    const panel = page.getByTestId("board-card-side-panel");
    await expect.element(panel).toBeVisible();
    await expect
      .element(panel.getByTestId("board-card-side-panel-title"))
      .toHaveTextContent("Alpha UI");
    expect(
      screen.container.querySelector('[data-card-id="a"]')?.getAttribute("data-selected"),
    ).toBe("true");

    await userEvent.keyboard("{Escape}");
    await expect.element(panel).not.toBeInTheDocument();
  });
});
