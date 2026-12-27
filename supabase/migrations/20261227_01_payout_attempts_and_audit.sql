-- Add payout attempt tracking, single-active-attempt lock, release timestamp,
-- and admin payout audit trail. Safe to run idempotently.

alter table escrow_orders
  add column if not exists released_at timestamptz;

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

-- Enforce at most one "started" payout attempt per order at any time.
create unique index if not exists idx_payout_attempts_one_started_per_order
  on payout_attempts (order_id)
  where status = 'started';

create index if not exists idx_payout_attempts_started_created
  on payout_attempts (created_at)
  where status = 'started';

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

alter table payout_attempts enable row level security;
alter table payout_audit_logs enable row level security;

revoke all on table payout_attempts from anon, authenticated;
revoke all on table payout_audit_logs from anon, authenticated;
