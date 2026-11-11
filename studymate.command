#!/bin/bash
# Doppelklick startet StudyMate (im Aufbau) auf http://127.0.0.1:4100 und öffnet den Browser.
# Lernfluss läuft davon unabhängig weiter über start.command.
cd "$(dirname "$0")/app" || exit 1
export PATH="$HOME/.local/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js wurde nicht gefunden. Bitte installiere Node.js (https://nodejs.org) und versuche es erneut."
  read -r -p "Drücke Enter zum Schliessen …"
  exit 1
fi

# Browser erst öffnen, wenn der Server antwortet
(for _ in $(seq 1 50); do
  if curl -s -o /dev/null http://127.0.0.1:4100/; then open http://127.0.0.1:4100/; break; fi
  sleep 0.1
done) &

# Lokale Einstellungen (API-Key, KI-Freigabe, Budget) aus var/studymate.env, falls vorhanden.
# Die Datei liegt in var/ und kommt nie ins Repository.
node --env-file-if-exists=var/studymate.env server.js
