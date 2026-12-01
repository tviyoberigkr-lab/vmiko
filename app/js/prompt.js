/*
 * Вправа «Напиши промпт» (трек «Спілкування з ШІ»): чисті правила без DOM, щоб тестувати в Node.
 * Опис типу — docs/ai_course/ДЛЯ_РУШІЯ.md, розділ 2.
 * CoLaba Production
 */

/** Скільки знаків має бути в промпті, щоб кнопка «Перевірити» стала активною. */
export function minCharsOf(ex) {
  return Number.isFinite(ex.minChars) && ex.minChars > 0 ? ex.minChars : 40;
}

/** Довжина без пробілів по краях — саме її бачить учень у лічильнику. */
export function promptLength(text) {
  return String(text ?? '').trim().length;
}

export function promptReady(ex, text) {
  return promptLength(text) >= minCharsOf(ex);
}

/** З якої спроби вистачає всіх критеріїв, крім одного. */
export const LENIENT_FROM_ATTEMPT = 3;

/**
 * Чи зараховано спробу. Правило: виконано всі критерії, або всі, крім одного, починаючи з третьої спроби.
 * @param {boolean[]} oks — по одному на кожен критерій рубрики (у тому ж порядку)
 * @param {number} rubricLen — скільки критеріїв у рубриці (захист від неповної відповіді)
 * @param {number} attempt — номер цієї спроби, з 1
 * @param {boolean[]} forbiddenOks — по одному на пункт forbidden: true = цього в промпті немає
 */
export function promptPassed(oks, rubricLen, attempt, forbiddenOks = []) {
  if (!Array.isArray(oks) || oks.length !== rubricLen || rubricLen < 1) return false;
  // Заборонене (forbidden) має бути відсутнім ЗАВЖДИ — поблажка «всі, крім одного» на нього не діє.
  if (!Array.isArray(forbiddenOks) || forbiddenOks.some((x) => x !== true)) return false;
  const ok = oks.filter((x) => x === true).length;
  if (ok === rubricLen) return true;
  return attempt >= LENIENT_FROM_ATTEMPT && ok >= rubricLen - 1;
}

/** Пункти forbidden (чого НЕ має бути в промпті): [{ label, patterns? }]. */
export function forbiddenOf(ex) {
  return Array.isArray(ex.forbidden) ? ex.forbidden.filter((f) => f && typeof f.label === 'string' && f.label.trim()) : [];
}

/**
 * Локальна перевірка заборонених даних за шаблонами з вправи (без мережі й без ШІ).
 * Повертає [{ label, found }] — що саме знайдено. Поганий шаблон тихо пропускаємо (його ловить validate.py).
 */
export function forbiddenHits(ex, text) {
  const out = [];
  for (const f of forbiddenOf(ex)) {
    for (const pt of f.patterns || []) {
      let m = null;
      try { m = new RegExp(pt, 'iu').exec(String(text ?? '')); } catch { /* поганий шаблон */ }
      if (m) { out.push({ label: f.label, found: m[0] }); break; }
    }
  }
  return out;
}

/** Після скількох днів факти про сервіси (поле facts_checked, модуль М4) вважаються застарілими. */
export const FACTS_STALE_DAYS = 90;

/**
 * Позначка «факти станом на …» для вправи. null — якщо поля немає або дата зіпсована.
 * @returns {{ date: string, stale: boolean, days: number } | null} date — у форматі ДД.ММ.РРРР
 */
export function factsInfo(ex, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ex.facts_checked || ''));
  if (!m) return null;
  const checked = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  if (Number.isNaN(checked)) return null;
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.floor((today - checked) / 86400000);
  return { date: `${m[3]}.${m[2]}.${m[1]}`, stale: days > FACTS_STALE_DAYS, days };
}
