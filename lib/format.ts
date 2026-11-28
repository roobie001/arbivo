import { getTokenDecimals, type TokenSymbol } from "@/lib/solana";
import {
  formatTokenEquivalents,
  getTokenPrices,
  type TokenPrices,
} from "@/lib/pricing";

export { formatTokenEquivalents, getTokenPrices, type TokenPrices };

export function formatTokenAmount(
  amount: number,
  tokenSymbol: TokenSymbol = "USDC"
): string {
  const decimals = tokenSymbol === "USDC" ? 6 : 9;
  const minDigits = 2;
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  return `${safeAmount.toLocaleString("en-US", {
    minimumFractionDigits: minDigits,
    maximumFractionDigits: decimals,
  })} ${tokenSymbol}`;
}

/** True for a positive-or-zero decimal string within the token's decimals. */
export function isValidTokenInput(
  value: string,
  tokenSymbol: TokenSymbol = "USDC"
): boolean {
  const decimals = getTokenDecimals(tokenSymbol);
  return new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(value.trim());
}
