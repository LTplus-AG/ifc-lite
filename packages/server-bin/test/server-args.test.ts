/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { parseServerArgs, SERVER_ENV_VARS, UsageError } from '../src/server-args.js';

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

  it('covers every listed variable with its documented flag', () => {
    // Written out by hand, not derived with flagForEnvVar: these are the
    // spellings the README and --help promise.
    const documented: Record<string, string> = {
      '--port': 'PORT',
      '--rust-log': 'RUST_LOG',
      '--max-file-size-mb': 'MAX_FILE_SIZE_MB',
      '--worker-threads': 'WORKER_THREADS',
      '--cache-dir': 'CACHE_DIR',
      '--cache-max-age-days': 'CACHE_MAX_AGE_DAYS',
      '--request-timeout-secs': 'REQUEST_TIMEOUT_SECS',
      '--initial-batch-size': 'INITIAL_BATCH_SIZE',
      '--max-batch-size': 'MAX_BATCH_SIZE',
      '--cors-origins': 'CORS_ORIGINS',
      '--ifc-stream-idle-timeout-secs': 'IFC_STREAM_IDLE_TIMEOUT_SECS',
      '--ifc-max-concurrent-parses': 'IFC_MAX_CONCURRENT_PARSES',
      '--ifc-mem-budget-mb': 'IFC_MEM_BUDGET_MB',
      '--ifc-parse-mem-factor': 'IFC_PARSE_MEM_FACTOR',
      '--ifc-parse-mem-min-mb': 'IFC_PARSE_MEM_MIN_MB',
      '--ifc-admission-queue-depth': 'IFC_ADMISSION_QUEUE_DEPTH',
      '--ifc-admission-queue-timeout-secs': 'IFC_ADMISSION_QUEUE_TIMEOUT_SECS',
      '--ifc-mem-shed-pct': 'IFC_MEM_SHED_PCT',
      '--ifc-metrics-enabled': 'IFC_METRICS_ENABLED',
    };
    for (const [flag, name] of Object.entries(documented)) {
      expect(parseServerArgs([flag, 'x']).env).toEqual({ [name]: 'x' });
    }
    expect([...SERVER_ENV_VARS].sort()).toEqual(Object.values(documented).sort());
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

// That SERVER_ENV_VARS matches what the server actually reads is checked on the
// Rust side, by observing Config's lookups: apps/server/src/config_tests.rs
// (`server_bin_flag_list_matches_config_lookups`).
