/*
 * Vmiko — головний модуль інтерфейсу.
 * Без фреймворків: стан у store (storage.js), рендер — шаблонні рядки, події — делегування.
 * CoLaba Production
 */
import { editorHtml, syncEditor, handleRunShortcut } from './editor.js';
import { LocalStorageAdapter, MemoryAdapter, createProgressStore, describeSaveError } from './storage.js';
import { createDb, ensureServiceWorker } from './db.js';
import { hintAvailability, getHint, aiApplies, AI_LEVEL, reviewPrompt, deviceId, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './mentor.js';
import { FUNNEL_ENABLED } from './config.js';
import { ONBOARD_KEY, needsOnboarding, todayPortion, funnelTick, PATH_KEY, placementLevel, recommendedGoal, parsePath } from './product.js';
import { explainPgError } from './checker.js';
import { minCharsOf, promptLength, promptReady, promptPassed, LENIENT_FROM_ATTEMPT, forbiddenOf, forbiddenHits, factsInfo } from './prompt.js';

const $app = document.getElementById('app');
// Треки: у кожного свої дні; прогрес спільний у сховищі, але id вправ різні (m1-…, ai-m1-…), тож не змішується.
const TRACKS = [
  { key: 'sql', title: 'Дата-аналітик', index: 'content/index.json', needsDb: true },
  { key: 'ai', title: 'Спілкування з ШІ', index: 'content/course-ai/index.json', needsDb: false },
];
const TRACK_KEY = 'vmiko:track'; // вибір треку — налаштування пристрою, не прогрес
const state = { onboardStep: 0, place: null, track: 'sql', tracks: {}, days: [], byId: new Map(), selfCheck: {}, forbiddenWarn: {}, dbStatus: 'idle', dbInfo: null, dbError: null, runResults: {}, checkResults: {}, hintTexts: {}, busy: false };
let store;
let db;

// ------------------------------------------------------------------ утиліти
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Мінімальна розмітка: **жирний**, `код`, перенос рядка. Спершу екранування — HTML з контенту не виконується. */
function md(s, { copy = false } = {}) {
  return esc(s)
    // Довгий фрагмент у `…` — це шаблон промпту: показуємо блоком із кнопкою «Скопіювати» (лише де copy:
    // у варіантах відповіді кнопка всередині кнопки-варіанта неможлива). Текст уже екранований, тож у
    // data-copy його можна класти як є; переноси кодуємо, щоб їх не з'їв \n → <br> нижче.
    .replace(/`([^`]+)`/g, (m, c) => (copy && c.length >= TEMPLATE_MIN
      ? `<span class="tpl"><code>${c}</code><button class="btn copy" type="button" data-act="copy" data-copy="${c.replace(/\n/g, '&#10;')}">Скопіювати</button></span>`
      : `<code>${c}</code>`))
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}
/** З якої довжини фрагмент у `…` вважаємо шаблоном, який варто копіювати. */
const TEMPLATE_MIN = 60;
/** Розмітка з кнопками копіювання — лише в треку ШІ (у SQL-треку довгі `…` — приклади запитів, часом навмисно хибні). */
const mdc = (s, ex) => md(s, { copy: String(ex && ex.id).startsWith('ai-') });
/** Кнопка копіювання для довільного тексту (зразок промпту, текст context). */
const copyBtn = (text, label = 'Скопіювати') => `<button class="btn copy" type="button" data-act="copy" data-copy="${esc(text)}">${esc(label)}</button>`;

/** Скопіювати в буфер; запасний шлях — через тимчасове поле (старі WebView, http). */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* нижче — запасний шлях */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

function hashStr(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function shuffled(arr, seedStr) {
  let a = hashStr(seedStr);
  const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const r = arr.slice();
  for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; }
  return r;
}
const STATUS_LABEL = { not_started: 'не почато', in_progress: 'в процесі', submitted: 'перевіряється', passed: 'зроблено', needs_retry: 'спробуй ще' };
const STATUS_ICON = { not_started: '○', in_progress: '◐', submitted: '…', passed: '✓', needs_retry: '↻' };
const TYPE_LABEL = { card: 'Картка', choice: 'Вибір', sql: 'SQL-задача', parsons: 'Збери з блоків', milestone: 'Підсумок', prompt: 'Напиши промпт', lesson: 'Урок' };

function dayProgress(day) {
  const done = day.exercises.filter((e) => store.exercise(e.id).status === 'passed').length;
  return { done, total: day.exercises.length };
}
function nextUnpassed(day, afterIdx = -1) {
  for (let i = afterIdx + 1; i < day.exercises.length; i++) if (store.exercise(day.exercises[i].id).status !== 'passed') return day.exercises[i];
  for (let i = 0; i <= afterIdx; i++) if (store.exercise(day.exercises[i].id).status !== 'passed') return day.exercises[i];
  return null;
}
const trackOf = (exId) => (state.byId.get(exId) || {}).track;
/** Остання вправа треку, якої учень торкався (за updatedAt): «Продовжити» в кожного треку своє. */
function lastTouched(trackKey) {
  let best = null, bestAt = '';
  for (const [id, ref] of state.byId) {
    if (ref.track !== trackKey) continue;
    const at = (store.get().exercises[id] || {}).updatedAt || '';
    if (at > bestAt) { bestAt = at; best = id; }
  }
  return best;
}
function continueTarget() {
  const g = store.get().current;
  const curId = g && trackOf(g.exerciseId) === state.track ? g.exerciseId : lastTouched(state.track);
  const cur = curId ? { exerciseId: curId } : null;
  if (cur && state.byId.has(cur.exerciseId)) {
    const { day, idx } = state.byId.get(cur.exerciseId);
    if (store.exercise(cur.exerciseId).status !== 'passed') return { day, ex: day.exercises[idx] };
    const n = nextUnpassed(day, idx);
    if (n) return { day, ex: n };
  }
  for (const day of state.days) { const n = nextUnpassed(day); if (n) return { day, ex: n }; }
  return null;
}

// ------------------------------------------------------------------ рендер: головна
/** Невиконані вправи треку по порядку, починаючи з тієї, на якій учень зупинився (далі — з початку). */
function unpassedQueue(target) {
  const all = state.days.flatMap((d) => d.exercises);
  const from = target ? Math.max(0, all.indexOf(target.ex)) : 0;
  return [...all.slice(from), ...all.slice(0, from)].filter((e) => store.exercise(e.id).status !== 'passed');
}

/** Блок «Порція на сьогодні»: скільки хвилин зроблено з 30, що далі, кнопка «Продовжити». */
function todayHtml(target) {
  if (!target) {
    return `<section class="continue today" data-testid="today"><p class="ctx">Усі вправи виконано (${state.days.length} ${plural(state.days.length, 'день', 'дні', 'днів')}). Повтори будь-яку вправу зі списку нижче.</p></section>`;
  }
  const p = todayPortion(state.days, (id) => store.exercise(id), unpassedQueue(target));
  const pct = Math.min(100, Math.round((p.doneMin / p.goal) * 100));
  const st = store.exercise(target.ex.id);
  const idx = target.day.exercises.indexOf(target.ex) + 1;
  let ctx = st.status === 'not_started' ? `Наступна: «${esc(target.ex.title)}»` : `Ти зупинився на «${esc(target.ex.title)}»`;
  ctx += ` · ${dayLabel(target.day).toLowerCase()}, вправа ${idx} з ${target.day.exercises.length}`;
  if (st.code && st.code.trim() && st.status !== 'passed') ctx += ' · твій код збережено';
  const fresh = !Object.keys(store.get().exercises).length;
  const meta = p.complete
    ? `Норму на сьогодні виконано ✓ (${p.doneMin} хв). Можна продовжити або повернутися завтра.`
    : `${p.doneMin} з ${p.goal} хв · ще ${p.next.length} ${plural(p.next.length, 'вправа', 'вправи', 'вправ')}, ≈${p.nextMin} хв. Можна частинами — усе збережеться.`;
  return `<section class="continue today${p.complete ? ' done' : ''}" data-testid="today">
      <h2 class="today-h">Порція на сьогодні</h2>
      <div class="progress" role="progressbar" aria-label="Порція на сьогодні" aria-valuenow="${p.doneMin}" aria-valuemax="${p.goal}"><div style="width:${pct}%"></div></div>
      <p class="pmeta" data-testid="today-meta">${meta}</p>
      <p class="ctx">${ctx}</p>
      <a class="btn ${p.complete ? '' : 'primary '}big" href="#/ex/${target.ex.id}" data-testid="continue">${fresh ? 'Почати' : p.complete ? 'Ще одна вправа' : 'Продовжити'}</a>
    </section>`;
}

function renderHome() {
  if (state.tracks[state.track].levels) { renderCourseHome(); return; }
  const target = continueTarget();
  const cont = todayHtml(target);
  const mods = state.tracks[state.track].modules;
  const days = state.days.map((day, di) => {
    const p = dayProgress(day);
    // Трек ШІ: назва модуля перед його першим днем (М1…М6 у index.json → modules)
    const mn = mods ? Number(String(day.module).replace(/\D/g, '')) : 0;
    const modHead = mods && (di === 0 || state.days[di - 1].module !== day.module) && mods[mn - 1] ? `<h2 class="mod-title">${esc(mods[mn - 1])}</h2>` : '';
    const items = day.exercises.map((e, i) => {
      const st = store.exercise(e.id).status;
      return `<li class="ex-item st-${st}"><a href="#/ex/${e.id}"><span class="ico" aria-hidden="true">${STATUS_ICON[st]}</span><span class="t">${i + 1}. ${esc(e.title)}</span><span class="meta">${TYPE_LABEL[e.type]} · ${e.minutes} хв</span></a></li>`;
    }).join('');
    const pct = Math.round((p.done / p.total) * 100);
    return `${modHead}<section class="day">
      <h2>${dayLabel(day)}. ${esc(day.title)}</h2>
      <div class="progress" role="progressbar" aria-valuenow="${p.done}" aria-valuemax="${p.total}"><div style="width:${pct}%"></div></div>
      <p class="pmeta">${p.done} з ${p.total} вправ · ${p.done >= 3 ? 'мінімум дня виконано ✓' : `до мінімуму дня: ${3 - p.done}`}</p>
      <ol class="ex-list">${items}</ol>
    </section>`;
  }).join('');
  const tr = state.tracks[state.track];
  const tabs = TRACKS.map((t) => `<button class="tab${t.key === state.track ? ' on' : ''}" role="tab" aria-selected="${t.key === state.track}" data-act="track" data-track="${t.key}" data-testid="track-${t.key}">${esc(t.title)}</button>`).join('');
  $app.innerHTML = `
    <header class="top"><div class="brand">Vmiko</div><div class="db-status" data-testid="db-status">${tr.needsDb ? dbStatusText() : ''}</div></header>
    <nav class="tracks" role="tablist" aria-label="Трек">${tabs}</nav>
    <main class="home" data-track="${state.track}">
      <p class="module">${esc(tr.moduleTitle)}</p>
      ${state.track === 'ai' ? libraryLinkHtml() : ''}
      ${cont}
      ${days}
      <footer class="foot">
        <div class="settings" data-testid="settings">
          <button class="btn" data-act="export" data-testid="export">Зберегти прогрес у файл</button>
          <button class="btn" data-act="import" data-testid="import">Відновити з файлу</button>
        </div>
        <button class="btn link" data-act="reset">Скинути прогрес</button>
        <p class="sig">CoLaba Production</p>
      </footer>
    </main>`;
}

// Повертає HTML (у стані error — з кнопкою «Спробувати ще»); вставляти через innerHTML.
const DB_STAGE = { start: 'готуюсь', engine: 'завантажую рушій бази', 'engine-init': 'запускаю PostgreSQL', data: 'завантажую дані', import: 'імпортую таблиці (лише перший раз)', verify: 'перевіряю базу на пристрої' };
const fmtMb = (b) => (b / 1048576).toFixed(1).replace('.', ',');
function dbStatusText() {
  const p = state.dbProgress;
  switch (state.dbStatus) {
    case 'loading': {
      let s = 'База завантажується' + (p && DB_STAGE[p.stage] ? ': ' + DB_STAGE[p.stage] : '') + '…';
      if (p && p.loaded > 0) s += p.total >= p.loaded ? ` ${fmtMb(p.loaded)} з ${fmtMb(p.total)} МБ (${Math.floor((p.loaded / p.total) * 100)}%)` : ` ${fmtMb(p.loaded)} МБ`;
      return esc(s);
    }
    case 'restarting': return esc(p && p.attempt ? `База перезапускається (спроба ${p.attempt + 1} з 3)…` : 'База перезапускається…');
    case 'ready': return esc(`База готова · ${state.dbInfo ? (state.dbInfo.timings.total / 1000).toFixed(1) + ' с' + (state.dbInfo.fromCache ? ' (з пристрою)' : '') : ''}`);
    case 'error': {
      const e = state.dbError || {};
      const why = e.code === 'stall' ? 'завантаження зупинилось (повільна або перервана мережа)'
        : e.code === 'network' || (typeof navigator !== 'undefined' && navigator.onLine === false) ? 'немає з\'єднання з інтернетом'
        : e.code === 'http' ? 'сервер не віддав файл (' + (e.message || '') + ')'
        : (e.message || 'невідома помилка');
      return `${esc('База не завантажилась: ' + why + '.')} <button class="btn" style="margin-top:6px" data-act="db-retry" data-testid="db-retry">Спробувати ще</button>`;
    }
    default: return '';
  }
}

// ------------------------------------------------------------------ рендер: вправа
function renderExercise(id) {
  const ref = state.byId.get(id);
  if (!ref) { location.hash = '#/'; return; }
  const { day, idx } = ref;
  const ex = day.exercises[idx];
  if (ex.type === 'lesson') { renderLesson(ref, ex); return; }
  const st = store.exercise(id);
  if (st.status === 'not_started') store.updateExercise(id, { status: 'in_progress' });
  const cur = store.get().current;
  if (!cur || cur.exerciseId !== id) store.setCurrent(day.id, id);
  const p = dayProgress(day);
  const passed = store.exercise(id).status === 'passed';

  let body = '';
  if (ex.type === 'card') body = cardBody(ex);
  else if (ex.type === 'choice') body = choiceBody(ex);
  else if (ex.type === 'sql') body = sqlBody(ex);
  else if (ex.type === 'parsons') body = parsonsBody(ex);
  else if (ex.type === 'milestone') body = milestoneBody(ex);
  else if (ex.type === 'prompt') body = promptBody(ex);

  const next = nextUnpassed(day, idx);
  const done = passed ? `<section class="done" data-testid="done">
      <p class="ok">✓ Вправу зараховано</p>
      ${ex.success ? `<p>${md(ex.success)}</p>` : ''}
      ${next ? `<a class="btn primary big" href="#/ex/${next.id}" data-testid="next">Далі</a>` : `<p>${dayLabel(day)} завершено! 🎉</p><a class="btn primary big" href="#/">До плану</a>`}
    </section>` : '';

  $app.innerHTML = `
    <header class="top ex-top">
      <a class="back" href="#/" aria-label="До плану">←</a>
      <div class="ex-pos">${dayLabel(day)} · ${idx + 1} / ${day.exercises.length}</div>
      <div class="db-status small">${state.dbStatus === 'ready' || !state.tracks[ref.track].needsDb ? '' : dbStatusText()}</div>
    </header>
    <div class="progress thin"><div style="width:${Math.round((p.done / p.total) * 100)}%"></div></div>
    <main class="exercise type-${ex.type}" data-ex="${ex.id}">
      ${ex.project ? `<p class="ex-project" data-testid="project">${esc(ex.project)}</p>` : ''}
      ${factsHtml(ex)}
      <p class="ex-kind">${TYPE_LABEL[ex.type]} · ~${ex.minutes} хв · <span class="st">${STATUS_LABEL[store.exercise(id).status]}</span></p>
      <h1>${esc(ex.title)}</h1>
      ${body}
      ${done}
    </main>`;
  if (ex.type === 'sql') {
    const ta = $app.querySelector('textarea.sql');
    syncEditor(ta); // не фокусуємо автоматично на телефоні — клавіатура закриває екран
  }
}

function optionsHtml(ex, options, chosen, revealed) {
  // Порядок показу перемішується стабільно за id вправи; data-i лишається індексом у файлі, тож збережений вибір і перевірка не ламаються.
  const order = shuffled(options.map((o, i) => [o, i]), ex.id + ':opts');
  return `<div class="options" role="radiogroup">${order.map(([o, i]) => {
    const sel = chosen === i;
    let cls = 'opt';
    if (sel) cls += ' sel';
    if (revealed && sel) cls += o.correct ? ' right' : ' wrong';
    return `<button class="${cls}" role="radio" aria-checked="${sel}" data-act="choose" data-i="${i}">${md(o.text)}</button>
      ${revealed && sel ? `<p class="explain ${o.correct ? 'right' : 'wrong'}">${md(o.explain)}</p>` : ''}`;
  }).join('')}</div>`;
}

function cardBody(ex) {
  const st = store.exercise(ex.id);
  const screen = Math.min(st.screen || 0, ex.screens.length);
  if (screen < ex.screens.length) {
    return `<div class="card-screen"><p>${mdc(ex.screens[screen], ex)}</p></div>
      <div class="dots">${ex.screens.map((_, i) => `<span class="${i === screen ? 'on' : ''}"></span>`).join('')}<span class="${screen === ex.screens.length ? 'on' : ''}">?</span></div>
      <div class="actions">${screen > 0 ? '<button class="btn" data-act="screen-prev">Назад</button>' : ''}<button class="btn primary" data-act="screen-next" data-testid="screen-next">Далі</button></div>`;
  }
  const q = ex.question;
  return `<div class="q"><p>${mdc(q.prompt, ex)}</p>${optionsHtml(ex, q.options, st.choice, st.revealed)}</div>
    <div class="actions"><button class="btn" data-act="screen-prev">Назад до картки</button>
    ${st.status !== 'passed' ? `<button class="btn primary" data-act="check-choice" ${st.choice == null ? 'disabled' : ''}>Перевірити</button>` : ''}</div>`;
}

/** Підсумкова картка модуля: екрани як у картки, наприкінці бейдж і кнопка-завершення (без питання). */
function milestoneBody(ex) {
  const st = store.exercise(ex.id);
  const screen = Math.min(st.screen || 0, ex.screens.length);
  if (screen < ex.screens.length) {
    return `<div class="card-screen"><p>${mdc(ex.screens[screen], ex)}</p></div>
      <div class="dots">${ex.screens.map((_, i) => `<span class="${i === screen ? 'on' : ''}"></span>`).join('')}<span class="${screen === ex.screens.length ? 'on' : ''}">★</span></div>
      <div class="actions">${screen > 0 ? '<button class="btn" data-act="screen-prev">Назад</button>' : ''}<button class="btn primary" data-act="screen-next" data-testid="screen-next">Далі</button></div>`;
  }
  return `<div class="badge" data-testid="badge"><div class="badge-ico" aria-hidden="true">★</div><p class="badge-title">${esc(ex.badge.title)}</p>${ex.badge.text ? `<p class="badge-text">${esc(ex.badge.text)}</p>` : ''}</div>
    <div class="actions"><button class="btn" data-act="screen-prev">Назад</button>
    ${st.status !== 'passed' ? `<button class="btn primary" data-act="complete" data-testid="complete">${esc(ex.cta)}</button>` : ''}</div>`;
}

/*
 * Вправа «Напиши промпт». Текст учня зберігається в поле code (як SQL-код: обрізання до CODE_MAX,
 * злиття вкладок). Результат перевірки — у review: { source: 'mentor'|'self', criteria: [{ok, note}], tip, passed, attempt }.
 * Самоперевірка (self): учень бачить зразок і сам відмічає критерії — режим без мережі.
 */
function promptBody(ex) {
  const st = store.exercise(ex.id);
  const text = st.code != null ? st.code : '';
  const passed = st.status === 'passed';
  const min = minCharsOf(ex);
  const len = promptLength(text);
  // context — готовий текст (лист, відповідь ШІ, SMS), з яким працює учень; його зручно скопіювати в промпт
  const task = `<p class="prompt">${mdc(ex.task, ex)}</p>${ex.context ? `<section class="ctx" data-testid="context"><p class="lbl">Текст, з яким працюєш:</p><pre class="prm-ro">${esc(ex.context)}</pre>${copyBtn(ex.context, 'Скопіювати текст')}</section>` : ''}`;
  if (passed) {
    return `${task}
      <p class="lbl">Твій промпт:</p><pre class="prm-ro" data-testid="prm-mine">${esc(st.solution || text)}</pre>
      ${reviewHtml(ex, st.review)}
      <section class="sample" data-testid="sample"><p class="lbl">Ось як можна було:</p><pre class="prm-ro">${esc(ex.sample)}</pre>${copyBtn(ex.sample, 'Скопіювати зразок')}</section>
      ${libraryBoxHtml(ex, st)}`;
  }
  const self = state.selfCheck[ex.id];
  return `${task}
    <textarea class="prm" rows="7" data-testid="prm-input" aria-label="Твій промпт" placeholder="Напиши тут повідомлення для чат-асистента…" ${self ? 'readonly' : ''}>${esc(text)}</textarea>
    <p class="prm-count muted" data-testid="prm-count">${len} ${plural(len, 'знак', 'знаки', 'знаків')}${len < min ? ` · треба щонайменше ${min}` : ''}</p>
    ${forbiddenWarnHtml(state.forbiddenWarn[ex.id])}
    ${self ? selfCheckHtml(ex, self) : `<div class="actions"><button class="btn primary" data-act="check-prompt" data-testid="check" ${promptReady(ex, text) && !state.busy ? '' : 'disabled'}>Перевірити</button></div>`}
    ${self ? '' : reviewHtml(ex, st.review)}
    ${hintsHtml(ex)}`;
}

/** Позначка дати фактів про сервіси (М4): функції асистентів змінюються швидше за курс. */
function factsHtml(ex) {
  const f = factsInfo(ex);
  if (!f) return '';
  return `<p class="facts${f.stale ? ' stale' : ''}" data-testid="facts">${f.stale ? '⚠ ' : 'ℹ '}Факти про сервіси — станом на ${f.date}.${f.stale ? ' Відтоді минуло понад 3 місяці: назви функцій і тарифи могли змінитися, звір із самим застосунком.' : ''}</p>`;
}

/** Після зарахування вправи з saveAs: промпт уже в бібліотеці (додається сам) — або кнопка повернути. */
function libraryBoxHtml(ex, st) {
  if (!ex.saveAs) return '';
  return st.saved
    ? `<section class="lib-box" data-testid="lib-box"><p>✓ Промпт збережено в <a href="#/library" data-testid="lib-link">моїй бібліотеці</a> як «${esc(st.saved.title)}».</p><button class="btn link" data-act="lib-remove" data-id="${esc(ex.id)}">Прибрати з бібліотеки</button></section>`
    : `<section class="lib-box" data-testid="lib-box"><button class="btn" data-act="lib-add" data-testid="lib-add">Додати в мою бібліотеку промптів</button></section>`;
}

/** Записати промпт у бібліотеку (поле saved стану вправи: зливається між вкладками й експортується з прогресом). */
function saveToLibrary(ex) {
  const st = store.exercise(ex.id);
  const text = st.solution || st.code || '';
  if (!ex.saveAs || !text.trim()) return;
  store.updateExercise(ex.id, { saved: { title: ex.saveAs, text, at: new Date().toISOString() } });
}

function libraryLinkHtml() {
  const n = Object.values(store.get().exercises).filter((x) => x && x.saved && x.saved.text).length;
  return `<a class="btn lib-link" href="#/library" data-testid="library">📚 Моя бібліотека промптів${n ? ` (${n})` : ''}</a>`;
}

/** Сторінка «Моя бібліотека промптів»: усе, що зібрано з вправ із saveAs, у порядку курсу. */
function renderLibrary() {
  const items = [];
  for (const day of (state.tracks.ai || { days: [] }).days) {
    for (const e of day.exercises) {
      const sv = store.get().exercises[e.id] && store.get().exercises[e.id].saved;
      if (sv && sv.text) items.push({ e, day, sv });
    }
  }
  const all = items.map(({ sv }) => `## ${sv.title}\n\n${sv.text}`).join('\n\n');
  const list = items.map(({ e, day, sv }) => `<section class="lib-item" data-testid="lib-item">
      <h2>${esc(sv.title)}</h2><p class="muted">${dayLabel(day)} · <a href="#/ex/${e.id}">до вправи</a></p>
      <pre class="prm-ro">${esc(sv.text)}</pre>
      <div class="actions">${copyBtn(sv.text)}<button class="btn link" data-act="lib-remove" data-id="${esc(e.id)}">Прибрати</button></div></section>`).join('');
  $app.innerHTML = `
    <header class="top ex-top"><a class="back" href="#/" aria-label="До плану">←</a><div class="ex-pos">Моя бібліотека промптів</div></header>
    <main class="home library">
      ${items.length ? `<p class="muted">Промпти з практик, які варто тримати під рукою: ${items.length}. Нові з'являються самі, щойно зараховуєш вправу з шаблоном (М3 день 5, М5, фінальний проєкт М6).</p>
        <div class="actions">${copyBtn(all, 'Скопіювати всю бібліотеку')}</div>${list}`
      : `<p class="muted" data-testid="lib-empty">Тут поки порожньо. Бібліотека збирається сама: щойно зарахуєш практику з шаблоном (М3 день 5, модуль М5, фінальний проєкт М6), твій промпт з'явиться тут.</p>`}
    </main>`;
}

/** Локально знайдені заборонені дані: що прибрати перед перевіркою (спроба не рахується). */
function forbiddenWarnHtml(hits) {
  if (!hits || !hits.length) return '';
  return `<div class="verdict bad" data-testid="forbidden-warn">Перш ніж перевіряти, прибери з промпту:<ul>${hits.map((h) => `<li><b>${esc(h.label)}</b> — знайдено «${esc(h.found)}»</li>`).join('')}</ul>Заміни їх позначками на кшталт [ім'я], [номер].</div>`;
}

function reviewHtml(ex, r) {
  if (!r || !Array.isArray(r.criteria)) return '';
  const li = (label, it) => `<li class="crit ${it.ok ? 'ok' : 'no'}"><span class="ico" aria-hidden="true">${it.ok ? '✓' : '✗'}</span><span><b>${label}</b>${it.note ? `<br><span class="note">${esc(it.note)}</span>` : ''}</span></li>`;
  const items = ex.rubric.map((c, i) => li(esc(c), r.criteria[i] || {})).join('')
    + forbiddenOf(ex).map((f, i) => li(`Немає: ${esc(f.label)}`, (r.forbidden || [])[i] || {})).join('');
  const who = r.source === 'self' ? 'Твоя самоперевірка' : 'Оцінка наставника (ШІ)';
  const head = r.passed ? '✓ Зараховано' : (r.attempt >= LENIENT_FROM_ATTEMPT - 1 ? '✗ Ще не все — з третьої спроби вистачить усіх критеріїв, крім одного' : '✗ Ще не все — доповни промпт і перевір знову');
  return `<section class="review ${r.passed ? 'ok' : 'bad'}" data-testid="review">
    <p class="review-head">${esc(head)} <span class="muted">· ${esc(who)}</span></p>
    <ol class="crits">${items}</ol>
    ${r.tip ? `<p class="tip"><b>Порада:</b> ${md(r.tip)}</p>` : ''}</section>`;
}

/** Самоперевірка: зразок + чекбокси критеріїв. Стан відміток — лише в пам'яті сторінки, доки учень не підтвердить. */
function selfCheckHtml(ex, self) {
  const boxes = ex.rubric.map((c, i) => `<li><label><input type="checkbox" data-act="self-tick" data-i="${i}" ${self.ticks[i] ? 'checked' : ''}> ${esc(c)}</label></li>`).join('')
    + forbiddenOf(ex).map((f, i) => `<li><label class="must"><input type="checkbox" data-act="self-tick-f" data-i="${i}" ${self.ticksF[i] ? 'checked' : ''}> У моєму промпті <b>немає</b>: ${esc(f.label)}</label></li>`).join('');
  return `<section class="selfcheck" data-testid="selfcheck">
    ${self.reason ? `<p class="muted">${esc(self.reason)}</p>` : ''}
    <p class="lbl">Порівняй свій промпт зі зразком:</p><pre class="prm-ro" data-testid="sample">${esc(ex.sample)}</pre>
    <p class="lbl">Відміть, що є у <b>твоєму</b> промпті:</p><ol class="ticks">${boxes}</ol>
    <div class="actions"><button class="btn" data-act="self-cancel">Повернутися до тексту</button>
    <button class="btn primary" data-act="self-submit" data-testid="self-submit">Готово</button></div></section>`;
}

function miniTable(t) {
  return `<div class="tbl-wrap"><table class="res"><thead><tr>${t.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>${t.rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function choiceBody(ex) {
  const st = store.exercise(ex.id);
  const sandbox = ex.sandbox ? `<div class="sandbox"><pre class="sql-ro">${esc(ex.sandbox)}</pre>
      <button class="btn" data-act="run-sandbox" ${state.dbStatus !== 'ready' ? 'disabled' : ''}>▶ Запустити</button>
      ${resultHtml(state.runResults[ex.id])}</div>` : '';
  return `<p class="prompt">${mdc(ex.prompt, ex)}</p>
    ${ex.table ? miniTable(ex.table) : ''}
    ${sandbox}
    ${optionsHtml(ex, ex.options, st.choice, st.revealed)}
    <div class="actions">${st.status !== 'passed' ? `<button class="btn primary" data-act="check-choice" ${st.choice == null ? 'disabled' : ''} data-testid="check">Перевірити</button>` : ''}</div>`;
}

const KEYWORDS = ['SELECT', '*', ',', 'FROM', 'WHERE', 'AND', 'OR', "' '", '=', '>', '<', 'LIMIT', '( )', ';',
  'IN', 'BETWEEN', 'ILIKE', 'IS NULL', 'ORDER BY', 'DESC', 'AS', 'COUNT(*)', 'SUM', 'AVG', 'GROUP BY', 'HAVING'];

function sqlBody(ex) {
  const st = store.exercise(ex.id);
  const code = st.code != null ? st.code : (ex.starter || '');
  const ready = state.dbStatus === 'ready';
  return `<p class="prompt">${md(ex.prompt)}</p>
    ${editorHtml(code, 'spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" data-testid="editor" aria-label="SQL-редактор"', esc)}
    <div class="kbar" aria-label="Ключові слова">${KEYWORDS.map((k) => `<button class="k" data-act="kw" data-k="${esc(k)}">${esc(k)}</button>`).join('')}</div>
    <div class="actions">
      <button class="btn" data-act="run" ${ready && !state.busy ? '' : 'disabled'} data-testid="run">▶ Запустити</button>
      ${st.status !== 'passed' ? `<button class="btn primary" data-act="check-sql" ${ready && !state.busy ? '' : 'disabled'} data-testid="check">Перевірити</button>` : ''}
    </div>
    ${checkHtml(ex.id)}
    ${resultHtml(state.runResults[ex.id])}
    ${hintsHtml(ex)}`;
}

function parsonsBody(ex) {
  const st = store.exercise(ex.id);
  const all = shuffled([...ex.blocks, ...ex.distractors], ex.id);
  const chosen = st.parsons || [];
  const pool = all.filter((b) => !chosen.includes(b));
  const sql = chosen.join(' ');
  const ready = state.dbStatus === 'ready';
  return `<p class="prompt">${md(ex.prompt)}</p>
    <p class="lbl">Твій запит:</p>
    <div class="p-answer" data-testid="p-answer">${chosen.length ? chosen.map((b, i) => `<button class="blk in" data-act="p-out" data-i="${i}">${esc(b)}</button>`).join('') : '<span class="ph">Торкайся блоків нижче по черзі</span>'}</div>
    <p class="lbl">Блоки:</p>
    <div class="p-pool">${pool.map((b) => `<button class="blk" data-act="p-in" data-b="${esc(b)}">${esc(b)}</button>`).join('')}</div>
    <div class="actions">
      <button class="btn" data-act="p-clear" ${chosen.length ? '' : 'disabled'}>Очистити</button>
      <button class="btn" data-act="run" data-sql="parsons" ${ready && chosen.length && !state.busy ? '' : 'disabled'}>▶ Запустити</button>
      ${st.status !== 'passed' ? `<button class="btn primary" data-act="check-parsons" ${ready && chosen.length && !state.busy ? '' : 'disabled'} data-testid="check">Перевірити</button>` : ''}
    </div>
    ${sql ? `<pre class="sql-ro small">${esc(sql)}</pre>` : ''}
    ${checkHtml(ex.id)}
    ${resultHtml(state.runResults[ex.id])}
    ${hintsHtml(ex)}`;
}

function checkHtml(id) {
  const c = state.checkResults[id];
  if (!c) return '';
  if (c.pending) return '<div class="verdict pending">Перевіряю на видимих і перевірочних даних…</div>';
  if (c.ok) return `<div class="verdict ok" data-testid="verdict">✓ ${esc(c.message)}</div>`;
  const err = c.error ? `<p class="pg-hint">${esc(explainPgError(c.error))}</p><pre class="pg-err">${esc(c.error)}</pre>` : '';
  return `<div class="verdict bad" data-testid="verdict">✗ ${esc(c.message)}${err}</div>`;
}

function resultHtml(r) {
  if (!r) return '';
  if (r.pending) return '<div class="result pending">Виконую…</div>';
  if (r.timeout) return '<div class="result err">Запит виконувався занадто довго і був зупинений. Можливо, бракує умови або LIMIT. База перезапускається.</div>';
  if (!r.ok) return `<div class="result err"><p class="pg-hint">${esc(explainPgError(r.error))}</p><pre class="pg-err">${esc(r.error)}</pre></div>`;
  const head = r.fields.map((f) => `<th>${esc(f.name)}</th>`).join('');
  const fmt = (v) => {
    if (v === null) return '<span class="null">NULL</span>';
    if (v instanceof Date) return esc(v.toISOString().replace('T00:00:00.000Z', '').replace('T', ' ').replace('.000Z', ''));
    return esc(v);
  };
  const rows = r.rows.map((row) => `<tr>${row.map((v) => `<td>${fmt(v)}</td>`).join('')}</tr>`).join('');
  return `<div class="result" data-testid="result"><p class="rmeta">${r.rowCount} ${plural(r.rowCount, 'рядок', 'рядки', 'рядків')} · ${r.fields.length} ${plural(r.fields.length, 'колонка', 'колонки', 'колонок')} · ${r.ms} мс${r.truncated ? ' · показано перші 200' : ''}</p>
    <div class="tbl-wrap"><table class="res"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div></div>`;
}
function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function hintsHtml(ex) {
  const st = store.exercise(ex.id);
  if (st.status === 'passed') return '';
  const av = hintAvailability(ex, st);
  const texts = state.hintTexts[ex.id] || {};
  const shownList = [];
  const maxShown = Math.min(st.hintsShown || 0, av.length);
  for (let l = 1; l <= maxShown; l++) {
    if (l === AI_LEVEL) {
      // Рівень 4 — ШІ дивиться на код учня; текст не зберігаємо між сесіями, лише в пам'яті сторінки
      const t = texts[AI_LEVEL];
      if (!t) continue;
      shownList.push(`<li class="hint lvl4"><b>Наставник (ШІ):</b> ${md(t)}</li>`);
      continue;
    }
    const t = (ex.hints || [])[l - 1];
    shownList.push(`<li class="hint lvl${l}"><b>Підказка ${l}${l === 3 ? ' (приклад)' : ''}:</b> ${md(t)}</li>`);
  }
  // Повідомлення наставника показуємо й тоді, коли рівень 4 НЕ зарахований показаним
  // (ліміт, бюджет, порожня відповідь, помилка в еталоні вправи): інакше учень не побачив би
  // нічого, а кнопка лишилася б єдиною реакцією на натискання.
  if (texts[AI_LEVEL] && maxShown < AI_LEVEL) {
    shownList.push(`<li class="hint lvl4"><b>Наставник (ШІ):</b> ${md(texts[AI_LEVEL])}</li>`);
  }
  const nextLvl = av.find((h) => !h.shown);
  let btn = '';
  if (nextLvl) {
    if (nextLvl.ai) {
      if (nextLvl.unlocked) btn = `<button class="btn link" data-act="hint" data-l="${AI_LEVEL}" data-testid="hint-ai">Запитати наставника (ШІ)</button>`;
      else btn = `<p class="muted">Наставник (ШІ) подивиться на твій код після підказки 3 і ${nextLvl.needAttempts || 2} ${plural(nextLvl.needAttempts || 2, 'спроби', 'спроб', 'спроб')} перевірки.</p>`;
    } else if (nextLvl.unlocked) btn = `<button class="btn link" data-act="hint" data-l="${nextLvl.level}" data-testid="hint">Підказка ${nextLvl.level}${nextLvl.level === 3 ? ': приклад' : ''}</button>`;
    else if (nextLvl.level === 3) btn = `<p class="muted">Підказка 3 (приклад) відкриється після ${nextLvl.needAttempts} ${plural(nextLvl.needAttempts, 'спроби', 'спроб', 'спроб')} перевірки.</p>`;
  } else if (texts[AI_LEVEL] && aiApplies(ex)) {
    btn = `<button class="btn link" data-act="hint" data-l="${AI_LEVEL}" data-testid="hint-ai">Запитати наставника ще раз</button>`;
  }
  return `<section class="hints"><ol>${shownList.join('')}</ol>${btn}</section>`;
}

// ------------------------------------------------------------------ дії
function currentEx() {
  const el = $app.querySelector('main.exercise');
  if (!el) return null;
  const ref = state.byId.get(el.dataset.ex);
  if (!ref) return null;
  const ex = ref.day.exercises[ref.idx];
  return ex.type === 'lesson' && ex.do.kind === 'prompt' && (store.exercise(ex.id).screen || 0) >= 2 ? lessonPrompt(ex) : ex;
}
function rerender() { route(); }

async function onClick(e) {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const act = b.dataset.act;
  if (act === 'reset') {
    if (confirm('Скинути весь прогрес? Знімок поточного стану збережеться в браузері, але краще спершу натисни «Зберегти прогрес у файл».')) { await store.reset(); state.runResults = {}; state.checkResults = {}; rerender(); }
    return;
  }
  if (act === 'export') { exportProgress(); return; }
  if (act === 'import') { importProgress(); return; }
  if (act === 'track') { setTrack(b.dataset.track); rerender(); return; }
  if (act === 'ob-next') { state.onboardStep++; renderOnboarding(); return; }
  if (act === 'ob-skip') { state.onboardStep = 2; renderOnboarding(); return; }
  if (act === 'ob-track') { finishOnboarding(b.dataset.track); return; }
  if (act === 'lib-remove' || act === 'lib-add') {
    const id = b.dataset.id || (currentEx() || {}).id;
    const ref = id && state.byId.get(id);
    if (!ref) return;
    const ex = ref.day.exercises[ref.idx];
    if (act === 'lib-add') saveToLibrary(ex);
    else store.updateExercise(id, { saved: null });
    rerender();
    return;
  }
  if (act === 'copy') {
    const ok = await copyText(b.dataset.copy || '');
    const was = b.textContent;
    b.textContent = ok ? 'Скопійовано ✓' : 'Не вдалося — виділи й скопіюй вручну';
    b.classList.toggle('done', ok);
    setTimeout(() => { b.textContent = was; b.classList.remove('done'); }, 1600);
    return;
  }
  if (act.startsWith('pl-')) { onPlacement(act, b); return; }
  if (act.startsWith('ls-')) { onLesson(act, b); return; }
  const ex = currentEx();
  if (!ex) return;
  const st = store.exercise(ex.id);
  switch (act) {
    case 'screen-next': store.updateExercise(ex.id, { screen: Math.min((st.screen || 0) + 1, ex.screens.length) }); rerender(); break;
    case 'screen-prev': store.updateExercise(ex.id, { screen: Math.max((st.screen || 0) - 1, 0) }); rerender(); break;
    case 'choose':
      if (st.status === 'passed') return;
      store.updateExercise(ex.id, { choice: Number(b.dataset.i), revealed: false });
      rerender(); break;
    case 'check-choice': {
      const opts = ex.type === 'card' ? ex.question.options : ex.options;
      const ok = !!(opts[st.choice] && opts[st.choice].correct);
      store.updateExercise(ex.id, { revealed: true, attempts: (st.attempts || 0) + 1, status: ok ? 'passed' : 'needs_retry', ...(ok ? { passedAt: new Date().toISOString() } : {}) });
      rerender(); break;
    }
    case 'complete': // підсумкова картка (milestone): зараховується натисканням кнопки
      if (ex.type === 'milestone' && st.status !== 'passed') { store.updateExercise(ex.id, { attempts: (st.attempts || 0) + 1, status: 'passed', passedAt: new Date().toISOString() }); rerender(); }
      break;
    case 'check-prompt': await checkPrompt(ex, promptText(ex)); break;
    case 'self-tick': {
      const sc = state.selfCheck[ex.id];
      if (sc) sc.ticks[Number(b.dataset.i)] = b.checked;
      return; // чекбокс сам показує стан — без перемальовування
    }
    case 'self-tick-f': {
      const sc = state.selfCheck[ex.id];
      if (sc) sc.ticksF[Number(b.dataset.i)] = b.checked;
      return;
    }
    case 'self-cancel': delete state.selfCheck[ex.id]; rerender(); break;
    case 'self-submit': submitSelfCheck(ex); break;
    case 'kw': insertKeyword(b.dataset.k); break;
    case 'run': await runSql(ex, b.dataset.sql === 'parsons' ? (st.parsons || []).join(' ') : editorCode(ex)); break;
    case 'run-sandbox': await runSql(ex, ex.sandbox); break;
    case 'check-sql': await checkSql(ex, editorCode(ex)); break;
    case 'check-parsons': await checkSql(ex, (st.parsons || []).join(' ')); break;
    case 'p-in': if (st.status !== 'passed') { store.updateExercise(ex.id, { parsons: [...(st.parsons || []), b.dataset.b] }); delete state.checkResults[ex.id]; rerender(); } break;
    case 'p-out': if (st.status !== 'passed') { const a = (st.parsons || []).slice(); a.splice(Number(b.dataset.i), 1); store.updateExercise(ex.id, { parsons: a }); delete state.checkResults[ex.id]; rerender(); } break;
    case 'p-clear': if (st.status !== 'passed') { store.updateExercise(ex.id, { parsons: [] }); delete state.checkResults[ex.id]; rerender(); } break;
    case 'hint': {
      const level = Number(b.dataset.l);
      if (level === AI_LEVEL) {
        if (state.busy) return;
        state.busy = true; b.disabled = true; b.textContent = 'Наставник дивиться твій код…';
        try {
          const h = await getHint(ex, level, { code: mentorCode(ex, st), attempts: st.attempts, lastCheck: state.checkResults[ex.id] });
          state.hintTexts[ex.id] = { ...(state.hintTexts[ex.id] || {}), [AI_LEVEL]: h.text };
          // Ліміт, бюджет, порожня відповідь, таймаут: рівень 4 не вважається показаним і
          // звернення не рахується — учень зможе натиснути ще раз (текст усе одно видно).
          if (!h.error) store.updateExercise(ex.id, { hintsShown: Math.max(st.hintsShown || 0, AI_LEVEL), aiAsks: (st.aiAsks || 0) + 1 });
        } finally { state.busy = false; }
        rerender(); break;
      }
      const h = await getHint(ex, level, { code: mentorCode(ex, st), attempts: st.attempts, lastCheck: state.checkResults[ex.id] });
      state.hintTexts[ex.id] = { ...(state.hintTexts[ex.id] || {}), [level]: h.text };
      store.updateExercise(ex.id, { hintsShown: Math.max(st.hintsShown || 0, level) });
      rerender(); break;
    }
  }
}

/**
 * Код, який бачить наставник. Для Parsons на сторінці немає textarea, тому editorCode повернув би
 * стартовий код, а не відповідь учня — беремо зібрані блоки, як і перевірка (`check-parsons`).
 */
function mentorCode(ex, st) {
  return ex.type === 'parsons' ? (st.parsons || []).join(' ') : editorCode(ex);
}

function promptText(ex) {
  const ta = $app.querySelector('textarea.prm');
  if (ta) return ta.value;
  const st = store.exercise(ex.id);
  return st.code != null ? st.code : '';
}

/** Записати результат спроби (наставника чи самоперевірки) і статус вправи. */
function applyReview(ex, text, source, criteria, tip, forbidden = []) {
  const st = store.exercise(ex.id);
  const attempt = (st.attempts || 0) + 1;
  const nF = forbiddenOf(ex).length;
  const fOks = forbidden.length === nF ? forbidden.map((c) => c.ok === true) : new Array(nF).fill(false);
  const passed = promptPassed(criteria.map((c) => c.ok === true), ex.rubric.length, attempt, fOks);
  const review = { source, criteria, forbidden, tip: tip || '', passed, attempt };
  store.updateExercise(ex.id, { code: text, attempts: attempt, review, status: passed ? 'passed' : 'needs_retry', ...(passed ? { passedAt: new Date().toISOString(), solution: text } : {}) });
  if (passed && ex.saveAs) saveToLibrary(ex); // «бібліотека збирається сама»
  return review;
}

/** Чому наставник не оцінив — коротко для учня над самоперевіркою. */
const REVIEW_FALLBACK = {
  offline: 'Немає інтернету, тож наставник промпт не оцінить. Перевір себе сам: порівняй зі зразком і чесно відміть критерії.',
  limit: 'Ліміт звернень до наставника на сьогодні вичерпано. Перевір себе сам: порівняй зі зразком і відміть критерії.',
};
const REVIEW_FALLBACK_OTHER = 'Наставник зараз недоступний. Перевір себе сам: порівняй зі зразком і відміть критерії.';

/** «Перевірити»: спершу наставник (ШІ); якщо він недоступний — самоперевірка за зразком. */
async function checkPrompt(ex, text) {
  if (store.exercise(ex.id).status === 'passed' || !promptReady(ex, text) || state.busy) return;
  store.updateExercise(ex.id, { code: text });
  // Заборонені дані за шаблонами вправи ловимо на пристрої: без звернення до ШІ і без спроби.
  const hits = forbiddenHits(ex, text);
  if (hits.length) { state.forbiddenWarn[ex.id] = hits; rerender(); return; }
  delete state.forbiddenWarn[ex.id];
  const attempt = (store.exercise(ex.id).attempts || 0) + 1;
  state.busy = true;
  const btn = $app.querySelector('button[data-act="check-prompt"]');
  if (btn) { btn.disabled = true; btn.textContent = 'Наставник читає твій промпт…'; }
  let r;
  try { r = await reviewPrompt(ex, text, attempt); } finally { state.busy = false; }
  if (r.error) {
    // Звернення не відбулося — спроба не рахується; учень оцінює себе сам.
    openSelfCheck(ex, REVIEW_FALLBACK[r.error] || (r.error === 'captcha_cancelled' ? r.text + ' Можна перевірити себе за зразком.' : REVIEW_FALLBACK_OTHER));
    return;
  }
  applyReview(ex, text, 'mentor', r.criteria, r.tip, r.forbidden || []);
  rerender();
}

function openSelfCheck(ex, reason) {
  state.selfCheck[ex.id] = { ticks: ex.rubric.map(() => false), ticksF: forbiddenOf(ex).map(() => false), reason };
  rerender();
}

function submitSelfCheck(ex) {
  const sc = state.selfCheck[ex.id];
  if (!sc) return;
  const criteria = ex.rubric.map((_, i) => ({ ok: !!sc.ticks[i], note: '' }));
  const forbidden = forbiddenOf(ex).map((_, i) => ({ ok: !!sc.ticksF[i], note: '' }));
  delete state.selfCheck[ex.id];
  applyReview(ex, promptText(ex), 'self', criteria, '', forbidden);
  rerender();
}

function editorCode(ex) {
  const ta = $app.querySelector('textarea.sql');
  if (ta) return ta.value;
  const st = store.exercise(ex.id);
  return st.code != null ? st.code : (ex.starter || '');
}

function insertKeyword(k) {
  const ta = $app.querySelector('textarea.sql');
  if (!ta) return;
  let text = k, caretBack = 0;
  if (k === "' '") { text = "''"; caretBack = 1; }
  else if (k === '( )') { text = '()'; caretBack = 1; }
  else if (/^[A-Z]+$/.test(k)) text = k + ' ';
  else if (k === ',') text = ', ';
  else text = k === '*' ? '* ' : ' ' + k + ' ';
  const s = ta.selectionStart, eIdx = ta.selectionEnd;
  ta.value = ta.value.slice(0, s) + text + ta.value.slice(eIdx);
  const pos = s + text.length - caretBack;
  ta.setSelectionRange(pos, pos);
  ta.focus();
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

async function runSql(ex, sql) {
  state.runResults[ex.id] = { pending: true };
  state.busy = true; rerender();
  try {
    state.runResults[ex.id] = await db.run(sql);
  } catch (e) {
    state.runResults[ex.id] = e.code === 'timeout' ? { timeout: true } : { ok: false, error: e.message };
  }
  state.busy = false; rerender();
}

async function checkSql(ex, sql) {
  const st = store.exercise(ex.id);
  if (st.status === 'passed') return; // зараховане не перевіряємо повторно (інакше статус знизився б)
  // submitted пишеться і в сховище; якщо вкладку закриють посеред перевірки, createProgressStore при старті поверне in_progress
  store.updateExercise(ex.id, { status: 'submitted' });
  state.checkResults[ex.id] = { pending: true };
  state.busy = true; rerender();
  let res;
  try {
    res = await db.check(ex, sql);
  } catch (e) {
    res = { ok: false, message: e.code === 'timeout' ? 'Перевірка тривала занадто довго — запит зупинено. Можливо, він обробляє забагато рядків.' : 'Не вдалося перевірити: ' + e.message };
  }
  state.checkResults[ex.id] = res;
  if (res.stage === 'internal') {
    store.updateExercise(ex.id, { status: 'in_progress' }); // не рахуємо спробу — помилка контенту
  } else {
    store.updateExercise(ex.id, { attempts: (st.attempts || 0) + 1, status: res.ok ? 'passed' : 'needs_retry', ...(res.ok ? { passedAt: new Date().toISOString(), solution: sql } : {}) });
  }
  state.busy = false; rerender();
}

function onInput(e) {
  const pt = e.target.closest('textarea.prm');
  if (pt) { onPromptInput(pt); return; }
  const ta = e.target.closest('textarea.sql');
  if (!ta) return;
  syncEditor(ta);
  const ex = currentEx();
  if (!ex) return;
  const st = store.exercise(ex.id);
  // автозбереження після кожної зміни; статус passed не скидаємо
  store.updateExercise(ex.id, { code: ta.value, status: st.status === 'passed' ? 'passed' : (st.status === 'needs_retry' ? 'needs_retry' : 'in_progress') });
}

/** Промпт: автозбереження + лічильник і кнопка без перемальовування (інакше на телефоні стрибає клавіатура). */
function onPromptInput(ta) {
  const ex = currentEx();
  if (!ex) return;
  const st = store.exercise(ex.id);
  store.updateExercise(ex.id, { code: ta.value, status: st.status === 'passed' ? 'passed' : (st.status === 'needs_retry' ? 'needs_retry' : 'in_progress') });
  if (state.forbiddenWarn[ex.id] && !forbiddenHits(ex, ta.value).length) {
    delete state.forbiddenWarn[ex.id];
    const w = $app.querySelector('[data-testid=forbidden-warn]'); if (w) w.remove();
  }
  const len = promptLength(ta.value), min = minCharsOf(ex);
  const cnt = $app.querySelector('[data-testid=prm-count]');
  if (cnt) cnt.textContent = `${len} ${plural(len, 'знак', 'знаки', 'знаків')}${len < min ? ` · треба щонайменше ${min}` : ''}`;
  const btn = $app.querySelector('button[data-act="check-prompt"]');
  if (btn) btn.disabled = !promptReady(ex, ta.value) || state.busy;
}

// ------------------------------------------------------------------ курс за рівнями (трек ШІ, з 05.12.2026)
// Курс → рівні → розділи → уроки. Урок (type: 'lesson') — рівно три екрани без гортання:
// 1 «Ситуація» (виклик з вибором), 2 «Прийом» (одна ідея, було → стало), 3 «Твій хід» (промпт або вибір).
const LEVEL_NAMES = ['Старт', 'Користувач', 'Впевнений', 'Профі'];
function aiPath() { try { return parsePath(localStorage.getItem(PATH_KEY)); } catch { return null; } }
function saveAiPath(p) { try { localStorage.setItem(PATH_KEY, JSON.stringify(p)); } catch { /* приватний режим — спитаємо ще раз */ } }
const sectionDay = (id) => state.tracks.ai.days.find((d) => d.id === id) || null;

/** Розділи треку в порядку шляху: спершу від стартового рівня вгору, потім нижчі (на повторення). */
function pathSections(path) {
  const lv = state.tracks.ai.levels;
  const start = path ? path.start : 0;
  const order = [...lv.filter((l) => l.n >= start), ...lv.filter((l) => l.n < start)];
  return order.flatMap((l) => l.sections.map((s) => ({ ...s, level: l.n, day: s.file ? sectionDay(s.id) : null })));
}
/** Куди веде «Продовжити»: поточний урок, інакше перший невиконаний в обов'язкових розділах шляху. */
function courseTarget() {
  const cur = store.get().current;
  if (cur && trackOf(cur.exerciseId) === 'ai') {
    const { day, idx } = state.byId.get(cur.exerciseId);
    if (store.exercise(cur.exerciseId).status !== 'passed') return { day, ex: day.exercises[idx] };
  }
  const secs = pathSections(aiPath()).filter((s) => s.day);
  for (const pass of [false, true]) {
    for (const s of secs) {
      if (!pass && s.optional) continue;
      const n = nextUnpassed(s.day);
      if (n) return { day: s.day, ex: n };
    }
  }
  return null;
}

function renderCourseHome() {
  const tr = state.tracks.ai;
  const path = aiPath();
  const target = courseTarget();
  const tabs = TRACKS.map((t) => `<button class="tab${t.key === state.track ? ' on' : ''}" role="tab" aria-selected="${t.key === state.track}" data-act="track" data-track="${t.key}" data-testid="track-${t.key}">${esc(t.title)}</button>`).join('');
  let hero;
  if (!path) {
    hero = `<section class="c-hero" data-testid="no-path"><h2>З якого рівня почнеш?</h2><p class="muted">5 коротких питань — і курс підлаштується під тебе.</p><a class="btn primary big" href="#/level" data-testid="to-level">Визначити рівень · 1 хв</a></section>`;
  } else if (target) {
    const p = todayPortion(state.days, (id) => store.exercise(id), [target.ex]);
    const fresh = store.exercise(target.ex.id).status === 'not_started';
    hero = `<section class="c-hero" data-testid="today">
      <p class="c-path">Твій шлях: <b>${LEVEL_NAMES[path.start]}</b> → <b>${LEVEL_NAMES[path.goal]}</b> · <a href="#/level" data-testid="change-level">змінити</a></p>
      <p class="c-kicker">${esc(target.day.title)}</p>
      <h2 class="c-next">${esc(target.ex.title)}</h2>
      <p class="muted">${target.ex.minutes} хв · сьогодні ${p.doneMin} з ${p.goal} хв</p>
      <a class="btn primary big" href="#/ex/${target.ex.id}" data-testid="continue">${fresh ? 'Почати урок' : 'Продовжити'}</a>
    </section>`;
  } else {
    hero = `<section class="c-hero" data-testid="today"><h2>Усі готові уроки пройдено ✓</h2><p class="muted">Нові розділи з'являються щотижня. Можна повторити будь-який урок.</p></section>`;
  }
  const levels = tr.levels.map((l) => {
    const inPath = path && l.n >= path.start && l.n <= path.goal;
    const tag = !path ? '' : l.n < path.start ? '<span class="lv-tag">вже вмієш</span>' : l.n > path.goal ? '<span class="lv-tag">далі</span>' : '<span class="lv-tag on">твій шлях</span>';
    const secs = l.sections.map((s) => {
      const day = s.file ? sectionDay(s.id) : null;
      if (!day) return `<li class="sec soon"><span class="sec-ico" aria-hidden="true">·</span><span class="sec-t">${esc(s.title)}<small>${esc(s.desc)}</small></span><span class="sec-m">скоро</span></li>`;
      const pr = dayProgress(day);
      const ico = pr.done === pr.total ? '✓' : pr.done ? '◐' : '○';
      return `<li class="sec${pr.done === pr.total ? ' done' : ''}"><a href="#/s/${s.id}" data-testid="sec-${s.id}"><span class="sec-ico" aria-hidden="true">${ico}</span><span class="sec-t">${esc(s.title)}${s.optional ? ' <em>за бажанням</em>' : ''}<small>${esc(s.desc)}</small></span><span class="sec-m">${pr.done}/${pr.total}</span></a></li>`;
    }).join('');
    return `<section class="lv${inPath ? ' in-path' : ''}" data-testid="level-${l.n}"><h2 class="lv-h"><span class="lv-n">${l.n}</span>${esc(l.title)}${tag}</h2><p class="lv-who">${esc(l.who)}</p><ul class="secs">${secs}</ul></section>`;
  }).join('');
  $app.innerHTML = `
    <header class="top"><div class="brand">Vmiko</div></header>
    <nav class="tracks" role="tablist" aria-label="Трек">${tabs}</nav>
    <main class="home course" data-track="ai">
      ${hero}
      ${levels}
      <footer class="foot">
        <div class="settings" data-testid="settings">
          <button class="btn" data-act="export" data-testid="export">Зберегти прогрес у файл</button>
          <button class="btn" data-act="import" data-testid="import">Відновити з файлу</button>
        </div>
        <button class="btn link" data-act="reset">Скинути прогрес</button>
        <p class="sig">CoLaba Production</p>
      </footer>
    </main>`;
}

function renderSection(id) {
  const day = state.tracks.ai && sectionDay(id);
  if (!day) { location.hash = '#/'; return; }
  if (state.track !== 'ai') setTrack('ai');
  const p = dayProgress(day);
  const next = nextUnpassed(day);
  const items = day.exercises.map((e, i) => {
    const st = store.exercise(e.id).status;
    return `<li class="ex-item st-${st}"><a href="#/ex/${e.id}"><span class="ico" aria-hidden="true">${STATUS_ICON[st]}</span><span class="t">${i + 1}. ${esc(e.title)}${e.final ? ' ★' : ''}</span><span class="meta">${e.minutes} хв</span></a></li>`;
  }).join('');
  $app.innerHTML = `
    <header class="top ex-top"><a class="back" href="#/" aria-label="До курсу">←</a><div class="ex-pos">${esc(day.module)}</div></header>
    <main class="home section-page" data-testid="section">
      <h1>${esc(day.title)}</h1>
      <div class="progress" role="progressbar" aria-valuenow="${p.done}" aria-valuemax="${p.total}"><div style="width:${Math.round((p.done / p.total) * 100)}%"></div></div>
      <p class="pmeta">${p.done} з ${p.total} уроків${day.optional ? ' · розділ за бажанням' : ''}</p>
      ${next ? `<a class="btn primary big" href="#/ex/${next.id}" data-testid="sec-start">${p.done ? 'Продовжити' : 'Почати розділ'}</a>` : '<p class="ok-line">Розділ пройдено ✓</p>'}
      <ol class="ex-list">${items}</ol>
    </main>`;
}

// ---- тест рівня: 5 питань, по одному на екран, потім вибір цілі
function renderPlacement() {
  const tr = state.tracks.ai;
  if (!tr || !tr.placement) { location.hash = '#/'; return; }
  if (!state.place) state.place = { step: 0, answers: [], start: null };
  const pl = state.place;
  const Q = tr.placement;
  let body;
  if (pl.step < Q.length) {
    const q = Q[pl.step];
    body = `<p class="c-kicker">Питання ${pl.step + 1} з ${Q.length}</p><h1>${esc(q.q)}</h1>
      <div class="options">${q.options.map((o, i) => `<button class="opt" data-act="pl-answer" data-i="${i}" data-testid="pl-opt">${esc(o)}</button>`).join('')}</div>`;
  } else {
    const start = pl.start;
    const rec = recommendedGoal(start);
    const goals = [];
    for (let g = Math.max(start, 1); g <= 3; g++) goals.push(g);
    body = `<p class="c-kicker">Твій рівень</p><h1>${start}. ${LEVEL_NAMES[start]}</h1>
      <p class="ob-p">${esc(tr.levels[start].who)}. Почнемо звідси, а нижчі рівні лишаться відкритими для повторення.</p>
      <h2 class="pl-h">До якого рівня хочеш дійти?</h2>
      ${goals.map((g) => `<button class="ob-track${g === rec ? ' rec' : ''}" data-act="pl-goal" data-g="${g}" data-testid="pl-goal-${g}">${g === rec ? '<span class="ob-badge">Радимо</span>' : ''}<strong>${g}. ${LEVEL_NAMES[g]}</strong><span>${esc(tr.levels[g].who)}</span></button>`).join('')}`;
  }
  const dots = `<div class="dots" aria-hidden="true">${[...Q, 0].map((_, i) => `<span class="${i === pl.step ? 'on' : ''}"></span>`).join('')}</div>`;
  $app.innerHTML = `<header class="top ex-top"><a class="back" href="#/" aria-label="До курсу">←</a><div class="ex-pos">Визначаємо рівень</div></header>
    <main class="onboard placement" data-testid="placement">${dots}${body}</main>`;
}
function onPlacement(act, b) {
  const pl = state.place;
  if (!pl) return;
  if (act === 'pl-answer') {
    pl.answers[pl.step] = Number(b.dataset.i);
    pl.step++;
    if (pl.step >= state.tracks.ai.placement.length) pl.start = placementLevel(state.tracks.ai.placement, pl.answers);
    renderPlacement();
  } else if (act === 'pl-goal') {
    saveAiPath({ start: pl.start, goal: Math.max(pl.start, Number(b.dataset.g)) });
    state.place = null;
    setTrack('ai');
    location.hash = '#/';
  }
}

// ---- урок на три екрани
const LS_STEPS = ['Ситуація', 'Прийом', 'Твій хід'];
/** Третій екран уроку як вправа «Напиши промпт»: той самий id, тож прогрес і наставник працюють без змін. */
function lessonPrompt(ex) { return { ...ex.do, id: ex.id, title: ex.title, type: 'prompt', success: ex.success }; }
function chatHtml(c) {
  if (!c.bad) return '';
  return `<div class="chat"><p class="bub me">${esc(c.bad)}</p>${c.badAnswer ? `<p class="bub ai">${esc(c.badAnswer)}</p>` : ''}</div>`;
}
/** Варіанти з миттєвою відповіддю: натиснув — одразу бачиш, чому так чи ні. */
function pickHtml(ex, opts, chosen, act) {
  const order = shuffled(opts.map((o, i) => [o, i]), ex.id + ':' + act);
  return `<div class="options" role="radiogroup">${order.map(([o, i]) => {
    const sel = chosen === i;
    const cls = 'opt' + (sel ? (o.correct ? ' right' : ' wrong') : '');
    return `<button class="${cls}" role="radio" aria-checked="${sel}" data-act="${act}" data-i="${i}">${md(o.text)}</button>${sel ? `<p class="explain ${o.correct ? 'right' : 'wrong'}">${md(o.explain)}</p>` : ''}`;
  }).join('')}</div>`;
}
function lessonScreen(ex, st, screen) {
  if (screen === 0) {
    const c = ex.challenge;
    const ok = st.c1 != null && c.options[st.c1] && c.options[st.c1].correct;
    return `<p class="ls-text">${md(c.situation)}</p>${chatHtml(c)}<p class="ls-q">${md(c.question)}</p>${pickHtml(ex, c.options, st.c1, 'ls-c1')}
      <div class="actions"><button class="btn primary big" data-act="ls-next" data-testid="ls-next" ${ok || st.status === 'passed' ? '' : 'disabled'}>Далі</button></div>`;
  }
  if (screen === 1) {
    const t = ex.trick;
    return `<h2 class="ls-rule">${md(t.rule)}</h2><p class="ls-text">${md(t.text)}</p>
      ${t.before ? `<div class="ba"><p class="ba-l">Було</p><p class="ba-t bad">${esc(t.before)}</p><p class="ba-l">Стало</p><p class="ba-t good">${esc(t.after)}</p></div>` : ''}
      ${t.result ? `<p class="ls-result">→ ${md(t.result)}</p>` : ''}
      <div class="actions"><button class="btn" data-act="ls-prev">Назад</button><button class="btn primary" data-act="ls-next" data-testid="ls-next">${ex.do.kind === 'prompt' ? 'Спробую сам' : 'Перевір себе'}</button></div>`;
  }
  const d = ex.do;
  if (d.kind === 'pick') {
    return `<p class="ls-q">${md(d.question)}</p>${pickHtml(ex, d.options, st.choice, 'ls-pick')}
      ${st.status === 'passed' ? '' : '<div class="actions"><button class="btn" data-act="ls-prev">Назад</button></div>'}`;
  }
  return `${promptBody(lessonPrompt(ex))}${st.status === 'passed' ? '' : '<div class="actions"><button class="btn link" data-act="ls-prev">← до прийому</button></div>'}`;
}
function renderLesson(ref, ex) {
  const { day, idx } = ref;
  const id = ex.id;
  if (store.exercise(id).status === 'not_started') store.updateExercise(id, { status: 'in_progress' });
  const cur = store.get().current;
  if (!cur || cur.exerciseId !== id) store.setCurrent(day.id, id);
  const st = store.exercise(id);
  const passed = st.status === 'passed';
  const screen = passed && st.screen == null ? 2 : Math.min(st.screen || 0, 2);
  const next = day.exercises[idx + 1] || null;
  const done = passed && screen === 2 ? `<section class="done" data-testid="done">
      ${ex.badge ? `<div class="badge-ico" aria-hidden="true">★</div><p class="badge-title">${esc(ex.badge)}</p>` : '<p class="ok">✓ Урок пройдено</p>'}
      ${ex.success ? `<p>${md(ex.success)}</p>` : ''}
      ${next ? `<a class="btn primary big" href="#/ex/${next.id}" data-testid="next">Наступний урок</a>` : `<a class="btn primary big" href="#/" data-testid="next">До курсу</a>`}
      <button class="btn link" data-act="ls-review">Переглянути урок спочатку</button>
    </section>` : '';
  $app.innerHTML = `
    <header class="top ex-top">
      <a class="back" href="#/s/${day.id}" aria-label="До розділу">←</a>
      <div class="ex-pos">${esc(day.title)} · ${idx + 1}/${day.exercises.length}</div>
    </header>
    <div class="steps" aria-hidden="true">${LS_STEPS.map((s, i) => `<span class="${i < screen ? 'past' : i === screen ? 'on' : ''}">${s}</span>`).join('')}</div>
    <main class="exercise lesson type-lesson" data-ex="${id}" data-screen="${screen}">
      <p class="ls-kicker">${screen + 1} · ${LS_STEPS[screen]}</p>
      ${screen === 0 ? `<h1>${esc(ex.title)}</h1>` : ''}
      ${lessonScreen(ex, st, screen)}
      ${done}
    </main>`;
  window.scrollTo(0, 0);
}
function onLesson(act, b) {
  const el = $app.querySelector('main.lesson');
  const ref = el && state.byId.get(el.dataset.ex);
  if (!ref) return;
  const ex = ref.day.exercises[ref.idx];
  const st = store.exercise(ex.id);
  const scr = Math.min(st.screen || 0, 2);
  if (act === 'ls-next') store.updateExercise(ex.id, { screen: Math.min(scr + 1, 2) });
  else if (act === 'ls-prev') store.updateExercise(ex.id, { screen: Math.max(scr - 1, 0) });
  else if (act === 'ls-review') store.updateExercise(ex.id, { screen: 0 });
  else if (act === 'ls-c1') store.updateExercise(ex.id, { c1: Number(b.dataset.i) });
  else if (act === 'ls-pick') {
    if (st.status === 'passed') return;
    const i = Number(b.dataset.i);
    const ok = !!(ex.do.options[i] && ex.do.options[i].correct);
    store.updateExercise(ex.id, { choice: i, revealed: true, attempts: (st.attempts || 0) + 1, status: ok ? 'passed' : 'needs_retry', ...(ok ? { passedAt: new Date().toISOString() } : {}) });
  }
  rerender();
}

// ------------------------------------------------------------------ онбординг (3 екрани, лише для нового учня)
const ONBOARD = [
  { h: 'Vmiko — вчишся, коли робиш', p: 'Уроки по 3–5 хвилин, кожен на три екрани: ситуація, прийом, твоя спроба. Без лекцій і нескінченного гортання.' },
  { h: '30 хвилин на день — і не обовʼязково за раз', p: 'Можна зробити 5 хвилин, піти й повернутися ввечері. Усе зберігається на цьому пристрої, а головна покаже, скільки лишилось на сьогодні.' },
];
function onboarded() { try { return !!localStorage.getItem(ONBOARD_KEY); } catch { return true; } }
function renderOnboarding() {
  const step = state.onboardStep;
  const dots = `<div class="dots" aria-hidden="true">${[0, 1, 2].map((i) => `<span class="${i === step ? 'on' : ''}"></span>`).join('')}</div>`;
  let body;
  if (step < ONBOARD.length) {
    const o = ONBOARD[step];
    body = `<h1>${esc(o.h)}</h1><p class="ob-p">${esc(o.p)}</p>
      <button class="btn primary big" data-act="ob-next" data-testid="ob-next">Далі</button>
      <button class="btn link" data-act="ob-skip" data-testid="ob-skip">Пропустити</button>`;
  } else {
    body = `<h1>З чого почнеш?</h1><p class="ob-p">Трек можна змінити будь-коли вгорі на головній.</p>
      <button class="ob-track rec" data-act="ob-track" data-track="ai" data-testid="ob-track-ai"><span class="ob-badge">Почни з цього</span><strong>Спілкування з ШІ</strong><span>Від першого запиту до профі. Короткий тест покаже, з якого рівня почати.</span></button>
      <button class="ob-track" data-act="ob-track" data-track="sql" data-testid="ob-track-sql"><strong>Дата-аналітик</strong><span>SQL просто в браузері, на справжній базі. Перший модуль — 12 днів.</span></button>`;
  }
  $app.innerHTML = `<header class="top"><div class="brand">Vmiko</div></header>
    <main class="onboard" data-testid="onboard" data-step="${step}">${dots}${body}<p class="sig">CoLaba Production</p></main>`;
}
function finishOnboarding(trackKey) {
  try { localStorage.setItem(ONBOARD_KEY, new Date().toISOString()); } catch { /* приватний режим — покажемо ще раз, не страшно */ }
  setTrack(trackKey);
  state.onboardStep = 0;
  if (state.tracks[trackKey].levels && !aiPath()) { location.hash = '#/level'; return; }
  if (location.hash && location.hash !== '#/') location.hash = '#/'; else rerender();
}

// ------------------------------------------------------------------ воронка
let funnelTimer = null;
/** Події воронки після кожного рендеру — з затримкою, щоб не гальмувати інтерфейс і не слати пачкою на кожен клік. */
function scheduleFunnel() {
  if (!FUNNEL_ENABLED) return;
  clearTimeout(funnelTimer);
  funnelTimer = setTimeout(() => {
    const tracks = {};
    for (const [k, t] of Object.entries(state.tracks)) tracks[k] = { days: t.days };
    funnelTick({ enabled: FUNNEL_ENABLED, tracks, statusOf: (id) => store.exercise(id), device: deviceId(), endpoint: `${SUPABASE_URL}/rest/v1/funnel_events`, apikey: SUPABASE_PUBLISHABLE_KEY });
  }, 1500);
}

// ------------------------------------------------------------------ маршрутизація
function route() {
  const h = location.hash || '#/';
  const m = /^#\/ex\/([\w-]+)/.exec(h);
  // новий учень на головній — спершу онбординг (пряме посилання на вправу відкриваємо одразу)
  if (!m && !h.startsWith('#/library') && !h.startsWith('#/level') && needsOnboarding(onboarded(), store.get().exercises)) { renderOnboarding(); return; }
  // зберегти позицію курсора редактора при перерендері
  const ta = $app.querySelector('textarea.sql, textarea.prm');
  const sel = ta && document.activeElement === ta ? [ta.selectionStart, ta.selectionEnd] : null;
  if (m && state.byId.has(m[1]) && trackOf(m[1]) !== state.track) setTrack(trackOf(m[1]));
  const sm = /^#\/s\/([\w-]+)/.exec(h);
  if (m) renderExercise(m[1]);
  else if (h.startsWith('#/level')) renderPlacement();
  else if (sm) renderSection(sm[1]);
  else if (h.startsWith('#/library')) renderLibrary();
  else renderHome();
  if (sel) { const t2 = $app.querySelector('textarea.sql, textarea.prm'); if (t2) { t2.focus(); t2.setSelectionRange(sel[0], sel[1]); } }
  scheduleFunnel();
}

// ------------------------------------------------------------------ збереження: банер, експорт, імпорт (група А)
const saveNotice = { mode: 'local', probeError: null, brokenDismissed: false };

/** Банер над застосунком, якщо прогрес не зберігається або був пошкоджений. Живе поза #app, тож рендер його не стирає. */
function updateSaveBanner() {
  const err = store.lastError || saveNotice.probeError;
  let msg = '';
  let closable = false;
  if (saveNotice.mode === 'memory') msg = 'Прогрес не зберігається: браузер не дає доступу до сховища (можливо, приватний режим). Перед закриттям збережи прогрес у файл.';
  else if (err) msg = `Прогрес не зберігається: ${describeSaveError(err)}. Збережи прогрес у файл, щоб не втратити зроблене.`;
  else if (store.brokenKey && !saveNotice.brokenDismissed) { msg = `Збережений прогрес був пошкоджений — відновлено те, що вдалося. Оригінал лишився в сховищі браузера (${store.brokenKey}).`; closable = true; }
  let el = document.getElementById('save-warn');
  if (!msg) { if (el) el.remove(); return; }
  if (el && el.dataset.msg === msg) return;
  if (!el) {
    el = document.createElement('div');
    el.id = 'save-warn'; el.className = 'save-warn'; el.setAttribute('role', 'alert'); el.dataset.testid = 'save-warn';
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-banner]');
      if (!b) return;
      if (b.dataset.banner === 'export') exportProgress();
      if (b.dataset.banner === 'close') { saveNotice.brokenDismissed = true; updateSaveBanner(); }
    });
    document.body.prepend(el);
  }
  el.dataset.msg = msg;
  el.innerHTML = `<p>${esc(msg)}</p><div class="save-warn-act"><button class="btn" data-banner="export">Експортувати</button>${closable ? '<button class="btn link" data-banner="close">Закрити</button>' : ''}</div>`;
}

function exportProgress() {
  const data = JSON.stringify(store.exportData(), null, 2);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  a.download = `vmiko-progress-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function importProgress() {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'application/json,.json';
  inp.addEventListener('change', async () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    try {
      if (f.size > 5_000_000) throw new Error('файл завеликий для прогресу Vmiko.');
      const r = store.importData(JSON.parse(await f.text()));
      alert(`Прогрес відновлено з файлу: вправ — ${r.imported}, з них зараховано — ${r.passed}. Те, що вже було зроблено тут, збережено.`);
      rerender();
    } catch (e) {
      alert('Не вдалося відновити прогрес: ' + (e instanceof SyntaxError ? 'файл пошкоджений або це не JSON.' : e.message));
    }
  });
  inp.click();
}

// ------------------------------------------------------------------ треки
let swReady = null, dbStarted = false;
function startDb() {
  if (dbStarted || !db || !swReady) return;
  dbStarted = true;
  state.dbStatus = 'loading';
  swReady.then(() => db.init()).catch((e) => console.error('DB init failed', e));
}
function setTrack(key, { persist = true } = {}) {
  if (!state.tracks[key]) return;
  state.track = key;
  state.days = state.tracks[key].days;
  if (persist) { try { localStorage.setItem(TRACK_KEY, key); } catch { /* не критично */ } }
  if (state.tracks[key].needsDb) startDb();
}
/** «День 3» у SQL-треку; «М2 · День 3» у треку ШІ (там модулі по 5 днів). */
function dayLabel(day) {
  return (String(day.id).startsWith('ai-') ? `${day.module} · ` : '') + `День ${day.day}`;
}

// ------------------------------------------------------------------ старт
async function boot() {
  // Окремо перевіряємо читання і запис: якщо сховище лише переповнене, наявний прогрес усе одно завантажуємо.
  let adapter;
  try {
    localStorage.getItem('vmiko:progress');
    adapter = new LocalStorageAdapter();
    try { localStorage.setItem('vmiko:probe', '1'); localStorage.removeItem('vmiko:probe'); }
    catch (e) { saveNotice.probeError = e; console.warn('localStorage: запис не вдається', e); }
  } catch (e) {
    adapter = new MemoryAdapter(); saveNotice.mode = 'memory';
    console.warn('localStorage недоступний — прогрес не збережеться після закриття', e);
  }
  store = await createProgressStore(adapter); // битий запис не валить старт: нормалізація + копія :broken:
  store.subscribe((s, err, ev) => { if (ev === 'saved') saveNotice.probeError = null; updateSaveBanner(); });
  updateSaveBanner();
  window.addEventListener('pagehide', () => store.flushNow());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') store.flushNow(); });
  if (saveNotice.mode === 'local') {
    // інша вкладка (або PWA) записала прогрес — зливаємо з нашим, щоб не затерти її зарахування
    window.addEventListener('storage', (e) => {
      if (e.key !== null && e.key !== adapter.fullKey('progress')) return;
      store.reloadFromDisk().then((changed) => { if (changed && !$app.querySelector('textarea.sql:focus, textarea.prm:focus')) rerender(); })
        .catch((err) => console.warn('[storage] не вдалося підхопити зміни іншої вкладки', err));
    });
  }

  // Обидва треки вантажимо одразу (усі дні паралельно): «Продовжити» і прогрес мають бути видні без перемикання.
  const getJson = (f) => fetch(f).then((r) => { if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`); return r.json(); });
  await Promise.all(TRACKS.map(async (t) => {
    const index = await getJson(t.index);
    // Формат «рівні → розділи → уроки» (трек ШІ з 05.12.2026): днями рушія стають розділи, у яких є файл.
    const files = index.format === 'levels' ? index.levels.flatMap((l) => l.sections.filter((s) => s.file).map((s) => s.file)) : index.days.map((d) => d.file);
    const days = await Promise.all(files.map((f) => getJson(f)));
    state.tracks[t.key] = { ...t, moduleTitle: index.module || index.track, modules: index.modules || null, days, levels: index.levels || null, placement: index.placement || null };
    days.forEach((day) => day.exercises.forEach((e, idx) => state.byId.set(e.id, { day, idx, track: t.key })));
  }));
  let saved = null;
  try { saved = localStorage.getItem(TRACK_KEY); } catch { /* приватний режим — лишаємо sql */ }
  setTrack(state.tracks[saved] ? saved : 'sql', { persist: false });

  // Service worker — ДО старту БД: тоді воркер БД теж під контролем SW і важкі файли кешуються з першого запиту
  // (без подвійного завантаження, див. docs/decisions.md Р9).
  const perf = new URLSearchParams(location.search).has('perf') ? (await import('./perf.js')).startPerfPanel() : null;
  db = createDb({
    visibleUrl: new URL('data/koshyk_visible.json', location.href).href,
    hiddenUrl: new URL('data/koshyk_hidden.json', location.href).href,
    datasetVersion: state.tracks.sql.days[0].dataset_version, // однакова для всіх днів (перевіряє tools/test_content.js)
    onStatus: (s, info) => {
      if (perf) perf.onStatus(s, info);
      const progressOnly = s === 'loading' && state.dbStatus === 'loading';
      state.dbStatus = s;
      if (s === 'loading' || s === 'restarting') state.dbProgress = info || null;
      if (s === 'ready') { state.dbInfo = info; window.__vmikoDbInfo = info; }
      if (s === 'error') state.dbError = info;
      if (!progressOnly && !$app.querySelector('textarea.sql:focus, textarea.prm:focus')) rerender();
      else {
        // прогрес або курсор у редакторі — не перемальовуємо, лише оновлюємо статус і кнопки
        if (state.tracks[state.track].needsDb) $app.querySelectorAll('.db-status').forEach((el) => { el.innerHTML = dbStatusText(); });
        const ready = s === 'ready' && !state.busy;
        $app.querySelectorAll('button[data-act="run"], button[data-act="check-sql"]').forEach((b) => { b.disabled = !ready; });
      }
    },
  });
  // База (≈8 МБ першого разу) потрібна лише треку «Дата-аналітик»: у треку ШІ стартуємо її,
  // тільки коли учень перейде в SQL (setTrack → startDb).
  swReady = ensureServiceWorker('sw.js').then((sw) => { window.__vmikoSw = sw; return sw; });
  swReady.catch((e) => console.error('SW failed', e));
  if (state.tracks[state.track].needsDb) startDb(); else state.dbStatus = 'idle';
  $app.addEventListener('click', (e) => { if (e.target.closest('[data-act="db-retry"]')) db.retry().catch(() => {}); });

  $app.addEventListener('click', onClick);
  $app.addEventListener('input', onInput);
  $app.addEventListener('keydown', (e) => handleRunShortcut(e, $app));
  window.addEventListener('resize', () => syncEditor($app.querySelector('textarea.sql')));
  window.addEventListener('hashchange', route);
  route();
  window.__vmiko = { store, db, state }; // для автотестів і налагодження

  // service worker реєструється вище, до старту БД (ensureServiceWorker)
}

boot().catch((e) => {
  console.error(e);
  $app.innerHTML = `<main class="fatal"><h1>Не вдалося запустити Vmiko</h1><pre>${esc(e.message)}</pre><p>Спробуйте оновити сторінку.</p></main>`;
});
