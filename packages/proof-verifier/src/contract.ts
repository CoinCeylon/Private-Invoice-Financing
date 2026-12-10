// The compiled minimum-value contract. `pnpm compile` builds it from contracts/midnight into ../managed.
import { fileURLToPath } from "node:url";

export * as MinimumValue from "../managed/minimum-value/contract/index.js";

/** Folder with the contract's keys and ZK IR, for the proof server and the contract runtime. */
export const defaultZkConfigPath = fileURLToPath(new URL("../managed/minimum-value", import.meta.url));
