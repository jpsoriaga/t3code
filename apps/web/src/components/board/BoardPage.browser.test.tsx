import {
  ChatAttachmentId,
  EnvironmentId,
  ProjectBoardCardId,
  ProjectId,
  type ProjectBoardCard,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { SidebarProvider } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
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
    addPicture: command(),
    removePicture: command(),
    uploadPicture: vi.fn(),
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
      addPicture: command(mocks.addPicture),
      removePicture: command(mocks.removePicture),
    },
  };
});

vi.mock("./boardPictures", async (original) => ({
  ...(await original<typeof import("./boardPictures")>()),
  uploadBoardPicture: mocks.uploadPicture,
}));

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
    pictures: [],
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

async function renderBoard(cards: ReadonlyArray<ProjectBoardCard>) {
  vi.clearAllMocks();
  window.localStorage.clear();
  mocks.cards = cards;
  return await render(
    <SidebarProvider>
      <BoardPage environmentId={ENVIRONMENT_ID} />
    </SidebarProvider>,
    { router: "/board/env-1" },
  );
}

const PICTURE = {
  type: "image" as const,
  id: ChatAttachmentId.make("board-a-1-00000000-0000-4000-8000-000000000001"),
  name: "shot.png",
  mimeType: "image/png",
  sizeBytes: 6,
};

const toast = vi.spyOn(toastManager, "add");

const createdInputs = () =>
  mocks.createCard.mock.calls.map(([args]) => (args as { input: unknown }).input);

describe("BoardPage", () => {
  it("adds cards in a row with Enter and saves what is left on Escape", async () => {
    await using screen = await renderBoard([]);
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
    await using screen = await renderBoard([]);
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
    await using screen = await renderBoard([]);
    const { AsyncResult } = await import("effect/reactivity");
    const Cause = await import("effect/Cause");
    mocks.createCard.mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("offline"))));
    await userEvent.click(screen.getByTestId("board-add-todo"));
    await userEvent.keyboard("Keep me{Enter}");
    await expect.element(screen.getByTestId("board-add-input")).toHaveValue("Keep me");
  });

  it("picks the project of a new card and remembers it", async () => {
    await using screen = await renderBoard([]);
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

  it("names each card's project, also a removed one, and counts its pictures", async () => {
    await using screen = await renderBoard([
      card("a-1", { priority: "high", pictures: [PICTURE] }),
      card("x-1", { projectId: ProjectId.make("gone") }),
    ]);
    const cards = screen.getByTestId("board-card");
    await expect.element(cards.nth(0).getByText("Alpha", { exact: true })).toBeInTheDocument();
    await expect.element(cards.nth(0).getByRole("img", { name: "High" })).toBeInTheDocument();
    await expect
      .element(cards.nth(0).getByRole("img", { name: "Pictures: 1" }))
      .toBeInTheDocument();
    await expect.element(cards.nth(1)).toHaveTextContent("Removed projectTitle of x-1X-1");
  });

  it("filters by a project with cards, which new cards then go to", async () => {
    await using screen = await renderBoard([card("a-1"), card("b-1", { projectId: BETA })]);
    const cards = screen.getByTestId("board-card");
    const filters = screen.getByRole("group", { name: "Filter by project" });
    const beta = filters.getByRole("button", { name: "Beta" });
    await userEvent.click(beta);
    await expect.element(cards.getByText("Title of b-1")).toBeInTheDocument();
    expect(cards.elements()).toHaveLength(1);
    await userEvent.click(screen.getByTestId("board-add-todo"));
    await userEvent.keyboard("For beta{Enter}{Escape}");
    expect(createdInputs()).toEqual([{ projectId: BETA, column: "todo", title: "For beta" }]);

    await userEvent.click(beta);
    await vi.waitFor(() => expect(cards.elements()).toHaveLength(2));

    // Adding for another project than the filter's must not hide the new card.
    await userEvent.click(beta);
    await userEvent.click(screen.getByTestId("board-add-todo"));
    await userEvent.click(screen.getByRole("combobox", { name: "Project", exact: true }));
    await userEvent.click(page.getByRole("option", { name: "Alpha" }));
    await vi.waitFor(() => expect(cards.elements()).toHaveLength(2));
  });

  it("offers no filter for projects without cards", async () => {
    await using screen = await renderBoard([card("a-1")]);
    await expect.element(screen.getByRole("button", { name: "Alpha" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Beta" }).elements()).toHaveLength(0);
  });

  it("searches cards by title, notes and card ID", async () => {
    await using screen = await renderBoard([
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
  });

  it("autosaves the card dialog, copies the notes and deletes the card", async () => {
    await using screen = await renderBoard([card("a-1")]);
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
    await using screen = await renderBoard([card("a-1")]);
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

  it("adds pasted, dropped and picked pictures in order, and says why one is refused", async () => {
    await using screen = await renderBoard([card("a-1")]);
    mocks.uploadPicture.mockImplementation(async (_environmentId: unknown, file: File) => ({
      ...PICTURE,
      name: file.name,
    }));
    await userEvent.click(screen.getByTestId("board-card"));
    const dialog = page.getByTestId("board-card-dialog");
    const transfer = (...files: File[]) => {
      const data = new DataTransfer();
      for (const file of files) data.items.add(file);
      return data;
    };
    const png = (name: string) => new File(["pixels"], name, { type: "image/png" });
    const bubbles = { bubbles: true, cancelable: true };
    const notes = dialog.getByRole("textbox", { name: "Notes" });
    notes
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { ...bubbles, clipboardData: transfer(png("pasted.png")) }),
      );
    dialog.element().dispatchEvent(
      new DragEvent("drop", {
        ...bubbles,
        dataTransfer: transfer(
          png("dropped.png"),
          new File(["%PDF"], "plan.pdf", { type: "application/pdf" }),
          new File([new Uint8Array(10 * 1024 * 1024 + 1)], "huge.png", { type: "image/png" }),
        ),
      }),
    );
    await vi.waitFor(() =>
      expect(
        mocks.addPicture.mock.calls.map(
          ([args]) => (args as { input: { picture: { name: string } } }).input.picture.name,
        ),
      ).toEqual(["pasted.png", "dropped.png"]),
    );
    expect(toast.mock.calls.map(([options]) => options.description)).toEqual([
      "'plan.pdf' is not a PNG, JPEG, WebP or GIF picture.",
      "'huge.png' exceeds the 10 MB attachment limit.",
    ]);
  });

  it("keeps typed notes when an upload fails, and removes a picture after asking", async () => {
    await using screen = await renderBoard([card("a-1", { pictures: [PICTURE] })]);
    mocks.uploadPicture.mockRejectedValueOnce(new Error("Upload timed out"));
    await userEvent.click(screen.getByTestId("board-card"));
    const dialog = page.getByTestId("board-card-dialog");
    const notes = dialog.getByRole("textbox", { name: "Notes" });
    await userEvent.fill(notes, "Do not lose me");
    await userEvent.upload(
      dialog.getByTestId("board-picture-input"),
      new File(["pixels"], "shot.png", { type: "image/png" }),
    );
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", description: "Upload timed out" }),
      ),
    );
    await expect.element(notes).toHaveValue("Do not lose me");
    expect(mocks.addPicture).not.toHaveBeenCalled();
    await expect.element(dialog.getByRole("button", { name: "Delete" })).toBeEnabled();

    await userEvent.click(dialog.getByRole("button", { name: "Remove image" }));
    await vi.waitFor(() =>
      expect(mocks.removePicture).toHaveBeenCalledWith({
        environmentId: ENVIRONMENT_ID,
        input: { cardId: "a-1", pictureId: PICTURE.id },
      }),
    );
    expect(mocks.confirm).toHaveBeenCalledOnce();
  });
});
