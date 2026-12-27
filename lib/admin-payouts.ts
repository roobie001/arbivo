import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { enforceOrderRateLimits } from "@/lib/rate-limit";
import { isValidUuid, safeEqual } from "@/lib/server-auth";
import {
  getArbivoVaultAddress,
  getSolanaRpcUrl,
  getUsdcMint,
  isValidSolanaAddress,
  isValidSolanaSignature,
  normalizeSolanaNetwork,
  normalizeTokenSymbol,
  USDC_DECIMALS,
  type SolanaNetwork,
  type TokenSymbol,
} from "@/lib/solana";
import {
  disburseSolanaVaultPayout,
  isVaultPayoutConfigured,
} from "@/lib/solana-payout";
import { mergeOrderMetadata, parseOrderMetadata } from "@/lib/storage";
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  type ParsedInstruction,
  type ParsedTransactionWithMeta,
  type PartiallyDecodedInstruction,
} from "@solana/web3.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";

const STALE_STARTED_MS = 10 * 60 * 1000;
const RETRY_CHECK_WINDOW_MS = 2 * 60 * 1000;

export type PayoutAttemptStatus = "started" | "succeeded" | "failed" | "unknown";

export interface PayoutAttemptRow {
  id: string;
  order_id: string;
  attempt_number: number;
  status: PayoutAttemptStatus;
  txid: string | null;
  error_message: string | null;
  acted_by: string;
  created_at: string;
  updated_at: string;
}

export interface PayoutAuditRow {
  id: string;
  order_id: string | null;
  acted_by: string;
  action: string;
  result: string;
  txid: string | null;
  details: Record<string, unknown> | null;
  created_at: string;
}

export interface AdminOrderRow {
  id: string;
  status: string;
  amount: number;
  delivery_fee: number | null;
  token_symbol: string | null;
  network: string | null;
  vendor_address: string;
  seller_wallet_address: string | null;
  escrow_vault_address: string;
  deposit_txid: string | null;
  fund_txid: string | null;
  release_txid: string | null;
  delivery_notes: string | null;
  created_at: string;
  released_at: string | null;
}

export interface AdminAuthResult {
  ok: true;
  actedBy: string;
}

export interface AdminAuthError {
  ok: false;
  response: NextResponse;
}

export function authenticateAdminRequest(
  request: NextRequest
): AdminAuthResult | AdminAuthError {
  const configuredSecret = process.env.ADMIN_API_SECRET?.trim();
  if (!configuredSecret) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          success: false,
          error: "Admin payout recovery is unavailable: ADMIN_API_SECRET is not configured.",
        },
        { status: 503 }
      ),
    };
  }

  const headerSecret = request.headers.get("x-admin-secret")?.trim() ?? "";
  const authHeader = request.headers.get("authorization")?.trim() ?? "";
  const bearerSecret = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const candidateSecret = headerSecret || bearerSecret;

  if (!candidateSecret || !safeEqual(candidateSecret, configuredSecret)) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: "Unauthorized admin request." },
        { status: 401 }
      ),
    };
  }

  const rawActor = request.headers.get("x-admin-actor")?.trim() ?? "";
  const sanitizedActor =
    rawActor.replace(/[^a-zA-Z0-9._:@-]/g, "").slice(0, 64) || "admin";

  return { ok: true, actedBy: `admin:${sanitizedActor}` };
}

export function enforceAdminRateLimit(
  request: NextRequest,
  routeName: string,
  orderId = "global"
): NextResponse | null {
  return enforceOrderRateLimits({
    request,
    routeName: `admin-payouts:${routeName}`,
    orderId,
    perIpLimit: 30,
    perOrderLimit: 15,
    windowMs: 60_000,
  });
}

function classifyFailureStatus(err: unknown): "failed" | "unknown" {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("abort") ||
    msg.includes("confirm") ||
    msg.includes("blockheight") ||
    msg.includes("econnreset") ||
    msg.includes("etimedout") ||
    msg.includes("fetch failed") ||
    msg.includes("network") ||
    msg.includes("503") ||
    msg.includes("502") ||
    msg.includes("429")
  ) {
    return "unknown";
  }
  return "failed";
}

function extractAccountKeys(
  tx: ParsedTransactionWithMeta
): Array<{ address: string; signer: boolean }> {
  return tx.transaction.message.accountKeys.map((k) => {
    if (typeof k === "string") return { address: k, signer: false };
    if ("pubkey" in k) {
      return { address: k.pubkey.toBase58(), signer: Boolean(k.signer) };
    }
    return { address: String(k), signer: false };
  });
}

function isParsedIx(
  ix: ParsedInstruction | PartiallyDecodedInstruction
): ix is ParsedInstruction {
  return "parsed" in ix && ix.parsed !== undefined;
}

function collectParsedInstructions(
  tx: ParsedTransactionWithMeta
): ParsedInstruction[] {
  const out: ParsedInstruction[] = [];
  for (const ix of tx.transaction.message.instructions) {
    if (isParsedIx(ix)) out.push(ix);
  }
  for (const inner of tx.meta?.innerInstructions ?? []) {
    for (const ix of inner.instructions) {
      if (isParsedIx(ix)) out.push(ix);
    }
  }
  return out;
}

export interface FindOutgoingPayoutParams {
  network: SolanaNetwork;
  tokenSymbol: TokenSymbol;
  vaultAddress: string;
  sellerWalletAddress: string;
  expectedAmount: number;
  minReleaseTimeSec: number;
  excludeTxids?: Set<string>;
}

export interface FindOutgoingPayoutResult {
  found: boolean;
  txid: string | null;
  blockTime?: number | null;
}

/**
 * Inspects confirmed transactions signed by the Arbivo vault wallet after `minReleaseTimeSec`
 * to find an exact outgoing SOL or USDC payout to `sellerWalletAddress`.
 */
export async function findOutgoingVaultPayout(
  params: FindOutgoingPayoutParams
): Promise<FindOutgoingPayoutResult> {
  const {
    network,
    tokenSymbol,
    vaultAddress,
    sellerWalletAddress,
    expectedAmount,
    minReleaseTimeSec,
    excludeTxids,
  } = params;

  if (
    !isValidSolanaAddress(vaultAddress) ||
    !isValidSolanaAddress(sellerWalletAddress) ||
    !Number.isFinite(expectedAmount) ||
    expectedAmount <= 0
  ) {
    return { found: false, txid: null };
  }

  const connection = new Connection(getSolanaRpcUrl(network), {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
  });

  const sigEntries = await connection.getSignaturesForAddress(
    new PublicKey(vaultAddress.trim()),
    { limit: 25 },
    "confirmed"
  );

  const minBlockSec = Math.max(0, minReleaseTimeSec - 5);
  const candidates = sigEntries.filter((entry) => {
    if (entry.err !== null) return false;
    if (excludeTxids?.has(entry.signature)) return false;
    if (typeof entry.blockTime === "number" && entry.blockTime < minBlockSec) {
      return false;
    }
    return true;
  });

  const vault = vaultAddress.trim();
  const seller = sellerWalletAddress.trim();

  for (const entry of candidates) {
    const tx = await connection.getParsedTransaction(entry.signature, {
      maxSupportedTransactionVersion: 0,
      commitment: "confirmed",
    });
    if (!tx || tx.meta?.err !== null) continue;
    if (typeof tx.blockTime === "number" && tx.blockTime < minBlockSec) {
      continue;
    }

    const keys = extractAccountKeys(tx);
    const vaultSigned = keys.some((k) => k.address === vault && k.signer);
    if (!vaultSigned) continue;

    const instructions = collectParsedInstructions(tx);

    if (tokenSymbol === "SOL") {
      const expectedLamports = BigInt(
        Math.round(expectedAmount * LAMPORTS_PER_SOL)
      );
      let transferredLamports = BigInt(0);
      for (const ix of instructions) {
        if (ix.program === "system") {
          const parsed = ix.parsed as {
            type?: string;
            info?: {
              source?: string;
              destination?: string;
              lamports?: number | string;
            };
          };
          if (
            (parsed?.type === "transfer" ||
              parsed?.type === "transferWithSeed") &&
            parsed.info?.source === vault &&
            parsed.info?.destination === seller &&
            parsed.info?.lamports !== undefined
          ) {
            transferredLamports += BigInt(
              Math.round(Number(parsed.info.lamports))
            );
          }
        }
      }

      const diff =
        transferredLamports >= expectedLamports
          ? transferredLamports - expectedLamports
          : expectedLamports - transferredLamports;
      if (transferredLamports > BigInt(0) && diff <= BigInt(1)) {
        return {
          found: true,
          txid: entry.signature,
          blockTime: tx.blockTime ?? null,
        };
      }
      continue;
    }

    // SPL USDC outgoing transfer check
    const usdcMint = getUsdcMint(network);
    const expectedRaw = BigInt(
      Math.round(expectedAmount * 10 ** USDC_DECIMALS)
    );
    const preTokens = tx.meta?.preTokenBalances ?? [];
    const postTokens = tx.meta?.postTokenBalances ?? [];

    const sumOwner = (
      balances: typeof preTokens,
      owner: string
    ): Map<number, bigint> => {
      const byIdx = new Map<number, bigint>();
      for (const bal of balances) {
        if (bal.mint === usdcMint && bal.owner === owner) {
          byIdx.set(
            bal.accountIndex,
            BigInt(bal.uiTokenAmount.amount || "0")
          );
        }
      }
      return byIdx;
    };

    const preVault = sumOwner(preTokens, vault);
    const postVault = sumOwner(postTokens, vault);
    const preSeller = sumOwner(preTokens, seller);
    const postSeller = sumOwner(postTokens, seller);

    let vaultOut = BigInt(0);
    for (const [idx, preAmt] of preVault.entries()) {
      const postAmt = postVault.get(idx) ?? BigInt(0);
      if (preAmt > postAmt) vaultOut += preAmt - postAmt;
    }

    let sellerIn = BigInt(0);
    for (const [idx, postAmt] of postSeller.entries()) {
      const preAmt = preSeller.get(idx) ?? BigInt(0);
      if (postAmt > preAmt) sellerIn += postAmt - preAmt;
    }

    const absDiff = (a: bigint, b: bigint) => (a >= b ? a - b : b - a);
    if (
      seller !== vault &&
      vaultOut > BigInt(0) &&
      sellerIn > BigInt(0) &&
      absDiff(vaultOut, expectedRaw) <= BigInt(1) &&
      absDiff(sellerIn, expectedRaw) <= BigInt(1)
    ) {
      return {
        found: true,
        txid: entry.signature,
        blockTime: tx.blockTime ?? null,
      };
    }
  }

  return { found: false, txid: null };
}

export interface AdminPayoutDeps {
  admin: SupabaseClient;
  getVaultAddress: () => string;
  isPayoutConfigured: () => boolean;
  findOutgoingPayout: (
    params: FindOutgoingPayoutParams
  ) => Promise<FindOutgoingPayoutResult>;
  sendVaultPayout: (params: {
    network: SolanaNetwork;
    tokenSymbol: TokenSymbol;
    sellerWalletAddress: string;
    amount: number;
  }) => Promise<{ signature: string }>;
  now: () => Date;
}

export function getDefaultAdminPayoutDeps(): AdminPayoutDeps {
  return {
    admin: getSupabaseAdmin(),
    getVaultAddress: getArbivoVaultAddress,
    isPayoutConfigured: isVaultPayoutConfigured,
    findOutgoingPayout: findOutgoingVaultPayout,
    sendVaultPayout: disburseSolanaVaultPayout,
    now: () => new Date(),
  };
}

export async function writePayoutAuditLog(
  admin: SupabaseClient,
  entry: {
    orderId: string | null;
    actedBy: string;
    action: string;
    result: string;
    txid?: string | null;
    details?: Record<string, unknown> | null;
  }
): Promise<void> {
  const { error } = await admin.from("payout_audit_logs").insert({
    order_id: entry.orderId,
    acted_by: entry.actedBy,
    action: entry.action,
    result: entry.result,
    txid: entry.txid ?? null,
    details: entry.details ?? null,
  });
  if (error) {
    console.error("[admin/payouts] audit log insert failed:", error.message);
  }
}

export interface AdminActionResponse {
  status: number;
  body: Record<string, unknown>;
}

export async function listStuckPayouts(
  actedBy: string,
  deps: AdminPayoutDeps = getDefaultAdminPayoutDeps()
): Promise<AdminActionResponse> {
  const nowDate = deps.now();
  const staleCutoffIso = new Date(
    nowDate.getTime() - STALE_STARTED_MS
  ).toISOString();

  const [releasedRes, staleStartedRes] = await Promise.all([
    deps.admin
      .from("escrow_orders")
      .select(
        "id, status, amount, delivery_fee, token_symbol, network, vendor_address, seller_wallet_address, escrow_vault_address, release_txid, created_at, released_at"
      )
      .eq("status", "FUNDS_RELEASED")
      .is("release_txid", null)
      .order("created_at", { ascending: false })
      .limit(100),
    deps.admin
      .from("payout_attempts")
      .select("order_id")
      .eq("status", "started")
      .lt("created_at", staleCutoffIso),
  ]);

  if (releasedRes.error) {
    await writePayoutAuditLog(deps.admin, {
      orderId: null,
      actedBy,
      action: "list_stuck",
      result: "error",
      details: { error: releasedRes.error.message },
    });
    return {
      status: 500,
      body: { success: false, error: "Failed to query stuck payout orders." },
    };
  }

  const orderMap = new Map<
    string,
    Omit<AdminOrderRow, "deposit_txid" | "fund_txid" | "delivery_notes">
  >();
  for (const row of releasedRes.data ?? []) {
    orderMap.set(row.id, row);
  }

  const staleOrderIds = Array.from(
    new Set((staleStartedRes.data ?? []).map((r) => r.order_id as string))
  ).filter((id) => !orderMap.has(id));

  if (staleOrderIds.length > 0) {
    const { data: extraOrders } = await deps.admin
      .from("escrow_orders")
      .select(
        "id, status, amount, delivery_fee, token_symbol, network, vendor_address, seller_wallet_address, escrow_vault_address, release_txid, created_at, released_at"
      )
      .in("id", staleOrderIds);

    for (const row of extraOrders ?? []) {
      orderMap.set(row.id, row);
    }
  }

  const allOrderIds = Array.from(orderMap.keys());
  const attemptsByOrder = new Map<string, PayoutAttemptRow[]>();

  if (allOrderIds.length > 0) {
    const { data: attempts } = await deps.admin
      .from("payout_attempts")
      .select(
        "id, order_id, attempt_number, status, txid, error_message, acted_by, created_at, updated_at"
      )
      .in("order_id", allOrderIds)
      .order("attempt_number", { ascending: true });

    for (const att of (attempts ?? []) as PayoutAttemptRow[]) {
      const list = attemptsByOrder.get(att.order_id) ?? [];
      list.push(att);
      attemptsByOrder.set(att.order_id, list);
    }
  }

  const stuckOrders = Array.from(orderMap.values()).map((ord) => {
    const attempts = attemptsByOrder.get(ord.id) ?? [];
    const hasStaleStarted = attempts.some(
      (a) =>
        a.status === "started" &&
        new Date(a.created_at).getTime() < nowDate.getTime() - STALE_STARTED_MS
    );
    return {
      id: ord.id,
      status: ord.status,
      amount: Number(ord.amount),
      delivery_fee: Number(ord.delivery_fee || 0),
      total_payout: Number(ord.amount) + Number(ord.delivery_fee || 0),
      token_symbol: normalizeTokenSymbol(ord.token_symbol),
      network: normalizeSolanaNetwork(ord.network),
      destination_wallet: ord.seller_wallet_address || ord.vendor_address,
      escrow_vault_address: ord.escrow_vault_address,
      release_txid: ord.release_txid,
      created_at: ord.created_at,
      released_at: ord.released_at,
      has_stale_started_attempt: hasStaleStarted,
      attempts,
    };
  });

  await writePayoutAuditLog(deps.admin, {
    orderId: null,
    actedBy,
    action: "list_stuck",
    result: "ok",
    details: { count: stuckOrders.length },
  });

  return {
    status: 200,
    body: {
      success: true,
      count: stuckOrders.length,
      orders: stuckOrders,
    },
  };
}

function resolveMinReleaseTimeSec(
  order: AdminOrderRow,
  attempts: PayoutAttemptRow[]
): number {
  if (order.released_at) {
    const ms = Date.parse(order.released_at);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  if (attempts.length > 0) {
    const earliest = attempts[0]?.created_at;
    const ms = earliest ? Date.parse(earliest) : NaN;
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  const { metadata } = parseOrderMetadata(order.delivery_notes);
  if (metadata.settled_at) {
    const ms = Date.parse(metadata.settled_at);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  return Math.floor(Date.parse(order.created_at) / 1000);
}

export async function checkOrderPayoutOnChain(
  orderId: string,
  actedBy: string,
  deps: AdminPayoutDeps = getDefaultAdminPayoutDeps()
): Promise<AdminActionResponse> {
  if (!isValidUuid(orderId)) {
    return { status: 404, body: { success: false, error: "Order not found." } };
  }

  const { data: order, error } = await deps.admin
    .from("escrow_orders")
    .select(
      "id, status, amount, delivery_fee, token_symbol, network, vendor_address, seller_wallet_address, escrow_vault_address, deposit_txid, fund_txid, release_txid, delivery_notes, created_at, released_at"
    )
    .eq("id", orderId)
    .maybeSingle();

  if (error || !order) {
    await writePayoutAuditLog(deps.admin, {
      orderId: null,
      actedBy,
      action: "check",
      result: "not_found_order",
      details: { requestedOrderId: orderId },
    });
    return {
      status: error ? 500 : 404,
      body: { success: false, error: error?.message || "Order not found." },
    };
  }

  const typedOrder = order as AdminOrderRow;
  if (typedOrder.status !== "FUNDS_RELEASED") {
    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "check",
      result: "rejected",
      details: { reason: `Invalid status ${typedOrder.status}` },
    });
    return {
      status: 409,
      body: {
        success: false,
        error: `Order is ${typedOrder.status}, not FUNDS_RELEASED.`,
      },
    };
  }

  if (typedOrder.release_txid) {
    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "check",
      result: "found",
      txid: typedOrder.release_txid,
      details: { alreadyRecorded: true },
    });
    return {
      status: 200,
      body: {
        success: true,
        orderId,
        found: true,
        txid: typedOrder.release_txid,
        alreadyRecorded: true,
      },
    };
  }

  const { data: attempts } = await deps.admin
    .from("payout_attempts")
    .select(
      "id, order_id, attempt_number, status, txid, error_message, acted_by, created_at, updated_at"
    )
    .eq("order_id", orderId)
    .order("attempt_number", { ascending: true });

  const attemptRows = (attempts ?? []) as PayoutAttemptRow[];
  const minReleaseTimeSec = resolveMinReleaseTimeSec(typedOrder, attemptRows);
  const network = normalizeSolanaNetwork(typedOrder.network);
  const tokenSymbol = normalizeTokenSymbol(typedOrder.token_symbol);
  const sellerWalletAddress =
    typedOrder.seller_wallet_address || typedOrder.vendor_address;
  const totalAmount =
    Number(typedOrder.amount) + Number(typedOrder.delivery_fee || 0);
  const vaultAddress = deps.getVaultAddress();

  // Exclude deposit signatures and release signatures already claimed by other orders
  const { data: usedReleases } = await deps.admin
    .from("escrow_orders")
    .select("release_txid")
    .not("release_txid", "is", null)
    .neq("id", orderId)
    .limit(100);

  const excludeTxids = new Set<string>();
  if (typedOrder.deposit_txid) excludeTxids.add(typedOrder.deposit_txid);
  if (typedOrder.fund_txid) excludeTxids.add(typedOrder.fund_txid);
  for (const row of usedReleases ?? []) {
    if (row.release_txid) excludeTxids.add(row.release_txid as string);
  }

  let checkResult: FindOutgoingPayoutResult;
  try {
    checkResult = await deps.findOutgoingPayout({
      network,
      tokenSymbol,
      vaultAddress,
      sellerWalletAddress,
      expectedAmount: totalAmount,
      minReleaseTimeSec,
      excludeTxids,
    });
  } catch (err) {
    const reason =
      err instanceof Error ? err.message : "Solana RPC payout lookup failed.";
    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "check",
      result: "error",
      details: { error: reason },
    });
    return {
      status: 502,
      body: { success: false, error: reason },
    };
  }

  const checkedAt = deps.now().toISOString();
  await writePayoutAuditLog(deps.admin, {
    orderId,
    actedBy,
    action: "check",
    result: checkResult.found ? "found" : "not_found",
    txid: checkResult.txid,
    details: {
      checkedAt,
      network,
      tokenSymbol,
      expectedAmount: totalAmount,
      sellerWalletAddress,
      minReleaseTimeSec,
    },
  });

  return {
    status: 200,
    body: {
      success: true,
      orderId,
      found: checkResult.found,
      txid: checkResult.txid,
      checkedAt,
    },
  };
}

export async function confirmCheckedPayout(
  orderId: string,
  actedBy: string,
  deps: AdminPayoutDeps = getDefaultAdminPayoutDeps()
): Promise<AdminActionResponse> {
  if (!isValidUuid(orderId)) {
    return { status: 404, body: { success: false, error: "Order not found." } };
  }

  const { data: order, error } = await deps.admin
    .from("escrow_orders")
    .select(
      "id, status, amount, delivery_fee, token_symbol, network, vendor_address, seller_wallet_address, escrow_vault_address, deposit_txid, fund_txid, release_txid, delivery_notes, created_at, released_at"
    )
    .eq("id", orderId)
    .maybeSingle();

  if (error || !order) {
    return {
      status: error ? 500 : 404,
      body: { success: false, error: error?.message || "Order not found." },
    };
  }

  const typedOrder = order as AdminOrderRow;
  if (typedOrder.status !== "FUNDS_RELEASED") {
    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "confirm",
      result: "rejected",
      details: { reason: `Order status is ${typedOrder.status}` },
    });
    return {
      status: 409,
      body: {
        success: false,
        error: `Order is ${typedOrder.status}, not FUNDS_RELEASED.`,
      },
    };
  }

  if (typedOrder.release_txid) {
    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "confirm",
      result: "rejected",
      txid: typedOrder.release_txid,
      details: { reason: "release_txid already recorded" },
    });
    return {
      status: 409,
      body: {
        success: false,
        error: "Order already has a recorded release_txid.",
      },
    };
  }

  const { data: latestCheck } = await deps.admin
    .from("payout_audit_logs")
    .select("id, result, txid, created_at")
    .eq("order_id", orderId)
    .eq("action", "check")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (
    !latestCheck ||
    latestCheck.result !== "found" ||
    !latestCheck.txid ||
    !isValidSolanaSignature(latestCheck.txid)
  ) {
    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "confirm",
      result: "rejected",
      details: { reason: "No matching outgoing payout found by check" },
    });
    return {
      status: 409,
      body: {
        success: false,
        error:
          "Run POST /check first and confirm a matching outgoing payout transaction was found.",
      },
    };
  }

  const matchedTxid = latestCheck.txid;

  const { data: otherOrderUsage } = await deps.admin
    .from("escrow_orders")
    .select("id")
    .eq("release_txid", matchedTxid)
    .neq("id", orderId)
    .limit(1);

  if (otherOrderUsage && otherOrderUsage.length > 0) {
    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "confirm",
      result: "rejected",
      txid: matchedTxid,
      details: { reason: "txid already used on another order" },
    });
    return {
      status: 409,
      body: {
        success: false,
        error: "Transaction signature is already assigned to another order.",
      },
    };
  }

  const nowIso = deps.now().toISOString();
  const updatedNotes = mergeOrderMetadata(typedOrder.delivery_notes, {
    payout_status: "SETTLED",
    settled_at: nowIso,
    payout_error: undefined,
  });

  const { data: updatedOrder, error: updateError } = await deps.admin
    .from("escrow_orders")
    .update({
      release_txid: matchedTxid,
      delivery_notes: updatedNotes,
    })
    .eq("id", orderId)
    .eq("status", "FUNDS_RELEASED")
    .is("release_txid", null)
    .select("id, release_txid")
    .maybeSingle();

  if (updateError || !updatedOrder) {
    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "confirm",
      result: "rejected",
      txid: matchedTxid,
      details: {
        reason: updateError?.message || "Order updated concurrently",
      },
    });
    return {
      status: 409,
      body: {
        success: false,
        error:
          updateError?.message ||
          "Order was already confirmed or modified concurrently.",
      },
    };
  }

  const { data: attempts } = await deps.admin
    .from("payout_attempts")
    .select("id, attempt_number, status")
    .eq("order_id", orderId)
    .order("attempt_number", { ascending: false });

  const attemptList = (attempts ?? []) as Array<{
    id: string;
    attempt_number: number;
    status: PayoutAttemptStatus;
  }>;
  const openAttempt =
    attemptList.find((a) => a.status === "started") ?? attemptList[0];

  if (openAttempt) {
    await deps.admin
      .from("payout_attempts")
      .update({
        status: "succeeded",
        txid: matchedTxid,
        error_message: null,
        updated_at: nowIso,
      })
      .eq("id", openAttempt.id);
  } else {
    await deps.admin.from("payout_attempts").insert({
      order_id: orderId,
      attempt_number: 1,
      status: "succeeded",
      txid: matchedTxid,
      acted_by: actedBy,
    });
  }

  await writePayoutAuditLog(deps.admin, {
    orderId,
    actedBy,
    action: "confirm",
    result: "succeeded",
    txid: matchedTxid,
    details: { confirmedAt: nowIso },
  });

  return {
    status: 200,
    body: {
      success: true,
      orderId,
      status: "FUNDS_RELEASED",
      release_txid: matchedTxid,
    },
  };
}

export async function retryOrderPayout(
  orderId: string,
  actedBy: string,
  deps: AdminPayoutDeps = getDefaultAdminPayoutDeps()
): Promise<AdminActionResponse> {
  if (!isValidUuid(orderId)) {
    return { status: 404, body: { success: false, error: "Order not found." } };
  }

  const { data: order, error } = await deps.admin
    .from("escrow_orders")
    .select(
      "id, status, amount, delivery_fee, token_symbol, network, vendor_address, seller_wallet_address, escrow_vault_address, deposit_txid, fund_txid, release_txid, delivery_notes, created_at, released_at"
    )
    .eq("id", orderId)
    .maybeSingle();

  if (error || !order) {
    return {
      status: error ? 500 : 404,
      body: { success: false, error: error?.message || "Order not found." },
    };
  }

  const typedOrder = order as AdminOrderRow;
  if (typedOrder.status !== "FUNDS_RELEASED" || typedOrder.release_txid) {
    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "retry",
      result: "rejected",
      txid: typedOrder.release_txid,
      details: {
        reason: `Order status=${typedOrder.status}, release_txid=${typedOrder.release_txid ? "present" : "null"}`,
      },
    });
    return {
      status: 409,
      body: {
        success: false,
        error:
          "Retry is only allowed on FUNDS_RELEASED orders with a null release_txid.",
      },
    };
  }

  const { data: attempts, error: attemptsErr } = await deps.admin
    .from("payout_attempts")
    .select(
      "id, order_id, attempt_number, status, txid, error_message, acted_by, created_at, updated_at"
    )
    .eq("order_id", orderId)
    .order("attempt_number", { ascending: false });

  if (attemptsErr) {
    return {
      status: 500,
      body: { success: false, error: "Failed to inspect payout attempts." },
    };
  }

  const attemptRows = (attempts ?? []) as PayoutAttemptRow[];
  const blockingAttempt = attemptRows.find(
    (a) => a.status === "succeeded" || a.status === "started"
  );
  if (blockingAttempt) {
    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "retry",
      result: "rejected",
      txid: blockingAttempt.txid,
      details: {
        reason: `Attempt #${blockingAttempt.attempt_number} is already ${blockingAttempt.status}`,
      },
    });
    return {
      status: 409,
      body: {
        success: false,
        error: `Retry refused: attempt #${blockingAttempt.attempt_number} is ${blockingAttempt.status}.`,
      },
    };
  }

  const { data: latestCheck } = await deps.admin
    .from("payout_audit_logs")
    .select("id, result, txid, created_at")
    .eq("order_id", orderId)
    .eq("action", "check")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const nowDate = deps.now();
  const checkAgeMs = latestCheck
    ? nowDate.getTime() - Date.parse(latestCheck.created_at)
    : Number.POSITIVE_INFINITY;

  if (!latestCheck || latestCheck.result !== "not_found" || checkAgeMs > RETRY_CHECK_WINDOW_MS) {
    const reason = !latestCheck
      ? "Run POST /check first before retrying."
      : latestCheck.result === "found"
        ? "Retry blocked: recent on-chain check found an outgoing payout. Run POST /confirm instead."
        : "Retry blocked: latest on-chain check is older than 2 minutes or errored. Run POST /check again.";
    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "retry",
      result: "rejected",
      txid: latestCheck?.txid ?? null,
      details: { reason },
    });
    return {
      status: 409,
      body: { success: false, error: reason },
    };
  }

  if (!deps.isPayoutConfigured()) {
    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "retry",
      result: "rejected",
      details: { reason: "ARBIVO_VAULT_SECRET_KEY is not configured" },
    });
    return {
      status: 503,
      body: {
        success: false,
        error: "Automated vault payout signer is not configured.",
      },
    };
  }

  const nextAttemptNumber = (attemptRows[0]?.attempt_number ?? 0) + 1;
  const { data: lockedAttempt, error: lockError } = await deps.admin
    .from("payout_attempts")
    .insert({
      order_id: orderId,
      attempt_number: nextAttemptNumber,
      status: "started",
      acted_by: actedBy,
    })
    .select("id, attempt_number")
    .single();

  if (lockError || !lockedAttempt) {
    const isConflict = lockError?.code === "23505";
    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "retry",
      result: "rejected",
      details: {
        reason: isConflict
          ? "Concurrent payout attempt already started"
          : lockError?.message || "Failed to acquire payout attempt lock",
      },
    });
    return {
      status: isConflict ? 409 : 500,
      body: {
        success: false,
        error: isConflict
          ? "Retry blocked: another payout attempt is already started."
          : lockError?.message || "Failed to acquire payout lock.",
      },
    };
  }

  const network = normalizeSolanaNetwork(typedOrder.network);
  const tokenSymbol = normalizeTokenSymbol(typedOrder.token_symbol);
  const sellerWalletAddress =
    typedOrder.seller_wallet_address || typedOrder.vendor_address;
  const totalAmount =
    Number(typedOrder.amount) + Number(typedOrder.delivery_fee || 0);

  let signature: string;
  try {
    const res = await deps.sendVaultPayout({
      network,
      tokenSymbol,
      sellerWalletAddress,
      amount: totalAmount,
    });
    signature = res.signature;
  } catch (err) {
    const reason =
      err instanceof Error ? err.message : "Automated Solana vault payout failed.";
    const failureStatus = classifyFailureStatus(err);
    const errNow = deps.now().toISOString();

    await deps.admin
      .from("payout_attempts")
      .update({
        status: failureStatus,
        error_message: reason,
        updated_at: errNow,
      })
      .eq("id", lockedAttempt.id);

    await deps.admin
      .from("escrow_orders")
      .update({
        delivery_notes: mergeOrderMetadata(typedOrder.delivery_notes, {
          payout_status: "FAILED",
          payout_error: reason,
        }),
      })
      .eq("id", orderId);

    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "retry",
      result: failureStatus,
      details: { attemptNumber: nextAttemptNumber, error: reason },
    });

    return {
      status: 502,
      body: {
        success: false,
        attemptNumber: nextAttemptNumber,
        attemptStatus: failureStatus,
        error: reason,
      },
    };
  }

  const doneNow = deps.now().toISOString();
  const settledNotes = mergeOrderMetadata(typedOrder.delivery_notes, {
    payout_status: "SETTLED",
    settled_at: doneNow,
    payout_error: undefined,
  });

  const { error: orderSaveErr } = await deps.admin
    .from("escrow_orders")
    .update({
      release_txid: signature,
      delivery_notes: settledNotes,
    })
    .eq("id", orderId)
    .eq("status", "FUNDS_RELEASED")
    .is("release_txid", null);

  if (orderSaveErr) {
    await deps.admin
      .from("payout_attempts")
      .update({
        status: "unknown",
        txid: signature,
        error_message: orderSaveErr.message,
        updated_at: doneNow,
      })
      .eq("id", lockedAttempt.id);

    await writePayoutAuditLog(deps.admin, {
      orderId,
      actedBy,
      action: "retry",
      result: "unknown",
      txid: signature,
      details: { error: orderSaveErr.message },
    });

    return {
      status: 500,
      body: {
        success: false,
        release_txid: signature,
        error: "Payout sent on-chain, but failed to update escrow_orders.release_txid.",
      },
    };
  }

  await deps.admin
    .from("payout_attempts")
    .update({
      status: "succeeded",
      txid: signature,
      updated_at: doneNow,
    })
    .eq("id", lockedAttempt.id);

  await writePayoutAuditLog(deps.admin, {
    orderId,
    actedBy,
    action: "retry",
    result: "succeeded",
    txid: signature,
    details: { attemptNumber: nextAttemptNumber },
  });

  return {
    status: 200,
    body: {
      success: true,
      orderId,
      attemptNumber: nextAttemptNumber,
      release_txid: signature,
      status: "FUNDS_RELEASED",
    },
  };
}
