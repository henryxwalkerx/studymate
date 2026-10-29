// HTML entsteht nur hier. Alle eingesetzten Werte werden escapt; nur raw() übernimmt
// festen Text aus dem eigenen Code (Icons) unverändert. Texte von Nutzern oder von der KI
// landen so nie als Markup im Dokument.
// Sicher ist das nur an Stellen, an denen Escaping schützt: im Text und in Attributen mit
// Anführungszeichen. Ein Wert an anderer Stelle (Attribut ohne Anführungszeichen, Tag-Name,
// Attributname) bricht mit einem Fehler ab, statt still unsicheres HTML zu erzeugen.

/** @type {Record<string, string>} */
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

// Nur html() und raw() dürfen SafeHtml erzeugen; renderHtml nimmt nichts anderes an
const CREATED = new WeakSet();
const TOKEN = Symbol('SafeHtml');

/** Ein HTML-Stück, dessen Werte bereits escapt sind. */
export class SafeHtml {
  #value;

  /**
   * @param {string} value
   * @param {symbol} token
   */
  constructor(value, token) {
    if (token !== TOKEN) throw new TypeError('SafeHtml entsteht nur über html`…` oder raw().');
    this.#value = value;
    CREATED.add(this);
  }

  // Nachgebaute Objekte (Object.create(SafeHtml.prototype)) liefern nur einen leeren Text
  get value() {
    return CREATED.has(this) ? this.#value : '';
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

/** @param {unknown} value */
function isSafe(value) {
  return value instanceof SafeHtml && CREATED.has(value);
}

/**
 * @param {HtmlValue} value
 * @returns {string}
 */
function toHtml(value) {
  if (isSafe(value)) return /** @type {SafeHtml} */ (value).value;
  if (Array.isArray(value)) return value.map((/** @type {HtmlPart} */ part) => toHtml(part)).join('');
  if (value === null || value === undefined || value === false) return '';
  return escapeHtml(value);
}

/**
 * Prüft, ob ein Wert hinter diesem Stück Vorlage sicher eingesetzt werden kann.
 * Unsicher: direkt nach «=» (Attribut ohne Anführungszeichen), nach «<» oder «</» (Tag-Name)
 * und mitten in einem Tag ausserhalb eines Attributwerts (Attributname).
 * @param {string} before gesamter Vorlagentext vor dem Wert
 */
function unsafeContext(before) {
  if (/=\s*$/.test(before)) return 'Attribut ohne Anführungszeichen';
  if (/<\/?\s*$/.test(before)) return 'Tag-Name';
  // Innerhalb eines Tags? Letztes «<» nach dem letzten «>»
  const tagStart = before.lastIndexOf('<');
  if (tagStart > before.lastIndexOf('>')) {
    // Gerade Anzahl Anführungszeichen: Der Wert stünde nicht in einem Attributwert.
    // Dort sind nur Bausteine aus dem eigenen Code erlaubt, z. B. ${cond ? html` disabled` : ''}.
    const quotes = (before.slice(tagStart).match(/"/g) ?? []).length;
    if (quotes % 2 === 0) return 'Attributname';
  }
  return null;
}

/**
 * Template-Tag: html`<p>${text}</p>` escapt jeden eingesetzten Wert.
 * @param {TemplateStringsArray} strings
 * @param {...HtmlValue} values
 */
export function html(strings, ...values) {
  let out = strings[0];
  values.forEach((value, index) => {
    const problem = unsafeContext(out);
    if (problem && !(problem === 'Attributname' && (isSafe(value) || value === '' || value === null || value === undefined || value === false))) {
      throw new Error(`html\`…\`: Wert an unsicherer Stelle (${problem}) – nur in Text oder Attributen mit "…" einsetzen.`);
    }
    out += toHtml(value) + strings[index + 1];
  });
  return new SafeHtml(out, TOKEN);
}

/**
 * Nur für festen Text aus dem eigenen Code (Icons), nie für Daten. Per Lint nur in icons.js erlaubt.
 * @param {string} trusted
 */
export function raw(trusted) {
  return new SafeHtml(String(trusted), TOKEN);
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
  if (!isSafe(content)) throw new TypeError('renderHtml nimmt nur HTML aus html`…` oder raw() an.');
  const template = document.createElement('template');
  template.innerHTML = policy ? policy.createHTML(content.value) : content.value;
  target.replaceChildren(template.content);
}
