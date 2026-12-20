// Gemeinsame Prüfungen für die Browser-Tests: Scrollleiste, Tippziele, Konsolenfehler,
// Zugänglichkeit (axe) und sichtbarer Fokus.
import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';

export const SCREENS_DIR = path.resolve(import.meta.dirname, '..', 'test-results', 'screens');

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
 * Geht mit Tab durch die Seite und meldet fokussierte Elemente ohne sichtbaren Fokusrahmen
 * und solche, die nach dem Scrollen unter der festen Kopfzeile liegen.
 * @param {import('@playwright/test').Page} page
 * @param {number} [maxStops]
 * @returns {Promise<{ stops: number, invisible: string[], obscured: string[] }>}
 */
export async function tabThrough(page, maxStops = 30) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  /** @type {string[]} */
  const invisible = [];
  /** @type {string[]} */
  const obscured = [];
  /** @type {string[]} */
  const seen = [];
  for (let i = 0; i < maxStops; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      // Sichtbar heisst: Rahmen ab 2 px, nicht durchsichtig, mit mindestens 3:1 zum Seitenhintergrund
      /** @param {string} color */
      const rgba = (color) => (color.match(/[\d.]+/g) ?? []).map(Number);
      /** @param {number[]} rgb */
      const luminance = (rgb) => {
        const [r, g, b] = rgb.slice(0, 3).map((c) => {
          const s = c / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const style = getComputedStyle(el);
      const outline = rgba(style.outlineColor);
      const background = rgba(getComputedStyle(document.body).backgroundColor);
      const opaque = outline.length < 4 || outline[3] > 0;
      const [hi, lo] = [luminance(outline), luminance(background)].sort((a, b) => b - a);
      const contrast = (hi + 0.05) / (lo + 0.05);
      const visible = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2 && opaque && contrast >= 3;
      // Felder haben keinen eigenen Text: Ihre Beschriftung unterscheidet sie
      const fieldLabel = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.labels?.[0]?.textContent : '';
      const label = (el.getAttribute('aria-label') || fieldLabel || el.textContent || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 60);
      // WCAG 2.4.11: Der Browser scrollt zum Fokus; die feste Kopfzeile darf ihn nicht verdecken
      const topbar = document.querySelector('.topbar');
      let obscured = false;
      if (topbar && !topbar.contains(el) && getComputedStyle(topbar).position !== 'static') {
        const bar = topbar.getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        obscured = rect.top < bar.bottom - 1 && rect.bottom > bar.top;
      }
      return { key: `${el.tagName.toLowerCase()} «${label}»`, visible, obscured };
    });
    if (!info || seen.includes(info.key)) break;
    seen.push(info.key);
    if (!info.visible) invisible.push(info.key);
    if (info.obscured) obscured.push(info.key);
  }
  return { stops: seen.length, invisible, obscured };
}

/**
 * @param {number} from
 * @param {number} to
 */
const everyTenPx = (from, to) => Array.from({ length: (to - from) / 10 + 1 }, (_, i) => from + i * 10);
/**
 * Ränder aller Breakpoints aus den Stylesheets (±1 px), dort entstehen Überläufe am ehesten.
 * Aus dem CSS gelesen, damit ein neuer oder verschobener Breakpoint automatisch mitgeprüft wird.
 */
const CSS_DIR = path.resolve(import.meta.dirname, '..', 'public', 'css');
export const BREAKPOINT_EDGES = [...new Set(fs.readdirSync(CSS_DIR)
  .filter((file) => file.endsWith('.css'))
  .flatMap((file) => [...fs.readFileSync(path.join(CSS_DIR, file), 'utf8').matchAll(/\((?:min|max)-width:\s*(\d+)px\)/g)])
  .flatMap((match) => [Number(match[1]) - 1, Number(match[1]), Number(match[1]) + 1]))]
  .sort((a, b) => a - b);

/**
 * Breiten ohne horizontale Scrollleiste, lückenlos in 10-px-Schritten:
 * Handy-Projekt 320–800 px (mit Touch-Emulation), Desktop-Projekt 720–1920 px.
 * @param {string} projectName
 */
export function widthsFor(projectName) {
  const sweep = projectName === 'phone' ? everyTenPx(320, 800) : everyTenPx(720, 1920);
  const [min, max] = [sweep[0], sweep[sweep.length - 1]];
  return [...new Set([...sweep, ...BREAKPOINT_EDGES.filter((w) => w >= min && w <= max)])].sort((a, b) => a - b);
}

/**
 * Ablage für Bilder der Browser-Prüfung, unabhängig vom Arbeitsordner.
 * @param {...string} parts
 */
export function screenshotPath(...parts) {
  return path.join(SCREENS_DIR, ...parts);
}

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
 * Prüft für jede Breite, ob die Seite oder ein einzelnes Element seitlich scrollt.
 * Gewollte Scrollbereiche tragen data-scroll-x. Stellt die Breite danach zurück.
 * @param {import('@playwright/test').Page} page
 * @param {number[]} widths
 * @returns {Promise<string[]>} Breiten mit Überlauf und die betroffenen Elemente
 */
export async function widthsWithOverflow(page, widths) {
  const original = page.viewportSize() ?? { width: 1440, height: 900 };
  /** @type {string[]} */
  const overflowing = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: original.height });
    // Ein Frame abwarten, damit auch Code auf «resize» gelaufen ist
    const offenders = await page.evaluate(() => new Promise((resolve) => {
      requestAnimationFrame(() => {
        /** @type {string[]} */
        const found = [];
        const root = document.scrollingElement ?? document.documentElement;
        if (root.scrollWidth > root.clientWidth) found.push('Seite');
        for (const el of document.querySelectorAll('body, body *')) {
          if (el.closest('[data-scroll-x]')) continue;
          const { overflowX } = getComputedStyle(el);
          if ((overflowX === 'auto' || overflowX === 'scroll') && el.scrollWidth > el.clientWidth) {
            found.push(`${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}`);
          }
        }
        resolve(found);
      });
    }));
    if (Array.isArray(offenders) && offenders.length > 0) overflowing.push(`${width} px: ${offenders.join(', ')}`);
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
 * Listet sichtbare Bedienelemente, deren Fläche kleiner als 44 × 44 px ist. Optionsfelder und
 * Kästchen in einem <label> zählen mit der ganzen Beschriftung: Ein Tipp darauf wählt sie aus.
 * Der Inhalt eines geschlossenen <details> ist nicht zu sehen (Chromium gibt ihm trotzdem Masse).
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<SmallTarget[]>}
 */
export async function smallTapTargets(page) {
  return page.evaluate(() => {
    const selector = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [tabindex]:not([tabindex="-1"])';
    /** @param {Element} el */
    const inClosedDetails = (el) => {
      const details = el.closest('details');
      return details !== null && !details.open && !el.closest('summary');
    };
    return [...document.querySelectorAll(selector)]
      .filter((el) => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0 && !inClosedDetails(el);
      })
      .map((el) => {
        const wrappingLabel = el instanceof HTMLInputElement && ['radio', 'checkbox'].includes(el.type) ? el.closest('label') : null;
        const rect = (wrappingLabel ?? el).getBoundingClientRect();
        const label = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
        return { element: `${el.tagName.toLowerCase()} «${label}»`, width: Math.round(rect.width), height: Math.round(rect.height) };
      })
      .filter((target) => target.width < 44 || target.height < 44);
  });
}

/**
 * Felder ohne Beschriftung (label, aria-label oder aria-labelledby).
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>}
 */
export async function unlabeledFields(page) {
  return page.evaluate(() => [...document.querySelectorAll('input, select, textarea')]
    .filter((el) => !(el instanceof HTMLInputElement && ['hidden', 'submit', 'button'].includes(el.type)))
    .filter((el) => {
      const field = /** @type {HTMLInputElement} */ (el);
      return (field.labels?.length ?? 0) === 0 && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby');
    })
    .map((el) => `${el.tagName.toLowerCase()}#${el.id}`));
}

/**
 * Sichtbare Bedienelemente und Texte in der Kopfzeile und im Inhalt, die sich überlappen.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>}
 */
export async function overlappingElements(page) {
  return page.evaluate(() => {
    // Von oben messen: Nach dem Scrollen liegt die feste Kopfzeile sonst gewollt über dem Inhalt
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    /** Nur für Screenreader (abgeschnitten wie .visually-hidden): nicht sichtbar, also keine Überlappung */
    const clippedAway = (/** @type {Element} */ el) => {
      for (let node = /** @type {Element | null} */ (el); node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.position === 'absolute' && style.clip !== 'auto') return true;
      }
      return false;
    };
    const items = [...document.querySelectorAll('a, button, input, h1, .brand-name, .chip, .account-email')]
      .filter((el) => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 1 && rect.height > 1 && !clippedAway(el);
      });
    /** @type {string[]} */
    const found = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const [a, b] = [items[i], items[j]];
        if (a.contains(b) || b.contains(a)) continue;
        const r = a.getBoundingClientRect();
        const s = b.getBoundingClientRect();
        const overlapX = Math.min(r.right, s.right) - Math.max(r.left, s.left);
        const overlapY = Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top);
        if (overlapX > 1 && overlapY > 1) {
          const name = (/** @type {Element} */ el) => `${el.tagName.toLowerCase()} «${(el.textContent ?? '').trim().slice(0, 20)}»`;
          found.push(`${name(a)} ↔ ${name(b)}`);
        }
      }
    }
    return found;
  });
}

/** Textabstände nach WCAG 1.4.12 (Zeilenhöhe, Buchstaben-, Wort- und Absatzabstand) */
export const WCAG_TEXT_SPACING = `
  * { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }
  p { margin-bottom: 2em !important; }
`;
