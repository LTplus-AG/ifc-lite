/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Narrow structural BIM entity/context interfaces shared by CLI commands
 * (`query`, `schedule`, `export`, `ask`, `mutate`) so both real `BimContext`
 * instances and lightweight unit-test stubs typecheck without `any`.
 */

import type { EntityRef } from '@ifc-lite/sdk';

export interface CliEntityLike {
  ref: EntityRef;
  type: string;
  name: string;
  globalId: string;
  description?: string;
  objectType?: string;
}

export interface CliPropertyItem {
  name: string;
  value: unknown;
}

export interface CliPropertySetLike {
  name: string;
  properties: readonly CliPropertyItem[];
}

export interface CliQuantityItem {
  name: string;
  value: unknown;
}

export interface CliQuantitySetLike {
  name: string;
  quantities: readonly CliQuantityItem[];
}

export interface CliMaterialLike {
  name?: string;
  materials?: ReadonlyArray<string | { name?: string }>;
  layers?: ReadonlyArray<{ materialName?: string }>;
  profiles?: ReadonlyArray<{ materialName?: string }>;
  constituents?: ReadonlyArray<{ materialName?: string }>;
}

export interface CliAttributeLike {
  name: string;
  value: unknown;
}

export interface CliQuantityBim {
  quantities(ref: EntityRef): readonly CliQuantitySetLike[];
}

export interface CliPropertyQuantityBim extends CliQuantityBim {
  properties(ref: EntityRef): readonly CliPropertySetLike[];
}

export interface CliColumnBim extends CliPropertyQuantityBim {
  attributes(ref: EntityRef): readonly CliAttributeLike[];
}

export interface CliScheduleBim extends CliColumnBim {
  materials(ref: EntityRef): CliMaterialLike | null | undefined;
}

export interface CliGroupBim extends CliPropertyQuantityBim {
  storey(ref: EntityRef): { name?: string } | null | undefined;
  materials(ref: EntityRef): CliMaterialLike | null | undefined;
}

export interface CliDetailBim extends CliScheduleBim {
  classifications(ref: EntityRef): unknown;
  typeProperties(ref: EntityRef): unknown;
  documents(ref: EntityRef): unknown;
  relationships(ref: EntityRef): unknown;
}
