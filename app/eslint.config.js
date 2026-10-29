import js from '@eslint/js';
import globals from 'globals';

const HTML_HELPER = 'HTML nur über den html-Helfer (public/js/html.js) erzeugen.';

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
  // HTML entsteht nur über den html-Helfer, der alle Werte escapt. Alle bekannten
  // HTML-Senken sind ausserhalb des Helfers verboten (Schutz vor XSS durch KI- oder Nutzertexte).
  // Zur Laufzeit sichert zusätzlich die CSP mit Trusted Types ab.
  {
    files: ['public/**/*.js'],
    ignores: ['public/js/html.js'],
    rules: {
      'no-restricted-properties': [
        'error',
        ...['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'setHTMLUnsafe', 'createContextualFragment', 'srcdoc', 'parseFromString']
          .map((property) => ({ property, message: HTML_HELPER })),
        { object: 'document', property: 'write', message: 'document.write ist verboten.' },
        { object: 'document', property: 'writeln', message: 'document.writeln ist verboten.' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[computed=true][property.value=/^(innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|srcdoc)$/]",
          message: HTML_HELPER,
        },
        { selector: "Property[key.name=/^(innerHTML|outerHTML|srcdoc)$/]", message: HTML_HELPER },
        { selector: "CallExpression[callee.name='eval'], NewExpression[callee.name='Function']", message: 'eval und new Function sind verboten.' },
      ],
    },
  },
];
