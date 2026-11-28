-- Catch-up Idempotent Migration: Sync all Arbivo tables, columns, indexes, RLS, and Realtime
-- Safe to paste and run directly in the Supabase SQL Editor on an existing database.

create extension if not exists pgcrypto;

-- 1. Ensure sellers table exists (referenced by /api/seller, /api/orders, /api/orders/[id]/verify-seller)
create table if not exists sellers (
  id uuid primary key default gen_random_uuid(),
  seller_secret_token text unique not null,
  store_name text not null,
  social_handle text,
  payout_address text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table sellers add column if not exists seller_secret_token text;
alter table sellers add column if not exists store_name text;
alter table sellers add column if not exists social_handle text;
alter table sellers add column if not exists payout_address text;
alter table sellers add column if not exists created_at timestamptz not null default now();
alter table sellers add column if not exists updated_at timestamptz not null default now();

-- 2. Ensure escrow_orders base table and all Arbivo Solana columns exist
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

alter table escrow_orders add column if not exists item_title text;
alter table escrow_orders add column if not exists amount numeric;
alter table escrow_orders add column if not exists delivery_fee numeric not null default 0;
alter table escrow_orders add column if not exists delivery_notes text;
alter table escrow_orders add column if not exists seller_name text;
alter table escrow_orders add column if not exists seller_phone text default '';
alter table escrow_orders add column if not exists seller_id uuid references sellers(id) on delete set null;
alter table escrow_orders add column if not exists vendor_address text;
alter table escrow_orders add column if not exists seller_wallet_address text;
alter table escrow_orders add column if not exists escrow_vault_address text;
alter table escrow_orders add column if not exists network text not null default 'devnet';
alter table escrow_orders add column if not exists token_symbol text not null default 'USDC';
alter table escrow_orders add column if not exists reference_pubkey text;
alter table escrow_orders add column if not exists buyer_address text;
alter table escrow_orders add column if not exists buyer_name text;
alter table escrow_orders add column if not exists buyer_phone text;
alter table escrow_orders add column if not exists status text not null default 'PENDING_PAYMENT';
alter table escrow_orders add column if not exists fund_txid text;
alter table escrow_orders add column if not exists deposit_txid text;
alter table escrow_orders add column if not exists release_txid text;
alter table escrow_orders add column if not exists paid_at timestamptz;
alter table escrow_orders add column if not exists funded_at timestamptz;
alter table escrow_orders add column if not exists confirmations integer not null default 0;
alter table escrow_orders add column if not exists created_at timestamptz not null default now();

-- Ensure buyer_address is explicitly nullable (optional for digital goods & public meetups)
do $$
begin
  alter table escrow_orders alter column buyer_address drop not null;
exception
  when others then null;
end $$;

-- Ensure confirmations is non-null with default 0
update escrow_orders set confirmations = 0 where confirmations is null;
do $$
begin
  alter table escrow_orders alter column confirmations set default 0;
  alter table escrow_orders alter column confirmations set not null;
exception
  when others then null;
end $$;

-- Ensure check constraints on escrow_orders
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'escrow_orders_network_check'
      and conrelid = 'escrow_orders'::regclass
  ) then
    alter table escrow_orders
      add constraint escrow_orders_network_check
      check (network in ('devnet', 'mainnet-beta'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'escrow_orders_token_symbol_check'
      and conrelid = 'escrow_orders'::regclass
  ) then
    alter table escrow_orders
      add constraint escrow_orders_token_symbol_check
      check (token_symbol in ('USDC', 'SOL'));
  end if;
end $$;

-- Backfill synced columns from legacy rows if present
update escrow_orders
  set deposit_txid = fund_txid
  where deposit_txid is null and fund_txid is not null;

update escrow_orders
  set funded_at = paid_at
  where funded_at is null and paid_at is not null;

update escrow_orders
  set seller_wallet_address = vendor_address
  where seller_wallet_address is null and vendor_address is not null;

-- 3. Ensure escrow_order_secrets table and columns exist
create table if not exists escrow_order_secrets (
  order_id uuid primary key references escrow_orders (id) on delete cascade,
  seller_secret_key text not null unique,
  created_at timestamptz not null default now()
);

alter table escrow_order_secrets add column if not exists seller_secret_key text;
alter table escrow_order_secrets add column if not exists created_at timestamptz not null default now();

-- 4. Ensure escrow_dispute_messages table and columns exist
create table if not exists escrow_dispute_messages (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references escrow_orders (id) on delete cascade,
  sender text not null check (sender in ('buyer', 'seller', 'mediator')),
  message text not null,
  photo_url text,
  created_at timestamptz not null default now()
);

alter table escrow_dispute_messages add column if not exists order_id uuid references escrow_orders (id) on delete cascade;
alter table escrow_dispute_messages add column if not exists sender text;
alter table escrow_dispute_messages add column if not exists message text;
alter table escrow_dispute_messages add column if not exists photo_url text;
alter table escrow_dispute_messages add column if not exists created_at timestamptz not null default now();

-- 5. Indexes (anti-replay unique deposit_txid + lookup indexes)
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

-- 7. Supabase Realtime Publication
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
