-- Arbivo non-custodial Solana escrow standalone schema.
-- Safe to run on a fresh Supabase database or re-run idempotently.

create extension if not exists pgcrypto;

-- 1. Sellers (passwordless vendor profiles; token stored only as SHA-256 hash)
create table if not exists sellers (
  id uuid primary key default gen_random_uuid(),
  seller_token_hash text unique not null,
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
  buyer_wallet text,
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
  released_at timestamptz,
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

create index if not exists idx_escrow_orders_buyer_wallet_open
  on escrow_orders (buyer_wallet, created_at)
  where buyer_wallet is not null;

create index if not exists idx_escrow_dispute_messages_order_id
  on escrow_dispute_messages (order_id, created_at);

-- 4b. Payout Attempt Tracking & Single Active Lock (service-role only)
create table if not exists payout_attempts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references escrow_orders (id) on delete cascade,
  attempt_number integer not null check (attempt_number > 0),
  status text not null check (status in ('started', 'succeeded', 'failed', 'unknown')),
  txid text,
  error_message text,
  acted_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_payout_attempts_order_attempt_num
  on payout_attempts (order_id, attempt_number);

create unique index if not exists idx_payout_attempts_one_started_per_order
  on payout_attempts (order_id)
  where status = 'started';

create index if not exists idx_payout_attempts_started_created
  on payout_attempts (created_at)
  where status = 'started';

-- 4c. Admin Payout Recovery Audit Log (service-role only)
create table if not exists payout_audit_logs (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references escrow_orders (id) on delete set null,
  acted_by text not null,
  action text not null,
  result text not null,
  txid text,
  details jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_payout_audit_logs_order_created
  on payout_audit_logs (order_id, created_at desc);

-- 6. Row Level Security (Service-role only; zero anon/public policies)
alter table sellers enable row level security;
alter table escrow_orders enable row level security;
alter table escrow_order_secrets enable row level security;
alter table escrow_dispute_messages enable row level security;
alter table payout_attempts enable row level security;
alter table payout_audit_logs enable row level security;

drop policy if exists "Sellers can read their profile by token" on sellers;
drop policy if exists "Anyone can read escrow orders" on escrow_orders;
drop policy if exists "Anyone can update escrow orders except release" on escrow_orders;
drop policy if exists "Anyone can read dispute messages" on escrow_dispute_messages;
drop policy if exists "Anyone can insert dispute messages" on escrow_dispute_messages;

revoke all on table sellers from anon, authenticated;
revoke all on table escrow_orders from anon, authenticated;
revoke all on table escrow_order_secrets from anon, authenticated;
revoke all on table escrow_dispute_messages from anon, authenticated;
revoke all on table payout_attempts from anon, authenticated;
revoke all on table payout_audit_logs from anon, authenticated;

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
