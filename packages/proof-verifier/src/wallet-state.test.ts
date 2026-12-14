import { mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_DUST_OPTIONS, WalletSeeds } from "@midnight-ntwrk/testkit-js";
import { DefaultForkSchedule, DustWallet, InMemoryTransactionHistoryStorage, PublicKey, ShieldedWallet,
  UnshieldedWallet, WalletEntrySchema, WalletFacade, createKeystore, mergeWalletEntries } from "@midnightntwrk/wallet-sdk";
import { checkpointRestoreAllowed, checkpointScope, loadWalletState, quarantineWalletState, saveWalletState, walletStateFile } from "./wallet-state.js";

const config = {
  networkId: "preview", indexerUrl: "https://indexer.example/graphql",
  indexerWsUrl: "wss://indexer.example/ws", nodeUrl: "https://node.example",
  nodeWsUrl: "wss://node.example", proofServerUrl: "http://localhost:6300",
  walletSeed: "unused-in-scope", indexerDeploymentId: "deployment-1", indexerOwned: true,
};

describe("Midnight wallet checkpoints", () => {
  it("round trips all three components with a private atomic file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "midnight-checkpoint-"));
    const scoped = { ...config, walletStateDir: join(dir, "state") };
    const file = walletStateFile(scoped, "public-address")!;
    const component = (value: string) => ({ serializeState: async () => value });
    const wallet = { shielded: component("shielded"), unshielded: component("unshielded"), dust: component("dust") };
    await saveWalletState(wallet as never, file, checkpointScope(scoped, "public-address"));
    expect(await loadWalletState(file, checkpointScope(scoped, "public-address"))).toEqual({
      shielded: "shielded", unshielded: "unshielded", dust: "dust",
    });
    if (process.platform !== "win32") {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(scoped.walletStateDir)).mode & 0o777).toBe(0o700);
    }
    expect(await readdir(scoped.walletStateDir)).toEqual([file.split(/[\\/]/).at(-1)]);
    expect(await readFile(file, "utf8")).not.toContain(config.walletSeed);
    await expect(loadWalletState(file, checkpointScope({ ...scoped, indexerDeploymentId: "deployment-2" }, "public-address")))
      .rejects.toThrow("Incompatible");
    await expect(loadWalletState(file, checkpointScope({ ...scoped, networkId: "preprod" }, "public-address")))
      .rejects.toThrow("Incompatible");
    await expect(loadWalletState(file, checkpointScope(scoped, "other-address"))).rejects.toThrow("Incompatible");
    const oldSdk = JSON.parse(await readFile(file, "utf8"));
    oldSdk.sdkVersion = "0.0.0";
    await writeFile(file, JSON.stringify(oldSdk));
    await expect(loadWalletState(file, checkpointScope(scoped, "public-address"))).rejects.toThrow("Incompatible");
  });

  it("quarantines corruption and rejects public Preview cursor restore", async () => {
    const dir = await mkdtemp(join(tmpdir(), "midnight-corrupt-"));
    const file = join(dir, "state.json");
    await writeFile(file, "{broken");
    await expect(loadWalletState(file, "scope")).rejects.toThrow();
    await quarantineWalletState(file);
    expect((await readdir(dir)).some((name) => name.startsWith("state.json.invalid-"))).toBe(true);
    expect(await loadWalletState(file, "scope")).toBeUndefined();
    expect(checkpointRestoreAllowed({ ...config, indexerUrl: "https://indexer.preview.midnight.network/api/v4/graphql" })).toBe(false);
    expect(checkpointRestoreAllowed({ ...config, indexerOwned: false })).toBe(false);
    expect(checkpointRestoreAllowed(config)).toBe(true);
  });

  it("coalesces concurrent checkpoint requests for the same file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "midnight-concurrent-"));
    let serializations = 0;
    const component = { serializeState: async () => { serializations++; await new Promise((resolve) => setTimeout(resolve, 5)); return "state"; } };
    const wallet = { shielded: component, unshielded: component, dust: component };
    const file = join(dir, "state.json");
    await Promise.all(Array.from({ length: 8 }, () => saveWalletState(wallet as never, file, "scope")));
    expect(serializations).toBe(3);
  });

  it("round trips installed SDK states offline without serializing the seed", async () => {
    const seed = "11".repeat(32);
    const seeds = WalletSeeds.fromMasterSeed(seed);
    const keystore = createKeystore({ kind: "schnorr", secret: seeds.unshielded }, "preview");
    const configuration = {
      forks: DefaultForkSchedule, networkId: "preview" as const,
      indexerClientConnection: { indexerHttpUrl: "http://127.0.0.1:1/graphql", indexerWsUrl: "ws://127.0.0.1:1/ws" },
      provingServerUrl: new URL("http://127.0.0.1:1"), relayURL: new URL("ws://127.0.0.1:1"),
      txHistoryStorage: new InMemoryTransactionHistoryStorage(WalletEntrySchema, mergeWalletEntries),
      costParameters: { feeBlocksMargin: 5 },
    };
    const build = (saved?: { shielded: string; unshielded: string; dust: string }) => WalletFacade.init({
      configuration,
      shielded: (cfg) => saved ? ShieldedWallet(cfg).restore(saved.shielded) : ShieldedWallet(cfg).startWithSeed(seeds.shielded),
      unshielded: (cfg) => saved ? UnshieldedWallet(cfg).restore(saved.unshielded) :
        UnshieldedWallet(cfg).startWithPublicKey(PublicKey.fromKeyStore(keystore)),
      dust: (cfg) => {
        const dustConfig = { ...cfg, costParameters: DEFAULT_DUST_OPTIONS };
        return saved ? DustWallet(dustConfig).restore(saved.dust) : DustWallet(dustConfig).startWithSeed(seeds.dust);
      },
    });
    const wallet = await build();
    const saved = {
      shielded: await wallet.shielded.serializeState(),
      unshielded: await wallet.unshielded.serializeState(),
      dust: await wallet.dust.serializeState(),
    };
    expect(JSON.stringify(saved)).not.toContain(seed);
    expect(JSON.stringify(saved)).not.toContain(Buffer.from(seeds.unshielded).toString("hex"));
    expect(JSON.stringify(saved)).not.toContain(Buffer.from(seeds.shielded).toString("hex"));
    expect(JSON.stringify(saved)).not.toContain(Buffer.from(seeds.dust).toString("hex"));
    const restored = await build(saved);
    expect(await restored.shielded.serializeState()).toBe(saved.shielded);
    expect(await restored.unshielded.serializeState()).toBe(saved.unshielded);
    expect(await restored.dust.serializeState()).toBe(saved.dust);
  });
});
