import type { Transaction } from "@solana/web3.js";
import { buildBuyerWalletProofMessage } from "@/lib/wallet-proof";

export interface BrowserSolanaProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  publicKey?: { toBase58(): string };
  connect?: () => Promise<{ publicKey?: { toBase58(): string } }>;
  signMessage?: (
    message: Uint8Array,
    display?: string
  ) => Promise<{ signature: Uint8Array } | Uint8Array>;
  signAndSendTransaction?: (
    transaction: Transaction
  ) => Promise<{ signature: string } | string>;
  signTransaction?: (transaction: Transaction) => Promise<Transaction>;
}

export function getBrowserSolanaProvider(): BrowserSolanaProvider | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    solana?: BrowserSolanaProvider;
    phantom?: { solana?: BrowserSolanaProvider };
    solflare?: BrowserSolanaProvider;
  };
  return win.phantom?.solana ?? win.solflare ?? win.solana ?? null;
}

export function subscribeBrowserSolanaProvider(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const notify = () => onStoreChange();
  window.addEventListener("load", notify);
  window.addEventListener("phantom#initialized", notify);
  window.addEventListener("solflare#initialized", notify);
  const t1 = window.setTimeout(notify, 300);
  const t2 = window.setTimeout(notify, 1200);
  return () => {
    window.removeEventListener("load", notify);
    window.removeEventListener("phantom#initialized", notify);
    window.removeEventListener("solflare#initialized", notify);
    window.clearTimeout(t1);
    window.clearTimeout(t2);
  };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export async function signBuyerWalletProof(
  provider: BrowserSolanaProvider,
  orderId: string
): Promise<{ buyerWallet: string; signatureBase64: string }> {
  let pubkey = provider.publicKey?.toBase58();
  if (!pubkey) {
    if (!provider.connect) {
      throw new Error("Connected Solana wallet does not support connect().");
    }
    const connected = await provider.connect();
    pubkey = connected?.publicKey?.toBase58() ?? provider.publicKey?.toBase58();
  }
  if (!pubkey) {
    throw new Error("Could not read public key from connected Solana wallet.");
  }
  if (!provider.signMessage) {
    throw new Error(
      "This wallet does not support signMessage verification. Use the Manual Transfer tab instead."
    );
  }

  const msgText = buildBuyerWalletProofMessage(orderId, pubkey);
  const encoded = new TextEncoder().encode(msgText);
  let signed: { signature: Uint8Array } | Uint8Array;
  try {
    signed = await provider.signMessage(encoded, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : "";
    if (msg.includes("reject") || msg.includes("cancel") || msg.includes("denied")) {
      throw err;
    }
    // Some wallet extensions expect signMessage(encoded) with a single argument
    signed = await provider.signMessage(encoded);
  }
  const sigBytes = signed instanceof Uint8Array ? signed : signed?.signature;

  if (!(sigBytes instanceof Uint8Array) || sigBytes.length !== 64) {
    throw new Error("Wallet returned an invalid signMessage signature.");
  }

  return {
    buyerWallet: pubkey,
    signatureBase64: bytesToBase64(sigBytes),
  };
}
