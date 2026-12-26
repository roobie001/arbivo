import { createHash, timingSafeEqual } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

export function safeEqual(actual: unknown, expected: string): boolean {
  if (typeof actual !== "string" || !expected) return false;
  const aBuf = Buffer.from(actual, "utf8");
  const bBuf = Buffer.from(expected, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

export function hashSecretToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function buyerCookieName(orderId: string): string {
  return `arbivo_buyer_${orderId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

export function setBuyerSecretCookie(
  response: NextResponse,
  orderId: string,
  buyerKey: string
): void {
  response.cookies.set({
    name: buyerCookieName(orderId),
    value: buyerKey,
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
    secure: process.env.NODE_ENV === "production",
  });
}

function readBearerToken(request: NextRequest): string | null {
  const auth = request.headers.get("authorization");
  if (!auth) return null;
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function extractBuyerKey(
  request: NextRequest,
  orderId: string,
  bodyKey?: unknown
): string | null {
  const headerKey = request.headers.get("x-arbivo-buyer-key")?.trim();
  if (headerKey) return headerKey;

  if (typeof bodyKey === "string" && bodyKey.trim()) {
    return bodyKey.trim();
  }

  const cookieKey = request.cookies.get(buyerCookieName(orderId))?.value?.trim();
  if (cookieKey) return cookieKey;

  const bearer = readBearerToken(request);
  if (bearer) return bearer;

  return null;
}

export function extractSellerKey(
  request: NextRequest,
  bodyKey?: unknown
): string | null {
  const headerKey = request.headers.get("x-arbivo-seller-key")?.trim();
  if (headerKey) return headerKey;

  if (typeof bodyKey === "string" && bodyKey.trim()) {
    return bodyKey.trim();
  }

  const bearer = readBearerToken(request);
  if (bearer) return bearer;

  return null;
}

export async function authenticateOrderActor(
  admin: SupabaseClient,
  request: NextRequest,
  orderId: string,
  options?: {
    bodyKey?: unknown;
    bodyBuyerKey?: unknown;
  }
): Promise<{
  role: "buyer" | "seller" | null;
  hasSecretRecord: boolean;
}> {
  const { data: secretRow } = await admin
    .from("escrow_order_secrets")
    .select("seller_secret_key, buyer_secret_key")
    .eq("order_id", orderId)
    .maybeSingle();

  if (!secretRow) {
    return { role: null, hasSecretRecord: false };
  }

  const sellerCandidate = extractSellerKey(request, options?.bodyKey);
  if (
    sellerCandidate &&
    secretRow.seller_secret_key &&
    safeEqual(sellerCandidate, secretRow.seller_secret_key)
  ) {
    return { role: "seller", hasSecretRecord: true };
  }

  const buyerCandidate = extractBuyerKey(
    request,
    orderId,
    options?.bodyBuyerKey
  );
  if (
    buyerCandidate &&
    secretRow.buyer_secret_key &&
    safeEqual(buyerCandidate, secretRow.buyer_secret_key)
  ) {
    return { role: "buyer", hasSecretRecord: true };
  }

  return { role: null, hasSecretRecord: true };
}
