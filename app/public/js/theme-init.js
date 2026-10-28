// Gespeichertes Farbschema vor dem ersten Zeichnen setzen (kein Aufblitzen).
// Eigene Datei statt Inline-Skript, damit die Content-Security-Policy Inline-Skripte verbieten kann.
try {
  const theme = localStorage.getItem('studymate-theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {
  // Speicher nicht verfügbar: Es gilt die Systemeinstellung.
}
