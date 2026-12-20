# StudyMate – Betrieb

Stand: 20. Dezember 2026. StudyMate läuft lokal (127.0.0.1:4100, `studymate.command`) und öffentlich auf einem eigenen Server (siehe «Öffentlicher Server»). Diese Anleitung sagt auch, was für den Betrieb im Netz noch fehlt und was vor dem Pilot (Schritt 12, Gate G4) zu entscheiden ist.

## Öffentlicher Server (seit 19. Dezember 2026)

Adresse: https://trystudymate.ch (Domain und DNS bei Hostpoint). `www.trystudymate.ch` und die erste Adresse `studymate.tenvey.com` leiten dorthin weiter. Ubuntu-Server bei Oracle in Zürich, Zugang per SSH-Schlüssel (`ssh studymate`, nur bei Ilario eingerichtet).

| Was | Wo auf dem Server |
|---|---|
| Code (Kopie dieses Repos) | `/opt/studymate`, Node in `/opt/node` |
| Datenbank, Katalog, Arbeitsblätter | `/var/lib/studymate` |
| Einstellungen | `/etc/studymate/studymate.env` |
| Schlüssel (Mail, KI), nur für root lesbar | `/etc/studymate/geheim.env` |
| Dienst | `studymate.service` (systemd) |
| HTTPS | Caddy, `/etc/caddy/Caddyfile` |
| Sicherung | `studymate-sicherung.timer`, jede Nacht 3.15 Uhr nach `/var/lib/studymate-sicherung`, bis 14 Tage |

**Neue Version einspielen** (nach dem Push):

```bash
ssh studymate 'sudo git -C /opt/studymate pull --ff-only && sudo systemctl restart studymate'
```

Haben sich Pakete geändert, vor dem Neustart in `/opt/studymate/app` noch `sudo env PATH=/opt/node/bin:$PATH npm ci --omit=dev` ausführen. Log ansehen: `ssh studymate 'sudo journalctl -u studymate -n 50'`.

**Adresse wechseln:** DNS-Eintrag (A) auf den Server setzen, `STUDYMATE_PUBLIC_URL` und das Caddyfile anpassen, Absenderdomain beim Mailanbieter bestätigen und `STUDYMATE_SMTP_FROM` ändern, dann `studymate` und `caddy` neu starten. Wer angemeldet war, muss sich neu anmelden.

Noch offen: Die Sicherung liegt auf demselben Server, eine verschlüsselte Kopie ausser Haus fehlt.

## Was lokal schon geht

| Befehl | Zweck |
|---|---|
| `npm run check` | ganze Prüfung (Typen, Lint, Unit/API, Lernfluss-Wächter, Browser) |
| `npm run reports` / `npm run question:disable -- <id>` | Meldungen ansehen, Fragen sperren |
| `npm run backup -- <ordner>` / `npm run restore -- <ordner> --yes` | sichern und zurückspielen |
| `node tools/import-module.js`, `node tools/build-catalog.js` | Module vorbereiten (nur lokal, Inhalte des Modulbaukastens) |
| `node tools/check-content.js [<nr> …]` | feste Inhalte in `local/inhalte/` prüfen (Multiple Choice, schriftlicher Teil, Begriffe) |
| `node tools/check-translation.js [<nr> …]` | englische Fassung in `local/inhalte/en/` mit dem deutschen Original vergleichen |
| `node tools/import-content.js ../local/inhalte/en` | feste Inhalte (Englisch) samt Modultiteln und Handlungszielen einspielen, beliebig oft wiederholbar. Nach jedem `import-module.js` erneut nötig: Der löscht die Übersetzung des Moduls |
| `node --env-file-if-exists=var/studymate.env tools/write-exercises.js` | nur mit `STUDYMATE_AI_MODULE_EXERCISES=1`: KI-Fragen für alle vorbereiteten Module einstellen (kostet API-Guthaben) |

KI (nur mit Key **und** Zustimmung): `ANTHROPIC_API_KEY`, `STUDYMATE_MBK_AI_CONSENT=yes`, `STUDYMATE_AI_DAILY_BUDGET_USD` (Standard 5, mindestens 2; eine Person höchstens die Hälfte), Notschalter `STUDYMATE_AI_OFF=1`. Kosten pro Aufruf stehen in der Tabelle `generation`.

**Feste Inhalte (seit 20. Dezember 2026):** Multiple Choice, schriftlicher Teil und Begriffe aller Module sind einmal geschrieben und liegen in der Datenbank. Ein Modul öffnen und üben ruft keine KI auf und kostet nichts. Die KI liest nur eigene Arbeitsblätter. Das frühere automatische Schreiben von Modulfragen ist aus und lässt sich mit `STUDYMATE_AI_MODULE_EXERCISES=1` einschalten. Die Inhaltsdateien liegen nur in `local/inhalte/` (Bezug zum Modulbaukasten), nicht im Repo. Auf dem Server einspielen: Ordner `fragen/` und `fertig/` hinkopieren, StudyMate anhalten, sichern, `tools/import-content.js` als Benutzer `studymate` ausführen, starten.

## Anmeldung (seit 13. Dezember 2026)

Die Anmeldeseite nutzt **E-Mail und Passwort** mit jeder Adresse (Entscheid: Schul-E-Mail nicht erzwingen). Es gibt keine Bestätigungsmail. Der Magic Link für Schuladressen ist auf dem Server weiter da, die Seite fordert ihn aber nicht mehr an. Höchstens 10 falsche Passwörter pro Adresse und IP in 15 Minuten, 100 pro Adresse über alle IPs; dazu 60 Anfragen pro Minute und IP.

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

1. **Client-IP hinter dem Proxy (Code steht seit 19. Dezember 2026):** Die Anmelde-Limits zählen pro Client. `STUDYMATE_PROXY_IP_HEADER` nennt den Header, in dem der eigene Proxy die IP meldet: `cf-connecting-ip` (Cloudflare Tunnel), `x-real-ip` (nginx) oder `x-forwarded-for` (Caddy; es zählt der letzte Eintrag). Der Proxy muss diesen Header selbst setzen, nicht vom Client durchreichen.
2. **HTTPS (Code steht seit 19. Dezember 2026):** `STUDYMATE_PUBLIC_URL=https://…` (ohne Pfad) setzt Links, Origin-Prüfung, `Secure`-Cookies und HSTS auf die öffentliche Adresse; lokale Aufrufe leiten dorthin um. Braucht `STUDYMATE_MODE=production`, `BETTER_AUTH_SECRET` (mindestens 32 Zeichen) und den Mailversand. StudyMate lauscht weiter nur auf 127.0.0.1: Der Proxy läuft auf derselben Maschine, macht HTTPS (samt Umleitung von HTTP) und reicht den Host-Header unverändert weiter. Auf dem öffentlichen Server macht das Caddy.
3. **Limits (Code steht seit 19. Dezember 2026, `server/limits.js`):** Mit öffentlicher Adresse gelten auf `/api/*` pro IP 20 Anfragen pro Sekunde (Spitze 1200, eine Klasse teilt sich die Schul-IP), pro Session 3 pro Sekunde (Spitze 120) und 300 neue Gäste pro IP in 24 Stunden. Alles liegt im Speicher, ein Neustart setzt zurück.
4. **Anmeldemails und Links zum Zurücksetzen:** Pro Adresse je 3 Links in 15 Minuten, dazu 300 Mails in 24 Stunden über alle Adressen, aber beide Limits liegen im Speicher (Neustart setzt zurück). Dauerhafte Tageslimits pro Adresse, eventuell ein CAPTCHA.
5. **Mailversand:** Der Versand über SMTP steht (siehe «Mailversand einrichten»); im Modus `production` startet StudyMate nur damit. Die Links zum Zurücksetzen gehen im Hintergrund raus, damit die Antwortzeit nicht verrät, welche Adressen ein Konto haben. Der öffentliche Server verschickt über Resend mit bestätigter Absenderdomain. Hinweis: Auch «Create account» verrät heute, ob eine Adresse vergeben ist.
6. **Reverse-Proxy-Grenzen:** Timeouts gegen langsame Verbindungen, `client_max_body_size` ≥ 21m, lange `proxy_read_timeout`, Höchstzahl Verbindungen.
7. **Speichergrenze beim Lesen:** Die RSS-Messung alle 200 ms reicht lokal; auf einem geteilten Server zusätzlich eine Grenze des Betriebssystems (cgroup/ulimit) für den Lese-Prozess.
8. **Dienst:** systemd, Schreibrecht nur auf `app/var/`, Geheimnisse in einer Datei mit 600, `STUDYMATE_MODE=production` (andere Werte brechen den Start ab).
9. **Sicherung:** nächtlich mit Löschfrist steht; es fehlt die verschlüsselte Kopie ausser Haus. Achtung: Eine Wiederherstellung bringt Konten zurück, die nach der Sicherung gelöscht wurden – dafür braucht es ein Löschprotokoll, das nach dem Zurückspielen erneut angewendet wird.
10. **Logs:** `ANTHROPIC_LOG` nie einschalten (das SDK schriebe Blattinhalte ins Log).

## Vor dem Pilot (Schritt 12, Gate G4) – Entscheide

- **Zustimmung von ICT-Berufsbildung Schweiz** (schriftlich): erst dann `STUDYMATE_MBK_AI_CONSENT=yes`. Auch heute sieht jede Person ohne Anmeldung die Handlungsziele der vorbereiteten Module; ob das so bleiben darf, gehört zur Anfrage.
- **GBC:** Betrieb, Verantwortung, Datenschutz (F13). Die Seite `/privacy` sagt offen, dass noch kein Kontakt genannt ist; Verantwortliche und Kontakt so bald wie möglich eintragen.
- **API-Key und Budget** (F7), danach die KI-Probe mit fachkundiger Bewertung (Gate G2).
- **Frage 2** ist mit der Empfehlung umgesetzt: KI-Aufgaben einmal pro Modulversion, geteilt.
- **VoiceOver** (iOS, macOS) für Anmelden, Üben, Hochladen und Fortschritt am echten Gerät prüfen; Tastatur, 320 px Breite (entspricht 400 % Zoom) und Textabstände prüft `npm run check` automatisch.
- **Konto löschen** verlangt keine erneute Anmeldung; Sessions verlängern sich bis zu 7 Tage. Auf geteilten Schul-PCs abmelden – oder eine Bestätigung per Mail einführen.

## Bekannte Grenzen (bewusst)

- Fragen sperren geht per Befehl, korrigieren nicht: Eine gesperrte KI-Frage wird beim nächsten Schreiben für ihr Handlungsziel ersetzt, falls dort keine aktive mehr übrig ist.
- Abgeschlossene Jobs werden nach 30 Tagen entfernt; das Kostenprotokoll bleibt.
- Anmeldelinks liegen bis zu 6 Stunden nach Ablauf noch in der Datenbank (Aufräumen alle 6 Stunden).
