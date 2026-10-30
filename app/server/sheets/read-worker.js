// Kindprozess zum Lesen eines Arbeitsblatts (siehe read.js): bekommt Datei und Art, schickt das
// Ergebnis oder einen Fehlercode zurück und endet. Schreibt nichts ins Log (kein Blattinhalt).
import { ReadError, readSheetContent } from './read.js';

// Fällt der Server weg (Absturz, Neustart), endet auch das Lesen; spätestens nach 90 Sekunden
process.on('disconnect', () => process.exit(0));
setTimeout(() => process.exit(1), 90_000);

process.once('message', async (/** @type {any} */ message) => {
  try {
    const result = await readSheetContent(String(message.file), message.kind);
    process.send?.({ ok: true, result });
  } catch (error) {
    process.send?.({ ok: false, code: error instanceof ReadError ? error.code : 'unreadable' });
  }
});
