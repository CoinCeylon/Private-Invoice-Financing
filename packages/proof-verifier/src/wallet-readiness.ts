export function fundingReadiness(synced: boolean, nightStar: bigint, dustSpeck: bigint) {
  return {
    nightFunded: nightStar > 0n,
    dustFunded: dustSpeck > 0n,
    walletReady: synced && nightStar > 0n && dustSpeck > 0n,
  };
}
