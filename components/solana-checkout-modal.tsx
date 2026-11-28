"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Wallet,
  X,
} from "lucide-react";
import { supabase, type EscrowOrder } from "@/lib/supabase";
import {
  buildSolanaPayUrl,
  formatSolanaPayAmount,
  getSolanaNetworkLabel,
  isValidSolanaSignature,
  normalizeSolanaNetwork,
  normalizeTokenSymbol,
} from "@/lib/solana";
import {
  formatTokenAmount,
  formatTokenEquivalents,
  getTokenPrices,
  type TokenPrices,
} from "@/lib/format";
import { inputClass, primaryButtonClass } from "@/lib/ui";

type CheckoutTab = "scan" | "manual";

export function SolanaCheckoutModal({
  open,
  order,
  amount,
  onClose,
  onPaymentSubmitted,
}: {
  open: boolean;
  order: EscrowOrder;
  amount: number;
  onClose: () => void;
  onPaymentSubmitted: (signature: string) => void;
}) {
  const [tab, setTab] = useState<CheckoutTab>("scan");
  const [copied, setCopied] = useState<string | null>(null);
  const [prices, setPrices] = useState<TokenPrices | null>(null);

  const mounted = useSyncExternalStore(
    () => () => undefined,
    () => true,
    () => false
  );

  const [pasteSignature, setPasteSignature] = useState("");
  const [verifyingSig, setVerifyingSig] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [checkingNow, setCheckingNow] = useState(false);
  const [verifiedSig, setVerifiedSig] = useState<string | null>(null);

  const inFlightRef = useRef(false);
  const redirectedRef = useRef(false);

  const network = normalizeSolanaNetwork(order.network);
  const tokenSymbol = normalizeTokenSymbol(order.token_symbol);
  const networkLabel = getSolanaNetworkLabel(network);

  useEffect(() => {
    if (!open) return;
    redirectedRef.current = false;
    void getTokenPrices().then(setPrices);
  }, [open]);

  const handleVerifiedSuccess = useCallback(
    (sig: string) => {
      if (redirectedRef.current) return;
      redirectedRef.current = true;
      setPollError(null);
      setVerifyError(null);
      setVerifiedSig(sig);
      window.setTimeout(() => {
        onPaymentSubmitted(sig);
      }, 650);
    },
    [onPaymentSubmitted]
  );

  const solanaPayUri = useMemo(() => {
    try {
      return buildSolanaPayUrl({
        vaultAddress: order.escrow_vault_address,
        amount,
        tokenSymbol,
        network,
        orderId: order.id,
        referencePubkey: order.reference_pubkey,
      });
    } catch {
      return null;
    }
  }, [
    amount,
    network,
    order.escrow_vault_address,
    order.id,
    order.reference_pubkey,
    tokenSymbol,
  ]);

  useEffect(() => {
    if (!open) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [onClose, open]);

  const pollVerification = useCallback(async () => {
    if (!open || redirectedRef.current || inFlightRef.current) return;
    inFlightRef.current = true;

    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(order.id)}/verify-payment?ts=${Date.now()}`,
        {
          cache: "no-store",
          headers: { "Cache-Control": "no-cache" },
        }
      );

      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        verified?: boolean;
        deposit_txid?: string;
        txid?: string;
        status?: string;
        error?: string;
      } | null;

      if (!res.ok) {
        setPollError(
          data?.error ||
            `Verification check failed (HTTP ${res.status}). Retrying automatically…`
        );
        return;
      }

      setPollError(null);
      const sig = data?.deposit_txid || data?.txid;
      if (data && (data.verified || data.status === "HELD_IN_ESCROW")) {
        handleVerifiedSuccess(sig || "confirmed");
      }
    } catch (err) {
      setPollError(
        err instanceof Error
          ? err.message
          : "Network error checking deposit status."
      );
    } finally {
      inFlightRef.current = false;
    }
  }, [handleVerifiedSuccess, open, order.id]);

  // Live on-chain polling (immediate + 3000ms interval + visibilitychange/focus re-poll)
  useEffect(() => {
    if (!open) return;

    const initialTimer = window.setTimeout(() => {
      void pollVerification();
    }, 0);

    const interval = window.setInterval(() => {
      void pollVerification();
    }, 3000);

    function handleResume() {
      if (document.visibilityState === "visible") {
        void pollVerification();
      }
    }

    function handleFocus() {
      void pollVerification();
    }

    document.addEventListener("visibilitychange", handleResume);
    window.addEventListener("focus", handleFocus);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", handleResume);
      window.removeEventListener("focus", handleFocus);
    };
  }, [open, pollVerification]);

  // Supabase Realtime subscription
  useEffect(() => {
    if (!open) return;
    let active = true;

    const channel = supabase
      .channel(`escrow_orders:checkout:${order.id}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "escrow_orders",
          filter: `id=eq.${order.id}`,
        },
        (payload) => {
          if (!active) return;
          const updated = payload.new as EscrowOrder;
          if (
            updated.status === "HELD_IN_ESCROW" ||
            updated.status === "DISPATCHED" ||
            updated.status === "FUNDS_RELEASED"
          ) {
            handleVerifiedSuccess(
              updated.deposit_txid || updated.fund_txid || "confirmed"
            );
          }
        }
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [handleVerifiedSuccess, open, order.id]);

  async function copy(value: string, name: string) {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else if (typeof document !== "undefined") {
        const ta = document.createElement("textarea");
        ta.value = value;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(name);
      window.setTimeout(() => setCopied(null), 1800);
    } catch (err) {
      console.warn("Failed to copy value:", err);
    }
  }

  async function handleVerifySignature() {
    setVerifyError(null);
    const cleanSig = pasteSignature.trim();
    if (!isValidSolanaSignature(cleanSig)) {
      setVerifyError(
        "Enter a valid base58 Solana transaction signature (64–88 characters)."
      );
      return;
    }

    setVerifyingSig(true);
    try {
      const response = await fetch(
        `/api/orders/${encodeURIComponent(order.id)}/verify-payment`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ signature: cleanSig }),
        }
      );

      const data = (await response.json().catch(() => null)) as {
        success?: boolean;
        verified?: boolean;
        status?: string;
        deposit_txid?: string;
        txid?: string;
        error?: string;
      } | null;

      const sig = data?.deposit_txid || data?.txid;
      if (
        !response.ok ||
        !data?.success ||
        (!data.verified && data.status !== "HELD_IN_ESCROW")
      ) {
        throw new Error(
          data?.error ||
            `Unable to verify transaction on Solana (HTTP ${response.status}).`
        );
      }

      handleVerifiedSuccess(sig || cleanSig);
    } catch (err) {
      setVerifyError(
        err instanceof Error ? err.message : "Verification failed."
      );
    } finally {
      setVerifyingSig(false);
    }
  }

  if (!open) return null;

  const fiatEquiv = formatTokenEquivalents(amount, tokenSymbol, prices);
  const exactAmountStr = formatSolanaPayAmount(amount, tokenSymbol);

  const manualFields = [
    ["Arbivo Escrow Vault Address", order.escrow_vault_address, "vault"],
    ["Exact Amount", exactAmountStr, "amount"],
    ["Token", tokenSymbol, "token"],
    ["Network", networkLabel, "network"],
  ] as const;

  const tabs: { id: CheckoutTab; label: string; icon: typeof QrCode }[] = [
    { id: "scan", label: "Solana Pay QR", icon: QrCode },
    { id: "manual", label: "Manual Transfer", icon: Copy },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 backdrop-blur-sm p-0 sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="solana-checkout-title"
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-white/[0.1] bg-[#11141A] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_24px_60px_rgba(0,0,0,0.65)] sm:rounded-2xl sm:p-6"
      >
        {/* Header */}
        <div className="mb-4 flex items-start justify-between gap-4 border-b border-white/[0.08] pb-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-emerald-400">
                Arbivo Solana Checkout
              </span>
              <span
                className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                  network === "devnet"
                    ? "border border-[#38BDF8]/30 bg-[#38BDF8]/10 text-[#38BDF8]"
                    : "border border-emerald-500/30 bg-emerald-500/12 text-emerald-400"
                }`}
              >
                {networkLabel}
              </span>
            </div>
            <h2
              id="solana-checkout-title"
              className="mt-1 text-xl sm:text-2xl font-bold tracking-tight text-white"
            >
              Pay{" "}
              <span className="font-mono tabular-nums text-emerald-400">
                {formatTokenAmount(amount, tokenSymbol)}
              </span>
            </h2>
            <p className="mt-0.5 font-mono text-xs text-zinc-400 tabular-nums">
              {fiatEquiv.summary}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close checkout"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Immediate Verified Confirmation Banner */}
        {verifiedSig ? (
          <div className="my-6 rounded-2xl border border-emerald-500/40 bg-emerald-500/15 p-6 text-center">
            <CheckCircle2 className="mx-auto mb-3 h-12 w-12 text-emerald-400" />
            <h3 className="text-lg font-bold text-white">
              Deposit Verified On-Chain!
            </h3>
            <p className="mt-1.5 text-xs text-emerald-200">
              Funds are locked in the Arbivo Vault on {networkLabel}.
              Redirecting to your order tracker…
            </p>
          </div>
        ) : (
          <>
            {/* Vault summary pill */}
            <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-[#161A22] px-3.5 py-2.5 text-xs">
              <span className="text-zinc-400 shrink-0">Vault:</span>
              <span className="truncate font-mono text-zinc-200 select-all">
                {order.escrow_vault_address}
              </span>
              <button
                type="button"
                onClick={() =>
                  void copy(order.escrow_vault_address, "header-vault")
                }
                className="shrink-0 text-emerald-400 hover:text-emerald-300 font-semibold"
              >
                {copied === "header-vault" ? "Copied" : "Copy"}
              </button>
            </div>

            {/* Tab Selection */}
            <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/[0.08] bg-[#090B0E] p-1.5">
              {tabs.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setTab(id);
                    setVerifyError(null);
                  }}
                  className={`flex min-h-[42px] items-center justify-center gap-2 rounded-lg px-2 text-xs font-semibold transition-colors ${
                    tab === id
                      ? "bg-[#10B981] text-[#04130D] shadow-sm"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            {/* Tab 1: Solana Pay QR & Wallet Deep Link */}
            {tab === "scan" && (
              <div className="mt-5 text-center">
                {solanaPayUri ? (
                  <>
                    <div className="mx-auto flex min-h-[238px] min-w-[238px] w-fit items-center justify-center rounded-2xl bg-white p-3.5 shadow-lg">
                      {mounted ? (
                        <QRCodeSVG
                          value={solanaPayUri}
                          size={210}
                          includeMargin
                        />
                      ) : (
                        <div className="flex h-[210px] w-[210px] items-center justify-center">
                          <Loader2 className="h-6 w-6 animate-spin text-zinc-400" />
                        </div>
                      )}
                    </div>
                    <p className="mt-3.5 text-xs sm:text-sm font-medium text-zinc-300">
                      Scan with Phantom, Solflare, or Seeker on{" "}
                      <span
                        className={`font-semibold ${
                          network === "devnet"
                            ? "text-[#38BDF8]"
                            : "text-emerald-400"
                        }`}
                      >
                        {networkLabel}
                      </span>
                      :
                    </p>
                    <a
                      href={solanaPayUri}
                      className={`${primaryButtonClass} mt-3.5 w-full py-3.5 text-sm`}
                    >
                      <Wallet className="h-4 w-4 shrink-0" />
                      <span>
                        Open in Solana Wallet (Phantom / Solflare / Seeker)
                      </span>
                    </a>
                    <p className="mt-2.5 text-xs text-zinc-400">
                      {network === "devnet"
                        ? "Ensure Developer Mode -> Solana Devnet is active in your wallet."
                        : "Ensure your wallet is set to Solana Mainnet."}
                    </p>
                  </>
                ) : (
                  <p
                    role="alert"
                    className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-300"
                  >
                    The escrow vault address is not a valid Solana public key.
                  </p>
                )}

                {/* Live Listening Indicator + Manual Re-Check */}
                <div className="mt-4 flex items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-[#161A22] py-2.5 px-3.5 text-xs text-zinc-300">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="relative flex h-2.5 w-2.5 shrink-0">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
                    </span>
                    <span className="truncate">
                      Listening for on-chain deposit on {networkLabel}…
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setCheckingNow(true);
                      void pollVerification().finally(() =>
                        setCheckingNow(false)
                      );
                    }}
                    disabled={checkingNow}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/[0.08] bg-[#11141A] px-2.5 py-1 text-[11px] font-semibold text-emerald-400 hover:border-white/20 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${checkingNow ? "animate-spin" : ""}`}
                    />
                    Check
                  </button>
                </div>

                {pollError && (
                  <p
                    role="alert"
                    className="mt-3 flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-left text-xs text-rose-300"
                  >
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>{pollError}</span>
                  </p>
                )}
              </div>
            )}

            {/* Tab 2: Manual Transfer & Signature Verification */}
            {tab === "manual" && (
              <div className="mt-5 space-y-3.5">
                {manualFields.map(([label, value, name]) => (
                  <div key={name}>
                    <div className="mb-1 flex items-center justify-between">
                      <label className="font-mono text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                        {label}
                      </label>
                      <button
                        type="button"
                        onClick={() => void copy(value, name)}
                        className="inline-flex min-h-[30px] items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium text-emerald-400 transition-colors hover:bg-emerald-500/10 hover:text-emerald-300"
                      >
                        {copied === name ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copied === name ? "Copied" : "Copy"}
                      </button>
                    </div>
                    <div className="break-all select-all rounded-xl border border-white/[0.07] bg-[#161A22] p-2.5 font-mono text-xs text-zinc-200">
                      {value}
                    </div>
                  </div>
                ))}

                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3 text-xs leading-relaxed text-emerald-200">
                  Send exactly{" "}
                  <strong className="font-mono text-emerald-300">
                    {exactAmountStr} {tokenSymbol}
                  </strong>{" "}
                  on <strong>{networkLabel}</strong> to the vault address above,
                  then paste your Solana transaction signature below:
                </div>

                <div className="space-y-2.5">
                  <input
                    value={pasteSignature}
                    onChange={(e) => setPasteSignature(e.target.value)}
                    placeholder="Paste Solana transaction signature (base58)"
                    className={`${inputClass} font-mono text-xs`}
                  />
                  {verifyError && (
                    <p
                      role="alert"
                      className="text-xs text-rose-400 leading-relaxed"
                    >
                      {verifyError}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleVerifySignature()}
                    disabled={verifyingSig || !pasteSignature.trim()}
                    className={`${primaryButtonClass} w-full`}
                  >
                    {verifyingSig ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-4 w-4" />
                    )}
                    Verify On-Chain Deposit
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
