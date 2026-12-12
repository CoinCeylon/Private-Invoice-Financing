import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { attemptLimiter, createApp, parseTrustProxy, type AppOptions } from "./app.js";
import { createUnavailableChain } from "./chain.js";
import type { Services } from "./services.js";

async function withServer(options: AppOptions, run: (base: string) => Promise<void>): Promise<void> {
  const services = {
    chain: createUnavailableChain(),
    prisma: { userAccount: { findUnique: async () => null } },
  } as unknown as Services;
  const server = createApp(services, options).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

function post(base: string, path: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${base}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
}

test("attemptLimiter reserves before the check, releases on success, and expires", () => {
  const limiter = attemptLimiter(2, 1_000);
  assert.equal(limiter.reserve(["a"], 0), true);
  assert.equal(limiter.reserve(["a"], 0), true);
  assert.equal(limiter.reserve(["a"], 0), false);
  limiter.release(["a"]);
  assert.equal(limiter.reserve(["a"], 0), true);
  assert.equal(limiter.reserve(["a", "b"], 0), false, "one exhausted key blocks the attempt");
  assert.equal(limiter.reserve(["a"], 1_000), true, "window expired");
});

test("parseTrustProxy reads hop counts, booleans and address lists", () => {
  assert.equal(parseTrustProxy(undefined), undefined);
  assert.equal(parseTrustProxy(" "), undefined);
  assert.equal(parseTrustProxy("1"), 1);
  assert.equal(parseTrustProxy("false"), false);
  assert.equal(parseTrustProxy("loopback"), "loopback");
});

test("concurrent failed sign-ins cannot exceed the limit", async () => {
  await withServer({}, async base => {
    const responses = await Promise.all(Array.from({ length: 25 }, (_, i) =>
      post(base, "/auth/login", { email: `nobody${i}@example.test`, password: "wrong-password-123" })));
    const statuses = responses.map(response => response.status);
    assert.equal(statuses.filter(status => status === 429).length, 15);
    assert.ok(statuses.filter(status => status !== 429).every(status => status === 403));
  });
});

test("one account is limited even when guesses come from many clients", async () => {
  await withServer({ trustProxy: 1 }, async base => {
    for (let i = 0; i < 10; i++) {
      const response = await post(base, "/auth/login", { email: "Target@Example.test", password: "wrong-password-123" },
        { "X-Forwarded-For": `203.0.113.${i}` });
      assert.equal(response.status, 403);
    }
    const blocked = await post(base, "/auth/login", { email: "target@example.test", password: "wrong-password-123" },
      { "X-Forwarded-For": "203.0.113.200" });
    assert.equal(blocked.status, 429);
  });
});

test("behind a trusted proxy one client's failures do not lock out another", async () => {
  await withServer({ trustProxy: 1 }, async base => {
    for (let i = 0; i < 10; i++) {
      await post(base, "/auth/login", { email: `a${i}@example.test`, password: "wrong-password-123" },
        { "X-Forwarded-For": "198.51.100.1" });
    }
    const sameClient = await post(base, "/auth/login", { email: "a99@example.test", password: "wrong-password-123" },
      { "X-Forwarded-For": "198.51.100.1" });
    assert.equal(sameClient.status, 429);
    const otherClient = await post(base, "/auth/login", { email: "b@example.test", password: "wrong-password-123" },
      { "X-Forwarded-For": "198.51.100.2" });
    assert.equal(otherClient.status, 403);
  });
});

test("registration attempts are limited per client", async () => {
  await withServer({}, async base => {
    for (let i = 0; i < 20; i++) assert.notEqual((await post(base, "/auth/register", {})).status, 429);
    assert.equal((await post(base, "/auth/register", {})).status, 429);
  });
});
