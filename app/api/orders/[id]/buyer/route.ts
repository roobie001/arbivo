import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { E164_PATTERN } from "@/lib/phone";
import { mergeOrderMetadata } from "@/lib/storage";
import {
  extractBuyerKey,
  isValidUuid,
  safeEqual,
  setBuyerSecretCookie,
} from "@/lib/server-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface BuyerDetailsBody {
  buyer_name?: unknown;
  buyer_phone?: unknown;
  buyer_address?: unknown;
  delivery_note?: unknown;
  buyerKey?: unknown;
}

async function handleBuyerUpdate(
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

  const body = (await request.json().catch(() => null)) as BuyerDetailsBody | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { success: false, error: "Invalid JSON body." },
      { status: 400 }
    );
  }

  const buyerName =
    typeof body.buyer_name === "string" ? body.buyer_name.trim() : "";
  const buyerPhone =
    typeof body.buyer_phone === "string" ? body.buyer_phone.trim() : "";

  if (!buyerName) {
    return NextResponse.json(
      { success: false, error: "Buyer name / alias is required." },
      { status: 400 }
    );
  }

  if (!E164_PATTERN.test(buyerPhone)) {
    return NextResponse.json(
      {
        success: false,
        error: "A valid E.164 phone number is required (e.g. +2348012345678).",
      },
      { status: 400 }
    );
  }

  const rawAddress =
    typeof body.buyer_address === "string" ? body.buyer_address.trim() : "";
  const rawNote =
    typeof body.delivery_note === "string" ? body.delivery_note.trim() : "";

  const buyerAddress = rawAddress
    ? rawNote
      ? `${rawAddress} (Landmark: ${rawNote})`
      : rawAddress
    : null;

  const admin = getSupabaseAdmin();
  const { data: order, error: readError } = await admin
    .from("escrow_orders")
    .select("id, status, delivery_notes")
    .eq("id", id)
    .maybeSingle();

  if (readError || !order) {
    return NextResponse.json(
      { success: false, error: "Order not found." },
      { status: 404 }
    );
  }

  if (order.status === "DISPUTED") {
    return NextResponse.json(
      { success: false, error: "Order is disputed and locked." },
      { status: 409 }
    );
  }

  const isAwaitingPayment =
    order.status === "PENDING_PAYMENT" || order.status === "AWAITING_PAYMENT";
  if (!isAwaitingPayment) {
    return NextResponse.json(
      {
        success: false,
        error: "Buyer checkout details are locked once payment is confirmed.",
      },
      { status: 409 }
    );
  }

  const { data: secretRow, error: secretReadError } = await admin
    .from("escrow_order_secrets")
    .select("buyer_secret_key")
    .eq("order_id", id)
    .maybeSingle();

  if (secretReadError || !secretRow) {
    return NextResponse.json(
      { success: false, error: "Order authorization record not found." },
      { status: 404 }
    );
  }

  let mintedBuyerKey: string | null = null;
  if (secretRow.buyer_secret_key) {
    const presentedKey = extractBuyerKey(request, id, body.buyerKey);
    if (!presentedKey || !safeEqual(presentedKey, secretRow.buyer_secret_key)) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Open the tracker link you saved when you started checkout. If you lost it, ask the seller to cancel and recreate the order.",
        },
        { status: 403 }
      );
    }
  } else {
    // Mint buyer_secret_key strictly once while PENDING_PAYMENT and unclaimed.
    const candidateKey = randomBytes(32).toString("hex");
    const { data: claimedSecret, error: claimError } = await admin
      .from("escrow_order_secrets")
      .update({ buyer_secret_key: candidateKey })
      .eq("order_id", id)
      .is("buyer_secret_key", null)
      .select("buyer_secret_key")
      .maybeSingle();

    if (claimError || !claimedSecret) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Open the tracker link you saved when you started checkout. If you lost it, ask the seller to cancel and recreate the order.",
        },
        { status: 409 }
      );
    }
    mintedBuyerKey = claimedSecret.buyer_secret_key;
  }

  const updatedDeliveryNotes = mergeOrderMetadata(order.delivery_notes, {
    doorstep_address: rawAddress || undefined,
    landmark: rawNote || undefined,
  });

  const { error: updateError } = await admin
    .from("escrow_orders")
    .update({
      buyer_name: buyerName,
      buyer_phone: buyerPhone,
      buyer_address: buyerAddress,
      delivery_notes: updatedDeliveryNotes,
    })
    .eq("id", id)
    .in("status", ["PENDING_PAYMENT", "AWAITING_PAYMENT"]);

  if (updateError) {
    console.error("[orders/buyer] update failed:", updateError);
    return NextResponse.json(
      { success: false, error: "Failed to save buyer checkout details." },
      { status: 500 }
    );
  }

  const response = NextResponse.json({
    success: true,
    buyer_name: buyerName,
    buyer_phone: buyerPhone,
    buyer_address: buyerAddress,
    ...(mintedBuyerKey ? { buyerKey: mintedBuyerKey, claimed: true } : { claimed: false }),
  });

  if (mintedBuyerKey) {
    setBuyerSecretCookie(response, id, mintedBuyerKey);
  }

  return response;
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return handleBuyerUpdate(request, context);
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return handleBuyerUpdate(request, context);
}
