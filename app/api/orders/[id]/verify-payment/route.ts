import { Connection } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import {
  getArbivoVaultAddress,
  getSolanaRpcUrl,
  isValidSolanaAddress,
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
import { enforceOrderRateLimits } from "@/lib/rate-limit";
import { parseOrderMetadata } from "@/lib/storage";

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

  const rateLimitRes = enforceOrderRateLimits({
    request,
    routeName: "verify-payment",
    orderId: id,
    perIpLimit: 60,
    perOrderLimit: 45,
    windowMs: 60_000,
  });
  if (rateLimitRes) return rateLimitRes;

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
      "id, status, amount, delivery_fee, network, token_symbol, reference_pubkey, escrow_vault_address, buyer_wallet, deposit_txid, fund_txid, funded_at, confirmations, created_at"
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
  const amountEpsilon = tokenSymbol === "SOL" ? 1e-6 : 1e-5;
  let expectedVaultAddress: string;
  try {
    expectedVaultAddress = getArbivoVaultAddress();
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Escrow vault address is not configured.",
      },
      { status: 500 }
    );
  }

  if (
    order.escrow_vault_address &&
    order.escrow_vault_address !== expectedVaultAddress
  ) {
    return NextResponse.json(
      {
        success: false,
        verified: false,
        error: "Order escrow vault address does not match the configured Arbivo vault.",
      },
      { status: 409 }
    );
  }

  let lastRpcError: string | undefined;
  const checkedSigs = new Set<string>();

  // 1. Primary lookup: match by order's unique Solana Pay reference_pubkey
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
        expectedVaultAddress,
        expectedAmount: totalAmount,
        expectedReference: order.reference_pubkey,
      });

      if (
        verifyResult.verified &&
        verifyResult.actualAmount !== undefined &&
        Math.abs(verifyResult.actualAmount - totalAmount) <= amountEpsilon
      ) {
        return recordVerifiedDeposit(id, signature);
      }
    }
  }

  // 2. Signer-bound fallback scan: ONLY when buyer_wallet has been proven via signMessage
  const provenBuyerWallet =
    typeof order.buyer_wallet === "string" &&
    isValidSolanaAddress(order.buyer_wallet.trim())
      ? order.buyer_wallet.trim()
      : null;

  if (provenBuyerWallet && order.created_at) {
    // Allow 15s for Solana Devnet validator blockTime clock drift vs DB wall-clock now()
    const orderCreatedSec =
      Math.floor(new Date(order.created_at).getTime() / 1000) - 15;
    const vaultLookup = await findVaultRecentConfirmedSignatures(
      expectedVaultAddress,
      network,
      orderCreatedSec,
      15
    );
    if (vaultLookup.rpcError && !lastRpcError) {
      lastRpcError = vaultLookup.rpcError;
    }

    const candidateSigs = vaultLookup.signatures.filter(
      (sig) => !checkedSigs.has(sig) && isValidSolanaSignature(sig)
    );

    if (candidateSigs.length > 0) {
      const sigList = candidateSigs.join(",");
      const { data: usedRows } = await admin
        .from("escrow_orders")
        .select("deposit_txid, fund_txid")
        .or(`deposit_txid.in.(${sigList}),fund_txid.in.(${sigList})`);

      const usedSet = new Set<string>();
      for (const row of usedRows ?? []) {
        if (row.deposit_txid) usedSet.add(row.deposit_txid);
        if (row.fund_txid) usedSet.add(row.fund_txid);
      }

      // Load all open orders for the same proven buyer wallet, oldest first
      const { data: openOrdersForWallet } = await admin
        .from("escrow_orders")
        .select("id, amount, delivery_fee, network, token_symbol, created_at")
        .eq("buyer_wallet", provenBuyerWallet)
        .eq("network", network)
        .eq("token_symbol", tokenSymbol)
        .in("status", ["PENDING_PAYMENT", "AWAITING_PAYMENT"])
        .order("created_at", { ascending: true })
        .order("id", { ascending: true });

      const sigsToInspect = candidateSigs
        .filter((sig) => !usedSet.has(sig))
        .slice(0, 8);

      if (sigsToInspect.length > 0) {
        const connection = new Connection(getSolanaRpcUrl(network), {
          commitment: "confirmed",
          disableRetryOnRateLimit: true,
        });

        let parsedTxs: Awaited<
          ReturnType<Connection["getParsedTransactions"]>
        > = [];
        try {
          parsedTxs = await connection.getParsedTransactions(sigsToInspect, {
            maxSupportedTransactionVersion: 0,
          });
        } catch (err) {
          if (!lastRpcError) {
            lastRpcError =
              err instanceof Error ? err.message : "Solana RPC batch fetch failed.";
          }
        }

        for (let idx = 0; idx < sigsToInspect.length; idx += 1) {
          const sig = sigsToInspect[idx];
          const parsedTx = parsedTxs[idx];

          if (!parsedTx || parsedTx.meta?.err !== null) continue;
          if (!parsedTx.blockTime || parsedTx.blockTime < orderCreatedSec) {
            continue;
          }

          const signers = parsedTx.transaction.message.accountKeys
            .filter((k) => k.signer)
            .map((k) => k.pubkey.toBase58());
          if (!signers.includes(provenBuyerWallet)) {
            continue;
          }

          const verifyResult = await verifySolanaEscrowDeposit({
            signature: sig,
            network,
            tokenSymbol,
            expectedVaultAddress,
            expectedAmount: totalAmount,
            expectedReference: null,
          });

          if (
            !verifyResult.verified ||
            verifyResult.actualAmount === undefined ||
            Math.abs(verifyResult.actualAmount - totalAmount) > amountEpsilon
          ) {
            continue;
          }

          // If more than one open order for the same wallet and amount matches, credit oldest ONLY
          const matchingOpen = (openOrdersForWallet ?? []).filter((openOrd) => {
            const openTotal =
              Number(openOrd.amount) + Number(openOrd.delivery_fee || 0);
            const openCreatedSec = openOrd.created_at
              ? Math.floor(new Date(openOrd.created_at).getTime() / 1000) - 15
              : Number.MAX_SAFE_INTEGER;
            return (
              openCreatedSec <= parsedTx.blockTime! &&
              Math.abs(openTotal - verifyResult.actualAmount!) <= amountEpsilon
            );
          });

          if (matchingOpen.length > 0 && matchingOpen[0].id !== id) {
            continue;
          }

          return recordVerifiedDeposit(id, sig);
        }
      }
    }
  }

  if (lastRpcError) {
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

  const rateLimitRes = enforceOrderRateLimits({
    request,
    routeName: "verify-payment",
    orderId: id,
    perIpLimit: 15,
    perOrderLimit: 10,
    windowMs: 60_000,
  });
  if (rateLimitRes) return rateLimitRes;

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
      "id, status, amount, delivery_fee, network, token_symbol, escrow_vault_address, buyer_wallet, deposit_txid, fund_txid, delivery_notes, created_at"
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
  const amountEpsilon = tokenSymbol === "SOL" ? 1e-6 : 1e-5;

  let expectedVaultAddress: string;
  try {
    expectedVaultAddress = getArbivoVaultAddress();
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Escrow vault address is not configured.",
      },
      { status: 500 }
    );
  }

  if (
    order.escrow_vault_address &&
    order.escrow_vault_address !== expectedVaultAddress
  ) {
    return NextResponse.json(
      {
        success: false,
        error:
          "Order escrow vault address does not match the configured Arbivo vault.",
      },
      { status: 409 }
    );
  }

  const verifyResult = await verifySolanaEscrowDeposit({
    signature: rawSig,
    network,
    tokenSymbol,
    expectedVaultAddress,
    expectedAmount: totalAmount,
    expectedReference: null,
  });

  if (!verifyResult.verified) {
    return NextResponse.json(
      {
        success: false,
        error:
          verifyResult.reason ||
          `Unable to verify this transaction signature on ${network === "devnet" ? "Solana Devnet" : "Solana Mainnet"
          }.`,
      },
      { status: 400 }
    );
  }

  // Exact transferred amount check (not merely >= expectedAmount)
  if (
    verifyResult.actualAmount === undefined ||
    Math.abs(verifyResult.actualAmount - totalAmount) > amountEpsilon
  ) {
    return NextResponse.json(
      {
        success: false,
        error: `Transferred amount (${verifyResult.actualAmount ?? 0} ${tokenSymbol}) does not match the exact order total (${totalAmount} ${tokenSymbol}).`,
      },
      { status: 400 }
    );
  }

  // Verify transaction recency and known buyer wallet signer if recorded on the order
  try {
    const connection = new Connection(getSolanaRpcUrl(network), {
      commitment: "confirmed",
      disableRetryOnRateLimit: true,
    });
    const parsedTx = await connection.getParsedTransaction(rawSig, {
      maxSupportedTransactionVersion: 0,
      commitment: "confirmed",
    });

    if (!parsedTx || parsedTx.meta?.err !== null) {
      return NextResponse.json(
        {
          success: false,
          error: "Confirmed Solana transaction could not be validated.",
        },
        { status: 400 }
      );
    }

    if (parsedTx.blockTime && order.created_at) {
      const minBlockTimeSec =
        Math.floor(new Date(order.created_at).getTime() / 1000) - 120;
      if (parsedTx.blockTime < minBlockTimeSec) {
        return NextResponse.json(
          {
            success: false,
            error:
              "This Solana transaction predates the escrow order and cannot be used.",
          },
          { status: 400 }
        );
      }
    }

    const { metadata } = parseOrderMetadata(order.delivery_notes);
    const metaRecord = metadata as Record<string, unknown>;
    const candidateBuyerWallet =
      typeof order.buyer_wallet === "string" &&
      isValidSolanaAddress(order.buyer_wallet.trim())
        ? order.buyer_wallet.trim()
        : typeof metaRecord.buyer_wallet === "string"
          ? metaRecord.buyer_wallet.trim()
          : typeof metaRecord.buyer_wallet_address === "string"
            ? metaRecord.buyer_wallet_address.trim()
            : null;

    if (candidateBuyerWallet && isValidSolanaAddress(candidateBuyerWallet)) {
      const signers = parsedTx.transaction.message.accountKeys
        .filter((k) => k.signer)
        .map((k) => k.pubkey.toBase58());
      if (!signers.includes(candidateBuyerWallet)) {
        return NextResponse.json(
          {
            success: false,
            error:
              "Transaction signer does not match the buyer wallet registered on this order.",
          },
          { status: 403 }
        );
      }
    }
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? `Failed to inspect Solana transaction signer: ${err.message}`
            : "Failed to inspect Solana transaction signer.",
      },
      { status: 502 }
    );
  }

  return recordVerifiedDeposit(id, rawSig);
}
