/** Deploy the compiled minimum-value contract only after explicit live approval.
 * This command does not run a proof or overwrite historical acceptance manifests.
 */
import { deployMinimumValueContract, stopMidnightWallet } from "../src/midnight-backend.js";
import { midnightConfigFromEnv } from "../src/config.js";

if (process.argv.slice(2).join(" ") !== "--execute" || process.env.MIDNIGHT_LIVE_DEPLOY !== "true") {
  throw new Error("Live deployment requires --execute and MIDNIGHT_LIVE_DEPLOY=true after approval.");
}

const config = midnightConfigFromEnv();
if (config.networkId !== "preview") {
  throw new Error("This deployment command is restricted to Midnight Preview.");
}

try {
  const deployed = await deployMinimumValueContract(config);
  console.log(JSON.stringify({ network: config.networkId, ...deployed }));
} finally {
  await stopMidnightWallet(config);
}
