import {
  EnvironmentId,
  ProjectBoardCardId,
  ProjectId,
  type ProjectBoardCard,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { SidebarProvider } from "~/components/ui/sidebar";
import { render } from "../../../test/render";
import { BoardPage } from "./BoardPage";

const ENVIRONMENT_ID = EnvironmentId.make("env-1");
const ALPHA = ProjectId.make("alpha");
const BETA = ProjectId.make("beta");

const mocks = vi.hoisted(() => {
  const command = () => vi.fn(async (_args: unknown): Promise<unknown> => ({ _tag: "Success" }));
  return {
    cards: [] as ReadonlyArray<unknown>,
    createCard: command(),
    updateCard: command(),
    moveCard: command(),
    deleteCard: command(),
    confirm: vi.fn(async () => true),
  };
});

vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  useProjects: () =>
    [ALPHA, BETA].map((id) => ({
      id,
      environmentId: ENVIRONMENT_ID,
      title: id === ALPHA ? "Alpha" : "Beta",
      workspaceRoot: `/tmp/${id}`,
      scripts: [],
    })),
}));

vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({ data: { cards: mocks.cards }, error: null, refresh: () => {} }),
}));

vi.mock("~/state/projectBoard", async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  const noMoves = Atom.make([]);
  const command = (run: unknown) => ({ run, permissionAtom: () => allowed });
  return {
    projectBoardEnvironment: {
      cards: () => null,
      pendingMoves: () => noMoves,
      createCard: command(mocks.createCard),
      updateCard: command(mocks.updateCard),
      moveCard: command(mocks.moveCard),
      deleteCard: command(mocks.deleteCard),
    },
  };
});

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: { run: unknown }) => command.run,
}));

vi.mock("~/localApi", async (original) => ({
  ...(await original<typeof import("~/localApi")>()),
  readLocalApi: () => ({ dialogs: { confirm: mocks.confirm } }),
}));

function card(id: string, overrides: Partial<ProjectBoardCard> = {}): ProjectBoardCard {
  return {
    id: ProjectBoardCardId.make(id),
    projectId: ALPHA,
    ref: id.toUpperCase(),
    column: "todo",
    title: `Title of ${id}`,
    notes: "",
    priority: "none",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

async function renderBoard(projectId: string | null, cards: ReadonlyArray<ProjectBoardCard>) {
  vi.clearAllMocks();
  window.localStorage.clear();
  mocks.cards = cards;
  return await render(
    <SidebarProvider>
      <BoardPage environmentId={ENVIRONMENT_ID} projectId={projectId} />
    </SidebarProvider>,
    { router: "/board/env-1" },
  );
}

const createdInputs = () =>
  mocks.createCard.mock.calls.map(([args]) => (args as { input: unknown }).input);

describe("BoardPage", () => {
  it("adds cards in a row with Enter and saves what is left on Escape", async () => {
    await using screen = await renderBoard(ALPHA, []);
    await userEvent.click(screen.getByTestId("board-add-review"));
    await userEvent.keyboard("First{Enter}Second{Shift>}{Enter}{/Shift}line{Enter}");
    await expect.element(screen.getByTestId("board-add-input")).toHaveValue("");
    await userEvent.keyboard("Third{Escape}");

    await expect.element(screen.getByTestId("board-add-input")).not.toBeInTheDocument();
    expect(createdInputs()).toEqual([
      { projectId: ALPHA, column: "review", title: "First" },
      { projectId: ALPHA, column: "review", title: "Second\nline" },
      { projectId: ALPHA, column: "review", title: "Third" },
    ]);
  });

  it("saves typed text when clicking away or leaving, and nothing for an empty box", async () => {
    await using screen = await renderBoard(ALPHA, []);
    await userEvent.click(screen.getByTestId("board-add-todo"));
    await userEvent.keyboard("Clicked away");
    await userEvent.click(screen.getByRole("searchbox"));
    await expect.element(screen.getByTestId("board-add-input")).not.toBeInTheDocument();
    expect(createdInputs()).toHaveLength(1);

    await userEvent.click(screen.getByTestId("board-add-todo"));
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByTestId("board-add-input")).not.toBeInTheDocument();
    expect(createdInputs()).toHaveLength(1);

    await userEvent.click(screen.getByTestId("board-add-todo"));
    await userEvent.keyboard("Left the page");
    await screen.unmount();
    expect(createdInputs().slice(1)).toEqual([
      { projectId: ALPHA, column: "todo", title: "Left the page" },
    ]);
  });

  it("puts the text back when a card could not be added", async () => {
    await using screen = await renderBoard(ALPHA, []);
    const { AsyncResult } = await import("effect/reactivity");
    const Cause = await import("effect/Cause");
    mocks.createCard.mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("offline"))));
    await userEvent.click(screen.getByTestId("board-add-todo"));
    await userEvent.keyboard("Keep me{Enter}");
    await expect.element(screen.getByTestId("board-add-input")).toHaveValue("Keep me");
  });

  it("picks the project of a new card on the All projects board and remembers it", async () => {
    await using screen = await renderBoard(null, []);
    await userEvent.click(screen.getByTestId("board-add-todo"));
    await userEvent.keyboard("For beta");
    await userEvent.click(screen.getByRole("combobox", { name: "Project", exact: true }));
    await userEvent.click(page.getByRole("option", { name: "Beta" }));
    await expect.element(screen.getByTestId("board-add-input")).toHaveFocus();
    await userEvent.keyboard("{Enter}{Escape}");
    await userEvent.click(screen.getByTestId("board-add-done"));
    await userEvent.keyboard("Beta again{Enter}");
    expect(createdInputs()).toEqual([
      { projectId: BETA, column: "todo", title: "For beta" },
      { projectId: BETA, column: "done", title: "Beta again" },
    ]);
  });

  it("shows only the project's cards, and project icons only on All projects", async () => {
    const cards = [card("a-1", { priority: "high" }), card("b-1", { projectId: BETA })];
    await using screen = await renderBoard(ALPHA, cards);
    await expect.element(screen.getByTestId("board-card")).toHaveTextContent("Title of a-1A-1");
    await expect.element(screen.getByRole("img", { name: "High" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Alpha" }).elements()).toHaveLength(0);

    await screen.rerender(
      <SidebarProvider>
        <BoardPage environmentId={ENVIRONMENT_ID} projectId={null} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByRole("img", { name: "Beta" })).toBeInTheDocument();
    expect(screen.getByTestId("board-card").elements()).toHaveLength(2);
  });

  it("filters cards by title, notes and card ID, and switches projects", async () => {
    await using screen = await renderBoard(null, [
      card("a-1", { notes: "sidebar flicker" }),
      card("a-2"),
    ]);
    const search = screen.getByRole("searchbox");
    for (const [text, count] of [
      ["FLICKER", 1],
      ["a-2", 1],
      ["title", 2],
      ["nothing", 0],
    ] as const) {
      await userEvent.fill(search, text);
      await vi.waitFor(() =>
        expect(screen.getByTestId("board-card").elements()).toHaveLength(count),
      );
    }

    await userEvent.click(screen.getByTestId("board-project-switcher"));
    await userEvent.click(page.getByRole("option", { name: "Beta" }));
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe("/board/env-1/beta"),
    );
  });

  it("autosaves the card dialog, copies the notes and deletes the card", async () => {
    await using screen = await renderBoard(ALPHA, [card("a-1")]);
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await userEvent.click(screen.getByTestId("board-card"));
    const dialog = page.getByTestId("board-card-dialog");
    await userEvent.fill(dialog.getByRole("textbox", { name: "Notes" }), "Fix the flicker");
    await vi.waitFor(() =>
      expect(mocks.updateCard).toHaveBeenCalledExactlyOnceWith({
        environmentId: ENVIRONMENT_ID,
        input: { cardId: "a-1", notes: "Fix the flicker" },
      }),
    );
    await userEvent.click(dialog.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("Fix the flicker");
    writeText.mockRestore();

    await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
    await expect.element(dialog).not.toBeInTheDocument();
    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(mocks.deleteCard).toHaveBeenCalledWith({
      environmentId: ENVIRONMENT_ID,
      input: { cardId: "a-1" },
    });
  });

  it("keeps the last edit when the dialog closes at once, and stays open if saving fails", async () => {
    await using screen = await renderBoard(ALPHA, [card("a-1")]);
    const { AsyncResult } = await import("effect/reactivity");
    const Cause = await import("effect/Cause");
    const failure = AsyncResult.failure(Cause.fail(new Error("offline")));
    mocks.updateCard.mockResolvedValueOnce(failure);
    await userEvent.click(screen.getByTestId("board-card"));
    const dialog = page.getByTestId("board-card-dialog");
    await userEvent.fill(dialog.getByRole("textbox", { name: "Title" }), "Renamed");
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(mocks.updateCard).toHaveBeenCalledOnce());
    await expect.element(dialog).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    expect(mocks.updateCard).toHaveBeenLastCalledWith({
      environmentId: ENVIRONMENT_ID,
      input: { cardId: "a-1", title: "Renamed" },
    });
  });
});
