import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type {
  PendingProjectBoardArchiveEdit,
  PendingProjectBoardChecklistEdit,
  PendingProjectBoardMove,
  PendingProjectBoardProjectMove,
} from "@t3tools/client-runtime/state/project-board";
import {
  EnvironmentId,
  ProjectBoardCardId,
  ProjectBoardChecklistItemId,
  ProjectBoardMilestoneId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type ProjectBoardCard,
  type ProjectBoardChecklist,
  type ProjectBoardColumn,
  type ProjectBoardMilestone,
  type ProjectBoardPriority,
  type ProjectBoardProjectSettings,
} from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import type { SidebarProviderEntry } from "~/components/sidebar/SidebarThreadRow";
import { SidebarProvider } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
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
  projectSettings: [] as ReadonlyArray<ProjectBoardProjectSettings>,
  liveThreads: [] as ReadonlyArray<EnvironmentThreadShell>,
  archivedThreads: [] as ReadonlyArray<OrchestrationV2ThreadShell>,
  archivedFetchCalls: [] as Array<ReadonlyArray<EnvironmentId>>,
  pendingMovesAtom: null as unknown as Atom.Writable<ReadonlyArray<PendingProjectBoardMove>>,
  pendingProjectMovesAtom: null as unknown as Atom.Atom<
    ReadonlyArray<PendingProjectBoardProjectMove>
  >,
  pendingChecklistEditsAtom: null as unknown as Atom.Atom<
    ReadonlyArray<PendingProjectBoardChecklistEdit>
  >,
  pendingArchiveEditsAtom: null as unknown as Atom.Atom<
    ReadonlyArray<PendingProjectBoardArchiveEdit>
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
  editChecklist: vi.fn(async (_args: unknown) => ({ _tag: "Success" as const, value: undefined })),
  setArchived: vi.fn(async (_args: unknown) => ({ _tag: "Success" as const, value: undefined })),
  editChecklistToken: null as unknown,
  setArchivedToken: null as unknown,
  createCardToken: null as unknown,
  updateCardToken: null as unknown,
  moveCardToken: null as unknown,
  moveCardToProjectToken: null as unknown,
}));

vi.mock("~/state/entities", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/entities")>();
  return {
    ...actual,
    useProject: () => DEMO_PROJECTS[0],
    useProjects: () => DEMO_PROJECTS,
    useThreadShellsForProjectRefs: () => mockState.liveThreads,
    useServerConfigs: () => [],
  };
});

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
  useEnvironmentQuery: (atom: unknown) => ({
    data:
      atom && typeof atom === "object" && "kind" in atom && atom.kind === "projectSettings"
        ? { projects: mockState.projectSettings }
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
  const updateCard = { permissionAtom: () => allow };
  const moveCard = { permissionAtom: () => allow };
  const moveCardToProject = { permissionAtom: () => allow };
  const editChecklist = { permissionAtom: () => allow };
  const setArchived = { permissionAtom: () => allow };
  mockState.editChecklistToken = editChecklist;
  mockState.setArchivedToken = setArchived;
  mockState.createCardToken = createCard;
  mockState.updateCardToken = updateCard;
  mockState.moveCardToken = moveCard;
  mockState.moveCardToProjectToken = moveCardToProject;
  return {
    projectBoardEnvironment: {
      cards: () => ({ kind: "cards" }),
      projectSettings: () => ({ kind: "projectSettings" }),
      pendingMoves: () => mockState.pendingMovesAtom,
      pendingProjectMoves: () => mockState.pendingProjectMovesAtom,
      pendingChecklistEdits: () => mockState.pendingChecklistEditsAtom,
      pendingArchiveEdits: () => mockState.pendingArchiveEditsAtom,
      editChecklist,
      setArchived,
      createCard,
      updateCard,
      moveCard,
      moveCardToProject,
      linkStartedThread: { permissionAtom: () => allow },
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
      : command === mockState.updateCardToken
        ? mockState.updateCard
        : command === mockState.moveCardToken
          ? mockState.moveCard
          : command === mockState.moveCardToProjectToken
            ? mockState.moveCardToProject
            : command === mockState.editChecklistToken
              ? mockState.editChecklist
              : command === mockState.setArchivedToken
                ? mockState.setArchived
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

// Browser tests load no CSS, so an empty checkbox has no size and the locator calls it hidden.
function clickCheckbox(element: Element) {
  (element as HTMLElement).click();
}

function pasteText(element: Element, text: string) {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  element.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
  );
}

interface ProjectBoardChecklistEditForTest {
  readonly _tag: string;
  readonly items?: ReadonlyArray<{ readonly text: string; readonly done: boolean }>;
}

function makeCard(
  id: string,
  title: string,
  column: ProjectBoardColumn,
  position: number,
  options: {
    readonly refPrefix?: string;
    readonly refNumber?: number;
    readonly notes?: string | null;
    readonly threadId?: ThreadId | null;
    readonly threadLinkedAt?: string | null;
    readonly reviewedAt?: string | null;
    readonly prompt?: string | null;
    readonly priority?: ProjectBoardPriority;
    readonly labels?: ReadonlyArray<string>;
    readonly checklist?: ProjectBoardChecklist;
    readonly milestoneId?: ProjectBoardMilestoneId | null;
    readonly blockedBy?: ReadonlyArray<ProjectBoardCardId>;
    readonly doneAt?: string | null;
    readonly archivedAt?: string | null;
  } = {},
): ProjectBoardCard {
  return {
    id: cardId(id),
    projectId: PROJECT_ID,
    refPrefix: options.refPrefix ?? "DP",
    refNumber: options.refNumber ?? position,
    column,
    position,
    title,
    notes: options.notes ?? null,
    prompt: options.prompt ?? null,
    threadLinkedAt: options.threadLinkedAt ?? null,
    reviewedAt: options.reviewedAt ?? null,
    threadId: options.threadId ?? null,
    priority: options.priority ?? "none",
    labels: options.labels ?? [],
    checklist: options.checklist ?? [],
    milestoneId: options.milestoneId ?? null,
    blockedBy: options.blockedBy ?? [],
    doneAt: options.doneAt ?? null,
    archivedAt: options.archivedAt ?? null,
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
    readonly pendingChecklistEdits?: ReadonlyArray<PendingProjectBoardChecklistEdit>;
    readonly pendingArchiveEdits?: ReadonlyArray<PendingProjectBoardArchiveEdit>;
    readonly liveThreads?: ReadonlyArray<EnvironmentThreadShell>;
    readonly archivedThreads?: ReadonlyArray<OrchestrationV2ThreadShell>;
    readonly providerEntries?: ReadonlyMap<string, SidebarProviderEntry>;
    readonly projectSettings?: ReadonlyArray<ProjectBoardProjectSettings>;
  } = {},
) {
  window.localStorage.removeItem(`t3code:board-label-filter:${ENVIRONMENT_ID}:${PROJECT_ID}`);
  window.localStorage.removeItem(`t3code:board-show-archived:${ENVIRONMENT_ID}:${PROJECT_ID}`);
  window.localStorage.removeItem(`t3code:board-all-projects-last-project:v1:${ENVIRONMENT_ID}`);
  window.localStorage.removeItem("t3code:board-milestone-collapsed:v1");
  mockState.cards = cards;
  mockState.projectSettings = options.projectSettings ?? [];
  mockState.liveThreads = options.liveThreads ?? [];
  mockState.archivedThreads = options.archivedThreads ?? [];
  mockState.archivedFetchCalls = [];
  mockState.pendingMovesAtom = Atom.make(options.pendingMoves ?? []);
  mockState.pendingProjectMovesAtom = Atom.make(options.pendingProjectMoves ?? []);
  mockState.pendingChecklistEditsAtom = Atom.make(options.pendingChecklistEdits ?? []);
  mockState.pendingArchiveEditsAtom = Atom.make(options.pendingArchiveEdits ?? []);
  mockState.editChecklist.mockClear();
  mockState.setArchived.mockClear();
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
        makeCard("c", "Card C", "building", 10),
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

    const doingColumn = screen.getByTestId("project-board-column-building");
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
      makeCard("b", "Card B", "building", 1024),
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
    const doingOption = page.getByRole("menuitem", { name: "Building" });
    await expect.element(doingOption).toBeVisible();
    await userEvent.click(doingOption);

    await vi.waitFor(() => {
      expect(mockState.moveCard).toHaveBeenCalledWith({
        environmentId: ENVIRONMENT_ID,
        input: {
          projectId: PROJECT_ID,
          cardId: cardId("a"),
          column: "building",
          beforeCardId: null,
        },
      });
    });
  });

  it("animates a cross-column move once: a single slide, no exit ghost or enter fade", async () => {
    using fixture = setup([
      makeCard("a", "Card A", "todo", 1024),
      makeCard("b", "Card B", "building", 1024),
      makeCard("c", "Card C", "todo", 2048),
    ]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );
    await expect.element(screen.getByText("Card A")).toBeVisible();
    for (const animation of document.getAnimations()) animation.finish();

    const move: PendingProjectBoardMove = {
      cardId: cardId("a"),
      projectId: PROJECT_ID,
      column: "building",
      beforeCardId: null,
    };
    const doingColumn = screen.getByTestId("project-board-column-building");
    const movedCard = () => doingColumn.element().querySelector<HTMLElement>('[data-card-id="a"]');
    const cardAnimations = () =>
      (movedCard()?.getAnimations() ?? []).filter(
        (animation) => !(animation instanceof CSSTransition),
      );

    fixture.registry.set(mockState.pendingMovesAtom, [move]);
    await vi.waitFor(() => expect(movedCard()).not.toBeNull());
    expect(cardAnimations()).toHaveLength(1);
    expect(cardAnimations()[0]).not.toBeInstanceOf(CSSAnimation);

    // A later re-render (here another card's move) must not start a second slide for Card A.
    const firstSlide = cardAnimations()[0];
    fixture.registry.set(mockState.pendingMovesAtom, [
      { ...move },
      { cardId: cardId("c"), projectId: PROJECT_ID, column: "done", beforeCardId: null },
    ]);
    await expect
      .element(screen.getByTestId("project-board-column-done").getByText("Card C"))
      .toBeVisible();
    expect(cardAnimations()).toEqual([firstSlide]);
    expect(
      screen
        .getByTestId("project-board-column-todo")
        .element()
        .querySelector('[data-testid="project-board-card-exiting"]'),
    ).toBeNull();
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
          checklist: [],
          milestoneId: null,
        },
      });
    });
  });

  it("marks idle completed linked cards ready to review, excludes running ones, and calls updateCard on Mark reviewed", async () => {
    using fixture = setup(
      [
        makeCard("ready-card", "Ready card", "building", 1024, {
          threadId: threadId("thread-ready"),
          threadLinkedAt: "2026-01-01T10:00:00.000Z",
        }),
        makeCard("running-card", "Running card", "building", 2048, {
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

  it("shows checklist progress with pending ticks, and ticks and pastes items from the dialog", async () => {
    const item = ProjectBoardChecklistItemId.make;
    using fixture = setup(
      [
        makeCard("a", "Ship checklists", "todo", 1, {
          checklist: [
            { id: item("one"), text: "Write the contract", done: true },
            { id: item("two"), text: "Build the editor", done: false },
            { id: item("three"), text: "Translate", done: false },
          ],
        }),
      ],
      {
        pendingChecklistEdits: [
          {
            cardId: cardId("a"),
            projectId: PROJECT_ID,
            edit: { _tag: "update", itemId: item("two"), done: true },
          },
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

    const progress = screen.getByTestId("project-board-card-checklist-progress");
    await expect.element(progress).toHaveTextContent("2/3");
    await expect.element(progress).toHaveAccessibleName("2 of 3 checklist items done");

    await screen.getByRole("button", { name: "Card actions for Ship checklists" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByTestId("project-board-checklist-count"))
      .toHaveTextContent("2/3");

    clickCheckbox(dialog.getByRole("checkbox", { name: "Mark Translate done" }).element());
    expect(mockState.editChecklist).toHaveBeenCalledWith({
      environmentId: ENVIRONMENT_ID,
      input: {
        projectId: PROJECT_ID,
        cardId: cardId("a"),
        edit: { _tag: "update", itemId: item("three"), done: true },
      },
    });

    const addInput = dialog.getByTestId("project-board-checklist-add");
    pasteText(addInput.element(), "- [ ] Review the diff\n- [x] Run the tests\nnot an item");
    const added = mockState.editChecklist.mock.calls.at(-1)?.[0] as {
      readonly input: { readonly edit: ProjectBoardChecklistEditForTest };
    };
    expect(added.input.edit._tag).toBe("add");
    expect(added.input.edit.items?.map(({ text, done }) => ({ text, done }))).toEqual([
      { text: "Review the diff", done: false },
      { text: "Run the tests", done: true },
    ]);
    await expect.element(addInput).toHaveValue("");
    expect(mockState.updateCard).not.toHaveBeenCalled();
  });

  it("creates a card with the checklist typed into the create dialog", async () => {
    using fixture = setup([makeCard("a", "Existing", "todo", 1)]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    await screen.getByRole("button", { name: "Add card to To do" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabelText("Title").fill("Plan release");
    const addInput = dialog.getByTestId("project-board-checklist-add");
    await addInput.fill("Draft notes");
    await userEvent.keyboard("{Enter}");
    await addInput.fill("- [x] Tag the build");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(dialog.getByTestId("project-board-checklist-count"))
      .toHaveTextContent("1/2");
    clickCheckbox(dialog.getByRole("checkbox", { name: "Mark Draft notes done" }).element());
    await userEvent.type(dialog.getByLabelText("Title"), "{Enter}");

    await vi.waitFor(() => {
      expect(mockState.createCard).toHaveBeenCalled();
    });
    expect(mockState.editChecklist).not.toHaveBeenCalled();
    expect(mockState.createCard).toHaveBeenCalledWith({
      environmentId: ENVIRONMENT_ID,
      input: expect.objectContaining({
        title: "Plan release",
        checklist: [
          { text: "Draft notes", done: true },
          { text: "Tag the build", done: true },
        ],
      }),
    });
  });

  it("quick adds a card with inline #label and !priority syntax and keeps focus", async () => {
    using fixture = setup([makeCard("a", "Existing", "todo", 1)]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    const quickAdd = screen.getByTestId("project-board-quick-add-building");
    await userEvent.click(quickAdd);
    await userEvent.type(quickAdd, "Ship search #ui !high #board{Enter}");

    await vi.waitFor(() => {
      expect(mockState.createCard).toHaveBeenCalledWith({
        environmentId: ENVIRONMENT_ID,
        input: {
          projectId: PROJECT_ID,
          column: "building",
          title: "Ship search",
          priority: "high",
          labels: ["ui", "board"],
        },
      });
    });
    await expect.element(quickAdd).toHaveValue("");
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(quickAdd.element());
    });
    expect(
      window.localStorage.getItem(`t3code:board-all-projects-last-project:v1:${ENVIRONMENT_ID}`),
    ).toBe(JSON.stringify(PROJECT_ID));
  });

  it("focuses search with /, filters and highlights matches, and clears empty search state", async () => {
    using fixture = setup([
      makeCard("a", "Fix OAuth login", "todo", 1, {
        notes: "Check **token** refresh",
        labels: ["Auth"],
        checklist: [
          { id: ProjectBoardChecklistItemId.make("c1"), text: "Verify PKCE", done: false },
        ],
      }),
      makeCard("b", "Polish sidebar", "building", 1),
    ]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    await userEvent.keyboard("/");
    const searchInput = screen.getByTestId("project-board-search-input");
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(searchInput.element());
    });

    await userEvent.type(searchInput, "PKCE");
    await expect.element(screen.getByText("Fix OAuth login")).toBeVisible();
    await expect.element(screen.getByText("Polish sidebar")).not.toBeInTheDocument();
    await expect
      .element(screen.getByTestId("project-board-card-checklist-match"))
      .toHaveTextContent("Checklist: Verify PKCE");
    expect(screen.container.querySelectorAll("mark").length).toBeGreaterThan(0);

    await searchInput.fill("no-match-xyz");
    const emptySearch = screen.getByTestId("project-board-search-empty");
    await expect.element(emptySearch).toBeVisible();
    await emptySearch.getByRole("button", { name: "Clear search" }).click();
    await expect.element(screen.getByText("Polish sidebar")).toBeVisible();
  });

  it("renders stripped markdown with code chips on cards and markdown preview in the edit dialog", async () => {
    using fixture = setup([
      makeCard("a", "Docs card", "todo", 1, {
        notes: "# Heading\n\n- First item\n- Second item\n\n```ts\nconst ok = true;\n```",
      }),
    ]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    const preview = screen.getByTestId("project-board-card-notes");
    await expect.element(preview).toHaveTextContent("Heading First item Second item code");
    expect(preview.element().textContent).not.toContain("const ok");
    await expect
      .element(preview.getByTestId("project-board-card-notes-code"))
      .toHaveTextContent("code");

    await screen.getByRole("button", { name: "Card actions for Docs card" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByTestId("project-board-notes-preview-tab").click();

    const mdPreview = dialog.getByTestId("project-board-notes-preview");
    await expect.element(mdPreview).toBeVisible();
    await vi.waitFor(() => {
      expect(mdPreview.element().querySelectorAll("li").length).toBeGreaterThanOrEqual(2);
      expect(mdPreview.element().textContent).toContain("const ok = true;");
    });
  });

  it("toggles archived cards, restores an archived card, and confirms archive all done", async () => {
    const recentDoneIso = "2099-01-01T00:00:00.000Z";
    using fixture = setup([
      makeCard("active-done", "Recent done", "done", 1, { doneAt: recentDoneIso }),
      makeCard("archived-done", "Old done", "done", 2, {
        doneAt: "2025-01-01T00:00:00.000Z",
        archivedAt: "2025-01-02T00:00:00.000Z",
      }),
    ]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    await expect.element(screen.getByText("Recent done")).toBeVisible();
    await expect.element(screen.getByText("Old done")).not.toBeInTheDocument();
    await expect
      .element(screen.getByTestId("project-board-column-count-done"))
      .toHaveTextContent("1");

    await screen.getByTestId("project-board-toggle-archived").click();
    await expect.element(screen.getByText("Old done")).toBeVisible();
    await expect.element(screen.getByTestId("project-board-card-archived-badge")).toBeVisible();

    await screen.getByRole("button", { name: "Restore card Old done" }).click();
    await vi.waitFor(() => {
      expect(mockState.setArchived).toHaveBeenCalledWith({
        environmentId: ENVIRONMENT_ID,
        input: { projectId: PROJECT_ID, cardId: cardId("archived-done"), archived: false },
      });
    });

    mockState.setArchived.mockClear();
    await screen.getByTestId("project-board-done-actions").click();
    await page.getByRole("menuitem", { name: "Archive all done" }).click();
    const alertDialog = page.getByRole("alertdialog");
    await expect.element(alertDialog.getByText("Archive 1 card?")).toBeVisible();
    // Browser tests load no CSS, so the unstyled AlertDialog backdrop intercepts pointer hit-testing.
    (alertDialog.getByRole("button", { name: "Archive" }).element() as HTMLElement).click();

    await vi.waitFor(() => {
      expect(mockState.setArchived).toHaveBeenCalledWith({
        environmentId: ENVIRONMENT_ID,
        input: { projectId: PROJECT_ID, cardId: cardId("active-done"), archived: true },
      });
    });
  });

  it("copies the visible board as Markdown to the clipboard", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    using fixture = setup([
      makeCard("a", "Fix login", "todo", 1, { priority: "high", labels: ["bug"] }),
      makeCard("b", "Shipped", "done", 1, { doneAt: "2099-01-01T00:00:00.000Z" }),
    ]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    await screen.getByTestId("project-board-copy-markdown").click();
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        "## To do\n- [ ] DP-1 Fix login (high, #bug)\n\n## Building\n_No cards_\n\n## Review\n_No cards_\n\n## Done\n- [x] DP-1 Shipped",
      );
    });
    writeText.mockRestore();
  });

  it("moves focus between cards with arrow keys and opens edit dialog on Enter", async () => {
    using fixture = setup([
      makeCard("a", "First todo", "todo", 1),
      makeCard("b", "Second todo", "todo", 2),
      makeCard("c", "First doing", "building", 1),
    ]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    const cardA = screen.container.querySelector<HTMLElement>('[data-card-id="a"]')!;
    const cardB = screen.container.querySelector<HTMLElement>('[data-card-id="b"]')!;
    const cardC = screen.container.querySelector<HTMLElement>('[data-card-id="c"]')!;

    cardA.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(cardB);

    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(cardC);

    await userEvent.keyboard("{Enter}");
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByLabelText("Title")).toHaveValue("First doing");
  });

  it("opens the edit dialog when clicking a card on the project board", async () => {
    using fixture = setup([makeCard("a", "Clickable card", "todo", 1)]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    await screen.getByText("Clickable card").click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByLabelText("Title")).toHaveValue("Clickable card");
  });

  it("shows card refs on cards and in the edit dialog header", async () => {
    using fixture = setup([
      makeCard("a", "Build login", "todo", 1, { refPrefix: "T3", refNumber: 12 }),
    ]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    const cardRef = screen.getByTestId("project-board-card-ref");
    await expect.element(cardRef).toHaveTextContent("T3-12");

    await screen.getByText("Build login").click();
    const dialogRef = page.getByTestId("project-board-card-dialog-ref");
    await expect.element(dialogRef).toHaveTextContent("T3-12");
  });

  it("groups Todo cards under collapsible milestone headers and shows milestone chips in other columns", async () => {
    const m1: ProjectBoardMilestone = {
      id: ProjectBoardMilestoneId.make("m-1"),
      projectId: PROJECT_ID,
      name: "v1.2",
      position: 1024,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const mEmpty: ProjectBoardMilestone = {
      id: ProjectBoardMilestoneId.make("m-2"),
      projectId: PROJECT_ID,
      name: "v1.3",
      position: 2048,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    using fixture = setup(
      [
        makeCard("a", "Milestone todo", "todo", 1, { milestoneId: m1.id }),
        makeCard("b", "Ungrouped todo", "todo", 2),
        makeCard("c", "Active feature", "building", 1, { milestoneId: m1.id }),
      ],
      {
        projectSettings: [{ projectId: PROJECT_ID, cardPrefix: "T3", milestones: [m1, mEmpty] }],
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

    const m1Header = screen.container.querySelector<HTMLButtonElement>(
      `[data-testid="project-board-milestone-header"][data-milestone-id="${m1.id}"]`,
    )!;
    const mEmptyHeader = screen.container.querySelector<HTMLButtonElement>(
      `[data-testid="project-board-milestone-header"][data-milestone-id="${mEmpty.id}"]`,
    )!;
    const noneHeader = screen.container.querySelector<HTMLButtonElement>(
      `[data-testid="project-board-milestone-header"][data-milestone-id="none"]`,
    )!;
    expect(m1Header.textContent).toContain("v1.2 · 1");
    expect(mEmptyHeader.textContent).toContain("v1.3 · 0");
    expect(noneHeader.textContent).toContain("No milestone · 1");
    await expect.element(screen.getByText("Milestone todo")).toBeVisible();

    // Start all button is rendered disabled
    const startAllButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="project-board-milestone-start-all"]',
    )!;
    expect(startAllButton.disabled).toBe(true);

    // Building card displays milestone chip
    await expect
      .element(screen.getByTestId("project-board-card-milestone-chip"))
      .toHaveTextContent("v1.2");

    // Collapsing v1.2 hides its card and persists to localStorage
    m1Header.click();
    await expect.element(screen.getByText("Milestone todo")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("t3code:board-milestone-collapsed:v1")).toContain("m-1");
  });

  it("shows blocked badge and prevents moving a blocked card into Building with a toast", async () => {
    const toastSpy = vi.spyOn(toastManager, "add");
    using fixture = setup([
      makeCard("blocker", "Auth backend", "building", 1, { refPrefix: "T3", refNumber: 45 }),
      makeCard("blocked", "Login UI", "todo", 1, {
        refPrefix: "T3",
        refNumber: 12,
        blockedBy: [cardId("blocker")],
      }),
    ]);

    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarProvider>
          <ProjectBoardPage environmentId={ENVIRONMENT_ID} projectId={PROJECT_ID} />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: `/board/${ENVIRONMENT_ID}/${PROJECT_ID}` },
    );

    await expect
      .element(screen.getByTestId("project-board-card-blocked-badge"))
      .toHaveTextContent("Blocked by T3-45 · Building");

    // Trigger Move to -> Building via the card's quick Move menu
    const moveTrigger = screen.getByRole("button", { name: "Move card Login UI" });
    await moveTrigger.click();
    const buildingOption = page.getByRole("menuitem", { name: "Building" });
    await buildingOption.click();

    expect(mockState.moveCard).not.toHaveBeenCalled();
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "T3-12 is blocked by T3-45 (Building)",
      }),
    );
    const blockedArticle = screen.container.querySelector<HTMLElement>('[data-card-id="blocked"]')!;
    expect(blockedArticle.dataset.shaking).toBe("true");
    toastSpy.mockRestore();
  });
});
