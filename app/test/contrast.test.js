// Kontrast der Design-Tokens in Hell und Dunkel: Text mindestens 4,5:1,
// Rahmen, Zustände und Fokus von Bedienelementen mindestens 3:1 (WCAG 1.4.3 und 1.4.11).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const TOKENS = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'css', 'tokens.css'), 'utf8');

/**
 * Liest die Farb-Tokens eines Blocks (Selektor bis zur passenden schliessenden Klammer).
 * @param {string} selector
 * @returns {Record<string, string>}
 */
function readBlock(selector) {
  const start = TOKENS.indexOf(`${selector} {`);
  assert.ok(start >= 0, `Block fehlt: ${selector}`);
  const body = TOKENS.slice(start, TOKENS.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

/**
 * @param {string} value #rrggbb oder rgba(r, g, b, a)
 * @param {[number, number, number]} [under] Hintergrund für Transparenz
 * @returns {[number, number, number]}
 */
function toRgb(value, under) {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) return /** @type {[number, number, number]} */ ([0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)));
  const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(value);
  assert.ok(rgba && under, `Farbe nicht lesbar: ${value}`);
  const alpha = Number(rgba[4]);
  return /** @type {[number, number, number]} */ ([1, 2, 3].map((i, k) => Number(rgba[i]) * alpha + under[k] * (1 - alpha)));
}

/** @param {[number, number, number]} rgb */
function luminance(rgb) {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * @param {Record<string, string>} tokens
 * @param {string} fg
 * @param {string} bg
 * @param {string} [under] worauf ein halbtransparenter Hintergrund liegt (Standard: Seite)
 */
function ratio(tokens, fg, bg, under = 'bg') {
  const base = toRgb(tokens[under], toRgb(tokens.bg));
  const back = toRgb(tokens[bg], base);
  const front = toRgb(tokens[fg], back);
  const [hi, lo] = [luminance(front), luminance(back)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT_PAIRS = [
  ['text', 'bg'], ['text', 'surface'], ['text-strong', 'bg'], ['text-strong', 'surface'], ['text-strong', 'primary-soft'],
  ['muted', 'bg'], ['muted', 'surface'], ['muted', 'surface-2'],
  ['primary-text', 'bg'], ['primary-text', 'surface'], ['primary-text', 'primary-soft'], ['on-primary', 'primary'],
  ['danger-text', 'bg'], ['danger-text', 'surface'], ['danger-text', 'danger-soft'],
  ['success-text', 'bg'], ['success-text', 'surface'], ['success-text', 'success-soft'],
  ['amber-text', 'amber-soft'],
  // Üben: Karte auf surface, darauf Hinweise, Auswertung und gewählte Option (halbtransparent)
  ['primary-text', 'primary-soft', 'surface'], ['amber-text', 'amber-soft', 'surface'],
  ['success-text', 'success-soft', 'surface'], ['danger-text', 'danger-soft', 'surface'],
  ['text-strong', 'primary-soft', 'surface'], ['text-strong', 'amber-soft', 'surface'],
  ['text-strong', 'success-soft', 'surface'], ['text-strong', 'danger-soft', 'surface'], ['text-strong', 'surface-2'],
  ['muted', 'surface-2', 'surface'],
  // Hover-Zustände
  // (.btn-ghost wechselt beim Hover auf text-strong, muted auf surface-hover kommt nicht vor)
  ['on-primary', 'primary-hover'], ['text-strong', 'surface-hover'],
];
const UI_PAIRS = [
  ['border-control', 'bg'], ['border-control', 'surface'], ['border-control', 'surface-2'],
  ['focus', 'bg'], ['focus', 'surface'], ['danger', 'surface'], ['danger', 'bg'],
  // Üben: Rahmen gewählter, richtiger und falscher Optionen zur Karte
  ['primary-text', 'surface'], ['success-text', 'surface'], ['danger-text', 'surface'],
  // Fokus auf getönten Flächen (gewählte, richtige, falsche Option)
  ['focus', 'primary-soft', 'surface'], ['focus', 'success-soft', 'surface'], ['focus', 'danger-soft', 'surface'],
];

for (const [mode, selector] of [['hell', ':root'], ['dunkel', ':root[data-theme="dark"]']]) {
  test(`Kontrast der Tokens (${mode})`, () => {
    const tokens = mode === 'hell' ? readBlock(selector) : { ...readBlock(':root'), ...readBlock(selector) };
    /** @type {string[]} */
    const failures = [];
    for (const [fg, bg, under] of TEXT_PAIRS) {
      const value = ratio(tokens, fg, bg, under);
      if (value < 4.5) failures.push(`Text ${fg} auf ${bg}${under ? ` über ${under}` : ''}: ${value.toFixed(2)}`);
    }
    for (const [fg, bg, under] of UI_PAIRS) {
      const value = ratio(tokens, fg, bg, under);
      if (value < 3) failures.push(`Bedienelement ${fg} auf ${bg}${under ? ` über ${under}` : ''}: ${value.toFixed(2)}`);
    }
    assert.deepEqual(failures, []);
  });
}

test('Dunkel-Tokens sind für System- und Umschalter-Variante gleich', () => {
  const start = TOKENS.indexOf(':root:not([data-theme="light"]) {');
  const system = Object.fromEntries([...TOKENS.slice(start, TOKENS.indexOf('}', start)).matchAll(/--([\w-]+):\s*([^;]+);/g)]
    .map((m) => [m[1], m[2].trim()]));
  assert.deepEqual(system, readBlock(':root[data-theme="dark"]'));
});

test('Farben nur als Tokens: keine Hex-Werte ausserhalb von tokens.css', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
  /** @type {string[]} */
  const offenders = [];
  for (const rel of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!/\.(css|js|html)$/.test(rel) || rel.endsWith('tokens.css')) continue;
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const match of text.matchAll(/#[0-9a-f]{3,8}\b/gi)) {
      // Sprungmarken und IDs in Selektoren/Links sind keine Farben
      const before = text.slice(Math.max(0, match.index - 12), match.index);
      if (/(href=["']|getElementById\(|querySelector\(|[\s,(]$)/.test(before) && !/:\s*$/.test(before)) continue;
      offenders.push(`${rel}: ${match[0]}`);
    }
  }
  assert.deepEqual(offenders, []);
});
