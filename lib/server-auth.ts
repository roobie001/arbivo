import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify as verifySignature,
} from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import type { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildBuyerWalletProofMessage } from "@/lib/wallet-proof";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(id: unknown): id is string {
  return typeof id === "string" && UUID_PATTERN.test(id.trim());
}

export function verifyBuyerWalletProof({
  orderId,
  buyerWallet,
  signatureBase64,
}: {
  orderId: string;
  buyerWallet: string;
  signatureBase64: string;
}): boolean {
  try {
    const pubkey = new PublicKey(buyerWallet.trim());
    const sigBytes = Buffer.from(signatureBase64.trim(), "base64");
    if (sigBytes.length !== 64) return false;

    const spkiDer = Buffer.concat([
      ED25519_SPKI_PREFIX,
      Buffer.from(pubkey.toBytes()),
    ]);
    const keyObject = createPublicKey({
      key: spkiDer,
      format: "der",
      type: "spki",
    });

    const messageBytes = Buffer.from(
      buildBuyerWalletProofMessage(orderId, buyerWallet),
      "utf8"
    );
    return verifySignature(null, messageBytes, keyObject, sigBytes);
  } catch {
    return false;
  }
}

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
