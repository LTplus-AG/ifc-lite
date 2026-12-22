#!/usr/bin/env node

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * IFC-Lite Server Binary CLI
 *
 * Downloads and runs the pre-built IFC-Lite server binary.
 *
 * Usage:
 *   npx @ifc-lite/server-bin [options]
 *   npx ifc-lite-server [options]
 *
 * The server is configured through environment variables, which are passed
 * through. `start` also takes each of them as a flag (`--port 3001` sets
 * `PORT`), translated by `server-args.ts`.
 * See: https://github.com/LTplus-AG/ifc-lite/tree/main/apps/server
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runBinary, getBinaryInfo, downloadBinary } from './binary.js';
import { getPlatformDescription } from './platform.js';
import { parseServerArgs, UsageError } from './server-args.js';

const HELP_TEXT = `
IFC-Lite Server - Pre-built Binary Runner

Usage:
  npx @ifc-lite/server-bin [start] [--option value ...]
  npx @ifc-lite/server-bin <command>

Commands:
  start           Start the server (default)
  download        Download binary without starting
  info            Show binary and platform info
  version         Show the package version
  help            Show this help message

Configuration:
  The server reads its settings from environment variables. \`start\` also
  accepts each one as a flag named after it (--port 3001 sets PORT); a flag
  overrides the variable. Write --flag value or --flag=value.

  Flag / variable                                   Default
  --port                    PORT                    8080
  --rust-log                RUST_LOG                info,tower_http=debug,ifc_lite_server=debug
  --max-file-size-mb        MAX_FILE_SIZE_MB        500
  --worker-threads          WORKER_THREADS          CPU cores
  --cache-dir               CACHE_DIR               ./.cache (/app/cache in Docker)
  --cache-max-age-days      CACHE_MAX_AGE_DAYS      7 (entries older than this expire; 0 = never)
  --request-timeout-secs    REQUEST_TIMEOUT_SECS    300
  --initial-batch-size      INITIAL_BATCH_SIZE      100
  --max-batch-size          MAX_BATCH_SIZE          1000
  --cors-origins            CORS_ORIGINS            localhost:3000/5173 (comma-separated)
  --ifc-stream-idle-timeout-secs, --ifc-max-concurrent-parses,
  --ifc-mem-budget-mb, --ifc-admission-queue-depth,
  --ifc-admission-queue-timeout-secs, --ifc-mem-shed-pct,
  --ifc-parse-mem-factor, --ifc-parse-mem-min-mb,
  --ifc-metrics-enabled     the IFC_* variable of the same name

  IFC_SERVER_API_TOKEN (bearer token) is environment-only: a command line is
  readable by other users of the machine.

Examples:
  # Start server on default port
  npx @ifc-lite/server-bin

  # Start on custom port (either form)
  PORT=3001 npx @ifc-lite/server-bin
  npx @ifc-lite/server-bin --port 3001

  # Download binary only (for CI/CD)
  npx @ifc-lite/server-bin download

  # Show platform info
  npx @ifc-lite/server-bin info

Documentation:
  https://github.com/LTplus-AG/ifc-lite

Alternatives:
  - Another version: npm i @ifc-lite/server-bin@X.Y.Z (one whose release has binaries)
  - From source: cargo run --release -p ifc-lite-server
`;

async function printVersion(): Promise<never> {
  // Read, not a JSON import: import attributes need Node 18.20+.
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as {
    version: string;
  };
  console.log(`@ifc-lite/server-bin v${pkg.version}`);
  process.exit(0);
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] || 'start';

  try {
    switch (command) {
      case 'help':
      case '--help':
      case '-h':
        console.log(HELP_TEXT);
        process.exit(0);
        break;

      case 'version':
      case '--version':
      case '-v': {
        await printVersion();
        break;
      }

      case 'info': {
        const info = getBinaryInfo();
        console.log('\nIFC-Lite Server Binary Info\n');
        console.log(`Platform:     ${getPlatformDescription(info.platform)}`);
        console.log(`Target:       ${info.platform.targetTriple}`);
        console.log(`Binary name:  ${info.platform.binaryName}`);
        console.log(`Binary path:  ${info.binaryPath}`);
        console.log(`Cache dir:    ${info.cacheDir}`);
        console.log(`Cached:       ${info.isCached ? 'Yes' : 'No'}`);
        console.log('');
        process.exit(0);
        break;
      }

      case 'download': {
        console.log('\nDownloading IFC-Lite server binary...\n');
        await downloadBinary((downloaded, total) => {
          const percent = Math.round((downloaded / total) * 100);
          const mb = (downloaded / 1024 / 1024).toFixed(1);
          const totalMb = (total / 1024 / 1024).toFixed(1);
          process.stdout.write(`\rProgress: ${percent}% (${mb}/${totalMb} MB)`);
        });
        console.log('\n\nDownload complete!');
        process.exit(0);
        break;
      }

      case 'start':
      default: {
        // `start` is implied when the command line opens with a flag.
        if (command !== 'start' && !command.startsWith('--')) {
          throw new UsageError(`Unknown command "${command}". Run "ifc-lite-server help".`);
        }
        const serverArgs = command === 'start' ? args.slice(1) : args;
        const { env, binaryArgs, action } = parseServerArgs(serverArgs);
        if (action === 'help') {
          console.log(HELP_TEXT);
          process.exit(0);
        }
        if (action === 'version') await printVersion();

        console.log('\nStarting IFC-Lite server...\n');

        const exitCode = await runBinary(binaryArgs, { env: { ...process.env, ...env } });
        process.exit(exitCode);
        break;
      }
    }
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`\nError: ${error.message}`);
      process.exit(2);
    }
    console.error('\nError:', error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

main();
