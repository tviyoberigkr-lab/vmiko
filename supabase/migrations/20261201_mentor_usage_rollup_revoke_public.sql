-- Безпека (порада Supabase, 01.12.2026): mentor_usage_rollup мала EXECUTE для PUBLIC, тобто будь-хто міг
-- викликати її через /rest/v1/rpc/mentor_usage_rollup. Тепер — лише service_role; mentor_tokens (security
-- definer) викликає її від власника, тож прибирання працює як раніше. Застосовано 01.12.2026 після «так» Романа.
-- CoLaba Production
revoke execute on function public.mentor_usage_rollup(int) from public, anon, authenticated;
grant execute on function public.mentor_usage_rollup(int) to service_role;
