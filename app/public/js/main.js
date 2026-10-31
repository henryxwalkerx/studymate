// Einstieg der App: Hell/Dunkel-Umschalter, Konto-Bereich und Router starten.
// Der Konto-Bereich zuerst: Er startet das Laden des Anmeldestatus, auf das die erste Seite
// warten kann (sessionReady). Eine gemerkte Meldung (nach An- oder Abmelden) erst mit dem
// geladenen Status zeigen und nur, solange noch dieselbe Seite offen ist.
import { showNotice, takeFlashedSessionNotice } from './notice.js';
import { refreshView, startRouter } from './router.js';
import { currentSession, describeSession, setupAccount } from './session.js';
import { setupThemeToggle } from './theme.js';

setupThemeToggle();
const announce = takeFlashedSessionNotice();
const ready = setupAccount({ onIdentityChange: refreshView });
startRouter();

if (announce) {
  const page = location.pathname;
  void ready.then(() => {
    const session = currentSession();
    if (!session || location.pathname !== page) return;
    // Nach «Delete my account» sagt die Meldung, was geschehen ist (und dass niemand angemeldet ist)
    showNotice(announce === 'deleted' && !session.user ? 'Your account and all its data were deleted.' : describeSession(session));
  });
}
