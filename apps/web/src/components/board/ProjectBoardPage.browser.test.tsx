import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { PendingProjectBoardMove } from "@t3tools/client-runtime/state/project-board";
import {
  EnvironmentId,
  ProjectBoardCardId,
  ProjectId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type ProjectBoardCard,
  type ProjectBoardColumn,
} from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { SidebarProvider } from "~/components/ui/sidebar";
import { render } from "../../../test/render";
import { ProjectBoardPage } from "./ProjectBoardPage";

const ENVIRONMENT_ID = EnvironmentId.make("env-1");
const PROJECT_ID = ProjectId.make("proj-1");
const cardId = ProjectBoardCardId.make;
const threadId = ThreadId.make;

const mockState = vi.hoisted(() => ({
  cards: [] as ReadonlyArray<ProjectBoardCard>,
  liveThreads: [] as ReadonlyArray<EnvironmentThreadShell>,
  archivedThreads: [] as ReadonlyArray<OrchestrationV2ThreadShell>,
  archivedFetchCalls: [] as Array<ReadonlyArray<EnvironmentId>>,
  pendingMovesAtom: null as unknown as Atom.Atom<ReadonlyArray<PendingProjectBoardMove>>,
  moveCard: vi.fn(async (_args: unknown) => ({ _tag: "Success" as const, value: undefined })),
  moveCardToken: null as unknown,
}));

vi.mock("~/state/entities", () => ({
  useProject: () => ({
    id: ProjectId.make("proj-1"),
    environmentId: EnvironmentId.make("env-1"),
    title: "Demo Project",
    workspaceRoot: "/tmp/demo",
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }),
  useThreadShellsForProjectRefs: () => mockState.liveThreads,
}));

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
  const moveCard = { permissionAtom: () => allow };
  mockState.moveCardToken = moveCard;
  return {
    projectBoardEnvironment: {
      cards: () => ({}),
      pendingMoves: () => mockState.pendingMovesAtom,
      createCard: { permissionAtom: () => allow },
      updateCard: { permissionAtom: () => allow },
      moveCard,
      deleteCard: { permissionAtom: () => allow },
    },
  };
});

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === mockState.moveCardToken
      ? mockState.moveCard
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
  linkedThreadId: ThreadId | null = null,
): ProjectBoardCard {
  return {
    id: cardId(id),
    projectId: PROJECT_ID,
    column,
    position,
    title,
    notes: null,
    threadId: linkedThreadId,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeThreadShell(
  id: string,
  title: string,
  archivedAt: string | null = null,
): OrchestrationV2ThreadShell {
  return {
    id: threadId(id),
    projectId: PROJECT_ID,
    title,
    archivedAt,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } as unknown as OrchestrationV2ThreadShell;
}

function setup(
  cards: ReadonlyArray<ProjectBoardCard>,
  options: {
    readonly pendingMoves?: ReadonlyArray<PendingProjectBoardMove>;
    readonly liveThreads?: ReadonlyArray<EnvironmentThreadShell>;
    readonly archivedThreads?: ReadonlyArray<OrchestrationV2ThreadShell>;
  } = {},
) {
  mockState.cards = cards;
  mockState.liveThreads = options.liveThreads ?? [];
  mockState.archivedThreads = options.archivedThreads ?? [];
  mockState.archivedFetchCalls = [];
  mockState.pendingMovesAtom = Atom.make(options.pendingMoves ?? []);
  mockState.moveCard.mockClear();
  const registry = AtomRegistry.make();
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
        pendingMoves: [{ cardId: cardId("c"), column: "todo", beforeCardId: cardId("b") }],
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
        makeCard("a", "Card archived", "todo", 1024, threadId("thread-archived")),
        makeCard("b", "Card missing", "todo", 2048, threadId("thread-deleted")),
      ],
      {
        archivedThreads: [
          makeThreadShell("thread-archived", "Old investigation", "2026-01-02T00:00:00.000Z"),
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
    expect(mockState.archivedFetchCalls.some((ids) => ids.includes(ENVIRONMENT_ID))).toBe(true);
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
});
