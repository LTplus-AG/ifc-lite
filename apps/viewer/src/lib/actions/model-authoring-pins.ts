/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Expected pins copied from a source snapshot into an authoring proposal. Each
 * parser admits bounded JSON and types only the fields it checked; the whole
 * pin is compared with the current native read (sameSplitSnapshot) before any
 * edit, and the review summary reads just those checked fields before then
 * (a linear pin's optional profile is a record of displayable scalars).
 * The pin types pick their fields from the producers' snapshot types, so a
 * renamed native field stops compiling here instead of refusing every pin.
 */
import type { Point3 } from './model-authoring';
import { record } from './model-authoring-fields';
import type { NativeReplacementExpected } from './model-authoring-replacement';
import type { SplitSnapshot } from './model-authoring-split-state';

type DisplayScalar = string | number | boolean | null;

type ChainOf<K extends SplitSnapshot['kind']> = Extract<SplitSnapshot, { kind: K }>['chain'];
export type SplitSnapshotPin = { ok: true; placement: object; storeyId: number } & (
  | { kind: 'wall'; chain: Pick<ChainOf<'wall'>, 'startCoordinates' | 'wallLength' | 'height' | 'thickness'> }
  | { kind: 'linear'; chain: Pick<ChainOf<'linear'>, 'startCoordinates' | 'depth' | 'profileWidth' | 'profileHeight'> & { profile?: Record<string, DisplayScalar> | null } }
  | { kind: 'slab'; chain: Pick<ChainOf<'slab'>, 'footprint' | 'thickness'> });

export type NativeReplacementPin = Pick<NativeReplacementExpected, 'record' | 'revision' | 'storeyId'> & {
  shape: object; companions: unknown[]; placement: object; materials: unknown[];
  types: { record: Pick<NativeReplacementExpected['record'], 'attributes'> }[];
};

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isDisplayScalar = (value: unknown): value is DisplayScalar =>
  value === null || typeof value === 'string' || typeof value === 'boolean' || finite(value);

const isPair = (point: unknown): point is [number, number] => Array.isArray(point) && point.length === 2 && point.every(finite);
const isPoint3 = (point: unknown): point is Point3 => Array.isArray(point) && point.length === 3 && point.every(finite);
const isTypePin = (item: unknown): item is NativeReplacementPin['types'][number] =>
  record(item) && record(item.record) && Array.isArray(item.record.attributes)
  // The review joins the IfcTypeObject Name values. An omitted Name is fine.
  && (item.record.attributes[2] === undefined || isDisplayScalar(item.record.attributes[2]));

/** The canonical top level, and the kind's summary fields as finite numbers. */
function isSplitSnapshotPin(value: unknown): value is SplitSnapshotPin {
  if (!record(value) || value.ok !== true || !record(value.placement) || !Number.isSafeInteger(value.storeyId) || !record(value.chain)) return false;
  const chain = value.chain;
  if (value.kind === 'slab') return Array.isArray(chain.footprint) && chain.footprint.every(isPair) && finite(chain.thickness);
  if ((value.kind !== 'wall' && value.kind !== 'linear') || !isPoint3(chain.startCoordinates)) return false;
  return value.kind === 'wall' ? finite(chain.wallLength) && finite(chain.height) && finite(chain.thickness)
    : finite(chain.depth) && finite(chain.profileWidth) && finite(chain.profileHeight)
      && (chain.profile === undefined || chain.profile === null
        || (record(chain.profile) && Object.values(chain.profile).every(isDisplayScalar)));
}

export function parseSplitSnapshot(value: unknown, at: string): SplitSnapshotPin {
  const shapeError = () => new Error(`${at}: provide the full canonical native split shape, placement and storey snapshot`);
  if (!record(value) || value.ok !== true || !['wall', 'linear', 'slab'].includes(String(value.kind))
    || !record(value.chain) || !record(value.placement) || !Number.isSafeInteger(value.storeyId)) throw shapeError();
  if (Object.keys(value).some(key => !['ok', 'kind', 'chain', 'placement', 'storeyId'].includes(key))) throw new Error(`${at}: unsupported native split snapshot field`);
  const { footprint } = value.chain;
  if (value.kind === 'slab' && (!Array.isArray(footprint) || footprint.length < 3 || footprint.length > 256 || !footprint.every(isPair))) {
    throw new Error(`${at}: provide 3–256 finite native footprint coordinate pairs`);
  }
  if (!isSplitSnapshotPin(value)) throw shapeError();
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }]; let work = 0;
  while (stack.length) {
    const entry = stack.pop()!;
    if (++work > 4096 || entry.depth > 12) throw new Error(`${at}: native split snapshot exceeds bounded work`);
    if (entry.value === null || typeof entry.value === 'boolean' || finite(entry.value)) continue;
    if (typeof entry.value === 'string' && entry.value.length <= 200) continue;
    if (Array.isArray(entry.value) || record(entry.value)) {
      for (const child of Object.values(entry.value)) stack.push({ value: child, depth: entry.depth + 1 });
    } else throw new Error(`${at}: native split snapshot contains unreadable values`);
  }
  return value;
}

function isReplacementPin(value: unknown): value is NativeReplacementPin {
  return record(value) && record(value.record) && typeof value.record.type === 'string' && Array.isArray(value.record.attributes)
    && record(value.shape) && Array.isArray(value.companions) && Number.isInteger(value.revision) && record(value.placement)
    && Array.isArray(value.types) && value.types.every(isTypePin) && Array.isArray(value.materials) && Number.isInteger(value.storeyId);
}

/** No reduced expectation can authorize a native source replacement. */
export function parseReplacementPin(value: unknown, at: string): NativeReplacementPin {
  if (!isReplacementPin(value)) throw new Error(`${at}: expected needs the complete nativeReplacementExpected evidence`);
  return value;
}
