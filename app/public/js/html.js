// HTML entsteht nur hier. Alle eingesetzten Werte werden escapt; nur raw() übernimmt
// festen Text aus dem eigenen Code (z. B. Icons) unverändert. Texte von Nutzern oder
// von der KI landen so nie als Markup im Dokument.

/** @type {Record<string, string>} */
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Ein HTML-Stück, dessen Werte bereits escapt sind. */
export class SafeHtml {
  /** @param {string} value */
  constructor(value) {
    this.value = value;
  }

  toString() {
    return this.value;
  }
}

/**
 * @typedef {SafeHtml | string | number | boolean | null | undefined} HtmlPart
 * @typedef {HtmlPart | ReadonlyArray<HtmlPart>} HtmlValue
 */

/** @param {unknown} value */
export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

/**
 * @param {HtmlValue} value
 * @returns {string}
 */
function toHtml(value) {
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map((/** @type {HtmlPart} */ part) => toHtml(part)).join('');
  if (value === null || value === undefined || value === false) return '';
  return escapeHtml(value);
}

/**
 * Template-Tag: html`<p>${text}</p>` escapt jeden eingesetzten Wert.
 * @param {TemplateStringsArray} strings
 * @param {...HtmlValue} values
 */
export function html(strings, ...values) {
  let out = strings[0];
  values.forEach((value, index) => {
    out += toHtml(value) + strings[index + 1];
  });
  return new SafeHtml(out);
}

/**
 * Nur für festen Text aus dem eigenen Code, nie für Daten.
 * @param {string} trusted
 */
export function raw(trusted) {
  return new SafeHtml(trusted);
}

// Trusted Types: Mit der Content-Security-Policy nimmt der Browser HTML nur über diese Richtlinie an.
/** @type {{ createHTML(input: string): string } | undefined} */
const policy = /** @type {any} */ (globalThis).trustedTypes?.createPolicy?.('studymate-html', {
  /** @param {string} input */
  createHTML: (input) => input,
});

/**
 * Ersetzt den Inhalt eines Elements durch sicheres HTML.
 * @param {Element} target
 * @param {SafeHtml} content
 */
export function renderHtml(target, content) {
  const template = document.createElement('template');
  template.innerHTML = policy ? policy.createHTML(content.value) : content.value;
  target.replaceChildren(template.content);
}
