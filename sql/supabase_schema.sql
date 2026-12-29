-- Опциональная схема для постоянного хранения заказов в Supabase (PostgreSQL)
-- Применяется в Supabase SQL Editor, если бот крутится на Render Free Plan без Persistent Disk.

create table if not exists public.tracker_orders (
  id bigserial primary key,
  item text not null,
  markup integer not null default 0,
  client text not null,
  ttn text not null default '',
  status text not null default 'sent' check (status in ('sent', 'received', 'refused')),
  note text not null default '',
  created_by bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_tracker_orders_status on public.tracker_orders(status);
create index if not exists idx_tracker_orders_created_at on public.tracker_orders(created_at desc);

create table if not exists public.tracker_settings (
  key text primary key,
  value text not null
);

alter table public.tracker_orders enable row level security;
alter table public.tracker_settings enable row level security;
revoke all on public.tracker_orders from public, anon, authenticated;
revoke all on public.tracker_settings from public, anon, authenticated;
