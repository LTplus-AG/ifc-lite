/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Refusal reasons for terrain cutting/replacement, zone emission, comparison and BCF review (#14777). */
export const terrainRefusalsEn = {
  // Terrain replacement and building-pad cuts
  'terrainRefusal.terrain.positionInvalid': 'The position of the terrain is not a number, or is too large to cut.',
  'terrainRefusal.terrain.pointInvalid': 'The terrain has a point with a value that is not a number, or is too large to cut.',
  'terrainRefusal.terrain.outlineInvalid': 'The outline to cut out has a coordinate that is not a number, or is too large to cut.',
  'terrainRefusal.terrain.triangleLimit': 'Terrain replacement triangle budget exceeded',
  'terrainRefusal.terrain.inputLimit': 'Terrain replacement input budget exceeded',
  'terrainRefusal.terrain.outputLimit': 'Terrain replacement output budget exceeded',
  'terrainRefusal.terrain.unsupportedChannels': 'Terrain replacement does not support merged or textured vertex channels',
  'terrainRefusal.terrain.clipperLimit': 'The terrain is too detailed to cut here.',
  'terrainRefusal.terrain.budgetRefused': 'Terrain replacement budget refused: {reason}',
  'terrainRefusal.terrain.aggregateLimit': 'Terrain replacement aggregate triangle budget exceeded',
  'terrainRefusal.terrain.retainedRefused': 'Terrain retained-buffer admission refused: {reason}',
  'terrainRefusal.terrain.budget.inFlightBytes': 'in-flight context data limit reached',
  'terrainRefusal.terrain.budget.decodedBytes': 'working memory limit reached',
  'terrainRefusal.terrain.budget.gpuBytes': 'graphics memory limit reached',
  'terrainRefusal.terrain.budget.textureBytes': 'texture memory limit reached',
  'terrainRefusal.terrain.budget.gpuTextureBytes': 'combined graphics and texture memory limit reached',
  'terrainRefusal.terrain.budget.entityIds': 'element identifier limit reached',
  'terrainRefusal.terrain.budget.reservations': 'too many active context reservations',
  'terrainRefusal.terrain.budget.staleGeneration': 'the scene changed before this terrain update finished',
  'terrainRefusal.terrain.budget.disposed': 'the site context session was closed',
  'terrainRefusal.terrain.budget.released': 'the memory reservation was already released',
  'terrainRefusal.terrain.budget.alreadyAdopted': 'the terrain update was already applied',
  // Zone emission
  'terrainRefusal.zones.schemaTooOld': '{model} is IFC2X3, which has no IfcSpatialZone',
  'terrainRefusal.zones.rescaledByAlignment': '{model} was re-based to align with another model, so its own coordinates cannot be recovered',
  'terrainRefusal.zones.noMembers': 'No element of {model} is in a zone of this set',
  'terrainRefusal.zones.noAnchor': '{model} has no storey or representation context to anchor zones against',
  'terrainRefusal.zones.degenerateZone': 'A zone in this set has a zero extent, so nothing was emitted. Give it a real size and try again.',
  // Model comparison
  'terrainRefusal.compare.alignmentUnavailable': 'The model alignment is unavailable for comparing GPU geometry.',
  'terrainRefusal.compare.modelsNotLoaded': 'Both compared models must still be loaded',
  // BCF publication review
  'terrainRefusal.bcf.stagedChanged': 'The staged BCF publication changed. Check the current candidate before publishing.',
  'terrainRefusal.bcf.outboxChanged': 'The durable publication outbox changed. Prepare and review the candidate again.',
} as const;
