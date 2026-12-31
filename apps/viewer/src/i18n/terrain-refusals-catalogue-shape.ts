/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { terrainRefusalsEn } from './catalogues/terrain-refusals.en';

type Key = keyof typeof terrainRefusalsEn extends `terrainRefusal.${infer Tail}` ? Tail : never;

/** Startup validation metadata for the lazy terrain/zone/compare/BCF refusals; checked against the catalogue in tests. */
const shape = {
  'terrain.positionInvalid': [],
  'terrain.pointInvalid': [],
  'terrain.outlineInvalid': [],
  'terrain.triangleLimit': [],
  'terrain.inputLimit': [],
  'terrain.outputLimit': [],
  'terrain.unsupportedChannels': [],
  'terrain.clipperLimit': [],
  'terrain.budgetRefused': ['reason'],
  'terrain.aggregateLimit': [],
  'terrain.retainedRefused': ['reason'],
  'terrain.budget.inFlightBytes': [],
  'terrain.budget.decodedBytes': [],
  'terrain.budget.gpuBytes': [],
  'terrain.budget.textureBytes': [],
  'terrain.budget.gpuTextureBytes': [],
  'terrain.budget.entityIds': [],
  'terrain.budget.reservations': [],
  'terrain.budget.staleGeneration': [],
  'terrain.budget.disposed': [],
  'terrain.budget.released': [],
  'terrain.budget.alreadyAdopted': [],
  'zones.schemaTooOld': ['model'],
  'zones.rescaledByAlignment': ['model'],
  'zones.noMembers': ['model'],
  'zones.noAnchor': ['model'],
  'zones.degenerateZone': [],
  'compare.alignmentUnavailable': [],
  'compare.modelsNotLoaded': [],
  'bcf.stagedChanged': [],
  'bcf.outboxChanged': [],
  'imagery.httpStatus': ['host', 'status'],
  'imagery.ogcExceptionCode': ['code', 'host', 'text'],
  'imagery.ogcException': ['host', 'text'],
  'imagery.notAnImage': ['host', 'type'],
  'imagery.noContentType': ['host'],
  'imagery.urlScheme': [],
  'imagery.xyzTokens': ['x', 'y', 'z'],
  'imagery.xyzZoom': [],
  'imagery.wmsLayers': [],
  'imagery.wmsResolution': [],
  'imagery.overlandFlowSource': [],
  'imagery.sourceStatus': ['source', 'status'],
  'imagery.sourceNotAnImage': ['source', 'type'],
  'imagery.sourceNoContentType': ['source'],
  'imagery.terrainChangedAfterDrape': [],
  'imagery.viewportNotReady': [],
  'imagery.layersUploadFailed': ['reason'],
  'imagery.siteContextTerrainOnly': [],
  'imagery.noPlanExtent': [],
  'imagery.terrainRemoved': [],
  'imagery.terrainChangedLoading': [],
  'imagery.noTextureCoordinates': [],
  'imagery.noHazardCanvas': [],
  'imagery.hazardEmpty': [],
  'imagery.noLayerArrived': [],
} as const satisfies Record<Key, readonly string[]>;

export function terrainRefusalMessageParameters(tail: string): readonly string[] | null {
  return Object.hasOwn(shape, tail) ? shape[tail as Key] : null;
}
