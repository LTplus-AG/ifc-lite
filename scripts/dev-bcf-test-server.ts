/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Owned local peer for recorded coordinator journeys, never a production BCF service.
import { startLocalBcfServer, LOCAL_BCF_PROJECT, LOCAL_BCF_TOKEN } from '../apps/viewer/src/test/bcf-http-server.js';

// `--bcf-versions 2.1,3.0` serves both API versions (the viewer negotiates 3.0); default 2.1 only.
const flag = process.argv.indexOf('--bcf-versions');
const requested = flag === -1 ? ['2.1'] : (process.argv[flag + 1] ?? '').split(',').map(version => version.trim());
const isBcfVersion = (version: string): version is '2.1' | '3.0' => version === '2.1' || version === '3.0';
if (requested.length === 0 || !requested.every(isBcfVersion)) {
  console.error('--bcf-versions takes a comma-separated list of 2.1 and 3.0');
  process.exit(2);
}
const bcfVersions = requested.filter(isBcfVersion);
const server = await startLocalBcfServer({ bcfVersions });
console.log(`Local BCF test URL: ${server.baseUrl} (BCF API ${bcfVersions.join(', ')})`);
console.log(`Local project ID: ${LOCAL_BCF_PROJECT}`);
console.log(`Synthetic test token: ${LOCAL_BCF_TOKEN}`);
console.log('In-memory test data only; Ctrl+C closes the server and discards it.');
let closing = false;
const close = (): void => {
  if (closing) return;
  closing = true;
  void server.close().catch(error => { console.error('Local BCF test server shutdown failed', error); process.exitCode = 1; });
};
process.once('SIGINT', close);
process.once('SIGTERM', close);
