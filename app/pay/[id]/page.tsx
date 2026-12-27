import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { Home, PackageSearch, RefreshCw } from "lucide-react";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import type { EscrowOrder } from "@/lib/supabase";
import { normalizeTokenSymbol } from "@/lib/solana";
import { buyerCookieName, safeEqual } from "@/lib/server-auth";
import { PageShell } from "@/components/page-shell";
import { primaryButtonClass, secondaryButtonClass } from "@/lib/ui";
import { PayClient } from "./pay-client";

interface PageProps {
  params: Promise<{ id: string }>;
}

async function getOrder(id: string): Promise<EscrowOrder | null> {
  if (!id || typeof id !== "string") return null;
  const cleanId = id.trim();

  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      cleanId
    );
  if (!isUuid) return null;

  try {
    const client = getSupabaseAdmin();

    const { data, error } = await client
      .from("escrow_orders")
      .select(
        "id, item_title, amount, delivery_fee, seller_name, seller_id, vendor_address, seller_wallet_address, escrow_vault_address, network, token_symbol, reference_pubkey, status, created_at"
      )
      .eq("id", cleanId)
      .maybeSingle();

    if (error || !data) {
      if (error) {
        console.warn("[PayPage:Server] Supabase query error:", error.message);
      }
      return null;
    }

    // Strip txids and personal data before passing checkout props to the unauthenticated /pay page
    return {
      ...data,
      delivery_notes: null,
      seller_phone: "",
      buyer_wallet: null,
      buyer_address: null,
      buyer_name: null,
      buyer_phone: null,
      fund_txid: null,
      deposit_txid: null,
      release_txid: null,
      paid_at: null,
      funded_at: null,
      confirmations: 0,
    } as EscrowOrder;
  } catch (err) {
    console.error("[PayPage:Server] Failed to fetch order:", err);
    return null;
  }
}

async function getClaimStatus(id: string): Promise<{
  isClaimed: boolean;
  hasBuyerCookie: boolean;
}> {
  const cleanId = id?.trim();
  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      cleanId ?? ""
    );
  if (!isUuid) {
    return { isClaimed: false, hasBuyerCookie: false };
  }

  try {
    const [admin, cookieStore] = await Promise.all([
      Promise.resolve(getSupabaseAdmin()),
      cookies(),
    ]);
    const { data: secretRow } = await admin
      .from("escrow_order_secrets")
      .select("buyer_secret_key")
      .eq("order_id", cleanId)
      .maybeSingle();

    const storedKey = secretRow?.buyer_secret_key ?? null;
    if (!storedKey) {
      return { isClaimed: false, hasBuyerCookie: false };
    }

    const cookieKey = cookieStore.get(buyerCookieName(cleanId))?.value?.trim();
    const hasBuyerCookie = Boolean(cookieKey && safeEqual(cookieKey, storedKey));
    return { isClaimed: true, hasBuyerCookie };
  } catch {
    return { isClaimed: false, hasBuyerCookie: false };
  }
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  try {
    const { id } = await params;
    const order = await getOrder(id);
    if (order) {
      const tokenSymbol = normalizeTokenSymbol(order.token_symbol);
      return {
        title: `Pay for ${order.item_title} | Arbivo Solana Escrow`,
        description: `Secure Solana escrow payment for ${order.item_title} (${order.amount} ${tokenSymbol}). Sold by ${order.seller_name} via Arbivo.`,
      };
    }
  } catch {
    // Fallback to default
  }
  return {
    title: "Protected Escrow Checkout | Arbivo",
    description: "Private P2P Solana escrow payment checkout on Arbivo.",
  };
}

export default async function PayPage({ params }: PageProps) {
  let id = "";
  try {
    const resolved = await params;
    id = resolved?.id ?? "";
  } catch (err) {
    console.warn("[PayPage:Server] Error resolving params:", err);
    id = "";
  }

  let order: EscrowOrder | null = null;
  try {
    order = await getOrder(id);
  } catch (err) {
    console.error("[PayPage:Server] Unhandled getOrder error:", err);
    order = null;
  }

  if (!order) {
    return (
      <PageShell role="buyer">
        <div className="mx-auto max-w-md text-center py-12 px-4">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#11141A] text-zinc-400">
            <PackageSearch className="h-8 w-8 text-emerald-400" />
          </div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            Escrow Order Not Found or Unavailable
          </h2>
          <p className="mt-2.5 text-xs sm:text-sm text-zinc-400 leading-relaxed">
            This payment link may have expired, contains an invalid reference,
            or the escrow was already fulfilled.
          </p>
          <div className="mt-6 flex flex-col sm:flex-row items-center justify-center gap-3">
            <a
              href={`/pay/${encodeURIComponent(id)}`}
              className={`${primaryButtonClass} w-full sm:w-auto px-6 py-3 text-xs`}
            >
              <RefreshCw className="h-4 w-4" />
              <span>Retry</span>
            </a>
            <Link
              href="/"
              className={`${secondaryButtonClass} w-full sm:w-auto px-6 py-3 text-xs`}
            >
              <Home className="h-4 w-4" />
              <span>Arbivo Home</span>
            </Link>
          </div>
        </div>
      </PageShell>
    );
  }

  const claimStatus = await getClaimStatus(id);

  return (
    <PayClient
      initialOrder={order}
      initialClaimed={claimStatus.isClaimed}
      initialHasBuyerCookie={claimStatus.hasBuyerCookie}
    />
  );
}
