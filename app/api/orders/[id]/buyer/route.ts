import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { E164_PATTERN } from "@/lib/phone";
import { mergeOrderMetadata } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface BuyerDetailsBody {
  buyer_name?: unknown;
  buyer_phone?: unknown;
  buyer_address?: unknown;
  delivery_note?: unknown;
}

async function handleBuyerUpdate(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!id) {
    return NextResponse.json(
      { success: false, error: "Missing order ID." },
      { status: 400 }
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
    .eq("id", id);

  if (updateError) {
    console.error("[orders/buyer] update failed:", updateError);
    return NextResponse.json(
      { success: false, error: "Failed to save buyer checkout details." },
      { status: 500 }
    );
  }

  return NextResponse.json({
    success: true,
    buyer_name: buyerName,
    buyer_phone: buyerPhone,
    buyer_address: buyerAddress,
  });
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
