// Pfade zum eingefrorenen Lernfluss und Schutz der echten Lerndaten.
// Die Umsetzung liegt in server/protect-lernfluss.js, weil auch der Server sie braucht.
export {
  APP_DIR,
  LERNFLUSS_DIR,
  REAL_DATA_DIR,
  REAL_DATA_FILE,
  assertOutsideRealData,
  isInRealData,
} from '../server/protect-lernfluss.js';
