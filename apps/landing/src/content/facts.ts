/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/// <reference types="node" />
/**
 * Every number the page states, read from the repository when the page is built.
 * A missing source or a changed format throws: a build that cannot prove a number must not ship it.
 */
import { viewerFacts } from '../../../../scripts/docs/viewer-ci.mjs';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants } from 'node:zlib';

const landing = fileURLToPath(new URL('../../', import.meta.url));
const root = join(landing, '..', '..');

const text = (...path: string[]): string => readFileSync(join(root, ...path), 'utf8');
const json = <T>(...path: string[]): T => JSON.parse(text(...path)) as T;

function found(source: string, pattern: RegExp, what: string): string {
  const match = pattern.exec(source);
  if (!match) throw new Error(`[facts] ${what} not found`);
  return match[1];
}

const thousands = (n: number): string => n.toLocaleString('en-US');
const mega = (bytes: number): string => (bytes / 1e6).toFixed(1);

interface Terrace {
  file: { schema: string; bytes: number; entities: number };
  totals: { byType: Record<string, number>; spaces: number };
  elements: { type: string; properties: { set: string; name: string; value: string }[] }[];
}

function packageFacts(): Record<string, string> {
  const packages = readdirSync(join(root, 'packages')).filter((dir) => {
    const manifest = join(root, 'packages', dir, 'package.json');
    if (!existsSync(manifest)) return false;
    const { name, private: hidden } = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string; private?: boolean };
    return Boolean(name) && hidden !== true;
  }).length;
  const commands = found(text('docs', 'guide', 'cli.md'), /BEGIN GENERATED: cli-commands -->([\s\S]*?)<!-- END/, 'CLI table')
    .split('\n').filter((line) => line.startsWith('| `')).length;
  const table = found(text('docs', 'guide', 'mcp.md'), /\n(\| Category \| Tools \|[\s\S]*?)\n\n/, 'MCP tool table');
  const planned = new Set([...table.matchAll(/`([a-z0-9_]+)` \*\(planned\)\*/g)].map(([, name]) => name));
  // The guide lists most of them, the server registers some more, so the page says "150+" and not a number.
  // The last one here is called by a result surface, never by an agent.
  const tools = new Set([...table.matchAll(/`([a-z0-9]+_[a-z0-9_]+)`/g)].map(([, name]) => name)
    .filter((name) => !planned.has(name) && name !== 'file_path' && name !== 'a2ui_viewer_action'));
  if (commands < 20 || tools.size < 50) throw new Error('[facts] the CLI or MCP tables changed format');
  return { 'packages.count': String(packages), 'cli.commands': String(commands), 'mcp.tools': `${Math.floor(tools.size / 10) * 10}+` };
}

function schemaFacts(): Record<string, string> {
  const readme = text('packages', 'codegen', 'README.md');
  const entities = (schema: string): string => found(readme, new RegExp(`# ${schema} \\((\\d+) entities`), `${schema} entity count`);
  const ids = json<{ corpus: { cases: number }; summary: Record<string, { overall: { agree: number } }> }>('docs', 'guide', 'ids-conformance.json');
  return {
    'ifc2x3.entities': entities('IFC2X3'), 'ifc4.entities': entities('IFC4'), 'ifc4x3.entities': entities('IFC4X3'),
    'engine.version': json<{ version: string }>('packages', 'wasm', 'package.json').version,
    'ids.agree': String(ids.summary['ifc-lite'].overall.agree), 'ids.cases': String(ids.corpus.cases),
  };
}

/** The engine the demo loads: the file this site ships, or the size the repository gates on until it is there. */
let measured: { at: number; bytes: number; packed: number } | undefined;
function engineFacts(): Record<string, string> {
  const file = join(landing, 'public', 'wasm', 'ifc-lite_bg.wasm');
  if (!existsSync(file)) {
    const gate = json<{ entries: { id: string; ceiling: number }[] }>('tests', 'perf-ratchets', 'bundle.json');
    const ceiling = gate.entries.find(({ id }) => id === 'engine-wasm-bytes')?.ceiling;
    if (!ceiling) throw new Error('[facts] no engine-wasm-bytes ceiling');
    return { 'engine.size': `${mega(ceiling)} MB of WebAssembly`, 'engine.load': `${mega(ceiling)} MB` };
  }
  const { mtimeMs } = statSync(file);
  if (measured?.at !== mtimeMs) {
    const bytes = readFileSync(file);
    const packed = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } });
    measured = { at: mtimeMs, bytes: bytes.length, packed: packed.length };
  }
  return { 'engine.size': `${mega(measured.packed)} MB with Brotli, ${mega(measured.bytes)} MB unpacked`, 'engine.load': `${mega(measured.packed)} MB` };
}

function terraceFacts(): Record<string, string> {
  const { file, totals, elements } = json<Terrace>('apps', 'landing', 'public', 'world', 'model', 'terrace.json');
  const having = (type: string, name: string, value: string): string =>
    String(elements.filter((e) => e.type === type && e.properties.some((p) => p.name === name && p.value === value)).length);
  return {
    'terrace.schema': file.schema,
    'terrace.size': `${mega(file.bytes)} MB`,
    'terrace.entities': thousands(file.entities),
    'terrace.doors': String(totals.byType.IfcDoor),
    'terrace.walls': String(totals.byType.IfcWall),
    'terrace.columns': String(totals.byType.IfcColumn),
    'terrace.spaces': String(totals.spaces),
    'terrace.walls.rei90': having('IfcWall', 'FireRating', 'REI 90'),
  };
}

export const facts = (
  snapshot: unknown = json('apps', 'landing', 'viewer-ci.json'),
): Record<string, string> => ({
  ...viewerFacts(snapshot),
  ...packageFacts(), ...schemaFacts(), ...engineFacts(), ...terraceFacts(),
});
