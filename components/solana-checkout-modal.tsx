"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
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
import type { EscrowOrder } from "@/lib/supabase";
import {
  buildSolanaPayUrl,
  formatSolanaPayAmount,
  getSolanaNetworkLabel,
  getSolanaRpcUrl,
  getUsdcMint,
  isValidSolanaAddress,
  isValidSolanaSignature,
  normalizeSolanaNetwork,
  normalizeTokenSymbol,
  shortSolanaAddress,
  USDC_DECIMALS,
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
import { getOrderBuyerKey } from "@/lib/storage";
import {
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "@/lib/ui";
import { ContinueOnAnotherDeviceCard } from "@/components/ContinueOnAnotherDeviceCard";

type CheckoutTab = "scan" | "manual";

export function SolanaCheckoutModal({
  open,
  order,
  amount,
  buyerKey,
  onBuyerWalletVerified,
  onClose,
  onPaymentSubmitted,
}: {
  open: boolean;
  order: EscrowOrder;
  amount: number;
  buyerKey?: string | null;
  onBuyerWalletVerified?: (wallet: string) => void;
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
  const [provenWallet, setProvenWallet] = useState<string | null>(null);
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [submittedWalletTx, setSubmittedWalletTx] = useState<string | null>(
    null
  );
  const [showManualNudge, setShowManualNudge] = useState(false);
  const effectiveProvenWallet = provenWallet ?? order.buyer_wallet ?? null;

  const hasBrowserWallet = useSyncExternalStore(
    subscribeBrowserSolanaProvider,
    () => Boolean(getBrowserSolanaProvider()),
    () => false
  );

  const inFlightRef = useRef(false);
  const redirectedRef = useRef(false);

  const network = normalizeSolanaNetwork(order.network);
  const tokenSymbol = normalizeTokenSymbol(order.token_symbol);
  const networkLabel = getSolanaNetworkLabel(network);

  useEffect(() => {
    if (!open) return;
    redirectedRef.current = false;
    void getTokenPrices().then(setPrices);
    const nudgeTimer = window.setTimeout(() => {
      setShowManualNudge(true);
    }, 9000);
    return () => {
      window.clearTimeout(nudgeTimer);
    };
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

  // Fast confirmation loop when buyer pays directly via connected browser wallet
  useEffect(() => {
    if (!open || !submittedWalletTx || !isValidSolanaSignature(submittedWalletTx)) {
      return;
    }
    let active = true;
    let attempts = 0;

    async function verifySentTx() {
      if (!active || redirectedRef.current || attempts >= 8) return;
      attempts += 1;
      try {
        const resolvedBuyerKey = buyerKey ?? getOrderBuyerKey(order.id);
        const res = await fetch(
          `/api/orders/${encodeURIComponent(order.id)}/verify-payment`,
          {
            method: "POST",
            credentials: "include",
            signal: AbortSignal.timeout(15_000),
            headers: {
              "Content-Type": "application/json",
              ...(resolvedBuyerKey
                ? { "x-arbivo-buyer-key": resolvedBuyerKey }
                : {}),
            },
            body: JSON.stringify({
              signature: submittedWalletTx,
              ...(resolvedBuyerKey ? { buyerKey: resolvedBuyerKey } : {}),
            }),
          }
        );
        const data = (await res.json().catch(() => null)) as {
          success?: boolean;
          verified?: boolean;
          status?: string;
          deposit_txid?: string;
          txid?: string;
        } | null;
        if (
          active &&
          res.ok &&
          data?.success &&
          (data.verified || data.status === "HELD_IN_ESCROW")
        ) {
          handleVerifiedSuccess(
            data.deposit_txid || data.txid || submittedWalletTx!
          );
        }
      } catch {
        // Fallback polling continues
      }
    }

    const firstTimer = window.setTimeout(() => void verifySentTx(), 1500);
    const interval = window.setInterval(() => void verifySentTx(), 2500);
    return () => {
      active = false;
      window.clearTimeout(firstTimer);
      window.clearInterval(interval);
    };
  }, [buyerKey, handleVerifiedSuccess, open, order.id, submittedWalletTx]);

  const { solanaPayUri, txRequestUrl, isLocalHttpFallback } = useMemo(() => {
    if (!mounted || typeof window === "undefined") {
      return {
        solanaPayUri: null,
        txRequestUrl: null,
        isLocalHttpFallback: false,
      };
    }
    const envOrigin = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, "");
    const browserOrigin = window.location.origin.replace(/\/+$/, "");
    const origin =
      window.location.protocol === "https:"
        ? browserOrigin
        : envOrigin && envOrigin.startsWith("https://")
          ? envOrigin
          : browserOrigin;
    const reqUrl = `${origin}/api/orders/${encodeURIComponent(order.id)}/solana-pay`;
    if (origin.startsWith("https://")) {
      const encodedLink = reqUrl.includes("?") ? encodeURIComponent(reqUrl) : reqUrl;
      return {
        txRequestUrl: reqUrl,
        solanaPayUri: `solana:${encodedLink}`,
        isLocalHttpFallback: false,
      };
    }

    // Local HTTP (e.g. localhost:3000) cannot serve HTTPS Solana Pay Transaction Requests;
    // fall back to a spec-compliant Transfer Request with reference_pubkey so mobile QR scan works.
    let transferUri: string | null = null;
    try {
      transferUri = buildSolanaPayUrl({
        vaultAddress: order.escrow_vault_address,
        amount,
        tokenSymbol,
        network,
        orderId: order.id,
        referencePubkey: order.reference_pubkey,
      });
    } catch {
      transferUri = null;
    }
    return {
      txRequestUrl: reqUrl,
      solanaPayUri: transferUri,
      isLocalHttpFallback: true,
    };
  }, [amount, mounted, network, order.escrow_vault_address, order.id, order.reference_pubkey, tokenSymbol]);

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
      const resolvedBuyerKey = buyerKey ?? getOrderBuyerKey(order.id);
      const res = await fetch(
        `/api/orders/${encodeURIComponent(order.id)}/verify-payment?ts=${Date.now()}`,
        {
          cache: "no-store",
          credentials: "include",
          signal: AbortSignal.timeout(15_000),
          headers: {
            "Cache-Control": "no-cache",
            ...(resolvedBuyerKey
              ? { "x-arbivo-buyer-key": resolvedBuyerKey }
              : {}),
          },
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
  }, [buyerKey, handleVerifiedSuccess, open, order.id]);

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
      const resolvedBuyerKey = buyerKey ?? getOrderBuyerKey(order.id);
      const response = await fetch(
        `/api/orders/${encodeURIComponent(order.id)}/verify-payment`,
        {
          method: "POST",
          credentials: "include",
          signal: AbortSignal.timeout(18_000),
          headers: {
            "Content-Type": "application/json",
            ...(resolvedBuyerKey
              ? { "x-arbivo-buyer-key": resolvedBuyerKey }
              : {}),
          },
          body: JSON.stringify({
            signature: cleanSig,
            ...(resolvedBuyerKey ? { buyerKey: resolvedBuyerKey } : {}),
          }),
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

  async function ensureProvenWallet(): Promise<string> {
    const provider = getBrowserSolanaProvider();
    if (!provider) {
      throw new Error("No browser Solana wallet detected.");
    }

    const proof = await signBuyerWalletProof(provider, order.id);
    if (effectiveProvenWallet && effectiveProvenWallet !== proof.buyerWallet) {
      throw new Error(
        `This order is already bound to verified wallet ${shortSolanaAddress(effectiveProvenWallet)}.`
      );
    }

    if (!effectiveProvenWallet) {
      const resolvedBuyerKey = buyerKey ?? getOrderBuyerKey(order.id);
      const res = await fetch(
        `/api/orders/${encodeURIComponent(order.id)}/buyer-wallet`,
        {
          method: "POST",
          credentials: "include",
          headers: {
            "content-type": "application/json",
            ...(resolvedBuyerKey
              ? { "x-arbivo-buyer-key": resolvedBuyerKey }
              : {}),
          },
          body: JSON.stringify({
            buyer_wallet: proof.buyerWallet,
            signature: proof.signatureBase64,
            ...(resolvedBuyerKey ? { buyerKey: resolvedBuyerKey } : {}),
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        buyer_wallet?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.success || !data.buyer_wallet) {
        throw new Error(
          data?.error || "Failed to bind verified buyer wallet."
        );
      }
      setProvenWallet(data.buyer_wallet);
      onBuyerWalletVerified?.(data.buyer_wallet);
    }

    return proof.buyerWallet;
  }

  async function handleVerifyWalletOnly() {
    setWalletError(null);
    setWalletBusy(true);
    try {
      await ensureProvenWallet();
    } catch (err) {
      setWalletError(
        err instanceof Error
          ? err.message
          : "Wallet verification was cancelled."
      );
    } finally {
      setWalletBusy(false);
    }
  }

  async function handlePayWithConnectedWallet() {
    setWalletError(null);
    const provider = getBrowserSolanaProvider();
    if (!provider) {
      setWalletError("No browser Solana wallet detected.");
      return;
    }

    setWalletBusy(true);
    try {
      const walletAddr = await ensureProvenWallet();
      const buyerPubkey = new PublicKey(walletAddr);
      const vaultPubkey = new PublicKey(order.escrow_vault_address);
      const connection = new Connection(getSolanaRpcUrl(network), {
        commitment: "confirmed",
        disableRetryOnRateLimit: true,
      });

      const tx = new Transaction();
      let transferIx;

      if (tokenSymbol === "SOL") {
        const lamports = Math.round(amount * LAMPORTS_PER_SOL);
        transferIx = SystemProgram.transfer({
          fromPubkey: buyerPubkey,
          toPubkey: vaultPubkey,
          lamports,
        });
      } else {
        const mintPubkey = new PublicKey(getUsdcMint(network));
        const buyerAta = getAssociatedTokenAddressSync(mintPubkey, buyerPubkey);
        const vaultAta = getAssociatedTokenAddressSync(
          mintPubkey,
          vaultPubkey,
          true
        );
        const rawAmount = BigInt(Math.round(amount * 10 ** USDC_DECIMALS));

        tx.add(
          createAssociatedTokenAccountIdempotentInstruction(
            buyerPubkey,
            vaultAta,
            vaultPubkey,
            mintPubkey
          )
        );
        transferIx = createTransferCheckedInstruction(
          buyerAta,
          mintPubkey,
          vaultAta,
          buyerPubkey,
          rawAmount,
          USDC_DECIMALS
        );
      }

      // Attach order's Solana Pay reference_pubkey as non-signer read-only account key
      if (order.reference_pubkey && isValidSolanaAddress(order.reference_pubkey)) {
        transferIx.keys.push({
          pubkey: new PublicKey(order.reference_pubkey.trim()),
          isSigner: false,
          isWritable: false,
        });
      }

      tx.add(transferIx);

      const { blockhash } = await connection.getLatestBlockhash("confirmed");
      tx.recentBlockhash = blockhash;
      tx.feePayer = buyerPubkey;

      let sentSig = "";
      if (provider.signAndSendTransaction) {
        const res = await provider.signAndSendTransaction(tx);
        sentSig = typeof res === "string" ? res : res?.signature || "";
      } else if (provider.signTransaction) {
        const signed = await provider.signTransaction(tx);
        sentSig = await connection.sendRawTransaction(signed.serialize(), {
          skipPreflight: false,
        });
      } else {
        throw new Error(
          "Connected wallet cannot sign transactions. Use Solana Pay QR or Manual Transfer."
        );
      }

      if (sentSig) {
        setSubmittedWalletTx(sentSig);
      }
      window.setTimeout(() => {
        void pollVerification();
      }, 1500);
    } catch (err) {
      setWalletError(
        err instanceof Error
          ? err.message
          : "Wallet transfer failed or was cancelled."
      );
    } finally {
      setWalletBusy(false);
    }
  }

  if (!open) return null;

  const fiatEquiv = formatTokenEquivalents(amount, tokenSymbol, prices);
  const exactAmountStr = formatSolanaPayAmount(amount, tokenSymbol);
  const activeBuyerKey = mounted ? (buyerKey ?? getOrderBuyerKey(order.id)) : null;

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
                className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold ${network === "devnet"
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
                  className={`flex min-h-[42px] items-center justify-center gap-2 rounded-lg px-2 text-xs font-semibold transition-colors ${tab === id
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
                {isValidSolanaAddress(order.escrow_vault_address) ? (
                  <>
                    <div className="mx-auto flex min-h-[238px] min-w-[238px] w-fit items-center justify-center rounded-2xl bg-white p-3.5 shadow-lg">
                      {mounted && solanaPayUri ? (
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
                        className={`font-semibold ${network === "devnet"
                          ? "text-[#38BDF8]"
                          : "text-emerald-400"
                          }`}
                      >
                        {networkLabel}
                      </span>
                      :
                    </p>
                    <a
                      href={solanaPayUri ?? "#"}
                      className={`${primaryButtonClass} mt-3.5 w-full py-3.5 text-sm`}
                    >
                      <Wallet className="h-4 w-4 shrink-0" />
                      <span>
                        Open in Solana Wallet (Phantom / Solflare / Seeker)
                      </span>
                    </a>

                    {mounted && hasBrowserWallet && (
                      <div className="mt-3 space-y-2 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3 text-left">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-emerald-300">
                            {effectiveProvenWallet
                              ? `Verified Wallet: ${shortSolanaAddress(effectiveProvenWallet)}`
                              : "Browser Wallet Detected (Includes Reference Key)"}
                          </span>
                          {!effectiveProvenWallet && (
                            <button
                              type="button"
                              onClick={() => void handleVerifyWalletOnly()}
                              disabled={walletBusy}
                              className="text-[11px] font-semibold text-zinc-300 underline hover:text-white disabled:opacity-50"
                            >
                              Verify Wallet Only
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handlePayWithConnectedWallet()}
                          disabled={walletBusy}
                          className={`${secondaryButtonClass} w-full py-2.5 text-xs border-emerald-500/35 text-emerald-200 hover:bg-emerald-500/15`}
                        >
                          {walletBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                          )}
                          <span>
                            {walletBusy
                              ? "Awaiting Wallet Signature…"
                              : `Pay ${exactAmountStr} ${tokenSymbol} with Connected Wallet`}
                          </span>
                        </button>
                        {submittedWalletTx && (
                          <p className="font-mono text-[11px] text-emerald-300">
                            Submitted tx {submittedWalletTx.slice(0, 10)}…
                            Waiting for on-chain confirmation.
                          </p>
                        )}
                        {walletError && (
                          <p
                            role="alert"
                            className="text-[11px] text-rose-300"
                          >
                            {walletError}
                          </p>
                        )}
                      </div>
                    )}

                    <p className="mt-2.5 text-xs text-zinc-400">
                      {network === "devnet"
                        ? "Ensure Developer Mode -> Solana Devnet is active in your wallet."
                        : "Ensure your wallet is set to Solana Mainnet."}
                      {!isLocalHttpFallback &&
                        " On Phantom mobile, scan from the Home screen QR icon (top-right), not inside Send."}
                    </p>
                    {isLocalHttpFallback && txRequestUrl && (
                      <p className="mt-1.5 rounded-lg border border-[#38BDF8]/30 bg-[#38BDF8]/10 px-3 py-1.5 text-[11px] text-sky-100">
                        Local HTTP detected ({txRequestUrl}). Using direct Solana Pay Transfer QR with your order reference key. Set{" "}
                        <code className="font-mono">NEXT_PUBLIC_APP_URL=https://…</code> (or deploy to HTTPS) to enable interactive Transaction Request QRs.
                      </p>
                    )}
                    <p className="mt-1.5 text-[11px] text-zinc-400 leading-relaxed">
                      If your mobile wallet strips the Solana Pay reference key
                      and does not auto-detect within ~10s, use{" "}
                      <button
                        type="button"
                        onClick={() => setTab("manual")}
                        className="font-semibold text-emerald-400 underline hover:text-emerald-300"
                      >
                        Manual Transfer
                      </button>{" "}
                      to paste your transaction signature.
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

                {showManualNudge && !effectiveProvenWallet && (
                  <div className="mt-3 rounded-xl border border-[#38BDF8]/30 bg-[#38BDF8]/[0.08] p-3 text-left text-xs text-sky-100">
                    <p className="font-semibold text-white">
                      Already paid from Phantom or mobile wallet?
                    </p>
                    <p className="mt-1 text-[11px] text-zinc-300 leading-relaxed">
                      Wallets that strip Solana Pay reference keys cannot
                      auto-match unless your wallet ownership was verified first.
                      Paste your transaction signature in Manual Transfer to
                      confirm immediately.
                    </p>
                    <button
                      type="button"
                      onClick={() => setTab("manual")}
                      className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[#38BDF8]/40 bg-[#090B0E] px-3 py-1.5 text-[11px] font-semibold text-[#38BDF8] hover:bg-[#161A22]"
                    >
                      Already Paid? Paste Transaction Signature →
                    </button>
                  </div>
                )}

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

            {activeBuyerKey && (
              <details className="mt-4 rounded-xl border border-[#38BDF8]/25 bg-[#090B0E] p-3">
                <summary className="cursor-pointer font-mono text-[11px] font-semibold uppercase tracking-wider text-[#38BDF8] hover:text-sky-300">
                  Continue on another device (Tracker Link &amp; QR)
                </summary>
                <div className="mt-3">
                  <ContinueOnAnotherDeviceCard
                    orderId={order.id}
                    buyerKey={activeBuyerKey}
                    compact
                  />
                </div>
              </details>
            )}
          </>
        )}
      </div>
    </div>
  );
}
