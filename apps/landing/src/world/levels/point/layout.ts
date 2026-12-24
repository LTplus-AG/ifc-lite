/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sets the lines in type. The middle column holds the hero line and, behind it, a band for every place in the file
 * that the chain of citations passes through, each set larger than the one before. Small type fills both sides.
 */
import { STOPS } from '../../journey.js';
import { ADVANCE, BALL, BASELINE, DOT_X, EM, Ink, PITCH, SPHERE, surface } from './type.js';
import { MAX_BANDS } from './common.glsl.js';
import { idOf, type Field } from './field.js';

/** Rows of one type size. `front` is the near edge, `v` runs away from the camera. */
interface Band {
  left: number;
  right: number;
  front: number;
  /** Size relative to the hero line. */
  scale: number;
  /** First cell in the grid texture and row count; the last row is the nearest. */
  column: number;
  row: number;
  rows: number;
}

/** A piece of a line: where it is in the grid, and which line it belongs to. */
interface Slug {
  band: Band;
  row: number;
  column: number;
  text: string;
  line: string;
}

export interface Layout {
  columns: number;
  rows: number;
  /** RGBA per character: glyph index, ink, spare, spare. */
  grid: Uint8Array;
  bands: Band[];
  flank: Band;
  slugs: Slug[];
  /** Where on the table a piece of a line in the middle column lies: x of its centre, v at its feet and at its head. */
  find(line: number, token: string): { x: number; foot: number; head: number; scale: number } | null;
}

type Tone = (character: number) => Ink;
interface Piece { text: string; indent: number; line: string; ink: Tone }

const pitchOf = (scale: number): number => PITCH * EM * scale;
const plain: Tone = () => Ink.Plain;
/** `#12` must not match inside `#123`. */
const exactly = (token: string): RegExp => new RegExp(`${token}(?!\\d)`);

const wrap = (line: string, width: number, ink: Tone): Piece[] => {
  const out: Piece[] = [];
  for (let i = 0; i < line.length; i += width) out.push({ text: line.slice(i, i + width), indent: 0, line, ink });
  return out;
};

/** The same, but an id stays in one piece, so that a thread can end on it. */
function wrapIds(line: string, width: number, ink: Tone): Piece[] {
  const out: Piece[] = [];
  for (let i = 0; i < line.length;) {
    const text = line.slice(i, i + width);
    const cut = /\d/.test(line[i + width] ?? '') ? text.search(/#\d*$/) : -1;
    out.push({ text: cut > 0 ? text.slice(0, cut) : text, indent: 0, line, ink });
    i += cut > 0 ? cut : width;
  }
  return out;
}

/** Index of a character in the type case. Letters it lacks stand without their accent, all others as an empty box. */
function glyphOf(character: string): number {
  const code = character.charCodeAt(0);
  if (code >= 32 && code < 127) return code - 32;
  const base = character.normalize('NFD').charCodeAt(0);
  return base >= 32 && base < 127 ? base - 32 : 95;
}

/** On a phone, or when it is long, the hero line breaks where a person would break it. Nothing is added or left out. */
function heroPieces(line: string, narrow: boolean): Piece[] {
  const open = line.indexOf('((');
  const close = line.lastIndexOf('))');
  const tone = (skip: number): Tone => (c) => (skip + c >= open + 2 && skip + c < close ? Ink.Coordinates : Ink.Hero);
  if (!narrow) return [{ text: line, indent: 0, line, ink: tone(0) }];
  const equals = line.indexOf('=') + 1;
  const cuts = [0, equals, open];
  for (let i = line.indexOf(',', open); i >= 0; i = line.indexOf(',', i + 1)) cuts.push(i + 1);
  // Eight characters before the decimal point put the widest row, the type name, in the middle of the frame.
  const indent = Math.max(0, 8 - (line.indexOf('.', open) - open));
  return cuts.map((from, i) => ({
    text: line.slice(from, cuts[i + 1] ?? line.length), indent: i < 2 ? 0 : i === 2 ? indent : indent + 1, line, ink: tone(from),
  }));
}

/** Links of the chain that lie close together in the file share one band. */
function groups(field: Field): number[][] {
  const out: number[][] = [];
  for (let i = 1; i < field.chain.length; i += 1) {
    const last = out.at(-1);
    if (last && Math.abs(field.runs[i][0] - field.runs[last[0]][0]) <= 16) last.push(i);
    else out.push([i]);
  }
  return out;
}

/** Characters in a row of the middle column. */
const WIDE = 68;
/** Growth of the type from band to band. */
const SCALE = { first: 1.12, step: 1.24 };
/** Small type: characters per column, rows per block, how far it reaches. */
const FLANK = { width: 46, gutter: 4, block: 21, front: -0.27, back: 50, columns: 14 };

/** What the camera at rest sees of a place on the table: whether the ball hides it, and x at the left end of the frame. */
const seen = (() => {
  const { distance = 12, elevation = 33, fov = 35 } = STOPS.find(({ id }) => id === 'point') ?? {};
  const tilt = (elevation * Math.PI) / 180;
  const eye = [0, Math.sin(tilt) * distance, Math.cos(tilt) * distance];
  // Half the width of a 16:10 frame, less the ruler along its left side.
  const reach = Math.tan((fov * Math.PI) / 360) * 1.6 * 0.91;
  const leftEnd = (v: number): number => {
    const { y, z } = surface(v);
    return -reach * ((eye[1] - y) * Math.sin(tilt) + (eye[2] - z) * Math.cos(tilt));
  };
  const hidden = (x: number, v: number): boolean => {
    const { y, z } = surface(v);
    const ray = [x - eye[0], y - eye[1], z - eye[2]];
    const ball = BALL.map((at, i) => at - eye[i]);
    const along = ray.reduce((sum, r, i) => sum + r * ball[i], 0) / ray.reduce((sum, r) => sum + r * r, 0);
    return along < 1 && Math.hypot(...ray.map((r, i) => r * along - ball[i])) < SPHERE * 1.04;
  };
  return { hidden, leftEnd };
})();

export function compose(field: Field, narrow: boolean): Layout {
  const width = narrow ? 28 : WIDE;
  const heroLine = field.text[0].find((line) => idOf(line) === field.hero);
  if (!heroLine) throw new Error(`#${field.hero} is not in field.txt`);

  const slugs: Slug[] = [];
  const cells: Array<{ row: number; column: number; piece: Piece }> = [];
  const bands: Band[] = [];
  let row = 0;
  const set = (pieces: Array<Piece | null>, front: number, scale: number, left: number): Band => {
    const longest = Math.max(...pieces.map((piece) => (piece ? piece.indent + piece.text.length : 0)));
    const band: Band = {
      left, right: left + longest * ADVANCE * EM * scale, front, scale, column: 0, row, rows: pieces.length,
    };
    pieces.forEach((piece, i) => {
      if (!piece) return;
      slugs.push({ band, row: row + i, column: piece.indent, text: piece.text, line: piece.line });
      cells.push({ row: row + i, column: piece.indent, piece });
    });
    bands.push(band);
    row += pieces.length;
    return band;
  };
  const back = (band: Band): number => band.front + band.rows * pitchOf(band.scale);

  // The hero line, and behind it the end of what precedes it in the file. What follows it comes with the chain.
  // v = 0 is its row, x the decimal point.
  const own = field.text[0];
  const at = own.indexOf(heroLine);
  const hero = heroPieces(heroLine, narrow || heroLine.length > WIDE);
  const behind = own.slice(Math.max(0, at - 4), at).flatMap((line) => wrap(line, width, plain).slice(0, 2)).slice(-4);
  const dotRow = hero.findIndex(({ text }) => text.includes('.'));
  const dotColumn = hero[dotRow].indent + hero[dotRow].text.indexOf('.');
  const left = DOT_X - (dotColumn + 0.5) * ADVANCE * EM;
  const middle = [...behind, null, ...hero];
  const first = set(middle, -(middle.length - (behind.length + 1 + dotRow) - 0.5) * pitchOf(1), 1, left);

  let front = back(first);
  groups(field).slice(0, MAX_BANDS - 1).forEach((links, i) => {
    const scale = SCALE.first * SCALE.step ** i;
    const lines = field.text[links[0]];
    const rows = links.map((n) => lines.findIndex((line) => idOf(line) === field.chain[n])).filter((n) => n >= 0);
    const part = lines.slice(Math.max(0, Math.min(...rows) - (i ? 1 : 0)), Math.max(...rows) + 2);
    const pieces = part.flatMap((line) => {
      const link = field.chain.indexOf(idOf(line));
      if (link < 0) return wrap(line, width, plain).slice(0, 2);
      // Long lists are folded: the first row, and the rows that name a neighbour in the chain.
      const near = [field.chain[link - 1], field.chain[link + 1]].filter(Boolean).map((id) => exactly(`#${id}`));
      return wrapIds(line, width, () => Ink.Owner).filter(({ text }, n) => n === 0 || near.some((id) => id.test(text)));
    });
    const longest = Math.min(width, Math.max(...pieces.map((piece) => piece.text.length)));
    // The ids the threads end on step aside if the ball would hide them.
    const advance = ADVANCE * EM * scale;
    const start = front + 0.8 * pitchOf(scale);
    const left = -(longest * advance) / 2;
    const ends = pieces.flatMap(({ text, line }, r) => {
      const link = field.chain.indexOf(idOf(line));
      if (link < 0) return [];
      const v = start + (pieces.length - r - 0.5) * pitchOf(scale);
      return [field.chain[link - 1], field.chain[link + 1]].flatMap((id) => {
        const c = id ? text.search(exactly(`#${id}`)) : -1;
        return c < 0 ? [] : [0, 0.5, 1].map((k) => ({ x: left + (c + k * `#${id}`.length) * advance, v }));
      });
    });
    // Their own ids, at the beginning of the lines, must not leave the frame for that.
    const most = Math.min(0, seen.leftEnd(start) - left);
    const steps = Array.from({ length: 81 }, (_, n) => Math.ceil(n / 2) * (n % 2 ? -0.1 : 0.1)).filter((by) => by >= most);
    const aside = steps.find((by) => !ends.some(({ x, v }) => seen.hidden(x + by, v))) ?? 0;
    front = back(set(pieces, start, scale, left + aside));
  });

  // Both sides: columns of consecutive lines from all over the file, set close to the middle column.
  const step = ADVANCE * EM;
  const stride = FLANK.width + FLANK.gutter;
  const across = FLANK.columns * stride;
  const rows = Math.ceil((FLANK.back - FLANK.front) / pitchOf(1));
  const middleColumn = Math.max(width, ...cells.map(({ column, piece }) => column + piece.text.length));
  const flank: Band = {
    left: -(across / 2) * step, right: 0, front: FLANK.front, scale: 1, column: middleColumn, row: 0, rows,
  };
  const fills = field.text.length - field.chain.length;
  for (let c = 0; c < FLANK.columns; c += 1) {
    const side = c % 2 ? 1 : -1;
    const nth = Math.floor(c / 2);
    let run = field.chain.length + ((c * 7) % fills);
    let line = 0;
    let pieces: Piece[] = [];
    for (let r = 0; r < rows; r += 1) {
      const v = flank.front + (rows - 1 - r + 0.5) * pitchOf(1);
      const beside = bands.findLast((band) => v >= band.front - 0.5 * pitchOf(band.scale)) ?? first;
      if (r % FLANK.block === FLANK.block - 1) continue;
      if (!pieces.length) {
        pieces = wrap(field.text[run][line], FLANK.width, plain);
        line += 1;
        if (line >= field.text[run].length) {
          line = 0;
          run = run + 1 >= field.text.length ? field.chain.length : run + 1;
        }
      }
      const room = 1.2 * step + 1.6 * EM * beside.scale;
      const near = side > 0 ? (beside.right + room - flank.left) / step : (beside.left - room - flank.left) / step - FLANK.width;
      const column = Math.round(near) + side * nth * stride;
      const piece = pieces.shift();
      if (!piece || column < 0 || column + FLANK.width > across) continue;
      slugs.push({ band: flank, row: r, column: middleColumn + column, text: piece.text, line: piece.line });
      cells.push({ row: r, column: middleColumn + column, piece });
    }
  }

  const columns = middleColumn + across;
  const total = Math.max(row, rows);
  const grid = new Uint8Array(columns * total * 4);
  for (const { row: r, column, piece } of cells) {
    for (let i = 0; i < piece.text.length; i += 1) {
      const o = (r * columns + column + i) * 4;
      grid[o] = glyphOf(piece.text[i]);
      grid[o + 1] = piece.ink(i) * 64;
    }
  }
  return {
    columns, rows: total, grid, bands, flank, slugs,
    find(id, token) {
      const exact = exactly(token);
      const slug = slugs.find((s) => s.band !== flank && idOf(s.line) === id && exact.test(s.text));
      if (!slug) return null;
      const { band } = slug;
      const c = slug.column + slug.text.search(exact) + token.length / 2;
      const fromFront = band.row + band.rows - 1 - slug.row;
      return {
        x: band.left + c * ADVANCE * EM * band.scale,
        foot: band.front + (fromFront + (BASELINE - 0.06) / PITCH) * pitchOf(band.scale),
        head: band.front + (fromFront + (BASELINE + 0.78) / PITCH) * pitchOf(band.scale),
        scale: band.scale,
      };
    },
  };
}
