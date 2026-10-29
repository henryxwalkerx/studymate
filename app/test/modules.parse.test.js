import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { importProblem, loadCatalog, officialModuleUrl } from '../server/modules/catalog.js';
import { extractPdfPages, joinLines, parseModuleText } from '../server/modules/parse.js';
import { MODULE_901, MODULE_901_PAGES } from './fixtures/module-901.js';

test('Silbentrennung: zusammenziehen vor Kleinbuchstaben, Bindestrich vor «und» und Grossbuchstaben behalten', () => {
  assert.equal(joinLines(['installie-', 'rende Dienste']), 'installierende Dienste');
  assert.equal(joinLines(['Informatik-', 'und Netzwerk']), 'Informatik- und Netzwerk');
  assert.equal(joinLines(['IP-', 'Adressformat']), 'IP-Adressformat');
  assert.equal(joinLines(['  eins ', '', 'zwei  drei']), 'eins zwei drei');
});

test('Silbentrennung in Abkürzungen: nur zusammenziehen, wenn das ganze Wort im Dokument vorkommt', () => {
  assert.equal(joinLines(['den DH-', 'CP-Dienst'], new Set(['DHCP'])), 'den DHCP-Dienst');
  assert.equal(joinLines(['den DH-', 'CP-Dienst']), 'den DH-CP-Dienst');
  assert.equal(joinLines(['die LAN-', 'WAN-Kopplung'], new Set(['LAN', 'WAN'])), 'die LAN-WAN-Kopplung');
  assert.equal(joinLines(['das IT-', 'Sicherheitskonzept'], new Set(['ITSicherheitskonzept'.toLowerCase()])), 'das IT-Sicherheitskonzept');
});

test('Parser liest die synthetische Modulbeschreibung vollständig, mit Warnungen zu Datenfehlern', () => {
  assert.deepEqual(parseModuleText(MODULE_901_PAGES), MODULE_901);
});

test('Parser lehnt fremde Layouts und unvollständige Beschreibungen ab, mit kurzer Meldung', () => {
  assert.throws(() => parseModuleText(['Irgendein Dokument']), /Unbekanntes Layout/);
  // «Modulidentifikation» irgendwo im Text genügt nicht, es muss die Überschrift sein
  assert.throws(() => parseModuleText(['Bericht\nDie Modulidentifikation fehlt hier.\nModulnummer 999']), /Unbekanntes Layout/);
  assert.throws(() => parseModuleText(['Modulidentifikation\nNur ein Kopf ohne Inhalt']),
    (error) => error instanceof Error && /^Unvollständige Modulidentifikation: .*number/.test(error.message) && !/ZodError|"code"/.test(error.message));
  const withoutGoals = MODULE_901_PAGES[0].replace(/Handlungsziele [\s\S]*?Kompetenzfeld/, 'Handlungsziele\nKompetenzfeld');
  assert.throws(() => parseModuleText([withoutGoals]));
  const withoutNumber = MODULE_901_PAGES[0].replace('Modulnummer 901', 'Modulnummer');
  assert.throws(() => parseModuleText([withoutNumber]));
});

test('PDF-Lesen prüft die Anfangsbytes (eine HTML-Seite unter .pdf wird abgelehnt)', async () => {
  await assert.rejects(() => extractPdfPages(new TextEncoder().encode('<!doctype html><html>')), /Keine PDF-Datei/);
});

test('Import: nur Katalognummer, Deutsch und genau die Fassung, die für INF 2021 gilt', () => {
  const entry = { number: '117', version: 4, title: 'Testtitel', pilot: true };
  assert.equal(importProblem({ number: '117', language: 'de', versionLabel: '4.0' }, entry), null);
  assert.match(String(importProblem({ number: '117', language: 'de', versionLabel: '4.1' }, entry)), /Version 4\.1 gilt nicht/);
  assert.match(String(importProblem({ number: '117', language: 'de', versionLabel: '5.0' }, entry)), /dort gilt Version 4\.0/);
  assert.match(String(importProblem({ number: '117', language: 'fr', versionLabel: '4.0' }, entry)), /nur deutsche/);
  assert.match(String(importProblem({ number: '998', language: 'de', versionLabel: '1.0' }, undefined)), /nicht im Katalog/);
});

test('Katalog: Fixture laden, fehlender Katalog ist leer, Link mit Version', () => {
  const catalog = loadCatalog(path.join(import.meta.dirname, 'fixtures', 'catalog.json'));
  assert.equal(catalog.size, 4);
  assert.deepEqual(catalog.get('901'), { number: '901', version: 2, title: 'Testmodul Serverdienste einrichten', pilot: true });
  assert.equal(loadCatalog(path.join(import.meta.dirname, 'fixtures', 'gibt-es-nicht.json')).size, 0);
  assert.equal(officialModuleUrl('123', 2), 'https://www.modulbaukasten.ch/module/123/2/de-DE');
});

// Gegenprobe mit den echten PDFs aus Phase 1, nur wenn sie lokal vorhanden sind (nie im Repository).
// Geprüft werden Anzahlen und ein Hash über Ziele und Kenntnisse (zeichengleich mit dem Text des
// PDFs nachgeprüft), kein Inhalt. Ändert sich der Parser oder unpdf, schlägt der Hash an.
const LOCAL_PDFS = path.resolve(import.meta.dirname, '..', '..', 'local', 'mbk', 'pdf');
test('Echte PDFs (lokal): Anzahl und Text der Handlungsziele und Kenntnisse unverändert', { skip: !fs.existsSync(LOCAL_PDFS) }, async () => {
  /** @type {Record<string, [number, number, string]>} Ziele, Kenntnisse, SHA-256 (16 Zeichen) */
  const expected = {
    '117_4_DE.pdf': [7, 21, 'd992fe85e1d1b90f'],
    '117_5_DE.pdf': [6, 21, 'efc139f52bae47ed'],
    '123_2_Activer les services d´un serveur.pdf': [6, 18, '4b863a8dde225b43'],
    '123_2_Serverdienste in Betrieb nehmen.pdf': [6, 18, '03d45a250dd1b65d'],
    '123_3_DE.pdf': [7, 0, '10825e5dfdcfa87f'],
    '123_3_FR.pdf': [7, 0, '39e0fa35216b2bdb'],
    '123_3_IT.pdf': [7, 0, 'b845ea4376d5ab95'],
    '187_1_ICT-Arbeitsplatz mit Betriebssystem in Betrieb nehmen.pdf': [9, 26, 'a860142dc18ac941'],
    '319_1_DE.pdf': [6, 20, '829b3a0d797aa3b4'],
  };
  for (const [file, [objectives, knowledge, hash]] of Object.entries(expected)) {
    const full = path.join(LOCAL_PDFS, file);
    if (!fs.existsSync(full)) continue;
    const module = parseModuleText(await extractPdfPages(new Uint8Array(fs.readFileSync(full))));
    assert.equal(module.objectives.length, objectives, file);
    assert.equal(module.objectives.reduce((sum, o) => sum + o.knowledge.length, 0), knowledge, file);
    assert.equal(createHash('sha256').update(JSON.stringify(module.objectives)).digest('hex').slice(0, 16), hash, file);
  }
});
