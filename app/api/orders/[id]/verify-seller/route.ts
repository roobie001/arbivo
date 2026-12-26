import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { extractSellerKey, safeEqual } from "@/lib/server-auth";

export const runtime = "nodejs";

async function verifySellerKey(
  orderId: string,
  candidateKey: string | null
): Promise<NextResponse> {
  if (!candidateKey) {
    return NextResponse.json({ isSeller: false });
  }

  try {
    const admin = getSupabaseAdmin();
    const { data: secret } = await admin
      .from("escrow_order_secrets")
      .select("seller_secret_key")
      .eq("order_id", orderId)
      .maybeSingle();

    if (
      secret?.seller_secret_key &&
      safeEqual(candidateKey, secret.seller_secret_key)
    ) {
      return NextResponse.json({ isSeller: true, method: "key" });
    }

    return NextResponse.json({ isSeller: false });
  } catch (error) {
    console.error("[verify-seller] server error:", error);
    return NextResponse.json(
      {
        isSeller: false,
        error:
          error instanceof Error
            ? error.message
            : "Seller verification failed due to missing server configuration.",
      },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as {
    key?: unknown;
  } | null;
  const candidateKey = extractSellerKey(request, body?.key);
  return verifySellerKey(id, candidateKey);
}

// Transitional GET handler; reads x-arbivo-seller-key header or ?key= query param.
// Never falls back to seller profile tokens.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const candidateKey =
    extractSellerKey(request) ??
    request.nextUrl.searchParams.get("key")?.trim() ??
    null;
  return verifySellerKey(id, candidateKey);
}
