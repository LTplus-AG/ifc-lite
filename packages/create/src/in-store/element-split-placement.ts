/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { AnchorEntityReader, resolveSpatialAnchor } from './resolve-anchor.js';
import type { SpatialAnchor } from './anchor.js';
import { axis3d, refId, type Frame3 } from './host-geometry-frame.js';
import { readAttributes, resolvePlacementChain } from './edit/placement-core.js';
import type { SplitEnvironment } from './element-split.js';

/** The split storey's anchor, carrying the operation's GlobalId source. */
export function splitAnchor(env: SplitEnvironment): SpatialAnchor {
  return { ...resolveSpatialAnchor(env.dataStore, env.storeyExpressId, env.view), guidRandom: env.guidRandom };
}

interface SplitPlacement {
  readonly parent: number | null;
  readonly frame: Frame3;
}

/** Read the effective section basis before emitting a piece. The source may
 * have a tilted axis, section roll, or placement parent below the storey. */
export function readSplitPlacement(env: Pick<SplitEnvironment, 'dataStore' | 'view' | 'editor'>, id: number): SplitPlacement {
  const chain = resolvePlacementChain(env.dataStore, env.view, env.editor, id);
  const reader = new AnchorEntityReader(env.dataStore, env.view);
  const placement = chain ? reader.entity(chain.localPlacementId) : null;
  const frame = chain ? axis3d(reader, chain.axisPlacementId) : null;
  if (!placement || !frame) throw new Error('Split requires a readable placement basis');
  const rawParent = placement.attributes[0];
  const parent = refId(rawParent);
  if (rawParent != null && parent === null) throw new Error('Split requires a readable placement parent');
  return { parent, frame };
}

/** Preserve the source coordinate frame only on a newly emitted private
 * placement. Parent-local endpoints need no conversion, and its generated
 * axis stays intact (a joined wall need not follow the source local X axis). */
export function preserveSplitParentPlacement(env: SplitEnvironment, addedId: number, parent: number | null) {
  const chain = resolvePlacementChain(env.dataStore, env.view, env.editor, addedId);
  if (!chain || !env.view.getNewEntity(chain.localPlacementId)) {
    throw new Error('The new split piece has no private writable placement');
  }
  env.editor.setPositionalAttribute(chain.localPlacementId, 0, parent === null ? null : `#${parent}`);
  return chain;
}

/** Builder defaults choose a section orientation. Retain the source basis on
 * the new private placement instead: these direction leaves were just emitted
 * for this piece, so no existing occurrence or shared source leaf is changed. */
export function preserveSplitPlacement(env: SplitEnvironment, addedId: number, source: SplitPlacement): void {
  const chain = preserveSplitParentPlacement(env, addedId, source.parent);
  const attrs = readAttributes(env.dataStore, env.view, env.editor, chain.axisPlacementId);
  const axis = attrs ? refId(attrs[1]) : null;
  const refDirection = attrs ? refId(attrs[2]) : null;
  if (axis === null || refDirection === null
    || !env.view.getNewEntity(axis) || !env.view.getNewEntity(refDirection)) {
    throw new Error('The new split piece has no private writable placement basis');
  }
  env.editor.setPositionalAttribute(axis, 0, source.frame.z);
  env.editor.setPositionalAttribute(refDirection, 0, source.frame.x);
}
