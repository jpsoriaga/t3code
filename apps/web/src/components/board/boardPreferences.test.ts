import { ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveAddThreadColumn, resolveAllProjectsDefaultProjectId } from "./boardPreferences";

const PROJECT_A = ProjectId.make("proj-a");
const PROJECT_B = ProjectId.make("proj-b");
const PROJECT_GONE = ProjectId.make("proj-gone");

describe("boardPreferences", () => {
  it("resolves last-used add-thread column with todo fallback", () => {
    expect(resolveAddThreadColumn("building")).toBe("building");
    expect(resolveAddThreadColumn("doing")).toBe("building");
    expect(resolveAddThreadColumn("todo")).toBe("todo");
    expect(resolveAddThreadColumn(null)).toBe("todo");
    expect(resolveAddThreadColumn(undefined)).toBe("todo");
    expect(resolveAddThreadColumn("done")).toBe("todo");
  });

  it("resolves default project on all-projects board when stored project still exists", () => {
    const projects = [{ id: PROJECT_A }, { id: PROJECT_B }];
    expect(resolveAllProjectsDefaultProjectId(PROJECT_B, projects)).toBe(PROJECT_B);
    expect(resolveAllProjectsDefaultProjectId(PROJECT_GONE, projects)).toBe(PROJECT_A);
    expect(resolveAllProjectsDefaultProjectId(null, projects)).toBe(PROJECT_A);
    expect(resolveAllProjectsDefaultProjectId(PROJECT_A, [])).toBeNull();
  });
});
