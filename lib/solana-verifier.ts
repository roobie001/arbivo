import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  type ParsedInstruction,
  type ParsedTransactionWithMeta,
  type PartiallyDecodedInstruction,
} from "@solana/web3.js";
import {
  getSolanaRpcUrl,
  getUsdcMint,
  isValidSolanaAddress,
  isValidSolanaSignature,
  USDC_DECIMALS,
  type SolanaNetwork,
  type TokenSymbol,
} from "@/lib/solana";

export interface VerifyDepositParams {
  signature: string;
  network: SolanaNetwork;
  tokenSymbol: TokenSymbol;
  expectedVaultAddress: string;
  expectedAmount: number;
  expectedReference?: string | null;
}

export interface VerifyDepositResult {
  verified: boolean;
  reason?: string;
  actualAmount?: number;
}

export interface SignatureLookupResult {
  signatures: string[];
  rpcError?: string;
}

function getConnection(network: SolanaNetwork): Connection {
  return new Connection(getSolanaRpcUrl(network), "confirmed");
}

function extractAccountKeyStrings(tx: ParsedTransactionWithMeta): string[] {
  const keys = tx.transaction.message.accountKeys.map((k) =>
    typeof k === "string" ? k : "pubkey" in k ? k.pubkey.toBase58() : String(k)
  );
  const loadedWritable =
    tx.meta?.loadedAddresses?.writable?.map((k) => k.toBase58()) ?? [];
  const loadedReadonly =
    tx.meta?.loadedAddresses?.readonly?.map((k) => k.toBase58()) ?? [];
  return [...keys, ...loadedWritable, ...loadedReadonly];
}

function isParsedInstruction(
  ix: ParsedInstruction | PartiallyDecodedInstruction
): ix is ParsedInstruction {
  return "parsed" in ix && ix.parsed !== undefined;
}

function collectAllParsedInstructions(
  tx: ParsedTransactionWithMeta
): ParsedInstruction[] {
  const result: ParsedInstruction[] = [];
  for (const ix of tx.transaction.message.instructions) {
    if (isParsedInstruction(ix)) {
      result.push(ix);
    }
  }
  for (const inner of tx.meta?.innerInstructions ?? []) {
    for (const ix of inner.instructions) {
      if (isParsedInstruction(ix)) {
        result.push(ix);
      }
    }
  }
  return result;
}

/**
 * Queries confirmed signatures referencing the order's unique tracking public key.
 */
export async function findPaymentSignaturesByReference(
  referencePubkey: string,
  network: SolanaNetwork,
  limit = 5
): Promise<SignatureLookupResult> {
  if (!isValidSolanaAddress(referencePubkey)) {
    return { signatures: [] };
  }

  try {
    const connection = getConnection(network);
    const entries = await connection.getSignaturesForAddress(
      new PublicKey(referencePubkey.trim()),
      { limit },
      "confirmed"
    );

    return {
      signatures: entries
        .filter((entry) => entry.err === null)
        .map((entry) => entry.signature),
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Solana RPC reference lookup failed.";
    console.warn("[solana-verifier] findPaymentSignaturesByReference error:", err);
    return { signatures: [], rpcError: msg };
  }
}

export async function findPaymentSignatureByReference(
  referencePubkey: string,
  network: SolanaNetwork
): Promise<string | null> {
  const { signatures } = await findPaymentSignaturesByReference(
    referencePubkey,
    network,
    5
  );
  return signatures[0] ?? null;
}

/**
 * Fallback scan on the escrow vault address when mobile wallets strip `reference=`.
 * Returns confirmed signatures on or after `minBlockTimeSec`.
 */
export async function findVaultRecentConfirmedSignatures(
  vaultAddress: string,
  network: SolanaNetwork,
  minBlockTimeSec: number,
  limit = 15
): Promise<SignatureLookupResult> {
  if (!isValidSolanaAddress(vaultAddress)) {
    return { signatures: [] };
  }

  try {
    const connection = getConnection(network);
    const entries = await connection.getSignaturesForAddress(
      new PublicKey(vaultAddress.trim()),
      { limit },
      "confirmed"
    );

    const signatures = entries
      .filter((entry) => {
        if (entry.err !== null) return false;
        if (typeof entry.blockTime === "number") {
          return entry.blockTime >= minBlockTimeSec;
        }
        return true;
      })
      .map((entry) => entry.signature);

    return { signatures };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Solana RPC vault scan failed.";
    console.warn("[solana-verifier] findVaultRecentConfirmedSignatures error:", err);
    return { signatures: [], rpcError: msg };
  }
}

/**
 * Verifies on-chain that a Solana transaction transferred at least `expectedAmount`
 * of `tokenSymbol` (SOL or cluster USDC) into `expectedVaultAddress` using integer atomic units.
 */
export async function verifySolanaEscrowDeposit(
  params: VerifyDepositParams
): Promise<VerifyDepositResult> {
  const {
    signature,
    network,
    tokenSymbol,
    expectedVaultAddress,
    expectedAmount,
    expectedReference,
  } = params;

  const cleanSig = signature.trim();
  if (!isValidSolanaSignature(cleanSig)) {
    return {
      verified: false,
      reason: "Invalid Solana transaction signature format.",
    };
  }

  if (!isValidSolanaAddress(expectedVaultAddress)) {
    return {
      verified: false,
      reason: "Order escrow vault address is not a valid Solana public key.",
    };
  }

  if (!Number.isFinite(expectedAmount) || expectedAmount <= 0) {
    return {
      verified: false,
      reason: "Expected escrow deposit amount must be positive.",
    };
  }

  let tx: ParsedTransactionWithMeta | null;
  try {
    const connection = getConnection(network);
    tx = await connection.getParsedTransaction(cleanSig, {
      maxSupportedTransactionVersion: 0,
      commitment: "confirmed",
    });
  } catch (err) {
    return {
      verified: false,
      reason:
        err instanceof Error
          ? `Solana RPC error (${network}): ${err.message}`
          : `Failed to query Solana ${network} RPC.`,
    };
  }

  if (!tx) {
    return {
      verified: false,
      reason: `Transaction not found or not yet confirmed on ${
        network === "devnet" ? "Solana Devnet" : "Solana Mainnet"
      }.`,
    };
  }

  if (tx.meta?.err !== null && tx.meta?.err !== undefined) {
    return {
      verified: false,
      reason: "The Solana transaction failed on-chain.",
    };
  }

  const accountKeys = extractAccountKeyStrings(tx);

  if (expectedReference && expectedReference.trim()) {
    const ref = expectedReference.trim();
    if (!accountKeys.includes(ref)) {
      return {
        verified: false,
        reason:
          "Transaction does not include this order's Solana Pay reference key.",
      };
    }
  }

  const vault = expectedVaultAddress.trim();
  const parsedInstructions = collectAllParsedInstructions(tx);

  if (tokenSymbol === "SOL") {
    const expectedLamports = BigInt(
      Math.round(expectedAmount * LAMPORTS_PER_SOL)
    );
    const vaultIdx = accountKeys.indexOf(vault);
    let balanceDeltaLamports = BigInt(0);

    if (
      vaultIdx >= 0 &&
      tx.meta?.preBalances &&
      tx.meta?.postBalances &&
      vaultIdx < tx.meta.preBalances.length &&
      vaultIdx < tx.meta.postBalances.length
    ) {
      const delta =
        BigInt(tx.meta.postBalances[vaultIdx]) -
        BigInt(tx.meta.preBalances[vaultIdx]);
      if (delta > BigInt(0)) {
        balanceDeltaLamports = delta;
      }
    }

    let transferLamports = BigInt(0);
    for (const ix of parsedInstructions) {
      if (ix.program === "system") {
        const parsed = ix.parsed as {
          type?: string;
          info?: { destination?: string; lamports?: number | string };
        };
        if (
          (parsed?.type === "transfer" || parsed?.type === "transferWithSeed") &&
          parsed.info?.destination === vault &&
          parsed.info?.lamports !== undefined
        ) {
          transferLamports += BigInt(Math.round(Number(parsed.info.lamports)));
        }
      }
    }

    const actualLamports =
      balanceDeltaLamports > transferLamports
        ? balanceDeltaLamports
        : transferLamports;
    const actualAmount = Number(actualLamports) / LAMPORTS_PER_SOL;

    // Allow 1 lamport rounding tolerance for JS decimal arithmetic
    if (actualLamports + BigInt(1) < expectedLamports) {
      return {
        verified: false,
        actualAmount,
        reason: `Insufficient SOL received by vault. Expected ${expectedAmount} SOL, received ${actualAmount.toFixed(9).replace(/\.?0+$/, "")} SOL.`,
      };
    }

    return { verified: true, actualAmount };
  }

  // SPL USDC verification (cluster-specific mint + integer atomic units)
  const usdcMint = getUsdcMint(network);
  const expectedRaw = BigInt(
    Math.round(expectedAmount * 10 ** USDC_DECIMALS)
  );
  const preTokens = tx.meta?.preTokenBalances ?? [];
  const postTokens = tx.meta?.postTokenBalances ?? [];

  const preByIndex = new Map<number, bigint>();
  for (const bal of preTokens) {
    if (bal.mint === usdcMint && bal.owner === vault) {
      preByIndex.set(bal.accountIndex, BigInt(bal.uiTokenAmount.amount || "0"));
    }
  }

  let deltaRaw = BigInt(0);
  const vaultTokenAccountAddresses = new Set<string>();
  try {
    const vaultAta = getAssociatedTokenAddressSync(
      new PublicKey(usdcMint),
      new PublicKey(vault),
      true
    ).toBase58();
    vaultTokenAccountAddresses.add(vaultAta);
  } catch {
    // Ignore ATA derivation edge case
  }

  for (const bal of postTokens) {
    if (bal.mint === usdcMint && bal.owner === vault) {
      const acctKey = accountKeys[bal.accountIndex];
      if (acctKey) vaultTokenAccountAddresses.add(acctKey);
      const postVal = BigInt(bal.uiTokenAmount.amount || "0");
      const preVal = preByIndex.get(bal.accountIndex) ?? BigInt(0);
      if (postVal > preVal) {
        deltaRaw += postVal - preVal;
      }
    }
  }

  let ixTransferRaw = BigInt(0);
  for (const ix of parsedInstructions) {
    if (ix.program === "spl-token") {
      const parsed = ix.parsed as {
        type?: string;
        info?: {
          destination?: string;
          amount?: string;
          mint?: string;
          tokenAmount?: { amount?: string };
        };
      };
      const dest = parsed?.info?.destination;
      if (!dest || !vaultTokenAccountAddresses.has(dest)) continue;

      if (parsed.type === "transfer" && parsed.info?.amount) {
        ixTransferRaw += BigInt(parsed.info.amount);
      } else if (
        parsed.type === "transferChecked" &&
        parsed.info?.tokenAmount?.amount &&
        (!parsed.info.mint || parsed.info.mint === usdcMint)
      ) {
        ixTransferRaw += BigInt(parsed.info.tokenAmount.amount);
      }
    }
  }

  const actualRaw = deltaRaw > ixTransferRaw ? deltaRaw : ixTransferRaw;
  const actualAmount = Number(actualRaw) / 10 ** USDC_DECIMALS;

  if (actualRaw + BigInt(1) < expectedRaw) {
    const foundAny = vaultTokenAccountAddresses.size > 0 && actualRaw > BigInt(0);
    return {
      verified: false,
      actualAmount,
      reason: foundAny
        ? `Insufficient USDC received by vault. Expected ${expectedAmount} USDC, received ${actualAmount.toFixed(6).replace(/\.?0+$/, "")} USDC.`
        : `No USDC (${usdcMint.slice(0, 6)}…) deposit to the Arbivo vault was found in this transaction on ${
            network === "devnet" ? "Solana Devnet" : "Solana Mainnet"
          }.`,
    };
  }

  return { verified: true, actualAmount };
}
