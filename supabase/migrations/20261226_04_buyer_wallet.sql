-- Store cryptographically proven buyer wallet address on escrow_orders
alter table escrow_orders
  add column if not exists buyer_wallet text;

create index if not exists idx_escrow_orders_buyer_wallet_open
  on escrow_orders (buyer_wallet, created_at)
  where buyer_wallet is not null;
