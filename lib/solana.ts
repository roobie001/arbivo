import { PublicKey } from "@solana/web3.js";

export type SolanaNetwork = "devnet" | "mainnet-beta";
export type TokenSymbol = "USDC" | "SOL";

export const SOL_DECIMALS = 9;
export const USDC_DECIMALS = 6;

const BASE58_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BASE58_SIGNATURE_RE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

export interface SolanaNetworkConfig {
  id: SolanaNetwork;
  label: string;
  shortLabel: string;
  rpcUrl: string;
  usdcMint: string;
  usdcDecimals: number;
}

export const SOLANA_NETWORK_CONFIG: Record<SolanaNetwork, SolanaNetworkConfig> = {
  devnet: {
    id: "devnet",
    label: "Solana Devnet",
    shortLabel: "Devnet",
    rpcUrl:
      process.env.NEXT_PUBLIC_SOLANA_DEVNET_RPC?.trim() ||
      "https://api.devnet.solana.com",
    usdcMint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
    usdcDecimals: USDC_DECIMALS,
  },
  "mainnet-beta": {
    id: "mainnet-beta",
    label: "Solana Mainnet",
    shortLabel: "Mainnet",
    rpcUrl:
      process.env.NEXT_PUBLIC_SOLANA_MAINNET_RPC?.trim() ||
      "https://api.mainnet-beta.solana.com",
    usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    usdcDecimals: USDC_DECIMALS,
  },
};

export function normalizeSolanaNetwork(value?: string | null): SolanaNetwork {
  return value === "mainnet-beta" ? "mainnet-beta" : "devnet";
}

export function normalizeTokenSymbol(value?: string | null): TokenSymbol {
  return value === "SOL" ? "SOL" : "USDC";
}

export function getSolanaRpcUrl(network: SolanaNetwork): string {
  return SOLANA_NETWORK_CONFIG[network].rpcUrl;
}

export function getUsdcMint(network: SolanaNetwork): string {
  return SOLANA_NETWORK_CONFIG[network].usdcMint;
}

export function getTokenDecimals(tokenSymbol: TokenSymbol): number {
  return tokenSymbol === "SOL" ? SOL_DECIMALS : USDC_DECIMALS;
}

export function getSolanaNetworkLabel(network: SolanaNetwork): string {
  return SOLANA_NETWORK_CONFIG[network].label;
}

export function explorerTxUrl(
  signature: string,
  network: SolanaNetwork = "devnet"
): string {
  const cleanSig = encodeURIComponent(signature.trim());
  if (network === "devnet") {
    return `https://solscan.io/tx/${cleanSig}?cluster=devnet`;
  }
  return `https://solscan.io/tx/${cleanSig}`;
}

export function explorerAccountUrl(
  address: string,
  network: SolanaNetwork = "devnet"
): string {
  const cleanAddr = encodeURIComponent(address.trim());
  if (network === "devnet") {
    return `https://solscan.io/account/${cleanAddr}?cluster=devnet`;
  }
  return `https://solscan.io/account/${cleanAddr}`;
}

export function isValidSolanaAddress(address: string): boolean {
  if (typeof address !== "string") return false;
  const trimmed = address.trim();
  if (!BASE58_ADDRESS_RE.test(trimmed)) return false;
  try {
    const pk = new PublicKey(trimmed);
    return pk.toBase58() === trimmed;
  } catch {
    return false;
  }
}

export function isValidSolanaSignature(sig: string): boolean {
  if (typeof sig !== "string") return false;
  return BASE58_SIGNATURE_RE.test(sig.trim());
}

/**
 * Reads and validates the Arbivo escrow vault address from NEXT_PUBLIC_ARBIVO_VAULT_ADDRESS.
 */
export function getArbivoVaultAddress(): string {
  const raw = process.env.NEXT_PUBLIC_ARBIVO_VAULT_ADDRESS?.trim();
  if (!raw) {
    throw new Error(
      "Arbivo escrow vault address is not configured. Set NEXT_PUBLIC_ARBIVO_VAULT_ADDRESS to a valid Solana public key."
    );
  }
  if (!isValidSolanaAddress(raw)) {
    throw new Error(
      "NEXT_PUBLIC_ARBIVO_VAULT_ADDRESS is invalid. Provide a valid base58 Solana public key."
    );
  }
  return raw;
}

export function tryGetArbivoVaultAddress(): {
  address: string | null;
  error: string | null;
} {
  try {
    return { address: getArbivoVaultAddress(), error: null };
  } catch (err) {
    return {
      address: null,
      error:
        err instanceof Error
          ? err.message
          : "Arbivo vault address is not configured.",
    };
  }
}

export interface BuildSolanaPayUrlInput {
  vaultAddress: string;
  amount: number;
  tokenSymbol: TokenSymbol;
  network: SolanaNetwork;
  orderId: string;
  referencePubkey?: string | null;
}

/**
 * Formats a token amount into a non-scientific decimal string with leading zero
 * per the Solana Pay Transfer Request specification (max 9 decimals SOL, 6 decimals USDC).
 */
export function formatSolanaPayAmount(
  amount: number,
  tokenSymbol: TokenSymbol
): string {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Payment amount must be positive.");
  }
  const decimals = getTokenDecimals(tokenSymbol);
  const fixed = amount.toFixed(decimals).replace(/\.?0+$/, "");
  if (!fixed || fixed === "0" || Number(fixed) <= 0) {
    throw new Error(`Amount is below minimum ${tokenSymbol} precision.`);
  }
  return fixed.startsWith(".") ? `0${fixed}` : fixed;
}

/**
 * Builds a Solana Pay specification URI (`solana:<recipient>?...`) for SOL or SPL USDC.
 */
export function buildSolanaPayUrl({
  vaultAddress,
  amount,
  tokenSymbol,
  network,
  orderId,
  referencePubkey,
}: BuildSolanaPayUrlInput): string {
  if (!isValidSolanaAddress(vaultAddress)) {
    throw new Error("A valid Solana vault address is required.");
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Payment amount must be positive.");
  }

  const amountStr = formatSolanaPayAmount(amount, tokenSymbol);
  const message = `Arbivo Escrow #${orderId.slice(0, 8)}`;

  const queryParts: string[] = [`amount=${amountStr}`];
  if (tokenSymbol === "USDC") {
    queryParts.push(`spl-token=${getUsdcMint(network)}`);
  }
  if (referencePubkey && isValidSolanaAddress(referencePubkey)) {
    queryParts.push(`reference=${referencePubkey.trim()}`);
  }
  queryParts.push("label=Arbivo");
  queryParts.push(`message=${encodeURIComponent(message)}`);

  return `solana:${vaultAddress.trim()}?${queryParts.join("&")}`;
}

export function shortSolanaAddress(address: string): string {
  if (!address) return "";
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/**
 * Deterministically derives a 4-digit Delivery Handover PIN from the order ID.
 * Stable across any device and session for the same order ID.
 */
export function getHandoverPin(orderId: string): string {
  if (!orderId) return "0000";
  let hash = 0;
  for (let i = 0; i < orderId.length; i++) {
    hash = ((hash << 5) - hash + orderId.charCodeAt(i)) | 0;
  }
  const pin = Math.abs(hash % 9000) + 1000;
  return String(pin);
}
