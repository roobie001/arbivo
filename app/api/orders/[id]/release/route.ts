import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { isValidSolanaSignature } from "@/lib/solana";
import { mergeOrderMetadata } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as {
      release_txid?: string;
    } | null;

    const admin = getSupabaseAdmin();
    const { data: order, error } = await admin
      .from("escrow_orders")
      .select(
        "id, status, vendor_address, seller_wallet_address, amount, delivery_fee, network, token_symbol, release_txid, delivery_notes"
      )
      .eq("id", id)
      .maybeSingle();

    if (error) {
      console.error("[orders/release] order lookup failed:", error);
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 500 }
      );
    }
    if (!order) {
      return NextResponse.json(
        { success: false, error: "Order not found." },
        { status: 404 }
      );
    }
    if (order.status === "DISPUTED") {
      return NextResponse.json(
        {
          success: false,
          error: "Order is currently disputed and payouts are frozen.",
        },
        { status: 409 }
      );
    }
    if (order.status === "FUNDS_RELEASED") {
      return NextResponse.json({
        success: true,
        status: "FUNDS_RELEASED",
        payoutTxid: order.release_txid ?? undefined,
      });
    }
    if (order.status !== "DISPATCHED") {
      return NextResponse.json(
        { success: false, error: "Only dispatched orders can be released." },
        { status: 409 }
      );
    }

    let payoutTxid: string | null = null;
    if (
      body?.release_txid &&
      typeof body.release_txid === "string" &&
      body.release_txid.trim()
    ) {
      const cleanSig = body.release_txid.trim();
      if (!isValidSolanaSignature(cleanSig)) {
        return NextResponse.json(
          {
            success: false,
            error: "release_txid must be a valid Solana transaction signature.",
          },
          { status: 400 }
        );
      }
      payoutTxid = cleanSig;
    } else if (process.env.ARBIVO_PAYOUT_WEBHOOK_URL?.trim()) {
      const webhookUrl = process.env.ARBIVO_PAYOUT_WEBHOOK_URL.trim();
      const payoutRes = await fetch(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          orderId: id,
          network: order.network ?? "devnet",
          tokenSymbol: order.token_symbol ?? "USDC",
          sellerWalletAddress:
            order.seller_wallet_address || order.vendor_address,
          amount: Number(order.amount) + Number(order.delivery_fee),
        }),
        signal: AbortSignal.timeout(8000),
      });
      const payoutJson = (await payoutRes.json().catch(() => null)) as {
        signature?: string;
        txid?: string;
        error?: string;
      } | null;
      if (!payoutRes.ok) {
        return NextResponse.json(
          {
            success: false,
            error:
              payoutJson?.error ||
              `Settlement webhook rejected payout with status ${payoutRes.status}.`,
          },
          { status: 502 }
        );
      }
      payoutTxid = payoutJson?.signature ?? payoutJson?.txid ?? null;
    }

    const updatedNotes = mergeOrderMetadata(order.delivery_notes, {
      payout_status: "PROCESSING",
    });

    const { data: releasedOrder, error: updateError } = await admin
      .from("escrow_orders")
      .update({
        status: "FUNDS_RELEASED",
        release_txid: payoutTxid,
        delivery_notes: updatedNotes,
      })
      .eq("id", id)
      .eq("status", "DISPATCHED")
      .select("id, status, release_txid")
      .maybeSingle();

    if (updateError) {
      console.error("[orders/release] payout update failed:", updateError);
      return NextResponse.json(
        { success: false, error: updateError.message },
        { status: 500 }
      );
    }
    if (!releasedOrder) {
      return NextResponse.json(
        {
          success: false,
          error: "Order was changed before the payout could be recorded.",
        },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true,
      status: "FUNDS_RELEASED",
      payoutTxid: releasedOrder.release_txid ?? undefined,
    });
  } catch (error) {
    console.error("[orders/release] unexpected error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      },
      { status: 500 }
    );
  }
}
