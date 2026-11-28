import type { TokenSymbol } from "@/lib/solana";

export interface TokenFiatRate {
  usd: number;
  ngn: number;
}

export interface TokenPrices {
  USDC: TokenFiatRate;
  SOL: TokenFiatRate;
  lastUpdated: number;
  source?: string;
}

const DEFAULT_USD_NGN_FX = 1550;

export const FALLBACK_PRICES: TokenPrices = {
  USDC: { usd: 1.0, ngn: DEFAULT_USD_NGN_FX },
  SOL: { usd: 180.0, ngn: 180.0 * DEFAULT_USD_NGN_FX },
  lastUpdated: 0,
  source: "baseline",
};

const PRICE_CACHE_KEY = "arbivo:token-prices";
const TTL_MS = 60_000;

let memoryCache: TokenPrices = { ...FALLBACK_PRICES };

/**
 * Fetches and caches (60s TTL with graceful fallback) live USDC and SOL prices in USD and NGN.
 */
export async function getTokenPrices(): Promise<TokenPrices> {
  const now = Date.now();
  if (memoryCache.lastUpdated > 0 && now - memoryCache.lastUpdated < TTL_MS) {
    return memoryCache;
  }

  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(PRICE_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as TokenPrices;
        if (
          parsed?.USDC?.usd > 0 &&
          parsed?.SOL?.usd > 0 &&
          now - parsed.lastUpdated < 90_000
        ) {
          memoryCache = parsed;
          return parsed;
        }
      }
    } catch {
      // Ignore storage read errors
    }

    try {
      const res = await fetch("/api/rates", { signal: AbortSignal.timeout(3500) });
      if (res.ok) {
        const data = (await res.json()) as TokenPrices;
        if (data?.USDC?.usd > 0 && data?.SOL?.usd > 0) {
          memoryCache = { ...data, lastUpdated: data.lastUpdated || now };
          try {
            window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify(memoryCache));
          } catch {
            // Ignore quota errors
          }
          return memoryCache;
        }
      }
    } catch {
      // Continue to direct fallback
    }
  }

  // Direct CoinGecko fallback (works on server or if /api/rates is unavailable)
  try {
    const cgRes = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=solana,usd-coin&vs_currencies=usd,ngn",
      { signal: AbortSignal.timeout(3500), headers: { Accept: "application/json" } }
    );
    if (cgRes.ok) {
      const data = (await cgRes.json()) as {
        solana?: { usd?: number; ngn?: number };
        "usd-coin"?: { usd?: number; ngn?: number };
      };
      const solUsd = data.solana?.usd;
      const solNgn = data.solana?.ngn;
      const usdcUsd = data["usd-coin"]?.usd ?? 1.0;
      const usdcNgn = data["usd-coin"]?.ngn ?? (solUsd && solNgn ? solNgn / solUsd : DEFAULT_USD_NGN_FX);

      if (solUsd && solUsd > 0 && solNgn && solNgn > 0) {
        memoryCache = {
          USDC: { usd: usdcUsd, ngn: usdcNgn },
          SOL: { usd: solUsd, ngn: solNgn },
          lastUpdated: now,
          source: "coingecko",
        };
        return memoryCache;
      }
    }
  } catch {
    // Fall back to Jupiter USD + baseline FX
  }

  try {
    const jupRes = await fetch(
      "https://api.jup.ag/price/v2?ids=So11111111111111111111111111111111111111112,EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      { signal: AbortSignal.timeout(3500), headers: { Accept: "application/json" } }
    );
    if (jupRes.ok) {
      const jup = (await jupRes.json()) as {
        data?: Record<string, { price?: string }>;
      };
      const solPrice = Number.parseFloat(
        jup.data?.So11111111111111111111111111111111111111112?.price ?? "0"
      );
      const usdcPrice =
        Number.parseFloat(
          jup.data?.EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v?.price ?? "1"
        ) || 1.0;
      if (solPrice > 0) {
        const fx = memoryCache.USDC.ngn > 0 ? memoryCache.USDC.ngn / memoryCache.USDC.usd : DEFAULT_USD_NGN_FX;
        memoryCache = {
          USDC: { usd: usdcPrice, ngn: Math.round(usdcPrice * fx) },
          SOL: { usd: solPrice, ngn: Math.round(solPrice * fx) },
          lastUpdated: now,
          source: "jupiter",
        };
        return memoryCache;
      }
    }
  } catch {
    // Use existing cache or baseline
  }

  return memoryCache;
}

/**
 * Formats USD and NGN equivalents cleanly without double symbols like "≈ <" or "$< $0.01".
 */
export function formatTokenEquivalents(
  amount: number,
  tokenSymbol: TokenSymbol = "USDC",
  prices?: TokenPrices | null
): {
  usd: string;
  ngn: string;
  summary: string;
} {
  if (!Number.isFinite(amount) || amount <= 0) {
    return {
      usd: "$0.00",
      ngn: "₦0",
      summary: "$0.00 USD / ₦0 NGN",
    };
  }

  const activePrices = prices ?? memoryCache;
  const rate = activePrices[tokenSymbol] ?? FALLBACK_PRICES[tokenSymbol];
  const usdVal = amount * rate.usd;
  const ngnVal = amount * rate.ngn;

  let usd: string;
  let isUnderCent = false;
  if (usdVal > 0 && usdVal < 0.01) {
    isUnderCent = true;
    usd = "< $0.01";
  } else {
    usd = `$${usdVal.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  let ngn: string;
  let isUnderNaira = false;
  if (ngnVal > 0 && ngnVal < 1) {
    isUnderNaira = true;
    ngn = "< ₦1";
  } else if (ngnVal < 100) {
    ngn = `₦${ngnVal.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  } else {
    ngn = `₦${Math.round(ngnVal).toLocaleString("en-US")}`;
  }

  const usdPart = isUnderCent ? `${usd} USD` : `~ ${usd} USD`;
  const ngnPart = isUnderNaira ? `${ngn} NGN` : `~ ${ngn} NGN`;

  return {
    usd,
    ngn,
    summary: `${usdPart} / ${ngnPart}`,
  };
}
