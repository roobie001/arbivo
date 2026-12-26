-- Store only SHA-256 hashed seller tokens (seller_token_hash).
-- Backfills hashes from existing plaintext seller_secret_token rows safely.

create extension if not exists pgcrypto;

alter table sellers
  add column if not exists seller_token_hash text;

update sellers
set seller_token_hash = encode(digest(seller_secret_token, 'sha256'), 'hex')
where seller_token_hash is null
  and seller_secret_token is not null;

create unique index if not exists idx_sellers_seller_token_hash
  on sellers (seller_token_hash)
  where seller_token_hash is not null;

-- Allow new rows to be created without storing plaintext seller_secret_token
do $$
begin
  alter table sellers alter column seller_secret_token drop not null;
exception
  when others then null;
end $$;
