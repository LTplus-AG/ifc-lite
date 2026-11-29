/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseServerArgs, flagForEnvVar, SERVER_ENV_VARS, UsageError } from '../src/server-args.js';

describe('parseServerArgs - flags become the environment variables the server reads', () => {
  it('maps each flag to its variable, in both --flag value and --flag=value form', () => {
    const { env, binaryArgs } = parseServerArgs([
      '--port', '3001',
      '--cache-dir=/var/cache/ifc',
      '--cache-max-age-days', '0',
      '--ifc-mem-budget-mb=2048',
      '--rust-log', 'debug',
    ]);
    expect(env).toEqual({
      PORT: '3001',
      CACHE_DIR: '/var/cache/ifc',
      CACHE_MAX_AGE_DAYS: '0',
      IFC_MEM_BUDGET_MB: '2048',
      RUST_LOG: 'debug',
    });
    expect(binaryArgs).toEqual([]);
  });

  it('covers every listed variable with its kebab-case flag', () => {
    for (const name of SERVER_ENV_VARS) {
      const { env } = parseServerArgs([flagForEnvVar(name), 'x']);
      expect(env).toEqual({ [name]: 'x' });
    }
  });

  it('keeps a value with "=" or a leading single dash intact', () => {
    expect(parseServerArgs(['--cors-origins=https://a.example,https://b.example']).env).toEqual({
      CORS_ORIGINS: 'https://a.example,https://b.example',
    });
    expect(parseServerArgs(['--rust-log=info,tower_http=debug']).env.RUST_LOG).toBe('info,tower_http=debug');
    expect(parseServerArgs(['--port', '-1']).env.PORT).toBe('-1');
  });

  it('the last occurrence of a flag wins', () => {
    expect(parseServerArgs(['--port', '1', '--port', '2']).env).toEqual({ PORT: '2' });
  });

  it('passes the binary its own self-check flag and nothing else', () => {
    expect(parseServerArgs(['--panic-strategy-selftest', '--port', '9'])).toEqual({
      env: { PORT: '9' },
      binaryArgs: ['--panic-strategy-selftest'],
    });
  });

  it('no arguments: nothing to set', () => {
    expect(parseServerArgs([])).toEqual({ env: {}, binaryArgs: [] });
  });
});

describe('parseServerArgs - what used to be silently ignored is now an error', () => {
  it.each([
    [['--prot', '3001'], /Unknown option "--prot"/],
    [['-p', '3001'], /Unexpected argument "-p"/],
    [['3001'], /Unexpected argument "3001"/],
    [['--port'], /--port needs a value/],
    [['--port', '--cache-dir', 'x'], /--port needs a value/],
    [['--port='], /--port needs a value/],
  ])('%j', (args, message) => {
    expect(() => parseServerArgs(args)).toThrow(UsageError);
    expect(() => parseServerArgs(args)).toThrow(message);
  });

  it('refuses a bearer token on the command line', () => {
    expect(() => parseServerArgs(['--ifc-server-api-token', 's3cret'])).toThrow(/Set IFC_SERVER_API_TOKEN in the environment/);
    expect(() => parseServerArgs(['--api-token=s3cret'])).toThrow(/Set API_TOKEN in the environment/);
  });
});

describe('parseServerArgs - help and version are read in order', () => {
  it('reports --help and --version (and -h, -v) as actions', () => {
    expect(parseServerArgs(['--help']).action).toBe('help');
    expect(parseServerArgs(['-h']).action).toBe('help');
    expect(parseServerArgs(['--port', '3001', '--version']).action).toBe('version');
    expect(parseServerArgs(['-v']).action).toBe('version');
  });

  it('an error before them still wins', () => {
    expect(() => parseServerArgs(['--port', '--version'])).toThrow(/--port needs a value/);
    expect(() => parseServerArgs(['--port', '-v'])).toThrow(/--port needs a value/);
    expect(() => parseServerArgs(['--port', '-h'])).toThrow(/--port needs a value/);
    expect(parseServerArgs(['--rust-log=-v']).env.RUST_LOG).toBe('-v');
    expect(() => parseServerArgs(['--prot', '3001', '--help'])).toThrow(/Unknown option "--prot"/);
  });

  it('no action for an ordinary start', () => {
    expect(parseServerArgs(['--port', '3001']).action).toBeUndefined();
  });
});

describe('server variables stay in step with the server', () => {
  it('every listed variable is one apps/server reads', () => {
    const configRs = readFileSync(
      fileURLToPath(new URL('../../../apps/server/src/config.rs', import.meta.url)),
      'utf8',
    );
    const mainRs = readFileSync(fileURLToPath(new URL('../../../apps/server/src/main.rs', import.meta.url)), 'utf8');
    const readByServer = new Set([
      ...[...configRs.matchAll(/get\("([A-Z_]+)"\)/g)].map((m) => m[1]),
      ...[...mainRs.matchAll(/env::var\("([A-Z_]+)"\)/g)].map((m) => m[1]),
    ]);
    for (const name of SERVER_ENV_VARS) {
      expect(readByServer.has(name), `${name} is not read by the server`).toBe(true);
    }
  });

  it('every variable Config reads is settable by flag (or deliberately environment-only)', () => {
    const configRs = readFileSync(
      fileURLToPath(new URL('../../../apps/server/src/config.rs', import.meta.url)),
      'utf8',
    );
    const read = [...configRs.matchAll(/get\("([A-Z_]+)"\)/g)].map((m) => m[1]);
    expect(read.length).toBeGreaterThan(10);
    const envOnly = new Set(['IFC_SERVER_API_TOKEN', 'API_TOKEN']);
    for (const name of read) {
      expect(envOnly.has(name) || (SERVER_ENV_VARS as readonly string[]).includes(name), `${name} has no flag`).toBe(true);
    }
  });
});
