/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The scene's replay epoch (#10264), read without `as unknown as`, and the plain property read it
 * shares with `scene-replay-host.ts`. Kept apart so the lazy replay entry loads nothing else eagerly.
 */

/** `target[key]` as plain JS reads it: one `get` with `target` as receiver, primitives through their wrapper, a `TypeError` on `null`/`undefined`. */
export function readProperty(target: unknown, key: PropertyKey): unknown {
  if (target === null || target === undefined) throw new TypeError(`replayReleasedGeometry: cannot read '${String(key)}' of ${String(target)}`);
  return Reflect.get(Object(target), key, target);
}

/**
 * The scene's replay epoch: one plain property read, exactly as the former cast read it (`undefined`
 * when absent, e.g. a custom adapter), kept opaque (`unknown`): replay only compares it for identity,
 * whether or not the scene carries the rest of the replay state.
 */
export function sceneReplayEpoch(scene: unknown): unknown {
  return readProperty(scene, 'replayEpoch');
}
