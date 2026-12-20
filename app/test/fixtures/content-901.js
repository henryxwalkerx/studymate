// Erfundene feste Inhalte zum Testmodul 901 (keine echten Inhalte)
/** @type {import('../../server/study/content.js').Content} */
export const CONTENT_901 = {
  module: '901',
  version: 2,
  language: 'de',
  written: [
    { key: 's2a', objective: 2, prompt: 'Zweite Testaufgabe?', modelAnswer: 'Zweite Musterlösung.', keyPoints: ['Punkt C', 'Punkt D'] },
    {
      key: 's1a', objective: 1, prompt: 'Erste Testaufgabe:\nErkläre den Testdienst <b>.',
      modelAnswer: 'Erste Musterlösung.\n– Zeile zwei mit einemsehrlangenWortohneTrennstelledasaufdemHandyumbrechenmuss0123456789.',
      keyPoints: ['Punkt A', 'Punkt B'],
    },
  ],
  terms: [
    { key: 'zeitdienst', term: 'Zeitdienst-Testprotokoll', abbreviation: 'ZTP', explanation: 'Erklärung zum Zeitdienst.' },
    { key: 'aerger', term: 'Änderungsprotokoll', abbreviation: null, explanation: 'Erklärung zum Änderungsprotokoll.' },
    { key: 'dienst', term: 'Testdienst', abbreviation: null, explanation: 'Erklärung zum Testdienst.' },
  ],
};
