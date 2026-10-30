// Arbeitsblätter, reine Regeln: gemeinsame Prüfungen aus shared/sheets.js (Browser und Server)
// und die Erkennung des Typs am Inhalt (server/sheets/detect.js).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { detectSheetKind } from '../server/sheets/detect.js';
import {
  MAX_NAME_LENGTH, MAX_PHOTO_INPUT_BYTES, MAX_SHEET_BYTES, SHEET_EXTENSION, checkSheetFile, cleanSheetName, extensionOf, formatFileSize,
  kindFromName, sheetKind,
} from '../shared/sheets.js';
import { docxBytes, exeBytes, heicBytes, jpegBytes, pdfBytes, plainZipBytes, pngBytes, xlsxLikeBytes, zipBytes } from './helpers/sheet-files.js';

/** Zeichen aus Codepunkt (Steuer- und Bidi-Zeichen stehen so nie roh im Quelltext) */
const ch = (/** @type {number} */ code) => String.fromCodePoint(code);

const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-detect-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

let fileCounter = 0;
/**
 * Schreibt den Inhalt in eine Temp-Datei und erkennt ihn.
 * @param {Buffer | string} content
 */
function detect(content) {
  const file = path.join(dir, `f${fileCounter++}`);
  fs.writeFileSync(file, content);
  return detectSheetKind(file);
}

// --- shared/sheets.js -------------------------------------------------------------------------

test('Grenze: genau 20 MiB, Fotos vor dem Verkleinern 50 MiB, Namen höchstens 200 Zeichen', () => {
  assert.equal(MAX_SHEET_BYTES, 20 * 1024 * 1024);
  assert.equal(MAX_SHEET_BYTES, 20_971_520);
  assert.equal(MAX_PHOTO_INPUT_BYTES, 50 * 1024 * 1024);
  assert.equal(MAX_NAME_LENGTH, 200);
});

test('extensionOf: kleingeschrieben, ohne Punkt; versteckte Dateien und fehlende Endung → leer', () => {
  assert.equal(extensionOf('Blatt.PDF'), 'pdf');
  assert.equal(extensionOf('archiv.tar.gz'), 'gz');
  assert.equal(extensionOf('ohne-endung'), '');
  assert.equal(extensionOf('.bashrc'), '');
  assert.equal(extensionOf('punkt-am-ende.'), '');
});

test('sheetKind: MIME-Typ oder Endung; Fotos in allen üblichen Formaten', () => {
  assert.equal(sheetKind({ name: 'x', type: 'application/pdf' }), 'pdf');
  assert.equal(sheetKind({ name: 'x.bin', type: 'APPLICATION/PDF' }), 'pdf');
  assert.equal(sheetKind({ name: 'x', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'docx');
  assert.equal(sheetKind({ name: 'x', type: 'text/plain' }), 'text');
  assert.equal(sheetKind({ name: 'x', type: 'image/heic' }), 'image');
  assert.equal(sheetKind({ name: 'Notizen.TXT', type: '' }), 'text');
  for (const extension of ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif', 'bmp', 'tif', 'tiff']) {
    assert.equal(sheetKind({ name: `foto.${extension.toUpperCase()}` }), 'image', extension);
  }
  for (const name of ['setup.exe', 'archiv.zip', 'tabelle.xlsx', 'alt.doc', 'seite.html', 'bild.svg', 'ohne-endung', '.pdf']) {
    assert.equal(sheetKind({ name }), null, name);
  }
  assert.equal(sheetKind({ name: 'x', type: 'application/octet-stream' }), null);
});

test('kindFromName: nur die Endung zählt (der MIME-Typ des Browsers ist eine Behauptung)', () => {
  assert.equal(kindFromName('Blatt.pdf'), 'pdf');
  assert.equal(kindFromName('Blatt.DOCX'), 'docx');
  assert.equal(kindFromName('notizen.txt'), 'text');
  assert.equal(kindFromName('IMG_1234.jpg'), 'image');
  assert.equal(kindFromName('virus.exe'), null);
  assert.equal(kindFromName('blatt.pdf.exe'), null);
  assert.equal(kindFromName('blatt.exe.pdf'), 'pdf');
});

test('checkSheetFile: Typ vor Grösse, genau 20 MiB erlaubt, 20 MiB + 1 Byte nicht, leer nicht', () => {
  assert.deepEqual(checkSheetFile({ name: 'a.pdf', size: 1 }), { ok: true, kind: 'pdf' });
  assert.deepEqual(checkSheetFile({ name: 'a.pdf', size: MAX_SHEET_BYTES }), { ok: true, kind: 'pdf' });
  assert.deepEqual(checkSheetFile({ name: 'a.pdf', size: MAX_SHEET_BYTES + 1 }), { ok: false, reason: 'size' });
  assert.deepEqual(checkSheetFile({ name: 'a.pdf', size: 0 }), { ok: false, reason: 'empty' });
  // Der Typ ist der wichtigere Grund
  assert.deepEqual(checkSheetFile({ name: 'a.exe', size: MAX_SHEET_BYTES + 1 }), { ok: false, reason: 'type' });
  assert.deepEqual(checkSheetFile({ name: 'a.exe', size: 0 }), { ok: false, reason: 'type' });
  assert.deepEqual(checkSheetFile({ name: 'scan', type: 'image/png', size: 10 }), { ok: true, kind: 'image' });
  // Nicht-Fotos: 20 MiB, egal welche Art
  for (const name of ['a.docx', 'a.txt']) {
    assert.deepEqual(checkSheetFile({ name, size: MAX_SHEET_BYTES }), { ok: true, kind: kindFromName(name) }, name);
    assert.deepEqual(checkSheetFile({ name, size: MAX_SHEET_BYTES + 1 }), { ok: false, reason: 'size' }, name);
  }
});

test('checkSheetFile: Fotos bis 50 MiB (der Browser verkleinert sie vor dem Hochladen), darüber nicht', () => {
  assert.deepEqual(checkSheetFile({ name: 'IMG_1.HEIC', size: MAX_SHEET_BYTES + 1 }), { ok: true, kind: 'image' });
  assert.deepEqual(checkSheetFile({ name: 'IMG_1.jpg', size: MAX_PHOTO_INPUT_BYTES }), { ok: true, kind: 'image' });
  assert.deepEqual(checkSheetFile({ name: 'IMG_1.jpg', size: MAX_PHOTO_INPUT_BYTES + 1 }), { ok: false, reason: 'size' });
  assert.deepEqual(checkSheetFile({ name: 'kamera', type: 'image/heic', size: 30 * 1024 * 1024 }), { ok: true, kind: 'image' });
  assert.deepEqual(checkSheetFile({ name: 'IMG_1.png', size: 0 }), { ok: false, reason: 'empty' });
  // Ein PDF, das sich als Foto ausgibt, bekommt die Foto-Grenze nicht: Die Endung zählt zuerst
  assert.deepEqual(checkSheetFile({ name: 'scan.pdf', type: 'image/jpeg', size: MAX_SHEET_BYTES + 1 }), { ok: false, reason: 'size' });
});

test('SHEET_EXTENSION: erwartete Endung je Art passt zur Erkennung am Namen (Fotos immer .jpg)', () => {
  assert.deepEqual(SHEET_EXTENSION, { pdf: 'pdf', docx: 'docx', text: 'txt', image: 'jpg' });
  for (const [kind, extension] of Object.entries(SHEET_EXTENSION)) {
    assert.equal(kindFromName(`blatt.${extension}`), kind, kind);
  }
});

test('cleanSheetName: Pfadteile und «..» fallen weg (Schrägstrich und Backslash)', () => {
  assert.equal(cleanSheetName('../../etc/passwd.txt'), 'passwd.txt');
  assert.equal(cleanSheetName('..\\..\\Windows\\System32\\blatt.pdf'), 'blatt.pdf');
  assert.equal(cleanSheetName('C:\\Users\\Lena\\Desktop\\Prüfung.docx'), 'Prüfung.docx');
  assert.equal(cleanSheetName('/absolut/pfad/foto.jpg'), 'foto.jpg');
  assert.equal(cleanSheetName('gemischt/a\\b/c.txt'), 'c.txt');
  for (const name of ['..', '.', '../..', 'ordner/', 'ordner\\', '/', 'a/..', 'a\\.', '', '   ']) {
    assert.equal(cleanSheetName(name), null, JSON.stringify(name));
  }
});

test('cleanSheetName: Steuer-, Bidi- und unsichtbare Zeichen fallen weg, Leerraum am Rand auch', () => {
  const removed = [0x00, 0x07, 0x09, 0x0a, 0x0d, 0x1b, 0x1f, 0x7f, 0x85, 0x9f, 0x200b, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2060, 0x2066, 0x2069, 0xfeff];
  for (const code of removed) {
    assert.equal(cleanSheetName(`Bl${ch(code)}att.pdf`), 'Blatt.pdf', code.toString(16));
  }
  // Klassischer Trick: «Rechnung[RLO]fdp.exe» sähe wie «…exe.pdf» aus
  assert.equal(cleanSheetName(`Rechnung${ch(0x202e)}fdp.exe`), 'Rechnungfdp.exe');
  assert.equal(cleanSheetName(`  ${ch(0xfeff)}Blatt 1.pdf ${ch(0x0a)} `), 'Blatt 1.pdf');
  assert.equal(cleanSheetName(`${ch(0x00)}${ch(0x1f)}${ch(0x200b)}`), null, 'nur unsichtbare Zeichen → kein Name');
  // Ganz normale Zeichen bleiben, auch Umlaute, Anführungszeichen und Emoji
  assert.equal(cleanSheetName('Übung „Netz" (1) – 100%.pdf'), 'Übung „Netz" (1) – 100%.pdf');
  assert.equal(cleanSheetName(`Notizen ${ch(0x1f4dd)}.txt`), `Notizen ${ch(0x1f4dd)}.txt`);
});

test('cleanSheetName: lange Namen werden auf 200 Zeichen gekürzt und behalten ihre Endung', () => {
  const exact = `${'a'.repeat(MAX_NAME_LENGTH - 4)}.pdf`;
  assert.equal(cleanSheetName(exact), exact, 'genau 200 Zeichen bleiben');

  const long = cleanSheetName(`${'b'.repeat(500)}.docx`);
  assert.equal(long?.length, MAX_NAME_LENGTH);
  assert.ok(long?.endsWith('.docx'));
  assert.equal(kindFromName(long ?? ''), 'docx');

  // Gezählt werden Zeichen (Codepunkte), nicht UTF-16-Einheiten; kein halbes Emoji am Schnitt
  const emoji = cleanSheetName(`${ch(0x1f600).repeat(300)}.pdf`) ?? '';
  assert.equal([...emoji].length, MAX_NAME_LENGTH);
  assert.ok(emoji.endsWith('.pdf'));
  assert.ok(emoji.isWellFormed(), 'keine einzelnen Surrogate');

  // Eine «Endung» ab 12 Zeichen ist keine: einfach abschneiden
  const odd = cleanSheetName(`${'c'.repeat(300)}.abcdefghijkl`) ?? '';
  assert.equal(odd.length, MAX_NAME_LENGTH);
  assert.equal(odd, 'c'.repeat(MAX_NAME_LENGTH));
});

test('formatFileSize: Grenzen, immer aufgerundet (knapp über 20 MiB ist nicht «20 MB»)', () => {
  assert.equal(formatFileSize(0), '0 KB');
  assert.equal(formatFileSize(-1), '0 KB');
  assert.equal(formatFileSize(1), '1 KB');
  assert.equal(formatFileSize(1024), '1 KB');
  assert.equal(formatFileSize(1025), '2 KB');
  assert.equal(formatFileSize(850 * 1024), '850 KB');
  assert.equal(formatFileSize(1000 * 1024 - 1), '1000 KB');
  assert.equal(formatFileSize(1000 * 1024), '1 MB');
  assert.equal(formatFileSize(1.5 * 1024 * 1024), '1.5 MB');
  assert.equal(formatFileSize(Math.round(19.65 * 1024 * 1024)), '19.7 MB');
  assert.equal(formatFileSize(MAX_SHEET_BYTES - 1), '20 MB');
  assert.equal(formatFileSize(MAX_SHEET_BYTES), '20 MB');
  assert.equal(formatFileSize(MAX_SHEET_BYTES + 1), '20.1 MB');
  assert.equal(formatFileSize(300 * 1024 * 1024), '300 MB');
});

// --- server/sheets/detect.js ------------------------------------------------------------------

test('Erkennung: PDF, JPEG, echtes Mini-DOCX und UTF-8-Text', () => {
  assert.equal(detect(pdfBytes()), 'pdf');
  assert.equal(detect(Buffer.from('%PDF-')), 'pdf');
  assert.equal(detect(jpegBytes()), 'image');
  assert.equal(detect(docxBytes()), 'docx');
  assert.equal(detect('Arbeitsblatt Modul 901\nAufgabe 1: Äpfel, Öl, Übung – «ß» 😀\n'), 'text');
  assert.equal(detect(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('mit BOM')])), 'text');
  assert.equal(detect('x'), 'text');
});

test('Erkennung: DOCX auch mit Archiv-Kommentar; das Inhaltsverzeichnis entscheidet, nicht die Endung', () => {
  assert.equal(detect(docxBytes('Text', { comment: 'Kommentar am Ende des Archivs' })), 'docx');
  assert.equal(detect(docxBytes('Text', { comment: 'k'.repeat(65_535) })), 'docx', 'längster erlaubter Kommentar');
});

test('Erkennung: ZIP braucht die ganze Signatur «PK\\x03\\x04»', () => {
  const docx = docxBytes();
  const broken = Buffer.from(docx);
  broken[3] = 0x05; // PK\x03\x05: kein ZIP, und wegen der Nullbytes auch kein Text
  assert.equal(detect(broken), null);
  assert.equal(detect(Buffer.from('PK')), 'text');
  assert.equal(detect(Buffer.from([0x50, 0x4b, 0x03])), 'text', 'drei Byte sind noch kein Archiv');
});

test('Erkennung: ZIP64-DOCX (Inhaltsverzeichnis nur im ZIP64-Ende) wird erkannt, ZIP64-XLSX nicht', () => {
  assert.equal(detect(docxBytes('ZIP64', { zip64: true })), 'docx');
  assert.equal(detect(docxBytes('ZIP64', { zip64: true, comment: 'mit Kommentar' })), 'docx');
  assert.equal(detect(zipBytes([['[Content_Types].xml', '<Types/>'], ['xl/workbook.xml', '<w/>']], { zip64: true })), null);
});

test('Erkennung: kaputtes ZIP64 ergibt null und wirft nie', () => {
  const good = docxBytes('ZIP64', { zip64: true });
  const end = good.length - 22;
  const locator = end - 20;
  const record = locator - 56;
  assert.equal(good.readUInt32LE(locator), 0x07064b50, 'Aufbau wie erwartet');
  assert.equal(good.readUInt32LE(record), 0x06064b50, 'Aufbau wie erwartet');
  /** @param {(buffer: Buffer) => void} change */
  const variant = (change) => {
    const copy = Buffer.from(good);
    change(copy);
    return copy;
  };
  const cases = /** @type {Array<[string, Buffer]>} */ ([
    ['Locator mit falscher Signatur', variant((b) => b.writeUInt32LE(0x12345678, locator))],
    ['Record-Position genau am Dateiende', variant((b) => b.writeBigUInt64LE(BigInt(good.length), locator + 8))],
    ['Record-Position knapp zu weit hinten', variant((b) => b.writeBigUInt64LE(BigInt(good.length - 55), locator + 8))],
    ['Record-Position 2^64 - 1', variant((b) => b.writeBigUInt64LE(0xffffffffffffffffn, locator + 8))],
    ['Record-Position zeigt auf den Dateianfang', variant((b) => b.writeBigUInt64LE(0n, locator + 8))],
    ['Record mit falscher Signatur', variant((b) => b.writeUInt32LE(0x12345678, record))],
    ['Verzeichnis-Anfang hinter dem Dateiende', variant((b) => b.writeBigUInt64LE(BigInt(good.length), record + 48))],
    ['Verzeichnis-Anfang 2^64 - 1', variant((b) => b.writeBigUInt64LE(0xffffffffffffffffn, record + 48))],
    ['Verzeichnis riesig', variant((b) => b.writeBigUInt64LE(2n ** 40n, record + 40))],
    ['mehr Einträge angekündigt als vorhanden', variant((b) => b.writeBigUInt64LE(2n ** 40n, record + 32))],
    ['ZIP64-Platzhalter ohne ZIP64-Ende', variant((b) => b.fill(0x41, record, end))],
    ['Locator läge vor dem Dateianfang', Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), good.subarray(end)])],
  ]);
  for (const [what, content] of cases) {
    assert.doesNotThrow(() => detect(content), what);
    assert.equal(detect(content), null, what);
  }
  // Auch ein klassisches ZIP, dessen Ende nur die Platzhalter trägt, ist keins
  const plain = docxBytes();
  const fake = Buffer.from(plain);
  fake.writeUInt16LE(0xffff, plain.length - 22 + 10);
  assert.equal(detect(fake), null);
});

test('Erkennung: andere Archive sind kein DOCX (ZIP, XLSX, JAR, halbe DOCX)', () => {
  assert.equal(detect(plainZipBytes()), null);
  assert.equal(detect(xlsxLikeBytes()), null);
  assert.equal(detect(zipBytes([['META-INF/MANIFEST.MF', 'Manifest-Version: 1.0\n']])), null, 'JAR');
  assert.equal(detect(zipBytes([['word/document.xml', '<w:document/>']])), null, 'ohne [Content_Types].xml');
  assert.equal(detect(zipBytes([['[Content_Types].xml', '<Types/>']])), null, 'ohne word/document.xml');
  // Name nur im Inhalt, nicht im Inhaltsverzeichnis
  assert.equal(detect(zipBytes([['a.txt', 'word/document.xml [Content_Types].xml']])), null);
  // Leeres ZIP (nur End-Eintrag) ist auch kein Text
  assert.equal(detect(zipBytes([])), null);
});

test('Erkennung: kaputte Archive werfen nicht, sondern ergeben null', () => {
  const docx = docxBytes();
  assert.equal(detect(docx.subarray(0, docx.length - 30)), null, 'Ende abgeschnitten');
  assert.equal(detect(docx.subarray(0, 40)), null, 'nur der Anfang');
  // Inhaltsverzeichnis zeigt hinter das Dateiende
  const pastEnd = Buffer.from(docx);
  pastEnd.writeUInt32LE(docx.length, docx.length - 22 + 16);
  assert.equal(detect(pastEnd), null);
  // Mehr Einträge angekündigt als vorhanden
  const tooMany = Buffer.from(docx);
  tooMany.writeUInt16LE(50, docx.length - 22 + 10);
  assert.equal(detect(tooMany), null);
  // Verzeichnis-Eintrag mit falscher Signatur
  const directoryStart = docx.readUInt32LE(docx.length - 22 + 16);
  const badEntry = Buffer.from(docx);
  badEntry.writeUInt32LE(0x12345678, directoryStart);
  assert.equal(detect(badEntry), null);
});

test('Erkennung: Fotos nur als JPEG (PNG, GIF, HEIC kommen umgewandelt an)', () => {
  assert.equal(detect(pngBytes()), null);
  // GIF-Kopf mit Bildschirmbeschreibung (1×1 Pixel, enthält Nullbytes)
  assert.equal(detect(Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00])])), null);
  assert.equal(detect(heicBytes()), null);
  assert.equal(detect(Buffer.from([0xff, 0xd8])), null, 'zu kurz für JPEG');
});

test('Erkennung: ausführbare Dateien und Binärdaten sind weder Text noch sonst etwas', () => {
  assert.equal(detect(exeBytes()), null, 'EXE (MZ)');
  assert.equal(detect(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])), null, 'ELF');
  assert.equal(detect(Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x01])), null, 'Mach-O');
  assert.equal(detect(Buffer.from('Text mit\0Nullbyte')), null, 'Nullbyte');
  assert.equal(detect(Buffer.from('Hallo', 'utf16le')), null, 'UTF-16');
  assert.equal(detect(Buffer.from('Gr\u00fc\u00dfe aus Chur', 'latin1')), null, 'Latin-1 ist kein gültiges UTF-8');
  assert.equal(detect(Buffer.from([0xc3])), null, 'abgeschnittenes UTF-8-Zeichen');
  assert.equal(detect(Buffer.alloc(0)), null, 'leer');
});

test('Erkennung: Text ist gültiges UTF-8 ohne Nullbyte, auch wenn er wie der Anfang eines Formats aussieht', () => {
  // Was nach dem Namen eines Formats klingt, ohne dessen Bytes zu haben, bleibt Text
  assert.equal(detect('%PDF ohne Bindestrich ist kein PDF\n'), 'text');
  assert.equal(detect('MZ-Ablauf: Mehrzweckhalle reservieren\n'), 'text');
  assert.equal(detect('GIF89a ist ein Bildformat\n'), 'text');
  assert.equal(detect(Buffer.from([0x0d, 0x0a, 0x09, 0x7f])), 'text', 'Steuerzeichen ohne Nullbyte');
});

test('Erkennung: Text, der zufällig mit «PK» beginnt (z. B. «PKI»), bleibt Text', () => {
  // ZIP beginnt mit «PK\x03\x04»; zwei Buchstaben allein sind kein Archiv. Ein Arbeitsblatt
  // «PKI und Zertifikate» ist in ICT-Modulen ganz normal.
  assert.equal(detect('PKI und Zertifikate\nAufgabe 1: Erkläre die Zertifikatskette.\n'), 'text');
  assert.equal(detect('PKW-Kosten pro Monat\n'), 'text');
});
