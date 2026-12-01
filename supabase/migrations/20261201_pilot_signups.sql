-- Заявки в пілот з лендингу app/shi/ (курс «Спілкування з ШІ»). CoLaba Production
-- Застосовано 01.12.2026 після «так» Романа.
-- Тут ОСОБИСТІ ДАНІ (контакт, необов'язкове ім'я). Тому:
--   браузер (anon) — лише додає заявку правильної форми і лише за згоди (consent = true);
--   читати/змінювати/видаляти — ніхто, крім власника в панелі Supabase.
-- Видалення на прохання людини — вручну власником (Table Editor → рядок → Delete).

create table if not exists public.pilot_signups (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  contact text not null check (char_length(btrim(contact)) between 3 and 120),
  name text check (name is null or char_length(name) <= 60),
  goal text check (goal is null or goal in ('work', 'study', 'life', 'business', 'other')),
  price text check (price is null or price in ('0', 'lt100', '100_250', '250_500', 'gt500')),
  consent boolean not null check (consent),
  source text check (source is null or char_length(source) <= 60),
  device_id text check (device_id is null or char_length(device_id) <= 64)
);

alter table public.pilot_signups enable row level security;
revoke all on table public.pilot_signups from anon, authenticated;
grant insert (contact, name, goal, price, consent, source, device_id) on table public.pilot_signups to anon;

drop policy if exists pilot_signups_insert_anon on public.pilot_signups;
create policy pilot_signups_insert_anon on public.pilot_signups
  for insert to anon
  with check (consent and contact is not null);
