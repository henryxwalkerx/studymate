# StudyMate (im Aufbau)

StudyMate ist eine Lern-App für ICT-Module an Schweizer Berufsfachschulen (Pilot: GBC Chur). Sie entsteht in diesem Ordner auf dem Fundament von Lernfluss: Node ohne Framework, Vanilla-JavaScript ohne Build, Typprüfung über JSDoc.

Lernfluss im Ordner darüber bleibt unverändert und läuft wie gewohnt über `start.command` auf http://localhost:3000.

## Voraussetzungen

- Node.js 24.15 oder neuer (für `node:sqlite`)
- Einmalig: `npm install` und `npx playwright install chromium` in diesem Ordner

## Befehle

| Befehl | Was er tut |
|---|---|
| `npm run typecheck` | Typprüfung aller JavaScript-Dateien (tsc, JSDoc, strict) |
| `npm run lint` | ESLint |
| `npm test` | Unit- und API-Tests (`node --test`) |
| `npm run e2e` | Browser-Prüfung mit dem eigenen Chromium von Playwright: Handy (375 px) und Desktop (1440 px), Scrollleiste von 320 bis 1920 px |
| `npm run check:lernfluss` | Wächter: Lernfluss-Code unverändert, Lernfluss-API mit Testdaten wie gewohnt; von den echten Daten nur Grösse und Datum |
| `npm run check` | alles zusammen |

Bilder der Browser-Prüfung landen in `test-results/screens/`.

## Anmelden in der Entwicklung

Ohne Mailkonto verschickt StudyMate keine Mails (einrichten: `docs/BETRIEB.md`, «Mailversand einrichten»). Nach «Send sign-in link» erscheint der Anmeldelink im Terminal, in dem StudyMate läuft (bei `studymate.command` im Terminalfenster). Den Link im selben Browser öffnen und auf «Sign in» klicken; er gilt 10 Minuten und nur einmal.

Datenbank (`var/studymate.db`) und das Entwicklungs-Secret (`var/auth-secret`) legt StudyMate beim ersten Start selbst an; beide sind nicht im Repository.

## Module und Übungsfragen (nur lokal)

| Befehl | Was er tut |
|---|---|
| `node tools/build-catalog.js` | Modulkatalog Informatiker/in EFZ 2021 aus `../local/mbk/` bauen |
| `node tools/import-module.js <pdf> …` | Modulbeschreibungen (PDF aus dem Modulbaukasten) in die lokale Datenbank laden; nur Deutsch und genau die Fassung, die für INF 2021 gilt |
| `node tools/seed-dev-questions.js ../local/dev-questions/m123-v2.json` | Entwicklungsfragen laden («Development test questions – not reviewed»); im Betrieb gesperrt |
| `node tools/play-round.js` | spielt Übungsrunden über die API mit synthetischen Testfragen und zeigt Wiederholung, Aufstieg und Rundenende |

Die Lernregeln stehen in `shared/practice-engine.js`:

- Rundengrösse 10, höchstens 60 % vertraute Fragen, oft falsch beantwortete zuerst, Wiederholung am Rundenende, wenn danach noch mindestens zwei Fragen folgen. Die Auswahl entspricht Lernfluss; `test/practice-engine.test.js` prüft das gegen den eingefrorenen Lernfluss-Code.
- «Gemeistert» nach zwei richtigen Antworten in verschiedenen Runden; die frühere muss ganz beendet sein (abgebrochene zählen nicht). Ein Fehler stuft eine Stufe zurück.
- Pro Person und Modul gibt es höchstens eine offene Runde: gleiche Auswahl geht weiter, eine andere bricht die offene ab.
- Lernfluss kennt nur eine Sitzung im Browser; StudyMate nimmt die letzten 12 Stunden als Sitzung. Nur Fehler daraus ordnen die Runde, und nur eine dort eben gesehene Lösung sperrt den Aufstieg.
- Gemeisterte Fragen kommen 7 Tage nach der letzten Antwort zur Auffrischung wieder, höchstens 2 pro Runde; ist alles gemeistert, besteht eine Runde nur aus den fälligen. Die Rückstufung greift auch dort.
- «I don't know» zählt als falsch und zeigt die Erklärung.

Der Fortschritt kommt ganz aus dem Antwortprotokoll; die Regeln stehen in `shared/progress.js`:

- Stand pro Handlungsziel: Anteil seiner Fragen, die gemeistert sind; «mastered» ab 80 %. Overall progress ist der Mittelwert über alle Handlungsziele (ohne Fragen: 0 %), «Topics mastered» die Zahl der gemeisterten.
- Test readiness = Overall progress × Anteil richtiger unter den letzten 20 Antworten im Modul, nur mit Prüfungsdatum (heute oder später) und ab 20 Antworten. Die Seite zeigt die Formel, keine Prognose.
- Tage in Folge: Tage mit mindestens einer Antwort, über alle Module, Kalender Europe/Zurich. Ohne Antwort heute zählt die Serie bis gestern.
- Alle Prozente sind abgerundet.

## KI-Aufgaben (Claude API)

StudyMate schreibt pro Handlungsziel 8 Übungsfragen auf Deutsch, einmal pro Modulversion und geteilt für alle (F2), mit `claude-opus-5-5` (effort medium) über das offizielle SDK `@anthropic-ai/sdk`. Lehnt das Modell aus Sicherheitsgründen ab, versucht es die API serverseitig mit einem anderen Modell (`fallbacks: "default"`). Fragen der KI sind beim Üben gekennzeichnet («Written by AI – not reviewed»); «Report a problem» speichert eine Meldung.

| Umgebungsvariable | Bedeutung |
|---|---|
| `ANTHROPIC_API_KEY` | Ohne Key steht auf dem Dashboard «Exercise writing isn't set up on this server». |
| `STUDYMATE_MBK_AI_CONSENT=yes` | Erst setzen, wenn die schriftliche Zustimmung von ICT-Berufsbildung Schweiz vorliegt: Ohne sie gehen keine Modulinhalte an die KI. |
| `STUDYMATE_AI_DAILY_BUDGET_USD` | Tagesbudget für alle KI-Aufrufe (Tag in Zürich), Standard 5, mindestens 2; eine Person höchstens die Hälfte. Jeder Aufruf reserviert vorab die höchstmöglichen Kosten; ist das Budget aufgebraucht, geht es am nächsten Tag weiter. |
| `STUDYMATE_AI_OFF=1` | Notschalter: keine neuen KI-Aufrufe. |

Lokal liest `studymate.command` diese Variablen aus `var/studymate.env` (falls vorhanden, Format `NAME=wert` pro Zeile). Die Datei liegt in `var/` und kommt nie ins Repository.

Fragen für alle vorbereiteten Module auf einmal: `node --env-file-if-exists=var/studymate.env tools/write-exercises.js [<nr> …]`. Der Befehl stellt pro Modul einen Job ohne Person ein (keine Tagesquote, kein Personenanteil; das Tagesbudget gilt). Schreiben tut der laufende Server; derselbe Befehl zeigt danach den Stand und startet gescheiterte Module neu.

- Jeder Aufruf steht in der Tabelle `generation` (Modell, effort, Prompt-Version, Tokens, geschätzte Kosten; keine Inhalte).
- Die Arbeit läuft als Job: höchstens zwei Aufrufe gleichzeitig, ein Job pro Modulversion, Wiederaufnahme nach einem Neustart, Wartezeit bei Ratenlimits. Pro Person dürfen höchstens 5 Module am Tag neu geschrieben werden.
- Gäste starten keine KI-Erzeugung (F8), üben aber, was schon geschrieben ist.

## Arbeitsblätter

- Nur mit Konto (Gäste laden nichts hoch). Erlaubt sind PDF, DOCX, Fotos und Text bis 20 MB; der Server erkennt den Typ am Inhalt, nicht nur an der Endung.
- Fotos bringt der Browser vor dem Hochladen auf höchstens 2576 px und speichert sie als JPEG neu; dabei fallen EXIF- und GPS-Daten weg.
- Die Dateien liegen privat in `var/uploads/<Konto>/` (nur für dich lesbar, nicht im Repository), höchstens 300 MB pro Konto. Herunterladen geht nur als Download, Löschen entfernt Eintrag und Datei.
- Ist die KI eingerichtet (Key, Zustimmung, Budget; siehe oben), liest StudyMate jedes Blatt: Text lokal in einem Kindprozess (V8-Heap höchstens 256 MB, der ganze Prozess höchstens 512 MB, 60 Sekunden; PDF über pdf.js ohne eval, DOCX mit Schutz vor Zip-Bomben), gescannte PDFs (bis 40 Seiten) und Fotos gehen als PDF bzw. Bild an die KI. Die KI ordnet das Blatt den Handlungszielen zu («passt zu keinem» ist erlaubt) und schreibt bis zu 12 Fragen.
- Die Fragen sind privat, kommen mit «from your sheet · Dateiname» in die nächsten Runden (höchstens 30 % einer Runde) und zählen im Fortschritt mit. Nach dem Lesen löscht StudyMate das Original (F13, Standard); Text und Fragen bleiben, bis du das Blatt löschst. Höchstens 10 Blätter pro Person und Tag.
- Ohne KI bleiben Blätter «received», und die Liste sagt ehrlich, dass das Lesen auf diesem Server nicht eingerichtet ist.

## Betrieb: Moderation, Sicherung, Datenschutz

Was vor dem Betrieb im Netz und vor dem Pilot noch nötig ist, steht in [docs/BETRIEB.md](docs/BETRIEB.md).

| Befehl | Was er tut |
|---|---|
| `npm run reports` | offene Meldungen («Report a problem») nach Frage, meiste zuerst |
| `npm run question:disable -- <id>` | Frage sperren (kommt in keine neue Runde mehr; Antworten bleiben, Meldungen gelten als erledigt) |
| `npm run backup -- <zielordner>` | Datenbank (über `backup()` von `node:sqlite`, auch im laufenden Betrieb) und Arbeitsblätter sichern; Ordner nur für dich lesbar |
| `npm run restore -- <sicherungsordner> --yes` | Sicherung zurückspielen, nur bei gestopptem StudyMate; die bisherigen Daten bleiben im Ordner `before-restore-<Zeit>` neben der Datenbank |

- Eine Sicherung enthält Personendaten: verschlüsselt ausser Haus bringen und nach der Löschfrist entfernen (gehört zum Betrieb im Netz, Plan Schritt 11).
- Im Konto-Bereich gibt es «Download my data» (JSON mit allem, was StudyMate über dich speichert) und «Delete my account» (löscht Konto, Antworten, Fortschritt, Arbeitsblätter mit Dateien, Meldungen und Sessions). Gäste löschen ihre Daten mit «Leave guest mode».
- Gelöschte Inhalte überschreibt SQLite (`secure_delete` und ein Checkpoint nach jedem Löschen), statt sie in freien Seiten oder in der -wal-Datei liegen zu lassen.

## Regeln

- Die echten Lernfluss-Daten (`../data/`) öffnet kein Werkzeug. Tests starten Lernfluss nur mit synthetischen Daten in einem Temp-Ordner, und nur, wenn der Lernfluss-Code byte-gleich zum Tag `lernfluss-1.0` ist.
- In diesem Repository nie `git clean -x`/`-X` und nie `git stash --all`/`-a`: Beide würden `data/` und `local/` (deine Lerndaten und die Sicherung) löschen bzw. wegpacken. Ein pre-commit-Hook (`tools/git-hooks/pre-commit`, eingeschaltet über `git config core.hooksPath app/tools/git-hooks`) verhindert, dass Lerndaten, privates Material, Datenbanken oder Geheimnisse committet werden.
- Sicherungen der Lerndaten: `../local/backup/` und `~/Library/Application Support/Lernfluss-Sicherung/`, beide schreibgeschützt (`chflags uchg`).
- StudyMate nutzt eigene Ports ausserhalb von 3000–3010, die Lernfluss für sich braucht.
- Kommentare im Code auf Deutsch, Code und Namen auf Englisch, Oberfläche auf Englisch.
- Inhalte des Modulbaukastens (PDFs, Handlungsziele, daraus erzeugte Fragen) kommen ohne schriftliche Zustimmung von ICT-Berufsbildung nicht ins Repository; sie liegen nur in `../local/`.
