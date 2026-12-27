"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ArrowRight,
  Check,
  Coins,
  Copy,
  EyeOff,
  KeyRound,
  LayoutDashboard,
  LockKeyhole,
  Menu,
  Pencil,
  ShieldCheck,
  Truck,
  X,
  Zap,
} from "lucide-react";
import { VAULT_NAME } from "@/lib/constants";
import { shortSolanaAddress, type SolanaNetwork } from "@/lib/solana";
import {
  getSavedSellerProfile,
  getSolanaNetwork,
  setSolanaNetwork,
  STORAGE_SYNC_EVENT,
  type SellerProfile,
} from "@/lib/storage";
import { BrandLockup } from "@/components/BrandLogo";
import { CreateEscrowModal } from "@/components/create-escrow-modal";
import { RecentDeals } from "@/components/RecentDeals";
import { SellerDashboard } from "@/components/SellerDashboard";

const steps = [
  {
    code: "STEP 01",
    icon: LockKeyhole,
    title: "Lock & Share",
    text: "Generate a one-time checkout link. Buyer locks USDC or SOL via Solana Pay QR or wallet deep link.",
  },
  {
    code: "STEP 02",
    icon: Truck,
    title: "Ship with Rider",
    text: "Buyer contact & delivery details unlock only after deposit confirmation while funds stay neutral in escrow.",
  },
  {
    code: "STEP 03",
    icon: ShieldCheck,
    title: "Verify & Settle",
    text: "Buyer verifies delivery with a deterministic 4-digit Handover PIN and releases funds to your wallet.",
  },
];

function TrustChip({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-white/[0.08] bg-[#11141A] px-3.5 py-1.5 text-xs font-medium text-zinc-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
      {icon}
      {children}
    </span>
  );
}

export default function Home() {
  const [modalOpen, setModalOpen] = useState(false);
  const [sellerDashOpen, setSellerDashOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [previewToken, setPreviewToken] = useState<"USDC" | "SOL">("USDC");

  const mounted = useSyncExternalStore(
    () => () => undefined,
    () => true,
    () => false
  );
  const [network, setNetwork] = useState<SolanaNetwork>(() =>
    getSolanaNetwork()
  );
  const [sellerProfile, setSellerProfile] = useState<SellerProfile | null>(() =>
    getSavedSellerProfile()
  );
  const [copiedSync, setCopiedSync] = useState(false);

  const activeNetwork: SolanaNetwork = mounted ? network : "devnet";

  function handleToggleNetwork(net: SolanaNetwork) {
    setNetwork(net);
    setSolanaNetwork(net);
  }

  useEffect(() => {
    function syncProfile() {
      setSellerProfile(getSavedSellerProfile());
    }
    window.addEventListener(STORAGE_SYNC_EVENT, syncProfile);
    window.addEventListener("storage", syncProfile);
    return () => {
      window.removeEventListener(STORAGE_SYNC_EVENT, syncProfile);
      window.removeEventListener("storage", syncProfile);
    };
  }, []);

  useEffect(() => {
    const mql = window.matchMedia("(min-width: 640px)");
    function handleResize(e: MediaQueryListEvent) {
      if (e.matches) setMobileMenuOpen(false);
    }
    mql.addEventListener("change", handleResize);
    return () => mql.removeEventListener("change", handleResize);
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setMobileMenuOpen(false);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileMenuOpen]);

  async function copySyncLink() {
    if (!sellerProfile?.seller_secret_token) return;
    const url = `${window.location.origin}/#sellerToken=${encodeURIComponent(
      sellerProfile.seller_secret_token
    )}`;
    await navigator.clipboard.writeText(url);
    setCopiedSync(true);
    window.setTimeout(() => setCopiedSync(false), 2000);
  }

  return (
    <div className="flex min-h-screen flex-1 flex-col text-[#F4F6F8] overflow-x-hidden w-full">
      {/* Sticky Frosted-Glass Navigation Header */}
      <header className="sticky top-0 z-40 w-full backdrop-blur-md bg-[#090B0E]/85 border-b border-white/[0.07]">
        <div className="mx-auto w-full max-w-5xl px-4 py-3 sm:px-6 sm:py-4">
          <div className="flex items-center justify-between gap-3">
            <BrandLockup href="/" subtitle="SOLANA ESCROW" />

            {/* Desktop Controls */}
            <div className="hidden sm:flex shrink-0 items-center gap-3">
              {/* Devnet vs Mainnet Segmented Pill */}
              <div className="flex shrink-0 rounded-full border border-white/[0.08] bg-[#11141A] p-1 text-xs font-semibold shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
                <button
                  type="button"
                  onClick={() => handleToggleNetwork("devnet")}
                  className={`rounded-full px-3 py-1 text-xs transition ${
                    activeNetwork === "devnet"
                      ? "bg-[#38BDF8]/15 text-[#38BDF8] border border-[#38BDF8]/30 font-semibold"
                      : "text-zinc-400 hover:text-zinc-200 border border-transparent"
                  }`}
                  title="Switch to Solana Devnet"
                >
                  Devnet
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleNetwork("mainnet-beta")}
                  className={`rounded-full px-3 py-1 text-xs transition ${
                    activeNetwork === "mainnet-beta"
                      ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-semibold"
                      : "text-zinc-400 hover:text-zinc-200 border border-transparent"
                  }`}
                  title="Switch to Solana Mainnet"
                >
                  Mainnet
                </button>
              </div>

              <button
                type="button"
                onClick={() => setSellerDashOpen(true)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/[0.09] bg-[#11141A] px-4 py-2 text-xs font-semibold text-zinc-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition hover:border-white/20 hover:bg-[#161A22] hover:text-white shrink-0"
              >
                <LayoutDashboard className="h-4 w-4 text-emerald-400" />
                <span>Seller Dashboard</span>
              </button>
            </div>

            {/* Mobile Hamburger Button (< 640px) */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((open) => !open)}
              aria-expanded={mobileMenuOpen}
              aria-label="Toggle navigation menu"
              className="flex sm:hidden min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-white/[0.09] bg-[#11141A] p-2 text-zinc-300 transition-colors hover:bg-[#161A22] hover:text-white active:scale-95 shrink-0"
            >
              {mobileMenuOpen ? (
                <X className="h-5 w-5" />
              ) : (
                <Menu className="h-5 w-5" />
              )}
            </button>
          </div>

          {/* Mobile Drawer (< 640px) */}
          {mobileMenuOpen && (
            <div className="mt-3 block sm:hidden rounded-2xl border border-white/[0.08] bg-[#11141A] p-4 shadow-2xl">
              <div className="space-y-4">
                <div>
                  <span className="block mb-2 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-400">
                    Solana Cluster
                  </span>
                  <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/[0.07] bg-[#090B0E] p-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        handleToggleNetwork("devnet");
                        setMobileMenuOpen(false);
                      }}
                      className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition ${
                        activeNetwork === "devnet"
                          ? "bg-[#38BDF8]/15 text-[#38BDF8] border border-[#38BDF8]/30"
                          : "text-zinc-400 hover:text-white"
                      }`}
                    >
                      Devnet
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        handleToggleNetwork("mainnet-beta");
                        setMobileMenuOpen(false);
                      }}
                      className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition ${
                        activeNetwork === "mainnet-beta"
                          ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                          : "text-zinc-400 hover:text-white"
                      }`}
                    >
                      Mainnet
                    </button>
                  </div>
                </div>

                <div className="space-y-2 pt-2 border-t border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => {
                      setSellerDashOpen(true);
                      setMobileMenuOpen(false);
                    }}
                    className="flex w-full min-h-[44px] items-center gap-3 rounded-xl border border-white/[0.08] bg-[#161A22] px-4 py-3 text-xs font-semibold text-zinc-200 transition hover:bg-[#1C212B] hover:text-white"
                  >
                    <LayoutDashboard className="h-4 w-4 text-emerald-400" />
                    <span>Seller Dashboard &amp; Ledger</span>
                  </button>

                  <a
                    href="#recent-deals-heading"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex w-full min-h-[44px] items-center gap-3 rounded-xl border border-white/[0.07] bg-[#090B0E] px-4 py-3 text-xs font-semibold text-zinc-300 transition hover:bg-[#161A22] hover:text-white"
                  >
                    <Coins className="h-4 w-4 text-emerald-400" />
                    <span>Recent Escrow Deals</span>
                  </a>

                  <button
                    type="button"
                    onClick={() => {
                      setModalOpen(true);
                      setMobileMenuOpen(false);
                    }}
                    className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#10B981] px-4 py-3 text-xs font-semibold text-[#04130D] shadow-[0_8px_24px_rgba(16,185,129,0.2)] transition hover:bg-[#34D399]"
                  >
                    Create Escrow Link
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main className="relative mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 pb-20 sm:px-6 overflow-x-hidden">
        {/* Asymmetric 2-Column Split Hero */}
        <section className="grid gap-10 pb-14 pt-8 sm:pb-20 sm:pt-14 lg:grid-cols-[1.12fr_0.88fr] lg:items-center lg:gap-12">
          {/* Left Column: Brand Pitch + Primary CTA */}
          <div className="flex flex-col items-start text-left">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-emerald-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              Non-Custodial Social Commerce Escrow
            </div>

            <h1 className="mt-5 text-3xl font-extrabold leading-[1.08] tracking-[-0.03em] text-white sm:text-5xl">
              Lock payment first.{" "}
              <span className="bg-gradient-to-r from-emerald-400 to-teal-300 bg-clip-text text-transparent">
                Deliver with certainty.
              </span>
            </h1>

            <p className="mt-4 max-w-xl text-sm leading-relaxed text-zinc-400 sm:text-base">
              Turn any WhatsApp or Instagram DM sale into an auditable Solana
              escrow link. Buyer addresses stay masked until funds lock on-chain,
              and payouts settle in USDC or SOL only after delivery PIN
              verification.
            </p>

            {/* Primary CTA Row */}
            <div className="mt-7 flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:items-center">
              <button
                type="button"
                onClick={() => setModalOpen(true)}
                className="group inline-flex min-h-[50px] w-full sm:w-auto items-center justify-center gap-2.5 rounded-xl bg-[#10B981] px-7 text-sm sm:text-base font-semibold text-[#04130D] shadow-[0_10px_28px_rgba(16,185,129,0.22)] transition hover:bg-[#34D399] active:scale-[0.99]"
              >
                <span>Create Escrow Link</span>
                <ArrowRight className="h-4 w-4 transition group-hover:translate-x-1" />
              </button>

              <button
                type="button"
                onClick={() => setSellerDashOpen(true)}
                className="inline-flex min-h-[50px] w-full sm:w-auto items-center justify-center gap-2 rounded-xl border border-white/[0.1] bg-[#11141A] px-5 text-sm font-semibold text-zinc-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition hover:border-white/20 hover:bg-[#161A22] hover:text-white"
              >
                <LayoutDashboard className="h-4 w-4 text-emerald-400" />
                <span>Open Ledger</span>
              </button>
            </div>

            {/* Compact Trust Strip */}
            <div className="mt-6 flex flex-wrap gap-2">
              <TrustChip icon={<Zap className="h-3.5 w-3.5 text-emerald-400" />}>
                Solana Pay QR
              </TrustChip>
              <TrustChip
                icon={<ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />}
              >
                On-Chain Verification
              </TrustChip>
              <TrustChip icon={<Coins className="h-3.5 w-3.5 text-[#38BDF8]" />}>
                USDC &amp; SOL
              </TrustChip>
            </div>

            {/* Saved Seller Profile Card (Edit / Sync) */}
            {mounted && sellerProfile && (
              <div className="mt-6 w-full rounded-2xl border border-white/[0.08] bg-[#11141A] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <span className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-400">
                      Saved Seller Profile
                    </span>
                    <p className="truncate text-sm font-bold text-white mt-0.5">
                      {sellerProfile.store_name}
                    </p>
                    <p className="font-mono text-xs text-zinc-400">
                      {shortSolanaAddress(sellerProfile.payout_address)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setModalOpen(true)}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#161A22] px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:border-white/20 hover:text-white"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      Edit
                    </button>
                    {sellerProfile.seller_secret_token && (
                      <button
                        type="button"
                        onClick={() => void copySyncLink()}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
                      >
                        {copiedSync ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedSync ? "Copied!" : "Sync"}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Live Interactive Arbivo Escrow Link Card Preview */}
          <div className="relative">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -inset-4 rounded-3xl bg-emerald-500/[0.06] blur-2xl"
            />
            <div className="relative overflow-hidden rounded-2xl border border-white/[0.1] bg-[#11141A] p-5 sm:p-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_24px_60px_rgba(0,0,0,0.6)]">
              {/* Top Emerald Hairline */}
              <div className="absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-emerald-500 via-teal-400 to-sky-400" />

              {/* Card Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-4">
                <div>
                  <span className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-400">
                    LIVE ESCROW PREVIEW
                  </span>
                  <p className="mt-0.5 font-mono text-xs font-semibold text-zinc-200">
                    ARBIVO #7F2A91C4
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <span
                    className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                      activeNetwork === "devnet"
                        ? "border border-[#38BDF8]/30 bg-[#38BDF8]/10 text-[#38BDF8]"
                        : "border border-emerald-500/30 bg-emerald-500/12 text-emerald-400"
                    }`}
                  >
                    {activeNetwork === "devnet" ? "Devnet" : "Mainnet"}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    HELD_IN_ESCROW
                  </span>
                </div>
              </div>

              {/* Item & Interactive Token Amount */}
              <div className="mt-4 rounded-xl border border-white/[0.07] bg-[#161A22] p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs text-zinc-400">Escrow Item</p>
                    <p className="mt-0.5 truncate text-sm font-semibold text-white">
                      Sony WH-1000XM5 Audio
                    </p>
                  </div>
                  <div className="flex shrink-0 rounded-lg border border-white/[0.08] bg-[#090B0E] p-0.5 font-mono text-[10px]">
                    {(["USDC", "SOL"] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setPreviewToken(t)}
                        className={`rounded-md px-2 py-1 font-semibold transition ${
                          previewToken === t
                            ? "bg-emerald-500 text-[#04130D]"
                            : "text-zinc-400 hover:text-white"
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-3 flex items-baseline justify-between border-t border-white/[0.06] pt-3">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                    Locked Vault Amount
                  </span>
                  <div className="text-right">
                    <span className="font-mono text-xl font-bold tabular-nums text-emerald-400">
                      {previewToken === "USDC" ? "285.00 USDC" : "1.58 SOL"}
                    </span>
                    <p className="font-mono text-[11px] text-zinc-400 tabular-nums">
                      ~ $285.00 USD / ~ ₦441,750 NGN
                    </p>
                  </div>
                </div>
              </div>

              {/* Asymmetric Privacy + Handover PIN Preview */}
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-white/[0.07] bg-[#161A22] p-3.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-200">
                    <EyeOff className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Asymmetric Privacy</span>
                  </div>
                  <p className="mt-1.5 font-mono text-[11px] text-zinc-400">
                    Address Masked Until Funded
                  </p>
                </div>

                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.07] p-3.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
                    <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
                    <span>4-Digit Handover PIN</span>
                  </div>
                  <div className="mt-2 flex items-center gap-1.5 font-mono text-xs font-bold tabular-nums">
                    {["4", "8", "2", "9"].map((d, idx) => (
                      <span
                        key={idx}
                        className="flex h-7 w-7 items-center justify-center rounded-md border border-emerald-500/35 bg-[#090B0E] text-emerald-300"
                      >
                        {d}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              {/* Bottom Verification Strip */}
              <div className="mt-4 flex items-center justify-between border-t border-white/[0.07] pt-3.5 text-[11px] text-zinc-400">
                <span className="inline-flex items-center gap-1.5 font-medium text-zinc-300">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                  Solana Pay Reference Verified
                </span>
                <span className="font-mono text-[10px] text-emerald-400">
                  HTTP 409 Dispute Lock
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* 3-Step Architectural Process Bento */}
        <section aria-labelledby="how-it-works" className="mt-2">
          <div className="mb-6 flex items-center justify-between border-b border-white/[0.07] pb-3">
            <h2
              id="how-it-works"
              className="font-mono text-xs font-semibold uppercase tracking-[0.16em] text-zinc-400"
            >
              Escrow Settlement Architecture
            </h2>
            <span className="hidden font-mono text-xs text-zinc-500 sm:block">
              01 — 03
            </span>
          </div>

          <ol className="grid gap-4 sm:grid-cols-3 sm:gap-5">
            {steps.map(({ code, icon: Icon, title, text }) => (
              <li
                key={title}
                className="group relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#11141A] p-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_18px_40px_rgba(0,0,0,0.4)] transition hover:border-emerald-500/35 sm:p-7"
              >
                <div className="mb-5 flex items-center justify-between">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/[0.08] bg-[#161A22] text-emerald-400 transition group-hover:border-emerald-500/30">
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="rounded-md border border-white/[0.07] bg-[#161A22] px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-emerald-400">
                    {code}
                  </span>
                </div>
                <h3 className="text-base sm:text-lg font-semibold tracking-tight text-white">
                  {title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-zinc-400">
                  {text}
                </p>
              </li>
            ))}
          </ol>
        </section>

        {/* Recent Deals & Cross-Device Sync Component */}
        <RecentDeals onOpenSellerDashboard={() => setSellerDashOpen(true)} />

        {/* Vault Guarantee Footer */}
        <p className="mt-16 flex items-center justify-center gap-2 text-center text-xs text-zinc-500">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
          Funds stay tracked in the {VAULT_NAME} until doorstep delivery is
          confirmed.
        </p>
      </main>

      <CreateEscrowModal
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
          setSellerProfile(getSavedSellerProfile());
        }}
        network={activeNetwork}
        onNetworkChange={handleToggleNetwork}
      />
      <SellerDashboard
        open={sellerDashOpen}
        onClose={() => setSellerDashOpen(false)}
      />
    </div>
  );
}
