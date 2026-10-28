import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/', 'test-results/', 'playwright-report/', 'blob-report/', 'var/'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },
  {
    files: ['public/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
  // Browser-Tests laufen in Node, ihre page.evaluate-Funktionen aber im Browser.
  {
    files: ['e2e/**/*.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  // HTML entsteht nur über den html-Helfer, der alle Werte escapt. Direkter Zugriff auf
  // innerHTML & Co. ist ausserhalb des Helfers verboten (Schutz vor XSS durch KI- oder Nutzertexte).
  {
    files: ['public/**/*.js'],
    ignores: ['public/js/html.js'],
    rules: {
      'no-restricted-properties': [
        'error',
        { property: 'innerHTML', message: 'HTML nur über den html-Helfer (public/js/html.js) erzeugen.' },
        { property: 'outerHTML', message: 'HTML nur über den html-Helfer (public/js/html.js) erzeugen.' },
        { property: 'insertAdjacentHTML', message: 'HTML nur über den html-Helfer (public/js/html.js) erzeugen.' },
        { object: 'document', property: 'write', message: 'document.write ist verboten.' },
      ],
    },
  },
];
