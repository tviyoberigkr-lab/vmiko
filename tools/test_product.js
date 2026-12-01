#!/usr/bin/env node
/*
 * Продуктовий шар: онбординг, «порція на сьогодні», події воронки, черга відправки. node tools/test_product.js
 * CoLaba Production
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
let passed = 0, failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log('  ok   ' + name); } else { failed++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
}

// Мінімальний localStorage для перевірки funnelTick/flushQueue у Node
const mem = new Map();
global.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };

const ex = (id, minutes = 5) => ({ id, minutes });
const mkTrack = (prefix, mods) => ({
  days: mods.flatMap(([mod, nDays, nEx], mi) => Array.from({ length: nDays }, (_, d) => ({
    id: `${prefix}-${mod}-d${d + 1}`, module: mod, exercises: Array.from({ length: nEx }, (_, i) => ex(`${prefix}-${mod}-d${d + 1}-${i + 1}`)),
  }))),
});

(async () => {
  const P = await import(path.join(ROOT, 'app/js/product.js'));

  console.log('[дати]');
  check('localDay у місцевому часі', P.localDay(new Date(2026, 11, 1, 23, 59)) === '2026-12-01');
  check('daysBetween через межу місяця', P.daysBetween('2026-11-30', '2026-12-02') === 2);

  console.log('[онбординг]');
  check('новий учень без прогресу — показати', P.needsOnboarding(null, {}) === true);
  check('пройдений онбординг — не показувати', P.needsOnboarding('2026-12-01', {}) === false);
  check('є прогрес (старий учень) — не показувати', P.needsOnboarding(null, { 'm1-d1-01': {} }) === false);

  console.log('[порція на сьогодні]');
  const tr = mkTrack('ai', [['М1', 2, 4]]); // 8 вправ по 5 хв
  const all = tr.days.flatMap((d) => d.exercises);
  const today = '2026-12-01';
  const st = {};
  const statusOf = (id) => st[id] || { status: 'not_started' };
  let p = P.todayPortion(tr.days, statusOf, all, today);
  check('нічого не зроблено: 0 хв, план 6 вправ = 30 хв', p.doneMin === 0 && p.next.length === 6 && p.nextMin === 30, JSON.stringify(p));
  st['ai-М1-d1-1'] = { status: 'passed', passedAt: new Date(2026, 11, 1, 9).toISOString() };
  st['ai-М1-d1-2'] = { status: 'passed', passedAt: new Date(2026, 10, 30, 9).toISOString() }; // учора — не рахується
  const q = all.filter((e) => statusOf(e.id).status !== 'passed');
  p = P.todayPortion(tr.days, statusOf, q, today);
  check('рахуються лише вправи, зараховані сьогодні', p.doneMin === 5 && p.doneN === 1, JSON.stringify(p));
  check('лишок плану — до 30 хв разом зі зробленим', p.next.length === 5 && p.nextMin === 25);
  for (let i = 3; i <= 4; i++) st[`ai-М1-d1-${i}`] = { status: 'passed', passedAt: new Date(2026, 11, 1, 10).toISOString() };
  for (let i = 1; i <= 3; i++) st[`ai-М1-d2-${i}`] = { status: 'passed', passedAt: new Date(2026, 11, 1, 11).toISOString() };
  p = P.todayPortion(tr.days, statusOf, all.filter((e) => statusOf(e.id).status !== 'passed'), today);
  check('30 хв сьогодні — норму виконано, план порожній', p.complete && p.doneMin === 30 && p.next.length === 0, JSON.stringify(p));

  console.log('[події воронки]');
  const tracks = { ai: mkTrack('ai', [['М1', 2, 2], ['М2', 1, 2]]), sql: mkTrack('m1', [['М1', 1, 2]]) };
  const s2 = {};
  const so = (id) => s2[id] || { status: 'not_started' };
  let r = P.computeEvents(tracks, so, null, '2026-12-01');
  check('перше відкриття: лише app_open, days_since 0', r.events.length === 1 && r.events[0].event === 'app_open' && r.events[0].days_since === 0, JSON.stringify(r.events));
  let m = r.mem;
  r = P.computeEvents(tracks, so, m, '2026-12-01');
  check('повторний виклик того ж дня нічого не дублює', r.events.length === 0);
  s2['ai-М1-d1-1'] = { status: 'in_progress' };
  r = P.computeEvents(tracks, so, r.mem, '2026-12-01');
  check('відкрив вправу дня 1 → day1_start (ai)', r.events.length === 1 && r.events[0].event === 'day1_start' && r.events[0].track === 'ai' && r.events[0].ref === 'ai-М1-d1');
  s2['ai-М1-d1-1'] = { status: 'passed' }; s2['ai-М1-d1-2'] = { status: 'passed' };
  r = P.computeEvents(tracks, so, r.mem, '2026-12-01');
  check('усі вправи дня 1 → day1_done', r.events.map((e) => e.event).join() === 'day1_done');
  s2['ai-М1-d2-1'] = { status: 'passed' }; s2['ai-М1-d2-2'] = { status: 'passed' };
  r = P.computeEvents(tracks, so, r.mem, '2026-12-02');
  const evs = r.events.map((e) => e.event + (e.ref ? ':' + e.ref : '')).sort().join();
  check('наступного дня: app_open + return_next_day + module_done М1', evs === 'app_open,module_done:М1,return_next_day', evs);
  check('days_since = 1', r.events.every((e) => e.days_since === 1));
  r = P.computeEvents(tracks, so, r.mem, '2026-12-05');
  check('ще пізніше: лише app_open, return не повторюється', r.events.length === 1 && r.events[0].event === 'app_open' && r.events[0].days_since === 4);
  check('треки не змішуються: SQL-подій немає', !JSON.stringify(r.mem.sent).includes('sql'));
  check('mem на вході не змінюється (чиста функція)', m.sent['d1s:ai'] === undefined);

  console.log('[рядки і черга]');
  const rows = P.toRows([{ event: 'day1_done', track: 'ai', ref: 'ai-М1-d1', days_since: 0 }], 'dev123456', '2026-12-01T10:00:00.000Z');
  check('колонки рядка = колонки міграції', JSON.stringify(Object.keys(rows[0]).sort()) === JSON.stringify(['client_at', 'days_since', 'device_id', 'event', 'ref', 'track']));
  const sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261201_funnel_events.sql'), 'utf8');
  check('усі EVENTS дозволені check-обмеженням міграції', P.EVENTS.every((e) => sql.includes(`'${e}'`)));
  check('anon має право лише на ці колонки', sql.includes('grant insert (client_at, device_id, event, track, ref, days_since)'));
  const big = P.enqueue(Array.from({ length: 99 }, (_, i) => ({ i })), [{ i: 99 }, { i: 100 }]);
  check('черга обрізається до QUEUE_MAX, найстаріші відкидаються', big.length === P.QUEUE_MAX && big[0].i === 1 && big[big.length - 1].i === 100);

  console.log('[відправка]');
  let calls = [];
  const okFetch = async (url, opt) => { calls.push({ url, opt }); return { ok: true, status: 201 }; };
  let res = await P.funnelTick({ enabled: false, tracks, statusOf: so, device: 'dev123456', endpoint: 'https://x/rest/v1/funnel_events', apikey: 'k', fetchFn: okFetch });
  check('вимкнено (FUNNEL_ENABLED=false): нічого не надсилає і не накопичує', res.skipped && calls.length === 0 && !mem.has(P.QUEUE_KEY));
  res = await P.funnelTick({ enabled: true, tracks, statusOf: so, device: 'dev123456', endpoint: 'https://x/rest/v1/funnel_events', apikey: 'k', fetchFn: okFetch });
  const body = calls[0] && JSON.parse(calls[0].opt.body);
  check('увімкнено: один POST з усіма новими подіями', calls.length === 1 && res.sent === body.length && body.length >= 3, JSON.stringify(res));
  check('заголовки: apikey і return=minimal', calls[0].opt.headers.apikey === 'k' && calls[0].opt.headers.prefer === 'return=minimal');
  check('після успіху черга порожня', JSON.parse(mem.get(P.QUEUE_KEY)).length === 0);
  mem.delete(P.FUNNEL_KEY);
  const failFetch = async () => { throw new Error('offline'); };
  await P.funnelTick({ enabled: true, tracks, statusOf: so, device: 'dev123456', endpoint: 'e', apikey: 'k', fetchFn: failFetch });
  const kept = JSON.parse(mem.get(P.QUEUE_KEY)).length;
  check('без мережі події лишаються в черзі', kept > 0, String(kept));
  calls = [];
  await P.flushQueue({ endpoint: 'e', apikey: 'k', fetchFn: okFetch });
  check('наступна спроба відправляє накопичене', calls.length === 1 && JSON.parse(calls[0].opt.body).length === kept);
  mem.set(P.QUEUE_KEY, JSON.stringify([{ a: 1 }]));
  await P.flushQueue({ endpoint: 'e', apikey: 'k', fetchFn: async () => ({ ok: false, status: 404 }) });
  check('404 (таблиці немає) — черга очищується, не крутиться вічно', JSON.parse(mem.get(P.QUEUE_KEY)).length === 0);
  mem.set(P.QUEUE_KEY, JSON.stringify([{ a: 1 }]));
  await P.flushQueue({ endpoint: 'e', apikey: 'k', fetchFn: async () => ({ ok: false, status: 503 }) });
  check('503 — черга лишається для наступної спроби', JSON.parse(mem.get(P.QUEUE_KEY)).length === 1);

  console.log(`\nРезультат: ${passed} пройдено, ${failed} провалено`);
  process.exit(failed ? 1 : 0);
})();
