// Soll-Stand des eingefrorenen Lernfluss: Prüfsumme und Ausführbar-Bit jeder Codedatei.
// Das Manifest darf nur aus dem git-Tag lernfluss-1.0 entstehen, nie aus einem
// beliebigen Arbeitsstand (sonst würde der Wächter still auf Änderungen geeicht).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { APP_DIR, LERNFLUSS_DIR } from './lernfluss-paths.js';

export const MANIFEST_FILE = path.join(APP_DIR, 'tools', 'lernfluss-manifest.json');
export const LERNFLUSS_TAG = 'lernfluss-1.0';
const TOP_LEVEL_FILES = ['server.js', 'package.json', 'README.md', 'start.command'];
// ~/.local/node/bin/git ist auf diesem Mac ein Platzhalter; das echte git liegt hier
const GIT = process.env.STUDYMATE_GIT ?? '/Library/Developer/CommandLineTools/usr/bin/git';

/** @typedef {{ sha256: string, executable: boolean }} FileEntry */
/** @typedef {{ tag: string, commit: string, files: Record<string, FileEntry> }} Manifest */

/** @param {Buffer} content */
function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

/** @param {string} rel */
function isCodeFile(rel) {
  return TOP_LEVEL_FILES.includes(rel) || rel.startsWith('public/');
}

/**
 * Liest den aktuellen Lernfluss-Code. Symlinks werden gemeldet, aber nie verfolgt.
 * @returns {{ entries: Record<string, FileEntry>, problems: string[] }}
 */
export function readCurrentCode() {
  /** @type {Record<string, FileEntry>} */
  const entries = {};
  /** @type {string[]} */
  const problems = [];
  const publicDir = path.join(LERNFLUSS_DIR, 'public');
  const publicFiles = fs.readdirSync(publicDir, { recursive: true, withFileTypes: true })
    .filter((dirent) => dirent.name !== '.DS_Store' && !dirent.isDirectory())
    .map((dirent) => path.relative(LERNFLUSS_DIR, path.join(dirent.parentPath, dirent.name)).split(path.sep).join('/'));
  const topLevel = TOP_LEVEL_FILES.filter((rel) => fs.existsSync(path.join(LERNFLUSS_DIR, rel)));

  for (const rel of [...topLevel, ...publicFiles].sort()) {
    const file = path.join(LERNFLUSS_DIR, rel);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) {
      problems.push(`Symlink (wird nicht verfolgt): ${rel}`);
      continue;
    }
    if (!stat.isFile()) continue;
    entries[rel] = { sha256: sha256(fs.readFileSync(file)), executable: (stat.mode & 0o111) !== 0 };
  }
  return { entries, problems };
}

/**
 * Vergleicht den Lernfluss-Code mit dem Manifest.
 * @returns {string[]} Abweichungen (leer = unverändert)
 */
export function compareWithManifest() {
  /** @type {Manifest} */
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
  const { entries, problems } = readCurrentCode();
  for (const [rel, expected] of Object.entries(manifest.files)) {
    const actual = entries[rel];
    if (!actual) problems.push(`fehlt: ${rel}`);
    else if (actual.sha256 !== expected.sha256) problems.push(`geändert: ${rel}`);
    else if (actual.executable !== expected.executable) problems.push(`Ausführbar-Bit geändert: ${rel}`);
  }
  for (const rel of Object.keys(entries)) {
    if (!(rel in manifest.files)) problems.push(`neu: ${rel}`);
  }
  return problems;
}

/** @param {string[]} args */
function git(args) {
  return execFileSync(GIT, ['-C', LERNFLUSS_DIR, ...args], { maxBuffer: 64 * 1024 * 1024 });
}

/**
 * Schreibt das Manifest neu, aber nur, wenn der Arbeitsstand byte-gleich zum Tag ist.
 * @returns {Manifest}
 */
export function writeManifestFromTag() {
  const commit = git(['rev-parse', `${LERNFLUSS_TAG}^{commit}`]).toString().trim();
  const { entries, problems } = readCurrentCode();
  if (problems.length > 0) throw new Error(`Manifest nicht geschrieben:\n  ${problems.join('\n  ')}`);

  const tagFiles = git(['ls-tree', '-r', LERNFLUSS_TAG]).toString().trim().split('\n')
    .map((line) => /^(\d+) blob \w+\t(.+)$/.exec(line))
    .filter((match) => match !== null && isCodeFile(match[2]));
  /** @type {string[]} */
  const mismatches = [];
  for (const match of tagFiles) {
    if (!match) continue;
    const [, mode, rel] = match;
    const entry = entries[rel];
    if (!entry) mismatches.push(`fehlt: ${rel}`);
    else if (sha256(git(['show', `${LERNFLUSS_TAG}:${rel}`])) !== entry.sha256) mismatches.push(`geändert: ${rel}`);
    else if ((mode === '100755') !== entry.executable) mismatches.push(`Ausführbar-Bit geändert: ${rel}`);
  }
  const tagged = new Set(tagFiles.map((match) => match?.[2]));
  for (const rel of Object.keys(entries)) if (!tagged.has(rel)) mismatches.push(`neu: ${rel}`);
  if (mismatches.length > 0) {
    throw new Error(`Der Arbeitsstand weicht von ${LERNFLUSS_TAG} ab, Manifest nicht geschrieben:\n  ${mismatches.join('\n  ')}`);
  }

  /** @type {Manifest} */
  const manifest = { tag: LERNFLUSS_TAG, commit, files: entries };
  fs.writeFileSync(MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}
