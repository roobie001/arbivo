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

function getConnection(network: SolanaNetwork): Connection {
  return new Connection(getSolanaRpcUrl(network), "confirmed");
}

function extractAccountKeyStrings(tx: ParsedTransactionWithMeta): string[] {
  const keys = tx.transaction.message.accountKeys.map((k) =>
    typeof k === "string" ? k : "pubkey" in k ? k.pubkey.toBase58() : String(k)
  );
  const loadedWritable = tx.meta?.loadedAddresses?.writable?.map((k) =>
    k.toBase58()
  ) ?? [];
  const loadedReadonly = tx.meta?.loadedAddresses?.readonly?.map((k) =>
    k.toBase58()
  ) ?? [];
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
 * Polls Solana RPC for a confirmed transaction referencing the order's unique tracking public key.
 */
export async function findPaymentSignatureByReference(
  referencePubkey: string,
  network: SolanaNetwork
): Promise<string | null> {
  if (!isValidSolanaAddress(referencePubkey)) {
    return null;
  }

  try {
    const connection = getConnection(network);
    const signatures = await connection.getSignaturesForAddress(
      new PublicKey(referencePubkey.trim()),
      { limit: 5 },
      "confirmed"
    );

    const confirmed = signatures.find((entry) => entry.err === null);
    return confirmed ? confirmed.signature : null;
  } catch (err) {
    console.warn("[solana-verifier] findPaymentSignatureByReference error:", err);
    return null;
  }
}

/**
 * Verifies on-chain that a Solana transaction transferred at least `expectedAmount`
 * of `tokenSymbol` (SOL or cluster USDC) into `expectedVaultAddress`.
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

  if (tokenSymbol === "SOL") {
    const epsilon = 1e-6;
    const vaultIdx = accountKeys.indexOf(vault);
    let balanceDeltaSol = 0;

    if (
      vaultIdx >= 0 &&
      tx.meta?.preBalances &&
      tx.meta?.postBalances &&
      vaultIdx < tx.meta.preBalances.length &&
      vaultIdx < tx.meta.postBalances.length
    ) {
      const deltaLamports =
        tx.meta.postBalances[vaultIdx] - tx.meta.preBalances[vaultIdx];
      balanceDeltaSol = deltaLamports / LAMPORTS_PER_SOL;
    }

    let transferLamports = 0;
    for (const ix of collectAllParsedInstructions(tx)) {
      if (ix.program === "system") {
        const parsed = ix.parsed as {
          type?: string;
          info?: { destination?: string; lamports?: number };
        };
        if (
          parsed?.type === "transfer" &&
          parsed.info?.destination === vault &&
          typeof parsed.info?.lamports === "number"
        ) {
          transferLamports += parsed.info.lamports;
        }
      }
    }
    const parsedTransferSol = transferLamports / LAMPORTS_PER_SOL;
    const actualAmount = Math.max(balanceDeltaSol, parsedTransferSol);

    if (actualAmount + epsilon < expectedAmount) {
      return {
        verified: false,
        actualAmount,
        reason: `Insufficient SOL received by vault. Expected ${expectedAmount} SOL, received ${actualAmount.toFixed(6)} SOL.`,
      };
    }

    return { verified: true, actualAmount };
  }

  // SPL USDC verification
  const epsilon = 1e-5;
  const usdcMint = getUsdcMint(network);
  const preTokens = tx.meta?.preTokenBalances ?? [];
  const postTokens = tx.meta?.postTokenBalances ?? [];

  const preByIndex = new Map<number, bigint>();
  for (const bal of preTokens) {
    if (bal.mint === usdcMint && bal.owner === vault) {
      preByIndex.set(bal.accountIndex, BigInt(bal.uiTokenAmount.amount || "0"));
    }
  }

  let deltaRaw = BigInt(0);
  let foundVaultTokenAccount = false;
  for (const bal of postTokens) {
    if (bal.mint === usdcMint && bal.owner === vault) {
      foundVaultTokenAccount = true;
      const postVal = BigInt(bal.uiTokenAmount.amount || "0");
      const preVal = preByIndex.get(bal.accountIndex) ?? BigInt(0);
      if (postVal > preVal) {
        deltaRaw += postVal - preVal;
      }
    }
  }

  const actualAmount = Number(deltaRaw) / 10 ** USDC_DECIMALS;

  if (!foundVaultTokenAccount || actualAmount + epsilon < expectedAmount) {
    return {
      verified: false,
      actualAmount,
      reason: foundVaultTokenAccount
        ? `Insufficient USDC received by vault. Expected ${expectedAmount} USDC, received ${actualAmount.toFixed(4)} USDC.`
        : `No USDC (${usdcMint.slice(0, 6)}…) deposit to the Arbivo vault was found in this transaction on ${
            network === "devnet" ? "Solana Devnet" : "Solana Mainnet"
          }.`,
    };
  }

  return { verified: true, actualAmount };
}
