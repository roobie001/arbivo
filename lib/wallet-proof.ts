export function buildBuyerWalletProofMessage(
  orderId: string,
  buyerWallet: string
): string {
  return [
    "Arbivo Escrow Wallet Verification",
    `Order ID: ${orderId.trim()}`,
    `Wallet: ${buyerWallet.trim()}`,
  ].join("\n");
}
