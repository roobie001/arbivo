"use client";

import { useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  Wallet,
} from "lucide-react";
import type { EscrowOrder } from "@/lib/supabase";
import {
  explorerTxUrl,
  isValidSolanaSignature,
  normalizeSolanaNetwork,
  normalizeTokenSymbol,
  shortSolanaAddress,
} from "@/lib/solana";
import { formatTokenAmount } from "@/lib/format";
import { parseOrderMetadata, type PayoutStatus } from "@/lib/storage";
import { cardClass, primaryButtonClass } from "@/lib/ui";

interface SellerSettlementCardProps {
  order: EscrowOrder;
  onSettlementUpdated?: (newStatus: PayoutStatus) => void;
  onRetryPayout?: () => Promise<void>;
}

export function SellerSettlementCard({
  order,
  onSettlementUpdated,
  onRetryPayout,
}: SellerSettlementCardProps) {
  const { metadata } = parseOrderMetadata(order.delivery_notes);
  const payoutStatus: PayoutStatus = metadata.payout_status ?? "PROCESSING";
  const settledAt = metadata.settled_at;
  const payoutError = metadata.payout_error;

  const [copiedTxid, setCopiedTxid] = useState(false);
  const [copiedAddress, setCopiedAddress] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const network = normalizeSolanaNetwork(order.network);
  const tokenSymbol = normalizeTokenSymbol(order.token_symbol);
  const sellerWallet = order.seller_wallet_address || order.vendor_address;
  const totalPayout = Number(order.amount) + Number(order.delivery_fee);
  const releaseSig = order.release_txid;
  const hasRealSig = Boolean(releaseSig && isValidSolanaSignature(releaseSig));

  async function copyValue(val: string, type: "txid" | "addr") {
    await navigator.clipboard.writeText(val);
    if (type === "txid") {
      setCopiedTxid(true);
      setTimeout(() => setCopiedTxid(false), 2000);
    } else {
      setCopiedAddress(true);
      setTimeout(() => setCopiedAddress(false), 2000);
    }
  }

  async function handleConfirmReceipt() {
    if (updating) return;
    setUpdating(true);
    try {
      const now = new Date().toISOString();
      const res = await fetch(`/api/orders/${order.id}/meta`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          payout_status: "SETTLED",
          settled_at: now,
        }),
      });
      if (res.ok) {
        onSettlementUpdated?.("SETTLED");
      }
    } catch (err) {
      console.error("Failed to mark settled:", err);
    } finally {
      setUpdating(false);
    }
  }

  async function handleRetry() {
    if (retrying || !onRetryPayout) return;
    setRetrying(true);
    try {
      await onRetryPayout();
    } finally {
      setRetrying(false);
    }
  }

  return (
    <div className={`${cardClass} overflow-hidden p-5 sm:p-6`}>
      {/* Header */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
            <Wallet className="h-5 w-5" />
          </span>
          <div>
            <h3 className="text-base font-semibold tracking-tight text-white">
              Two-Stage Seller Settlement
            </h3>
            <p className="text-xs text-zinc-400">
              Direct Solana payout to your registered seller wallet
            </p>
          </div>
        </div>

        {/* Status Pill */}
        {payoutStatus === "PROCESSING" && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#38BDF8]/30 bg-[#38BDF8]/10 px-3 py-1 font-mono text-[11px] font-semibold tracking-wider uppercase text-[#38BDF8]">
            <Clock className="h-3.5 w-3.5 animate-pulse" />
            PROCESSING
          </span>
        )}
        {payoutStatus === "SETTLED" && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-3 py-1 font-mono text-[11px] font-semibold tracking-wider uppercase text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5" />
            SETTLED
          </span>
        )}
        {payoutStatus === "FAILED" && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/30 bg-rose-500/10 px-3 py-1 font-mono text-[11px] font-semibold tracking-wider uppercase text-rose-300">
            <AlertCircle className="h-3.5 w-3.5" />
            FAILED
          </span>
        )}
      </div>

      {/* STATE 1: PROCESSING */}
      {payoutStatus === "PROCESSING" && (
        <div className="space-y-4 text-xs">
          <div className="rounded-xl border border-[#38BDF8]/25 bg-[#38BDF8]/[0.07] p-4 text-sky-100">
            <p className="leading-relaxed text-xs">
              <span className="font-semibold text-[#38BDF8]">
                Solana Finality Note:
              </span>{" "}
              Buyer delivery confirmation is recorded. Once you verify the{" "}
              {tokenSymbol} payout in your wallet, confirm receipt below to mark
              your seller ledger settled.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-white/[0.07] bg-[#161A22] p-4">
              <span className="block font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                Net {tokenSymbol} Payout
              </span>
              <strong className="mt-1 block font-mono text-2xl font-bold tabular-nums text-emerald-400">
                {formatTokenAmount(totalPayout, tokenSymbol)}
              </strong>
            </div>
            <div className="rounded-xl border border-white/[0.07] bg-[#161A22] p-4">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  Destination Wallet
                </span>
                <button
                  type="button"
                  onClick={() => void copyValue(sellerWallet, "addr")}
                  className="inline-flex min-h-[28px] items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium text-emerald-400 transition-colors hover:bg-emerald-500/10 hover:text-emerald-300"
                >
                  {copiedAddress ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedAddress ? "Copied" : "Copy"}
                </button>
              </div>
              <span className="mt-1.5 block font-mono text-xs text-zinc-200">
                {shortSolanaAddress(sellerWallet)}
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-white/[0.07] bg-[#161A22] p-4">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                Settlement Signature
              </span>
              {hasRealSig && releaseSig && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void copyValue(releaseSig, "txid")}
                    className="inline-flex min-h-[28px] items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium text-emerald-400 transition-colors hover:bg-emerald-500/10 hover:text-emerald-300"
                  >
                    {copiedTxid ? (
                      <Check className="h-3 w-3" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedTxid ? "Copied" : "Copy"}
                  </button>
                  <a
                    href={explorerTxUrl(releaseSig, network)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-[28px] items-center gap-1 rounded-md px-2 py-0.5 text-xs text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Solscan
                  </a>
                </div>
              )}
            </div>
            <p className="mt-1.5 break-all select-all font-mono text-xs text-zinc-200">
              {hasRealSig
                ? releaseSig
                : "Buyer confirmed release — awaiting vault payout confirmation"}
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleConfirmReceipt()}
            disabled={updating}
            className={`${primaryButtonClass} w-full`}
          >
            {updating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <CheckCircle2 className="h-4 w-4" />
            )}
            Confirm Wallet Receipt (Mark Settled)
          </button>
        </div>
      )}

      {/* STATE 2: SETTLED */}
      {payoutStatus === "SETTLED" && (
        <div className="space-y-4 text-xs">
          <div className="flex items-center gap-3.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-emerald-200">
            <CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-400" />
            <div>
              <p className="text-sm font-semibold text-emerald-300">
                Funds Settled &amp; Verified in Seller Wallet
              </p>
              <p className="mt-0.5 text-xs text-emerald-200/80 font-mono">
                Settled on{" "}
                {settledAt
                  ? new Date(settledAt).toLocaleString()
                  : new Date().toLocaleString()}
              </p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-white/[0.07] bg-[#161A22] p-4">
              <span className="block font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                Net {tokenSymbol} Credited
              </span>
              <strong className="mt-1 block font-mono text-2xl font-bold tabular-nums text-emerald-400">
                {formatTokenAmount(totalPayout, tokenSymbol)}
              </strong>
            </div>
            <div className="rounded-xl border border-white/[0.07] bg-[#161A22] p-4">
              <span className="block font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                Credited To
              </span>
              <span className="mt-1.5 block font-mono text-xs text-zinc-200">
                {shortSolanaAddress(sellerWallet)}
              </span>
            </div>
          </div>

          {hasRealSig && releaseSig && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-[#161A22] p-4">
              <div className="min-w-0">
                <span className="block font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  Settlement Signature
                </span>
                <span className="mt-0.5 block font-mono text-xs text-zinc-200 select-all truncate">
                  {releaseSig.slice(0, 16)}…{releaseSig.slice(-12)}
                </span>
              </div>
              <a
                href={explorerTxUrl(releaseSig, network)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex shrink-0 min-h-[32px] items-center gap-1.5 rounded-lg border border-white/[0.09] bg-[#11141A] px-3 py-1 text-xs font-medium text-emerald-400 transition-colors hover:border-white/20 hover:text-emerald-300"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Solscan
              </a>
            </div>
          )}
        </div>
      )}

      {/* STATE 3: FAILED */}
      {payoutStatus === "FAILED" && (
        <div className="space-y-4 text-xs">
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-rose-200">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
              <div>
                <p className="text-sm font-semibold text-rose-300">
                  Solana Payout Broadcast Interrupted
                </p>
                <p className="mt-1 text-xs text-rose-200/90 leading-relaxed">
                  {payoutError ||
                    "Network timeout broadcasting settlement transaction on Solana."}
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleRetry()}
            disabled={retrying}
            className={`${primaryButtonClass} w-full`}
          >
            {retrying ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
            Retry {tokenSymbol} Payout
          </button>
        </div>
      )}
    </div>
  );
}
