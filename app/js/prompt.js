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
 */
export function promptPassed(oks, rubricLen, attempt) {
  if (!Array.isArray(oks) || oks.length !== rubricLen || rubricLen < 1) return false;
  const ok = oks.filter((x) => x === true).length;
  if (ok === rubricLen) return true;
  return attempt >= LENIENT_FROM_ATTEMPT && ok >= rubricLen - 1;
}
