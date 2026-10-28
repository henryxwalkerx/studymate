import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SafeHtml, escapeHtml, html, raw } from '../public/js/html.js';

test('escapeHtml maskiert alle gefährlichen Zeichen', () => {
  assert.equal(escapeHtml(`<script>alert("x") & 'y'</script>`),
    '&lt;script&gt;alert(&quot;x&quot;) &amp; &#39;y&#39;&lt;/script&gt;');
});

test('html escapt eingesetzte Werte, auch in Attributen und Listen', () => {
  const name = '"><img src=x onerror=alert(1)>';
  const out = html`<p title="${name}">${name}</p><ul>${['<b>', 'ok'].map((item) => html`<li>${item}</li>`)}</ul>`;
  assert.ok(out instanceof SafeHtml);
  assert.equal(out.value,
    '<p title="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;">&quot;&gt;&lt;img src=x onerror=alert(1)&gt;</p>'
    + '<ul><li>&lt;b&gt;</li><li>ok</li></ul>');
});

test('html lässt null, undefined und false weg, Zahlen bleiben', () => {
  assert.equal(html`${null}${undefined}${false}${0}${42}`.value, '042');
});

test('raw und verschachteltes html bleiben unverändert', () => {
  const inner = html`<b>${'<i>'}</b>`;
  assert.equal(html`<p>${inner}${raw('<svg></svg>')}</p>`.value, '<p><b>&lt;i&gt;</b><svg></svg></p>');
});
