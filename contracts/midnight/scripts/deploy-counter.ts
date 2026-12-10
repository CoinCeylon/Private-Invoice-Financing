/**
 * Phase 1 spike: deploy the counter contract to a Midnight testnet and call `increment` once,
 * proving both transactions on the local proof server. `pnpm deploy:counter`.
 *
 * Needs MIDNIGHT_WALLET_SEED for a wallet that holds tNIGHT (see `pnpm wallet`).
 * Writes the contract address and transaction ids to deployments/<network>-counter.json.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { deployContract, findDeployedContract } from "@midnight-ntwrk/midnight-js-contracts";
import { CompiledContract } from "@midnight-ntwrk/midnight-js-protocol/v9/compact-js";
import { ContractState } from "@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime";
import { initializeMidnightProviders } from "@midnight-ntwrk/testkit-js";
import { Counter } from "../src/counter.js";
import { faucetUrls, networkName, projectDir } from "./config.js";
import { logger, startWallet, waitForDust } from "./wallet.js";

const zkConfigPath = path.join(projectDir, "src/managed/counter");

const { provider, unshieldedAddress, night } = await startWallet();
try {
  if (night === 0n) {
    throw new Error(`The wallet has no tNIGHT. Paste ${unshieldedAddress} into ${faucetUrls[networkName()]} first.`);
  }
  const dust = await waitForDust(provider);
  logger.info(`DUST available for fees: ${dust}`);

  const providers = initializeMidnightProviders<"increment", unknown>(provider, provider.env, {
    privateStateStoreName: "counter-private-state",
    zkConfigPath,
  });

  const compiledContract = CompiledContract.make("counter", Counter.Contract).pipe(
    CompiledContract.withVacantWitnesses,
    CompiledContract.withCompiledFileAssets(zkConfigPath),
  );

  logger.info("Deploying the counter contract (proving on the local proof server)...");
  const started = Date.now();
  const deployed = await deployContract(providers, { compiledContract });
  const contractAddress = deployed.deployTxData.public.contractAddress;
  const deployTxId = deployed.deployTxData.public.txId;
  logger.info(`Deployed at ${contractAddress} in tx ${deployTxId} (${Math.round((Date.now() - started) / 1000)} s)`);

  logger.info("Calling increment...");
  const callStarted = Date.now();
  const call = await deployed.callTx.increment();
  logger.info(`increment tx ${call.public.txId} (${Math.round((Date.now() - callStarted) / 1000)} s)`);

  // Read the counter back from the indexer, independently of the call result.
  const read = await providers.publicDataProvider.queryContractState(contractAddress);
  const round = read ? Counter.ledger(read.contractState.deserialize({ v9: ContractState }).data).round : undefined;
  logger.info(`Counter on chain: ${round} (call result said ${Counter.ledger(call.public.nextContractState).round})`);

  // Sanity check that the indexer finds the contract again by address.
  await findDeployedContract(providers, { compiledContract, contractAddress });

  const record = {
    network: provider.env.networkId,
    contract: "counter",
    contractAddress,
    deployTxId,
    incrementTxId: call.public.txId,
    counterAfterIncrement: round?.toString(),
    deployedAt: new Date().toISOString(),
  };
  await mkdir(path.join(projectDir, "deployments"), { recursive: true });
  const file = path.join(projectDir, "deployments", `${provider.env.networkId}-counter.json`);
  await writeFile(file, JSON.stringify(record, null, 2) + "\n");
  logger.info(`Saved ${path.relative(projectDir, file)}`);
} finally {
  await provider.stop();
}
process.exit(0);
