import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BackgroundJobs, KeyedLock } from "./jobs.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("KeyedLock", () => {
  it("runs tasks with the same key one after another, and other keys alongside", async () => {
    const lock = new KeyedLock();
    const log: string[] = [];
    const task = (name: string) => async () => {
      log.push(`${name} start`);
      await tick();
      log.push(`${name} end`);
      return name;
    };
    const results = await Promise.all([lock.run("a", task("a1")), lock.run("a", task("a2")), lock.run("b", task("b1"))]);
    assert.deepEqual(results, ["a1", "a2", "b1"]);
    assert.ok(log.indexOf("a1 end") < log.indexOf("a2 start"), log.join(", "));
    assert.ok(log.indexOf("b1 start") < log.indexOf("a1 end"), "a different key does not wait");
  });

  it("keeps going after a task fails", async () => {
    const lock = new KeyedLock();
    await assert.rejects(lock.run("a", async () => {
      throw new Error("first fails");
    }), /first fails/);
    assert.equal(await lock.run("a", async () => "second runs"), "second runs");
  });
});

describe("BackgroundJobs", () => {
  it("waits for jobs, including jobs started by jobs, and logs failures instead of throwing", async () => {
    const jobs = new BackgroundJobs();
    const done: string[] = [];
    jobs.run("outer", async () => {
      await tick();
      jobs.run("inner", async () => {
        await tick();
        done.push("inner");
      });
      done.push("outer");
    });
    jobs.run("broken", async () => {
      throw new Error("expected in this test");
    });
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try {
      await jobs.idle();
    } finally {
      console.error = original;
    }
    assert.deepEqual(done, ["outer", "inner"]);
    assert.equal(errors.length, 1);
  });
});
