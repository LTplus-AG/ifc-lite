#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Maintainer CLI to bootstrap a brand-new npm package so GitHub Actions OIDC
 * Trusted Publishing can publish it on the next release (#14090).
 *
 * Why this exists: npm OIDC Trusted Publishing rejects the first publish of a
 * package that does not yet exist on npm (HTTP 404 on PUT). A maintainer with
 * npm 2FA must publish a minimal placeholder once and configure its GitHub
 * Trusted Publisher before the package merges into `main`.
 *
 * Usage:
 *   node scripts/bootstrap-npm-package.mjs <package-name> [--dry-run | --execute] [--trust-only]
 *
 * Defaults to `--dry-run`: prints the exact placeholder manifest and commands
 * without publishing anything. Pass `--execute` to run interactively with
 * `stdio: 'inherit'` so the maintainer completes 2FA once, then verify the
 * package appears on npm.
 *
 * Dependency-free (Node built-ins only).
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { checkNpmPackageExists, trustArgs, trustCommand } from './lib/publish-guards.mjs';
import { LIST_FILE, readManifests } from './check-publish-guards.mjs';

export const VALID_PACKAGE_NAME_RE = /^(@ifc-lite\/[a-z0-9-]+|create-ifc-lite)$/;
export const BOOTSTRAP_VERSION = '0.0.0-bootstrap';
export const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const MIN_NPM_TRUST_VERSION = '11.15.0';
const REPOSITORY_URL = 'git+https://github.com/LTplus-AG/ifc-lite.git';

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function validatePackageName(pkg) {
  if (typeof pkg !== 'string' || !VALID_PACKAGE_NAME_RE.test(pkg)) {
    throw new Error(
      `Invalid package name "${pkg ?? ''}". Expected a name matching ${VALID_PACKAGE_NAME_RE} (e.g. @ifc-lite/my-pkg or create-ifc-lite).`,
    );
  }
  return pkg;
}

export function buildBootstrapManifest(pkg) {
  validatePackageName(pkg);
  return {
    name: pkg,
    version: BOOTSTRAP_VERSION,
    description: 'Initial bootstrap placeholder for npm Trusted Publishing',
    license: 'MPL-2.0',
    repository: {
      type: 'git',
      url: REPOSITORY_URL,
    },
  };
}

export const publishArgs = () => ['publish', '--access', 'public', '--tag', 'bootstrap'];
export const publishCommand = () => `npm ${publishArgs().join(' ')}`;

export function parseBootstrapArgs(argv) {
  let pkg = null;
  let sawExecute = false;
  let sawDryRun = false;
  let trustOnly = false;
  let help = false;

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--execute') {
      sawExecute = true;
    } else if (arg === '--dry-run') {
      sawDryRun = true;
    } else if (arg === '--trust-only') {
      trustOnly = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag: ${arg}`);
    } else if (pkg !== null) {
      throw new Error(`Unexpected extra positional argument: ${arg}`);
    } else {
      pkg = arg;
    }
  }

  if (help) return { help: true, pkg: null, execute: false, dryRun: true, trustOnly: false };
  if (sawExecute && sawDryRun) throw new Error('Cannot combine --execute and --dry-run');
  if (!pkg) {
    throw new Error('Usage: node scripts/bootstrap-npm-package.mjs <package-name> [--execute] [--trust-only]');
  }
  validatePackageName(pkg);
  return { help: false, pkg, execute: sawExecute, dryRun: !sawExecute, trustOnly };
}

export function assertBootstrapEligiblePackage(pkg, root = DEFAULT_ROOT) {
  validatePackageName(pkg);
  const manifests = readManifests(root);
  const match = manifests.find((m) => m.json?.name === pkg);
  if (!match) {
    throw new Error(`Refusing to bootstrap ${pkg}: no matching workspace package.json found under ${root}.`);
  }
  if (match.json.private) {
    throw new Error(`Refusing to bootstrap ${pkg}: ${match.path} is marked private.`);
  }
  const listRaw = JSON.parse(readFileSync(join(root, LIST_FILE), 'utf8'));
  const listed = Array.isArray(listRaw.packages) ? listRaw.packages : [];
  if (!listed.includes(pkg)) {
    throw new Error(`Refusing to bootstrap ${pkg}: not listed in ${LIST_FILE}. Add "${pkg}" to ${LIST_FILE} first.`);
  }
  return match;
}

export function defaultProbeCommand(command, args) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function checkNpmTrustCapability({ probeCommand = defaultProbeCommand } = {}) {
  const trustHelp = probeCommand('npm', ['trust', '--help']);
  const output = `${trustHelp?.stdout ?? ''}\n${trustHelp?.stderr ?? ''}`;
  const supported =
    !trustHelp?.error &&
    trustHelp?.status === 0 &&
    !/unknown command/i.test(output) &&
    /\bgithub\b/i.test(output);
  if (supported) return;

  const versionProbe = probeCommand('npm', ['--version']);
  const version =
    !versionProbe?.error && versionProbe?.status === 0 ? `${versionProbe.stdout ?? ''}`.trim() : '';
  throw new Error(
    `Refusing to execute bootstrap: installed npm${version ? ` (${version})` : ''} does not support \`npm trust github\` (requires npm >= ${MIN_NPM_TRUST_VERSION}). Upgrade npm before running --execute so placeholder publish cannot succeed without configuring Trusted Publishing.`,
  );
}

export function createBootstrapTempDir(pkg, tmpBaseDir = tmpdir(), writeFile = writeFileSync) {
  const manifest = buildBootstrapManifest(pkg);
  const dir = mkdtempSync(join(tmpBaseDir, 'ifc-lite-bootstrap-'));
  const manifestPath = join(dir, 'package.json');
  try {
    writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return { dir, manifestPath, manifest };
}

export function defaultRunCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    stdio: 'inherit',
  });
  if (result.error) {
    throw new Error(`Failed to execute \`${command} ${args.join(' ')}\`: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`Command \`${command} ${args.join(' ')}\` exited with status ${result.status ?? 'null'}`);
  }
}

async function verifyPackagePublished(pkg, { fetchFn, registryUrl, sleepFn, verifyAttempts, verifyDelayMs }) {
  let last = null;
  for (let attempt = 1; attempt <= verifyAttempts; attempt++) {
    last = await checkNpmPackageExists(pkg, {
      fetchFn,
      registryUrl,
      retries: 0,
      baseDelayMs: 0,
      sleepFn,
    });
    if (last.status === 'exists') return last;
    if (attempt < verifyAttempts && verifyDelayMs > 0) {
      await sleepFn(verifyDelayMs);
    }
  }
  const detail = last?.status === 'missing' ? 'HTTP 404' : (last?.error ?? 'unknown error');
  throw new Error(`Post-publish verification failed: ${pkg} is still not visible on npm after ${verifyAttempts} attempt(s) (${detail}).`);
}

export async function runBootstrap({
  pkg,
  root = DEFAULT_ROOT,
  execute = false,
  trustOnly = false,
  fetchFn = globalThis.fetch,
  registryUrl,
  runCommand = defaultRunCommand,
  checkNpmTrust = checkNpmTrustCapability,
  log = console.log,
  sleepFn = defaultSleep,
  verifyAttempts = 5,
  verifyDelayMs = 1500,
  tmpBaseDir = tmpdir(),
  onTempDir,
} = {}) {
  assertBootstrapEligiblePackage(pkg, root);
  if (execute) {
    checkNpmTrust();
  }

  const initial = await checkNpmPackageExists(pkg, { fetchFn, registryUrl, sleepFn });
  if (!trustOnly) {
    if (initial.status === 'exists') {
      throw new Error(
        `Refusing to bootstrap ${pkg}: package already exists on npm (HTTP ${initial.httpStatus}). ` +
          'Re-run with --trust-only to configure only the GitHub OIDC Trusted Publisher.',
      );
    }
    if (initial.status !== 'missing') {
      throw new Error(
        `Refusing to bootstrap ${pkg}: could not confirm HTTP 404 on npm (${initial.error}).`,
      );
    }
  } else {
    if (initial.status === 'missing') {
      throw new Error(
        `Cannot run --trust-only for ${pkg}: package does not exist on npm yet (HTTP 404). ` +
          'Run without --trust-only first to publish the 0.0.0-bootstrap placeholder.',
      );
    }
    if (initial.status !== 'exists') {
      throw new Error(
        `Cannot run --trust-only for ${pkg}: could not confirm package exists on npm (${initial.error}).`,
      );
    }
  }

  const pArgs = publishArgs();
  const pCmd = publishCommand();
  const tArgs = trustArgs(pkg);
  const tCmd = trustCommand(pkg);

  if (trustOnly) {
    if (!execute) {
      log(`[dry-run] ${pkg} already exists on npm (--trust-only).`);
      log('Command that will run with --execute:');
      log(`  1. ${tCmd}`);
      log(`\nRe-run with --execute to configure Trusted Publishing interactively.`);
      return { pkg, mode: 'dry-run', trustOnly: true, commands: [tCmd], verified: false };
    }
    log(`Configuring npm Trusted Publisher for ${pkg}...`);
    runCommand('npm', tArgs, {});
    log(`✅ Configured Trusted Publisher for ${pkg}. Ensure "${pkg}" is listed in scripts/npm-trusted-publishers.json.`);
    return { pkg, mode: 'execute', trustOnly: true, commands: [tCmd], verified: true };
  }

  const temp = createBootstrapTempDir(pkg, tmpBaseDir);
  try {
    if (typeof onTempDir === 'function') await onTempDir(temp);

    if (!execute) {
      log(`[dry-run] ${pkg} is currently unpublished (HTTP 404 on npm).`);
      log('Isolated placeholder package.json:');
      log(JSON.stringify(temp.manifest, null, 2));
      log('\nCommands that will run with --execute:');
      log(`  1. ${pCmd}   (in an isolated temp dir containing only package.json)`);
      log(`  2. ${tCmd}`);
      log(`\nRe-run with --execute to publish the bootstrap placeholder and configure Trusted Publishing.`);
      return { pkg, mode: 'dry-run', trustOnly: false, manifest: temp.manifest, commands: [pCmd, tCmd], verified: false };
    }

    log(`1/3 Publishing ${BOOTSTRAP_VERSION} placeholder for ${pkg} from isolated temp dir...`);
    runCommand('npm', pArgs, { cwd: temp.dir });

    log(`2/3 Configuring npm Trusted Publisher for ${pkg}...`);
    runCommand('npm', tArgs, {});

    log(`3/3 Verifying ${pkg} is now visible on npm...`);
    await verifyPackagePublished(pkg, { fetchFn, registryUrl, sleepFn, verifyAttempts, verifyDelayMs });

    log(`✅ Bootstrapped ${pkg} on npm and configured Trusted Publishing. Ensure "${pkg}" is listed in scripts/npm-trusted-publishers.json.`);
    return { pkg, mode: 'execute', trustOnly: false, manifest: temp.manifest, commands: [pCmd, tCmd], verified: true };
  } finally {
    rmSync(temp.dir, { recursive: true, force: true });
  }
}

async function main() {
  let parsed;
  try {
    parsed = parseBootstrapArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`❌ ${error.message}`);
    process.exit(2);
  }
  if (parsed.help) {
    console.log(
      'Usage: node scripts/bootstrap-npm-package.mjs <package-name> [--dry-run | --execute] [--trust-only]\n' +
        '  <package-name>  Must match ^(@ifc-lite/[a-z0-9-]+|create-ifc-lite)$\n' +
        '  --dry-run       Default. Print placeholder package.json and commands without publishing.\n' +
        '  --execute       Publish 0.0.0-bootstrap placeholder + configure npm Trusted Publishing interactively.\n' +
        '  --trust-only    Skip placeholder publish (for packages that already exist on npm) and only run `npm trust github`.',
    );
    return;
  }
  try {
    await runBootstrap({
      pkg: parsed.pkg,
      execute: parsed.execute,
      trustOnly: parsed.trustOnly,
      registryUrl: process.env.NPM_REGISTRY_URL || undefined,
    });
  } catch (error) {
    console.error(`❌ ${error.message}`);
    process.exit(1);
  }
}

if (isMainEntry(import.meta.url)) await main();
