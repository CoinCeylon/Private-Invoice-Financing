import { copyFileSync } from "node:fs";

copyFileSync(
  new URL("../../../contracts/cardano/plutus.json", import.meta.url),
  new URL("../dist/plutus.json", import.meta.url),
);
