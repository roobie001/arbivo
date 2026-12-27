-- PLANNED LATER MIGRATION (Run only AFTER deploying code that reads/writes seller_token_hash
-- and verifying 20261226_03_seller_token_hash.sql backfill completed on all rows).

create extension if not exists pgcrypto;

update sellers
set seller_token_hash = encode(digest(seller_secret_token, 'sha256'), 'hex')
where seller_token_hash is null
  and seller_secret_token is not null;

alter table sellers
  alter column seller_token_hash set not null;

alter table sellers
  drop column if exists seller_secret_token;
