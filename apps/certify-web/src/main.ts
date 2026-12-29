/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@ifc-lite/brand/fonts.css';
import '@ifc-lite/brand/tokens.css';
import '@ifc-lite/brand/base.css';
import './styles.css';
import { fill, h } from './dom.js';
import { certifyPage } from './pages/certify.js';
import { scoreboardPage } from './pages/scoreboard.js';
import { trustPage } from './pages/trust.js';
import { verifyPage } from './pages/verify.js';

const ROUTES: Record<string, { title: string; page: () => Node | Promise<Node> }> = {
  '/': { title: 'Check an IFC file with verified programs', page: certifyPage },
  '/verify': { title: 'Verify a receipt', page: verifyPage },
  '/scoreboard': { title: 'Scoreboard', page: scoreboardPage },
  '/trust': { title: 'What is proved, and what is not', page: trustPage },
};

const main = document.querySelector<HTMLElement>('#main')!;
let current = 0;

async function show(): Promise<void> {
  const visit = ++current;
  const path = location.pathname.replace(/(.)\/$/, '$1');
  const route = Object.hasOwn(ROUTES, path) ? ROUTES[path] : undefined;
  document.title = `${route?.title ?? 'Page not found'} · IFClite Certify`;
  for (const link of document.querySelectorAll<HTMLAnchorElement>('.top nav a')) {
    if (link.pathname === path) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  let page: Node;
  try {
    page = route ? await route.page() : h('section', {}, h('h1', {}, 'Page not found'), h('p', {}, h('a', { href: '/', 'data-link': true }, 'Check a file')));
  } catch (error) {
    console.error(error);
    page = h('section', {}, h('h1', {}, 'This page could not be loaded'), h('p', { class: 'ifl-error' }, (error as Error).message));
  }
  if (visit === current) fill(main, page);
}

document.addEventListener('click', event => {
  const link = (event.target as Element).closest?.<HTMLAnchorElement>('a[data-link]');
  if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (link.pathname !== location.pathname) history.pushState(null, '', link.pathname);
  void show().then(() => { scrollTo(0, 0); main.focus({ preventScroll: true }); });
});
addEventListener('popstate', () => void show());
// A file dropped beside a target would otherwise replace the page.
addEventListener('dragover', event => event.preventDefault());
addEventListener('drop', event => event.preventDefault());

const THEMES = ['system', 'light', 'dark'];
const themeButton = document.querySelector<HTMLButtonElement>('#theme')!;
const theme = () => document.documentElement.dataset.theme ?? 'system';
const label = () => { themeButton.textContent = `Theme: ${theme()}`; };
themeButton.addEventListener('click', () => {
  const next = THEMES[(THEMES.indexOf(theme()) + 1) % THEMES.length];
  if (next === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem('ifclite-theme', next);
  } catch (error) {
    console.warn('[theme] storage unavailable', error);
  }
  label();
});
label();
void show();
