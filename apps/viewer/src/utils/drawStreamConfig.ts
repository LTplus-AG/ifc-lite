/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readPerfFlagUrlParam } from '@ifc-lite/data';
import {
  DEFAULT_DRAW_STREAM_CONFIG,
  DRAW_STREAM_CONFIG_KEYS,
  resolveDrawStreamConfig,
  type DrawStreamConfig,
  type DrawStreamOverrides,
  type Renderer,
} from '@ifc-lite/renderer/core';
import { isHugeGeometryEnabled } from './hugeGeometryConfig.js';

/** What the huge-geometry umbrella adds to the draw stream: shared arenas and far-field HLOD (no frame budget). */
export const HUGE_GEOMETRY_DRAW_STREAM: Readonly<DrawStreamConfig> = Object.freeze(
  resolveDrawStreamConfig({ arena: true, hlod: true }),
);

/**
 * Tuning of the flat-batch draw stream, which the renderer always runs. Read
 * once at renderer init, before geometry streams in, from debug URL params,
 * one per `DrawStreamConfig` key:
 *   ?m6.arena=1&m6.hlod=1&m6.hlodPx=3
 * They apply over the huge-geometry umbrella (`hugeGeometryConfig.ts`) when
 * it is on, else over the renderer's defaults.
 */
export function getDrawStreamConfig(): DrawStreamConfig {
  return resolveDrawStreamConfig(readUrlOverrides(), isHugeGeometryEnabled() ? HUGE_GEOMETRY_DRAW_STREAM : DEFAULT_DRAW_STREAM_CONFIG);
}

/**
 * Hand a non-default tuning to a fresh renderer before geometry streams in
 * (the arena needs COPY_SRC at upload). A no-op for the defaults, so the
 * renderer keeps its own config untouched.
 */
export function configureDrawStream(renderer: Pick<Renderer, 'setDrawStreamConfig'>): boolean {
  const config = getDrawStreamConfig();
  if (DRAW_STREAM_CONFIG_KEYS.every((key) => config[key] === DEFAULT_DRAW_STREAM_CONFIG[key])) return false;
  renderer.setDrawStreamConfig(config);
  console.log(`[Viewport] draw stream tuned (arena=${config.arena}, hlod=${config.hlod}, bundles=${config.bundles})`);
  return true;
}

function readUrlOverrides(): DrawStreamOverrides {
  const overrides: DrawStreamOverrides = {};
  for (const key of DRAW_STREAM_CONFIG_KEYS) {
    const param = readPerfFlagUrlParam(`m6.${key}`);
    if (param !== null) overrides[key] = param;
  }
  return overrides;
}
