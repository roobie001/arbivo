import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let cachedClient: SupabaseClient | null = null;

function resolveSupabaseClient(): SupabaseClient {
  if (cachedClient) return cachedClient;

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const supabaseKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();

  if (!supabaseUrl || !supabaseKey) {
    throw new Error(
      "Missing Supabase env vars: set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) in .env.local"
    );
  }

  cachedClient = createClient(supabaseUrl, supabaseKey);
  return cachedClient;
}

/**
 * Lazy proxy around the Supabase browser client so static build/prerendering
 * does not throw at module import time if public env vars are injected at runtime.
 */
export const supabase: SupabaseClient = new Proxy({} as SupabaseClient, {
  get(_target, prop) {
    const client = resolveSupabaseClient();
    const value = Reflect.get(client, prop, client);
    return typeof value === "function" ? value.bind(client) : value;
  },
});

export type Seller = {
  id: string;
  seller_secret_token?: string;
  store_name: string;
  social_handle: string | null;
  payout_address: string;
  created_at: string;
  updated_at: string;
};

export type EscrowStatus =
  | "PENDING_PAYMENT"
  | "HELD_IN_ESCROW"
  | "DISPATCHED"
  | "FUNDS_RELEASED"
  | "DISPUTED";

// Escrow state is verified by the backend against Solana RPC (Devnet / Mainnet).
// The browser stores only public order metadata and transaction signatures.
export type EscrowOrder = {
  id: string;
  item_title: string;
  amount: number;
  delivery_fee: number;
  delivery_notes: string | null;
  seller_name: string;
  seller_phone: string;
  seller_id: string | null;
  vendor_address: string;
  seller_wallet_address?: string | null;
  escrow_vault_address: string;
  network?: "devnet" | "mainnet-beta";
  token_symbol?: "USDC" | "SOL";
  reference_pubkey?: string | null;
  buyer_wallet?: string | null;
  buyer_address: string | null;
  buyer_name: string | null;
  buyer_phone: string | null;
  fund_txid: string | null;
  deposit_txid?: string | null;
  release_txid: string | null;
  paid_at?: string | null;
  funded_at?: string | null;
  confirmations?: number | null;
  status: EscrowStatus;
  created_at: string;
};
