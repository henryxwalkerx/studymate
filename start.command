#!/bin/bash
# Doppelklick startet Lernfluss und öffnet den Browser.
cd "$(dirname "$0")" || exit 1
export PATH="$HOME/.local/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js wurde nicht gefunden. Bitte installiere Node.js (https://nodejs.org) und versuche es erneut."
  read -r -p "Drücke Enter zum Schließen …"
  exit 1
fi

node server.js --open
