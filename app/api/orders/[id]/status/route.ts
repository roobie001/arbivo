import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { mergeOrderMetadata, parseOrderMetadata, type DisputeMessage } from "@/lib/storage";
import { authenticateOrderActor, isValidUuid } from "@/lib/server-auth";
import { enforceOrderRateLimits } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const transitions: Record<string, Set<string>> = {
  PENDING_PAYMENT: new Set(["DISPUTED"]),
  AWAITING_PAYMENT: new Set(["DISPUTED"]),
  HELD_IN_ESCROW: new Set(["DISPATCHED", "DISPUTED"]),
  DISPATCHED: new Set(["DISPUTED"]),
};
const allowed = new Set(["DISPATCHED", "DISPUTED"]);

function isSafePhotoUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.length > 6_000_000) return false;
  return (
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("https://")
  );
}

export async function GET(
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
  const rateLimitRes = enforceOrderRateLimits({
    request,
    routeName: "status",
    orderId: id,
    perIpLimit: 120,
    perOrderLimit: 90,
    windowMs: 60_000,
  });
  if (rateLimitRes) return rateLimitRes;

  const admin = getSupabaseAdmin();
  const actor = await authenticateOrderActor(admin, request, id);

  const { data, error } = await admin
    .from("escrow_orders")
    .select(
      "id, item_title, amount, delivery_fee, delivery_notes, seller_name, seller_phone, seller_id, vendor_address, seller_wallet_address, escrow_vault_address, network, token_symbol, reference_pubkey, buyer_wallet, buyer_address, buyer_name, buyer_phone, fund_txid, deposit_txid, release_txid, paid_at, funded_at, confirmations, status, created_at"
    )
    .eq("id", id)
    .maybeSingle();

  if (error || !data) {
    return NextResponse.json(
      { success: false, error: "Order not found." },
      { status: 404 }
    );
  }

  // Strip txids, verified amounts, and personal data for unauthenticated callers
  if (!actor.role) {
    const publicOrder = {
      id: data.id,
      item_title: data.item_title,
      seller_name: data.seller_name,
      network: data.network,
      token_symbol: data.token_symbol,
      status: data.status,
      created_at: data.created_at,
    };
    return NextResponse.json(
      {
        success: true,
        authenticated: false,
        id: data.id,
        status: data.status,
        network: data.network,
        token_symbol: data.token_symbol,
        order: publicOrder,
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }

  // Asymmetric privacy: mask buyer PII from seller until deposit is confirmed,
  // and keep verified buyer_wallet scoped to buyer mode.
  const isPending =
    data.status === "PENDING_PAYMENT" || data.status === "AWAITING_PAYMENT";
  const scopedOrder =
    actor.role === "seller"
      ? {
          ...data,
          buyer_wallet: null,
          ...(isPending
            ? {
                buyer_name: null,
                buyer_phone: null,
                buyer_address: null,
              }
            : {}),
        }
      : data;

  return NextResponse.json(
    {
      success: true,
      authenticated: true,
      role: actor.role,
      order: scopedOrder,
      ...scopedOrder,
    },
    { headers: { "Cache-Control": "no-store, max-age=0" } }
  );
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
  const rateLimitRes = enforceOrderRateLimits({
    request,
    routeName: "status",
    orderId: id,
    perIpLimit: 20,
    perOrderLimit: 12,
    windowMs: 60_000,
  });
  if (rateLimitRes) return rateLimitRes;

  const body = (await request.json().catch(() => null)) as {
    status?: string;
    key?: string;
    buyerKey?: string;
    rider_phone?: string;
    waybill_notes?: string;
    digital_pickup?: boolean;
    is_digital?: boolean;
    dispute_category?: string;
    message?: string;
    photoUrl?: string;
    sender?: "buyer" | "seller";
  } | null;

  if (!body || typeof body.status !== "string" || !allowed.has(body.status)) {
    return NextResponse.json(
      { success: false, error: "Invalid order status." },
      { status: 400 }
    );
  }

  const admin = getSupabaseAdmin();
  const actor = await authenticateOrderActor(admin, request, id, {
    bodyKey: body.key,
    bodyBuyerKey: body.buyerKey,
  });

  if (!actor.role) {
    return NextResponse.json(
      { success: false, error: "Per-order authorization key is required." },
      { status: 403 }
    );
  }

  const { data: order, error: readError } = await admin
    .from("escrow_orders")
    .select("status, delivery_notes")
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
      {
        success: false,
        error: "Order is currently disputed and status changes are frozen.",
      },
      { status: 409 }
    );
  }

  if (!transitions[order.status]?.has(body.status)) {
    return NextResponse.json(
      {
        success: false,
        error: `Cannot move an order from ${order.status} to ${body.status}.`,
      },
      { status: 409 }
    );
  }

  const patch: Record<string, unknown> = {};

  if (body.status === "DISPATCHED") {
    if (actor.role !== "seller") {
      return NextResponse.json(
        { success: false, error: "Seller authorization is required." },
        { status: 403 }
      );
    }

    const isDigitalFulfillment = Boolean(body.digital_pickup || body.is_digital);

    if (
      !isDigitalFulfillment &&
      (!body.rider_phone ||
        typeof body.rider_phone !== "string" ||
        !body.rider_phone.trim())
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Dispatch rider phone number or digital/pickup fulfillment confirmation is required.",
        },
        { status: 400 }
      );
    }

    patch.rider_phone = isDigitalFulfillment
      ? body.rider_phone?.trim() || "Digital / Direct Pickup"
      : body.rider_phone!.trim();
    if (isDigitalFulfillment) {
      patch.is_digital_fulfillment = true;
    }
    if (body.waybill_notes) patch.waybill_notes = body.waybill_notes.trim();
    patch.dispatched_at = new Date().toISOString();
  }

  if (body.status === "DISPUTED") {
    const category = body.dispute_category?.trim() || "Item not delivered";
    patch.dispute_category = category;

    if (body.photoUrl !== undefined && !isSafePhotoUrl(body.photoUrl)) {
      return NextResponse.json(
        { success: false, error: "Invalid dispute photo format or size." },
        { status: 400 }
      );
    }

    if (body.message) {
      const { metadata } = parseOrderMetadata(order.delivery_notes);
      const thread = Array.isArray(metadata.dispute_thread)
        ? [...metadata.dispute_thread]
        : [];
      const newMsg: DisputeMessage = {
        id: `msg_${Date.now()}`,
        sender: actor.role === "seller" ? "seller" : "buyer",
        text: body.message.trim(),
        photoUrl: body.photoUrl,
        createdAt: new Date().toISOString(),
      };
      thread.push(newMsg);
      patch.dispute_thread = thread;
    }
  }

  const updatedDeliveryNotes = mergeOrderMetadata(order.delivery_notes, patch);

  const { error } = await admin
    .from("escrow_orders")
    .update({
      status: body.status,
      delivery_notes: updatedDeliveryNotes,
    })
    .eq("id", id)
    .eq("status", order.status);

  if (error) {
    console.error("[orders/status] update error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to update order status." },
      { status: 500 }
    );
  }

  return NextResponse.json({
    success: true,
    status: body.status,
    delivery_notes: updatedDeliveryNotes,
  });
}
