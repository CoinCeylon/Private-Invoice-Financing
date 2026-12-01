import assert from "node:assert/strict";
import { test } from "node:test";
import { BlockfrostProvider } from "@meshsdk/core";
import { RegistryError } from "@invoice-veil/shared";
import { createCardanoRegistry, createDemoSigner } from "./index.js";

test("loads the pinned Mesh Blockfrost provider", () => {
  assert.equal(typeof BlockfrostProvider, "function");
});

test("exports the frozen Cardano registry factory boundary", () => {
  assert.throws(
    () => createCardanoRegistry({ network: "preprod", blockfrostProjectId: "phase-1-placeholder" }),
    (error: unknown) => error instanceof RegistryError && error.code === "provider-unavailable",
  );
});

test("does not create a demo wallet during Phase 1", async () => {
  await assert.rejects(
    createDemoSigner("not-a-wallet-seed"),
    (error: unknown) => error instanceof RegistryError && error.code === "provider-unavailable",
  );
});
