// Erfundene Übungsfragen zum Testmodul 901 (keine Inhalte des Modulbaukastens): 12 Fragen,
// je 4 pro Handlungsziel. Die richtige Option heisst immer «Richtige Antwort N»; der Server zeigt
// die Optionen gemischt, Tests suchen sie deshalb über den Text.

/** @param {number} n */
const question = (n) => ({
  key: `t${n}`,
  objective: ((n - 1) % 3) + 1,
  prompt: `Testfrage ${n}: Welche Option ist richtig?`,
  options: [`Richtige Antwort ${n}`, `Falsche Antwort ${n}a`, `Falsche Antwort ${n}b`, `Falsche Antwort ${n}c`],
  correct: 0,
  explanation: `Erklärung zu Testfrage ${n}.`,
  hint: n % 2 === 1 ? `Tipp zu Testfrage ${n}.` : null,
});

export const QUESTIONS_901 = {
  module: '901',
  version: 2,
  language: /** @type {const} */ ('de'),
  questions: Array.from({ length: 12 }, (_, i) => question(i + 1)),
};

/** Index der richtigen Option in der angezeigten Reihenfolge */
export const correctChoice = (/** @type {string[]} */ options) => options.findIndex((option) => option.startsWith('Richtige Antwort'));

/** Index einer falschen Option in der angezeigten Reihenfolge */
export const wrongChoice = (/** @type {string[]} */ options) => options.findIndex((option) => option.startsWith('Falsche Antwort'));
