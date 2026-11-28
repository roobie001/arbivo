import { NextResponse } from "next/server";
import { FALLBACK_PRICES, type TokenPrices } from "@/lib/pricing";

const TTL_MS = 60_000;
const DEFAULT_USD_NGN_FX = 1550;

let serverPriceCache: TokenPrices = { ...FALLBACK_PRICES };

export async function GET() {
  const now = Date.now();
  if (serverPriceCache.lastUpdated > 0 && now - serverPriceCache.lastUpdated < TTL_MS) {
    return NextResponse.json(serverPriceCache, {
      headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" },
    });
  }

  let solUsd: number | null = null;
  let usdcUsd: number | null = null;
  let ngnPerUsd: number | null = null;

  // 1. Primary: CoinGecko SOL & USDC in USD + NGN
  try {
    const cgRes = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=solana,usd-coin&vs_currencies=usd,ngn",
      {
        signal: AbortSignal.timeout(3500),
        headers: { Accept: "application/json" },
      }
    );
    if (cgRes.ok) {
      const data = (await cgRes.json()) as {
        solana?: { usd?: number; ngn?: number };
        "usd-coin"?: { usd?: number; ngn?: number };
      };
      if (data.solana?.usd && data.solana?.ngn && data.solana.usd > 0) {
        const sUsd = Number(data.solana.usd);
        const sNgn = Number(data.solana.ngn);
        const uUsd = Number(data["usd-coin"]?.usd ?? 1.0);
        const uNgn = Number(data["usd-coin"]?.ngn ?? sNgn / sUsd);
        serverPriceCache = {
          USDC: { usd: uUsd, ngn: uNgn },
          SOL: { usd: sUsd, ngn: sNgn },
          lastUpdated: now,
          source: "coingecko",
        };
        return NextResponse.json(serverPriceCache, {
          headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" },
        });
      }
      if (data["usd-coin"]?.ngn && data["usd-coin"]?.usd) {
        ngnPerUsd = data["usd-coin"].ngn / data["usd-coin"].usd;
      }
    }
  } catch {
    // Continue to Jupiter Price API v2
  }

  // 2. Jupiter Price API v2 for live Solana ecosystem USD pricing
  try {
    const jupRes = await fetch(
      "https://api.jup.ag/price/v2?ids=So11111111111111111111111111111111111111112,EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      {
        signal: AbortSignal.timeout(3500),
        headers: { Accept: "application/json" },
      }
    );
    if (jupRes.ok) {
      const jup = (await jupRes.json()) as {
        data?: Record<string, { price?: string }>;
      };
      const parsedSol = Number.parseFloat(
        jup.data?.So11111111111111111111111111111111111111112?.price ?? "0"
      );
      const parsedUsdc = Number.parseFloat(
        jup.data?.EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v?.price ?? "0"
      );
      if (parsedSol > 0) solUsd = parsedSol;
      if (parsedUsdc > 0) usdcUsd = parsedUsdc;
    }
  } catch {
    // Continue to fallback
  }

  if (solUsd && solUsd > 0) {
    const fx = ngnPerUsd ?? DEFAULT_USD_NGN_FX;
    const effectiveUsdc = usdcUsd && usdcUsd > 0 ? usdcUsd : 1.0;
    serverPriceCache = {
      USDC: { usd: effectiveUsdc, ngn: Math.round(effectiveUsdc * fx) },
      SOL: { usd: solUsd, ngn: Math.round(solUsd * fx) },
      lastUpdated: now,
      source: "jupiter",
    };
    return NextResponse.json(serverPriceCache, {
      headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" },
    });
  }

  if (serverPriceCache.lastUpdated === 0) {
    serverPriceCache.lastUpdated = now;
  }

  return NextResponse.json(serverPriceCache, {
    headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" },
  });
}
