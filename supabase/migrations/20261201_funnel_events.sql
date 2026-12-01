-- Події воронки Vmiko (app/js/product.js). CoLaba Production
-- Застосовано 01.12.2026 після «так» Романа (Supabase MCP, міграція funnel_events); тоді ж FUNNEL_ENABLED = true.
--
-- Що зберігається: анонімний id пристрою, назва події, трек, id дня або модуля, дні від першого відкриття,
-- час на пристрої і час сервера. Жодних імен, пошти, IP чи тексту відповідей.
-- Хто що може:
--   браузер (роль anon, публічний ключ) — ЛИШЕ додавати рядки, і лише правильної форми (check-обмеження);
--   читати, змінювати, видаляти — ніхто, крім власника в панелі Supabase / service_role.

create table if not exists public.funnel_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  client_at timestamptz,
  device_id text not null check (char_length(device_id) between 6 and 64),
  event text not null check (event in ('app_open', 'day1_start', 'day1_done', 'return_next_day', 'module_done')),
  track text check (track is null or track in ('sql', 'ai')),
  ref text check (ref is null or char_length(ref) <= 32),
  days_since int check (days_since is null or days_since between 0 and 3650)
);

create index if not exists funnel_events_event_created on public.funnel_events (event, created_at);
create index if not exists funnel_events_device on public.funnel_events (device_id);

alter table public.funnel_events enable row level security;

revoke all on table public.funnel_events from anon, authenticated;
grant insert (client_at, device_id, event, track, ref, days_since) on table public.funnel_events to anon;

drop policy if exists funnel_events_insert_anon on public.funnel_events;
create policy funnel_events_insert_anon on public.funnel_events
  for insert to anon
  with check (device_id is not null and event is not null); -- решту форми рядка перевіряють check-обмеження таблиці

-- Зручне зведення для власника (читається лише з панелі Supabase): унікальні пристрої на кожному кроці.
create or replace view public.funnel_summary with (security_invoker = true) as
select event, track, count(distinct device_id) as devices, min(created_at) as first_at, max(created_at) as last_at
from public.funnel_events
group by event, track;
revoke all on public.funnel_summary from anon, authenticated;
