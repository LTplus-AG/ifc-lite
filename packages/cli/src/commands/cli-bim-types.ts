/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Narrow structural BIM entity/context interfaces shared by CLI commands
 * (`query`, `schedule`, `export`, `ask`, `mutate`) so both real `BimContext`
 * instances and lightweight unit-test stubs typecheck without `any`.
 */

import type { EntityRef } from '@ifc-lite/sdk';
import { firstNonBlank, isBlank } from '../output.js';

/** Entity reference accepted by CLI command helpers (real SDK ref or stub scalar). */
export type CliEntityRef = EntityRef | string | number;

export interface CliEntityLike {
  ref: CliEntityRef;
  type?: string;
  name?: string;
  globalId?: string;
  description?: string;
  objectType?: string;
}

export interface CliAskEntity {
  ref?: CliEntityRef;
  type?: string;
  name?: string;
  globalId?: string;
}

export interface CliPropertyItem {
  name: string;
  value: unknown;
}

interface CliPropertySetLike {
  name: string;
  properties: readonly CliPropertyItem[];
}

export interface CliQuantityItem {
  name: string;
  value: unknown;
}

interface CliQuantitySetLike {
  name: string;
  quantities: readonly CliQuantityItem[];
}

export interface CliMaterialLike {
  name?: string;
  materials?: readonly unknown[];
  layers?: ReadonlyArray<{ materialName?: string }>;
  profiles?: ReadonlyArray<{ materialName?: string }>;
  constituents?: ReadonlyArray<{ materialName?: string }>;
}

interface CliAttributeLike {
  name: string;
  value: unknown;
}

export interface CliQuantityBim {
  quantities(ref: CliEntityRef): readonly CliQuantitySetLike[];
}

export interface CliPropertyQuantityBim extends CliQuantityBim {
  properties(ref: CliEntityRef): readonly CliPropertySetLike[];
}

export interface CliColumnBim extends CliPropertyQuantityBim {
  attributes(ref: CliEntityRef): readonly CliAttributeLike[];
}

export interface CliScheduleBim extends CliColumnBim {
  materials(ref: CliEntityRef): CliMaterialLike | null | undefined;
}

export interface CliGroupBim extends CliPropertyQuantityBim {
  storey(ref: CliEntityRef): { ref?: { expressId: number }; name?: string } | null | undefined;
  materials(ref: CliEntityRef): CliMaterialLike | null | undefined;
}

export interface CliDetailBim extends CliPropertyQuantityBim {
  materials(ref: CliEntityRef): CliMaterialLike | null | undefined;
  attributes?(ref: CliEntityRef): readonly CliAttributeLike[];
  classifications?(ref: CliEntityRef): unknown;
  typeProperties?(ref: CliEntityRef): unknown;
  documents?(ref: CliEntityRef): unknown;
  relationships?(ref: CliEntityRef): unknown;
}

interface CliAskQuery {
  byType(...types: string[]): CliAskQuery;
  toArray(): readonly CliAskEntity[];
  count(): number;
}

export interface CliAskBim {
  query(): CliAskQuery;
  storeys(): readonly CliAskEntity[];
  contains(ref: CliEntityRef): readonly unknown[];
  quantities(ref: CliEntityRef): readonly CliQuantitySetLike[];
  properties(ref: CliEntityRef): readonly CliPropertySetLike[];
  materials(ref: CliEntityRef): CliMaterialLike | null | undefined;
}

export interface CliAskStore {
  schemaVersion?: string;
}

/** Extract the first material entry's name whether represented as a string or `{ name }`. */
export function extractFirstMaterialName(mat: CliMaterialLike | null | undefined): string | undefined {
  const first = mat?.materials?.[0];
  if (typeof first === 'string') return first;
  if (typeof first === 'object' && first !== null && 'name' in first) {
    const { name } = first;
    return typeof name === 'string' ? name : undefined;
  }
  return undefined;
}

/** Resolve a schedule/MCP material label (`mat.name` first, then component fallbacks). */
export function resolveMaterialName(mat: CliMaterialLike | null | undefined): string | undefined {
  if (!mat) return undefined;
  return firstNonBlank(
    mat.name,
    extractFirstMaterialName(mat),
    mat.layers?.find(l => !isBlank(l.materialName))?.materialName,
    mat.profiles?.find(p => !isBlank(p.materialName))?.materialName,
    mat.constituents?.find(c => !isBlank(c.materialName))?.materialName,
  );
}

/** Format an unknown thrown value safely, preserving string `.message` even on null-prototype objects. */
export function formatErrorMessage(err: unknown): string {
  try {
    if (typeof err === 'object' && err !== null && 'message' in err && typeof err.message === 'string') {
      return err.message;
    }
    return String(err);
  } catch {
    return Object.prototype.toString.call(err);
  }
}
