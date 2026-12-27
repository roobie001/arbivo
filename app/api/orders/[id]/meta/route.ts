import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { isValidSolanaSignature } from "@/lib/solana";
import { authenticateOrderActor, isValidUuid } from "@/lib/server-auth";
import {
  mergeOrderMetadata,
  parseOrderMetadata,
  type DisputeMessage,
  type OrderMetadata,
} from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface MetaRequestBody {
  key?: string;
  buyerKey?: string;
  patch?: Partial<OrderMetadata>;
  disputeMessage?: DisputeMessage;
  payout_status?: "PROCESSING" | "SETTLED" | "FAILED";
  settled_at?: string;
  payout_error?: string;
  release_txid?: string;
  doorstep_address?: string;
  landmark?: string;
  rider_phone?: string;
  waybill_notes?: string;
}

function isSafePhotoUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.length > 6_000_000) return false;
  return trimmed.startsWith("data:image/") || trimmed.startsWith("https://");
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
  let body: MetaRequestBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON body." },
      { status: 400 }
    );
  }

  const admin = getSupabaseAdmin();
  const actor = await authenticateOrderActor(admin, request, id, {
    bodyKey: body?.key,
    bodyBuyerKey: body?.buyerKey,
  });

  if (!actor.role) {
    return NextResponse.json(
      { success: false, error: "Per-order authorization key is required." },
      { status: 403 }
    );
  }

  const { data: order, error: readError } = await admin
    .from("escrow_orders")
    .select("id, status, delivery_notes, buyer_address, release_txid")
    .eq("id", id)
    .maybeSingle();

  if (readError || !order) {
    return NextResponse.json(
      { success: false, error: "Order not found." },
      { status: 404 }
    );
  }

  const isPayoutUpdate = Boolean(
    body.payout_status ||
      body.settled_at ||
      body.payout_error !== undefined ||
      body.release_txid !== undefined ||
      body.patch?.payout_status ||
      body.patch?.settled_at
  );

  const isSellerMutation = Boolean(
    isPayoutUpdate ||
      body.rider_phone !== undefined ||
      body.waybill_notes !== undefined ||
      (body.patch && Object.keys(body.patch).length > 0)
  );

  if (isSellerMutation && actor.role !== "seller") {
    return NextResponse.json(
      {
        success: false,
        error: "Seller authorization is required for settlement or dispatch updates.",
      },
      { status: 403 }
    );
  }

  const isBuyerAddressUpdate = Boolean(
    body.doorstep_address !== undefined || body.landmark !== undefined
  );
  if (isBuyerAddressUpdate && actor.role !== "buyer") {
    return NextResponse.json(
      {
        success: false,
        error: "Buyer authorization is required for delivery address updates.",
      },
      { status: 403 }
    );
  }

  if (order.status === "DISPUTED" && isPayoutUpdate) {
    return NextResponse.json(
      {
        success: false,
        error: "Order is currently disputed and settlement updates are frozen.",
      },
      { status: 409 }
    );
  }

  let validatedReleaseSig: string | undefined;
  if (
    typeof body.release_txid === "string" &&
    body.release_txid.trim().length > 0
  ) {
    const cleanSig = body.release_txid.trim();
    if (!isValidSolanaSignature(cleanSig)) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Please enter a valid base58 Solana payout signature (64–88 characters).",
        },
        { status: 400 }
      );
    }
    validatedReleaseSig = cleanSig;
  }

  const { metadata } = parseOrderMetadata(order.delivery_notes);
  const patch: Partial<OrderMetadata> =
    actor.role === "seller" && body.patch ? { ...body.patch } : {};

  if (actor.role === "seller") {
    if (body.payout_status) patch.payout_status = body.payout_status;
    if (body.settled_at) patch.settled_at = body.settled_at;
    if (body.payout_error !== undefined) patch.payout_error = body.payout_error;
    if (body.rider_phone) patch.rider_phone = body.rider_phone;
    if (body.waybill_notes) patch.waybill_notes = body.waybill_notes;
  }

  if (actor.role === "buyer") {
    if (body.doorstep_address) patch.doorstep_address = body.doorstep_address;
    if (body.landmark) patch.landmark = body.landmark;
  }

  if (validatedReleaseSig) {
    patch.payout_status = "SETTLED";
    if (!patch.settled_at) {
      patch.settled_at = new Date().toISOString();
    }
  }

  if (body.disputeMessage) {
    if (
      body.disputeMessage.photoUrl !== undefined &&
      !isSafePhotoUrl(body.disputeMessage.photoUrl)
    ) {
      return NextResponse.json(
        { success: false, error: "Invalid dispute photo format or size." },
        { status: 400 }
      );
    }
    const thread = Array.isArray(metadata.dispute_thread)
      ? [...metadata.dispute_thread]
      : [];
    thread.push({
      id:
        typeof body.disputeMessage.id === "string" && body.disputeMessage.id.trim()
          ? body.disputeMessage.id.trim()
          : `msg_${Date.now()}`,
      sender: actor.role === "seller" ? "seller" : "buyer",
      text: String(body.disputeMessage.text ?? "").trim(),
      photoUrl: body.disputeMessage.photoUrl,
      createdAt:
        typeof body.disputeMessage.createdAt === "string"
          ? body.disputeMessage.createdAt
          : new Date().toISOString(),
    });
    patch.dispute_thread = thread;
  }

  const updatedDeliveryNotes = mergeOrderMetadata(order.delivery_notes, patch);

  const updatePayload: Record<string, unknown> = {
    delivery_notes: updatedDeliveryNotes,
  };

  if (validatedReleaseSig) {
    updatePayload.release_txid = validatedReleaseSig;
  }

  if (patch.doorstep_address) {
    const formattedAddress = patch.landmark
      ? `${patch.doorstep_address} (Near: ${patch.landmark})`
      : patch.doorstep_address;
    if (!order.buyer_address || order.buyer_address.trim() === "") {
      updatePayload.buyer_address = formattedAddress;
    }
  }

  const { error: updateError } = await admin
    .from("escrow_orders")
    .update(updatePayload)
    .eq("id", id);

  if (updateError) {
    console.error("[meta] update failed:", updateError);
    return NextResponse.json(
      { success: false, error: "Failed to persist order metadata." },
      { status: 500 }
    );
  }

  const { metadata: finalMeta } = parseOrderMetadata(updatedDeliveryNotes);
  return NextResponse.json({
    success: true,
    metadata: finalMeta,
    release_txid: validatedReleaseSig ?? order.release_txid ?? null,
  });
}
