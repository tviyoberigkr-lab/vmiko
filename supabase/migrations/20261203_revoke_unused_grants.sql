-- Безпека (перевірка 03.12.2026). CoLaba Production
-- Застосовано 03.12.2026 після «так» Романа (Supabase MCP, міграція revoke_unused_grants).
--
-- 1) Таблиці лічильників наставника (mentor_usage, mentor_ip_burst, mentor_usage_archive) читає й пише
--    лише service_role через функції mentor_*. Але в живій базі роль anon (будь-хто з публічним ключем)
--    і authenticated досі мали типові права Supabase REFERENCES, TRIGGER, TRUNCATE. RLS на TRUNCATE не
--    діє. Через REST API TRUNCATE зараз не викликати, тож дірки немає — але й причини тримати ці права
--    немає: якщо колись з'явиться інший шлях до бази, ними можна було б стерти облік бюджету.
-- 2) rls_auto_enable() — службова функція Supabase для тригера ensure_rls (сама вмикає RLS на нових
--    таблицях). Порадник безпеки Supabase позначає, що anon/authenticated можуть її виконувати.
--    Викликати її напряму неможливо (це функція тригера подій), а тригер працює незалежно від цього
--    права, тож відкликання нічого не ламає й прибирає попередження.

revoke all on table public.mentor_usage, public.mentor_ip_burst, public.mentor_usage_archive from anon, authenticated;
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
