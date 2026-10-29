// Einstieg der App: Hell/Dunkel-Umschalter, Konto-Bereich und Router starten.
// Der Konto-Bereich zuerst: Er startet das Laden des Anmeldestatus, auf das die erste Seite
// warten kann (sessionReady). Gemerkte Meldungen erst nach dem ersten Zeichnen zeigen.
import { showFlashedNotice } from './notice.js';
import { refreshView, startRouter } from './router.js';
import { setupAccount } from './session.js';
import { setupThemeToggle } from './theme.js';

setupThemeToggle();
void setupAccount({ onIdentityChange: refreshView });
startRouter();
showFlashedNotice();
