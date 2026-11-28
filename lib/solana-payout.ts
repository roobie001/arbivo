import {
  createTransferInstruction,
  getOrCreateAssociatedTokenAccount,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  sendAndConfirmTransaction,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import {
  getSolanaRpcUrl,
  getUsdcMint,
  isValidSolanaAddress,
  USDC_DECIMALS,
  type SolanaNetwork,
  type TokenSymbol,
} from "@/lib/solana";

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, number>(
  Array.from(BASE58_ALPHABET).map((ch, idx) => [ch, idx])
);

function decodeBase58(input: string): Uint8Array {
  if (!input) throw new Error("Empty base58 string.");

  const bytes: number[] = [0];
  for (const ch of input) {
    const val = BASE58_MAP.get(ch);
    if (val === undefined) {
      throw new Error("Invalid base58 character in ARBIVO_VAULT_SECRET_KEY.");
    }
    let carry = val;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  for (const ch of input) {
    if (ch !== "1") break;
    bytes.push(0);
  }

  return Uint8Array.from(bytes.reverse());
}

export function isVaultPayoutConfigured(): boolean {
  return Boolean(process.env.ARBIVO_VAULT_SECRET_KEY?.trim());
}

/**
 * Parses ARBIVO_VAULT_SECRET_KEY from either a JSON byte array (`[1,2,...]`)
 * or a base58-encoded Solana secret key string. Returns null if unconfigured.
 */
export function parseVaultKeypairFromEnv(): Keypair | null {
  const raw = process.env.ARBIVO_VAULT_SECRET_KEY?.trim();
  if (!raw) return null;

  if (raw.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("ARBIVO_VAULT_SECRET_KEY is not valid JSON.");
    }
    if (
      !Array.isArray(parsed) ||
      parsed.some((n) => typeof n !== "number" || n < 0 || n > 255)
    ) {
      throw new Error(
        "ARBIVO_VAULT_SECRET_KEY JSON array must contain byte values 0–255."
      );
    }
    const bytes = Uint8Array.from(parsed);
    if (bytes.length === 64) return Keypair.fromSecretKey(bytes);
    if (bytes.length === 32) return Keypair.fromSeed(bytes);
    throw new Error(
      "ARBIVO_VAULT_SECRET_KEY JSON array must be 32 or 64 bytes."
    );
  }

  const decoded = decodeBase58(raw);
  if (decoded.length === 64) return Keypair.fromSecretKey(decoded);
  if (decoded.length === 32) return Keypair.fromSeed(decoded);

  throw new Error(
    "ARBIVO_VAULT_SECRET_KEY must decode to a 32-byte seed or 64-byte Solana secret key."
  );
}

export interface VaultPayoutParams {
  network: SolanaNetwork;
  tokenSymbol: TokenSymbol;
  sellerWalletAddress: string;
  amount: number;
}

/**
 * Signs and confirms an on-chain SOL or SPL USDC disbursement from the Arbivo vault wallet
 * to the seller's registered Solana wallet on the order's cluster.
 */
export async function disburseSolanaVaultPayout(
  params: VaultPayoutParams
): Promise<{ signature: string }> {
  const { network, tokenSymbol, sellerWalletAddress, amount } = params;

  const vaultKeypair = parseVaultKeypairFromEnv();
  if (!vaultKeypair) {
    throw new Error("ARBIVO_VAULT_SECRET_KEY is not configured.");
  }

  if (!isValidSolanaAddress(sellerWalletAddress)) {
    throw new Error("Seller payout wallet is not a valid Solana public key.");
  }

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Payout amount must be positive.");
  }

  const connection = new Connection(getSolanaRpcUrl(network), "confirmed");
  const recipientPubkey = new PublicKey(sellerWalletAddress.trim());

  if (tokenSymbol === "SOL") {
    const lamports = Math.round(amount * LAMPORTS_PER_SOL);
    if (lamports <= 0) {
      throw new Error("Payout SOL amount is below 1 lamport.");
    }

    const tx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: vaultKeypair.publicKey,
        toPubkey: recipientPubkey,
        lamports,
      })
    );

    const signature = await sendAndConfirmTransaction(
      connection,
      tx,
      [vaultKeypair],
      { commitment: "confirmed" }
    );
    return { signature };
  }

  // SPL USDC transfer on order.network
  const mintPubkey = new PublicKey(getUsdcMint(network));
  const amountRaw = BigInt(Math.round(amount * 10 ** USDC_DECIMALS));
  if (amountRaw <= BigInt(0)) {
    throw new Error("Payout USDC amount is below minimum precision.");
  }

  const fromTokenAccount = await getOrCreateAssociatedTokenAccount(
    connection,
    vaultKeypair,
    mintPubkey,
    vaultKeypair.publicKey,
    false,
    "confirmed"
  );

  const toTokenAccount = await getOrCreateAssociatedTokenAccount(
    connection,
    vaultKeypair,
    mintPubkey,
    recipientPubkey,
    true,
    "confirmed"
  );

  const tx = new Transaction().add(
    createTransferInstruction(
      fromTokenAccount.address,
      toTokenAccount.address,
      vaultKeypair.publicKey,
      amountRaw
    )
  );

  const signature = await sendAndConfirmTransaction(
    connection,
    tx,
    [vaultKeypair],
    { commitment: "confirmed" }
  );

  return { signature };
}
