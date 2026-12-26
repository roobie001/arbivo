"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Clock,
  History,
  Loader2,
  RefreshCw,
  Smartphone,
  Wallet,
  X,
} from "lucide-react";
import {
  normalizeSolanaNetwork,
  normalizeTokenSymbol,
  type SolanaNetwork,
  type TokenSymbol,
} from "@/lib/solana";
import { formatTokenAmount } from "@/lib/format";
import {
  getRecentDeals,
  mergeRecentDeals,
  saveSellerProfile,
  STORAGE_SYNC_EVENT,
  type DealRecord,
} from "@/lib/storage";
import {
  cardClass,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "@/lib/ui";

interface RecentDealsProps {
  onOpenSellerDashboard?: () => void;
}

export function RecentDeals({ onOpenSellerDashboard }: RecentDealsProps) {
  const [deals, setDeals] = useState<DealRecord[]>(() => getRecentDeals());

  useEffect(() => {
    function syncDeals() {
      setDeals(getRecentDeals());
    }
    window.addEventListener(STORAGE_SYNC_EVENT, syncDeals);
    window.addEventListener("storage", syncDeals);
    return () => {
      window.removeEventListener(STORAGE_SYNC_EVENT, syncDeals);
      window.removeEventListener("storage", syncDeals);
    };
  }, []);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [syncQuery, setSyncQuery] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  function extractSellerTokenFromInput(input: string): string | null {
    const trimmed = input.trim();
    if (/^[a-f0-9]{64}$/i.test(trimmed)) return trimmed;
    try {
      const parsed = new URL(trimmed);
      if (parsed.hash.length > 1) {
        const hp = new URLSearchParams(parsed.hash.slice(1));
        const ht = hp.get("sellerToken")?.trim();
        if (ht && /^[a-f0-9]{64}$/i.test(ht)) return ht;
      }
      const qt = parsed.searchParams.get("sellerToken")?.trim();
      if (qt && /^[a-f0-9]{64}$/i.test(qt)) return qt;
    } catch {
      // Not a full URL
    }
    return null;
  }

  async function handleSync(e: React.FormEvent) {
    e.preventDefault();
    const token = extractSellerTokenFromInput(syncQuery);
    if (!token) {
      setSyncError(
        "Paste your Seller Sync Link (or 64-character Seller Token) copied from your original device."
      );
      return;
    }

    setSyncing(true);
    setSyncError(null);
    setSyncResult(null);

    try {
      const res = await fetch("/api/seller/orders", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-arbivo-seller-token": token,
        },
        body: JSON.stringify({}),
        cache: "no-store",
      });
      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        seller?: {
          store_name: string;
          social_handle?: string | null;
          payout_address: string;
        };
        orders?: Array<{
          id: string;
          item_title: string;
          amount: number;
          delivery_fee?: number;
          token_symbol?: TokenSymbol;
          network?: SolanaNetwork;
          status: string;
          created_at: string;
          seller_wallet_address?: string;
          vendor_address?: string;
          sellerKey?: string;
        }>;
        error?: string;
      } | null;

      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Seller sync lookup failed.");
      }

      if (data.seller) {
        saveSellerProfile({
          store_name: data.seller.store_name,
          phone: "",
          social_handle: data.seller.social_handle ?? "",
          payout_address: data.seller.payout_address,
          seller_secret_token: token,
        });
      }

      const orders = data.orders ?? [];
      if (orders.length === 0) {
        setSyncResult(
          "Seller profile synced! No escrow orders have been created yet."
        );
        return;
      }

      const importedDeals: DealRecord[] = orders.map((ord) => ({
        id: ord.id,
        item_title: ord.item_title,
        amount: Number(ord.amount),
        delivery_fee: Number(ord.delivery_fee || 0),
        token_symbol: normalizeTokenSymbol(ord.token_symbol),
        network: normalizeSolanaNetwork(ord.network),
        role: "seller",
        status: ord.status,
        created_at: ord.created_at,
        sellerKey: ord.sellerKey,
        vendor_address: ord.seller_wallet_address || ord.vendor_address,
      }));

      mergeRecentDeals(importedDeals);
      setDeals(getRecentDeals());
      setSyncResult(
        `Successfully synced ${importedDeals.length} seller orders to this device!`
      );
      setSyncQuery("");
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : "Sync lookup failed.");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <section aria-labelledby="recent-deals-heading" className="mt-14 w-full">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-emerald-400" />
          <h2
            id="recent-deals-heading"
            className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-zinc-400"
          >
            Recent Escrow Deals ({deals.length})
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {onOpenSellerDashboard && (
            <button
              type="button"
              onClick={onOpenSellerDashboard}
              className="inline-flex flex-1 sm:flex-initial min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#11141A] px-3.5 py-1.5 text-xs font-semibold text-zinc-200 transition-colors hover:border-white/20 hover:bg-[#161A22] hover:text-white"
            >
              <Wallet className="h-3.5 w-3.5 text-emerald-400" />
              Seller Dashboard
            </button>
          )}

          <button
            type="button"
            onClick={() => setSyncModalOpen(true)}
            className="inline-flex flex-1 sm:flex-initial min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1.5 text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/20"
          >
            <Smartphone className="h-3.5 w-3.5" />
            Sync from Another Device
          </button>
        </div>
      </div>

      {deals.length === 0 ? (
        <div className={`${cardClass} p-8 text-center`}>
          <Clock className="mx-auto mb-2.5 h-7 w-7 text-zinc-500" />
          <p className="text-base font-semibold text-white">
            No local escrow orders yet
          </p>
          <p className="mt-1 text-xs text-zinc-400">
            Create an escrow link or sync orders previously created on your
            mobile phone or another device.
          </p>
          <button
            type="button"
            onClick={() => setSyncModalOpen(true)}
            className={`${secondaryButtonClass} mx-auto mt-4 text-xs font-semibold`}
          >
            <Smartphone className="h-4 w-4 text-emerald-400" />
            Lookup &amp; Sync My Orders
          </button>
        </div>
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          {deals.slice(0, 6).map((deal) => {
            const isReleased = deal.status === "FUNDS_RELEASED";
            const isDisputed = deal.status === "DISPUTED";
            const isHeld = deal.status === "HELD_IN_ESCROW";
            const isDispatched = deal.status === "DISPATCHED";
            const tokenSymbol = normalizeTokenSymbol(deal.token_symbol);

            return (
              <div
                key={deal.id}
                className={`${cardClass} flex flex-col justify-between p-5 transition-all hover:border-emerald-500/35`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`rounded-md px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${deal.role === "seller"
                        ? "bg-emerald-500/10 text-emerald-300 border border-emerald-500/25"
                        : "bg-[#38BDF8]/10 text-[#38BDF8] border border-[#38BDF8]/25"
                        }`}
                    >
                      {deal.role === "seller" ? "Seller" : "Buyer"}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                      {new Date(deal.created_at).toLocaleDateString()}
                    </span>
                  </div>

                  <h3 className="mt-2.5 truncate font-semibold text-white text-sm sm:text-base">
                    {deal.item_title}
                  </h3>
                  <p className="mt-1 font-mono text-base font-bold tabular-nums text-emerald-400">
                    {formatTokenAmount(
                      deal.amount + (deal.delivery_fee || 0),
                      tokenSymbol
                    )}
                  </p>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-white/[0.07] pt-3">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${isReleased
                      ? "border border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                      : isDisputed
                        ? "border border-rose-500/35 bg-rose-500/10 text-rose-300"
                        : isDispatched
                          ? "border border-[#38BDF8]/30 bg-[#38BDF8]/10 text-[#38BDF8]"
                          : isHeld
                            ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                            : "border border-white/[0.08] bg-[#161A22] text-zinc-300"
                      }`}
                  >
                    {isReleased
                      ? "Released"
                      : isDisputed
                        ? "Disputed"
                        : isDispatched
                          ? "Dispatched"
                          : isHeld
                            ? "In Escrow"
                            : "Awaiting Deposit"}
                  </span>

                  <Link
                    href={`/order/${deal.id}${deal.sellerKey
                      ? `#key=${encodeURIComponent(deal.sellerKey)}`
                      : deal.buyerKey
                        ? `#buyerKey=${encodeURIComponent(deal.buyerKey)}`
                        : ""
                      }`}
                    className="inline-flex min-h-[32px] items-center gap-1 text-xs font-semibold text-emerald-400 transition-colors hover:text-emerald-300 hover:underline"
                  >
                    Track <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Sync from Another Device Modal */}
      {syncModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 backdrop-blur-sm p-0 sm:items-center sm:p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-md rounded-t-2xl sm:rounded-2xl border border-white/[0.1] bg-[#11141A] p-6 shadow-2xl"
          >
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                  <Smartphone className="h-5 w-5" />
                </span>
                <h3 className="text-base sm:text-lg font-semibold tracking-tight text-white">
                  Sync Orders from Another Device
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSyncModalOpen(false)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="text-xs text-zinc-400 leading-relaxed">
              Paste your Seller Sync Link or 64-character Seller Token from your
              original device to securely restore your seller orders. Buyers
              should save their private{" "}
              <code className="font-mono text-zinc-300">#buyerKey=</code>{" "}
              tracker link directly.
            </p>

            <form onSubmit={handleSync} className="mt-4 space-y-3.5">
              <input
                value={syncQuery}
                onChange={(e) => setSyncQuery(e.target.value)}
                placeholder="Paste Seller Sync Link or 64-char token"
                className={`${inputClass} font-mono text-xs sm:text-sm`}
              />

              {syncResult && (
                <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300">
                  {syncResult}
                </p>
              )}

              {syncError && (
                <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                  {syncError}
                </p>
              )}

              <button
                type="submit"
                disabled={syncing || !syncQuery.trim()}
                className={`${primaryButtonClass} w-full`}
              >
                {syncing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                Find &amp; Restore Orders
              </button>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
