/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/// <reference types="node" />
/**
 * Every number the page states, read from the repository when the page is built.
 * A missing source or a changed format throws: a build that cannot prove a number must not ship it.
 */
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

interface BenchModel {
  id: string; name: string; size: number; products: number;
  ifclite_n: number; ifclite_w: number; webifc: number; iosmax: number; ios1c: number;
}
interface Bench {
  meta: { recorded: string; hardware: string; engines: Record<string, string>; methodology: string };
  models: BenchModel[];
}
interface Terrace {
  file: { schema: string; bytes: number; entities: number };
  totals: { byType: Record<string, number>; spaces: number };
  elements: { type: string; properties: { set: string; name: string; value: string }[] }[];
}

const bench = (): Bench => json<Bench>('apps', 'landing', 'bench-data.json');

const seconds = (value: number): string => value.toFixed(2);
/** 2026-07-19 as 19 July 2026. */
const day = (iso: string): string => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

function benchFacts(): Record<string, string> {
  const { meta, models } = bench();
  const tower = models.find(({ id }) => id === 'i053');
  if (!tower) throw new Error('[facts] the 169 MB tower is not in bench-data.json');
  // Both rows of ours must come from one release, or the page would have to name two.
  const version = found(meta.engines.ifclite_wasm, / (\d+\.\d+\.\d+)/, 'the measured version');
  if (!meta.engines.ifclite_native.includes(` ${version} `)) throw new Error('[facts] the two IFClite rows were measured with different versions');
  const count = (test: (m: BenchModel) => boolean): string => String(models.filter(test).length);
  const slowest = Math.max(tower.ifclite_n, tower.ifclite_w, tower.webifc);
  const share = (value: number): string => `${((value / slowest) * 100).toFixed(1)}%`;
  return {
    'bench.models': String(models.length),
    'bench.hardware': meta.hardware,
    'bench.recorded': day(meta.recorded),
    'bench.month': day(meta.recorded).replace(/^\d+ /, ''),
    'bench.version': version,
    'bench.webifc': meta.engines.webifc.replace(/ \(.*/, ''),
    'tower.size': tower.size.toFixed(0),
    'tower.products': thousands(tower.products),
    'tower.native': seconds(tower.ifclite_n),
    'tower.wasm': seconds(tower.ifclite_w),
    'tower.webifc': seconds(tower.webifc),
    'tower.native.share': share(tower.ifclite_n),
    'tower.wasm.share': share(tower.ifclite_w),
    'tower.webifc.share': share(tower.webifc),
    'bench.native.faster': count((m) => m.ifclite_n < m.webifc),
    'bench.wasm.slower': count((m) => m.ifclite_w > m.webifc),
    'bench.wasm.level': count((m) => m.ifclite_w === m.webifc),
    'bench.wasm.faster': count((m) => m.ifclite_w < m.webifc),
  };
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

export const facts = (): Record<string, string> => ({
  ...benchFacts(), ...packageFacts(), ...schemaFacts(), ...engineFacts(), ...terraceFacts(),
});
