import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SafeHtml, escapeHtml, html, raw } from '../public/js/html.js';

test('escapeHtml maskiert alle gefährlichen Zeichen', () => {
  assert.equal(escapeHtml(`<script>alert("x") & 'y'</script>`),
    '&lt;script&gt;alert(&quot;x&quot;) &amp; &#39;y&#39;&lt;/script&gt;');
});

test('html escapt eingesetzte Werte in Text und Attributen mit Anführungszeichen, auch in Listen', () => {
  const name = '"><img src=x onerror=alert(1)>';
  const out = html`<p title="${name}">${name}</p><ul>${['<b>', 'ok'].map((item) => html`<li>${item}</li>`)}</ul>`;
  assert.ok(out instanceof SafeHtml);
  assert.equal(out.value,
    '<p title="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;">&quot;&gt;&lt;img src=x onerror=alert(1)&gt;</p>'
    + '<ul><li>&lt;b&gt;</li><li>ok</li></ul>');
  assert.equal(html`<p>${['<b>', '&']}</p>`.value, '<p>&lt;b&gt;&amp;</p>');
});

test('html lässt null, undefined und false weg, Zahlen bleiben', () => {
  assert.equal(html`${null}${undefined}${false}${0}${42}`.value, '042');
});

test('raw und verschachteltes html bleiben unverändert', () => {
  const inner = html`<b>${'<i>'}</b>`;
  assert.equal(html`<p>${inner}${raw('<svg></svg>')}</p>`.value, '<p><b>&lt;i&gt;</b><svg></svg></p>');
});

test('Werte an unsicheren Stellen brechen ab', () => {
  const attack = 'x onmouseover=alert(1)';
  assert.throws(() => html`<a href=${attack}>`, /Attribut ohne Anführungszeichen/);
  assert.throws(() => html`<${'script'}>`, /Tag-Name/);
  assert.throws(() => html`</${'script'}>`, /Tag-Name/);
  assert.throws(() => html`<a ${attack}>`, /Attributname/);
  assert.throws(() => html`<button type="button" ${'onclick=alert(1)'}>`, /Attributname/);
});

test('Bausteine aus dem eigenen Code dürfen als Attribute in ein Tag', () => {
  assert.equal(html`<button type="button"${html` disabled`}>x</button>`.value, '<button type="button" disabled>x</button>');
  assert.equal(html`<button type="button"${''}>x</button>`.value, '<button type="button">x</button>');
  assert.equal(html`<a href="/x"${false}>x</a>`.value, '<a href="/x">x</a>');
});

test('SafeHtml lässt sich nicht fälschen', () => {
  assert.throws(() => new SafeHtml('<img src=x onerror=alert(1)>', Symbol('SafeHtml')), TypeError);
  const fake = Object.create(SafeHtml.prototype);
  assert.equal(html`<p>${/** @type {any} */ (fake)}</p>`.value.includes('<img'), false);
});
