// 404-Seite. Der Server antwortet dazu mit echtem Status 404 (kein Soft-404).
import { html, renderHtml } from '../html.js';

export const title = 'Page not found';

/** @param {HTMLElement} root */
export function show(root) {
  renderHtml(root, html`
    <div class="page page-center">
      <span class="chip">Error 404</span>
      <h1 class="display-title" tabindex="-1">Page not found.</h1>
      <p class="lead">The link may be outdated, or the address has a typo.</p>
      <a class="btn btn-primary btn-lg" href="/">Back to the start page</a>
    </div>
  `);
}
