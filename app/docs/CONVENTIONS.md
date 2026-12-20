# StudyMate – Konventionen (Fassung für den Lernfluss-Stack)

Übertragen aus `~/studymate/docs/CONVENTIONS.md` und angepasst an diesen Ordner: Node ohne Framework, Vanilla-JavaScript ohne Build, Aussehen von Lernfluss. Die Teile über Next.js und Tailwind gelten hier nicht. Abweichungen mit dem Team abstimmen (S. Jäger, «AI & backend»).

## Sprache

- Kommentare auf Deutsch, Code und Namen auf Englisch.
- Oberfläche auf Englisch. Texte aus dem Prototyp (`~/studymate/prototype/studymate.html`) werden wörtlich übernommen, ausser ein Satz würde in der echten App etwas Falsches behaupten.
- Auch die Lerninhalte sind englisch: feste Inhalte, Modultitel, Handlungsziele und neue KI-Aufgaben. Die offizielle deutsche Beschreibung bleibt in der Datenbank (`title`, `text`); angezeigt wird `title_en` bzw. `text_en`, wo es sie gibt. Die Sprache steht bei jedem Text in der API (`language`) und kommt als `lang` ins HTML.
- Lernserie (Flammen): Es zählen Tage (Zürich) mit mindestens einer beantworteten Multiple-Choice-Frage, über alle Module. Begriffe und schriftlicher Teil zählen nicht, weil sie nichts speichern.
- Die Oberfläche zeigt nichts, was die App nicht wirklich tut, auch nicht in Zwischenständen:
  - Sätze und Karten erscheinen erst mit ihrer Funktion.
  - Navigationspunkte erscheinen erst, wenn ihr Ziel funktioniert.
  - Was noch nicht angeschlossen ist, sagt die Oberfläche ehrlich.

## Aussehen

- Schwarz-Weiss (seit 20. Dezember 2026) auf allen Seiten, hell und dunkel mit Umschalter. Farbe tragen nur richtig, falsch, Hinweise und die Lernserie, auf der Startseite dazu Jack selbst. Die Werte stehen in `tokens.css`. Schrift Kanit, falls installiert, sonst Systemschrift.
- Lernseiten (`study-top.js`, `study-motion.js`, `flashcards.js`) orientieren sich in Aufbau und Bewegung an Quizlet, mit eigenem Code und ohne dessen Logo, Bilder oder Schrift: Kopf mit Lernmodus, Stand und Kreuz statt der Kopfzeile der Website, ein Klick gibt die Antwort ab, Karten drehen sich um und fliegen beim Sortieren weg. Auch diese Bewegung entfällt bei «Bewegung reduzieren».
- Die Startseite (`views/home.js`, `css/home.css`) ist immer dunkel, mit weissen Knöpfen und grauen Flächen aus den festen `--jack-*`-Tokens. Bewegung steht in `js/motion.js` und entfällt bei «Bewegung reduzieren».
- Jack (`public/img/jack.webp`) ist eine erfundene, mit KI (Kittl) erzeugte Figur, keine echte Person. Die Deko-Bilder sind eigene SVGs. Keine fremden Bilder einbinden oder verlinken.
- Farben nur als Tokens in `public/css/tokens.css`, nie als Hex-Wert in anderen Dateien.
- Bausteine (Klassen) stehen in `public/css/base.css`: `.btn` mit `-primary`/`-secondary`/`-ghost`/`-danger` (endgültige Aktionen wie Gastdaten löschen)/`-lg`, `.input`, `.chip`, `.page`, `.display-title`, `.lead`, `.visually-hidden`.

## HTML und Sicherheit

- HTML entsteht nur über `html`…`` aus `public/js/html.js`; alle eingesetzten Werte werden escapt. `innerHTML` & Co. sind ausserhalb dieser Datei per Lint verboten.
- Die Content-Security-Policy verbietet Inline-Skripte und -Stile und verlangt Trusted Types.
- Texte von Nutzern oder von der KI werden nie als HTML eingesetzt.

## Mobile first

- Grundregeln gelten ab 320 px, grössere Breiten über `@media (min-width: …)`.
- Keine horizontale Scrollleiste bei 320–1920 px.
- Tippziele mindestens 44 × 44 px.

## Zugänglichkeit

- Jedes Feld hat ein `<label>`, jede Schaltfläche einen sichtbaren Text.
- Der Fokus bleibt sichtbar; der globale Fokusrahmen wird nie entfernt, auch nicht an Eingabefeldern.
- Farbe ist nie das einzige Signal: Richtig/Falsch auch mit Symbol und Text, Fortschritt auch als Zahl.
- Kontrast: Text mindestens 4,5:1, Rahmen und Zustände von Bedienelementen mindestens 3:1, in Hell und Dunkel. `test/contrast.test.js` prüft die Tokens.
- Eine `h1` pro Seite, keine Sprünge in der Überschriften-Hierarchie. Nach einem Seitenwechsel bekommt die `h1` den Fokus.
- Meldungen stehen in Live-Regionen (`role="alert"` bzw. `role="status"`), die immer im DOM bleiben.

## Prüfung nach jedem Schritt

`npm run check`:
- Typprüfung, Lint, Unit- und API-Tests.
- Lernfluss-Wächter.
- Browser-Prüfung bei 375 und 1440 px, hell und dunkel: Scrollleiste, Tippziele, axe (`serious`/`critical` sowie `heading-order`, `region`, `page-has-heading-one`, `landmark-one-main`), genau eine h1, Tab-Rundgang mit sichtbarem Fokus, keine Konsolenfehler.

Danach ein Commit mit Tag `step-N`.
