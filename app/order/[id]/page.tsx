"use client";

import { Suspense, use, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileCheck2,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Lock,
  MessageCircle,
  PackageCheck,
  PackageSearch,
  PhoneCall,
  ShieldAlert,
  ShieldCheck,
  Truck,
  Wallet,
  X,
} from "lucide-react";
import type { EscrowOrder } from "@/lib/supabase";
import {
  explorerTxUrl,
  getHandoverPin,
  getSolanaNetworkLabel,
  isValidSolanaSignature,
  normalizeSolanaNetwork,
  normalizeTokenSymbol,
  shortSolanaAddress,
} from "@/lib/solana";
import {
  formatTokenAmount,
  formatTokenEquivalents,
  getTokenPrices,
  type TokenPrices,
} from "@/lib/format";
import {
  getOrderBuyerKey,
  parseOrderMetadata,
  saveOrderBuyerKey,
  updateDealStatus,
} from "@/lib/storage";
import {
  cardClass,
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "@/lib/ui";
import { PageMessage, PageShell } from "@/components/page-shell";
import { DisputeDrawer } from "@/components/DisputeDrawer";
import { SellerSettlementCard } from "@/components/SellerSettlementCard";
import { SellerDashboard } from "@/components/SellerDashboard";

const stages = [
  ["PENDING_PAYMENT", "Awaiting Deposit", ShieldCheck],
  ["HELD_IN_ESCROW", "Funds Held in Escrow", ShieldCheck],
  ["DISPATCHED", "Dispatched with Rider", Truck],
  ["FUNDS_RELEASED", "Delivered & Funds Released", PackageCheck],
] as const;

function OrderContent({ id }: { id: string }) {
  const searchParams = useSearchParams();
  const urlKey = searchParams.get("key");

  const [order, setOrder] = useState<EscrowOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [sellerAuthorized, setSellerAuthorized] = useState(false);
  const [activeSellerKey, setActiveSellerKey] = useState<string | null>(null);
  const [activeBuyerKey, setActiveBuyerKey] = useState<string | null>(() =>
    getOrderBuyerKey(id)
  );
  const [authenticatedRole, setAuthenticatedRole] = useState<
    "buyer" | "seller" | null
  >(null);
  const [sellerDashOpen, setSellerDashOpen] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copiedTracking, setCopiedTracking] = useState(false);
  const [copiedBuyerLink, setCopiedBuyerLink] = useState(false);
  const [copiedAddress, setCopiedAddress] = useState(false);
  const [copiedReceipt, setCopiedReceipt] = useState(false);

  // Dispatch Modal state
  const [dispatchModalOpen, setDispatchModalOpen] = useState(false);
  const [isDigitalPickup, setIsDigitalPickup] = useState(false);
  const [riderPhone, setRiderPhone] = useState("");
  const [waybillNotes, setWaybillNotes] = useState("");
  const [dispatchError, setDispatchError] = useState<string | null>(null);

  // Dispute Drawer state
  const [disputeDrawerOpen, setDisputeDrawerOpen] = useState(false);

  // Manual Solana signature verification state
  const [manualSignature, setManualSignature] = useState("");
  const [manualError, setManualError] = useState<string | null>(null);

  // Live Prices
  const [prices, setPrices] = useState<TokenPrices | null>(null);

  useEffect(() => {
    void getTokenPrices().then(setPrices);
  }, []);

  // Hydrate order and verify seller credentials strictly from URL #key= or ?key=
  useEffect(() => {
    let active = true;

    async function fetchOrderAndAuth() {
      const hashParams =
        typeof window !== "undefined" && window.location.hash.length > 1
          ? new URLSearchParams(window.location.hash.slice(1))
          : null;
      const hashSellerKey = hashParams?.get("key")?.trim() || null;
      const hashBuyerKey = hashParams?.get("buyerKey")?.trim() || null;
      const queryBuyerKey = searchParams.get("buyerKey")?.trim() || null;

      const resolvedBuyerKey =
        hashBuyerKey || queryBuyerKey || getOrderBuyerKey(id);
      if (resolvedBuyerKey) {
        saveOrderBuyerKey(id, resolvedBuyerKey);
        if (active) setActiveBuyerKey(resolvedBuyerKey);
      }

      const keyToTest = hashSellerKey || urlKey?.trim() || null;
      if (typeof window !== "undefined") {
        if (urlKey && !hashSellerKey) {
          window.history.replaceState(
            {},
            "",
            `${window.location.pathname}#key=${encodeURIComponent(urlKey.trim())}`
          );
        } else if (queryBuyerKey && !hashBuyerKey) {
          window.history.replaceState(
            {},
            "",
            `${window.location.pathname}#buyerKey=${encodeURIComponent(queryBuyerKey)}`
          );
        }
      }

      let verifiedSellerKey: string | null = null;
      if (keyToTest) {
        try {
          const res = await fetch(
            `/api/orders/${encodeURIComponent(id)}/verify-seller`,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-arbivo-seller-key": keyToTest,
              },
              body: JSON.stringify({ key: keyToTest }),
            }
          );
          const data = (await res.json()) as { isSeller?: boolean };
          if (active) {
            if (data.isSeller) {
              verifiedSellerKey = keyToTest;
              setSellerAuthorized(true);
              setActiveSellerKey(keyToTest);
            } else {
              setSellerAuthorized(false);
              setActiveSellerKey(null);
            }
          }
        } catch {
          if (active) {
            setSellerAuthorized(false);
            setActiveSellerKey(null);
          }
        }
      } else if (active) {
        setSellerAuthorized(false);
        setActiveSellerKey(null);
      }

      try {
        const res = await fetch(
          `/api/orders/${encodeURIComponent(id)}/status?ts=${Date.now()}`,
          {
            cache: "no-store",
            credentials: "include",
            headers: {
              "cache-control": "no-cache",
              ...(verifiedSellerKey
                ? { "x-arbivo-seller-key": verifiedSellerKey }
                : {}),
              ...(resolvedBuyerKey
                ? { "x-arbivo-buyer-key": resolvedBuyerKey }
                : {}),
            },
          }
        );
        const data = (await res.json().catch(() => null)) as {
          success?: boolean;
          authenticated?: boolean;
          role?: "buyer" | "seller";
          order?: EscrowOrder;
        } | null;

        if (!active) return;
        if (res.ok && data?.success && data.order) {
          setOrder(data.order);
          setAuthenticatedRole(data.authenticated ? (data.role ?? null) : null);
        } else {
          setNotFound(true);
        }
      } catch {
        if (active) setNotFound(true);
      } finally {
        if (active) setLoading(false);
      }
    }

    void fetchOrderAndAuth();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, urlKey]);

  // Status polling via server API
  useEffect(() => {
    let active = true;
    async function refreshStatus() {
      try {
        const buyerSecret = activeBuyerKey || getOrderBuyerKey(id);
        const response = await fetch(
          `/api/orders/${encodeURIComponent(id)}/status?ts=${Date.now()}`,
          {
            cache: "no-store",
            credentials: "include",
            headers: {
              "cache-control": "no-cache",
              ...(activeSellerKey
                ? { "x-arbivo-seller-key": activeSellerKey }
                : {}),
              ...(buyerSecret ? { "x-arbivo-buyer-key": buyerSecret } : {}),
            },
          }
        );
        if (!response.ok) return;
        const data = (await response.json()) as {
          authenticated?: boolean;
          role?: "buyer" | "seller";
          order?: EscrowOrder;
          status?: EscrowOrder["status"];
          deposit_txid?: string | null;
          fund_txid?: string | null;
          release_txid?: string | null;
          delivery_notes?: string | null;
        };
        if (active) {
          setAuthenticatedRole(data.authenticated ? (data.role ?? null) : null);
          if (data.order) {
            setOrder(data.order);
            updateDealStatus(
              id,
              data.order.status,
              data.order.release_txid ?? undefined
            );
          } else if (data.status) {
            setOrder((current) =>
              current
                ? {
                  ...current,
                  status: data.status!,
                  deposit_txid: data.deposit_txid ?? current.deposit_txid,
                  fund_txid: data.fund_txid ?? current.fund_txid,
                  release_txid: data.release_txid ?? current.release_txid,
                  delivery_notes:
                    data.delivery_notes ?? current.delivery_notes,
                }
                : current
            );
          }
        }
      } catch {
        // Retry on next interval
      }
    }

    const interval = window.setInterval(() => void refreshStatus(), 4000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [activeBuyerKey, activeSellerKey, id]);

  async function copyTrackingLink() {
    const url = `${window.location.origin}/order/${id}`;
    await navigator.clipboard.writeText(url);
    setCopiedTracking(true);
    setTimeout(() => setCopiedTracking(false), 2000);
  }

  async function copyPrivateBuyerLink() {
    const key = activeBuyerKey || getOrderBuyerKey(id);
    if (!key) return;
    const url = `${window.location.origin}/order/${id}#buyerKey=${encodeURIComponent(key)}`;
    await navigator.clipboard.writeText(url);
    setCopiedBuyerLink(true);
    setTimeout(() => setCopiedBuyerLink(false), 2500);
  }

  async function copyBuyerAddressText(text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedAddress(true);
    setTimeout(() => setCopiedAddress(false), 2000);
  }

  async function handleDispatchSubmit(e: React.FormEvent) {
    e.preventDefault();
    setDispatchError(null);

    if (!activeSellerKey) {
      setDispatchError("Seller authorization key is required to dispatch.");
      return;
    }

    if (!isDigitalPickup && !riderPhone.trim()) {
      setDispatchError(
        "Dispatch rider phone number is required (or select Digital / Direct Pickup Fulfillment)."
      );
      return;
    }

    if (isDigitalPickup && !waybillNotes.trim() && !riderPhone.trim()) {
      setDispatchError(
        "Please provide a fulfillment reference or delivery note for digital/pickup fulfillment."
      );
      return;
    }

    setBusy(true);
    try {
      const response = await fetch(`/api/orders/${id}/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          status: "DISPATCHED",
          key: activeSellerKey,
          digital_pickup: isDigitalPickup,
          rider_phone: isDigitalPickup
            ? riderPhone.trim() || "Digital / Direct Pickup"
            : riderPhone.trim(),
          waybill_notes:
            waybillNotes.trim() ||
            (isDigitalPickup
              ? "Digital delivery / direct pickup fulfillment"
              : undefined),
        }),
      });

      const data = (await response.json()) as {
        success?: boolean;
        delivery_notes?: string;
        error?: string;
      };
      if (!response.ok || !data.success) {
        throw new Error(data.error ?? "Dispatch update rejected.");
      }

      setDispatchModalOpen(false);
      setOrder((prev) =>
        prev
          ? {
            ...prev,
            status: "DISPATCHED",
            delivery_notes: data.delivery_notes ?? prev.delivery_notes,
          }
          : prev
      );
    } catch (err) {
      setDispatchError(
        err instanceof Error ? err.message : "Failed to dispatch order."
      );
    } finally {
      setBusy(false);
    }
  }

  async function releaseFunds() {
    setBusy(true);
    setError(null);
    try {
      const buyerSecret = activeBuyerKey || getOrderBuyerKey(id);
      const response = await fetch(`/api/orders/${id}/release`, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          ...(buyerSecret ? { "x-arbivo-buyer-key": buyerSecret } : {}),
        },
        body: JSON.stringify(buyerSecret ? { buyerKey: buyerSecret } : {}),
      });
      const data = (await response.json()) as {
        success?: boolean;
        status?: string;
        payoutTxid?: string;
        release_txid?: string;
        txid?: string;
        settlementStatus?: "PROCESSING" | "SETTLED" | "FAILED";
        error?: string;
      };

      if (!response.ok || !data.success) {
        throw new Error(
          data.error ?? `Release failed with status ${response.status}.`
        );
      }

      const resolvedSig =
        data.release_txid ?? data.payoutTxid ?? data.txid ?? undefined;
      setOrder((current) =>
        current
          ? {
            ...current,
            status: "FUNDS_RELEASED",
            release_txid: resolvedSig ?? current.release_txid,
            delivery_notes:
              data.settlementStatus || resolvedSig
                ? JSON.stringify({
                  ...parseOrderMetadata(current.delivery_notes).metadata,
                  payout_status:
                    data.settlementStatus ??
                    (resolvedSig ? "SETTLED" : "PROCESSING"),
                  ...(resolvedSig
                    ? { settled_at: new Date().toISOString() }
                    : {}),
                })
                : current.delivery_notes,
          }
          : current
      );
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Unable to release funds."
      );
    } finally {
      setBusy(false);
    }
  }

  async function confirmManualPayment() {
    setManualError(null);
    const sig = manualSignature.trim();
    if (!isValidSolanaSignature(sig)) {
      setManualError(
        "Paste a valid base58 Solana transaction signature (64–88 characters)."
      );
      return;
    }
    setBusy(true);
    try {
      const buyerSecret = activeBuyerKey || getOrderBuyerKey(id);
      const response = await fetch(`/api/orders/${id}/verify-payment`, {
        method: "POST",
        credentials: "include",
        signal: AbortSignal.timeout(18_000),
        headers: {
          "content-type": "application/json",
          ...(buyerSecret ? { "x-arbivo-buyer-key": buyerSecret } : {}),
        },
        body: JSON.stringify({
          signature: sig,
          ...(buyerSecret ? { buyerKey: buyerSecret } : {}),
        }),
      });
      const data = (await response.json()) as {
        success?: boolean;
        deposit_txid?: string;
        txid?: string;
        error?: string;
      };
      if (!response.ok || !data.success) {
        throw new Error(
          data.error ?? "Unable to verify this Solana signature."
        );
      }
      const recordedSig = data.deposit_txid ?? data.txid ?? sig;
      setOrder((current) =>
        current
          ? {
            ...current,
            status: "HELD_IN_ESCROW",
            deposit_txid: recordedSig,
            fund_txid: recordedSig,
          }
          : current
      );
      setManualSignature("");
    } catch (reason) {
      setManualError(
        reason instanceof Error
          ? reason.message
          : "Unable to verify this transaction signature."
      );
    } finally {
      setBusy(false);
    }
  }

  async function copyReceiptSummary() {
    if (!order) return;
    const totalAmount = Number(order.amount) + Number(order.delivery_fee);
    const tokenSym = normalizeTokenSymbol(order.token_symbol);
    const sellerWallet = order.seller_wallet_address || order.vendor_address;
    const { metadata: currentMeta } = parseOrderMetadata(order.delivery_notes);
    const text =
      `=== ARBIVO SOLANA ESCROW RECEIPT ===\n` +
      `Order: ${order.item_title} (ID: ${order.id})\n` +
      `Amount: ${formatTokenAmount(totalAmount, tokenSym)}\n` +
      `Seller: ${order.seller_name} (${shortSolanaAddress(sellerWallet)})\n` +
      `Deposited: ${order.funded_at || order.paid_at || order.created_at} | Sig: ${order.deposit_txid || order.fund_txid || "Confirmed"}\n` +
      `Dispatched: ${currentMeta.dispatched_at || "Yes"} | Fulfillment: ${currentMeta.rider_phone || "Assigned"}\n` +
      `Released: ${currentMeta.settled_at || new Date().toISOString()} | Payout Sig: ${order.release_txid || "Confirmed"}\n` +
      `Status: Delivered & Funds Released\n` +
      `====================================`;

    await navigator.clipboard.writeText(text);
    setCopiedReceipt(true);
    setTimeout(() => setCopiedReceipt(false), 2000);
  }

  if (notFound) {
    return (
      <PageShell role="tracker">
        <div className="mx-auto max-w-md text-center py-12 px-4">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#11141A] text-zinc-400">
            <PackageSearch className="h-8 w-8 text-emerald-400" />
          </div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            Escrow Order Not Found
          </h2>
          <p className="mt-2.5 text-xs sm:text-sm text-zinc-400 leading-relaxed">
            This tracking link does not exist, has expired, or is an invalid
            reference.
          </p>
          <div className="mt-6 flex flex-col sm:flex-row items-center justify-center gap-3">
            <a
              href={`/order/${encodeURIComponent(id)}`}
              className={`${primaryButtonClass} w-full sm:w-auto px-6 py-2.5 text-xs`}
            >
              Retry
            </a>
          </div>
        </div>
      </PageShell>
    );
  }

  if (loading || !order) {
    return (
      <PageShell role="tracker">
        <PageMessage
          icon={<Loader2 className="h-7 w-7 animate-spin text-emerald-400" />}
        >
          Loading order details…
        </PageMessage>
      </PageShell>
    );
  }

  const { metadata } = parseOrderMetadata(order.delivery_notes);
  const network = normalizeSolanaNetwork(order.network);
  const tokenSymbol = normalizeTokenSymbol(order.token_symbol);
  const networkLabel = getSolanaNetworkLabel(network);
  const hasAmount = order.amount !== undefined && order.amount !== null;
  const total = hasAmount
    ? Number(order.amount) + Number(order.delivery_fee || 0)
    : 0;
  const stageIndex = Math.max(
    0,
    stages.findIndex(([status]) => status === order.status)
  );
  const released = order.status === "FUNDS_RELEASED";
  const isDisputed = order.status === "DISPUTED";
  const isDispatched = order.status === "DISPATCHED";
  const isHeld = order.status === "HELD_IN_ESCROW";
  const isPending = order.status === "PENDING_PAYMENT";

  // Strict role isolation: Seller Mode ONLY if verified via ?key= / #key=
  const isSeller = Boolean(sellerAuthorized && activeSellerKey);
  const isBuyer = !isSeller;
  const isAuthenticatedBuyer = isBuyer && authenticatedRole === "buyer";

  // Deterministic 4-Digit Handover PIN (ONLY computed/rendered for authenticated Buyer Mode)
  const handoverPin = isAuthenticatedBuyer ? getHandoverPin(order.id) : "";
  const pinDigits = handoverPin ? handoverPin.split("") : [];

  const depositTxid = order.deposit_txid || order.fund_txid;
  const hasSolscanDeposit = Boolean(
    depositTxid && isValidSolanaSignature(depositTxid)
  );

  const rawBuyerAddress = metadata.doorstep_address?.trim()
    ? metadata.landmark?.trim()
      ? `${metadata.doorstep_address.trim()} (Landmark: ${metadata.landmark.trim()})`
      : metadata.doorstep_address.trim()
    : order.buyer_address &&
      order.buyer_address.trim() !== "Doorstep Address not specified"
      ? order.buyer_address.trim()
      : null;

  const buyerCleanPhone = (order.buyer_phone || "").replace(/\D/g, "");
  const sellerWallet = order.seller_wallet_address || order.vendor_address;

  return (
    <PageShell
      role={isSeller ? "seller" : "tracker"}
      rightSlot={
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 sm:px-3 py-1 text-xs font-semibold text-emerald-400">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden xs:inline">Solana</span>
            <span>Escrow</span>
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
      }
    >
      {/* Solscan Transaction Link Banner once HELD_IN_ESCROW */}
      {(isHeld || isDispatched || released || depositTxid) && !isDisputed && (
        <div className="mb-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3.5 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-4 sm:p-5 shadow-lg shadow-emerald-500/5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/35 bg-emerald-500/20 text-emerald-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <p className="font-bold text-white text-sm sm:text-base">
                Deposit Verified On-Chain — Funds Locked in Arbivo Vault
              </p>
              <p className="text-xs text-emerald-300/90 mt-0.5">
                Payment verified on {networkLabel}. Funds remain locked in
                escrow until delivery is confirmed.
              </p>
            </div>
          </div>
          {hasSolscanDeposit && depositTxid && (
            <a
              href={explorerTxUrl(depositTxid, network)}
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

      {/* Top Bar: Clean Role Header + Share / Copy Tracking Link */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.09] bg-[#11141A] px-3 py-1.5 text-xs font-semibold text-zinc-200">
            {isSeller ? (
              <LayoutDashboard className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            )}
            <span>
              {isSeller
                ? "SELLER VIEW — Order Manager"
                : "Order Escrow Tracker"}
            </span>
          </span>
          <span className="font-mono text-xs text-zinc-400">
            #{order.id.slice(0, 8)}
          </span>
        </div>

        <button
          type="button"
          onClick={() => void copyTrackingLink()}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/[0.09] bg-[#11141A] px-3.5 py-1.5 text-xs font-semibold text-zinc-300 transition hover:border-white/20 hover:bg-[#161A22] hover:text-white"
        >
          {copiedTracking ? (
            <Check className="h-3.5 w-3.5 text-emerald-400" />
          ) : (
            <Copy className="h-3.5 w-3.5 text-zinc-400" />
          )}
          {copiedTracking ? "Tracking Link Copied!" : "Share Tracking Link"}
        </button>
      </div>

      {/* Authorized Seller Management Bar (ONLY in Seller Mode) */}
      {isSeller && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.08] p-3.5 sm:px-4 text-xs font-medium text-emerald-200">
          <span>
            Authorized via private seller key — buyer handover PIN stays private
            to buyer.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSellerDashOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-[#11141A] px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-[#161A22] transition"
            >
              <Wallet className="h-3.5 w-3.5 text-emerald-400" />
              Seller Ledger
            </button>
            <Link
              href="/dashboard"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#161A22] px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:border-white/20 hover:text-white transition"
            >
              <LayoutDashboard className="h-3.5 w-3.5 text-emerald-400" />
              Dashboard
            </Link>
          </div>
        </div>
      )}

      {/* Order Title and Pricing Header */}
      <div className="mb-6 text-center">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white leading-tight">
          {order.item_title}
        </h1>
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2 text-sm text-zinc-400">
          {hasAmount ? (
            <>
              <strong className="font-mono text-2xl font-bold tabular-nums text-emerald-400">
                {formatTokenAmount(total, tokenSymbol)}
              </strong>
              <span>·</span>
            </>
          ) : (
            <span className="rounded-full border border-white/[0.1] bg-[#161A22] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-zinc-300">
              Private Escrow Status
            </span>
          )}
          <span>
            Sold by{" "}
            <strong className="text-zinc-200 font-semibold">
              {order.seller_name}
            </strong>
          </span>
        </div>
        {hasAmount && (
          <p className="font-mono text-xs font-medium text-zinc-400 mt-1 tabular-nums">
            {formatTokenEquivalents(total, tokenSymbol, prices).summary}
          </p>
        )}
      </div>

      {/* Disputed Alert Banner */}
      {isDisputed && (
        <div className="mb-5 flex items-start gap-3.5 rounded-2xl border border-rose-500/35 bg-rose-500/10 p-4 sm:p-5 text-xs text-rose-200 shadow-sm">
          <ShieldAlert className="h-5 w-5 shrink-0 text-rose-400 mt-0.5" />
          <div className="flex-1">
            <p className="font-semibold text-rose-300 text-sm">
              Escrow Frozen — Structured Dispute Raised
            </p>
            <p className="mt-1 leading-relaxed text-zinc-300">
              Reason:{" "}
              <span className="font-semibold text-white">
                {metadata.dispute_category || "Dispute under review"}
              </span>
              . Payouts are frozen (`HTTP 409`) until evidence satisfies the
              settlement criteria.
            </p>
            <button
              type="button"
              onClick={() => setDisputeDrawerOpen(true)}
              className="mt-3 inline-flex items-center gap-1.5 font-semibold text-rose-300 underline hover:text-rose-200"
            >
              Open Dispute Evidence Thread (
              {metadata.dispute_thread?.length || 0} messages) →
            </button>
          </div>
        </div>
      )}

      {/* Released Banner */}
      {released && !isDisputed && (
        <div className="mb-5 flex items-center gap-3.5 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-4 sm:p-5 text-xs text-emerald-200 shadow-sm">
          <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-400" />
          <div>
            <p className="font-semibold text-emerald-300 text-sm">
              Escrow Delivered &amp; Funds Released
            </p>
            <p className="mt-0.5 text-emerald-200/90 text-xs">
              The buyer confirmed delivery. Funds have been released for seller
              settlement.
            </p>
          </div>
        </div>
      )}

      {/* 4-Step Lifecycle Tracker */}
      <div className={`${cardClass} mb-5 p-5 sm:p-6`}>
        <div className="mb-4 flex items-center justify-between border-b border-white/[0.08] pb-3">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-400">
            Escrow Lifecycle Progress
          </span>
          <span className="font-mono text-xs font-semibold text-zinc-400">
            {isDisputed
              ? "DISPUTED"
              : released
                ? "4 / 4 COMPLETED"
                : `${stageIndex + 1} / 4 STAGES`}
          </span>
        </div>
        <ol className="relative space-y-4">
          {stages.map(([status, label, Icon], index) => {
            const isCompleted =
              !isDisputed && (released ? true : index < stageIndex);
            const isActive =
              !isDisputed && !released && index === stageIndex;
            const isUpcoming = isDisputed || (!isCompleted && !isActive);

            return (
              <li key={status} className="relative flex items-center gap-3.5">
                {index < stages.length - 1 && (
                  <span
                    className={`absolute left-[18px] top-9 h-4 w-0.5 -translate-x-1/2 transition-colors ${isCompleted && !isDisputed
                      ? "bg-emerald-500/45"
                      : "bg-white/[0.08]"
                      }`}
                    aria-hidden="true"
                  />
                )}

                {isCompleted ? (
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/15 text-emerald-400">
                    <Check className="h-4 w-4 stroke-[2.5]" />
                  </span>
                ) : isActive ? (
                  <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border-2 border-emerald-400 bg-emerald-500/20 text-emerald-300 ring-4 ring-emerald-500/15">
                    <Icon className="h-4 w-4" />
                  </span>
                ) : (
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-[#161A22] text-zinc-600">
                    <Icon className="h-4 w-4" />
                  </span>
                )}

                <div className="flex flex-col">
                  <span
                    className={`text-sm ${isActive
                      ? "font-bold text-white"
                      : isCompleted
                        ? "font-semibold text-zinc-200"
                        : "text-zinc-500"
                      }`}
                  >
                    {label}
                  </span>
                  {isCompleted && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                      <Check className="h-3 w-3 stroke-[3]" />
                      <span>Completed</span>
                    </span>
                  )}
                  {isActive && (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-400">
                      <span className="relative flex h-2 w-2">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                      </span>
                      <span>Active Stage</span>
                    </span>
                  )}
                  {isUpcoming && (
                    <span className="text-[11px] font-medium text-zinc-600">
                      {isDisputed ? "Paused" : "Upcoming"}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </div>

      {/* =========================================================================
          SELLER MODE (Authorized via ?key= only — NEVER renders Handover PIN)
          ========================================================================= */}
      {isSeller && (
        <div className="mb-5 space-y-5">
          <div className={`${cardClass} p-5 sm:p-6`}>
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-3.5">
              <div className="flex items-center gap-2">
                {isPending ? (
                  <EyeOff className="h-4 w-4 text-zinc-400" />
                ) : (
                  <Eye className="h-4 w-4 text-emerald-400" />
                )}
                <h3 className="text-base font-semibold text-white">
                  Buyer Doorstep Delivery Contact
                </h3>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${isPending
                  ? "border border-white/[0.1] bg-[#161A22] text-zinc-300"
                  : "border border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  }`}
              >
                {isPending ? "Protected / Masked" : "Unlocked"}
              </span>
            </div>

            {isPending ? (
              <div className="mt-4 space-y-3.5">
                <div className="flex items-start gap-3 rounded-xl border border-white/[0.07] bg-[#161A22] p-3.5 text-xs text-zinc-300">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <p className="leading-relaxed">
                    <span className="font-semibold text-white">
                      Asymmetric Privacy Active:
                    </span>{" "}
                    Buyer name, phone number, and delivery address remain masked
                    until the Solana deposit is verified on-chain.
                  </p>
                </div>

                <div className="space-y-2.5 text-xs font-mono text-zinc-400">
                  <div>
                    Buyer Name / Alias:{" "}
                    <span className="text-zinc-300 font-sans">
                      •••••••• ••••••••
                    </span>
                  </div>
                  <div>
                    Phone / Handle: <span>••••••••••••••••</span>
                  </div>
                  <div>
                    Delivery Address / Pickup:{" "}
                    <span>••••••••••••••••••••••••••••••••</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="mt-4 space-y-4 text-xs sm:text-sm">
                <div>
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                    Buyer Name / Alias:
                  </span>
                  <p className="mt-1 font-semibold text-white text-base">
                    {order.buyer_name || "Verified Buyer"}
                  </p>
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                      Delivery Address / Pickup Point:
                    </span>
                    {rawBuyerAddress && (
                      <button
                        type="button"
                        onClick={() => void copyBuyerAddressText(rawBuyerAddress)}
                        className="inline-flex items-center gap-1 text-xs text-emerald-400 hover:underline"
                      >
                        {copiedAddress ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedAddress ? "Copied!" : "Copy Address"}
                      </button>
                    )}
                  </div>
                  {rawBuyerAddress ? (
                    <p className="mt-1.5 rounded-xl border border-white/[0.07] bg-[#161A22] p-3 font-medium text-zinc-100">
                      {rawBuyerAddress}
                    </p>
                  ) : (
                    <div className="mt-1.5 flex items-center gap-2 rounded-xl border border-white/[0.07] bg-[#161A22] p-3 text-xs text-zinc-300">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shrink-0" />
                      <span>
                        No address provided — coordinate pickup or digital
                        delivery via buyer contact
                      </span>
                    </div>
                  )}
                </div>

                {order.buyer_phone && (
                  <div>
                    <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                      Buyer Contact Phone / Handle:
                    </span>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
                      <span className="rounded-xl border border-white/[0.07] bg-[#161A22] px-3.5 py-2 font-mono text-zinc-100">
                        {order.buyer_phone}
                      </span>
                      <a
                        href={`tel:${order.buyer_phone}`}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/[0.09] bg-[#161A22] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1C212B]"
                      >
                        <PhoneCall className="h-3.5 w-3.5 text-emerald-400" />
                        Call
                      </a>
                      <a
                        href={`https://wa.me/${buyerCleanPhone}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        WhatsApp
                      </a>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {isHeld && (
            <button
              type="button"
              onClick={() => setDispatchModalOpen(true)}
              disabled={busy}
              className={`${primaryButtonClass} w-full py-4 text-base`}
            >
              <Truck className="h-5 w-5" />
              Mark as Dispatched with Rider
            </button>
          )}

          {isDispatched && (
            <div
              className={`${cardClass} border-[#38BDF8]/30 bg-[#38BDF8]/[0.06] p-5 text-left`}
            >
              <div className="flex items-start gap-3.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#38BDF8]/30 bg-[#38BDF8]/15 text-[#38BDF8]">
                  <Truck className="h-5 w-5" />
                </div>
                <div className="flex-1">
                  <h4 className="text-sm font-semibold text-white">
                    Order Dispatched to Buyer
                  </h4>
                  <p className="mt-1 text-xs text-zinc-300 leading-relaxed">
                    {metadata.rider_phone === "Digital / Direct Pickup"
                      ? "Fulfillment marked as Digital / Direct Pickup Delivery."
                      : `Dispatched with rider: ${metadata.rider_phone || "Assigned"}.`}{" "}
                    Awaiting buyer package inspection and delivery acceptance to
                    release escrow funds.
                  </p>
                  {metadata.waybill_notes && (
                    <p className="mt-2 rounded-lg border border-white/[0.07] bg-[#090B0E] p-2.5 font-mono text-[11px] text-zinc-300">
                      <span className="font-sans font-semibold text-emerald-400">
                        Waybill Note:{" "}
                      </span>
                      {metadata.waybill_notes}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {(isHeld || isDispatched) && !isDisputed && (
            <button
              type="button"
              onClick={() => setDisputeDrawerOpen(true)}
              className={`${secondaryButtonClass} w-full text-xs text-zinc-300 hover:text-rose-300 hover:border-rose-500/40`}
            >
              <ShieldAlert className="h-4 w-4 text-rose-400" />
              Raise a Seller Escrow Dispute
            </button>
          )}

          {released && (
            <SellerSettlementCard
              order={order}
              sellerKey={activeSellerKey}
              onSettlementUpdated={(newStat, releaseTxid) => {
                setOrder((prev) =>
                  prev
                    ? {
                      ...prev,
                      release_txid: releaseTxid ?? prev.release_txid,
                      delivery_notes: JSON.stringify({
                        ...parseOrderMetadata(prev.delivery_notes).metadata,
                        payout_status: newStat,
                        ...(newStat === "SETTLED"
                          ? { settled_at: new Date().toISOString() }
                          : {}),
                      }),
                    }
                    : prev
                );
              }}
            />
          )}
        </div>
      )}

      {/* =========================================================================
          BUYER MODE (isSeller = false)
          ========================================================================= */}
      {isBuyer && !isAuthenticatedBuyer && (
        <div className="mb-5 rounded-2xl border border-white/[0.08] bg-[#11141A] p-5 text-xs text-zinc-300 leading-relaxed">
          <p className="font-semibold text-white text-sm">
            Public Escrow Status View
          </p>
          <p className="mt-1.5 text-zinc-400">
            Amounts, transaction signatures, delivery PIN, and release controls
            are hidden from unauthenticated links. To manage this escrow, open
            this page from your checkout browser or paste your saved{" "}
            <code className="font-mono text-emerald-400">#buyerKey=</code> or{" "}
            <code className="font-mono text-emerald-400">#key=</code> tracker
            link.
          </p>
        </div>
      )}

      {isAuthenticatedBuyer && (
        <div className="mb-5 space-y-5">
          {!released && (
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-2xl border border-[#38BDF8]/30 bg-[#38BDF8]/[0.08] p-4 text-xs text-zinc-200">
              <div className="flex items-start gap-2.5">
                <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-[#38BDF8]" />
                <div>
                  <p className="font-semibold text-white">
                    {activeBuyerKey
                      ? "Save Your Private Buyer Tracker Link"
                      : "Buyer Authorization Key Required to Release"}
                  </p>
                  <p className="mt-0.5 leading-relaxed text-zinc-300">
                    {activeBuyerKey
                      ? "Bookmark or copy this link now. Only your private tracker link holds the key needed to release funds or open a dispute on another device."
                      : "Open this page from the browser where you submitted checkout (or via your saved #buyerKey= tracker link) to confirm delivery and release funds."}
                  </p>
                </div>
              </div>
              {activeBuyerKey && (
                <button
                  type="button"
                  onClick={() => void copyPrivateBuyerLink()}
                  className="inline-flex shrink-0 min-h-[36px] items-center gap-1.5 rounded-xl border border-[#38BDF8]/35 bg-[#090B0E] px-3 py-1.5 text-xs font-semibold text-[#38BDF8] hover:bg-[#161A22] transition"
                >
                  {copiedBuyerLink ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedBuyerLink
                    ? "Private Link Copied!"
                    : "Save Tracker Link"}
                </button>
              )}
            </div>
          )}

          {isHeld && (
            <div
              className={`${cardClass} border-emerald-500/30 bg-emerald-500/[0.06] p-5 text-left`}
            >
              <div className="flex items-start gap-3.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <div className="flex-1">
                  <h3 className="text-sm font-semibold text-white">
                    Funds Secured in Arbivo Vault
                  </h3>
                  <p className="mt-1 text-xs text-zinc-300 leading-relaxed">
                    Your deposit of{" "}
                    <span className="font-mono font-bold text-emerald-400">
                      {formatTokenAmount(total, tokenSymbol)}
                    </span>{" "}
                    is locked in escrow on {networkLabel}. The seller (
                    <span className="font-semibold text-zinc-200">
                      {order.seller_name}
                    </span>
                    ) has been notified to fulfill your order.
                  </p>
                  <p className="mt-2 text-[11px] text-zinc-400">
                    Once dispatched, your 4-digit Delivery Handover PIN will
                    activate here to verify delivery.
                  </p>
                </div>
              </div>
            </div>
          )}

          {isDispatched && (
            <div
              className={`${cardClass} border-emerald-500/35 bg-emerald-500/[0.06] p-6 sm:p-7 text-center`}
            >
              <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                <KeyRound className="h-5 w-5" />
              </div>
              <h3 className="text-base sm:text-lg font-bold text-white tracking-tight">
                Your Delivery Handover PIN
              </h3>
              <p className="mt-1.5 text-xs sm:text-sm text-zinc-300 leading-relaxed max-w-sm mx-auto">
                Share this 4-digit code with the dispatch rider or seller{" "}
                <span className="font-semibold text-white">ONLY</span> after
                inspecting your package or receiving fulfillment.
              </p>

              <div className="my-5 flex justify-center gap-3 font-mono text-2xl sm:text-3xl font-bold">
                {pinDigits.map((digit, i) => (
                  <span
                    key={i}
                    className="flex h-14 w-12 sm:h-16 sm:w-14 items-center justify-center rounded-2xl border-2 border-emerald-500/60 bg-[#090B0E] text-emerald-400 shadow-md shadow-emerald-500/10 tabular-nums"
                  >
                    {digit}
                  </span>
                ))}
              </div>

              {metadata.rider_phone &&
                metadata.rider_phone !== "Digital / Direct Pickup" ? (
                <div className="mt-4 flex flex-col items-center justify-center gap-2 sm:flex-row">
                  <a
                    href={`tel:${metadata.rider_phone}`}
                    className={`${primaryButtonClass} w-full sm:w-auto px-7`}
                  >
                    <PhoneCall className="h-4 w-4" />
                    Call Rider ({metadata.rider_phone})
                  </a>
                </div>
              ) : metadata.waybill_notes ? (
                <div className="mt-4 rounded-xl border border-white/[0.07] bg-[#090B0E] p-3 text-xs text-zinc-300">
                  <span className="font-semibold text-emerald-400">
                    Fulfillment Note:{" "}
                  </span>
                  {metadata.waybill_notes}
                </div>
              ) : null}
            </div>
          )}

          {isDispatched && (
            <button
              type="button"
              onClick={() => void releaseFunds()}
              disabled={busy}
              className={`${primaryButtonClass} w-full py-4 text-base font-bold`}
            >
              <Wallet className="h-5 w-5" />
              {busy
                ? "Releasing escrow funds…"
                : `Confirm Delivery & Release ${formatTokenAmount(total, tokenSymbol)}`}
            </button>
          )}

          {isPending && (
            <details className={`${cardClass} p-5`}>
              <summary className="cursor-pointer font-mono text-xs font-semibold uppercase tracking-wider text-zinc-400 hover:text-white">
                Manual Solana Payment Verification (Transaction Signature)
              </summary>
              <div className="mt-3.5 space-y-3.5">
                <p className="text-xs text-zinc-300 leading-relaxed">
                  If you transferred {formatTokenAmount(total, tokenSymbol)} on{" "}
                  {networkLabel} directly to{" "}
                  <code className="font-mono text-emerald-400">
                    {shortSolanaAddress(order.escrow_vault_address)}
                  </code>
                  , paste your base58 transaction signature below:
                </p>
                <input
                  value={manualSignature}
                  onChange={(e) => setManualSignature(e.target.value)}
                  placeholder="Solana transaction signature (base58)"
                  className={`${inputClass} font-mono text-xs`}
                />
                {manualError && (
                  <p role="alert" className="text-xs text-rose-300">
                    {manualError}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => void confirmManualPayment()}
                  disabled={busy}
                  className={`${primaryButtonClass} w-full`}
                >
                  {busy ? "Verifying deposit…" : "Verify Transaction Signature"}
                </button>
              </div>
            </details>
          )}

          {(isHeld || isDispatched) && !isDisputed && (
            <button
              type="button"
              onClick={() => setDisputeDrawerOpen(true)}
              className={`${secondaryButtonClass} w-full text-xs text-zinc-300 hover:text-rose-300 hover:border-rose-500/40`}
            >
              <ShieldAlert className="h-4 w-4 text-rose-400" />
              Raise an Escrow Dispute
            </button>
          )}
        </div>
      )}

      {/* =========================================================================
          TIMESTAMPED ESCROW RECEIPT
          ========================================================================= */}
      {released && (isSeller || isAuthenticatedBuyer) && (
        <div className={`${cardClass} mb-5 overflow-hidden p-6`}>
          <div className="flex items-center justify-between border-b border-white/[0.08] pb-3.5">
            <div className="flex items-center gap-2.5">
              <FileCheck2 className="h-5 w-5 text-emerald-400" />
              <h3 className="text-sm sm:text-base font-semibold text-white">
                Timestamped Escrow Receipt
              </h3>
            </div>
            <button
              type="button"
              onClick={() => void copyReceiptSummary()}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400 hover:underline"
            >
              {copiedReceipt ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copiedReceipt ? "Copied!" : "Copy Receipt"}
            </button>
          </div>

          <div className="mt-4 space-y-3.5 text-xs sm:text-sm">
            <div className="flex items-center justify-between border-b border-white/[0.06] pb-2.5">
              <span className="text-zinc-400">Deposited to Vault:</span>
              <div className="text-right">
                <span className="font-mono text-zinc-200 tabular-nums">
                  {order.funded_at || order.paid_at
                    ? new Date(
                      order.funded_at || order.paid_at!
                    ).toLocaleString()
                    : new Date(order.created_at).toLocaleString()}
                </span>
                {depositTxid && (
                  <p className="font-mono text-[11px] text-zinc-400">
                    Sig: {depositTxid.slice(0, 10)}…{depositTxid.slice(-8)}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between border-b border-white/[0.06] pb-2.5">
              <span className="text-zinc-400">Dispatched / Fulfilled:</span>
              <div className="text-right">
                <span className="font-mono text-zinc-200 tabular-nums">
                  {metadata.dispatched_at
                    ? new Date(metadata.dispatched_at).toLocaleString()
                    : "Verified"}
                </span>
                {metadata.rider_phone && (
                  <p className="text-[11px] text-zinc-400">
                    {metadata.rider_phone === "Digital / Direct Pickup"
                      ? "Digital / Pickup Fulfillment"
                      : `Rider: ${metadata.rider_phone}`}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between border-b border-white/[0.06] pb-2.5">
              <span className="text-zinc-400">Delivered &amp; Released:</span>
              <div className="text-right">
                <span className="font-mono text-emerald-400 font-semibold tabular-nums">
                  {metadata.settled_at
                    ? new Date(metadata.settled_at).toLocaleString()
                    : new Date().toLocaleString()}
                </span>
                {order.release_txid && (
                  <p className="font-mono text-[11px] text-zinc-400">
                    Payout Sig: {order.release_txid.slice(0, 10)}…
                    {order.release_txid.slice(-8)}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-zinc-400 font-medium">
                Total Net Settled:
              </span>
              <strong className="font-mono text-base font-bold tabular-nums text-emerald-400">
                {formatTokenAmount(total, tokenSymbol)}
              </strong>
            </div>
          </div>
        </div>
      )}

      {error && (
        <p
          role="alert"
          className="mb-5 flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-300"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {error}
        </p>
      )}

      {/* Mandatory Dispatch Modal (Authorized Seller Only) */}
      {isSeller && dispatchModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 backdrop-blur-sm p-4 sm:items-center">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-md rounded-2xl border border-white/[0.1] bg-[#11141A] p-6 shadow-2xl"
          >
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Truck className="h-5 w-5 text-emerald-400" />
                <h3 className="text-base font-semibold text-white">
                  Confirm Order Dispatch
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDispatchModalOpen(false)}
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="text-xs text-zinc-300 leading-relaxed">
              Move this escrow to dispatched. For physical delivery, enter your
              rider&apos;s phone. For digital goods or direct pickup, check
              Digital / Direct Pickup Fulfillment.
            </p>

            <form onSubmit={handleDispatchSubmit} className="mt-4 space-y-4">
              <label className="flex items-start gap-2.5 rounded-xl border border-white/[0.08] bg-[#161A22] p-3 text-xs text-zinc-300 cursor-pointer hover:border-white/20 transition">
                <input
                  type="checkbox"
                  checked={isDigitalPickup}
                  onChange={(e) => {
                    setIsDigitalPickup(e.target.checked);
                    if (e.target.checked && !waybillNotes) {
                      setWaybillNotes(
                        "Digital delivery / direct pickup fulfillment"
                      );
                    }
                  }}
                  className="mt-0.5 h-4 w-4 rounded border-white/20 bg-[#090B0E] text-emerald-500 focus:ring-emerald-500"
                />
                <div>
                  <span className="font-semibold text-white block">
                    Digital / Direct Pickup Fulfillment
                  </span>
                  <span className="text-zinc-400 text-[11px]">
                    No rider needed — coordinate pickup or digital fulfillment
                    directly with the buyer.
                  </span>
                </div>
              </label>

              {!isDigitalPickup ? (
                <div>
                  <label className={labelClass}>
                    Dispatch Rider Phone Number *
                  </label>
                  <input
                    value={riderPhone}
                    onChange={(e) => setRiderPhone(e.target.value)}
                    placeholder="e.g. +2348012345678"
                    className={inputClass}
                  />
                </div>
              ) : (
                <div>
                  <label className={labelClass}>
                    Coordination Phone / Channel (Optional)
                  </label>
                  <input
                    value={riderPhone}
                    onChange={(e) => setRiderPhone(e.target.value)}
                    placeholder="e.g. WhatsApp, phone, or leave blank"
                    className={inputClass}
                  />
                </div>
              )}

              <div>
                <label className={labelClass}>
                  {isDigitalPickup
                    ? "Fulfillment Note / Reference *"
                    : "Waybill / Tracking Reference (Optional)"}
                </label>
                <input
                  value={waybillNotes}
                  onChange={(e) => setWaybillNotes(e.target.value)}
                  placeholder={
                    isDigitalPickup
                      ? "e.g. Sent via email / Telegram, or Pickup at Store"
                      : "e.g. GIGM-98234 or Gokada #481"
                  }
                  className={inputClass}
                />
              </div>

              {dispatchError && (
                <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                  {dispatchError}
                </p>
              )}

              <button
                type="submit"
                disabled={
                  busy ||
                  (!isDigitalPickup && !riderPhone.trim()) ||
                  (isDigitalPickup &&
                    !waybillNotes.trim() &&
                    !riderPhone.trim())
                }
                className={`${primaryButtonClass} w-full`}
              >
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Truck className="h-4 w-4" />
                )}
                {isDigitalPickup
                  ? "Confirm Digital / Pickup Fulfillment"
                  : "Confirm Order Dispatched"}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Dispute Resolution Drawer */}
      <DisputeDrawer
        open={disputeDrawerOpen}
        order={order}
        isSeller={isSeller}
        sellerKey={activeSellerKey}
        buyerKey={activeBuyerKey}
        onClose={() => setDisputeDrawerOpen(false)}
        onStatusUpdated={(newStatus, deliveryNotes) => {
          setOrder((prev) =>
            prev
              ? {
                ...prev,
                status: newStatus,
                delivery_notes: deliveryNotes ?? prev.delivery_notes,
              }
              : prev
          );
        }}
        onMetadataUpdated={(updatedMeta) => {
          setOrder((prev) =>
            prev ? { ...prev, delivery_notes: JSON.stringify(updatedMeta) } : prev
          );
        }}
      />

      {/* Seller Dashboard Modal (Authorized Seller Only) */}
      {isSeller && (
        <SellerDashboard
          open={sellerDashOpen}
          onClose={() => setSellerDashOpen(false)}
          initialLookup={sellerWallet || order.seller_phone}
        />
      )}
    </PageShell>
  );
}

export default function OrderPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return (
    <Suspense
      fallback={
        <PageShell role="tracker">
          <PageMessage
            icon={<Loader2 className="h-7 w-7 animate-spin text-emerald-400" />}
          >
            Loading order details…
          </PageMessage>
        </PageShell>
      }
    >
      <OrderContent id={id} />
    </Suspense>
  );
}
