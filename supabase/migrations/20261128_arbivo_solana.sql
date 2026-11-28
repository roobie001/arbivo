-- Migration: Arbivo Solana (USDC / SOL) escrow columns, constraints, anti-replay index, and Realtime
-- Idempotent migration safe to run multiple times.

alter table escrow_orders
  add column if not exists network text not null default 'devnet';

alter table escrow_orders
  add column if not exists token_symbol text not null default 'USDC';

alter table escrow_orders
  add column if not exists reference_pubkey text;

alter table escrow_orders
  add column if not exists deposit_txid text;

alter table escrow_orders
  add column if not exists funded_at timestamptz;

alter table escrow_orders
  add column if not exists confirmations integer not null default 0;

alter table escrow_orders
  add column if not exists buyer_address text;

alter table escrow_orders
  add column if not exists seller_wallet_address text;

-- Ensure buyer_address is explicitly nullable for digital goods & public meetups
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

-- Ensure network constraint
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
end $$;

-- Ensure token_symbol constraint
do $$
begin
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

-- Sync existing rows safely
update escrow_orders
  set deposit_txid = fund_txid
  where deposit_txid is null and fund_txid is not null;

update escrow_orders
  set funded_at = paid_at
  where funded_at is null and paid_at is not null;

update escrow_orders
  set seller_wallet_address = vendor_address
  where seller_wallet_address is null and vendor_address is not null;

-- Anti-replay unique index on deposit_txid
create unique index if not exists idx_escrow_orders_deposit_txid
  on escrow_orders (deposit_txid)
  where deposit_txid is not null;

-- Lookup index on Solana Pay reference_pubkey
create index if not exists idx_escrow_orders_reference_pubkey
  on escrow_orders (reference_pubkey)
  where reference_pubkey is not null;

-- Ensure escrow_orders remains enabled in supabase_realtime publication
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and tablename = 'escrow_orders'
    ) then
      alter publication supabase_realtime add table escrow_orders;
    end if;
  end if;
end $$;
