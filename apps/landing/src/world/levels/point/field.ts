/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reads the lines cut from the real file, and turns one into an entity a visitor can hover. */
import type { IfcFact, LevelContext } from '../../contract.js';

/** Rows of the parser's compact entity index around the hero line, and the source bytes set beside them. */
export interface IndexRows {
  first: number;
  expressIds: number[];
  byteOffsets: number[];
  byteLengths: number[];
  typeIndices: number[];
  typeNames: Record<string, string>;
  textFirst: number;
  text: number[];
}

/** public/world/point/field.json, written by world/point/build.mjs. */
export interface FieldFacts {
  file: string;
  bytes: number;
  records: number;
  hero: number;
  citedBy: number[];
  /** Citations from the point up to IfcProject, relationships included. */
  chain: number[];
  /** Runs of consecutive records in field.txt: index of the first in the file, and how many. */
  runs: Array<[number, number]>;
  index: IndexRows;
  /** Types as EXPRESS spells them, by the name in the file. */
  names: Record<string, string>;
}

export interface Field extends FieldFacts {
  /** One array of whole lines per run. */
  text: string[][];
}

export async function readField({ asset, signal }: LevelContext): Promise<Field> {
  const get = async (path: string): Promise<Response> => {
    const response = await fetch(asset(path), { signal });
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response;
  };
  const [facts, lines] = await Promise.all([
    get('point/field.json').then((r) => r.json() as Promise<FieldFacts>),
    get('point/field.txt').then((r) => r.text()).then((t) => t.split('\n')),
  ]);
  let at = 0;
  const text = facts.runs.map(([, count]) => lines.slice(at, (at += count)));
  return { ...facts, text };
}

export const idOf = (line: string): number => Number(/^#(\d+)/.exec(line)?.[1] ?? 0);

/** Top-level arguments of a STEP record, as written. */
export function argumentsOf(line: string): string[] {
  const body = line.slice(line.indexOf('(') + 1, line.lastIndexOf(')'));
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let from = 0;
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (c === "'") quoted = !quoted;
    if (quoted) continue;
    if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    else if (c === ',' && depth === 0) {
      parts.push(body.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(body.slice(from));
  return parts.map((part) => part.trim());
}

/** The text of a STEP string: doubled quotes, and the three ways it writes other alphabets. */
export function plainText(value: string | undefined): string {
  if (!value?.startsWith("'")) return '';
  return value.slice(1, value.endsWith("'") ? -1 : undefined)
    .replaceAll("''", "'")
    .replace(/\\X2\\((?:[0-9A-F]{4})*)\\X0\\/gi, (_, hex: string) => String.fromCharCode(...(hex.match(/.{4}/g) ?? []).map((h) => Number.parseInt(h, 16))))
    .replace(/\\X4\\((?:[0-9A-F]{8})*)\\X0\\/gi, (_, hex: string) => (hex.match(/.{8}/g) ?? [])
      .map((h) => Number.parseInt(h, 16)).filter((code) => code <= 0x10ffff).map((code) => String.fromCodePoint(code)).join(''))
    .replace(/\\X\\([0-9A-F]{2})/gi, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)))
    .replace(/\\S\\(.)/g, (_, c: string) => String.fromCharCode(c.charCodeAt(0) + 128))
    .replaceAll('\\\\', '\\');
}

/** The record as the file states it. Only rooted entities have a GlobalId and a name. */
export function factOf(line: string, names: Field['names']): IfcFact {
  const type = /=\s*([A-Z0-9_]+)/.exec(line)?.[1] ?? '';
  const args = argumentsOf(line);
  const rooted = /^\s*'[0-9A-Za-z_$]{22}'\s*$/.test(args[0] ?? '');
  return {
    expressId: idOf(line),
    type: names[type] ?? type,
    name: rooted ? plainText(args[2]) : '',
    globalId: rooted ? plainText(args[0]) : '',
    properties: [
      { set: 'STEP', name: 'Record', value: line.length > 160 ? `${line.slice(0, 157)}...` : line },
    ],
  };
}
