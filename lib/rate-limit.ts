import { NextResponse, type NextRequest } from "next/server";

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;

function pruneExpired(now: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [key, bucket] of buckets.entries()) {
    if (bucket.resetAt <= now) {
      buckets.delete(key);
    }
  }
  // If still oversized after pruning expired entries, clear oldest portion
  if (buckets.size >= MAX_BUCKETS) {
    let deleted = 0;
    const target = Math.floor(MAX_BUCKETS / 2);
    for (const key of buckets.keys()) {
      buckets.delete(key);
      deleted += 1;
      if (deleted >= target) break;
    }
  }
}

function consumeBucket(
  key: string,
  limit: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number; remaining: number } {
  const now = Date.now();
  pruneExpired(now);

  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return {
      allowed: true,
      retryAfterSec: Math.ceil(windowMs / 1000),
      remaining: Math.max(0, limit - 1),
    };
  }

  existing.count += 1;
  const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
  if (existing.count > limit) {
    return { allowed: false, retryAfterSec, remaining: 0 };
  }

  return {
    allowed: true,
    retryAfterSec,
    remaining: Math.max(0, limit - existing.count),
  };
}

/**
 * Extracts a platform-verified client IP without trusting client-spoofable
 * `X-Forwarded-For` headers.
 */
export function getTrustedClientIp(request: NextRequest): string {
  // Vercel sets x-vercel-forwarded-for at its edge proxy and strips client-injected values.
  if (process.env.VERCEL === "1") {
    const vercelIp = request.headers
      .get("x-vercel-forwarded-for")
      ?.split(",")[0]
      ?.trim();
    if (vercelIp) return vercelIp;
  }

  // Cloudflare sets cf-connecting-ip when traffic originates exclusively from Cloudflare.
  if (process.env.TRUST_CLOUDFLARE_IP === "1") {
    const cfIp = request.headers.get("cf-connecting-ip")?.trim();
    if (cfIp) return cfIp;
  }

  const runtimeIp = (request as NextRequest & { ip?: string }).ip?.trim();
  if (runtimeIp) return runtimeIp;

  // Never trust client-supplied X-Forwarded-For.
  return "unattributed-client";
}

export function enforceOrderRateLimits({
  request,
  routeName,
  orderId,
  perIpLimit,
  perOrderLimit,
  windowMs = 60_000,
}: {
  request: NextRequest;
  routeName: string;
  orderId: string;
  perIpLimit: number;
  perOrderLimit: number;
  windowMs?: number;
}): NextResponse | null {
  const clientIp = getTrustedClientIp(request);
  const method = request.method.toUpperCase();

  const ipResult = consumeBucket(
    `ip:${routeName}:${method}:${clientIp}`,
    perIpLimit,
    windowMs
  );
  if (!ipResult.allowed) {
    return NextResponse.json(
      {
        success: false,
        error: "Too many requests from this IP. Please slow down and retry.",
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(ipResult.retryAfterSec),
          "X-RateLimit-Remaining": "0",
        },
      }
    );
  }

  const orderResult = consumeBucket(
    `order:${routeName}:${method}:${orderId}`,
    perOrderLimit,
    windowMs
  );
  if (!orderResult.allowed) {
    return NextResponse.json(
      {
        success: false,
        error:
          "Too many verification/status requests for this order. Please wait a moment and retry.",
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(orderResult.retryAfterSec),
          "X-RateLimit-Remaining": "0",
        },
      }
    );
  }

  return null;
}
