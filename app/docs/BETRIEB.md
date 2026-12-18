# StudyMate – Betrieb

Stand: 30. Oktober 2026, nach Schritt 10 und dem lokal machbaren Teil von Schritt 12. StudyMate läuft bisher nur lokal (127.0.0.1:4100, `studymate.command`). Diese Anleitung sagt, was für den Betrieb im Netz (Plan Schritt 11) noch fehlt und was vor dem Pilot (Schritt 12, Gate G4) zu entscheiden ist.

## Was lokal schon geht

| Befehl | Zweck |
|---|---|
| `npm run check` | ganze Prüfung (Typen, Lint, Unit/API, Lernfluss-Wächter, Browser) |
| `npm run reports` / `npm run question:disable -- <id>` | Meldungen ansehen, Fragen sperren |
| `npm run backup -- <ordner>` / `npm run restore -- <ordner> --yes` | sichern und zurückspielen |
| `node tools/import-module.js`, `node tools/build-catalog.js` | Module vorbereiten (nur lokal, Inhalte des Modulbaukastens) |
| `node --env-file-if-exists=var/studymate.env tools/write-exercises.js` | KI-Fragen für alle vorbereiteten Module einstellen, Stand zeigen |

KI (nur mit Key **und** Zustimmung): `ANTHROPIC_API_KEY`, `STUDYMATE_MBK_AI_CONSENT=yes`, `STUDYMATE_AI_DAILY_BUDGET_USD` (Standard 5, mindestens 2; eine Person höchstens die Hälfte), Notschalter `STUDYMATE_AI_OFF=1`. Kosten pro Aufruf stehen in der Tabelle `generation`.

## Anmeldung (seit 13. Dezember 2026)

Die Anmeldeseite nutzt **E-Mail und Passwort** mit jeder Adresse (Entscheid: Schul-E-Mail nicht erzwingen). Es gibt keine Bestätigungsmail. Der Magic Link für Schuladressen ist auf dem Server weiter da, die Seite fordert ihn aber nicht mehr an. Für den Betrieb im Netz: Passwort-Versuche pro Adresse begrenzen (heute nur 60 Anfragen pro Minute und IP).

**Passwort vergessen (seit 17. Dezember 2026):** «Forgot your password?» auf der Anmeldeseite führt auf `/login/forgot`. StudyMate schickt über den Mailer einen Link auf `/login/reset#token=…` (Token im Fragment, in der Datenbank nur gehasht, 30 Minuten gültig, einmalig, höchstens 3 Links pro Adresse in 15 Minuten). Die Antwort ist immer gleich, ob es ein Konto gibt oder nicht. Nach dem Zurücksetzen sind alle Sessions und alle weiteren offenen Links des Kontos beendet; angemeldet wird nicht automatisch. Auch Konten, die bisher nur den Anmeldelink kannten, können so ein Passwort setzen. Ohne Mailkonto erscheint der Link im Terminal, in dem StudyMate läuft (die Seite sagt das so).

**Mailversand einrichten (seit 19. Dezember 2026):** In `var/studymate.env` eintragen, danach StudyMate neu starten. Beim Start steht im Terminal, ob die Anmeldung beim Mailanbieter klappt.

| Variable | Bedeutung |
|---|---|
| `STUDYMATE_SMTP_HOST` | z. B. `smtp.gmail.com` |
| `STUDYMATE_SMTP_PORT` | Standard 465 (TLS); andere Ports, z. B. 587, nur mit STARTTLS |
| `STUDYMATE_SMTP_USER` | Mailadresse des Kontos |
| `STUDYMATE_SMTP_PASS` | Passwort; bei Gmail ein App-Passwort (braucht die Bestätigung in zwei Schritten) |
| `STUDYMATE_SMTP_FROM` | Absenderadresse, falls anders als `STUDYMATE_SMTP_USER` |

Höchstens 300 Mails in 24 Stunden (im Speicher gezählt, ein Neustart setzt zurück). Links und Adressen kommen dabei nie ins Log.

## Vor dem Betrieb im Netz (Schritt 11) – Pflicht

Aus dem Sicherheitsreview vom 30. Oktober 2026; lokal heute ohne Risiko, im Netz nicht:

1. **Client-IP hinter dem Proxy:** Die Anmelde-Limits zählen pro Socket-Adresse. Hinter nginx/Caddy teilt sich sonst die ganze Schule ein Limit. Die IP nur aus einem fest eingestellten, vertrauten Proxy-Hop nehmen (`X-Forwarded-For` vom Proxy mit `$remote_addr` überschreiben, StudyMate nur ihm glauben); nie blind vom Client.
2. **HTTPS:** nur HTTPS mit HSTS. Better Auth setzt `Secure`-Cookies nur mit einer https-`baseURL`. Kanonischer Host, Origin und vertraute Origins aus der Konfiguration statt der Loopback-Liste in `server.js`.
3. **Limits für die eigene API:** Heute gibt es keine Limits pro IP und Person auf `/api/*` (ein Gast schrieb im Test 1200 Antworten in 0,7 s); SQLite blockiert dabei den Prozess. Token-Buckets pro IP und Person, Tageslimits für Antworten und neue Gäste.
4. **Anmeldemails und Links zum Zurücksetzen:** Pro Adresse je 3 Links in 15 Minuten, dazu 300 Mails in 24 Stunden über alle Adressen, aber beide Limits liegen im Speicher (Neustart setzt zurück). Dauerhafte Tageslimits pro Adresse, eventuell ein CAPTCHA.
5. **Mailversand:** Der Versand über SMTP steht (siehe «Mailversand einrichten»); im Modus `production` startet StudyMate nur damit. Die Links zum Zurücksetzen gehen im Hintergrund raus, damit die Antwortzeit nicht verrät, welche Adressen ein Konto haben. Noch offen: eigene Absenderdomain mit SPF/DKIM/DMARC (Spur M, Gate G3). Hinweis: Auch «Create account» verrät heute, ob eine Adresse vergeben ist.
6. **Reverse-Proxy-Grenzen:** Timeouts gegen langsame Verbindungen, `client_max_body_size` ≥ 21m, lange `proxy_read_timeout`, Höchstzahl Verbindungen.
7. **Speichergrenze beim Lesen:** Die RSS-Messung alle 200 ms reicht lokal; auf einem geteilten Server zusätzlich eine Grenze des Betriebssystems (cgroup/ulimit) für den Lese-Prozess.
8. **Dienst:** systemd, Schreibrecht nur auf `app/var/`, Geheimnisse in einer Datei mit 600, `STUDYMATE_MODE=production` (andere Werte brechen den Start ab).
9. **Sicherung:** nächtlich `npm run backup`, verschlüsselt ausser Haus, Löschfrist. Achtung: Eine Wiederherstellung bringt Konten zurück, die nach der Sicherung gelöscht wurden – dafür braucht es ein Löschprotokoll, das nach dem Zurückspielen erneut angewendet wird.
10. **Logs:** `ANTHROPIC_LOG` nie einschalten (das SDK schriebe Blattinhalte ins Log).

## Vor dem Pilot (Schritt 12, Gate G4) – Entscheide

- **Zustimmung von ICT-Berufsbildung Schweiz** (schriftlich): erst dann `STUDYMATE_MBK_AI_CONSENT=yes`. Auch heute sieht jede Person ohne Anmeldung die Handlungsziele der vorbereiteten Module; ob das so bleiben darf, gehört zur Anfrage.
- **GBC:** Betrieb, Verantwortung, Datenschutz (F13). Die Seite `/privacy` sagt bis dahin offen, dass das noch nicht entschieden ist; vor dem Start Verantwortliche und Kontakt eintragen.
- **API-Key und Budget** (F7), danach die KI-Probe mit fachkundiger Bewertung (Gate G2).
- **Frage 2** ist mit der Empfehlung umgesetzt: KI-Aufgaben einmal pro Modulversion, geteilt.
- **VoiceOver** (iOS, macOS) für Anmelden, Üben, Hochladen und Fortschritt am echten Gerät prüfen; Tastatur, 320 px Breite (entspricht 400 % Zoom) und Textabstände prüft `npm run check` automatisch.
- **Konto löschen** verlangt keine erneute Anmeldung; Sessions verlängern sich bis zu 7 Tage. Auf geteilten Schul-PCs abmelden – oder eine Bestätigung per Mail einführen.

## Bekannte Grenzen (bewusst)

- Fragen sperren geht per Befehl, korrigieren nicht: Eine gesperrte KI-Frage wird beim nächsten Schreiben für ihr Handlungsziel ersetzt, falls dort keine aktive mehr übrig ist.
- Abgeschlossene Jobs werden nach 30 Tagen entfernt; das Kostenprotokoll bleibt.
- Anmeldelinks liegen bis zu 6 Stunden nach Ablauf noch in der Datenbank (Aufräumen alle 6 Stunden).
