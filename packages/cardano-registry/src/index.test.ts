import assert from "node:assert/strict";
import { test } from "node:test";
import { BlockfrostProvider } from "@meshsdk/core";
import { RegistryError } from "@invoice-veil/shared";
import { createCardanoRegistry, createDemoSigner } from "./index.js";

test("loads the pinned Mesh Blockfrost provider", () => {
  assert.equal(typeof BlockfrostProvider, "function");
});

test("exports the frozen Cardano registry factory boundary", async () => {
  const registry = createCardanoRegistry({ network: "preprod", blockfrostProjectId: "preprodOfflineFixture" });
  assert.equal(typeof registry.register, "function");
  await assert.rejects(registry.submit({ cbor: "", txId: "", requiredSigners: [] }, []), { code: "provider-unavailable" });
  await assert.rejects(registry.awaitConfirmation("11".repeat(32)), { code: "provider-unavailable" });
  await assert.rejects(registry.getEntry("11".repeat(32)), { code: "provider-unavailable" });
  await assert.rejects(registry.listEvents(), { code: "provider-unavailable" });
  assert.throws(() => createCardanoRegistry({ network: "mainnet" as "preprod", blockfrostProjectId: "preprodOfflineFixture" }), { code: "provider-unavailable" });
});

test("keeps demo wallet creation fail closed", async () => {
  await assert.rejects(
    createDemoSigner("not-a-wallet-seed"),
    (error: unknown) => error instanceof RegistryError && error.code === "provider-unavailable",
  );
});
