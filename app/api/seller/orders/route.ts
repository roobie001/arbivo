import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { hashSecretToken, safeEqual } from "@/lib/server-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isToken(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value.trim());
}

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as {
    seller_secret_token?: string;
  } | null;

  const headerToken = request.headers.get("x-arbivo-seller-token")?.trim();
  const authHeader = request.headers.get("authorization");
  const bearerToken = authHeader?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();

  const rawToken =
    headerToken ||
    bearerToken ||
    (typeof body?.seller_secret_token === "string"
      ? body.seller_secret_token.trim()
      : "");

  if (!isToken(rawToken)) {
    return NextResponse.json(
      { success: false, error: "A valid 64-character seller token is required." },
      { status: 401 }
    );
  }

  try {
    const admin = getSupabaseAdmin();
    const tokenHash = hashSecretToken(rawToken);
    const { data: seller, error: sellerError } = await admin
      .from("sellers")
      .select(
        "id, seller_token_hash, store_name, social_handle, payout_address, created_at, updated_at"
      )
      .eq("seller_token_hash", tokenHash)
      .maybeSingle();

    if (
      sellerError ||
      !seller ||
      !seller.seller_token_hash ||
      !safeEqual(tokenHash, seller.seller_token_hash)
    ) {
      return NextResponse.json(
        { success: false, error: "Invalid seller token or profile not found." },
        { status: 403 }
      );
    }

    const { data: orders, error: ordersError } = await admin
      .from("escrow_orders")
      .select("*")
      .eq("seller_id", seller.id)
      .order("created_at", { ascending: false })
      .limit(100);

    if (ordersError) {
      console.error("[seller/orders] query failed:", ordersError);
      return NextResponse.json(
        { success: false, error: "Failed to load seller orders." },
        { status: 500 }
      );
    }

    const orderIds = (orders ?? []).map((o) => o.id as string);
    const keyByOrderId = new Map<string, string>();
    if (orderIds.length > 0) {
      const { data: secretRows } = await admin
        .from("escrow_order_secrets")
        .select("order_id, seller_secret_key")
        .in("order_id", orderIds);

      for (const row of secretRows ?? []) {
        if (row.order_id && row.seller_secret_key) {
          keyByOrderId.set(row.order_id, row.seller_secret_key);
        }
      }
    }

    const enrichedOrders = (orders ?? []).map((ord) => ({
      ...ord,
      sellerKey: keyByOrderId.get(ord.id as string) ?? undefined,
    }));

    return NextResponse.json(
      {
        success: true,
        seller: {
          id: seller.id,
          store_name: seller.store_name,
          social_handle: seller.social_handle,
          payout_address: seller.payout_address,
          created_at: seller.created_at,
          updated_at: seller.updated_at,
        },
        orders: enrichedOrders,
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (error) {
    console.error("[seller/orders] unexpected error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to load seller orders." },
      { status: 500 }
    );
  }
}
