"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ArrowRight,
  Check,
  Coins,
  Copy,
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
  type SellerProfile,
} from "@/lib/storage";
import { BrandLockup } from "@/components/BrandLogo";
import { CreateEscrowModal } from "@/components/create-escrow-modal";
import { RecentDeals } from "@/components/RecentDeals";
import { SellerDashboard } from "@/components/SellerDashboard";

const steps = [
  {
    icon: LockKeyhole,
    title: "Lock & Share",
    text: "Buyer locks USDC or SOL in the Arbivo vault via Solana Pay QR or wallet deep link.",
  },
  {
    icon: Truck,
    title: "Ship with Rider",
    text: "Seller fulfills and tracks dispatch while funds stay locked and verifiable on-chain.",
  },
  {
    icon: ShieldCheck,
    title: "Verify & Settle",
    text: "Buyer verifies delivery with a deterministic 4-digit PIN and releases funds to seller.",
  },
];

function Badge({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-slate-800/90 bg-slate-900/70 px-4 py-2 text-xs font-medium text-slate-300 shadow-sm">
      {icon}
      {children}
    </span>
  );
}

export default function Home() {
  const [modalOpen, setModalOpen] = useState(false);
  const [sellerDashOpen, setSellerDashOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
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

  // Close mobile drawer when resizing to desktop
  useEffect(() => {
    const mql = window.matchMedia("(min-width: 640px)");
    function handleResize(e: MediaQueryListEvent) {
      if (e.matches) setMobileMenuOpen(false);
    }
    mql.addEventListener("change", handleResize);
    return () => mql.removeEventListener("change", handleResize);
  }, []);

  // Close mobile drawer on Escape key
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
    const url = `${window.location.origin}/?sellerToken=${encodeURIComponent(
      sellerProfile.seller_secret_token
    )}`;
    await navigator.clipboard.writeText(url);
    setCopiedSync(true);
    window.setTimeout(() => setCopiedSync(false), 2000);
  }

  return (
    <div className="flex min-h-screen flex-1 flex-col bg-[#030712] text-slate-100 overflow-x-hidden w-full">
      {/* Top Navbar */}
      <header className="mx-auto w-full max-w-5xl border-b border-slate-800/80 px-4 pt-3 pb-3 sm:px-6 sm:pt-5 sm:pb-4">
        <div className="flex items-center justify-between gap-3">
          <BrandLockup href="/" subtitle="Solana Escrow" />

          {/* Desktop Controls (sm: and up) */}
          <div className="hidden sm:flex shrink-0 items-center gap-3">
            {/* Solana Devnet vs Mainnet Switcher */}
            <div className="flex shrink-0 rounded-full border border-slate-800 bg-[#0F172A] p-1 text-xs font-semibold shadow-inner">
              <button
                type="button"
                onClick={() => handleToggleNetwork("devnet")}
                className={`rounded-full px-3 py-1 text-xs transition ${activeNetwork === "devnet"
                  ? "bg-amber-500 text-[#030712] font-bold shadow"
                  : "text-slate-400 hover:text-slate-200"
                  }`}
                title="Switch to Solana Devnet"
              >
                Solana Devnet
              </button>
              <button
                type="button"
                onClick={() => handleToggleNetwork("mainnet-beta")}
                className={`rounded-full px-3 py-1 text-xs transition ${activeNetwork === "mainnet-beta"
                  ? "bg-amber-500 text-[#030712] font-bold shadow"
                  : "text-slate-400 hover:text-slate-200"
                  }`}
                title="Switch to Solana Mainnet"
              >
                Solana Mainnet
              </button>
            </div>

            <button
              type="button"
              onClick={() => setSellerDashOpen(true)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-700/80 bg-slate-900/90 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800 hover:text-white shrink-0"
            >
              <LayoutDashboard className="h-4 w-4 text-amber-500" />
              <span>Seller Dashboard</span>
            </button>
          </div>

          {/* Mobile Hamburger Button (< 640px) */}
          <button
            type="button"
            onClick={() => setMobileMenuOpen((open) => !open)}
            aria-expanded={mobileMenuOpen}
            aria-label="Toggle navigation menu"
            className="flex sm:hidden min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-800 bg-[#0F172A] p-2 text-slate-300 transition-colors hover:bg-slate-800 hover:text-white active:scale-95 shrink-0"
          >
            {mobileMenuOpen ? (
              <X className="h-5 w-5" />
            ) : (
              <Menu className="h-5 w-5" />
            )}
          </button>
        </div>

        {/* Collapsible Mobile Menu Drawer (< 640px) */}
        {mobileMenuOpen && (
          <div className="mt-3 block sm:hidden rounded-2xl border border-slate-800/90 bg-[#0F172A]/95 p-4 shadow-2xl backdrop-blur-md transition-all">
            <div className="space-y-4">
              <div>
                <span className="block mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Solana Cluster
                </span>
                <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800 bg-[#030712] p-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      handleToggleNetwork("devnet");
                      setMobileMenuOpen(false);
                    }}
                    className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition ${activeNetwork === "devnet"
                      ? "bg-amber-500 text-slate-950 font-bold shadow-sm"
                      : "text-slate-400 hover:text-white"
                      }`}
                  >
                    Solana Devnet
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      handleToggleNetwork("mainnet-beta");
                      setMobileMenuOpen(false);
                    }}
                    className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition ${activeNetwork === "mainnet-beta"
                      ? "bg-amber-500 text-slate-950 font-bold shadow-sm"
                      : "text-slate-400 hover:text-white"
                      }`}
                  >
                    Solana Mainnet
                  </button>
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-800/80">
                <button
                  type="button"
                  onClick={() => {
                    setSellerDashOpen(true);
                    setMobileMenuOpen(false);
                  }}
                  className="flex w-full min-h-[44px] items-center gap-3 rounded-xl border border-slate-700/80 bg-slate-900/90 px-4 py-3 text-xs font-semibold text-slate-200 transition hover:bg-slate-800 hover:text-white"
                >
                  <LayoutDashboard className="h-4 w-4 text-amber-500" />
                  <span>Seller Dashboard &amp; Ledger</span>
                </button>

                <a
                  href="#recent-deals-heading"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex w-full min-h-[44px] items-center gap-3 rounded-xl border border-slate-800 bg-[#030712] px-4 py-3 text-xs font-semibold text-slate-300 transition hover:bg-slate-800 hover:text-white"
                >
                  <Coins className="h-4 w-4 text-amber-500" />
                  <span>Recent Escrow Deals</span>
                </a>

                <button
                  type="button"
                  onClick={() => {
                    setModalOpen(true);
                    setMobileMenuOpen(false);
                  }}
                  className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-3 text-xs font-semibold text-slate-950 shadow-md transition hover:bg-amber-400"
                >
                  Create Escrow Link
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Main Content Area */}
      <main className="relative mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 pb-20 sm:px-6 overflow-x-hidden">
        {/* Hero Section */}
        <section className="mx-auto flex w-full max-w-3xl flex-col items-center px-2 pb-12 pt-10 text-center sm:px-0 sm:pb-20 sm:pt-20">
          <p className="mb-4 text-xs font-semibold uppercase tracking-[0.2em] text-amber-500">
            Private P2P Escrow on Solana
          </p>
          <h1 className="text-3xl font-bold leading-[1.14] tracking-tight text-white sm:text-5xl md:text-6xl">
            Trade with confidence. <br className="hidden sm:inline" />
            Settle instantly on Solana.
          </h1>
          <p className="mt-5 sm:mt-6 max-w-2xl px-2 text-base leading-relaxed text-slate-300 sm:px-0 sm:text-lg">
            Create an Arbivo escrow link for WhatsApp or Instagram sales. Buyer
            USDC or SOL deposits are verified on-chain while delivery details
            stay masked until funded.
          </p>

          <div className="mt-7 sm:mt-8 flex flex-wrap justify-center gap-2 sm:gap-3">
            <Badge icon={<Zap className="h-4 w-4 text-amber-500" />}>
              Solana Pay QR
            </Badge>
            <Badge icon={<ShieldCheck className="h-4 w-4 text-emerald-400" />}>
              On-Chain Verification
            </Badge>
            <Badge icon={<Coins className="h-4 w-4 text-amber-500" />}>
              USDC &amp; SOL
            </Badge>
          </div>

          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="group mt-8 sm:mt-10 inline-flex min-h-[50px] sm:min-h-[52px] w-full sm:w-auto max-w-xs items-center justify-center gap-2.5 rounded-xl bg-amber-500 px-8 text-base font-semibold text-[#030712] shadow-xl shadow-amber-500/10 transition hover:bg-amber-400 active:scale-[0.99]"
          >
            Create Escrow Link
            <ArrowRight className="h-4 w-4 transition group-hover:translate-x-1" />
          </button>
          <p className="mt-3 text-xs text-slate-400">
            No account required. Instant seller profile setup.
          </p>

          {/* Saved Seller Profile Card (Edit / Sync) */}
          {mounted && sellerProfile && (
            <div className="mt-8 w-full max-w-md rounded-2xl border border-slate-800/90 bg-[#0F172A]/90 p-4 text-left shadow-lg">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Saved Seller Profile
                  </span>
                  <p className="truncate text-sm font-bold text-white">
                    {sellerProfile.store_name}
                  </p>
                  <p className="font-mono text-xs text-slate-400">
                    {shortSolanaAddress(sellerProfile.payout_address)}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setModalOpen(true)}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800 hover:text-white"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </button>
                  {sellerProfile.seller_secret_token && (
                    <button
                      type="button"
                      onClick={() => void copySyncLink()}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-400 hover:bg-amber-500/20"
                    >
                      {copiedSync ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copiedSync ? "Synced!" : "Sync"}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* How It Works Section */}
        <section aria-labelledby="how-it-works" className="mt-4">
          <div className="mb-6 flex items-center justify-between">
            <h2
              id="how-it-works"
              className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-400"
            >
              A Clear Path from Payment to Payout
            </h2>
            <span className="hidden font-mono text-xs text-slate-500 sm:block">
              01 — 03
            </span>
          </div>

          <ol className="grid gap-4 sm:grid-cols-3 sm:gap-5">
            {steps.map(({ icon: Icon, title, text }, index) => (
              <li
                key={title}
                className="rounded-2xl border border-slate-800/80 bg-[#0F172A]/90 p-6 shadow-lg shadow-black/20 sm:p-7"
              >
                <div className="mb-5 flex items-center justify-between">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-800 bg-[#030712] text-amber-500 shadow-sm">
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="font-mono text-xs font-semibold text-amber-500">
                    0{index + 1}
                  </span>
                </div>
                <h3 className="text-base sm:text-lg font-semibold tracking-tight text-white">
                  {title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-300">
                  {text}
                </p>
              </li>
            ))}
          </ol>
        </section>

        {/* Recent Deals & Cross-Device Sync Component */}
        <RecentDeals onOpenSellerDashboard={() => setSellerDashOpen(true)} />

        {/* Vault Guarantee Footer Note */}
        <p className="mt-16 flex items-center justify-center gap-2 text-center text-xs text-slate-400">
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
