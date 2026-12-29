/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite verify-receipt <receipt.json> <model.ifc> [--pubkey <file|key>] [--json]
 *
 * Checks a signed receipt of certify.ifclite.dev against the IFC file it is
 * about. The file is only hashed and never leaves this machine. Without
 * `--pubkey` the published keys are fetched, and only from the two trusted
 * issuer addresses: an address named by an untrusted receipt is never contacted.
 *
 * Exit codes:
 * - `0`: the receipt is genuine and belongs to this file. The verdict in it can still be `fail`.
 * - `1`: the receipt was changed, comes from someone else or is about another file
 * - `2`: no answer (unreadable input, keys unavailable) or usage error
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import {
  KEYS_PATH, parsePublicKeys, parseReceipt, ReceiptFormatError, TRUSTED_ISSUERS, verifyReceipt, type CertifyKey, type VerifyResult,
} from '@ifc-lite/certify-receipt/node';
import { printJson } from '../output.js';

const USAGE = 'Usage: ifc-lite verify-receipt <receipt.json> <model.ifc> [--pubkey <key file or base64url key>] [--json]';
const FETCH_TIMEOUT_MS = 15_000;

class NoAnswer extends Error {}

interface VerifyReceiptArgs {
  receiptPath: string;
  modelPath: string;
  pubkey?: string;
  json: boolean;
}

export interface VerifyReceiptDeps {
  fetch?: typeof fetch;
}

function parseArgs(args: readonly string[]): VerifyReceiptArgs {
  const files: string[] = [];
  let pubkey: string | undefined;
  let json = false;
  let onlyFiles = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (onlyFiles || !arg.startsWith('-')) files.push(arg);
    else if (arg === '--') onlyFiles = true;
    else if (arg === '--json') json = true;
    else if (arg === '--pubkey' || arg.startsWith('--pubkey=')) {
      pubkey = arg === '--pubkey' ? args[++i] : arg.slice('--pubkey='.length);
      if (!pubkey) throw new NoAnswer(`--pubkey needs a value\n${USAGE}`);
    } else throw new NoAnswer(`Unknown option for verify-receipt: ${arg}\n${USAGE}`);
  }
  if (files.length !== 2) throw new NoAnswer(USAGE);
  return { receiptPath: files[0], modelPath: files[1], json, ...(pubkey !== undefined ? { pubkey } : {}) };
}

async function read(path: string, what: string): Promise<Buffer> {
  try {
    return await readFile(path);
  } catch (error) {
    throw new NoAnswer(`Cannot read the ${what}: ${(error as Error).message}`);
  }
}

async function givenKeys(pubkey: string): Promise<CertifyKey[]> {
  const text = existsSync(pubkey) ? (await read(pubkey, 'public key')).toString('utf8') : pubkey;
  try {
    return parsePublicKeys(text);
  } catch (error) {
    throw new NoAnswer(`--pubkey is neither a key file nor a key: ${(error as Error).message}`);
  }
}

async function publishedKeys(issuer: string, load: typeof fetch): Promise<CertifyKey[]> {
  const url = `${issuer}${KEYS_PATH}`;
  try {
    const response = await load(url, { redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parsePublicKeys(await response.text());
  } catch (error) {
    throw new NoAnswer(`Cannot load the public keys from ${url}: ${(error as Error).message}. Pass them with --pubkey.`);
  }
}

async function verify({ receiptPath, modelPath, pubkey }: VerifyReceiptArgs, load: typeof fetch): Promise<VerifyResult> {
  const [receiptText, model] = await Promise.all([read(receiptPath, 'receipt'), read(modelPath, 'model')]);
  let receipt: unknown;
  try {
    receipt = JSON.parse(receiptText.toString('utf8'));
  } catch (error) {
    throw new NoAnswer(`${receiptPath} is not JSON: ${(error as Error).message}`);
  }
  // With --pubkey the key decides whom to trust, so other issuers work too.
  if (pubkey !== undefined) return verifyReceipt(receipt, { model, keys: await givenKeys(pubkey) });
  let issuer: string | undefined;
  try {
    issuer = parseReceipt(receipt).issuer;
  } catch (error) {
    // The verification below reports the malformed receipt.
    if (!(error instanceof ReceiptFormatError)) throw error;
  }
  const trusted = issuer !== undefined && TRUSTED_ISSUERS.includes(issuer);
  return verifyReceipt(receipt, { model, issuers: TRUSTED_ISSUERS, keys: trusted ? await publishedKeys(issuer!, load) : [] });
}

/** Text from an unverified file could otherwise move the cursor or change colours. */
// eslint-disable-next-line no-control-regex -- control characters are exactly what this removes
const printable = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');

function writeText({ receiptPath, modelPath }: VerifyReceiptArgs, { ok, problems, receipt }: VerifyResult): void {
  const lines = [`${ok ? 'GENUINE' : 'NOT GENUINE'}: ${receiptPath} for ${modelPath}`, ...problems.map(problem => `  ${problem}`)];
  // The content of a receipt that failed is not repeated, because nothing vouches for it.
  if (ok && receipt) {
    const { model, coverage, verifier } = receipt;
    lines.push(
      `  Verdict: ${receipt.verdict.toUpperCase()} (${receipt.findingsTotal} finding(s))`,
      `  Issuer: ${receipt.issuer}, ${receipt.issuedAt}, key ${receipt.signature.keyId}`,
      `  Schema: ${model.schema ?? 'unsupported'} (declared: ${model.declaredSchema.join(', ') || 'none'})`,
      `  SHA-256: ${model.sha256}`,
      `  WHERE rules: ${coverage.whereCompiled} of ${coverage.whereTotal} compiled`,
      ...coverage.notEvaluated.map(item => `  No answer: ${item}`),
      `  Outside the check: ${coverage.outOfScope.join('; ') || 'not stated'}`,
      `  Verifier: rattle-ifc ${verifier.rattleIfcCommit}`,
    );
  }
  process.stdout.write(`${lines.map(printable).join('\n')}\n`);
}

export async function verifyReceiptCommand(args: string[], deps: VerifyReceiptDeps = {}): Promise<void> {
  try {
    const options = parseArgs(args);
    const result = await verify(options, deps.fetch ?? fetch);
    if (options.json) printJson(result);
    else writeText(options, result);
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    if (!(error instanceof NoAnswer)) throw error;
    process.stderr.write(`Error: ${error.message}\n`);
    process.exitCode = 2;
  }
}
