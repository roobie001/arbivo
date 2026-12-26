import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import {
  isValidSolanaSignature,
  normalizeSolanaNetwork,
  normalizeTokenSymbol,
} from "@/lib/solana";
import {
  findPaymentSignaturesByReference,
  findVaultRecentConfirmedSignatures,
  verifySolanaEscrowDeposit,
} from "@/lib/solana-verifier";
import { authenticateOrderActor } from "@/lib/server-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const FUNDED_STATUSES = new Set([
  "HELD_IN_ESCROW",
  "DISPATCHED",
  "FUNDS_RELEASED",
]);

async function recordVerifiedDeposit(
  orderId: string,
  signature: string
): Promise<NextResponse> {
  const admin = getSupabaseAdmin();

  const { data: existingUsage, error: replayQueryError } = await admin
    .from("escrow_orders")
    .select("id")
    .or(`deposit_txid.eq.${signature},fund_txid.eq.${signature}`)
    .neq("id", orderId)
    .limit(1);

  if (replayQueryError) {
    console.error("[verify-payment] replay check failed:", replayQueryError);
    return NextResponse.json(
      { success: false, error: "Database error checking transaction signature." },
      { status: 500 }
    );
  }

  if (existingUsage && existingUsage.length > 0) {
    return NextResponse.json(
      {
        success: false,
        error: "Transaction signature already used for another order.",
      },
      { status: 409 }
    );
  }

  const now = new Date().toISOString();
  const { data: updated, error: updateError } = await admin
    .from("escrow_orders")
    .update({
      status: "HELD_IN_ESCROW",
      deposit_txid: signature,
      fund_txid: signature,
      funded_at: now,
      paid_at: now,
      confirmations: 1,
    })
    .eq("id", orderId)
    .in("status", ["PENDING_PAYMENT", "AWAITING_PAYMENT"])
    .select("id, status, deposit_txid, confirmations, network")
    .maybeSingle();

  if (updateError) {
    if (updateError.code === "23505") {
      return NextResponse.json(
        {
          success: false,
          error: "Transaction signature already used for another order.",
        },
        { status: 409 }
      );
    }
    console.error("[verify-payment] update error:", updateError);
    return NextResponse.json(
      {
        success: false,
        error: updateError.message || "Failed to record verified Solana deposit.",
      },
      { status: 500 }
    );
  }

  if (!updated) {
    const { data: latest } = await admin
      .from("escrow_orders")
      .select("status, deposit_txid, fund_txid, confirmations")
      .eq("id", orderId)
      .maybeSingle();

    if (latest && FUNDED_STATUSES.has(latest.status)) {
      const sig = latest.deposit_txid || latest.fund_txid || signature;
      return NextResponse.json({
        success: true,
        verified: true,
        status: latest.status,
        deposit_txid: sig,
        txid: sig,
        confirmations: latest.confirmations ?? 1,
      });
    }

    return NextResponse.json(
      {
        success: false,
        error: "Order state changed before deposit could be recorded.",
      },
      { status: 409 }
    );
  }

  return NextResponse.json({
    success: true,
    verified: true,
    status: "HELD_IN_ESCROW",
    deposit_txid: signature,
    txid: signature,
    confirmations: 1,
    network: updated.network,
  });
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  const { id } = await params;
  if (!id) {
    return NextResponse.json(
      { success: false, error: "Missing order ID." },
      { status: 400 }
    );
  }

  let admin;
  try {
    admin = getSupabaseAdmin();
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Supabase admin client is not configured.",
      },
      { status: 500 }
    );
  }

  const actor = await authenticateOrderActor(admin, request, id);
  if (actor.role !== "buyer") {
    return NextResponse.json(
      {
        success: false,
        error: "Buyer authorization key is required to verify payment.",
      },
      { status: 403 }
    );
  }

  const { data: order, error } = await admin
    .from("escrow_orders")
    .select(
      "id, status, amount, delivery_fee, network, token_symbol, reference_pubkey, escrow_vault_address, deposit_txid, fund_txid, funded_at, confirmations, created_at"
    )
    .eq("id", id)
    .maybeSingle();

  if (error || !order) {
    return NextResponse.json(
      { success: false, error: error?.message || "Order not found." },
      { status: error ? 500 : 404 }
    );
  }

  if (FUNDED_STATUSES.has(order.status)) {
    const sig = order.deposit_txid || order.fund_txid;
    return NextResponse.json({
      success: true,
      verified: true,
      status: order.status,
      deposit_txid: sig,
      txid: sig,
      confirmations: order.confirmations ?? 1,
    });
  }

  if (order.status === "DISPUTED") {
    return NextResponse.json(
      {
        success: false,
        verified: false,
        status: "DISPUTED",
        error: "Order is disputed and frozen.",
      },
      { status: 409 }
    );
  }

  const network = normalizeSolanaNetwork(order.network);
  const tokenSymbol = normalizeTokenSymbol(order.token_symbol);
  const totalAmount = Number(order.amount) + Number(order.delivery_fee || 0);
  const checkedSigs = new Set<string>();
  let lastRpcError: string | undefined;

  // 1. Primary lookup: by unique Solana Pay reference_pubkey
  if (order.reference_pubkey) {
    const refLookup = await findPaymentSignaturesByReference(
      order.reference_pubkey,
      network,
      5
    );
    if (refLookup.rpcError) lastRpcError = refLookup.rpcError;

    for (const signature of refLookup.signatures) {
      checkedSigs.add(signature);
      const verifyResult = await verifySolanaEscrowDeposit({
        signature,
        network,
        tokenSymbol,
        expectedVaultAddress: order.escrow_vault_address,
        expectedAmount: totalAmount,
        expectedReference: order.reference_pubkey,
      });

      if (verifyResult.verified) {
        return recordVerifiedDeposit(id, signature);
      }
    }
  }

  // 2. Fallback lookup: scan recent confirmed vault signatures when wallets strip `reference=`
  const createdMs = order.created_at
    ? new Date(order.created_at).getTime()
    : Date.now();
  const minBlockTimeSec = Math.floor(createdMs / 1000) - 120;

  const vaultLookup = await findVaultRecentConfirmedSignatures(
    order.escrow_vault_address,
    network,
    minBlockTimeSec,
    15
  );
  if (vaultLookup.rpcError && !lastRpcError) {
    lastRpcError = vaultLookup.rpcError;
  }

  const candidateSigs = vaultLookup.signatures.filter(
    (sig) => !checkedSigs.has(sig)
  );

  if (candidateSigs.length > 0) {
    // Filter out signatures already recorded on any order
    const { data: usedRows } = await admin
      .from("escrow_orders")
      .select("deposit_txid, fund_txid")
      .in("deposit_txid", candidateSigs);

    const usedSet = new Set<string>();
    for (const row of usedRows ?? []) {
      if (row.deposit_txid) usedSet.add(row.deposit_txid);
      if (row.fund_txid) usedSet.add(row.fund_txid);
    }

    for (const sig of candidateSigs) {
      if (usedSet.has(sig)) continue;
      const verifyResult = await verifySolanaEscrowDeposit({
        signature: sig,
        network,
        tokenSymbol,
        expectedVaultAddress: order.escrow_vault_address,
        expectedAmount: totalAmount,
        expectedReference: null,
      });

      if (verifyResult.verified) {
        return recordVerifiedDeposit(id, sig);
      }
    }
  }

  if (lastRpcError && candidateSigs.length === 0) {
    return NextResponse.json(
      {
        success: false,
        verified: false,
        status: order.status,
        network,
        error: `Solana ${network} RPC check failed: ${lastRpcError}`,
      },
      { status: 502, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }

  return NextResponse.json(
    {
      success: true,
      verified: false,
      status: order.status,
      listening: true,
      network,
    },
    { headers: { "Cache-Control": "no-store, max-age=0" } }
  );
}

export async function POST(request: NextRequest, { params }: RouteContext) {
  const { id } = await params;
  if (!id) {
    return NextResponse.json(
      { success: false, error: "Missing order ID." },
      { status: 400 }
    );
  }

  const body = (await request.json().catch(() => null)) as {
    signature?: string;
    txid?: string;
    buyerKey?: string;
  } | null;
  const rawSig = (body?.signature ?? body?.txid)?.trim();

  if (!rawSig || !isValidSolanaSignature(rawSig)) {
    return NextResponse.json(
      {
        success: false,
        error:
          "Please enter a valid base58 Solana transaction signature (64–88 characters).",
      },
      { status: 400 }
    );
  }

  let admin;
  try {
    admin = getSupabaseAdmin();
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Supabase admin client is not configured.",
      },
      { status: 500 }
    );
  }

  const actor = await authenticateOrderActor(admin, request, id, {
    bodyBuyerKey: body?.buyerKey,
  });
  if (actor.role !== "buyer") {
    return NextResponse.json(
      {
        success: false,
        error: "Buyer authorization key is required to verify payment.",
      },
      { status: 403 }
    );
  }

  const { data: order, error: fetchError } = await admin
    .from("escrow_orders")
    .select(
      "id, status, amount, delivery_fee, network, token_symbol, escrow_vault_address, deposit_txid, fund_txid"
    )
    .eq("id", id)
    .maybeSingle();

  if (fetchError || !order) {
    return NextResponse.json(
      { success: false, error: fetchError?.message || "Order not found." },
      { status: fetchError ? 500 : 404 }
    );
  }

  if (order.status === "DISPUTED") {
    return NextResponse.json(
      {
        success: false,
        error: "Order is currently disputed and deposits cannot be modified.",
      },
      { status: 409 }
    );
  }

  if (FUNDED_STATUSES.has(order.status)) {
    if (order.deposit_txid === rawSig || order.fund_txid === rawSig) {
      return NextResponse.json({
        success: true,
        verified: true,
        status: order.status,
        deposit_txid: rawSig,
        txid: rawSig,
      });
    }
    return NextResponse.json(
      {
        success: false,
        error:
          "This order is already funded with a different transaction signature.",
      },
      { status: 409 }
    );
  }

  const network = normalizeSolanaNetwork(order.network);
  const tokenSymbol = normalizeTokenSymbol(order.token_symbol);
  const totalAmount = Number(order.amount) + Number(order.delivery_fee || 0);

  const verifyResult = await verifySolanaEscrowDeposit({
    signature: rawSig,
    network,
    tokenSymbol,
    expectedVaultAddress: order.escrow_vault_address,
    expectedAmount: totalAmount,
    expectedReference: null,
  });

  if (!verifyResult.verified) {
    return NextResponse.json(
      {
        success: false,
        error:
          verifyResult.reason ||
          `Unable to verify this transaction signature on ${
            network === "devnet" ? "Solana Devnet" : "Solana Mainnet"
          }.`,
      },
      { status: 400 }
    );
  }

  return recordVerifiedDeposit(id, rawSig);
}
