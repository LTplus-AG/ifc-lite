/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { loadConfig } from './config.js';
import { createCertifyServer } from './server.js';

const config = loadConfig();
const server = await createCertifyServer(config);
if (config.ephemeralKey) console.error('certify-service: CERTIFY_SIGNING_KEY_PEM is not set. Receipts are signed with a temporary key.');

server.listen(config.port, config.host, () => {
  console.error(`certify-service: listening on ${config.host}:${config.port}, key ${config.signer.keyId}, rattle-ifc ${config.release.commit.slice(0, 7)}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => process.exit(1), 25_000).unref();
  });
}
