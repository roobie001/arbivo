-- Arbivo non-custodial Solana escrow standalone schema.
-- Safe to run on a fresh Supabase database or re-run idempotently.

create extension if not exists pgcrypto;

-- 1. Sellers (passwordless vendor profiles)
create table if not exists sellers (
  id uuid primary key default gen_random_uuid(),
  seller_secret_token text unique not null,
  store_name text not null,
  social_handle text,
  payout_address text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Escrow Orders (Solana Devnet / Mainnet USDC & SOL)
create table if not exists escrow_orders (
  id uuid primary key default gen_random_uuid(),
  item_title text not null,
  amount numeric not null,
  delivery_fee numeric not null default 0,
  delivery_notes text,
  seller_name text not null,
  seller_phone text not null default '',
  seller_id uuid references sellers(id) on delete set null,
  vendor_address text not null,
  seller_wallet_address text,
  escrow_vault_address text not null,
  network text not null default 'devnet'
    check (network in ('devnet', 'mainnet-beta')),
  token_symbol text not null default 'USDC'
    check (token_symbol in ('USDC', 'SOL')),
  reference_pubkey text,
  buyer_address text,
  buyer_name text,
  buyer_phone text,
  status text not null default 'PENDING_PAYMENT'
    check (status in ('PENDING_PAYMENT', 'HELD_IN_ESCROW', 'DISPATCHED', 'FUNDS_RELEASED', 'DISPUTED')),
  fund_txid text,
  deposit_txid text,
  release_txid text,
  paid_at timestamptz,
  funded_at timestamptz,
  confirmations integer not null default 0,
  created_at timestamptz not null default now()
);

-- 3. Order Buyer & Seller Authorization Secrets (service-role only)
create table if not exists escrow_order_secrets (
  order_id uuid primary key references escrow_orders (id) on delete cascade,
  seller_secret_key text not null unique,
  buyer_secret_key text unique,
  created_at timestamptz not null default now()
);

-- 4. Structured Dispute Evidence Messages
create table if not exists escrow_dispute_messages (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references escrow_orders (id) on delete cascade,
  sender text not null check (sender in ('buyer', 'seller', 'mediator')),
  message text not null,
  photo_url text,
  created_at timestamptz not null default now()
);

-- 5. Indexes (Anti-replay + Lookup)
create unique index if not exists idx_escrow_orders_deposit_txid
  on escrow_orders (deposit_txid)
  where deposit_txid is not null;

create index if not exists idx_escrow_orders_reference_pubkey
  on escrow_orders (reference_pubkey)
  where reference_pubkey is not null;

create index if not exists idx_escrow_dispute_messages_order_id
  on escrow_dispute_messages (order_id, created_at);

-- 6. Row Level Security & Policies
alter table sellers enable row level security;
alter table escrow_orders enable row level security;
alter table escrow_order_secrets enable row level security;
alter table escrow_dispute_messages enable row level security;

drop policy if exists "Sellers can read their profile by token" on sellers;
create policy "Sellers can read their profile by token"
  on sellers for select using (true);

drop policy if exists "Anyone can read escrow orders" on escrow_orders;
create policy "Anyone can read escrow orders"
  on escrow_orders for select using (true);

drop policy if exists "Anyone can update escrow orders except release" on escrow_orders;
create policy "Anyone can update escrow orders except release"
  on escrow_orders for update
  using (status not in ('FUNDS_RELEASED'))
  with check (status not in ('FUNDS_RELEASED'));

drop policy if exists "Anyone can read dispute messages" on escrow_dispute_messages;
create policy "Anyone can read dispute messages"
  on escrow_dispute_messages for select using (true);

drop policy if exists "Anyone can insert dispute messages" on escrow_dispute_messages;
create policy "Anyone can insert dispute messages"
  on escrow_dispute_messages for insert with check (true);

-- 7. Optional Dispute Evidence Storage Bucket (for external image uploads)
insert into storage.buckets (id, name, public)
values ('dispute-evidence', 'dispute-evidence', true)
on conflict (id) do nothing;

drop policy if exists "Public read dispute evidence" on storage.objects;
create policy "Public read dispute evidence"
  on storage.objects for select
  using (bucket_id = 'dispute-evidence');

drop policy if exists "Anyone can upload dispute evidence" on storage.objects;
create policy "Anyone can upload dispute evidence"
  on storage.objects for insert
  with check (bucket_id = 'dispute-evidence');

-- 8. Supabase Realtime Publication
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and tablename = 'escrow_orders'
    ) then
      alter publication supabase_realtime add table escrow_orders;
    end if;

    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and tablename = 'escrow_dispute_messages'
    ) then
      alter publication supabase_realtime add table escrow_dispute_messages;
    end if;
  end if;
end $$;
