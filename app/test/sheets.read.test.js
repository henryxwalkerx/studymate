// Arbeitsblätter lesen (Schritt 10, ohne KI): Jedes Format kommt in einen echten Zustand.
// PDF mit Textebene (unpdf liest den Text), PDF als Scan (kaum Text → das PDF geht an die KI,
// höchstens 40 Seiten), PDF-Bombe (→ too_large über die Speichergrenze), DOCX (gespeichert,
// komprimiert, ZIP64, Zip-Bombe → unreadable, ohne einzelne Surrogate), Foto (→ Bildblock), Text
// (BOM weg, leer → empty, zu lang → too_long). Gelesen wird im Kindprozess (readSheet), immer nur
// einer gleichzeitig, mit Zeitgrenze; danach lebt kein Kindprozess weiter.
// Alle Dateien sind synthetisch und entstehen im Test.
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { MAX_SCAN_PAGES, MAX_TEXT_CHARS, ReadError, docxText, pdfContent, readSheet, readSheetContent } from '../server/sheets/read.js';
import { docxBytes, jpegBytes, pdfBombBytes, pdfBytes, textPdfBytes, xlsxLikeBytes, zipBytes } from './helpers/sheet-files.js';

const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-read-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Zeichen aus Codepunkt (BOM, Umlaute und Emoji stehen so nie roh im Quelltext) */
const ch = (/** @type {number} */ code) => String.fromCodePoint(code);

let counter = 0;
/** @param {Buffer | string} content */
function fileWith(content) {
  const file = path.join(dir, `blatt-${counter++}`);
  fs.writeFileSync(file, content);
  return file;
}

/**
 * Erwartet einen ReadError mit Code.
 * @param {Promise<unknown> | (() => unknown)} action
 * @param {string | string[]} code
 */
async function rejectsWith(action, code) {
  const codes = Array.isArray(code) ? code : [code];
  await assert.rejects(async () => (typeof action === 'function' ? action() : action), (error) => {
    assert.ok(error instanceof ReadError, `ReadError erwartet, nicht ${String(error)}`);
    assert.ok(codes.includes(error.code), `Code ${error.code}, erwartet ${codes.join(' oder ')}`);
    return true;
  });
}

/** Zeilen mit genug Text, dass eine Seite nicht als Scan gilt */
/** Megabyte (Speichergrenzen des Lesers) */
const MB = 1024 * 1024;

const textPage = (/** @type {number} */ n) => [`Seite ${n}: Ein Subnetz teilt ein Netzwerk in kleinere Bereiche.`, `DHCP vergibt Adressen auf Seite ${n}.`];

/** Kindprozesse dieses Testprozesses, die read-worker.js ausführen */
function liveWorkers() {
  const lines = execFileSync('ps', ['-A', '-o', 'ppid=,command='], { encoding: 'utf8' }).split('\n');
  return lines.filter((line) => line.trim().startsWith(`${process.pid} `) && line.includes('read-worker.js'));
}

test('PDF mit Textebene: unpdf liest den Text (mit Umlauten, Klammern, Zeilen) und die Seitenzahl, im Kindprozess', async () => {
  const lines = [
    `Subnetzmaske f${ch(0xfc)}r ein Netz der Klasse C: 255.255.255.0`,
    'Klammern (wie hier) und ein Backslash \\ bleiben erhalten.',
  ];
  const file = fileWith(textPdfBytes([lines, textPage(2)]));
  const result = await readSheet(file, 'pdf');
  assert.equal(result.mode, 'text');
  assert.equal(result.mode === 'text' && result.pages, 2);
  const text = result.mode === 'text' ? result.text : '';
  for (const line of [...lines, ...textPage(2)]) assert.ok(text.includes(line), `«${line}» fehlt in: ${text}`);
  assert.ok(text.indexOf(lines[1]) < text.indexOf(textPage(2)[0]), 'Seiten in ihrer Reihenfolge');
  assert.equal(text, text.trim(), 'ohne Leerraum am Rand');
  // Dasselbe ohne Kindprozess
  assert.deepEqual(await pdfContent(fs.readFileSync(file)), result);
});

test('PDF-Scan: kaum Text (unter 40 Zeichen pro Seite) → das PDF selbst geht an die KI; 40 Seiten ja, 41 → too_many_pages', async () => {
  assert.equal(MAX_SCAN_PAGES, 40);
  // Ganz ohne Text (nur Bilder) und mit einer Seitenzahl unten: beides ein Scan
  assert.deepEqual(await readSheet(fileWith(textPdfBytes([[], [], []])), 'pdf'), { mode: 'pdf', pages: 3 });
  assert.deepEqual(await readSheet(fileWith(textPdfBytes([['Seite 1'], ['Seite 2']])), 'pdf'), { mode: 'pdf', pages: 2 });
  // Grenze: 40 Zeichen auf einer Seite sind Text, 39 noch ein Scan
  const forty = 'x'.repeat(40);
  assert.deepEqual(await pdfContent(textPdfBytes([[forty]])), { mode: 'text', text: forty, pages: 1 });
  assert.deepEqual(await pdfContent(textPdfBytes([[forty.slice(1)]])), { mode: 'pdf', pages: 1 });

  const pages = (/** @type {number} */ n) => Array.from({ length: n }, () => /** @type {string[]} */ ([]));
  assert.deepEqual(await readSheet(fileWith(textPdfBytes(pages(MAX_SCAN_PAGES))), 'pdf'), { mode: 'pdf', pages: 40 });
  await rejectsWith(readSheet(fileWith(textPdfBytes(pages(MAX_SCAN_PAGES + 1))), 'pdf'), 'too_many_pages');
  // Die Seitengrenze gilt nur für Scans: Ein langes Text-PDF wird gelesen
  const long = await readSheet(fileWith(textPdfBytes(Array.from({ length: 41 }, (_, i) => textPage(i + 1)))), 'pdf');
  assert.deepEqual([long.mode, long.mode === 'text' && long.pages], ['text', 41]);
});

test('PDF kaputt → unreadable (kein Absturz, kein Hängen)', async () => {
  await rejectsWith(readSheet(fileWith(pdfBytes('ohne Seitenbaum')), 'pdf'), 'unreadable');
  await rejectsWith(readSheet(fileWith('%PDF-1.7\nnur Müll'), 'pdf'), 'unreadable');
  const truncated = textPdfBytes([textPage(1)]);
  await rejectsWith(readSheet(fileWith(truncated.subarray(0, 60)), 'pdf'), 'unreadable');
});

test('PDF ohne eine einzige Seite gilt als leer (geht nicht als Dokument an die KI)', async () => {
  const noPages = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n'
    + '2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'latin1');
  await rejectsWith(readSheet(fileWith(noPages), 'pdf'), ['empty', 'unreadable']);
});

test('DOCX: Absätze als Zeilen, Tabulatoren, Umbrüche und Zeichenreferenzen; gespeichert und komprimiert wie aus Word', async () => {
  const body = '<w:p><w:r><w:t>Erster Absatz</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t xml:space="preserve">Spalte A</w:t><w:tab/><w:t>Spalte B</w:t><w:br/><w:t>neue Zeile</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>R&amp;D &lt;Netz&gt; &quot;zitiert&quot; &apos;x&apos; &#228; &#xE9; &#x1F600; &#0; &#x110000;</w:t></w:r></w:p>'
    // Einzelne Surrogate (D800–DFFF) sind kein gültiger Text, auch nicht als Paar aus zwei Referenzen
    + '<w:p><w:r><w:t>a&#xD800;b&#56320;c&#xD83D;&#xDE00;d&#xdfff;e&#xE000;</w:t></w:r></w:p>';
  const expected = `Erster Absatz\nSpalte A\tSpalte B\nneue Zeile\nR&D <Netz> "zitiert" 'x' ${ch(0xe4)} ${ch(0xe9)} ${ch(0x1f600)}  \nabcde${ch(0xe000)}`;
  assert.equal(docxText(docxBytes('', { body })), `${expected}\n`);
  assert.equal(docxText(docxBytes('', { body, document: { deflate: true } })), `${expected}\n`);
  assert.ok(docxText(docxBytes('', { body })).isWellFormed(), 'keine einzelnen Surrogate im Text');
  const result = await readSheet(fileWith(docxBytes('', { body, document: { deflate: true } })), 'docx');
  assert.deepEqual(result, { mode: 'text', text: expected.trim(), pages: null });
  assert.deepEqual(await readSheet(fileWith(docxBytes('Aufgabe 2')), 'docx'), { mode: 'text', text: 'Aufgabe 2', pages: null });
});

test('DOCX als ZIP64: Ende-Record und Einträge mit Grössen und Lage nur im Zusatzfeld werden gelesen', async () => {
  for (const options of [{ zip64: true }, { zip64Entries: true }, { zip64: true, zip64Entries: true }, { zip64: true, zip64Entries: true, document: { deflate: true } }]) {
    const result = await readSheet(fileWith(docxBytes('Inhalt aus ZIP64', options)), 'docx');
    assert.deepEqual(result, { mode: 'text', text: 'Inhalt aus ZIP64', pages: null }, JSON.stringify(options));
  }
});

test('DOCX als Zip-Bombe (über 20 MB entpackt, ehrlich oder gelogen angegeben) → unreadable, schnell und ohne Absturz', async () => {
  const bomb = Buffer.alloc(21 * 1024 * 1024, '<w:p/>');
  for (const declaredSize of [undefined, 1000]) {
    // word/document.xml mit 21 MiB, komprimiert nur ein paar KB; die Grösse ehrlich oder gelogen
    const file = fileWith(zipBytes([
      ['[Content_Types].xml', '<Types/>'],
      ['word/document.xml', bomb, { deflate: true, declaredSize }],
    ]));
    assert.ok(fs.statSync(file).size < 100_000, 'die Bombe selbst ist klein');
    const started = Date.now();
    await rejectsWith(readSheet(file, 'docx'), 'unreadable');
    assert.ok(Date.now() - started < 10_000, 'ohne langes Entpacken');
    assert.throws(() => docxText(fs.readFileSync(file)), (error) => error instanceof ReadError && error.code === 'unreadable');
  }
});

test('DOCX kaputt oder ohne Dokument → unreadable; ohne Text → empty; zu lang → too_long', async () => {
  await rejectsWith(readSheet(fileWith(xlsxLikeBytes()), 'docx'), 'unreadable');
  const whole = docxBytes('Abgeschnitten');
  await rejectsWith(readSheet(fileWith(whole.subarray(0, whole.length - 30)), 'docx'), 'unreadable');
  // Kopf des Eintrags word/document.xml zerstört; komprimierte Daten verdorben
  const broken = Buffer.from(whole);
  const header = broken.indexOf('word/document.xml<?xml') - 30;
  assert.equal(broken.readUInt32LE(header), 0x04034b50);
  broken.fill(0, header, header + 4);
  await rejectsWith(readSheet(fileWith(broken), 'docx'), 'unreadable');
  const deflated = docxBytes('Komprimiert', { document: { deflate: true } });
  const spoiled = Buffer.from(deflated);
  const data = spoiled.indexOf('word/document.xml') + 'word/document.xml'.length;
  spoiled.fill(0xff, data, data + 8);
  await rejectsWith(readSheet(fileWith(spoiled), 'docx'), 'unreadable');
  await rejectsWith(readSheet(fileWith(docxBytes('', { body: '<w:p/><w:p><w:r><w:t>   </w:t></w:r></w:p>' })), 'docx'), 'empty');
  await rejectsWith(readSheet(fileWith(docxBytes('y'.repeat(MAX_TEXT_CHARS + 1), { document: { deflate: true } })), 'docx'), 'too_long');
});

test('Foto → Bildblock für die KI (der Inhalt wird lokal nicht gelesen)', async () => {
  assert.deepEqual(await readSheet(fileWith(jpegBytes('Handyfoto')), 'image'), { mode: 'image' });
  assert.deepEqual(await readSheetContent(path.join(dir, 'gibt-es-nicht'), 'image'), { mode: 'image' });
});

test('Text: BOM weg, Rand getrimmt; leer oder nur Leerraum → empty; bis 200 000 Zeichen ja, darüber too_long', async () => {
  const bom = ch(0xfeff);
  assert.deepEqual(await readSheet(fileWith(`${bom}Notizen zur Lektion\nSubnetz: 255.255.255.0\n`), 'text'),
    { mode: 'text', text: 'Notizen zur Lektion\nSubnetz: 255.255.255.0', pages: null });
  // Nur das BOM am Anfang fällt weg
  const inner = await readSheetContent(fileWith(`a${bom}b`), 'text');
  assert.equal(inner.mode === 'text' && inner.text, `a${bom}b`);
  for (const empty of ['', '   \n\t\n', bom, `${bom}  \n`]) await rejectsWith(readSheet(fileWith(empty), 'text'), 'empty');
  assert.equal(MAX_TEXT_CHARS, 200_000);
  const exact = await readSheet(fileWith(`  ${'z'.repeat(MAX_TEXT_CHARS)}  \n`), 'text');
  assert.equal(exact.mode === 'text' && exact.text.length, MAX_TEXT_CHARS);
  await rejectsWith(readSheet(fileWith('z'.repeat(MAX_TEXT_CHARS + 1)), 'text'), 'too_long');
  // Zeichen, nicht Bytes: 200 000 Umlaute (400 000 Bytes) sind erlaubt
  const umlauts = await readSheet(fileWith(ch(0xe4).repeat(MAX_TEXT_CHARS)), 'text');
  assert.equal(umlauts.mode === 'text' && umlauts.text.length, MAX_TEXT_CHARS);
});

test('Fehlende Datei → unreadable (der Kindprozess meldet einen Code, keinen Pfad und keinen Inhalt)', async () => {
  await rejectsWith(readSheet(path.join(dir, 'fehlt'), 'text'), 'unreadable');
  await rejectsWith(readSheet(path.join(dir, 'fehlt'), 'pdf'), 'unreadable');
  await assert.rejects(readSheet(path.join(dir, 'fehlt'), 'docx'), (error) => {
    assert.ok(error instanceof ReadError);
    assert.equal(error.message, 'unreadable', 'kein Pfad in der Meldung');
    return true;
  });
});

test('Zeitgrenze: readSheet(…, { timeoutMs }) bricht mit timeout ab und beendet den Kindprozess', async () => {
  const file = fileWith(textPdfBytes(Array.from({ length: 30 }, (_, i) => textPage(i + 1))));
  await rejectsWith(readSheet(file, 'pdf', { timeoutMs: 1 }), 'timeout');
  // SIGKILL wirkt sofort; ps braucht einen Moment, bis der Prozess weg ist
  for (let i = 0; i < 100 && liveWorkers().length > 0; i++) await sleep(20);
  assert.deepEqual(liveWorkers(), [], 'kein Leseprozess lebt weiter');
  // Mit genug Zeit geht dasselbe Blatt
  const result = await readSheet(file, 'pdf', { timeoutMs: 30_000 });
  assert.deepEqual([result.mode, result.mode === 'text' && result.pages], ['text', 30]);
  // Mehrere Leseprozesse nacheinander und gleichzeitig hinterlassen keine Kindprozesse
  await Promise.all([readSheet(file, 'pdf'), readSheet(fileWith('Text'), 'text'), readSheet(file, 'image')]);
  for (let i = 0; i < 100 && liveWorkers().length > 0; i++) await sleep(20);
  assert.deepEqual(liveWorkers(), []);
});

test('PDF-Bombe (wenige hundert KB, entpackt 256 MB) → too_large durch die Speichergrenze; ein normales PDF liegt darunter', async () => {
  const bomb = await pdfBombBytes(256);
  assert.ok(bomb.length < 1024 * 1024, `die Bombe selbst ist klein (${bomb.length} Byte)`);
  const file = fileWith(bomb);
  const started = Date.now();
  await rejectsWith(readSheet(file, 'pdf', { maxRssBytes: 160 * MB, timeoutMs: 30_000 }), 'too_large');
  assert.ok(Date.now() - started < 10_000, `schnell abgebrochen (${Date.now() - started} ms)`);
  for (let i = 0; i < 100 && liveWorkers().length > 0; i++) await sleep(20);
  assert.deepEqual(liveWorkers(), [], 'der Speicherfresser ist beendet');
  // Mit derselben Grenze geht ein gewöhnliches Blatt durch
  const normal = await readSheet(fileWith(textPdfBytes([textPage(1), textPage(2)])), 'pdf', { maxRssBytes: 160 * MB });
  assert.equal(normal.mode, 'text');
});

test('Immer nur ein Leser: Gleichzeitige Aufträge laufen nacheinander, auch nach einem Abbruch geht es weiter', async () => {
  const slow = fileWith(await pdfBombBytes(256));
  const quick = fileWith('Kurzer Text zum Lesen');
  /** @type {string[]} */
  const order = [];
  let most = 0;
  const poll = setInterval(() => {
    most = Math.max(most, liveWorkers().length);
  }, 30);
  try {
    await Promise.all([
      // Ohne Speichergrenze, mit kurzer Zeitgrenze: belegt den Leser eine Weile und bricht dann ab
      readSheet(slow, 'pdf', { timeoutMs: 700, maxRssBytes: 64 * 1024 * MB }).then(() => order.push('langsam fertig'), () => order.push('langsam abgebrochen')),
      readSheet(quick, 'text').then(() => order.push('Text')),
      readSheet(quick, 'image').then(() => order.push('Foto')),
    ]);
  } finally {
    clearInterval(poll);
  }
  assert.deepEqual(order, ['langsam abgebrochen', 'Text', 'Foto'], 'in der Reihenfolge der Aufträge, der schnelle wartet');
  assert.ok(most <= 1, `${most} Leseprozesse gleichzeitig`);
});

test('Leseprozess endet, wenn der Server wegfällt (Verbindung getrennt)', async () => {
  const child = fork(path.join(import.meta.dirname, '..', 'server', 'sheets', 'read-worker.js'), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  await new Promise((resolve) => child.once('spawn', resolve));
  child.disconnect();
  const code = await Promise.race([exited, sleep(5_000).then(() => 'läuft noch')]);
  if (code === 'läuft noch') child.kill('SIGKILL');
  assert.equal(code, 0);
});
