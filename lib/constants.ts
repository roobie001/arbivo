export const BRAND_NAME = "Arbivo";
export const BRAND_TAGLINE = "Private P2P Escrow on Solana";
export const VAULT_NAME = `${BRAND_NAME} Vault`;

/** Share text for channels that take the URL separately (Telegram, X). */
export function escrowShareText(itemTitle: string, tokenSymbol: "USDC" | "SOL" = "USDC"): string {
  return `Pay for "${itemTitle}" securely via ${BRAND_NAME} Solana escrow — your ${tokenSymbol} stays locked until you confirm delivery.`;
}

export function whatsappPaymentMessage(itemTitle: string, buyerUrl: string): string {
  return `Hi! Please complete your protected payment for "${itemTitle}" via ${BRAND_NAME} Solana escrow: ${buyerUrl}\n\nYour funds stay protected in escrow until you confirm delivery.`;
}
