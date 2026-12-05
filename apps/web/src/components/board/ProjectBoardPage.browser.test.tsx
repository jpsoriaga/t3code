import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type {
  PendingProjectBoardMove,
  PendingProjectBoardProjectMove,
} from "@t3tools/client-runtime/state/project-board";
import {
  EnvironmentId,
  ProjectBoardCardId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type ProjectBoardCard,
  type ProjectBoardColumn,
  type ProjectBoardPriority,
} from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import type { SidebarProviderEntry } from "~/components/sidebar/SidebarThreadRow";
import { SidebarProvider } from "~/components/ui/sidebar";
import { render } from "../../../test/render";
import { ProjectBoardPage } from "./ProjectBoardPage";

const ENVIRONMENT_ID = EnvironmentId.make("env-1");
const PROJECT_ID = ProjectId.make("proj-1");
const OTHER_PROJECT_ID = ProjectId.make("proj-2");
const CLAUDE_INSTANCE_ID = ProviderInstanceId.make("claude-default");
const cardId = ProjectBoardCardId.make;
const threadId = ThreadId.make;

const DEMO_PROJECTS = [
  {
    id: PROJECT_ID,
    environmentId: ENVIRONMENT_ID,
    title: "Demo Project",
    workspaceRoot: "/tmp/demo",
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: OTHER_PROJECT_ID,
    environmentId: ENVIRONMENT_ID,
    title: "Other Project",
    workspaceRoot: "/tmp/other",
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

const mockState = vi.hoisted(() => ({
  cards: [] as ReadonlyArray<ProjectBoardCard>,
  liveThreads: [] as ReadonlyArray<EnvironmentThreadShell>,
  archivedThreads: [] as ReadonlyArray<OrchestrationV2ThreadShell>,
  archivedFetchCalls: [] as Array<ReadonlyArray<EnvironmentId>>,
  pendingMovesAtom: null as unknown as Atom.Atom<ReadonlyArray<PendingProjectBoardMove>>,
  pendingProjectMovesAtom: null as unknown as Atom.Atom<
    ReadonlyArray<PendingProjectBoardProjectMove>
  >,
  providerEntriesAtom: null as unknown as Atom.Writable<
    ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>
  >,
  createCard: vi.fn(async (_args: unknown) => ({ _tag: "Success" as const, value: undefined })),
  updateCard: vi.fn(async (_args: unknown) => ({ _tag: "Success" as const, value: undefined })),
  moveCard: vi.fn(async (_args: unknown) => ({ _tag: "Success" as const, value: undefined })),
  moveCardToProject: vi.fn(async (_args: unknown) => ({
    _tag: "Success" as const,
    value: undefined,
  })),
  createCardToken: null as unknown,
  updateCardToken: null as unknown,
  moveCardToken: null as unknown,
  moveCardToProjectToken: null as unknown,
}));

vi.mock("~/state/entities", () => ({
  useProject: () => DEMO_PROJECTS[0],
  useProjects: () => DEMO_PROJECTS,
  useThreadShellsForProjectRefs: () => mockState.liveThreads,
}));

vi.mock("~/components/Sidebar", async () => {
  const { Atom: EffectAtom } = await import("effect/reactivity");
  mockState.providerEntriesAtom = EffectAtom.make<
    ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>
  >(new Map());
  return {
    sidebarProviderEntriesAtom: EffectAtom.make((get) => get(mockState.providerEntriesAtom)),
  };
});

vi.mock("~/lib/archivedThreadsState", () => ({
  useArchivedThreadSnapshots: (environmentIds: ReadonlyArray<EnvironmentId>) => {
    mockState.archivedFetchCalls.push(environmentIds);
    return {
      snapshots:
        environmentIds.length > 0
          ? [
              {
                environmentId: ENVIRONMENT_ID,
                snapshot: {
                  snapshotSequence: 1,
                  threads: mockState.archivedThreads,
                },
              },
            ]
          : [],
      error: null,
      isLoading: false,
      refresh: () => {},
    };
  },
}));

vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({
    data: { cards: mockState.cards },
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
  const updateCard = { permissionAtom: () => allow };
  const moveCard = { permissionAtom: () => allow };
  const moveCardToProject = { permissionAtom: () => allow };
  mockState.createCardToken = createCard;
  mockState.updateCardToken = updateCard;
  mockState.moveCardToken = moveCard;
  mockState.moveCardToProjectToken = moveCardToProject;
  return {
    projectBoardEnvironment: {
      cards: () => ({}),
      pendingMoves: () => mockState.pendingMovesAtom,
      pendingProjectMoves: () => mockState.pendingProjectMovesAtom,
      createCard,
      updateCard,
      moveCard,
      moveCardToProject,
      linkStartedThread: { permissionAtom: () => allow },
      deleteCard: { permissionAtom: () => allow },
    },
  };
});

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === mockState.createCardToken
      ? mockState.createCard
      : command === mockState.updateCardToken
        ? mockState.updateCard
        : command === mockState.moveCardToken
          ? mockState.moveCard
          : command === mockState.moveCardToProjectToken
            ? mockState.moveCardToProject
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
  column: ProjectBoardColumn,
  position: number,
  options: {
    readonly threadId?: ThreadId | null;
    readonly threadLinkedAt?: string | null;
    readonly reviewedAt?: string | null;
    readonly prompt?: string | null;
    readonly priority?: ProjectBoardPriority;
    readonly labels?: ReadonlyArray<string>;
  } = {},
): ProjectBoardCard {
  return {
    id: cardId(id),
    projectId: PROJECT_ID,
    column,
    position,
    title,
    notes: null,
    prompt: options.prompt ?? null,
    threadLinkedAt: options.threadLinkedAt ?? null,
    reviewedAt: options.reviewedAt ?? null,
    threadId: options.threadId ?? null,
    priority: options.priority ?? "none",
    labels: options.labels ?? [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeThreadShell(
  id: string,
  title: string,
  options: {
    readonly archivedAt?: string | null;
    readonly runtimeStatus?: "running" | "failed" | "idle" | null;
    readonly latestRunCompletedAt?: string | null;
  } = {},
): EnvironmentThreadShell {
  return {
    environmentId: ENVIRONMENT_ID,
    id: threadId(id),
    projectId: PROJECT_ID,
    title,
    archivedAt: options.archivedAt ?? null,
    providerInstanceId: CLAUDE_INSTANCE_ID,
    modelSelection: {
      provider: ProviderDriverKind.make("claudeAgent"),
      instanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-5-5",
    },
    runtime:
      options.runtimeStatus != null
        ? {
            providerInstanceId: CLAUDE_INSTANCE_ID,
            status: options.runtimeStatus,
          }
        : null,
    latestRun:
      options.latestRunCompletedAt !== undefined
        ? {
            runId: "run-1",
            status: options.runtimeStatus === "running" ? "running" : "completed",
            requestedAt: null,
            startedAt: null,
            completedAt: options.latestRunCompletedAt,
            assistantMessageId: null,
          }
        : null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } as unknown as EnvironmentThreadShell;
}

function setup(
  cards: ReadonlyArray<ProjectBoardCard>,
  options: {
    readonly pendingMoves?: ReadonlyArray<PendingProjectBoardMove>;
    readonly pendingProjectMoves?: ReadonlyArray<PendingProjectBoardProjectMove>;
    readonly liveThreads?: ReadonlyArray<EnvironmentThreadShell>;
    readonly archivedThreads?: ReadonlyArray<OrchestrationV2ThreadShell>;
    readonly providerEntries?: ReadonlyMap<string, SidebarProviderEntry>;
  } = {},
) {
  window.localStorage.removeItem(`t3code:board-label-filter:${ENVIRONMENT_ID}:${PROJECT_ID}`);
  mockState.cards = cards;
  mockState.liveThreads = options.liveThreads ?? [];
  mockState.archivedThreads = options.archivedThreads ?? [];
  mockState.archivedFetchCalls = [];
  mockState.pendingMovesAtom = Atom.make(options.pendingMoves ?? []);
  mockState.pendingProjectMovesAtom = Atom.make(options.pendingProjectMoves ?? []);
  mockState.createCard.mockClear();
  mockState.updateCard.mockClear();
  mockState.moveCard.mockClear();
  mockState.moveCardToProject.mockClear();
  const registry = AtomRegistry.make();
  registry.set(
    mockState.providerEntriesAtom,
    options.providerEntries ? new Map([[ENVIRONMENT_ID, options.providerEntries]]) : new Map(),
  );
  return {
    registry,
    [Symbol.dispose]: () => registry.dispose(),
  };
}

describe("ProjectBoardPage", () => {
  it("renders cards in list order with pending moves applied", async () => {
    using fixture = setup(
      [
        makeCard("a", "Card A", "todo", 999),
        makeCard("b", "Card B", "todo", 1),
        makeCard("c", "Card C", "doing", 10),
      ],
      {
        pendingMoves: [
          { cardId: cardId("c"), projectId: PROJECT_ID, column: "todo", beforeCardId: cardId("b") },
        ],
      },
    );

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    const todoColumn = screen.getByTestId("project-board-column-todo");
    await expect.element(todoColumn).toBeVisible();
    const titles = Array.from(todoColumn.element().querySelectorAll("h3")).map(
      (node) => node.textContent,
    );
    expect(titles).toEqual(["Card A", "Card C", "Card B"]);

    const doingColumn = screen.getByTestId("project-board-column-doing");
    await expect.element(doingColumn.getByText("No cards")).toBeVisible();
    expect(mockState.archivedFetchCalls.every((ids) => ids.length === 0)).toBe(true);
  });

  it("renders archived linked threads as '<title> (archived)' and deleted ones as unavailable", async () => {
    using fixture = setup(
      [
        makeCard("a", "Card archived", "todo", 1024, { threadId: threadId("thread-archived") }),
        makeCard("b", "Card missing", "todo", 2048, { threadId: threadId("thread-deleted") }),
      ],
      {
        archivedThreads: [
          makeThreadShell("thread-archived", "Old investigation", {
            archivedAt: "2026-01-02T00:00:00.000Z",
          }) as unknown as OrchestrationV2ThreadShell,
        ],
      },
    );

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    await expect
      .element(screen.getByRole("button", { name: "Old investigation (archived)" }))
      .toBeVisible();
    await expect.element(screen.getByText("Thread unavailable")).toBeVisible();
    await expect
      .element(screen.getByTestId("project-board-card-agent-badge"))
      .not.toBeInTheDocument();
    expect(mockState.archivedFetchCalls.some((ids) => ids.includes(ENVIRONMENT_ID))).toBe(true);
  });

  it("renders agent badge with status label, priority edge, label chips, and filters by label", async () => {
    const providerEntries = new Map<string, SidebarProviderEntry>([
      [
        CLAUDE_INSTANCE_ID,
        {
          instanceId: CLAUDE_INSTANCE_ID,
          driverKind: ProviderDriverKind.make("claudeAgent"),
          displayName: "Claude",
          models: [{ slug: "claude-opus-5-5", name: "Opus 5.5", shortName: "Opus 5.5" }],
        } as unknown as SidebarProviderEntry,
      ],
    ]);

    using fixture = setup(
      [
        makeCard("a", "Urgent bug", "todo", 1024, {
          threadId: threadId("thread-live"),
          priority: "high",
          labels: ["Bug", "Frontend"],
        }),
        makeCard("b", "Docs task", "todo", 2048, {
          priority: "low",
          labels: ["Docs"],
        }),
      ],
      {
        liveThreads: [makeThreadShell("thread-live", "Fix crash", { runtimeStatus: "running" })],
        providerEntries,
      },
    );

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    const badge = screen.getByTestId("project-board-card-agent-badge");
    await expect.element(badge).toBeVisible();
    await expect.element(badge.getByText("Claude · Opus 5.5")).toBeVisible();
    await expect.element(badge.getByRole("img", { name: "Running" })).toBeInTheDocument();

    const urgentCard = screen.container.querySelector('[data-card-id="a"]');
    expect(urgentCard?.getAttribute("data-priority")).toBe("high");
    expect(urgentCard?.className).toContain("border-l-destructive");

    await expect.element(screen.getByText("Bug")).toBeVisible();
    await expect.element(screen.getByText("Docs")).toBeVisible();

    await userEvent.click(screen.getByTestId("project-board-label-filter"));
    const bugOption = page.getByRole("menuitemcheckbox", { name: "Bug" });
    await expect.element(bugOption).toBeVisible();
    await userEvent.click(bugOption);

    await expect.element(screen.getByText("Urgent bug")).toBeVisible();
    await expect.element(screen.getByText("Docs task")).not.toBeInTheDocument();
  });

  it("shows unlink warning in edit dialog when moving a linked card to another project", async () => {
    using fixture = setup(
      [makeCard("a", "Linked card", "todo", 1024, { threadId: threadId("thread-live") })],
      {
        liveThreads: [makeThreadShell("thread-live", "Fix crash")],
      },
    );

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    await userEvent.click(screen.getByRole("button", { name: "Card actions for Linked card" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Edit" }));

    const projectInput = page.getByRole("combobox", { name: "Project" });
    await expect.element(projectInput).toBeVisible();
    await userEvent.click(projectInput);
    await userEvent.click(page.getByRole("option", { name: "Other Project" }));

    await expect
      .element(
        page.getByText("The linked thread stays in Demo Project, so this card will be unlinked."),
      )
      .toBeVisible();
    await expect
      .element(page.getByRole("combobox", { name: "Linked thread" }))
      .not.toBeInTheDocument();
  });

  it("calls moveCard with beforeCardId null via the Move to menu", async () => {
    using fixture = setup([
      makeCard("a", "Card A", "todo", 1024),
      makeCard("b", "Card B", "doing", 1024),
    ]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    await userEvent.click(screen.getByRole("button", { name: "Card actions for Card A" }));
    const moveToItem = page.getByRole("menuitem", { name: "Move to" });
    await expect.element(moveToItem).toBeVisible();
    await userEvent.hover(moveToItem);
    const doingOption = page.getByRole("menuitem", { name: "Doing" });
    await expect.element(doingOption).toBeVisible();
    await userEvent.click(doingOption);

    await vi.waitFor(() => {
      expect(mockState.moveCard).toHaveBeenCalledWith({
        environmentId: ENVIRONMENT_ID,
        input: {
          projectId: PROJECT_ID,
          cardId: cardId("a"),
          column: "doing",
          beforeCardId: null,
        },
      });
    });
  });

  it("opens the create dialog on N and closes it on Escape", async () => {
    using fixture = setup([makeCard("a", "Card A", "todo", 1024)]);

    await using _screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    await userEvent.keyboard("n");
    const dialogTitle = page.getByRole("heading", { name: "Add card to To do" });
    await expect.element(dialogTitle).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(dialogTitle).not.toBeInTheDocument();
  });

  it("saves the prompt field via the create dialog", async () => {
    using fixture = setup([makeCard("a", "Card A", "todo", 1024)]);

    await using _screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    await userEvent.keyboard("n");
    await userEvent.type(
      page.getByLabelText("Prompt"),
      "Implement prompt field and ready-to-review state",
    );
    await userEvent.type(page.getByLabelText("Title"), "Ship board phase 4{Enter}");

    await vi.waitFor(() => {
      expect(mockState.createCard).toHaveBeenCalledWith({
        environmentId: ENVIRONMENT_ID,
        input: {
          projectId: PROJECT_ID,
          column: "todo",
          title: "Ship board phase 4",
          notes: null,
          prompt: "Implement prompt field and ready-to-review state",
          threadId: null,
          priority: "none",
          labels: [],
        },
      });
    });
  });

  it("marks idle completed linked cards ready to review, excludes running ones, and calls updateCard on Mark reviewed", async () => {
    using fixture = setup(
      [
        makeCard("ready-card", "Ready card", "doing", 1024, {
          threadId: threadId("thread-ready"),
          threadLinkedAt: "2026-01-01T10:00:00.000Z",
        }),
        makeCard("running-card", "Running card", "doing", 2048, {
          threadId: threadId("thread-running"),
          threadLinkedAt: "2026-01-01T10:00:00.000Z",
        }),
      ],
      {
        liveThreads: [
          makeThreadShell("thread-ready", "Finished work", {
            runtimeStatus: "idle",
            latestRunCompletedAt: "2026-01-01T11:00:00.000Z",
          }),
          makeThreadShell("thread-running", "Active work", {
            runtimeStatus: "running",
            latestRunCompletedAt: "2026-01-01T11:00:00.000Z",
          }),
        ],
      },
    );

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    const readyCardEl = screen.container.querySelector('[data-card-id="ready-card"]');
    const runningCardEl = screen.container.querySelector('[data-card-id="running-card"]');
    expect(readyCardEl?.getAttribute("data-ready")).toBe("true");
    expect(runningCardEl?.getAttribute("data-ready")).toBeNull();
    await expect
      .element(screen.getByRole("button", { name: "Ready card", exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByTestId("project-board-ready-count"))
      .toHaveAttribute("aria-label", "1 ready to review");

    await userEvent.click(screen.getByRole("button", { name: "Card actions for Ready card" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Mark reviewed" }));

    await vi.waitFor(() => {
      expect(mockState.updateCard).toHaveBeenCalledWith({
        environmentId: ENVIRONMENT_ID,
        input: {
          projectId: PROJECT_ID,
          cardId: cardId("ready-card"),
          reviewed: true,
        },
      });
    });
  });
});
