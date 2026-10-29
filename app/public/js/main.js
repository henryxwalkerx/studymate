// Einstieg der App: Hell/Dunkel-Umschalter, Router und Konto-Bereich starten.
import { startRouter } from './router.js';
import { setupAccount } from './session.js';
import { setupThemeToggle } from './theme.js';

setupThemeToggle();
startRouter();
void setupAccount();
