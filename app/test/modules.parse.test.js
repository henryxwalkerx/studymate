import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { loadCatalog, officialModuleUrl } from '../server/modules/catalog.js';
import { extractPdfPages, joinLines, parseModuleText } from '../server/modules/parse.js';
import { MODULE_901, MODULE_901_PAGES } from './fixtures/module-901.js';

test('Silbentrennung: zusammenziehen vor Kleinbuchstaben, Bindestrich vor «und» und Grossbuchstaben behalten', () => {
  assert.equal(joinLines(['installie-', 'rende Dienste']), 'installierende Dienste');
  assert.equal(joinLines(['Informatik-', 'und Netzwerk']), 'Informatik- und Netzwerk');
  assert.equal(joinLines(['IP-', 'Adressformat']), 'IP-Adressformat');
  assert.equal(joinLines(['  eins ', '', 'zwei  drei']), 'eins zwei drei');
});

test('Parser liest die synthetische Modulbeschreibung vollständig, mit Warnungen zu Datenfehlern', () => {
  assert.deepEqual(parseModuleText(MODULE_901_PAGES), MODULE_901);
});

test('Parser lehnt fremde Layouts und unvollständige Beschreibungen ab', () => {
  assert.throws(() => parseModuleText(['Irgendein Dokument']), /Unbekanntes Layout/);
  const withoutGoals = MODULE_901_PAGES[0].replace(/Handlungsziele [\s\S]*?Kompetenzfeld/, 'Handlungsziele\nKompetenzfeld');
  assert.throws(() => parseModuleText([withoutGoals]));
  const withoutNumber = MODULE_901_PAGES[0].replace('Modulnummer 901', 'Modulnummer');
  assert.throws(() => parseModuleText([withoutNumber]));
});

test('PDF-Lesen prüft die Anfangsbytes (eine HTML-Seite unter .pdf wird abgelehnt)', async () => {
  await assert.rejects(() => extractPdfPages(new TextEncoder().encode('<!doctype html><html>')), /Keine PDF-Datei/);
});

test('Katalog: Fixture laden, fehlender Katalog ist leer, Link mit Version', () => {
  const catalog = loadCatalog(path.join(import.meta.dirname, 'fixtures', 'catalog.json'));
  assert.equal(catalog.size, 3);
  assert.deepEqual(catalog.get('901'), { number: '901', version: 2, title: 'Testmodul Serverdienste einrichten', pilot: true });
  assert.equal(loadCatalog(path.join(import.meta.dirname, 'fixtures', 'gibt-es-nicht.json')).size, 0);
  assert.equal(officialModuleUrl('123', 2), 'https://www.modulbaukasten.ch/module/123/2/de-DE');
});

// Gegenprobe mit den echten PDFs aus Phase 1, nur wenn sie lokal vorhanden sind (nie im Repository).
// Geprüft werden nur Zahlen, kein Inhalt.
const LOCAL_PDFS = path.resolve(import.meta.dirname, '..', '..', 'local', 'mbk', 'pdf');
test('Echte PDFs (lokal): Anzahl Handlungsziele und Kenntnisse wie in Phase 1', { skip: !fs.existsSync(LOCAL_PDFS) }, async () => {
  const expected = {
    '117_4_DE.pdf': [7, 21], '117_5_DE.pdf': [6, 21], '123_3_DE.pdf': [7, 0], '319_1_DE.pdf': [6, 20],
    '123_2_Serverdienste in Betrieb nehmen.pdf': [6, 18],
    '187_1_ICT-Arbeitsplatz mit Betriebssystem in Betrieb nehmen.pdf': [9, 26],
  };
  for (const [file, [objectives, knowledge]] of Object.entries(expected)) {
    const full = path.join(LOCAL_PDFS, file);
    if (!fs.existsSync(full)) continue;
    const module = parseModuleText(await extractPdfPages(new Uint8Array(fs.readFileSync(full))));
    assert.equal(module.objectives.length, objectives, file);
    assert.equal(module.objectives.reduce((sum, o) => sum + o.knowledge.length, 0), knowledge, file);
  }
});
