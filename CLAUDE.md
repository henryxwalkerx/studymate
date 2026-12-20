# StudyMate

StudyMate ist eine Prüfungstrainer-Website für IT-Lernende. Sie trainiert die ICT-Module nach Modulbaukasten (Pilot: Informatiker/in EFZ am GBC Chur). Ziel ist, dass sie als Website auf **GitHub Pages** läuft.

**Stand heute:** StudyMate ist eine Node.js-Server-App mit Login, SQLite-Datenbank, festen Lerninhalten pro Modul und KI-Aufgaben aus eigenen Arbeitsblättern (Claude API). GitHub Pages liefert nur statische Dateien aus, deshalb läuft StudyMate öffentlich auf einem eigenen Server: https://trystudymate.ch (Betrieb und neue Version einspielen: `app/docs/BETRIEB.md`). Lokal startet die App so:

- per Doppelklick auf `studymate.command` (http://127.0.0.1:4100)
- oder mit `cd app && npm install && node server.js`

StudyMate baut auf **Lernfluss** auf, einer eingefrorenen lokalen Lernkarten-App im Hauptordner.

**Team:** Ilario und Shawn arbeiten am selben Repo, jeder mit seinem eigenen Claude Code: https://github.com/henryxwalkerx/studymate (öffentlich).

## Ordnerstruktur

```
.
├── app/                  StudyMate (Node ≥ 24.15, Vanilla-JS ohne Build, Typen per JSDoc)
│   ├── server.js         Einstieg des Servers
│   ├── server/           Backend: Anmeldung, Konten, Module (modules/), Üben (practice/),
│   │                     feste Inhalte (study/), KI (ai/), Arbeitsblätter (sheets/), Datenbank, Sicherung
│   ├── shared/           Logik für Server und Browser (Lern-Engine, Fortschritt)
│   ├── public/           Oberfläche: HTML, CSS (Tokens in css/tokens.css), JS-Views
│   ├── test/             Unit- und API-Tests (node --test); fixtures/ = erfundene Testdaten
│   ├── e2e/              Browser-Tests (Playwright, Handy 375 px und Desktop)
│   ├── tools/            Skripte: Katalog, Import, Backup, Prüfwerkzeuge, git-hooks/
│   ├── docs/             CONVENTIONS.md (Konventionen), BETRIEB.md (Betrieb, offene Punkte)
│   └── var/              nur lokal: Datenbank, Uploads, studymate.env (API-Key)
├── server.js, public/    Lernfluss 1.0, eingefroren: nicht ändern
├── start.command         startet Lernfluss (Port 3000)
├── studymate.command     startet StudyMate (Port 4100)
├── data/                 nur lokal: echte Lernfluss-Lerndaten
└── local/                nur lokal: Modulbaukasten-PDFs, Analysen, Sicherungen
```

`data/`, `local/` und `app/var/` stehen in `.gitignore` und kommen nie ins Repo. Ohne den lokalen Modulkatalog in `local/` zeigt StudyMate keine Module an.

## Regeln

1. **Vor jeder Arbeit `git pull`.** Wir arbeiten zu zweit auf `main`.
2. **Nach jeder fertigen Änderung committen und pushen.**
   - Kleine, abgeschlossene Commits mit deutscher Commit-Nachricht.
   - Bei einem Konflikt zuerst `git pull` und den Konflikt sauber lösen.
   - Nie `git push --force` auf `main`.
3. **Keine API-Keys, Passwörter, Tokens oder anderen Geheimnisse im Code.** Das Repo ist öffentlich. Geheimnisse gehören in Umgebungsvariablen bzw. in `app/var/studymate.env`, die gitignored ist.
4. **Keine Inhalte aus dem Modulbaukasten ins Repo**, also keine PDFs, Handlungsziele oder Modultexte von modulbaukasten.ch. Die Nutzungsbedingungen erlauben nur den Eigenbedarf. Für Speichern, Teilen oder KI-Verarbeitung braucht es die schriftliche Zustimmung von ICT-Berufsbildung Schweiz. Solche Dateien bleiben in `local/` bzw. `app/var/`.
5. **Lernfluss bleibt unverändert.** Das betrifft `server.js`, `public/`, `start.command`, das `package.json` und die `README.md` im Hauptordner. `npm run check:lernfluss` prüft das.
6. **Konventionen** stehen in `app/docs/CONVENTIONS.md`. Kurz:
   - Oberfläche auf Englisch, Kommentare auf Deutsch.
   - Mobile first ab 320 px, Tippziele mindestens 44 px.
   - Die Oberfläche zeigt nie etwas, das die App nicht wirklich kann.

## Einrichten nach dem Klonen

```bash
git config core.hooksPath app/tools/git-hooks   # Sperre: private Daten, Datenbanken und .env nie committen
cd app && npm install
```

Prüfen vor dem Push: `cd app && npm run typecheck && npm run lint && npm test`. Mit `npm run check` laufen alle Prüfungen inklusive Browser-Tests; das dauert rund 13 Minuten.
