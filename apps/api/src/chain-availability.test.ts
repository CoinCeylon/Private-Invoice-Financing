import assert from "node:assert/strict";
import { scryptSync } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { createApp } from "./app.js";
import { createUnavailableChain } from "./chain.js";
import type { Services } from "./services.js";

test("real-chain initialization failure preserves login and blocks finance writes", async () => {
  const password = "fictional-test-password";
  const salt = Buffer.alloc(16, 1);
  const account = {
    id: "test-account", email: "supplier@example.test", displayName: "Test Supplier",
    role: "SUPPLIER", status: "ACTIVE", organization: null,
    passwordHash: `scrypt$${salt.toString("hex")}$${scryptSync(password, salt, 64).toString("hex")}`,
  };
  let sessions = 0;
  const services = {
    chain: createUnavailableChain(),
    prisma: {
      $queryRaw: async () => [],
      userAccount: { findUnique: async () => account },
      authSession: { create: async () => { sessions++; } },
    },
  } as unknown as Services;
  const server = createApp(services).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const login = await fetch(`${base}/auth/login`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: account.email, password }),
    });
    assert.equal(login.status, 200);
    assert.match(login.headers.get("set-cookie") ?? "", /invoice_veil_session=/);
    assert.equal(sessions, 1);
    assert.equal((await login.json()).account.id, account.id);
    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.chainMode, "real");
    assert.equal(health.status, "degraded");
    const networks = await (await fetch(`${base}/health/networks`)).json();
    assert.equal(networks.cardano, "setup");
    assert.equal(networks.midnight, "setup");
    assert.match(networks.chainReason, /wallet configuration/);
    const mutation = await fetch(`${base}/invoices`, { method: "POST" });
    assert.equal(mutation.status, 503);
    assert.equal((await mutation.json()).code, "chain-unavailable");
    assert.throws(() => services.chain.signer("supplier"), { status: 503 });
    assert.throws(() => services.chain.registry.listEvents(), { status: 503 });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
