// Gemeinsame Prüfungen für die Browser-Tests: Scrollleiste, Tippziele, Konsolenfehler,
// Zugänglichkeit (axe) und sichtbarer Fokus.
import AxeBuilder from '@axe-core/playwright';

/** axe-Regeln, die zusätzlich zu «serious» und «critical» als Fehler gelten (CONVENTIONS.md). */
const STRICT_AXE_RULES = ['heading-order', 'region', 'page-has-heading-one', 'landmark-one-main'];

/**
 * Prüft die Seite mit axe (WCAG 2.2 AA und Best Practices).
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>} Verstösse, die als Fehler zählen
 */
export async function axeViolations(page) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  return result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical' || STRICT_AXE_RULES.includes(v.id))
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

/**
 * Geht mit Tab durch die Seite und meldet fokussierte Elemente ohne sichtbaren Fokusrahmen.
 * @param {import('@playwright/test').Page} page
 * @param {number} [maxStops]
 * @returns {Promise<{ stops: number, invisible: string[] }>}
 */
export async function tabThrough(page, maxStops = 30) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  /** @type {string[]} */
  const invisible = [];
  /** @type {string[]} */
  const seen = [];
  for (let i = 0; i < maxStops; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const style = getComputedStyle(el);
      const visible = (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2) || style.boxShadow !== 'none';
      const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      return { key: `${el.tagName.toLowerCase()} «${label}»`, visible };
    });
    if (!info || seen.includes(info.key)) break;
    seen.push(info.key);
    if (!info.visible) invisible.push(info.key);
  }
  return { stops: seen.length, invisible };
}

/** Breiten, bei denen es keine horizontale Scrollleiste geben darf. */
export const WIDTHS = [320, 375, 768, 1024, 1440, 1920];

/**
 * Wartet, bis alle endlichen Animationen und Übergänge fertig sind, damit Bilder den
 * Endzustand zeigen (Endlos-Animationen wie Spinner werden ignoriert).
 * @param {import('@playwright/test').Page} page
 */
export async function settle(page) {
  await page.waitForFunction(
    () => document.getAnimations().every(
      (animation) => animation.playState !== 'running'
        || animation.effect?.getTiming().iterations === Infinity,
    ),
    undefined,
    { timeout: 5_000 },
  );
}

/**
 * Sammelt Konsolenfehler und unbehandelte Ausnahmen der Seite. Eine gewollte 404 des
 * Dokuments selbst (404-Seite) meldet Chromium als Ladefehler; die zählt nicht.
 * @param {import('@playwright/test').Page} page
 * @returns {string[]}
 */
export function collectPageErrors(page) {
  /** @type {string[]} */
  const errors = [];
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const documentNotFound = message.text().includes('status of 404') && message.location().url === page.url();
    if (!documentNotFound) errors.push(`${message.text()} (${message.location().url})`);
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

/**
 * Prüft für jede Breite, ob die Seite seitlich überläuft. Stellt die Breite danach zurück.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<number[]>} Breiten mit horizontaler Scrollleiste
 */
export async function widthsWithOverflow(page) {
  const original = page.viewportSize() ?? { width: 1440, height: 900 };
  /** @type {number[]} */
  const overflowing = [];
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: original.height });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    if (overflow) overflowing.push(width);
  }
  await page.setViewportSize(original);
  return overflowing;
}

/**
 * @typedef {object} SmallTarget
 * @property {string} element
 * @property {number} width
 * @property {number} height
 */

/**
 * Listet sichtbare Bedienelemente, deren Fläche kleiner als 44 × 44 px ist.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<SmallTarget[]>}
 */
export async function smallTapTargets(page) {
  return page.evaluate(() => {
    const selector = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [tabindex]:not([tabindex="-1"])';
    return [...document.querySelectorAll(selector)]
      .filter((el) => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
      })
      .map((el) => {
        const rect = el.getBoundingClientRect();
        const label = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
        return { element: `${el.tagName.toLowerCase()} «${label}»`, width: Math.round(rect.width), height: Math.round(rect.height) };
      })
      .filter((target) => target.width < 44 || target.height < 44);
  });
}
