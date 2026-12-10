/** Prints the test wallet's address and balances: `pnpm wallet`. */
import { faucetUrls, networkName } from "./config.js";
import { logger, startWallet } from "./wallet.js";

const { provider, unshieldedAddress, night, dust } = await startWallet();
logger.info(`tNIGHT balance: ${night}`);
logger.info(`DUST balance:   ${dust}`);
if (night === 0n) {
  logger.warn(`No tNIGHT yet. Paste ${unshieldedAddress} into ${faucetUrls[networkName()]} and run this again.`);
}
await provider.stop();
process.exit(0);
