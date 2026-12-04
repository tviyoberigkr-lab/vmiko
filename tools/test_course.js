/*
 * Тести курсу «Спілкування з ШІ» у форматі рівні → розділи → уроки (з 05.12.2026).
 * Перевіряє: карту курсу, кожен урок на три екрани, ліміти довжини тексту (щоб екран не розпухав
 * на телефоні), сумісність третього екрана з наставником, логіку тесту рівня.
 * Запуск: node tools/test_course.js        CoLaba Production
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { placementLevel, recommendedGoal, parsePath } from '../app/js/product.js';
import { minCharsOf } from '../app/js/prompt.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
function check(name, cond, info = '') {
  if (cond) pass++; else { fail++; console.log(`  FAIL ${name}${info ? ' -> ' + info : ''}`); }
}
const json = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'app', f), 'utf8'));

// Ліміти тексту (знаків) — щоб кожен екран уроку вміщався в 1–2 висоти телефона 360×640.
const LIM = { situation: 200, bad: 90, badAnswer: 190, question: 110, option: 190, explain: 160, rule: 60, text: 230, before: 120, after: 260, result: 110, task: 300, context: 300, success: 180 };
const len = (s) => String(s || '').length;

console.log('[1] Карта курсу');
const idx = json('content/course-ai/index.json');
check('format = levels', idx.format === 'levels');
check('4 рівні 0…3', idx.levels.length === 4 && idx.levels.every((l, i) => l.n === i));
const secIds = idx.levels.flatMap((l) => l.sections.map((s) => s.id));
check('id розділів унікальні', new Set(secIds).size === secIds.length);
check('у кожного рівня є розділи й опис «для кого»', idx.levels.every((l) => l.sections.length && l.who));
const ready = idx.levels.flatMap((l) => l.sections.filter((s) => s.file));
check('є хоч один готовий розділ', ready.length > 0);

console.log('[2] Тест рівня');
const P = idx.placement;
check('5 питань, перше — самооцінка на 4 варіанти', P.length === 5 && P[0].self && P[0].options.length === 4);
check('решта питань мають рівень і правильну відповідь', P.slice(1).every((q) => [1, 2, 3].includes(q.level) && Number.isInteger(q.correct) && q.options[q.correct]));
const right = P.map((q) => (q.self ? 3 : q.correct));
check('усе правильно + «щодня» → Профі', placementLevel(P, right) === 3);
check('«ніколи» → Старт навіть з правильними', placementLevel(P, [0, ...right.slice(1)]) === 0);
check('помилка в основах (рівень 1) → Старт', placementLevel(P, right.map((a, i) => (P[i].level === 1 ? (a + 1) % P[i].options.length : a))) === 0);
check('помилка на рівні 2 → Користувач', placementLevel(P, right.map((a, i) => (P[i].level === 2 ? (a + 1) % P[i].options.length : a))) === 1);
check('самооцінка обмежує зверху', placementLevel(P, [1, ...right.slice(1)]) === 1);
check('рекомендована ціль', recommendedGoal(0) === 2 && recommendedGoal(1) === 2 && recommendedGoal(2) === 3 && recommendedGoal(3) === 3);
check('parsePath: коректний', JSON.stringify(parsePath('{"start":1,"goal":2}')) === '{"start":1,"goal":2}');
check('parsePath: ціль нижче старту / сміття → null', parsePath('{"start":2,"goal":1}') === null && parsePath('{oops') === null && parsePath(null) === null);

console.log('[3] Уроки');
const allIds = new Set();
for (const s of ready) {
  const day = json(s.file);
  check(`${s.id}: id файлу збігається з картою`, day.id === s.id);
  check(`${s.id}: є уроки`, Array.isArray(day.exercises) && day.exercises.length > 0);
  for (const e of day.exercises) {
    const T = `${e.id}`;
    check(`${T}: id унікальний і з префіксом ai2-`, !allIds.has(e.id) && e.id.startsWith('ai2-')); allIds.add(e.id);
    check(`${T}: type lesson, хвилини 2–7`, e.type === 'lesson' && e.minutes >= 2 && e.minutes <= 7);
    const c = e.challenge, t = e.trick, d = e.do;
    check(`${T}: екран 1 — ситуація, питання, 3 варіанти, рівно 1 правильний`, c && c.situation && c.question && c.options.length === 3 && c.options.filter((o) => o.correct === true).length === 1);
    check(`${T}: екран 1 — у кожного варіанта пояснення`, c.options.every((o) => o.text && o.explain));
    check(`${T}: екран 2 — правило і пояснення`, t && t.rule && t.text);
    check(`${T}: екран 2 — «було» і «стало» парою`, !!t.before === !!t.after);
    for (const [k, v] of [['situation', c.situation], ['bad', c.bad], ['badAnswer', c.badAnswer], ['question', c.question], ['rule', t.rule], ['text', t.text], ['before', t.before], ['after', t.after], ['result', t.result], ['success', e.success]]) {
      check(`${T}: ${k} ≤ ${LIM[k]} знаків`, len(v) <= LIM[k], `${len(v)}`);
    }
    c.options.forEach((o, i) => { check(`${T}: варіант ${i + 1} ≤ ${LIM.option}`, len(o.text) <= LIM.option, `${len(o.text)}`); check(`${T}: пояснення ${i + 1} ≤ ${LIM.explain}`, len(o.explain) <= LIM.explain, `${len(o.explain)}`); });
    check(`${T}: екран 3 — kind prompt або pick`, d && (d.kind === 'prompt' || d.kind === 'pick'));
    if (d.kind === 'pick') {
      check(`${T}: pick — питання і рівно 1 правильний`, d.question && d.options.filter((o) => o.correct === true).length === 1 && d.options.every((o) => o.text && o.explain));
    } else {
      // Сервер наставника приймає 3–6 критеріїв і непорожнє завдання (build/mentor/index.ts).
      check(`${T}: prompt — завдання ≤ ${LIM.task}`, d.task && len(d.task) <= LIM.task, `${len(d.task)}`);
      check(`${T}: prompt — 3–6 критеріїв`, Array.isArray(d.rubric) && d.rubric.length >= 3 && d.rubric.length <= 6);
      check(`${T}: prompt — 3 підказки`, Array.isArray(d.hints) && d.hints.length === 3);
      check(`${T}: prompt — зразок довший за мінімум`, d.sample && d.sample.trim().length >= minCharsOf(d), `${len(d.sample)} < ${minCharsOf(d)}`);
      if (d.context) check(`${T}: prompt — context ≤ ${LIM.context}`, len(d.context) <= LIM.context);
    }
  }
}

console.log('[4] Офлайн-кеш');
const sw = fs.readFileSync(path.join(ROOT, 'app/sw.js'), 'utf8');
check('index і всі розділи курсу є в SHELL', ['content/course-ai/index.json', ...ready.map((s) => s.file)].every((f) => sw.includes(`'${f}'`)));

console.log(`\nРезультат: ${pass} пройдено, ${fail} провалено`);
process.exit(fail ? 1 : 0);
