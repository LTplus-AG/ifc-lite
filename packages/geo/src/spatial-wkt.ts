/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Explicit CRS identifiers read from WKT1/WKT2 without guessing a CRS. */
export interface WktCrsIdentifiers { horizontalId?: string; verticalId?: string }
export type WktAxisDirection = 'east' | 'west' | 'north' | 'south' | 'up' | 'down';
export interface WktSpatialMetadata extends WktCrsIdentifiers {
  axes?: readonly [WktAxisDirection, WktAxisDirection, WktAxisDirection];
  horizontalUnitToMetres?: number;
  verticalUnitToMetres?: number;
}
interface WktNode { name: string; body: string; open: '[' | '('; close: ']' | ')' }

/** Advance past a double-quoted WKT string (handling `""` escaped quotes), or -1 if unterminated. */
function skipQuoted(text: string, start: number): number {
  let cursor = start + 1;
  while (cursor < text.length) {
    if (text[cursor] === '"') {
      if (text[cursor + 1] === '"') {
        cursor += 2;
        continue;
      }
      return cursor + 1;
    }
    cursor += 1;
  }
  return -1;
}

/** Balanced lexical nodes (`[...]` or WKT1 `(...)`); metadata is read only from direct owned children. */
function nodes(text: string): WktNode[] {
  const result: WktNode[] = [];
  let index = 0;
  while (index < text.length) {
    const ch = text[index]!;
    if (ch === '"') {
      const after = skipQuoted(text, index);
      if (after < 0) break;
      index = after;
      continue;
    }
    if (!/[A-Za-z_]/.test(ch)) {
      index += 1;
      continue;
    }
    const identStart = index;
    index += 1;
    while (index < text.length && /[A-Za-z_0-9]/.test(text[index]!)) index += 1;
    const name = text.slice(identStart, index);
    let cursor = index;
    while (cursor < text.length && /\s/.test(text[cursor]!)) cursor += 1;
    const open = text[cursor];
    if (open !== '[' && open !== '(') continue;
    const close = open === '[' ? ']' : ')';
    const bodyStart = cursor + 1;
    const stack: Array<']' | ')'> = [close];
    cursor = bodyStart;
    let balanced = true;
    while (cursor < text.length && stack.length > 0) {
      const c = text[cursor]!;
      if (c === '"') {
        const after = skipQuoted(text, cursor);
        if (after < 0) { balanced = false; break; }
        cursor = after;
      } else if (c === '[') {
        stack.push(']');
        cursor += 1;
      } else if (c === '(') {
        stack.push(')');
        cursor += 1;
      } else if (c === ']' || c === ')') {
        if (stack[stack.length - 1] !== c) { balanced = false; break; }
        stack.pop();
        cursor += 1;
      } else {
        cursor += 1;
      }
    }
    if (!balanced || stack.length !== 0) break;
    result.push({ name: name.toUpperCase(), body: text.slice(bodyStart, cursor - 1), open, close });
    index = cursor;
  }
  return result;
}
function direct(body: string, names: readonly string[]): WktNode | undefined {
  const allowed = new Set(names);
  return nodes(body).find((node) => allowed.has(node.name));
}
function root(wkt: string): WktNode | undefined { return nodes(wkt)[0]; }
function epsg(node: WktNode | undefined): string | undefined {
  const owned = node && direct(node.body, ['ID', 'AUTHORITY']);
  const code = owned?.body.match(/^\s*["']EPSG["']\s*,\s*["']?(\d+)/i)?.[1];
  return code ? `EPSG:${code}` : undefined;
}
const WKT_AXIS_DIRECTIONS: Readonly<Record<string, WktAxisDirection>> = {
  east: 'east',
  west: 'west',
  north: 'north',
  south: 'south',
  up: 'up',
  down: 'down',
};

function toWktAxisDirection(value: string | undefined): WktAxisDirection | undefined {
  return value !== undefined && Object.hasOwn(WKT_AXIS_DIRECTIONS, value) ? WKT_AXIS_DIRECTIONS[value] : undefined;
}

/**
 * Extract the WKT1/WKT2 axis direction keyword (2nd argument of `AXIS[name, direction, ...]`),
 * skipping a quoted axis name (including embedded commas and `""` escaped quotes) or an unquoted token.
 * Meridian/bearing-qualified axes (e.g. polar `south, MERIDIAN[90]`) are not plain cardinal directions.
 */
function parseAxisDirection(body: string): string | undefined {
  let cursor = 0;
  while (cursor < body.length && /\s/.test(body[cursor] ?? '')) cursor += 1;
  if (cursor >= body.length) return undefined;
  if (body[cursor] === '"') {
    cursor += 1;
    let closed = false;
    while (cursor < body.length) {
      if (body[cursor] === '"') {
        if (body[cursor + 1] === '"') {
          cursor += 2;
          continue;
        }
        cursor += 1;
        closed = true;
        break;
      }
      cursor += 1;
    }
    if (!closed) return undefined;
  } else {
    while (cursor < body.length && body[cursor] !== ',') cursor += 1;
  }
  while (cursor < body.length && /\s/.test(body[cursor] ?? '')) cursor += 1;
  if (body[cursor] !== ',') return undefined;
  cursor += 1;
  const rest = body.slice(cursor);
  const match = /^\s*([A-Za-z_][A-Za-z_0-9]*)(?=\s*(?:,|$))/.exec(rest);
  if (!match) return undefined;
  const trailing = rest.slice(match[0].length);
  if (direct(trailing, ['MERIDIAN', 'BEARING'])) return undefined;
  return match[1]?.toLowerCase();
}

function axisNodes(node: WktNode | undefined): WktNode[] {
  return node ? nodes(node.body).filter((child) => child.name === 'AXIS') : [];
}

const HORIZONTAL_CRS_NAMES: readonly string[] = [
  'PROJCRS', 'PROJECTEDCRS', 'PROJCS',
  'GEOGCRS', 'GEOGRAPHICCRS', 'GEOGCS',
  'GEODCRS', 'GEODETICCRS',
];
const VERTICAL_CRS_NAMES: readonly string[] = ['VERTCRS', 'VERTICALCRS', 'VERT_CS'];
const COMPOUND_CRS_NAMES: readonly string[] = ['COMPOUNDCRS', 'COMPD_CS'];
const GEOGRAPHIC_CRS_NAMES: readonly string[] = [
  'GEOGCS', 'GEOGCRS', 'GEOGRAPHICCRS', 'GEODCRS', 'GEODETICCRS',
];
const BASE_GEOG_CRS_NAMES: readonly string[] = [
  'GEOGCS', 'BASEGEOGCRS', 'BASEGEODCRS',
  'GEOGCRS', 'GEOGRAPHICCRS', 'GEODCRS', 'GEODETICCRS',
];
const DATUM_NAMES: readonly string[] = ['DATUM', 'GEODETICDATUM', 'TRF'];
const BOUND_UNWRAP_TARGETS: readonly string[] = [
  'BOUNDCRS',
  ...HORIZONTAL_CRS_NAMES,
  ...VERTICAL_CRS_NAMES,
  ...COMPOUND_CRS_NAMES,
];
const MAX_BOUND_UNWRAP_DEPTH = 4;

/** Unwrap `BOUNDCRS[SOURCECRS[inner], ...]` up to a bounded depth. */
function unwrapBoundSource(node: WktNode): WktNode {
  let current = node;
  for (let depth = 0; depth < MAX_BOUND_UNWRAP_DEPTH && current.name === 'BOUNDCRS'; depth += 1) {
    const source = direct(current.body, ['SOURCECRS']);
    const inner = source && direct(source.body, BOUND_UNWRAP_TARGETS);
    if (!inner) break;
    current = inner;
  }
  return current;
}

function extractCrsNodes(wkt: string): { horizontal?: WktNode; vertical?: WktNode } {
  const document = root(wkt);
  if (!document) return {};
  const unwrappedRoot = unwrapBoundSource(document);
  const compound = COMPOUND_CRS_NAMES.includes(unwrappedRoot.name) ? unwrappedRoot : undefined;
  const scope = compound?.body ?? wkt;
  // E57 coordinateMetadata commonly stores adjacent top-level PROJCRS and
  // VERTCRS nodes rather than wrapping them in COMPOUNDCRS.
  let horizontal: WktNode | undefined;
  let vertical: WktNode | undefined;
  for (const child of nodes(scope)) {
    const candidate = unwrapBoundSource(child);
    if (!horizontal && HORIZONTAL_CRS_NAMES.includes(candidate.name)) {
      horizontal = candidate;
    } else if (!vertical && VERTICAL_CRS_NAMES.includes(candidate.name)) {
      vertical = candidate;
    }
    if (horizontal && vertical) break;
  }
  return { horizontal, vertical };
}

/**
 * Package-internal: extract an owned `TOWGS84[...]` or `TOWGS84(...)` node's
 * 3- or 7-parameter numeric tuple from the horizontal CRS (never from quoted text).
 */
export function extractWktTowgs84(wkt: string): string | undefined {
  const { horizontal } = extractCrsNodes(wkt);
  if (!horizontal) return undefined;
  const baseGeog = direct(horizontal.body, BASE_GEOG_CRS_NAMES);
  const datum = direct((baseGeog ?? horizontal).body, DATUM_NAMES);
  const towgs84 = (datum && direct(datum.body, ['TOWGS84']))
    ?? (baseGeog && direct(baseGeog.body, ['TOWGS84']))
    ?? direct(horizontal.body, ['TOWGS84']);
  if (!towgs84) return undefined;
  const parts = towgs84.body.split(',').map((value) => value.trim());
  if (parts.length !== 3 && parts.length !== 7) return undefined;
  const numbers = parts.map((part) => (part.length > 0 ? Number(part) : Number.NaN));
  return numbers.every(Number.isFinite) ? numbers.join(',') : undefined;
}

function axes(node: WktNode | undefined): WktAxisDirection[] {
  return axisNodes(node)
    .map((child) => toWktAxisDirection(parseAxisDirection(child.body)))
    .filter((value): value is WktAxisDirection => value !== undefined);
}

/** Package-internal validated axis order for operation frames. */
export type WktOperationAxes =
  | { kind: 'valid'; axisOrder: 'east-north' | 'north-east' }
  | { kind: 'unsupported' };

/**
 * Package-internal check: validate declared horizontal and vertical `AXIS`
 * children independently so partial compound declarations (horizontal `AXIS`
 * without vertical `AXIS`, or vertical `AXIS` without horizontal `AXIS`) are
 * never silently dropped or degraded to `east-north`.
 */
export function resolveWktOperationAxes(wkt: string): WktOperationAxes {
  const { horizontal, vertical } = extractCrsNodes(wkt);
  let axisOrder: 'east-north' | 'north-east' = 'east-north';
  const horizontalAxisNodes = axisNodes(horizontal);
  if (horizontalAxisNodes.length > 0) {
    const parsed = horizontalAxisNodes.map((child) => toWktAxisDirection(parseAxisDirection(child.body)));
    if (parsed.some((dir) => dir === undefined)) return { kind: 'unsupported' };
    const horizontalDirs = parsed.filter((dir): dir is WktAxisDirection => dir !== undefined && dir !== 'up' && dir !== 'down');
    const verticalInHorizontal = parsed.filter((dir) => dir === 'up' || dir === 'down');
    const pair = horizontalDirs.join(',');
    if (pair !== 'east,north' && pair !== 'north,east') return { kind: 'unsupported' };
    if (verticalInHorizontal.length > 1 || verticalInHorizontal.some((dir) => dir !== 'up')) {
      return { kind: 'unsupported' };
    }
    axisOrder = pair === 'north,east' ? 'north-east' : 'east-north';
  }
  const verticalAxisNodes = axisNodes(vertical);
  if (verticalAxisNodes.length > 0) {
    const parsed = verticalAxisNodes.map((child) => toWktAxisDirection(parseAxisDirection(child.body)));
    if (verticalAxisNodes.length !== 1 || parsed[0] !== 'up') return { kind: 'unsupported' };
  }
  return { kind: 'valid', axisOrder };
}
function unitFactor(node: WktNode | undefined): number | undefined {
  const number = Number(node && /,\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)/i.exec(node.body)?.[1]);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

/**
 * WKT2 allows LENGTHUNIT to belong to each AXIS rather than to the CRS. Keep
 * every owned candidate: picking the first silently turns a conflicting CRS
 * declaration into metres (or whichever axis happened to be first).
 */
function unit(node: WktNode | undefined): number | undefined {
  if (!node) return undefined;
  // WKT1 GEOGCS owns an angular UNIT. It must never be interpreted as a
  // metres-per-coordinate factor for a point cloud.
  const names = GEOGRAPHIC_CRS_NAMES.includes(node.name)
    ? ['LENGTHUNIT']
    : ['LENGTHUNIT', 'UNIT'];
  const candidates = [
    ...nodes(node.body)
      .filter((child) => names.includes(child.name))
      .map(unitFactor),
    ...nodes(node.body)
      .filter((child) => child.name === 'AXIS')
      .flatMap((axis) => nodes(axis.body)
        .filter((child) => names.includes(child.name))
        .map(unitFactor)),
  ];
  if (candidates.length === 0 || candidates.some((value) => value === undefined)) return undefined;
  const first = candidates[0]!;
  return candidates.every((value) => value === first) ? first : undefined;
}

export function extractWktSpatialMetadata(wkt: string): WktSpatialMetadata {
  const { horizontal, vertical } = extractCrsNodes(wkt);
  if (!horizontal && !vertical) return {};
  const horizontalAxes = axes(horizontal).filter((value) => value !== 'up' && value !== 'down');
  // LAS has a third Z ordinate; when WKT describes only its horizontal CRS,
  // retain its documented positive-height convention rather than borrowing a
  // nested GEOGCS axis. A declared VERTCRS still owns the direction.
  const verticalAxis = axes(vertical ?? horizontal).find((value) => value === 'up' || value === 'down')
    ?? (!vertical ? 'up' : undefined);
  const frame = horizontalAxes.length === 2 && new Set(horizontalAxes).size === 2 && verticalAxis
    ? [horizontalAxes[0], horizontalAxes[1], verticalAxis] as const : undefined;
  const horizontalId = epsg(horizontal), verticalId = epsg(vertical);
  const horizontalUnitToMetres = unit(horizontal), verticalUnitToMetres = unit(vertical);
  return {
    ...(horizontalId ? { horizontalId } : {}), ...(verticalId ? { verticalId } : {}),
    ...(frame ? { axes: frame } : {}), ...(horizontalUnitToMetres ? { horizontalUnitToMetres } : {}),
    ...(verticalUnitToMetres ? { verticalUnitToMetres } : {}),
  };
}
export function extractWktCrsIdentifiers(wkt: string): WktCrsIdentifiers {
  const { horizontalId, verticalId } = extractWktSpatialMetadata(wkt);
  return { ...(horizontalId ? { horizontalId } : {}), ...(verticalId ? { verticalId } : {}) };
}

/**
 * The horizontal CRS a WKT describes, as WKT text: a COMPOUNDCRS/COMPD_CS's
 * BOUNDCRS/PROJCRS/GEOGCRS child (or an adjacent top-level one), else the root itself.
 * Lets a projection library that reads only single CRSs take a compound one.
 */
export function extractWktHorizontalCrs(wkt: string): string | undefined {
  const document = root(wkt);
  if (!document) return undefined;
  const compound = COMPOUND_CRS_NAMES.includes(document.name) ? document : undefined;
  // A BOUNDCRS wrapping a horizontal CRS is kept whole: its ABRIDGEDTRANSFORMATION is the datum shift.
  const horizontal = nodes(compound?.body ?? wkt).find((child) =>
    HORIZONTAL_CRS_NAMES.includes(unwrapBoundSource(child).name));
  return horizontal ? `${horizontal.name}${horizontal.open}${horizontal.body}${horizontal.close}` : undefined;
}

/** WKT2 extent `BBOX[south, west, north, east]` (degrees), owned by the root CRS or its USAGE. */
export interface WktBoundingBox { south: number; west: number; north: number; east: number }
export function extractWktBoundingBox(wkt: string): WktBoundingBox | undefined {
  const document = root(wkt);
  if (!document) return undefined;
  const owner = direct(document.body, ['USAGE'])?.body ?? document.body;
  const box = direct(owner, ['BBOX']);
  const values = box?.body.split(',').map((value) => Number(value.trim()));
  if (!values || values.length !== 4 || !values.every(Number.isFinite)) return undefined;
  const [south, west, north, east] = values;
  return south <= north ? { south, west, north, east } : undefined;
}
