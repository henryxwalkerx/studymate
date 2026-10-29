import js from '@eslint/js';
import globals from 'globals';

const HTML_HELPER = 'HTML nur über den html-Helfer (public/js/html.js) erzeugen.';
const HTML_SINKS = ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'setHTMLUnsafe', 'createContextualFragment', 'srcdoc', 'parseFromString'];
const SINK_PATTERN = `/^(${HTML_SINKS.join('|')})$/`;

export default [
  { ignores: ['node_modules/', 'test-results/', 'playwright-report/', 'blob-report/', 'var/'] },
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
    },
  },
  {
    files: ['public/**/*.js', 'shared/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
  // Browser-Tests laufen in Node, ihre page.evaluate-Funktionen aber im Browser.
  {
    files: ['e2e/**/*.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  // HTML entsteht nur über den html-Helfer, der alle Werte escapt. Alle bekannten HTML-Senken
  // sind ausserhalb des Helfers verboten (Schutz vor XSS durch KI- oder Nutzertexte), auch im
  // gemeinsamen Code. Zur Laufzeit sichert zusätzlich die CSP mit Trusted Types ab.
  {
    files: ['public/**/*.js', 'shared/**/*.js'],
    ignores: ['public/js/html.js'],
    rules: {
      'no-restricted-properties': [
        'error',
        ...HTML_SINKS.map((property) => ({ property, message: HTML_HELPER })),
        { object: 'document', property: 'write', message: 'document.write ist verboten.' },
        { object: 'document', property: 'writeln', message: 'document.writeln ist verboten.' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: `MemberExpression[computed=true][property.value=${SINK_PATTERN}]`, message: HTML_HELPER },
        { selector: `Property[key.name=${SINK_PATTERN}], Property[key.value=${SINK_PATTERN}]`, message: HTML_HELPER },
        { selector: "CallExpression[callee.object.name='Reflect'][callee.property.name='set']", message: 'Reflect.set ist verboten (umgeht die HTML-Regeln).' },
        {
          selector: "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^(srcdoc|on.*)$/i]",
          message: 'Event-Handler und srcdoc nie als Attribut setzen.',
        },
        { selector: "NewExpression[callee.name='SafeHtml']", message: 'SafeHtml entsteht nur über html`…` oder raw().' },
      ],
    },
  },
  // raw() setzt Text ungeprüft ein: nur für die festen Icons
  {
    files: ['public/**/*.js', 'shared/**/*.js'],
    ignores: ['public/js/html.js', 'public/js/icons.js'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{ name: './html.js', importNames: ['raw', 'SafeHtml'], message: 'raw() nur in icons.js.' },
          { name: '../html.js', importNames: ['raw', 'SafeHtml'], message: 'raw() nur in icons.js.' }],
      }],
    },
  },
];
