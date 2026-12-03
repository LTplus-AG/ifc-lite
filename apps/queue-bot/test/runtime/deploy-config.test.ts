/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { unstable_readConfig } from 'wrangler';

it('deploys the production Worker against the ifc-lite installation and telemetry database', () => {
  const config = unstable_readConfig({
    config: fileURLToPath(new URL('../../wrangler.toml', import.meta.url)),
    env: 'prod',
  });

  expect(config.vars).toMatchObject({
    GITHUB_REPOSITORY: 'LTplus-AG/ifc-lite',
    GITHUB_APP_ID: '6011664',
    GITHUB_INSTALLATION_ID: '187934062',
  });
  expect(config.d1_databases).toContainEqual(expect.objectContaining({
    binding: 'TELEMETRY_DB',
    database_name: 'queue-bot-prod',
    database_id: 'e415568a-435c-4a18-b5ae-fe227ddb086e',
  }));
});
