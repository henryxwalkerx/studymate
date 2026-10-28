# Lernfluss

Deine eigene Lernkarten-Website im Stil des Quizlet-Lernmodus – läuft komplett lokal auf deinem Mac, kostenlos und ohne Konto.

- **Lernsets selbst anlegen**: Begriffe und Definitionen eintippen oder einfügen (z. B. aus einem Quizlet-Export, Excel oder Word).
- **Lernmodus**: Jede Karte kommt zuerst als **Multiple Choice**. Hast du sie richtig, musst du die Antwort beim nächsten Mal **selbst eintippen**. Erst dann gilt sie als „Beherrscht“.
- **Fortschritt** wird automatisch gespeichert. Du kannst jederzeit aufhören und später weiterlernen.

## Starten

**Variante 1 – Doppelklick:** `start.command` im Finder doppelklicken. Ein Terminal-Fenster öffnet sich und der Browser startet mit der App.

**Variante 2 – Terminal:**

```bash
cd ~/quizlet
npm start
```

Die App läuft dann unter **http://localhost:3000**. Nutzt ein anderes Programm diesen Port schon, nimmt sie automatisch 3001, 3002 usw. Die genaue Adresse steht im Terminal.

Läuft Lernfluss bereits, startet kein zweiter Server: Ein weiterer Start öffnet einfach die laufende App im Browser.

**Beenden:** Im Terminal `Ctrl + C` drücken oder das Fenster schließen. (`Ctrl + Z` hält Lernfluss nur an. Ein neuer Start übernimmt dann nach ein paar Sekunden, das angehaltene Fenster solltest du schließen.)

Voraussetzung ist Node.js 18 oder neuer, sonst nichts: keine Installation von Paketen, kein Internet nötig.

## So funktioniert der Lernmodus

| Stufe | Bedeutung | Nächste Frage |
| --- | --- | --- |
| **Neu** | noch nicht gelernt | Multiple Choice |
| **Vertraut** | Multiple Choice richtig | selbst schreiben |
| **Beherrscht** | selbst geschrieben richtig | fertig |

- Gelernt wird in **Runden** (standardmäßig 7 Begriffe). Nach jeder Runde siehst du eine Zusammenfassung.
- Falsch beantwortete Karten kommen am Ende der Runde noch einmal dran (bei den letzten beiden Fragen einer Runde erst in der nächsten). Direkt nach einem Fehler zählt eine richtige Antwort erst beim zweiten Mal, damit du die Karte wirklich lernst, statt nur die eben gezeigte Lösung abzutippen.
- Lange Erklärungen musst du nicht Wort für Wort abtippen: Ist eine Antwort lang (über 60 Zeichen) und die andere Seite deutlich kürzer, fragt „Schreiben“ andersherum. Du siehst dann die Erklärung und tippst den Begriff.
- Beim Schreiben werden Satzzeichen am Ende ignoriert (außer die Antwort ist selbst ein Satzzeichen), ebenso Groß-/Kleinschreibung (in den Optionen abschaltbar). Hoch- und tiefgestellte Zeichen darfst du normal tippen („H2O“ für „H₂O“, „m2“ oder „m^2“ für „m²“), ebenso `*` für den Malpunkt · sowie `<=`, `>=`, `!=`, `->` und `=>` für ≤, ≥, ≠, → und ⇒. Bei kleinen Fehlern zeigt die App „Fast richtig“ mit einem Hinweis, zum Beispiel bei einem Tippfehler, einem vertauschten oder fehlenden Artikel („die Hund“ statt „der Hund“) oder anders gesetzten Leer- und Satzzeichen („zuhause“ statt „zu Hause“). Das zählt noch als falsch. Mit **„Ich hatte recht“** kannst du die Antwort trotzdem als richtig werten.
- Über **Optionen** (Regler-Symbol oben rechts) stellst du ein, ob du mit der Definition, dem Begriff oder beidem antwortest. Außerdem wählst du dort die Fragetypen, die Rundengröße und ob Groß-/Kleinschreibung zählt.
- Beherrschst du alles, fragt **„Wiederholen“** (auch die Kachel auf der Set-Seite) alle Begriffe noch einmal ab, ohne deinen Fortschritt zu verändern. **„Neu lernen“** bzw. **„Fortschritt zurücksetzen“** beginnt nach einer Rückfrage wieder bei „Neu“.

### Tastenkürzel

| Wo | Taste | Aktion |
| --- | --- | --- |
| Multiple Choice | `1` – `4` | Antwort wählen |
| Schreiben | `Enter` | Antwort abschicken |
| Nach einer Antwort | beliebige Taste | weiter |
| Rundenende | `Enter` oder Leertaste | nächste Runde |
| Geschafft | `Enter` oder Leertaste | zurück zum Set (bzw. „Wiederholen“) |
| Editor | `Tab` im letzten Feld | neue Karte |
| Editor | `⌘ + S` | speichern |

Ist die Seite am Rundenende oder bei „Geschafft“ länger als das Fenster, blättert die Leertaste erst nach unten (Shift + Leertaste wieder nach oben).

## Daten aus Quizlet übernehmen

1. In Quizlet beim Lernset auf **⋯ → Exportieren** gehen und „Tab“ zwischen Begriff und Definition sowie „Neue Zeile“ zwischen Karten wählen. Dann den Text kopieren.
2. In Lernfluss ein neues Lernset erstellen und auf **Importieren** klicken.
3. Text einfügen, Vorschau prüfen, importieren, speichern.

Das funktioniert genauso mit zwei Spalten aus Excel, Numbers oder Google Sheets. Zeilen wie `Begriff;Definition` (CSV aus Excel) erkennt der Import selbst.

## Wo liegen meine Daten?

Alle Lernsets und dein Fortschritt stehen in **`data/sets.json`** in diesem Ordner. Für ein Backup kopierst du einfach diese Datei. Zum Zurückspielen beendest du Lernfluss, ersetzt `data/sets.json` durch die Kopie und startest Lernfluss neu.

Was du im Editor tippst, aber noch nicht gespeichert hast, merkt sich der Browser als Entwurf. Schließt du den Tab aus Versehen, bietet der Editor beim nächsten Öffnen an, die Änderungen wiederherzustellen.

Der Server ist nur auf deinem eigenen Rechner erreichbar (`localhost`), nicht aus dem Netzwerk. Andere Websites, die du im Browser öffnest, können deine Lernsets weder lesen noch ändern.

## Für Neugierige

- `PORT=4000 npm start`: anderer Port
- `LERNFLUSS_DATA=/pfad/zu/datei.json npm start`: andere Datendatei (damit kann auch ein zweiter Lernfluss parallel laufen)
- Solange Lernfluss läuft, liegt neben der Datendatei die versteckte Sperrdatei `.<Name der Datendatei>.lock` (standardmäßig `.sets.json.lock`). Speichern darf nur der Lernfluss, dem sie gehört. Läuft ausnahmsweise ein zweiter, meldet dieser beim Speichern, unter welcher Adresse Lernfluss läuft. Bleibt die Sperre nach einem Absturz liegen, räumt Lernfluss sie automatisch auf.
- Aufbau: `server.js` (kleiner Node-Server ohne Abhängigkeiten), `public/` (HTML, CSS, JavaScript-Module)
