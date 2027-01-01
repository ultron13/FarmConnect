/** Our share of one seller's part. Half a cent goes up. The rest is the seller's. */
export function commissionOf(totalCents: number, basisPoints: number): number {
  const cents = (BigInt(totalCents) * BigInt(basisPoints) + 5000n) / 10000n;
  return Number(cents);
}
