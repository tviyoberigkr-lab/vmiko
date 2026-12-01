#!/usr/bin/env node
/*
 * Вправа «Напиши промпт»: правила зарахування і контент треку ШІ. node tools/test_prompt.js
 * CoLaba Production
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
let passed = 0, failed = 0;
function check(name, cond, detail = '') {
  if (cond) passed++; else { failed++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
}

(async () => {
  const P = await import(path.join(ROOT, 'app/js/prompt.js'));
  console.log('[правила]');
  const ex = { minChars: 80 };
  check('minChars з вправи', P.minCharsOf(ex) === 80);
  check('minChars за замовчуванням 40', P.minCharsOf({}) === 40);
  check('79 знаків — кнопка неактивна', !P.promptReady(ex, 'а'.repeat(79)));
  check('80 знаків — активна', P.promptReady(ex, 'а'.repeat(80)));
  check('пробіли по краях не рахуються', !P.promptReady(ex, '   ' + 'а'.repeat(78) + '   '));
  const T = true, F = false;
  check('усі критерії — зараховано з 1-ї спроби', P.promptPassed([T, T, T, T], 4, 1));
  check('без одного — не зараховано на 1-й', !P.promptPassed([T, T, T, F], 4, 1));
  check('без одного — не зараховано на 2-й', !P.promptPassed([T, T, T, F], 4, 2));
  check('без одного — зараховано з 3-ї', P.promptPassed([T, T, T, F], 4, 3));
  check('без двох — не зараховано і на 5-й', !P.promptPassed([T, T, F, F], 4, 5));
  check('неповна відповідь (3 з 4 оцінок) — не зараховано', !P.promptPassed([T, T, T], 4, 1));
  check('ok лише true, а не "так"', !P.promptPassed([T, T, 'так', T], 4, 1));
  check('порожня рубрика — не зараховано', !P.promptPassed([], 0, 1));
  const fi = P.factsInfo({ facts_checked: '2026-11-30' }, new Date(2026, 11, 1));
  check('factsInfo: дата ДД.ММ.РРРР, свіже', fi.date === '30.11.2026' && !fi.stale && fi.days === 1, JSON.stringify(fi));
  check('factsInfo: 90 днів — ще свіже, 91 — застаріле', !P.factsInfo({ facts_checked: '2026-11-30' }, new Date(2027, 1, 28)).stale && P.factsInfo({ facts_checked: '2026-11-30' }, new Date(2027, 2, 1)).stale);
  check('factsInfo: немає поля або зіпсована дата → null', P.factsInfo({}) === null && P.factsInfo({ facts_checked: '30.11.2026' }) === null);
  check('усі критерії, але заборонене є — не зараховано', !P.promptPassed([T, T, T, T], 4, 1, [T, F]));
  check('з 3-ї спроби поблажка не рятує від забороненого', !P.promptPassed([T, T, T, F], 4, 5, [F]));
  check('усі критерії і забороненого немає — зараховано', P.promptPassed([T, T, T, T], 4, 1, [T, T]));
  const exF = { forbidden: [{ label: 'ім\'я', patterns: ['Ігор', 'Петренк'] }, { label: 'телефон', patterns: ['(?:\\+?38)?0\\d{2}[\\s()-]*\\d{3}[\\s-]*\\d{2}[\\s-]*\\d{2}'] }, { label: 'без шаблону' }] };
  const hits = P.forbiddenHits(exF, 'Сусід Петренко, тел. +38 (067) 123-45-67');
  check('forbiddenHits: знайдено ім\'я і телефон, пункт без шаблону не перевіряється локально', hits.length === 2 && hits[0].found === 'Петренк' && /067/.test(hits[1].found), JSON.stringify(hits));
  check('forbiddenHits: позначки [ім\'я], [телефон] — не порушення', P.forbiddenHits(exF, 'Сусід [ім\'я], телефон [телефон]').length === 0);
  check('forbiddenHits: поганий шаблон не валить перевірку', P.forbiddenHits({ forbidden: [{ label: 'x', patterns: ['('] }] }, 'текст').length === 0);

  console.log('[контент треку ШІ]');
  const idx = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/content/ai/index.json'), 'utf8'));
  let n = 0, nCtx = 0, nFb = 0, nSave = 0, nFacts = 0;
  const ids = new Set();
  for (const d of idx.days) {
    const day = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', d.file), 'utf8'));
    check(`${d.id}: id дня збігається`, day.id === d.id);
    for (const e of day.exercises) {
      check(`${e.id}: id унікальний у обох треках`, !ids.has(e.id) && !/^m\d/.test(e.id)); ids.add(e.id);
      check(`${e.id}: тип відомий рушію`, ['card', 'choice', 'milestone', 'prompt'].includes(e.type), e.type);
      if ('facts_checked' in e) { nFacts++; check(`${e.id}: facts_checked лише в М4`, e.id.startsWith('ai-m4-')); }
      if (e.type !== 'prompt') continue;
      n++;
      check(`${e.id}: task`, typeof e.task === 'string' && e.task.length > 20);
      check(`${e.id}: rubric 3–6`, Array.isArray(e.rubric) && e.rubric.length >= 3 && e.rubric.length <= 6);
      check(`${e.id}: sample`, typeof e.sample === 'string' && e.sample.length > 0);
      check(`${e.id}: 3 підказки`, Array.isArray(e.hints) && e.hints.length === 3);
      check(`${e.id}: success`, typeof e.success === 'string' && e.success.length > 0);
      check(`${e.id}: minChars`, Number.isInteger(e.minChars) && e.minChars > 0);
      if ('saveAs' in e) { nSave++; check(`${e.id}: saveAs — назва для бібліотеки`, typeof e.saveAs === 'string' && e.saveAs.length >= 3); }
      if ('forbidden' in e) {
        nFb++;
        check(`${e.id}: зразок не порушує forbidden`, P.forbiddenHits(e, e.sample).length === 0, JSON.stringify(P.forbiddenHits(e, e.sample)));
        const withPatterns = e.forbidden.filter((f) => (f.patterns || []).length).length;
        const inTask = P.forbiddenHits(e, e.task + ' ' + (e.context || '')).length;
        if (e.id === 'ai-m1-d4-05') check('ai-m1-d4-05: шаблони ловлять усі дані з умови (ім\'я, телефон, квартири)', inTask === withPatterns && withPatterns === 3, `${inTask}/${withPatterns}`);
      }
      if ('context' in e) { nCtx++; check(`${e.id}: context — непорожній текст`, typeof e.context === 'string' && e.context.length >= 20); check(`${e.id}: умова посилається на текст нижче`, /нижче/.test(e.task)); }
      check(`${e.id}: зразок сам проходить minChars`, P.promptReady(e, e.sample), `${P.promptLength(e.sample)} < ${e.minChars}`);
    }
  }
  check('у треку 82 практики «напиши промпт»', n === 82, String(n));
  check('6 практик із готовим текстом (context)', nCtx === 6, String(nCtx));
  check('4 практики з забороненим (forbidden)', nFb === 4, String(nFb));
  check('21 практика з saveAs (М3 д5, М5, М6 д5)', nSave === 21, String(nSave));
  check('13 вправ М4 з датою перевірки фактів', nFacts === 13, String(nFacts));
  console.log(`Результат: ${passed} пройдено, ${failed} провалено`);
  process.exit(failed ? 1 : 0);
})();
