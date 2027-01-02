/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Before the first paint. The key and its values are shared with ifclite.dev.
try {
  const saved = localStorage.getItem('ifclite-theme');
  if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
} catch (error) {
  console.warn('[theme] storage unavailable', error);
}
