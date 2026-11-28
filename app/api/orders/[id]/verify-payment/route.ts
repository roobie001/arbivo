import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import {
  isValidSolanaSignature,
  normalizeSolanaNetwork,
  normalizeTokenSymbol,
} from "@/lib/solana";
import {
  findPaymentSignatureByReference,
  verifySolanaEscrowDeposit,
} from "@/lib/solana-verifier";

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

export async function GET(_request: NextRequest, { params }: RouteContext) {
  const { id } = await params;
  if (!id) {
    return NextResponse.json(
      { success: false, error: "Missing order ID." },
      { status: 400 }
    );
  }

  const admin = getSupabaseAdmin();
  const { data: order, error } = await admin
    .from("escrow_orders")
    .select(
      "id, status, amount, delivery_fee, network, token_symbol, reference_pubkey, escrow_vault_address, deposit_txid, fund_txid, funded_at, confirmations"
    )
    .eq("id", id)
    .maybeSingle();

  if (error || !order) {
    return NextResponse.json(
      { success: false, error: "Order not found." },
      { status: 404 }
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

  if (order.reference_pubkey) {
    const signature = await findPaymentSignatureByReference(
      order.reference_pubkey,
      network
    );

    if (signature) {
      // Anti-replay check before atomic update
      const { data: existingUsage } = await admin
        .from("escrow_orders")
        .select("id")
        .or(`deposit_txid.eq.${signature},fund_txid.eq.${signature}`)
        .neq("id", id)
        .limit(1);

      if (existingUsage && existingUsage.length > 0) {
        return NextResponse.json(
          {
            success: false,
            error: "Transaction signature already used for another order.",
          },
          { status: 409 }
        );
      }

      const verifyResult = await verifySolanaEscrowDeposit({
        signature,
        network,
        tokenSymbol,
        expectedVaultAddress: order.escrow_vault_address,
        expectedAmount: totalAmount,
        expectedReference: order.reference_pubkey,
      });

      if (verifyResult.verified) {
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
          .eq("id", id)
          .in("status", ["PENDING_PAYMENT", "AWAITING_PAYMENT"])
          .select("id, status, deposit_txid, confirmations")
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
          console.error("[verify-payment GET] update error:", updateError);
          return NextResponse.json(
            {
              success: false,
              error: "Failed to record verified Solana deposit.",
            },
            { status: 500 }
          );
        }

        if (updated) {
          return NextResponse.json({
            success: true,
            verified: true,
            status: "HELD_IN_ESCROW",
            deposit_txid: signature,
            txid: signature,
            confirmations: 1,
            network,
          });
        }
      }
    }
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

  const admin = getSupabaseAdmin();
  const { data: order, error: fetchError } = await admin
    .from("escrow_orders")
    .select(
      "id, status, amount, delivery_fee, network, token_symbol, escrow_vault_address, deposit_txid, fund_txid"
    )
    .eq("id", id)
    .maybeSingle();

  if (fetchError || !order) {
    return NextResponse.json(
      { success: false, error: "Order not found." },
      { status: 404 }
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
        error: "This order is already funded with a different transaction signature.",
      },
      { status: 409 }
    );
  }

  // Anti-Replay Guard: check if this signature was already used by any other order
  const { data: existingUsage } = await admin
    .from("escrow_orders")
    .select("id")
    .or(`deposit_txid.eq.${rawSig},fund_txid.eq.${rawSig}`)
    .neq("id", id)
    .limit(1);

  if (existingUsage && existingUsage.length > 0) {
    return NextResponse.json(
      {
        success: false,
        error: "Transaction signature already used for another order.",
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

  const now = new Date().toISOString();
  const { data: updated, error: updateError } = await admin
    .from("escrow_orders")
    .update({
      status: "HELD_IN_ESCROW",
      deposit_txid: rawSig,
      fund_txid: rawSig,
      funded_at: now,
      paid_at: now,
      confirmations: 1,
    })
    .eq("id", id)
    .in("status", ["PENDING_PAYMENT", "AWAITING_PAYMENT"])
    .select("id, status, deposit_txid, confirmations")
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
    console.error("[verify-payment POST] update error:", updateError);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to record verified on-chain deposit in escrow.",
      },
      { status: 500 }
    );
  }

  if (!updated) {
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
    deposit_txid: rawSig,
    txid: rawSig,
    confirmations: 1,
    network,
  });
}
