"use client";

import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Check,
  ExternalLink,
  EyeOff,
  Loader2,
  Shield,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert,
  Truck,
  Wallet,
} from "lucide-react";
import type { EscrowOrder } from "@/lib/supabase";
import {
  explorerTxUrl,
  getSolanaNetworkLabel,
  isValidSolanaSignature,
  normalizeSolanaNetwork,
  normalizeTokenSymbol,
  shortSolanaAddress,
} from "@/lib/solana";
import {
  getBrowserSolanaProvider,
  signBuyerWalletProof,
  subscribeBrowserSolanaProvider,
} from "@/lib/browser-wallet";
import {
  formatTokenAmount,
  formatTokenEquivalents,
  getTokenPrices,
  type TokenPrices,
} from "@/lib/format";
import { DEFAULT_DIAL_CODE, toE164 } from "@/lib/phone";
import { VAULT_NAME } from "@/lib/constants";
import {
  getOrderBuyerKey,
  saveBuyerProfile,
  saveOrderBuyerKey,
  saveRecentDeal,
} from "@/lib/storage";
import {
  cardClass,
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "@/lib/ui";
import { ArbivoLogo } from "@/components/BrandLogo";
import { ContinueOnAnotherDeviceCard } from "@/components/ContinueOnAnotherDeviceCard";
import { PageShell } from "@/components/page-shell";
import { PhoneInput } from "@/components/phone-input";
import { SolanaCheckoutModal } from "@/components/solana-checkout-modal";

interface PayClientProps {
  initialOrder: EscrowOrder;
  initialClaimed?: boolean;
  initialHasBuyerCookie?: boolean;
}

export function PayClient({
  initialOrder,
  initialClaimed = false,
  initialHasBuyerCookie = false,
}: PayClientProps) {
  const router = useRouter();
  const [order, setOrder] = useState<EscrowOrder>(initialOrder);

  // Buyer Form Details — strictly empty defaults (never pre-fill fake identities)
  const [buyerName, setBuyerName] = useState("");
  const [dialCode, setDialCode] = useState(DEFAULT_DIAL_CODE.dial);
  const [buyerPhone, setBuyerPhone] = useState("");
  const [doorstepAddress, setDoorstepAddress] = useState("");
  const [landmark, setLandmark] = useState("");
  const [saveLocally, setSaveLocally] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [txid, setTxid] = useState<string | null>(
    initialOrder.deposit_txid ||
    initialOrder.fund_txid ||
    (initialOrder.status !== "PENDING_PAYMENT" ? "confirmed" : null)
  );
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [toastVerified, setToastVerified] = useState(false);
  const [prices, setPrices] = useState<TokenPrices | null>(null);
  const [buyerKey, setBuyerKey] = useState<string | null>(() =>
    getOrderBuyerKey(initialOrder.id)
  );
  const [claimedLocked, setClaimedLocked] = useState(false);
  const [walletProof, setWalletProof] = useState<{
    buyerWallet: string;
    signatureBase64: string;
  } | null>(null);
  const [verifyingWallet, setVerifyingWallet] = useState(false);

  const mounted = useSyncExternalStore(
    () => () => undefined,
    () => true,
    () => false
  );

  const hasBrowserWallet = useSyncExternalStore(
    subscribeBrowserSolanaProvider,
    () => Boolean(getBrowserSolanaProvider()),
    () => false
  );

  const network = normalizeSolanaNetwork(order.network);
  const tokenSymbol = normalizeTokenSymbol(order.token_symbol);
  const networkLabel = getSolanaNetworkLabel(network);

  useEffect(() => {
    void getTokenPrices().then(setPrices);
  }, []);

  useEffect(() => {
    if (checkoutOpen) return;
    let active = true;

    const interval = window.setInterval(async () => {
      try {
        const res = await fetch(
          `/api/orders/${encodeURIComponent(order.id)}/status?ts=${Date.now()}`,
          {
            cache: "no-store",
            credentials: "include",
            headers: {
              "Cache-Control": "no-cache",
              ...(buyerKey ? { "x-arbivo-buyer-key": buyerKey } : {}),
            },
          }
        );
        if (!res.ok) return;
        const data = (await res.json()) as {
          status?: EscrowOrder["status"];
          deposit_txid?: string | null;
          fund_txid?: string | null;
        };
        if (active && data.status) {
          setOrder((prev) => ({
            ...prev,
            status: data.status!,
            deposit_txid: data.deposit_txid ?? prev.deposit_txid,
            fund_txid: data.fund_txid ?? prev.fund_txid,
          }));
          if (
            data.status === "HELD_IN_ESCROW" ||
            data.status === "DISPATCHED" ||
            data.status === "FUNDS_RELEASED"
          ) {
            setTxid(data.deposit_txid || data.fund_txid || "confirmed");
            setCheckoutOpen(false);
            setToastVerified(true);
          }
        }
      } catch {
        // Retry on next interval
      }
    }, 4000);

    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [buyerKey, checkoutOpen, order.id]);

  async function handleConnectAndProveWallet() {
    setError(null);
    const provider = getBrowserSolanaProvider();
    if (!provider) {
      setError("No browser Solana wallet detected. Use Manual Transfer after submitting.");
      return;
    }
    setVerifyingWallet(true);
    try {
      const proof = await signBuyerWalletProof(provider, order.id);
      setWalletProof(proof);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Wallet signature verification was cancelled."
      );
    } finally {
      setVerifyingWallet(false);
    }
  }

  async function handlePay(event: FormEvent) {
    event.preventDefault();
    if (!order) return;
    setError(null);

    const phone = toE164(dialCode, buyerPhone);
    if (!buyerName.trim() || !phone) {
      setError(
        "Please enter your name / alias and a valid E.164 contact phone number."
      );
      return;
    }

    const trimmedAddress = doorstepAddress.trim();
    const trimmedLandmark = landmark.trim();

    if (saveLocally) {
      saveBuyerProfile({
        name: buyerName.trim(),
        dialCode,
        phone: buyerPhone.trim(),
        doorstep_address: trimmedAddress || undefined,
        landmark: trimmedLandmark || undefined,
      });
    }

    setSubmitting(true);
    try {
      const existingBuyerKey = buyerKey ?? getOrderBuyerKey(order.id);
      const res = await fetch(
        `/api/orders/${encodeURIComponent(order.id)}/buyer`,
        {
          method: "PATCH",
          credentials: "include",
          headers: {
            "content-type": "application/json",
            ...(existingBuyerKey
              ? { "x-arbivo-buyer-key": existingBuyerKey }
              : {}),
          },
          body: JSON.stringify({
            buyer_name: buyerName.trim(),
            buyer_phone: phone,
            buyer_address: trimmedAddress || null,
            delivery_note: trimmedLandmark || null,
            ...(existingBuyerKey ? { buyerKey: existingBuyerKey } : {}),
          }),
        }
      );

      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        buyerKey?: string;
        error?: string;
      } | null;

      if (!res.ok || !data?.success) {
        if ((res.status === 403 || res.status === 409) && !existingBuyerKey) {
          setClaimedLocked(true);
        }
        setError(data?.error || "Failed to save buyer details.");
        return;
      }

      const activeKey = data.buyerKey || existingBuyerKey || undefined;
      if (activeKey) {
        setBuyerKey(activeKey);
        saveOrderBuyerKey(order.id, activeKey);
      }

      if (walletProof && !order.buyer_wallet && activeKey) {
        const walletRes = await fetch(
          `/api/orders/${encodeURIComponent(order.id)}/buyer-wallet`,
          {
            method: "POST",
            credentials: "include",
            headers: {
              "content-type": "application/json",
              "x-arbivo-buyer-key": activeKey,
            },
            body: JSON.stringify({
              buyer_wallet: walletProof.buyerWallet,
              signature: walletProof.signatureBase64,
              buyerKey: activeKey,
            }),
          }
        );
        const walletJson = (await walletRes.json().catch(() => null)) as {
          success?: boolean;
          buyer_wallet?: string;
          error?: string;
        } | null;
        if (walletRes.ok && walletJson?.buyer_wallet) {
          setOrder((prev) => ({
            ...prev,
            buyer_wallet: walletJson.buyer_wallet,
          }));
        } else if (!walletRes.ok) {
          setError(
            walletJson?.error || "Could not verify wallet ownership on order."
          );
          return;
        }
      }

      saveRecentDeal({
        id: order.id,
        item_title: order.item_title,
        amount: Number(order.amount),
        delivery_fee: Number(order.delivery_fee || 0),
        token_symbol: tokenSymbol,
        network,
        role: "buyer",
        status: order.status,
        created_at: order.created_at,
        ...(activeKey ? { buyerKey: activeKey } : {}),
        vendor_address: order.seller_wallet_address || order.vendor_address,
      });

      setCheckoutOpen(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save buyer details."
      );
    } finally {
      setSubmitting(false);
    }
  }

  function getTrackerPath(): string {
    const activeKey = buyerKey ?? getOrderBuyerKey(order.id);
    return activeKey
      ? `/order/${order.id}#buyerKey=${encodeURIComponent(activeKey)}`
      : `/order/${order.id}`;
  }

  function recordFunding(signature: string) {
    setError(null);
    setTxid(signature);
    setCheckoutOpen(false);
    setToastVerified(true);
    setOrder((current) => ({
      ...current,
      status: "HELD_IN_ESCROW",
      deposit_txid: signature,
      fund_txid: signature,
      paid_at: new Date().toISOString(),
      funded_at: new Date().toISOString(),
    }));
    router.push(getTrackerPath());
  }

  const total = Number(order.amount) + Number(order.delivery_fee);
  const displayedTxid =
    txid ??
    (order.status === "HELD_IN_ESCROW"
      ? order.deposit_txid || order.fund_txid
      : null);
  const hasSolscanSig = Boolean(
    displayedTxid && isValidSolanaSignature(displayedTxid)
  );
  const isDisputed = order.status === "DISPUTED";
  const isPaid =
    order.status === "HELD_IN_ESCROW" ||
    order.status === "DISPATCHED" ||
    order.status === "FUNDS_RELEASED";
  const activeBuyerKey = mounted ? buyerKey : null;
  const showClaimedInstructions =
    !isDisputed &&
    !isPaid &&
    !displayedTxid &&
    (claimedLocked ||
      (initialClaimed && !initialHasBuyerCookie && !activeBuyerKey));

  const buyerHeaderSlot = (
    <div className="flex shrink-0 items-center gap-2">
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 sm:px-3 py-1 text-xs font-semibold text-emerald-400">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
        <span className="hidden sm:inline">Protected Checkout</span>
        <span className="sm:hidden">Protected</span>
      </span>
      <span
        className={`rounded-full px-2.5 py-1 font-mono text-[11px] font-semibold ${network === "devnet"
          ? "border border-[#38BDF8]/30 bg-[#38BDF8]/10 text-[#38BDF8]"
          : "border border-emerald-500/30 bg-emerald-500/12 text-emerald-400"
          }`}
      >
        {networkLabel}
      </span>
    </div>
  );

  return (
    <PageShell role="buyer" rightSlot={buyerHeaderSlot}>
      {/* Prominent Real-Time On-Chain Deposit Banner */}
      {(toastVerified || (displayedTxid && isPaid)) && (
        <div className="mb-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3.5 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-4 sm:p-5 shadow-lg shadow-emerald-500/5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/35 bg-emerald-500/20 text-emerald-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <p className="font-bold text-white text-sm sm:text-base">
                Deposit Verified On-Chain — Funds Locked in Arbivo Vault
              </p>
              <p className="text-xs text-emerald-300/90 mt-0.5">
                Payment confirmed on {networkLabel}. The seller is now
                authorized to dispatch your order.
              </p>
            </div>
          </div>
          {hasSolscanSig && displayedTxid && (
            <a
              href={explorerTxUrl(displayedTxid, network)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 min-h-[38px] items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-3.5 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 transition-colors"
            >
              <span>View on Solscan</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      )}

      {/* Order Header with Arbivo Emblem */}
      <div className="mb-6 text-center">
        <ArbivoLogo className="mx-auto mb-3.5 h-12 w-12 sm:h-14 sm:w-14" />
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white leading-tight">
          {order.item_title}
        </h1>
        <p className="mt-1.5 text-sm sm:text-base text-zinc-400">
          Sold by{" "}
          <span className="font-semibold text-zinc-200">
            {order.seller_name}
          </span>
        </p>
      </div>

      {/* Escrow Shield Banner */}
      <div className="mb-6 flex gap-3.5 rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.08] p-4 sm:p-5">
        <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-400 mt-0.5" />
        <div className="text-xs sm:text-sm leading-relaxed text-emerald-100/90">
          <span className="font-semibold text-emerald-300">
            {VAULT_NAME} Protected:
          </span>{" "}
          Your {tokenSymbol} payment is verified on {networkLabel}. The seller
          receives payout only after you inspect and confirm delivery.
        </div>
      </div>

      {/* Order Pricing Card */}
      <div className={`${cardClass} mb-6 p-5 sm:p-6`}>
        <div className="flex items-center justify-between gap-3">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-400">
            Total Escrow Due (Item + Delivery)
          </span>
          <div className="text-right">
            <strong className="block font-mono text-2xl sm:text-3xl font-bold tabular-nums text-emerald-400">
              {formatTokenAmount(total, tokenSymbol)}
            </strong>
            <p className="font-mono text-xs font-medium text-zinc-400 mt-0.5 tabular-nums">
              {formatTokenEquivalents(total, tokenSymbol, prices).summary}
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3 text-xs text-zinc-400">
          <span>
            Item:{" "}
            <strong className="font-mono text-zinc-200 tabular-nums">
              {formatTokenAmount(Number(order.amount), tokenSymbol)}
            </strong>
          </span>
          <span>
            Delivery Fee:{" "}
            <strong className="font-mono text-zinc-200 tabular-nums">
              {formatTokenAmount(Number(order.delivery_fee), tokenSymbol)}
            </strong>
          </span>
        </div>
      </div>

      {/* Disputed Order State */}
      {isDisputed ? (
        <div className={`${cardClass} border-rose-500/35 bg-rose-500/10 p-7 text-center`}>
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-rose-500/35 bg-rose-500/20 text-rose-400">
            <ShieldAlert className="h-7 w-7" />
          </div>
          <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight">
            Escrow Order Disputed &amp; Frozen
          </h2>
          <p className="mt-2 text-sm text-zinc-300 leading-relaxed max-w-sm mx-auto">
            This order is currently frozen under dispute review and cannot accept new checkout deposits.
          </p>
          <div className="mt-6">
            <Link
              href={getTrackerPath()}
              className={`${secondaryButtonClass} w-full sm:w-auto px-6`}
            >
              View Order &amp; Dispute Status <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      ) : displayedTxid || isPaid ? (
        <div className={`${cardClass} p-7 text-center`}>
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#10B981] text-[#04130D] shadow-lg shadow-emerald-500/20">
            <Check className="h-7 w-7 stroke-[2.5]" />
          </div>
          <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight">
            Payment Held in Arbivo Escrow
          </h2>
          <p className="mt-2 text-sm text-zinc-300 leading-relaxed max-w-sm mx-auto">
            Your {tokenSymbol} deposit has been verified on {networkLabel}. The
            seller has been notified to fulfill your order.
          </p>

          <div className="mt-6 flex flex-col gap-3 sm:flex-row">
            <Link
              href={getTrackerPath()}
              className={`${primaryButtonClass} flex-1`}
            >
              View Order &amp; Track <ArrowRight className="h-4 w-4" />
            </Link>

            {hasSolscanSig && displayedTxid && (
              <a
                href={explorerTxUrl(displayedTxid, network)}
                target="_blank"
                rel="noreferrer"
                className={`${secondaryButtonClass} flex-1`}
              >
                View on Solscan <ExternalLink className="h-4 w-4" />
              </a>
            )}
          </div>

          {activeBuyerKey && (
            <div className="mt-6">
              <ContinueOnAnotherDeviceCard
                orderId={order.id}
                buyerKey={activeBuyerKey}
                compact
              />
            </div>
          )}
        </div>
      ) : showClaimedInstructions ? (
        <div className={`${cardClass} border-[#38BDF8]/30 bg-[#11141A] p-7 text-center`}>
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[#38BDF8]/35 bg-[#38BDF8]/15 text-[#38BDF8]">
            <Shield className="h-7 w-7" />
          </div>
          <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight">
            Checkout Active on Original Device
          </h2>
          <p className="mt-2.5 text-sm text-zinc-300 leading-relaxed max-w-md mx-auto">
            Open the tracker link you saved when you started checkout to view
            this order, complete payment, or manage escrow. If you lost your
            tracker link, ask the seller to cancel and recreate the order.
          </p>
          <div className="mt-6">
            <Link
              href={`/order/${order.id}`}
              className={`${secondaryButtonClass} w-full sm:w-auto px-6`}
            >
              View Public Order Status <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      ) : (
        /* Buyer Checkout Form */
        <form
          onSubmit={handlePay}
          className={`${cardClass} space-y-5 p-5 sm:p-7`}
        >
          <div className="border-b border-white/[0.08] pb-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base sm:text-lg font-semibold tracking-tight text-white">
                Contact &amp; Delivery Details
              </h3>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-400">
                <EyeOff className="h-3 w-3" />
                Asymmetric Privacy
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-400 leading-relaxed">
              Contact and delivery details remain masked from the seller until
              your Solana escrow deposit is confirmed on-chain.
            </p>
          </div>

          <div>
            <label htmlFor="buyer-name" className={labelClass}>
              Buyer Name / Alias *
            </label>
            <input
              id="buyer-name"
              required
              value={buyerName}
              onChange={(e) => setBuyerName(e.target.value)}
              placeholder="Enter your name or @handle"
              className={inputClass}
            />
          </div>

          <PhoneInput
            id="buyer-phone"
            label="Contact Phone / Handle *"
            dialCode={dialCode}
            onDialCodeChange={setDialCode}
            value={buyerPhone}
            onChange={setBuyerPhone}
          />

          <div>
            <label htmlFor="doorstep-address" className={labelClass}>
              Delivery Address or Pickup Point{" "}
              <span className="font-normal text-zinc-500">(Optional)</span>
            </label>
            <input
              id="doorstep-address"
              value={doorstepAddress}
              onChange={(e) => setDoorstepAddress(e.target.value)}
              placeholder="Street address, pickup hub, or leave blank for digital delivery"
              className={inputClass}
            />
          </div>

          <div>
            <label htmlFor="landmark" className={labelClass}>
              Nearest Landmark or Delivery Note{" "}
              <span className="font-normal text-zinc-500">(Optional)</span>
            </label>
            <input
              id="landmark"
              value={landmark}
              onChange={(e) => setLandmark(e.target.value)}
              placeholder="e.g. Beside City Mall, or Telegram handle"
              className={inputClass}
            />
          </div>

          {hasBrowserWallet && (
            <div className="rounded-xl border border-white/[0.08] bg-[#161A22] p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0">
                  <p className="font-semibold text-white">
                    Verify Solana Wallet{" "}
                    <span className="font-normal text-zinc-400">
                      (Optional — Enables Auto-Detection)
                    </span>
                  </p>
                  <p className="mt-0.5 text-[11px] text-zinc-400">
                    {walletProof || order.buyer_wallet
                      ? `Proven wallet: ${shortSolanaAddress(walletProof?.buyerWallet || order.buyer_wallet || "")}`
                      : "Sign a free message with Phantom or Solflare to link your sending wallet."}
                  </p>
                </div>
                {walletProof || order.buyer_wallet ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1 font-mono text-[11px] font-semibold text-emerald-300">
                    <Check className="h-3 w-3" />
                    Verified
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleConnectAndProveWallet()}
                    disabled={verifyingWallet}
                    className={`${secondaryButtonClass} shrink-0 px-3 py-1.5 text-xs`}
                  >
                    {verifyingWallet ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                    )}
                    Connect &amp; Sign
                  </button>
                )}
              </div>
            </div>
          )}

          <label className="flex items-center gap-2.5 text-xs text-zinc-400 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={saveLocally}
              onChange={(e) => setSaveLocally(e.target.checked)}
              className="h-4 w-4 rounded border-white/20 bg-[#090B0E] text-emerald-500 focus:ring-emerald-500"
            />
            Remember my order in local history
          </label>

          {error && (
            <p
              role="alert"
              className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300"
            >
              <TriangleAlert className="h-4 w-4 shrink-0" />
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className={`${primaryButtonClass} w-full py-4 text-base`}
          >
            <Wallet className="h-5 w-5" />
            {submitting
              ? "Saving Details…"
              : `Proceed to Pay ${formatTokenAmount(total, tokenSymbol)}`}
          </button>

          {/* 3-Point Escrow Protection Summary */}
          <div className="mt-6 border-t border-white/[0.08] pt-5">
            <p className="mb-3 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-400">
              Arbivo Buyer Protection Guarantee
            </p>
            <ul className="space-y-3 text-xs">
              <li className="flex items-start gap-2.5 text-zinc-300">
                <Shield className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                <div>
                  <span className="font-semibold text-white">
                    1. On-Chain Escrow Vault:
                  </span>{" "}
                  Your {tokenSymbol} deposit is verified against your unique
                  Solana Pay reference key.
                </div>
              </li>
              <li className="flex items-start gap-2.5 text-zinc-300">
                <Truck className="mt-0.5 h-4 w-4 shrink-0 text-[#38BDF8]" />
                <div>
                  <span className="font-semibold text-white">
                    2. Delivery Guarantee:
                  </span>{" "}
                  The seller receives zero payout until you verify and confirm
                  delivery with your PIN.
                </div>
              </li>
              <li className="flex items-start gap-2.5 text-zinc-300">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <div>
                  <span className="font-semibold text-white">
                    3. Instant Dispute Freeze:
                  </span>{" "}
                  Any defect or missing item freezes the escrow immediately
                  (`HTTP 409`).
                </div>
              </li>
            </ul>
          </div>

          {activeBuyerKey && (
            <div className="mt-5">
              <ContinueOnAnotherDeviceCard
                orderId={order.id}
                buyerKey={activeBuyerKey}
                compact
              />
            </div>
          )}
        </form>
      )}

      <div className="mt-6 text-center">
        <Link
          href={getTrackerPath()}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-white"
        >
          View public order status tracker <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      {checkoutOpen && (
        <SolanaCheckoutModal
          open={checkoutOpen}
          order={order}
          amount={total}
          buyerKey={buyerKey}
          onBuyerWalletVerified={(wallet) =>
            setOrder((prev) => ({ ...prev, buyer_wallet: wallet }))
          }
          onClose={() => setCheckoutOpen(false)}
          onPaymentSubmitted={(sig) => recordFunding(sig)}
        />
      )}
    </PageShell>
  );
}
