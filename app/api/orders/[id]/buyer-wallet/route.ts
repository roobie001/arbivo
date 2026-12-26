import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { isValidSolanaAddress } from "@/lib/solana";
import {
  authenticateOrderActor,
  isValidUuid,
  verifyBuyerWalletProof,
} from "@/lib/server-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface BuyerWalletBody {
  buyer_wallet?: unknown;
  signature?: unknown;
  buyerKey?: unknown;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!isValidUuid(id)) {
    return NextResponse.json(
      { success: false, error: "Order not found." },
      { status: 404 }
    );
  }

  const body = (await request.json().catch(() => null)) as BuyerWalletBody | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { success: false, error: "Invalid JSON body." },
      { status: 400 }
    );
  }

  const buyerWallet =
    typeof body.buyer_wallet === "string" ? body.buyer_wallet.trim() : "";
  const signature =
    typeof body.signature === "string" ? body.signature.trim() : "";

  if (!buyerWallet || !isValidSolanaAddress(buyerWallet)) {
    return NextResponse.json(
      {
        success: false,
        error: "A valid Solana wallet public key is required.",
      },
      { status: 400 }
    );
  }

  if (!signature) {
    return NextResponse.json(
      {
        success: false,
        error:
          "A wallet signMessage signature proving ownership is required.",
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

  // Only the buyer holding buyer_secret_key can set buyer_wallet
  const actor = await authenticateOrderActor(admin, request, id, {
    bodyBuyerKey: body.buyerKey,
  });
  if (actor.role !== "buyer") {
    return NextResponse.json(
      {
        success: false,
        error:
          "Buyer authorization key is required to bind a verified buyer wallet.",
      },
      { status: 403 }
    );
  }

  const proofValid = verifyBuyerWalletProof({
    orderId: id,
    buyerWallet,
    signatureBase64: signature,
  });
  if (!proofValid) {
    return NextResponse.json(
      {
        success: false,
        error:
          "Invalid wallet ownership signature. Sign the verification message with the connected wallet.",
      },
      { status: 403 }
    );
  }

  const { data: order, error: readError } = await admin
    .from("escrow_orders")
    .select("id, status, buyer_wallet")
    .eq("id", id)
    .maybeSingle();

  if (readError || !order) {
    return NextResponse.json(
      { success: false, error: "Order not found." },
      { status: 404 }
    );
  }

  if (
    order.status !== "PENDING_PAYMENT" &&
    order.status !== "AWAITING_PAYMENT"
  ) {
    return NextResponse.json(
      {
        success: false,
        error: "Buyer wallet can only be bound while order is PENDING_PAYMENT.",
      },
      { status: 409 }
    );
  }

  if (order.buyer_wallet) {
    if (order.buyer_wallet === buyerWallet) {
      return NextResponse.json({
        success: true,
        buyer_wallet: order.buyer_wallet,
      });
    }
    return NextResponse.json(
      {
        success: false,
        error: "A verified buyer wallet is already locked on this order.",
      },
      { status: 409 }
    );
  }

  const { data: updated, error: updateError } = await admin
    .from("escrow_orders")
    .update({ buyer_wallet: buyerWallet })
    .eq("id", id)
    .in("status", ["PENDING_PAYMENT", "AWAITING_PAYMENT"])
    .is("buyer_wallet", null)
    .select("id, buyer_wallet")
    .maybeSingle();

  if (updateError) {
    console.error("[orders/buyer-wallet] update failed:", updateError);
    return NextResponse.json(
      { success: false, error: "Failed to save verified buyer wallet." },
      { status: 500 }
    );
  }

  if (!updated) {
    return NextResponse.json(
      {
        success: false,
        error:
          "Buyer wallet could not be set because the order was already updated or paid.",
      },
      { status: 409 }
    );
  }

  return NextResponse.json({
    success: true,
    buyer_wallet: updated.buyer_wallet,
  });
}
