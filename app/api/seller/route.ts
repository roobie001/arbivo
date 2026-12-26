import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { isValidSolanaAddress } from "@/lib/solana";
import { hashSecretToken, safeEqual } from "@/lib/server-auth";

type SellerBody = {
  seller_secret_token?: string;
  store_name?: string;
  social_handle?: string;
  payout_address?: string;
};

function isToken(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value.trim());
}

function readSellerTokenFromRequest(
  request: NextRequest,
  bodyToken?: unknown
): string | null {
  const headerToken = request.headers.get("x-arbivo-seller-token")?.trim();
  if (isToken(headerToken)) return headerToken;

  const authHeader = request.headers.get("authorization");
  const bearer = authHeader?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (isToken(bearer)) return bearer;

  if (isToken(bodyToken)) return bodyToken.trim();

  const queryToken = request.nextUrl.searchParams.get("token")?.trim();
  if (isToken(queryToken)) return queryToken;

  return null;
}

export async function GET(request: NextRequest) {
  const token = readSellerTokenFromRequest(request);
  if (!token) {
    return NextResponse.json(
      { success: false, error: "A valid seller token is required." },
      { status: 400 }
    );
  }
  const tokenHash = hashSecretToken(token);
  const { data, error } = await getSupabaseAdmin()
    .from("sellers")
    .select(
      "id, seller_token_hash, store_name, social_handle, payout_address, created_at, updated_at"
    )
    .eq("seller_token_hash", tokenHash)
    .maybeSingle();

  if (
    error ||
    !data ||
    !data.seller_token_hash ||
    !safeEqual(tokenHash, data.seller_token_hash)
  ) {
    return NextResponse.json(
      { success: false, error: "Seller profile not found." },
      { status: 404 }
    );
  }

  return NextResponse.json({
    success: true,
    seller: {
      id: data.id,
      store_name: data.store_name,
      social_handle: data.social_handle,
      payout_address: data.payout_address,
      created_at: data.created_at,
      updated_at: data.updated_at,
    },
  });
}

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as SellerBody | null;
  if (
    !body ||
    typeof body.store_name !== "string" ||
    !body.store_name.trim() ||
    typeof body.payout_address !== "string" ||
    !body.payout_address.trim()
  ) {
    return NextResponse.json(
      { success: false, error: "Store name and Solana payout wallet are required." },
      { status: 400 }
    );
  }

  const payoutAddress = body.payout_address.trim();
  if (!isValidSolanaAddress(payoutAddress)) {
    return NextResponse.json(
      {
        success: false,
        error: "Use a valid Solana payout wallet address (base58 public key).",
      },
      { status: 400 }
    );
  }

  const existingToken = readSellerTokenFromRequest(
    request,
    body.seller_secret_token
  );

  try {
    const admin = getSupabaseAdmin();

    if (existingToken) {
      const tokenHash = hashSecretToken(existingToken);
      const { data: existingSeller, error: findError } = await admin
        .from("sellers")
        .select("id, seller_token_hash")
        .eq("seller_token_hash", tokenHash)
        .maybeSingle();

      if (
        findError ||
        !existingSeller ||
        !existingSeller.seller_token_hash ||
        !safeEqual(tokenHash, existingSeller.seller_token_hash)
      ) {
        return NextResponse.json(
          { success: false, error: "Seller profile not found for this token." },
          { status: 404 }
        );
      }

      const { data: updatedSeller, error: updateError } = await admin
        .from("sellers")
        .update({
          store_name: body.store_name.trim(),
          social_handle: body.social_handle?.trim() || null,
          payout_address: payoutAddress,
          updated_at: new Date().toISOString(),
        })
        .eq("id", existingSeller.id)
        .select(
          "id, store_name, social_handle, payout_address, created_at, updated_at"
        )
        .single();

      if (updateError || !updatedSeller) {
        console.error("[seller] profile update failed:", updateError);
        return NextResponse.json(
          {
            success: false,
            error: updateError?.message ?? "Failed to update seller profile.",
          },
          { status: 500 }
        );
      }

      // Never return raw token on updates
      return NextResponse.json({ success: true, seller: updatedSeller });
    }

    // New seller creation: store only SHA-256 hash; return raw token ONCE.
    const rawToken = randomBytes(32).toString("hex");
    const tokenHash = hashSecretToken(rawToken);

    const { data: createdSeller, error: insertError } = await admin
      .from("sellers")
      .insert({
        seller_token_hash: tokenHash,
        store_name: body.store_name.trim(),
        social_handle: body.social_handle?.trim() || null,
        payout_address: payoutAddress,
        updated_at: new Date().toISOString(),
      })
      .select(
        "id, store_name, social_handle, payout_address, created_at, updated_at"
      )
      .single();

    if (insertError || !createdSeller) {
      console.error("[seller] profile save failed:", insertError);
      return NextResponse.json(
        {
          success: false,
          error: insertError?.message ?? "Failed to save seller profile.",
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      seller: createdSeller,
      seller_secret_token: rawToken,
    });
  } catch (error) {
    console.error("[seller] configuration failed:", error);
    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Supabase server configuration is invalid.",
      },
      { status: 500 }
    );
  }
}
