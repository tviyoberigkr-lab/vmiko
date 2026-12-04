/*
 * Vmiko — продуктовий шар: онбординг, «порція на сьогодні», події воронки.
 * Логіка тут чиста (без DOM): її перевіряє tools/test_product.js. Рендер — у main.js.
 *
 * Події воронки (рішення Романа 01.12.2026, перший платний трек — «Спілкування з ШІ»):
 *   app_open         — відкрив застосунок (раз на календарний день пристрою, з днями від першого відкриття);
 *   day1_start       — почав день 1 треку (відкрив будь-яку його вправу), раз на трек;
 *   day1_done        — виконав усі вправи дня 1 треку, раз на трек;
 *   return_next_day  — повернувся в інший календарний день, ніж перше відкриття, раз на пристрій;
 *   module_done      — виконав усі вправи модуля (М1…М6 у ШІ, М1 у SQL), раз на модуль.
 * Події виводяться зі стану прогресу, а не з кліків: тож їх не можна «забути» відправити в новому
 * місці коду, а повторний виклик нічого не дублює (позначки «вже надіслано» — у FUNNEL_KEY).
 * Нічого особистого не надсилаємо: анонімний id пристрою (той самий, що для ліміту наставника),
 * назва події, трек, id дня/модуля, кількість днів від першого відкриття.
 * CoLaba Production
 */

export const PORTION_MIN = 30; // базова денна порція, хв (рішення Романа 21.11)
export const ONBOARD_KEY = 'vmiko:onboarded';
export const FUNNEL_KEY = 'vmiko:funnel';
export const QUEUE_KEY = 'vmiko:funnelq';
export const QUEUE_MAX = 100;
export const EVENTS = ['app_open', 'day1_start', 'day1_done', 'return_next_day', 'module_done'];

/** Календарний день пристрою у вигляді 'РРРР-ММ-ДД' (місцевий час, не UTC). */
export function localDay(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
/** Скільки календарних днів між двома 'РРРР-ММ-ДД'. */
export function daysBetween(a, b) {
  const t = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(b) - t(a)) / 86400000);
}

// ------------------------------------------------------------------ онбординг
/** Показувати онбординг лише новому учневі: не пройдений і жодної вправи ще не торкався. */
export function needsOnboarding(flag, progressExercises) {
  if (flag) return false;
  return !Object.keys(progressExercises || {}).length;
}

// ------------------------------------------------------------------ порція на сьогодні
/**
 * days — дні треку; statusOf(id) → {status, passedAt}; queue — невиконані вправи по порядку,
 * починаючи з тієї, на якій учень зупинився. Повертає, скільки хвилин зроблено сьогодні і що робити далі.
 */
export function todayPortion(days, statusOf, queue, today = localDay(), goal = PORTION_MIN) {
  let doneMin = 0, doneN = 0;
  for (const day of days) for (const e of day.exercises) {
    const st = statusOf(e.id);
    if (st.status === 'passed' && st.passedAt && localDay(new Date(st.passedAt)) === today) { doneMin += e.minutes || 0; doneN++; }
  }
  const next = [];
  let planned = doneMin;
  for (const e of queue) {
    if (planned >= goal) break;
    next.push(e); planned += e.minutes || 0;
  }
  return { goal, doneMin, doneN, next, nextMin: planned - doneMin, complete: doneMin >= goal };
}

// ------------------------------------------------------------------ воронка
/**
 * Нові події, які ще не надсилались. tracks — { key: {days} }; statusOf(id) → {status};
 * mem — збережений стан { firstDay, sent: {} } (не змінюється; повертаємо новий).
 */
export function computeEvents(tracks, statusOf, mem, today = localDay()) {
  const m = { firstDay: (mem && mem.firstDay) || today, sent: { ...((mem && mem.sent) || {}) } };
  const daysSince = Math.max(0, daysBetween(m.firstDay, today));
  const out = [];
  const add = (key, ev) => { if (m.sent[key]) return; m.sent[key] = 1; out.push({ days_since: daysSince, track: null, ref: null, ...ev }); };

  add(`open:${today}`, { event: 'app_open' });
  if (daysSince > 0) add('return', { event: 'return_next_day' });

  for (const [key, t] of Object.entries(tracks)) {
    const days = (t && t.days) || [];
    if (!days.length) continue;
    const d1 = days[0];
    const sts = d1.exercises.map((e) => statusOf(e.id).status);
    if (sts.some((s) => s && s !== 'not_started')) add(`d1s:${key}`, { event: 'day1_start', track: key, ref: d1.id });
    if (sts.length && sts.every((s) => s === 'passed')) add(`d1d:${key}`, { event: 'day1_done', track: key, ref: d1.id });
    const mods = new Map();
    for (const day of days) {
      const mk = day.module || 'М1';
      if (!mods.has(mk)) mods.set(mk, []);
      mods.get(mk).push(...day.exercises);
    }
    for (const [mk, exs] of mods) {
      if (exs.length && exs.every((e) => statusOf(e.id).status === 'passed')) add(`mod:${key}:${mk}`, { event: 'module_done', track: key, ref: mk });
    }
  }
  return { events: out, mem: m };
}

/** Рядки для таблиці funnel_events (назви колонок — як у supabase/migrations/20261201_funnel_events.sql). */
export function toRows(events, device, at = new Date().toISOString()) {
  return events.map((e) => ({ device_id: String(device).slice(0, 64), event: e.event, track: e.track, ref: e.ref, days_since: e.days_since, client_at: at }));
}

/** Додати в чергу з обрізанням до QUEUE_MAX (найстаріші відкидаються — краще втратити подію, ніж забити сховище). */
export function enqueue(queue, rows) {
  const q = [...(queue || []), ...rows];
  return q.length > QUEUE_MAX ? q.slice(q.length - QUEUE_MAX) : q;
}

// ------------------------------------------------------------------ відправка (браузер)
const readJson = (k, dflt) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : dflt; } catch { return dflt; } };
const writeJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* приватний режим / переповнено — воронка не критична */ } };

let flushing = false;
/**
 * Обчислити нові події, поставити в чергу й спробувати надіслати. Ніколи не кидає винятків
 * і не блокує інтерфейс. enabled=false — нічого не надсилаємо і нічого не накопичуємо.
 */
export function funnelTick({ enabled, tracks, statusOf, device, endpoint, apikey, fetchFn = (typeof fetch !== 'undefined' ? fetch : null) }) {
  if (!enabled) return Promise.resolve({ sent: 0, skipped: true });
  try {
    const { events, mem } = computeEvents(tracks, statusOf, readJson(FUNNEL_KEY, null));
    writeJson(FUNNEL_KEY, mem);
    if (events.length) writeJson(QUEUE_KEY, enqueue(readJson(QUEUE_KEY, []), toRows(events, device)));
  } catch (e) { console.warn('[funnel] не вдалося обчислити події', e); }
  return flushQueue({ endpoint, apikey, fetchFn });
}

export async function flushQueue({ endpoint, apikey, fetchFn }) {
  if (flushing || !fetchFn || !endpoint) return { sent: 0 };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { sent: 0 };
  const q = readJson(QUEUE_KEY, []);
  if (!q.length) return { sent: 0 };
  flushing = true;
  try {
    const r = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey, prefer: 'return=minimal' },
      body: JSON.stringify(q),
      keepalive: true,
    });
    if (r.ok) {
      // поки йшов запит, могли додатись нові рядки — прибираємо лише надіслані
      const now = readJson(QUEUE_KEY, []);
      writeJson(QUEUE_KEY, now.slice(q.length));
      return { sent: q.length };
    }
    // 4xx (крім 429) — рядки не приймуть і далі (немає таблиці, змінилась схема): не крутимо їх вічно
    if (r.status >= 400 && r.status < 500 && r.status !== 429) { console.warn('[funnel] сервер відхилив події, HTTP', r.status); writeJson(QUEUE_KEY, []); }
    return { sent: 0, status: r.status };
  } catch { return { sent: 0 }; } finally { flushing = false; }
}

// ------------------------------------------------------------------ курс за рівнями (трек ШІ, з 05.12.2026)
/** Шлях учня в треку ШІ: { start, goal } — рівні 0…3. Налаштування пристрою, не прогрес. */
export const PATH_KEY = 'vmiko:ai-path';
export const MAX_LEVEL = 3;

/**
 * Стартовий рівень за міні-тестом. answers[i] — індекс обраного варіанта на питання i.
 * Питання з self: true — самооцінка (індекс = рівень 0…3). Решта мають level (1…3) і correct.
 * Рівень знань — найвищий L, для якого правильні ВСІ питання рівня ≤ L. Результат — менше з двох:
 * хто ніколи не користувався, починає з 0, навіть якщо вгадав; хто «щодня», але плутає основи, — з основ.
 */
export function placementLevel(placement, answers) {
  let self = MAX_LEVEL;
  const byLevel = new Map();
  placement.forEach((q, i) => {
    const a = answers[i];
    if (q.self) { if (Number.isInteger(a)) self = Math.max(0, Math.min(MAX_LEVEL, a)); return; }
    const ok = a === q.correct;
    byLevel.set(q.level, (byLevel.get(q.level) ?? true) && ok);
  });
  let know = 0;
  for (let L = 1; L <= MAX_LEVEL; L++) {
    if (!byLevel.has(L)) { know = L; continue; }
    if (byLevel.get(L)) know = L; else break;
  }
  return Math.min(self, know);
}

/** Рекомендована ціль: «Впевнений» для тих, хто нижче, інакше «Профі». */
export function recommendedGoal(start) {
  return start < 2 ? 2 : MAX_LEVEL;
}

/** Прочитати/перевірити збережений шлях. Повертає null, якщо його немає або він зіпсований. */
export function parsePath(raw) {
  try {
    const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!p || !Number.isInteger(p.start) || !Number.isInteger(p.goal)) return null;
    if (p.start < 0 || p.start > MAX_LEVEL || p.goal < p.start || p.goal > MAX_LEVEL) return null;
    return { start: p.start, goal: p.goal };
  } catch { return null; }
}
