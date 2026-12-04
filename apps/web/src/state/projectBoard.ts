import { createProjectBoardEnvironmentAtoms } from "@t3tools/client-runtime/state/project-board";

import { connectionAtomRuntime } from "../connection/runtime";

export const projectBoardEnvironment = createProjectBoardEnvironmentAtoms(connectionAtomRuntime);
