// Erfundene Modulbeschreibung im Layout einer Modulidentifikation (keine Inhalte des Modulbaukastens).
// Aufbau wie bei den echten mehrseitigen PDFs (Text, wie unpdf ihn liefert): Seite 2 beginnt mit
// Spaltenkopf, Fusszeile und Einleitung; am Ende von Seite 2 steht der wiederholte Seitenkopf;
// Seite 3 beginnt mit der Fusszeile und setzt eine Kenntnis mitten im Wort fort.
// Enthält absichtlich die schwierigen Fälle: Silbentrennung (auch über den Seitenumbruch), «10 …»
// am Zeilenanfang, «Informatik- und», «IP-|Adressen» (Bindestrich bleibt), «DH-|CP» (ein Wort,
// das im Dokument auch ganz vorkommt), doppelte und falsch eingeordnete Kenntnisse.

export const MODULE_901_PAGES = [
  `Modulidentifikation
Modulnummer 901
Titel Testmodul Serverdienste einrich-
ten
Kompetenz Testkompetenz für den automatischen Test von
StudyMate.
Handlungsziele 1 Erstes Testziel mit einem Zeilen-
umbruch.
2 Zweites Testziel nennt 10 Arbeitsplätze und
10 Arbeitsplätzen am Zeilenanfang.
3 Drittes Testziel für Informatik- und
Netzwerk.
Kompetenzfeld Testfeld
Objekt Testobjekt mit IP-
Adressen und DHCP
Modulversion 2.0
Publiziert am 01.02.2026`,
  `Handlungsnotwendige Kenntnisse
© ICT-Berufsbildung Schweiz Testfusszeile Seite 2 von 3
Handlungsnotwendige Kenntnisse beschreiben hier erfundenes Wissen für den automatischen Test,
ohne Nummer und ohne Bezug zu einem Handlungsziel.
1 1.1 Kennt die erste Testkenntnis.
1.2 Kennt die zweite Testkenntnis mit
Fortsetzung.
2 2.1 Kennt die dritte Testkenntnis.
1.2 Kennt eine doppelte Kenntnis.
3 2.2 Kennt eine falsch eingeordnete Kenntnis.
3 3.1 Kennt eine Kenntnis über den Seitenumbruch, die Werte aufzei-
Modulnummer 901
Titel Testmodul Serverdienste einrich-
ten
Kompetenz Testkompetenz für den automatischen Test von
StudyMate.
Handlungsziele und handlungsnotwendige Kenntnisse`,
  `© ICT-Berufsbildung Schweiz Testfusszeile Seite 3 von 3
gen, die sonst fehlen würden.
3.2 Kennt den DH-
CP-Dienst und das IT-
Sicherheitskonzept.
Modulversion 2.0
Publiziert am 01.02.2026`,
];

/** Das erwartete Ergebnis (gleichzeitig Testdaten für API und Browser) */
export const MODULE_901 = {
  language: /** @type {const} */ ('de'),
  number: '901',
  versionLabel: '2.0',
  version: 2,
  title: 'Testmodul Serverdienste einrichten',
  competence: 'Testkompetenz für den automatischen Test von StudyMate.',
  competenceField: 'Testfeld',
  object: 'Testobjekt mit IP-Adressen und DHCP',
  published: '01.02.2026',
  objectives: [
    {
      number: 1,
      text: 'Erstes Testziel mit einem Zeilenumbruch.',
      knowledge: [
        { number: '1.1', text: 'Kennt die erste Testkenntnis.' },
        { number: '1.2', text: 'Kennt die zweite Testkenntnis mit Fortsetzung.' },
        { number: '1.2', text: 'Kennt eine doppelte Kenntnis.' },
      ],
    },
    {
      number: 2,
      text: 'Zweites Testziel nennt 10 Arbeitsplätze und 10 Arbeitsplätzen am Zeilenanfang.',
      knowledge: [
        { number: '2.1', text: 'Kennt die dritte Testkenntnis.' },
        { number: '2.2', text: 'Kennt eine falsch eingeordnete Kenntnis.' },
      ],
    },
    {
      number: 3,
      text: 'Drittes Testziel für Informatik- und Netzwerk.',
      knowledge: [
        { number: '3.1', text: 'Kennt eine Kenntnis über den Seitenumbruch, die Werte aufzeigen, die sonst fehlen würden.' },
        { number: '3.2', text: 'Kennt den DHCP-Dienst und das IT-Sicherheitskonzept.' },
      ],
    },
  ],
  warnings: [
    'Kenntnis 1.2 kommt doppelt vor',
    'Kenntnis 1.2 steht in der Tabelle unter Handlungsziel 2',
    'Kenntnis 2.2 steht in der Tabelle unter Handlungsziel 3',
  ],
};
