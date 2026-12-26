-- Remove all anon UPDATE and public SELECT policies on escrow_orders, sellers,
-- and escrow_dispute_messages so all database access flows exclusively through
-- authenticated Next.js API routes using the Supabase service_role key.

alter table sellers enable row level security;
alter table escrow_orders enable row level security;
alter table escrow_order_secrets enable row level security;
alter table escrow_dispute_messages enable row level security;

drop policy if exists "Sellers can read their profile by token" on sellers;
drop policy if exists "Anyone can read escrow orders" on escrow_orders;
drop policy if exists "Anyone can update escrow orders except release" on escrow_orders;
drop policy if exists "Anyone can read dispute messages" on escrow_dispute_messages;
drop policy if exists "Anyone can insert dispute messages" on escrow_dispute_messages;

-- Revoke direct table privileges from anon/authenticated roles (service_role bypasses RLS)
revoke all on table sellers from anon, authenticated;
revoke all on table escrow_orders from anon, authenticated;
revoke all on table escrow_order_secrets from anon, authenticated;
revoke all on table escrow_dispute_messages from anon, authenticated;
