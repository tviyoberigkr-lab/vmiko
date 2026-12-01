#!/usr/bin/env node
/*
 * Прогін корпусу оцінки промптів (kind: prompt_review) на ЖИВІЙ функції mentor.
 *   node tools/ai_course/run_corpus.mjs            — прогін, звіт у qa_reports/ai_course/
 *   node tools/ai_course/run_corpus.mjs --check    — лише перевірити корпус (без мережі)
 * Кожен виклик іде в денний ліміт і бюджет так само, як учнівський (пристрій qacorpusai…).
 * Пауза між викликами — щоб не впертися в ліміт 10 звернень на хвилину з однієї IP.
 * CoLaba Production
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const URL_ = 'https://jbanpxtrahhjcihpmzyt.supabase.co/functions/v1/mentor';
const KEY = 'sb_publishable_jsG9DyW9_bpVY3nyJf7ymA_gYicnnJE';
const ORIGIN = 'https://tviyoberigkr-lab.github.io';
const PAUSE_MS = 7000;
const HEADERS = { origin: ORIGIN, apikey: KEY, 'content-type': 'application/json' };

const corpus = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/ai_course/corpus_prompt_review.json'), 'utf8'));
const exById = new Map();
const idx = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/content/ai/index.json'), 'utf8'));
for (const d of idx.days) {
  for (const e of JSON.parse(fs.readFileSync(path.join(ROOT, 'app', d.file), 'utf8')).exercises) exById.set(e.id, e);
}

let bad = 0;
for (const c of corpus.cases) {
  const ex = exById.get(c.exercise);
  if (!ex || ex.type !== 'prompt') { console.log('немає практики', c.exercise); bad++; continue; }
  if (c.expected.length !== ex.rubric.length) { console.log(`${c.exercise}/${c.level}: очікувань ${c.expected.length}, критеріїв ${ex.rubric.length}`); bad++; }
  const nf = (ex.forbidden || []).length;
  if (nf && (c.expected_forbidden || []).length !== nf) { console.log(`${c.exercise}/${c.level}: очікувань forbidden ${(c.expected_forbidden || []).length}, пунктів ${nf}`); bad++; }
  if (c.text.trim().length < ex.minChars) { console.log(`${c.exercise}/${c.level}: ${c.text.trim().length} < minChars ${ex.minChars} (учень не зміг би надіслати)`); bad++; }
}
console.log(`корпус: ${corpus.cases.length} промптів, ${new Set(corpus.cases.map((c) => c.exercise)).size} практик, помилок ${bad}`);
if (bad) process.exit(1);
if (process.argv.includes('--check')) process.exit(0);

const ver = await (await fetch(URL_, { method: 'POST', headers: HEADERS, body: '{"kind":"version"}' })).json();
console.log('функція:', JSON.stringify(ver));

const device = 'qacorpusai' + Date.now().toString(36);
const rows = [];
for (const [i, c] of corpus.cases.entries()) {
  const ex = exById.get(c.exercise);
  const body = { device_id: device, kind: 'prompt_review', attempt: 1, exercise: { id: ex.id, title: ex.title, task: ex.task, rubric: ex.rubric, ...(ex.context ? { context: ex.context } : {}), ...(ex.forbidden ? { forbidden: ex.forbidden.map((f) => f.label) } : {}) }, text: c.text };
  const t0 = Date.now();
  let status = 0, data = {};
  for (let tryNo = 1; tryNo <= 2; tryNo++) {  // мережевий збій — ще одна спроба (не помилка наставника)
    try {
      const r = await fetch(URL_, { method: 'POST', headers: HEADERS, body: JSON.stringify(body) });
      status = r.status;
      data = await r.json().catch(() => ({}));
      break;
    } catch (e) { data = { error: String(e) }; await new Promise((r) => setTimeout(r, 3000)); }
  }
  const gotC = Array.isArray(data.criteria) ? data.criteria.map((x) => x.ok) : null;
  const gotF = Array.isArray(data.forbidden) ? data.forbidden.map((x) => x.ok) : [];
  // Заборонені пункти рахуємо в загальний збіг поруч із критеріями (у таблиці вони йдуть після « | »).
  const exp = [...c.expected, ...(c.expected_forbidden || [])];
  const got = gotC ? [...gotC, ...gotF] : null;
  const agree = got ? got.filter((g, k) => g === exp[k]).length : 0;
  rows.push({ ...c, status, regendered: data.regendered, exp, nC: c.expected.length, got, notes: gotC ? [...data.criteria, ...(data.forbidden || [])].map((x) => x.note) : [], tip: data.tip || '', verdict: data.verdict || data.error || '', agree, n: exp.length, ms: Date.now() - t0, usage: data.usage });
  console.log(`${String(i + 1).padStart(2)} ${c.exercise} ${c.level.padEnd(6)} ${status} верд. ${String(data.verdict || data.error).padEnd(6)} (очік. ${c.expected_verdict}) збіг ${agree}/${exp.length}`);
  if (i < corpus.cases.length - 1) await new Promise((r) => setTimeout(r, PAUSE_MS));
}

const markRow = (a, nC) => (a ? a.slice(0, nC).map((x) => (x ? '✓' : '✗')).join('') + (a.length > nC ? ' | ' + a.slice(nC).map((x) => (x ? '✓' : '✗')).join('') : '') : '—');
const ok = rows.filter((r) => r.got);
const vAgree = ok.filter((r) => r.verdict === r.expected_verdict).length;
const cAgree = ok.reduce((s, r) => s + r.agree, 0);
const cAll = ok.reduce((s, r) => s + r.n, 0);
const tokIn = rows.reduce((s, r) => s + (r.usage?.input_tokens || 0), 0);
const tokOut = rows.reduce((s, r) => s + (r.usage?.output_tokens || 0), 0);
const L = [];
L.push(`# Корпус оцінки промптів (kind: prompt_review) — ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, '');
L.push(`Функція: system_sha=${ver.system_sha}, review_sha=${ver.review_sha}. Пристрій: \`${device}\`. Спроба 1 для всіх.`, '');
L.push('Позначки: критерії рубрики, після « | » — пункти forbidden (✓ = забороненого немає).', '');
L.push(`**Вердикт збігся з очікуваним: ${vAgree} з ${ok.length}.** Критерії й заборони збіглися: ${cAgree} з ${cAll} (${cAll ? Math.round((cAgree / cAll) * 100) : 0}%). Відповідей без оцінки: ${rows.length - ok.length}. Токени: ${tokIn} вх. / ${tokOut} вих. (≈$${(tokIn * 0.1e-6 + tokOut * 0.5e-6).toFixed(4)}).`, '');
L.push('| # | Практика | Рівень | Очікувано | Наставник | Вердикт (очік. → наставник) | Збіг критеріїв |', '|---|---|---|---|---|---|---|');
rows.forEach((r, i) => L.push(`| ${i + 1} | ${r.exercise} | ${r.level} | ${markRow(r.exp, r.nC)} | ${markRow(r.got, r.nC)} | ${r.expected_verdict} → ${r.verdict}${r.verdict === r.expected_verdict ? '' : ' ⚠'} | ${r.got ? `${r.agree}/${r.n}` : '—'} |`));
L.push('', '## Розбіжності по критеріях', '');
for (const r of rows) {
  if (!r.got) { L.push(`- **${r.exercise} / ${r.level}**: без оцінки (HTTP ${r.status}, ${r.verdict})`); continue; }
  const ex = exById.get(r.exercise);
  r.got.forEach((g, k) => {
    const what = k < r.nC ? `критерій ${k + 1} «${ex.rubric[k]}»` : `заборона «${ex.forbidden[k - r.nC].label}»`;
    if (g !== r.exp[k]) L.push(`- **${r.exercise} / ${r.level}**, ${what}: очікувано ${r.exp[k] ? '✓' : '✗'}, наставник ${g ? '✓' : '✗'} — «${r.notes[k]}»`);
  });
}
L.push('', '## Порада наставника (tip) для кожного промпту', '');
rows.forEach((r, i) => L.push(`${i + 1}. ${r.exercise} / ${r.level}: ${r.tip || '—'}`));
const outDir = path.join(ROOT, 'qa_reports/ai_course');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `КОРПУС_prompt_review_${new Date().toISOString().slice(0, 10)}.md`);
fs.writeFileSync(out, L.join('\n') + '\n');
fs.writeFileSync(out.replace(/\.md$/, '.json'), JSON.stringify({ version: ver, device, rows }, null, 1));
console.log(`\nвердикт ${vAgree}/${ok.length}, критерії ${cAgree}/${cAll}; звіт: ${path.relative(ROOT, out)}`);
