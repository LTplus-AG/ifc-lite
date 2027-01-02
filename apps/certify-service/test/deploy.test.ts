/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ISSUER, generateSigningKey, TRUSTED_ISSUERS } from '@ifc-lite/certify-receipt/node';
import { loadConfig } from '../src/config.js';

describe('deployment files', () => {
  function settings(path: string, line: RegExp): Record<string, string> {
    const text = readFileSync(new URL(path, import.meta.url), 'utf8');
    return Object.fromEntries([...text.matchAll(line)].map(([, name, value]) => [name, value]));
  }
  const compose = settings('../deploy/docker-compose.yml', /^ {6}([A-Z_]+): (?:\$\{\w+:[-?])?'?(.*?)['}]?$/gm);
  const fly = settings('../deploy/fly.toml', /^ {2}([A-Z_]+) = "(.*)"$/gm);
  const pem = generateSigningKey().privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  it.each([['docker-compose.yml', compose, 1], ['fly.toml', fly, 2]] as const)('%s configures the service for both sites', (_name, values, proxyHops) => {
    const used = new Set<string>();
    const env = new Proxy<Record<string, string | undefined>>({ ...values, RATTLE_BIN_DIR: '/rattle', NODE_ENV: 'production', CERTIFY_SIGNING_KEY_PEM: pem }, {
      get: (target, name) => { used.add(String(name)); return target[String(name)]; },
    });
    expect(loadConfig(env)).toMatchObject({ issuer: DEFAULT_ISSUER, allowedOrigins: TRUSTED_ISSUERS, proxyHops, port: 3006, ephemeralKey: false });
    // A misspelled variable would otherwise be ignored in silence.
    expect(Object.keys(values).filter(name => !used.has(name))).toEqual([]);
    expect(values).toMatchObject({ ALLOWED_ORIGINS: TRUSTED_ISSUERS.join(','), PORT: '3006' });
  });

  it('sends Fly.io traffic to the port of the service', () => {
    expect(settings('../deploy/fly.toml', /^ {2}(internal_port) = (\d+)$/gm)).toEqual({ internal_port: fly.PORT });
  });
});
