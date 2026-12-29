/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15251: an opening is as deep as the wall where it goes, not as the box around the whole wall. */
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { hostSection, SECTION_REFUSAL, wallSectionAcross, type PlanRing } from './wall-section.js';
import { addHostedElementInStore } from './hosted-element.js';
import { editHostedElementInStore } from './hosted-element-edit.js';
import { placedBodyExtent, resolveHostAnchor } from './resolve-host.js';

type P = [number, number];
const box = (x0: number, y0: number, x1: number, y1: number): P[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const scaled = (rings: readonly PlanRing[], k: number): P[][] => rings.map((ring) => ring.map(([x, y]) => [x * k, y * k]));
const arc = (y0: number): P[] => Array.from({ length: 21 }, (_, i) => [i / 2, y0 + 1.2 * Math.sin((Math.PI * i) / 20)]);

const half = (r: number): P[] => Array.from({ length: 61 }, (_, i) => [-r * Math.cos((Math.PI * i) / 60), r * Math.sin((Math.PI * i) / 60)]);

/** Walls 10 m long and 0.2 m thick, y 0 to 0.2, unless their name says otherwise. */
const PLAIN = box(0, 0, 10, 0.2);
const L: P[] = [[0, 0], [10, 0], [10, 0.2], [0.2, 0.2], [0.2, 2], [0, 2]];
const L_OTHER_SIDE: P[] = [[0, -2], [0.2, -2], [0.2, 0], [10, 0], [10, 0.2], [0, 0.2]];
const T: P[] = [[0, 0], [10, 0], [10, 0.2], [6.2, 0.2], [6.2, 2], [6, 2], [6, 0.2], [0, 0.2]];
const C: P[] = [[0, 0], [10, 0], [10, 0.2], [0.2, 0.2], [0.2, 2], [8, 2], [8, 2.2], [0, 2.2]];
const STEP: P[] = [[0, 0], [10, 0], [10, 0.4], [6, 0.4], [6, 0.2], [0, 0.2]];
const MITRED: P[] = [[0, 0], [10, 0], [9.8, 0.2], [0.2, 0.2]];
const CURVED: P[] = [...arc(0), ...arc(0.2).reverse()];
const ACUTE: P[] = [[0, 0], [1.5, 0], [0.8, 0.2], [0.7, 0.2]];
const DEEP_LAYERS = [box(0, 0, 10, 0.115), box(0.115, 0.115, 10, 0.275), box(0.275, 0.275, 10, 0.475)];
/** 0.1 m apart at one end and 0.9 m at the other, on average as far as layers may be. */
const APART: P[][] = [box(0, 0, 10, 0.1), [[0, 0.2], [10, 1], [10, 1.1], [0, 0.3]]];
/** One solid of 0.4 m with a slit in it from the right, 1.9 mm wide at the end and on average less than a step. */
const SLIT: P[][] = [[[0, 0], [10, 0], [10, 0.2], [0.1, 0.2], [10, 0.2019], [10, 0.4], [0, 0.4]]];
const TWO_MITRES: P[] = [[0, 0], [1, 0], [0.55, 0.45], [0.45, 0.45]];
const CAVITY = [box(0, 0, 10, 0.12), box(0.2, 0.27, 10, 0.45)];
const ARMS: P[] = [[0, 0], [10, 0], [10, 0.2], [0.2, 0.2], [0.2, 0.4], [9, 0.4], [9, 0.6], [0, 0.6]];
const CROSSING: P[][] = [[[0, 0], [10, 0.4], [10, 0.5], [0, 0.1]], [[0, 0.4], [10, 0], [10, 0.1], [0, 0.5]], box(0, 0.9, 10, 1)];
const PILASTER = [box(0, 0, 2.8, 0.5), box(0.95, 0.5, 1.85, 1.3)];
const LAYERS = [box(0, 0, 10, 0.1), box(0, 0.15, 10, 0.3)];

describe('wallSectionAcross (#15251)', () => {
  const cases: [name: string, rings: P[][], from: number, to: number, expected: unknown][] = [
    ['a plain wall', [PLAIN], 2, 3, [0, 0.2]],
    ['a plain wall, over its end', [PLAIN], -0.5, 0.5, [0, 0.2]],
    ['a mitred wall, clear of the mitre', [MITRED], 2, 3, [0, 0.2]],
    ['a mitred wall, at the mitre', [MITRED], 0, 1, [0, 0.2]],
    ['a layered wall with a cavity', LAYERS, 2, 3, [0, 0.3]],
    ['a layered wall whose layers end one after another, at the end', [box(0, 0, 10, 0.1), box(0.2, 0.1, 10, 0.3)], 0, 1, [0, 0.3]],
    ['an L, clear of the leg', [L], 2, 3, [0, 0.2]],
    ['an L with the leg to the other side', [L_OTHER_SIDE], 2, 3, [0, 0.2]],
    ['an L, up to the leg exactly', [L], 0.2, 1.1, [0, 0.2]],
    ['an L, partly on the leg', [L], 0.1, 1, 'uneven'],
    ['an L, a window narrower than the leg, on it', [L], 0.05, 0.15, 'uneven'],
    ['a T, clear of the leg', [T], 2, 3, [0, 0.2]],
    ['a T, across the leg', [T], 5.5, 6.5, 'uneven'],
    ['a T, a window narrower than the leg, on it', [T], 6.05, 6.15, 'uneven'],
    ['a C, with the second leg in line', [C], 3, 4, 'split'],
    ['a C, beyond the second leg', [C], 8.5, 9.5, [0, 0.2]],
    ['a stepped wall, on the thin part', [STEP], 2, 3, [0, 0.2]],
    ['a stepped wall, on the thick part', [STEP], 7, 8, [0, 0.4]],
    ['a stepped wall, across the step', [STEP], 5.5, 6.5, 'uneven'],
    // Mitred ends that take up most of a short wall.
    ['a short wall mitred at both ends', [[[0, 0], [0.6, 0], [0.4, 0.2], [0.2, 0.2]]], 0.1, 0.5, [0, 0.2]],
    ['a short thick wall mitred at both ends', [[[0, 0], [1, 0], [0.65, 0.35], [0.35, 0.35]]], 0.375, 0.625, [0, 0.35]],
    ['a short wall mitred at one end', [[[0, 0], [0.55, 0], [0.55, 0.3], [0.3, 0.3]]], 0.1, 0.5, [0, 0.3]],
    ['an acutely mitred wall', [[[0, 0], [1.5, 0], [0.8, 0.2], [0.7, 0.2]]], 0.3, 1.2, [0, 0.2]],
    // Corners and steps without a jump at one point of the length.
    ['a 135 degree corner', [[[0, 2], [2, 0], [10, 0], [10, 0.2], [2.08284, 0.2], [0.14142, 2.14142]]], 1.5, 2.5, 'uneven'],
    ['a 135 degree corner, clear of it', [[[0, 2], [2, 0], [10, 0], [10, 0.2], [2.08284, 0.2], [0.14142, 2.14142]]], 3, 4, [0, 0.2]],
    ['a leg at 45 degrees', [[[0, 2], [2, 0], [10, 0], [10, 0.2], [2.08284, 0.2], [0.14142, 2.14142]]], 0.5, 1.4, 'uneven'],
    ['the steep side of a half circle', [[...half(5), ...half(5.2).reverse()]], -4.5, -3.6, 'uneven'],
    ['a step, after 6 m that widen by 2 mm', [[[0, 0], [10, 0], [10, 0.4], [6, 0.4], [6, 0.202], [0, 0.2]]], 5.5, 6.5, 'uneven'],
    ['two offset solids, the first widening by 2 mm', [[[0, 0], [5, 0], [5, 0.202], [0, 0.2]], box(5.001, 0.5, 10, 0.7)], 4.5, 5.5, 'uneven'],
    ['a mitre that ends at a step', [[[0, 0], [10, 0], [10, 0.6], [0.2, 0.6], [0.2, 0.2]]], 0.05, 0.95, 'uneven'],
    ['a C whose second leg has a point every 4 mm', [[[0, 0], [10, 0], [10, 0.2], [0.2, 0.2], [0.2, 1.2], [8, 1.2], [8, 1.4], ...Array.from({ length: 751 }, (_, i): P => [5 - i * 0.004, 1.4]), [0, 1.4]]], 2.5, 3.4, 'split'],
    ['a leg at 45 degrees with a point in line near the end', [[[0, 0], [10, 0], [10, 3.2], [3, 3.2], [0.25, 0.45], [0, 0.2]]], 1.5, 2.5, 'uneven'],
    ['steps at the end that add more than layers', [[[0, 0], [10, 0], [10, 0.7], [0.4, 0.7], [0.4, 0.45], [0.2, 0.45], [0.2, 0.2], [0, 0.2]]], 0, 1, 'uneven'],
    ['an outer face that flares in a quarter circle', [[[0, 0], [6, 0], [6, 3.2], ...Array.from({ length: 51 }, (_, i): P => [3 * Math.cos((Math.PI * i) / 100), 0.2 + 3 * Math.sin((Math.PI * (50 - i)) / 100 - Math.PI / 2) + 3]).map(([x, y]): P => [x, y])]], 2, 2.9, 'uneven'],
    ['a thick mitred wall with a point at its tip', [[[0, 0], [0.0005, 0], [10, 0], [10, 0.35], [0.35, 0.35]]], 0.2, 1.1, [0, 0.35]],
    ['a thick mitred wall with a membrane', [[[0, 0], [10, 0], [10, 0.0008], [0.0008, 0.0008]], [[0.0008, 0.0008], [10, 0.0008], [10, 0.3608], [0.3608, 0.3608]]], 0.1, 1, [0, 0.3608]],
    ['a wall that gets thicker on both sides', [[[0, 0], [0.2, 0], [0.2, -0.25], [10, -0.25], [10, 0.45], [0.2, 0.45], [0.2, 0.2], [0, 0.2]]], 0.1, 1, 'uneven'],
    ['a mitred wall of two layers and a cavity', [[[0, 0], [10, 0], [9.9, 0.1], [0.1, 0.1]], [[0.25, 0.25], [9.75, 0.25], [9.45, 0.55], [0.55, 0.55]]], 0.05, 0.95, [0, 0.55]],
    ['a chamfered step', [[[0, 0], [10, 0], [10, 0.4], [6.01, 0.4], [6, 0.2], [0, 0.2]]], 5.6, 6.6, 'uneven'],
    // Solids one after another, with a seam between them.
    ['two offset solids in a row', [box(0, 0, 5, 0.2), box(5.00001, 0.5, 10, 0.7)], 4.5, 5.5, 'uneven'],
    ['two solids in a row, one thicker', [box(0, 0, 6, 0.2), box(6.00001, 0, 10, 0.4)], 5.7, 6.7, 'uneven'],
    ['two solids in a row, alike', [box(0, 0, 5, 0.2), box(5.01, 0, 10, 0.2)], 4.5, 5.5, [0, 0.2]],
    // A point of the outline at the opening's middle, and next to its edge.
    ['a point in line at the middle', [[[0, 0], [8, 0], [10, 0], [10, 0.4], [6, 0.4], [6, 0.2], [0, 0.2]]], 7.55, 8.45, [0, 0.4]],
    ['a seam at the middle', [box(0, 0, 10, 0.2), box(6, 0.2, 8, 0.4), box(8, 0.2, 10, 0.4)], 7.55, 8.45, [0, 0.4]],
    ['a leg that ends a hair beside a narrow opening', [[[0, 0], [10, 0], [10, 0.2], [0.2000008, 0.2], [0.2000008, 2], [0, 2]]], 0.2, 0.7, [0, 0.2]],
    // Layers that end one after another, wherever the middle lies.
    ['a narrow opening over the end of a layer', [box(0, 0, 10, 0.1), box(0.2, 0.1, 10, 0.3)], 0, 0.3, [0, 0.3]],
    ['three layers that end one after another', [box(0, 0, 10, 0.1), box(0.2, 0.1, 9.8, 0.25), box(0.35, 0.25, 9.65, 0.3)], 0.1, 1, [0, 0.3]],
    ['the same at the other end', [box(0, 0, 10, 0.1), box(0.2, 0.1, 9.8, 0.25), box(0.35, 0.25, 9.65, 0.3)], 9, 9.9, [0, 0.3]],
    ['a short L, whose leg is no layer', [[[0, 0], [0.7, 0], [0.7, 0.2], [0.2, 0.2], [0.2, 2], [0, 2]]], 0.15, 0.65, 'uneven'],
    ['a rebated end that overhangs by 2 mm', [[[7, 0], [7, 0.124], [0.068, 0.124], [0.07, 0.064], [0, 0.063], [0.002, 0]]], 0, 0.9, [0, 0.124]],
    ['a double wall with a wide cavity', [box(0, 0, 10, 0.12), box(0, 0.47, 10, 0.62)], 2, 3, [0, 0.62]],
    // An opening that ends before the wall has its full thickness: it still goes through all of the wall.
    ['an acutely mitred wall, an opening within the mitre', [ACUTE], 0.05, 0.45, [0, 0.2]],
    ['the same at the other end', [ACUTE.map(([x, y]): P => [0 - x, y])], -0.45, -0.05, [0, 0.2]],
    ['a mitre that ends at a step, an opening within the mitre', [[[0, 0], [10, 0], [10, 0.6], [0.2, 0.6], [0.2, 0.2]]], 0.02, 0.18, [0, 0.2]],
    ['layers that end one after another, an opening before the second', [box(0, 0, 10, 0.1), box(0.4, 0.1, 10, 0.3)], 0.05, 0.35, [0, 0.3]],
    ['the same at the other end of the wall', [box(0, 0, 10, 0.1), box(0, 0.1, 9.6, 0.3)], 9.65, 9.95, [0, 0.3]],
    ['three layers, an opening before the second', [box(0, 0, 10, 0.1), box(0.3, 0.1, 10, 0.2), box(0.45, 0.2, 10, 0.3)], 0.02, 0.28, [0, 0.3]],
    ['a pillar on a thickening near the end, an opening before both', [box(0, 0, 10, 0.2), box(0.4, 0.2, 0.7, 0.4), box(0.45, 0.4, 0.7, 2)], 0.05, 0.25, [0, 0.2]],
    ['a long mitre into a thinner wall, an opening within the mitre', [[[0, 0], [10, 0], [10, 0.17], [1.33, 0.17], [1.32, 0.44], [1.27, 0.44]]], 0.3, 0.9, [0, 0.311811]],
    ['later layers that add more than 0.3 m, across where they begin', DEEP_LAYERS, 0.2, 1.2, [0, 0.475]],
    ['later layers that add more than 0.3 m, clear of where they begin', DEEP_LAYERS, 0.28, 1.2, [0, 0.475]],
    ['a wall that is a wedge from end to end', [[[0, 0], [10, 0], [10, 0.4]]], 2, 3, [0, 0.12]],
    // Two parts that move apart: together where they are close, two walls where they are not.
    ['parts that move apart, where they are far apart', APART, 9, 9.9, 'split'],
    ['parts that move apart, where they are close', APART, 1, 1.9, [0, 0.452]],
    ['parts that move apart, where they come too far apart', APART, 4.5, 5.5, 'split'],
    ['parts that come together, where they are far apart', APART.map((ring) => ring.map(([x, y]): P => [10 - x, y])), 0.1, 1, 'split'],
    ['a slit that opens slowly, where it is open', SLIT, 7, 8, 'split'],
    ['a slit that opens slowly, where it is closed', SLIT, 1, 2, [0, 0.4]],
    // A short wall with two mitred ends, and a cavity wall whose second leaf starts later: as deep as anywhere.
    ['two mitred ends that leave 0.1 m between them, on the flat part', [TWO_MITRES], 0.46, 0.54, [0, 0.45]],
    ['two mitred ends that leave 0.1 m between them, over both', [TWO_MITRES], 0.1, 0.9, [0, 0.45]],
    ['a cavity wall, where its second leaf begins', CAVITY, 0.05, 0.95, [0, 0.45]],
    ['a cavity wall, before its second leaf', CAVITY, 0.02, 0.18, [0, 0.45]],
    ['a cavity wall with a pilaster, where its second leaf begins', [...CAVITY, box(6, 0.45, 6.4, 0.8)], 0.05, 0.95, [0, 0.45]],
    ['a cavity wall with a pilaster, across the pilaster', [...CAVITY, box(6, 0.45, 6.4, 0.8)], 5.8, 6.6, 'uneven'],
    // Solids of a wall that is no ordinary one, although each of them is plain.
    ['a short L of two solids, on the leg', [box(0, 0, 0.7, 0.2), box(0, 0.2, 0.2, 2)], 0.15, 0.65, 'uneven'],
    ['a stepped wall of two solids, short, on the thin part', [box(0, 0, 3, 0.2), box(1.4, 0.2, 3, 1.6)], 0.2, 1.1, [0, 0.2]],
    ['a thick layered wall whose last layer ends 4 m before it, beyond that layer', [box(0, 0, 8, 0.4), box(0, 0.4, 8, 2.4), box(0, 2.4, 4, 2.6)], 5, 6, [0, 2.4]],
    ['an L with a 5 mm notch, across the notch', [[[0, 0], [5, 0], [5, 0.005], [5.1, 0.005], [5.1, 0], [10, 0], [10, 0.2], [0.2, 0.2], [0.2, 2], [0, 2]]], 4.6, 5.5, [0, 0.2]],
    ['an L whose face climbs in steps of 5 mm', [[[0, 0], [10, 0], ...Array.from({ length: 20 }, (_, i): P[] => [[6 - i * 0.05, 0.3 - i * 0.005], [5.95 - i * 0.05, 0.3 - i * 0.005]]).flat(), [0.2, 0.2], [0.2, 2], [0, 2]]], 5, 5.9, 'uneven'],
    // A leaf or layer with square ends that starts late is a step, however far across the wall it lies.
    ['a second leaf that starts 1.15 m later, before it', [box(0, 0, 10, 0.115), box(1.15, 0.595, 10, 0.7)], 0.1, 1, [0, 0.115]],
    ['the same at the other end of the wall', [box(0, 0, 10, 0.115), box(0, 0.595, 8.85, 0.7)], 9, 9.9, [0, 0.115]],
    ['a layer that starts 1.3 m later on a thick wall, before it', [box(0, 0, 3, 0.65), box(1.3, 0.65, 3, 0.9)], 0.1, 1.1, [0, 0.65]],
    ['a layer that starts 1.4 m later on a thicker wall, before it', [box(0, 0, 10, 0.7), box(1.4, 0.7, 10, 1.4)], 0.1, 1.3, [0, 0.7]],
    ['a second leaf that ends twice as early as it lies across, over its end', [box(0, 0, 3.696, 0.079), box(0, 0.461, 2.774, 0.59)], 2.477, 3.277, 'uneven'],
    // Solids and steps that must not pass for a part of an ordinary wall.
    ['two leaves on a common mitre of three to one, where the second begins', [[[0, 0], [5, 0], [5, 0.1], [0.3, 0.1]], [[1.2, 0.4], [5, 0.4], [5, 0.5], [1.5, 0.5]]], 0.9, 1.8, [0, 0.5]],
    ['a pilaster in the middle of a short wall, beside it', PILASTER, 0.05, 0.9, [0, 0.5]],
    ['a pilaster in the middle of a short wall, across its edge', PILASTER, 0.6, 1.4, 'uneven'],
    ['a pilaster near both ends of a wall, beside it', [box(0, 0, 2, 0.5), box(0.45, 0.5, 1.55, 1.3)], 0.05, 0.4, [0, 0.5]],
    ['a buttress with slanted sides, beside it', [box(0, 0, 3, 0.4), [[0.7, 0.4], [2.3, 0.4], [1.9, 0.8], [1.1, 0.8]]], 0.05, 0.65, [0, 0.4]],
    ['a second leaf with a long slant that the first has not', [[[0, 0], [5.4, 0], [5, 0.4], [0, 0.4]], [[0, 0.8], [3.9, 0.8], [3.6, 0.9], [0, 0.9]]], 4.1, 4.9, [0, 0.4]],
    ['a second leaf that starts later than a chamfer on the first would have it', [[[0, 0], [4.8, 0], [4.8, 0.012], [0.034, 0.012]], [[1.26, 0.446], [4.8, 0.446], [4.8, 0.458], [1.272, 0.458]]], 0.3, 1.1, [0, 0.012]],
    ['a step of 22 cm in a slanted end', [[[0, 0], [5, 0], [5, 0.5], [1, 0.5], [0.3, 0.45], [0.3, 0.23], [0, 0.1]]], 0.16, 0.9, 'uneven'],
    ['three leaves, where the one in the middle is still missing', [box(0, 0, 4, 0.1), box(0.55, 0.3, 4, 0.4), box(0, 0.7, 4, 0.8)], 0.05, 0.45, 'split'],
    ['the same with the one in the middle a little earlier', [box(0, 0, 4, 0.1), box(0.45, 0.3, 4, 0.4), box(0, 0.7, 4, 0.8)], 0.05, 0.4, 'split'],
    ['three leaves, clear of where the one in the middle starts', [box(0, 0, 4, 0.1), box(0.55, 0.3, 4, 0.4), box(0, 0.7, 4, 0.8)], 1, 1.9, [0, 0.8]],
    ['a recess in a slanted end, at its deepest', [[[0, 0], [5, 0], [5, 0.6], [2.2, 0.6], [0.8, 0.24], [0.55, 0.24], [0.35, 0.56]]], 0.56, 0.79, [0, 0.24]],
    ['three leaves, where the slanted one in the middle is still too thin', [box(0, 0, 4, 0.1), [[0, 0.2], [4, 0.2], [4, 0.45], [0.5, 0.45]], box(0, 0.9, 4, 1)], 0.1, 0.3, 'split'],
    ['three leaves with a slanted one in the middle, clear of its end', [box(0, 0, 4, 0.1), [[0, 0.2], [4, 0.2], [4, 0.45], [0.5, 0.45]], box(0, 0.9, 4, 1)], 1, 1.9, [0, 1]],
    ...[0.225, 0.234, 0.15, 0.29].map((x): [string, P[][], number, number, unknown] =>
      [`two leaves on a common mitre with a point on it at ${x}`, [[[0, 0], [5, 0], [5, 0.1], [0.3, 0.1], [x, x / 3]], [[1.2, 0.4], [5, 0.4], [5, 0.5], [1.5, 0.5]]], 0.9, 1.8, [0, 0.5]]),
    // Found by the cuts of wall-section-cuts.test.ts.
    ['a leaf that ends 0.7 m early, with the tip of a slanted one behind it', [box(0.042, 0, 1.577, 0.25), box(0.128, 0.25, 0.881, 0.5), [[0.35, 0.5], [1.077, 0.5], [0.777, 0.6], [0.65, 0.6]]], 1.415, 2.015, [0, 0.25]],
    ['a wall as deep all over the opening but for its last 7 mm', [box(0, 0, 3, 0.4), [[0, 0.4], [1, 0.4], [0.8, 0.6], [0, 0.6]]], 0.1, 0.807, [0, 0.6]],
    ['a groove across a face 8 cm from the end', [[[0, 0], [0.08, 0.046], [0.455, 0], [2.839, 0], [2.839, 0.159], [0, 0.159]]], -0.039, 0.861, [0, 0.159]],
    ...[1, -1].map((up): [string, P[][], number, number, unknown] => [`the back of a C with a layer on its ${up > 0 ? 'lower' : 'upper'} arm`,
      [[[0, 0], [4.07, 0], [4.07, 0.137], [0.416, 0.137], [0.416, 0.638], [1.734, 0.638], [1.734, 0.775], [0, 0.775]] as P[], box(0.416, 0.137, 4.07, 0.187)]
        .map((ring) => ring.map(([x, y]): P => [x, up * y])), -0.036, 0.064, 'uneven']),
    ...[[0, 1], [1, 0]].map((order): [string, P[][], number, number, unknown] => [`two layers on a mitre that fits only the second one's slant, in the order ${order}`,
      order.map((i) => ([[[0, 0], [5, 0], [5, 0.4], [0.4, 0.4]], [[1.03, 0.8], [5, 0.8], [5, 1.4], [1.84, 1.4]]] as P[][])[i]), 0.55, 0.85, [0, 1.4]]),
    ['a leg that is exactly half of the wall', [[[0, 0], [0.8, 0], [0.8, 0.1], [0.4, 0.1], [0.4, 1], [0, 1]]], 0.1, 0.3, [0, 1]],
    ['a short wall whose two leaves are nowhere side by side in full', [[[0.409, 0], [1.172, 0], [0.922, 0.25], [0.409, 0.25]], [[0, 0.55], [0.723, 0.55], [0.371, 0.8], [0, 0.8]]], 1.137, 1.437, [0, 0.25]],
    ['a chamfered end whose other face comes in by exactly a twentieth of it', [[[0, 0.1], [0.05, 0], [6.15, 0], [6.15, 0.35], [5.5, 0.35], [5.5, 0.3], [0.5, 0.3], [0, 0.35]]], 0, 0.9, [0, 0.35]],
    ['a taper of 3 m at the end of a wall, longer than a mitre', [[[0, 0], [10, 0], [10, 0.3], [3, 0.3]]], 1.9, 2.1, [0, 0.21]],
    ['an outline with its first point again at the end', [[...L, L[0]]], 2, 3, [0, 0.2]],
    // One solid whose two arms lie in line, with or without something in the air between them.
    ['two arms of one solid with air between them', [ARMS], 3, 4, 'split'],
    ['two arms of one solid with a layer in the air between them', [ARMS, box(0.2, 0.2, 9, 0.25)], 3, 4, 'split'],
    ['two arms of one solid with the air between them filled', [ARMS, box(0.2, 0.2, 9, 0.4)], 3, 4, [0, 0.6]],
    // The upper of two strips that cross is another one on either side.
    ['two strips that cross below a wall too far off', CROSSING, 4.5, 5.5, 'split'],
    ['two strips that cross', CROSSING.slice(0, 2), 4.5, 5.5, [0.18, 0.32]],
    ['between two disconnected solids', [box(0, 0, 4, 0.2), box(6, 0, 10, 0.2)], 4.55, 5.45, 'empty'],
    ['nothing beside the wall', [PLAIN], 12, 13, null],
    ['no outline', [], 2, 3, null],
  ];
  for (const [name, rings, from, to, expected] of cases) for (const [unit, metre] of [['m', 1], ['mm', 1000]] as const) {
    it(`${name} (${unit})`, () => {
      const section = wallSectionAcross(scaled(rings, metre), from * metre, to * metre, metre);
      if (!Array.isArray(expected)) { expect(section).toBe(expected); return; }
      expect(section).toHaveLength(2);
      expected.forEach((y, i) => expect((section as readonly number[])[i] / metre).toBeCloseTo(y, 5));
    });
  }

  it('a curved wall is as deep as its arc over the opening', () => {
    const section = wallSectionAcross([CURVED], 2, 3, 1) as readonly number[];
    expect(section[0]).toBeCloseTo(1.2 * Math.sin(0.2 * Math.PI), 5);
    expect(section[1]).toBeCloseTo(0.2 + 1.2 * Math.sin(0.3 * Math.PI), 5);
  });

  it('takes the mitred end of a wall that tapers a little', () => {
    const section = wallSectionAcross([[[0, 0], [5.19, 0], [5.3, 0.421], [0.55, 0.376]]], 4.3, 5.22, 1) as readonly number[];
    expect(section[0]).toBeCloseTo(0, 6);
    expect(section[1]).toBeCloseTo(0.42, 2);
  });

  it('reads a wall once, however often it is asked', () => {
    let reads = 0;
    const rings = [T.map((p) => new Proxy(p, { get: (o, k) => { reads++; return Reflect.get(o, k); } }))];
    wallSectionAcross(rings, 2, 3, 1);
    reads = 0;
    expect(wallSectionAcross(rings, 3, 4, 1)).toEqual([0, 0.2]);
    expect(reads).toBe(0);
  });

  it('outlines that cross hundreds of times are left to the bounds', () => {
    const strips = Array.from({ length: 100 }, (_, i): P[] => [[0, i / 100], [10, 1 - i / 100], [10, 1.1 - i / 100], [0, 0.1 + i / 100]]);
    // Each two cross at a place of their own.
    const bent = strips.map((ring, i) => ring.map(([x, y]): P => [x, y + (x ? 0.3 * Math.sin(i * i) : 0)]));
    expect(wallSectionAcross(bent, 2, 3, 1)).toBeNull();
  });

  it('an outline of thousands of points is left to the bounds', () => {
    const top = Array.from({ length: 2100 }, (_, i): P => [10 - i / 210, 0.2]);
    expect(wallSectionAcross([[[0, 0], [10, 0], ...top]], 2, 3, 1)).toBeNull();
  });
});

describe('hostSection (#15251)', () => {
  const hostBounds = { min: [0, 0, 0] as const, max: [10, 0.2, 3] as const };
  it('is exactly the bounds in a plain wall, and without an outline', () => {
    const drifted = PLAIN.map(([x, y]): P => [x, y + 1e-9]);
    expect(hostSection({ hostBounds, hostOutlines: [drifted], lengthUnitScale: 1 } as never, 2, 3)).toEqual([0, 0.2]);
    expect(hostSection({ hostBounds, lengthUnitScale: 1 } as never, 2, 3)).toEqual([0, 0.2]);
  });
  it('is null where the body cannot be read', () => {
    expect(hostSection({ hostBounds: null, lengthUnitScale: 1 } as never, 2, 3)).toBeNull();
  });
});

const WALL = 1222;
/** The sample's wall, without its own openings, with this outline in plan. */
async function session(outline: P[], change: (step: string) => string = (step) => step) {
  const source = await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url), 'latin1');
  const points = [...outline, outline[0]].map(([x, y]) => `(${x.toFixed(6)},${y.toFixed(6)})`).join(',');
  const step = change(source.replace(/^#1252=.*$/m, `#1252=IFCCARTESIANPOINTLIST2D((${points}));`).replace(/^#(1328|1457)=IFCRELVOIDSELEMENT.*$/gm, ''));
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  return { store, view, editor: new StoreEditor(store, view) };
}
type Session = Awaited<ReturnType<typeof session>>;
const place = ({ store, editor }: Session, kind: 'door' | 'window' | 'opening', Offset: number, more = {}) =>
  addHostedElementInStore(store, editor, WALL, { kind, params: { Offset, Sill: 0, Width: 0.9, Height: 2, ...more } } as never);

describe('doors, windows and openings in walls that are not a box (#15251)', () => {
  const shapes: [string, P[], at: number, wall: P][] = [
    ['plain', PLAIN, 3, [0, 0.2]], ['L', L, 3, [0, 0.2]], ['L, other side', L_OTHER_SIDE, 3, [0, 0.2]], ['T', T, 3, [0, 0.2]],
    ['stepped, thin part', STEP, 3, [0, 0.2]], ['stepped, thick part', STEP, 8, [0, 0.4]],
  ];
  for (const [name, outline, at, [lo, hi]] of shapes) for (const kind of ['door', 'window', 'opening'] as const) {
    it(`${name}: the ${kind} cuts the wall there, and stands in its middle`, async () => {
      const s = await session(outline);
      const placed = place(s, kind, at);
      const cut = placedBodyExtent(s.store, placed.openingId, s.view)!;
      expect(cut.min[1]).toBeCloseTo(lo - 0.05, 6);
      expect(cut.max[1]).toBeCloseTo(hi + 0.05, 6);
      if (kind === 'opening') return;
      const fill = placedBodyExtent(s.store, placed.expressId, s.view)!; // in the opening's frame, whose Z runs along the cut
      expect(cut.max[1] - (fill.min[2] + fill.max[2]) / 2).toBeCloseTo((lo + hi) / 2, 6);
    });
  }

  it('refuses a leg, a corner, a step and a second leg in line, and writes nothing', async () => {
    for (const [outline, at, why] of [[L, 0.5, 'uneven'], [T, 6.1, 'uneven'], [STEP, 6, 'uneven'], [C, 3, 'split']] as const) {
      const s = await session(outline);
      for (const kind of ['door', 'window', 'opening'] as const) expect(() => place(s, kind, at)).toThrow(SECTION_REFUSAL[why]);
      expect(s.view.getNewEntities()).toEqual([]);
      expect(s.view.getMutations()).toEqual([]);
    }
  });

  it('measures an explicit CutDepth against the wall there', async () => {
    const s = await session(L);
    expect(() => place(s, 'opening', 3, { CutDepth: 0.15 })).toThrow(/shallower/);
    const placed = place(s, 'opening', 3, { CutDepth: 0.25 });
    expect(placedBodyExtent(s.store, placed.openingId, s.view)!.max[1]).toBeCloseTo(0.225, 6);
  });

  it('cuts all of a mitred wall, and stands in its middle, where the mitre is longer than the door is wide', async () => {
    const s = await session(ACUTE);
    const placed = place(s, 'door', 0.25, { Width: 0.4 });
    const cut = placedBodyExtent(s.store, placed.openingId, s.view)!, fill = placedBodyExtent(s.store, placed.expressId, s.view)!;
    expect([cut.min[1], cut.max[1]].map((y) => y.toFixed(6))).toEqual(['-0.050000', '0.250000']);
    expect(cut.max[1] - (fill.min[2] + fill.max[2]) / 2).toBeCloseTo(0.1, 6);
  });

  const POLYCURVE = /^#1253=.*$/m;
  it('follows the order of an indexed curve, not that of its point list', async () => {
    const s = await session([[0, 0], [0, 0.2], [10, 0], [10, 0.2]], (step) => step.replace(POLYCURVE, '#1253=IFCINDEXEDPOLYCURVE(#1252,(IFCLINEINDEX((1,3,4,2,1))),.F.);'));
    const cut = placedBodyExtent(s.store, place(s, 'door', 3).openingId, s.view)!;
    expect(cut.min[1]).toBeCloseTo(-0.05, 6);
    expect(cut.max[1]).toBeCloseTo(0.25, 6);
  });

  it('follows the arcs of a curved wall', async () => {
    // 10 m long, rising 1 m in the middle, 0.2 m thick there; the radius of the inner face is 13 m.
    const s = await session([[0, 0], [5, 1], [10, 0], [10, 0.2], [5, 1.2], [0, 0.2]], (step) => step
      .replace(POLYCURVE, '#1253=IFCINDEXEDPOLYCURVE(#1252,(IFCARCINDEX((1,2,3)),IFCLINEINDEX((3,4)),IFCARCINDEX((4,5,6)),IFCLINEINDEX((6,1))),.F.);'));
    const cut = placedBodyExtent(s.store, place(s, 'door', 2.5).openingId, s.view)!;
    const face = (x: number) => Math.sqrt(13 ** 2 - (x - 5) ** 2) - 12;
    expect(cut.min[1]).toBeCloseTo(face(2.05) - 0.05, 2);
    expect(cut.max[1]).toBeCloseTo(face(2.95) + 0.25, 2);
  });

  it('follows an arc so flat that it hardly turns', async () => {
    // Radius 120 m: 10.4 cm in the middle of 10 m, over a turn of less than 5 degrees.
    const s = await session([[0, 0], [5, 0.104212], [10, 0], [10, 0.2], [5, 0.304212], [0, 0.2]], (step) => step
      .replace(POLYCURVE, '#1253=IFCINDEXEDPOLYCURVE(#1252,(IFCARCINDEX((1,2,3)),IFCLINEINDEX((3,4)),IFCARCINDEX((4,5,6)),IFCLINEINDEX((6,1))),.F.);'));
    const cut = placedBodyExtent(s.store, place(s, 'door', 5).openingId, s.view)!;
    expect(cut.min[1]).toBeGreaterThan(0.048);
    expect(cut.min[1]).toBeLessThan(0.055);
    expect(cut.max[1]).toBeGreaterThan(0.352);
    expect(cut.max[1]).toBeLessThan(0.356);
  });

  it('sees that two doors overlap in the bulge of an arc', async () => {
    // The arcs' middle points lie at x = 2, so the listed points end 0.35 m below the top of the wall.
    const s = await session([[0, 0], [2, 0.648886], [10, 0], [10, 0.2], [2, 0.854571], [0, 0.2]], (step) => step
      .replace(POLYCURVE, '#1253=IFCINDEXEDPOLYCURVE(#1252,(IFCARCINDEX((1,2,3)),IFCLINEINDEX((3,4)),IFCARCINDEX((4,5,6)),IFCLINEINDEX((6,1))),.F.);'));
    expect(resolveHostAnchor(s.store, WALL, s.view).hostBounds!.max[1]).toBeGreaterThan(1.19);
    place(s, 'door', 5);
    expect(() => place(s, 'door', 5)).toThrow(/overlaps opening/);
  });

  // The top of this arc lies between two of the points it is read as, 1 mm above the line between them.
  const RISE = 1.2, RADIUS = (5 ** 2 + RISE ** 2) / (2 * RISE);
  const face = (x: number) => Math.sqrt(RADIUS ** 2 - (x - 5) ** 2) - (RADIUS - RISE);
  const BOWED: P[] = [[0, 0], [5, RISE], [10, 0], [10, 0.2], [5, RISE + 0.2], [0, 0.2]];
  const down = (ring: P[]) => ring.map(([x, y]): P => [x, 0 - y]);
  const arcs = (step: string) => step.replace(POLYCURVE, '#1253=IFCINDEXEDPOLYCURVE(#1252,(IFCARCINDEX((1,2,3)),IFCLINEINDEX((3,4)),IFCARCINDEX((4,5,6)),IFCLINEINDEX((6,1))),.F.);');
  for (const [name, outline, up] of [
    ['bowed up', BOWED, 1], ['bowed up, drawn the other way round', [...BOWED].reverse(), 1],
    ['bowed down', down(BOWED), -1], ['bowed down, drawn the other way round', down(BOWED).reverse(), -1],
  ] as const) {
    it(`${name}: the bounds are those of the arcs, and the shallowest cut accepted leaves nothing of the wall`, async () => {
      const s = await session([...outline], arcs);
      const host = resolveHostAnchor(s.store, WALL, s.view);
      const across = ({ min, max }: { min: number[]; max: number[] }) => [min[1] * up, max[1] * up].sort((p, q) => p - q);
      const [low, top] = across(host.hostBounds!);
      expect(low).toBeCloseTo(0, 9);
      expect(top).toBeCloseTo(RISE + 0.2, 5); // the file gives six decimals
      expect([host.hostBounds!.min[0], host.hostBounds!.max[0]]).toEqual([0, 10]);
      for (const at of [2, 3.3, 5, 6.1]) {
        const section = hostSection(host, at - 0.45, at + 0.45) as readonly [number, number];
        const cut = across(placedBodyExtent(s.store, place(s, 'opening', at, { CutDepth: section[1] - section[0] }).openingId, s.view)!);
        const ends = [face(at - 0.45), face(at + 0.45)];
        const wall = [Math.min(...ends), (at === 5 ? RISE : Math.max(...ends)) + 0.2];
        expect(cut[0]).toBeLessThan(wall[0] + 2e-6);
        expect(cut[1]).toBeGreaterThan(wall[1] - 2e-6);
        expect(cut[1] - cut[0]).toBeLessThan(wall[1] - wall[0] + 0.002);
      }
    });
  }

  it('takes a CutDepth of exactly the wall in millimetres too, and refuses a shallower one', async () => {
    const s = await session(BOWED.map(([x, y]): P => [x * 1000, y * 1000]), (step) => arcs(step).replace('.LENGTHUNIT.,$,', '.LENGTHUNIT.,.MILLI.,'));
    const host = resolveHostAnchor(s.store, WALL, s.view);
    expect(host.lengthUnitScale).toBe(0.001);
    for (const at of [1.7, 2, 2.9, 3.3, 5, 6.1, 7.3, 8.4]) {
      const [low, top] = hostSection(host, at * 1000 - 50, at * 1000 + 50) as readonly [number, number];
      const params = (CutDepth: number) => ({ Width: 0.1, Height: 0.001, CutDepth });
      expect(() => place(s, 'opening', at, params((top - low) / 1000 - 2e-6))).toThrow(/shallower/);
      const cut = placedBodyExtent(s.store, place(s, 'opening', at, params((top - low) / 1000)).openingId, s.view)!;
      expect(cut.min[1] - low).toBeLessThan(1e-9);
      expect(top - cut.max[1]).toBeLessThan(1e-9);
    }
  });

  it('takes curved layers without a gap between them for one wall', async () => {
    // Two solids of 0.1 m each; the outline of the lower one reaches a little into the upper one.
    const layer = (y: number) => BOWED.map(([x, z], i): P => [x, (i < 3 ? z : z - 0.1) + y]);
    const both = [...layer(0), ...layer(0.1)];
    const s = await session(both, (step) => arcs(step)
      .replace(/^(#1261=.*)\(#1260\)/m, '$1(#1260,#99990005)')
      .replace(/^#1260=(.*)#1255(.*)$/m, '#1260=$1#1255$2\n#99990005=$1#99990004$2\n#99990004=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#99990003);\n#99990003=IFCINDEXEDPOLYCURVE(#1252,(IFCARCINDEX((7,8,9)),IFCLINEINDEX((9,10)),IFCARCINDEX((10,11,12)),IFCLINEINDEX((12,7))),.F.);'));
    const host = resolveHostAnchor(s.store, WALL, s.view);
    expect(host.hostOutlines).toHaveLength(2);
    const section = hostSection(host, 4.55, 5.45) as readonly [number, number];
    expect(section[0]).toBeCloseTo(face(4.55), 3);
    expect(section[1]).toBeCloseTo(RISE + 0.2, 5);
  });

  it('has no outline for a segment that names more points than an outline has, and does not fail', async () => {
    for (const segments of [`IFCLINEINDEX((${'1,2,3,4,'.repeat(50_000)}1))`, 'IFCLINEINDEX((1,2,3,4,1)),'.repeat(20_000).slice(0, -1)]) {
      const s = await session(PLAIN, (step) => step.replace(POLYCURVE, `#1253=IFCINDEXEDPOLYCURVE(#1252,(${segments}),.F.);`));
      const host = resolveHostAnchor(s.store, WALL, s.view);
      expect(host.hostOutlines).toBeUndefined();
      expect(host.hostBounds!.max[1]).toBeCloseTo(0.2, 9);
    }
  });

  it('has no outline for an arc on a circle of thousands of kilometres that runs the long way round', async () => {
    const s = await session([[0, 0], [10.001, 0.000001], [10, 0], [10, 0.2], [0, 0.2]], (step) => step
      .replace(POLYCURVE, '#1253=IFCINDEXEDPOLYCURVE(#1252,(IFCARCINDEX((1,2,3)),IFCLINEINDEX((3,4,5,1))),.F.);'));
    expect(resolveHostAnchor(s.store, WALL, s.view).hostOutlines).toBeUndefined();
  });

  it('follows segments that were written in this session', async () => {
    const s = await session([[0, 0], [0, 0.2], [10, 0], [10, 0.2]]);
    s.editor.setPositionalAttribute(1253, 1, [{ typed: { type: 'IFCLINEINDEX', value: [1, 3, 4, 2, 1] } }] as never);
    expect(resolveHostAnchor(s.store, WALL, s.view).hostOutlines).toHaveLength(1);
    expect(placedBodyExtent(s.store, place(s, 'door', 3).openingId, s.view)!.max[1]).toBeCloseTo(0.25, 6);
  });

  it('has no outline for a profile with a hole, or for a union of which one part is read', async () => {
    const hole = await session(box(0, 0, 10, 4), (step) => step.replace(/^#1255=.*$/m, '#1255=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#1253,(#1253));'));
    expect(resolveHostAnchor(hole.store, WALL, hole.view).hostOutlines).toBeUndefined();
    const boolean = (operator: string) => session(PLAIN, (step) => step
      .replace(/^(#1261=.*)\(#1260\)/m, '$1(#99990002)').replace(/^#1260=/m, `#99990002=IFCBOOLEANRESULT(.${operator}.,#1260,#1260);\n#1260=`));
    const [union, difference] = [await boolean('UNION'), await boolean('DIFFERENCE')];
    expect(resolveHostAnchor(union.store, WALL, union.view).hostOutlines).toBeUndefined();
    expect(resolveHostAnchor(difference.store, WALL, difference.view).hostOutlines).toHaveLength(1);
  });

  it('keeps the bounds of a wall drawn in elevation, whose outline in plan is not known', async () => {
    // The outline as the wall's side view, extruded across it.
    const s = await session([[0, 0], [10, 0], [10, 3], [0, 3]], (step) => step
      .replace(/^#1259=.*$/m, '#1259=IFCAXIS2PLACEMENT3D(#1256,#99990001,#1258);\n#99990001=IFCDIRECTION((0.,-1.,0.));')
      .replace(/^#1260=.*$/m, '#1260=IFCEXTRUDEDAREASOLID(#1255,#1259,#1254,0.2);'));
    const host = resolveHostAnchor(s.store, WALL, s.view);
    expect(host.hostOutlines).toBeUndefined();
    expect(host.hostBounds!.max[1] - host.hostBounds!.min[1]).toBeCloseTo(0.2, 9);
    const cut = placedBodyExtent(s.store, place(s, 'door', 3).openingId, s.view)!;
    expect(cut.max[1] - cut.min[1]).toBeCloseTo(0.3, 6);
  });

  it('moves and widens a door along the wall, but not onto a leg', async () => {
    const s = await session(L);
    const { expressId, openingId } = place(s, 'door', 3);
    editHostedElementInStore(s.store, s.editor, expressId, { Offset: 4 });
    const moved = placedBodyExtent(s.store, openingId, s.view);
    expect(moved!.min[0]).toBeCloseTo(3.55, 6);
    expect(() => editHostedElementInStore(s.store, s.editor, expressId, { Offset: 0.5 })).toThrow(SECTION_REFUSAL.uneven);
    expect(() => editHostedElementInStore(s.store, s.editor, expressId, { OverallWidth: 7.9 })).toThrow(SECTION_REFUSAL.uneven);
    expect(placedBodyExtent(s.store, openingId, s.view)).toEqual(moved);
  });

  it('says so when an opening is not deep enough for the wall where it goes', async () => {
    const s = await session(STEP);
    const { expressId, openingId } = place(s, 'door', 3);
    const before = placedBodyExtent(s.store, openingId, s.view);
    expect(() => editHostedElementInStore(s.store, s.editor, expressId, { Offset: 8 })).toThrow(SECTION_REFUSAL.shallow);
    expect(placedBodyExtent(s.store, openingId, s.view)).toEqual(before);
  });

  it('still edits a door that already stands across a leg', async () => {
    const s = await session(PLAIN);
    const { expressId, openingId } = place(s, 'door', 0.5);
    // The wall gets its leg after the door: the cut is too shallow for it.
    s.editor.setPositionalAttribute(1252, 0, [...L, L[0]]);
    expect(resolveHostAnchor(s.store, WALL, s.view).hostBounds!.max[1]).toBeCloseTo(2, 6);
    editHostedElementInStore(s.store, s.editor, expressId, { Offset: 0.6 });
    expect(placedBodyExtent(s.store, openingId, s.view)!.min[0]).toBeCloseTo(0.15, 6);
  });
});
