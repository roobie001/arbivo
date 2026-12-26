-- Add per-order buyer authorization secret column to escrow_order_secrets
alter table escrow_order_secrets
  add column if not exists buyer_secret_key text;

create unique index if not exists idx_escrow_order_secrets_buyer_key
  on escrow_order_secrets (buyer_secret_key)
  where buyer_secret_key is not null;
