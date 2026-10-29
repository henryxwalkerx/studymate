// Text fürs Terminal. Dort kommen in der Entwicklung die Anmeldelinks an; fremde Eingaben dürfen
// deshalb keine Zeilen fälschen (Zeilenumbruch, ESC-Sequenzen, OSC-8-Links, Bidi- und unsichtbare
// Zeichen) und keine Tokens verraten.
// eslint-disable-next-line no-control-regex -- genau diese Steuerzeichen werden hier entschärft
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const SECRET_PARAMS = /([?&#;]\s*(?:token|code|state|session_token)=)[^&#\s]*/gi;

/**
 * @param {unknown} value
 * @returns {string}
 */
export function safeLogText(value) {
  let text;
  if (value instanceof Error) text = `${value.name}: ${value.message}`;
  else if (typeof value === 'string') text = value;
  else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = Object.prototype.toString.call(value);
    }
  }
  return text
    .replace(SECRET_PARAMS, '$1…')
    .replace(UNSAFE_CHARS, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
