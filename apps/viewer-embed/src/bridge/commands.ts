/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Inbound postMessage command dispatch for the embed bridge.
 */

import {
  createResponse,
  TYPE_VISIBILITY_FLAG_KEYS,
  type EmbedMessageEnvelope,
  type InboundCommandType,
  type InboundPayloads,
  type ModelInfo,
  type ViewPreset,
  type SectionAxis,
} from '@ifc-lite/embed-protocol';
import { resolvePresentationColorMap, resolvePresentationIds } from '@/lib/presentation/resolvePresentationIds.js';
import { toGlobalIdFromModels, type ViewerState } from '@/store/index.js';
import { clearSectionCut, revealSectionCut } from '@/store/section-active.js';
import { clampSectionPercent } from '@/lib/section/section-distance.js';
import { aroundDestructiveLoad, offerHostPose } from './cameraIntent.js';
import { applyInitConfig } from './initConfig.js';

/** Reference to the store's getState / setState for imperative access */
export interface BridgeContext {
  getState: () => ViewerState;
  /** Callback to load a model from URL (async). Replaces the whole scene — used by LOAD_MODEL. */
  loadModelFromUrl: (url: string) => Promise<{ entities: number; triangles: number; vertices: number }>;
  /** Callback to load a model from ArrayBuffer */
  loadModelFromBuffer: (buffer: ArrayBuffer, name?: string) => Promise<{ entities: number; triangles: number; vertices: number }>;
  // Adds a model to the federation alongside what's already loaded (unlike LOAD_MODEL); resolves the real minted model id for later REMOVE_MODEL targeting.
  addModelFromUrl: (url: string, name?: string) => Promise<{ modelId: string; entities: number; triangles: number; vertices: number }>;
  setBackgroundColor: (bg: string | undefined) => void; // set (or clear, with undefined) the embed's custom background colour
  setOverlays: (overlays: { hideAxis?: boolean; hideScale?: boolean; hideTypes?: string[] }) => void; // hideAxis/hideScale/hideTypes, also settable from INIT's config (initConfig.ts)
}

export interface CommandDispatchDeps {
  ctx: BridgeContext | null;
  initToken: string | undefined;
  emitToParent: (msg: EmbedMessageEnvelope, transfer?: Transferable[]) => void;
  emitEvent: (type: string, data?: unknown) => void;
}

/** The `ifcDataStore` field of a model entry in `ViewerState.models`. */
type EntityDataStore = NonNullable<ReturnType<ViewerState['models']['get']>>['ifcDataStore'] | undefined;

/**
 * Real property-set extraction for GET_PROPERTIES, reusing the same
 * `IfcDataStore.getProperties` accessor the main viewer's properties panel
 * calls via `EntityNode.properties()` (apps/viewer/src/components/viewer/
 * PropertiesPanel.tsx -> packages/query/src/entity-node.ts). That accessor is
 * synchronous over data already attached at load time (see
 * packages/parser/src/data-store-accessors.ts) — there is no separate
 * "streamed later" pset state to account for here, so an empty result
 * genuinely means the entity has no property sets, not that they have not
 * loaded yet. The wire shape flattens each set's properties into a
 * name->value record per the embed-protocol's `PropertySet` (a deliberately
 * simpler public shape than the internal `Property[]` array).
 */
function extractPropertySets(ds: EntityDataStore, expressId: number) {
  if (!ds?.getProperties) return [];
  return ds.getProperties(expressId).map((pset) => ({
    name: pset.name,
    properties: Object.fromEntries(pset.properties.map((p) => [p.name, p.value])),
  }));
}

/** Same rationale as {@link extractPropertySets}, for quantity sets. */
function extractQuantitySets(ds: EntityDataStore, expressId: number) {
  if (!ds?.getQuantities) return [];
  return ds.getQuantities(expressId).map((qset) => ({
    name: qset.name,
    quantities: Object.fromEntries(qset.quantities.map((q) => [q.name, q.value])),
  }));
}

export async function handleBridgeCommand(
  deps: CommandDispatchDeps,
  type: InboundCommandType,
  data: unknown,
  requestId?: string
): Promise<void> {
  const { ctx, initToken, emitToParent, emitEvent } = deps;
  if (!ctx) throw new Error('Bridge not initialized');
  const state = ctx.getState();

  switch (type) {
    case 'INIT': {
      const payload = data as InboundPayloads['INIT'];
      // When an INIT token is configured, the handshake must present a matching
      // token; otherwise reject without applying config or ACKing.
      if (initToken !== undefined && payload?.token !== initToken) {
        if (requestId) {
          emitToParent(createResponse(requestId, undefined, {
            code: 'UNAUTHORIZED',
            message: 'INIT token mismatch',
          }));
        }
        return;
      }
      applyInitConfig(payload?.config, { setTheme: state.setTheme, setInteractionMode: state.setInteractionMode, setBackgroundColor: ctx.setBackgroundColor, setOverlays: ctx.setOverlays }); // every config field, not just theme (initConfig.ts)
      // ACK the init
      if (requestId) {
        emitToParent(createResponse(requestId));
      }
      emitEvent('INIT_ACK');
      return;
    }

    case 'LOAD_MODEL': {
      const payload = data as InboundPayloads['LOAD_MODEL'];
      const stats = await aroundDestructiveLoad(ctx.getState, ctx.loadModelFromUrl, payload.url);
      if (requestId) emitToParent(createResponse(requestId, stats));
      return;
    }

    case 'LOAD_MODEL_BUFFER': {
      const buffer = data as ArrayBuffer;
      const MAX_BUFFER_SIZE = 500 * 1024 * 1024; // 500 MB
      if (buffer.byteLength > MAX_BUFFER_SIZE) {
        throw new Error(`Model too large (${(buffer.byteLength / 1024 / 1024).toFixed(0)} MB). Max: 500 MB`);
      }
      const stats = await aroundDestructiveLoad(ctx.getState, ctx.loadModelFromBuffer, buffer);
      if (requestId) emitToParent(createResponse(requestId, stats));
      return;
    }

    case 'ADD_MODEL': {
      const payload = data as InboundPayloads['ADD_MODEL'];
      // Federation-aware add: does NOT replace existing models (unlike
      // LOAD_MODEL, which is destructive by design). The response carries the
      // real minted model id so REMOVE_MODEL can target it later.
      const result = await ctx.addModelFromUrl(payload.url, payload.name);
      if (requestId) emitToParent(createResponse(requestId, result));
      return;
    }

    case 'REMOVE_MODEL': {
      const payload = data as InboundPayloads['REMOVE_MODEL'];
      // Map.delete on an absent key is a silent no-op (same for the
      // federation registry's unregisterModel), so removeModel() itself
      // cannot tell "removed something" from "nothing to remove". Check
      // existence first and report NOT_FOUND for an unknown id, matching the
      // convention GET_PROPERTIES already uses for a missing entity id.
      if (!state.models.has(payload.modelId)) {
        if (requestId) {
          emitToParent(createResponse(requestId, undefined, {
            code: 'NOT_FOUND',
            message: `Model ${payload.modelId} not found`,
          }));
        }
        return;
      }
      state.removeModel(payload.modelId);
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'SELECT': {
      const payload = data as InboundPayloads['SELECT'];
      if (payload.ids.length === 0) {
        state.clearEntitySelection();
      } else {
        state.setSelectedEntityId(payload.ids[0]);
        state.setSelectedEntityIds(payload.ids);
      }
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'SELECT_BY_GUID': {
      const payload = data as InboundPayloads['SELECT_BY_GUID'];
      const resolved: number[] = [];
      for (const [, model] of state.models) {
        const ds = model.ifcDataStore;
        if (!ds?.entities) continue;
        for (const guid of payload.guids) {
          const expressId = ds.entities.getExpressIdByGlobalId(guid);
          if (expressId >= 0) {
            resolved.push(toGlobalIdFromModels(state.models, model.id, expressId));
          }
        }
      }
      if (resolved.length > 0) {
        state.setSelectedEntityId(resolved[0]);
        state.setSelectedEntityIds(resolved);
      }
      if (requestId) emitToParent(createResponse(requestId, { resolved }));
      return;
    }

    case 'CLEAR_SELECTION': {
      state.clearEntitySelection();
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'ISOLATE': {
      const payload = data as InboundPayloads['ISOLATE']; // #3338: expand assemblies, matching LensPanel/PropertiesPanel/SearchModal/SDK.
      state.isolateEntities(resolvePresentationIds(state.cameraCallbacks.resolveHighlightIds, payload.ids));
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'HIDE': {
      const payload = data as InboundPayloads['HIDE']; // #3338: hiddenEntities is matched against MESH ids, so an unexpanded assembly id hides nothing.
      state.hideEntities(resolvePresentationIds(state.cameraCallbacks.resolveHighlightIds, payload.ids));
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'SHOW': {
      const payload = data as InboundPayloads['SHOW']; // #3338: expands for HIDE's reason plus its own -- HIDE put the PARTS in the set.
      state.showEntities(resolvePresentationIds(state.cameraCallbacks.resolveHighlightIds, payload.ids));
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'SHOW_ALL': {
      state.showAllInAllModels();
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'SET_COLORS': {
      const payload = data as InboundPayloads['SET_COLORS'];
      // #3338: same expansion as HIDE/ISOLATE, in the shape the colour channel needs -- a
      // geometry-less assembly id keyed here paints nothing until it becomes its meshed parts.
      const entries = Object.entries(payload.colorMap).map(([k, c]) => [Number(k), c] as const);
      const updates = resolvePresentationColorMap(state.cameraCallbacks.resolveHighlightIds, entries);
      // An override, so the displaced colors are captured and RESET_COLORS can
      // put them back, in every model that has one of the elements (#14917).
      state.overrideMeshColors(updates);
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'RESET_COLORS': {
      // Undo SET_COLORS: restore the colors it baked into
      // geometryResult.meshes[].color. Deliberately NOT
      // clearPendingColorUpdates() — that is the separate lens/IDS/clash/
      // schedule overlay channel, which SET_COLORS never writes to and this
      // command has no claim on.
      state.resetMeshColors();
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'FIT_TO_VIEW': {
      const payload = data as InboundPayloads['FIT_TO_VIEW'];
      if (payload?.ids && payload.ids.length > 0) {
        state.setSelectedEntityIds(payload.ids);
        state.cameraCallbacks.frameSelection?.();
      } else {
        state.cameraCallbacks.fitAll?.();
      }
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'SET_CAMERA': {
      const payload = data as InboundPayloads['SET_CAMERA'];
      await offerHostPose({ azimuth: payload.azimuth, elevation: payload.elevation }, ctx.getState);
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'SET_VIEW': {
      const payload = data as InboundPayloads['SET_VIEW'];
      state.cameraCallbacks.setPresetView?.(payload.preset as ViewPreset);
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'SET_SECTION': {
      const payload = data as InboundPayloads['SET_SECTION'];
      if (payload.axis !== undefined) state.setSectionPlaneAxis(payload.axis as SectionAxis);
      if (payload.position !== undefined) state.setSectionPlanePosition(clampSectionPercent(payload.position)); // bounded 0..100 input (#8162)
      if (payload.flipped !== undefined && ctx.getState().sectionPlane.flipped !== payload.flipped) state.flipSectionPlane();
      // The cut is drawn only by the Section tool, so "enabled" opens it (#4910).
      if (payload.enabled === true) revealSectionCut(ctx.getState);
      else if (payload.enabled === false) clearSectionCut(ctx.getState);
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'SET_THEME': {
      const payload = data as InboundPayloads['SET_THEME'];
      state.setTheme(payload.theme);
      // Only touch bg when sent, so a theme-only SET_THEME can't clear a prior background (same optional-field convention as SET_SECTION above).
      if (payload.bg !== undefined) ctx.setBackgroundColor(payload.bg);
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'SET_TYPE_VISIBILITY': {
      const payload = data as InboundPayloads['SET_TYPE_VISIBILITY'];
      // Every flag the protocol declares. `toggleTypeVisibility` FLIPS rather than
      // assigns, so a flag is only passed when the request actually changes it.
      for (const key of TYPE_VISIBILITY_FLAG_KEYS) {
        if (payload[key] !== undefined && state.typeVisibility[key] !== payload[key]) state.toggleTypeVisibility(key);
      }
      if (requestId) emitToParent(createResponse(requestId));
      return;
    }

    case 'GET_PROPERTIES': {
      const payload = data as InboundPayloads['GET_PROPERTIES'];
      // Find entity across all models
      const lookup = state.resolveGlobalIdFromModels(payload.id);
      if (!lookup) {
        if (requestId) emitToParent(createResponse(requestId, undefined, { code: 'NOT_FOUND', message: `Entity ${payload.id} not found` }));
        return;
      }
      const model = state.models.get(lookup.modelId);
      const ds = model?.ifcDataStore;
      const entities = ds?.entities;
      if (requestId) {
        emitToParent(createResponse(requestId, {
          expressId: lookup.expressId,
          ifcType: entities?.getTypeName(lookup.expressId),
          name: entities?.getName(lookup.expressId),
          globalId: entities?.getGlobalId(lookup.expressId),
          attributes: {
            GlobalId: entities?.getGlobalId(lookup.expressId) ?? '',
            Name: entities?.getName(lookup.expressId) ?? '',
            Description: entities?.getDescription(lookup.expressId) ?? '',
            ObjectType: entities?.getObjectType(lookup.expressId) ?? '',
            Type: entities?.getTypeName(lookup.expressId) ?? '',
          },
          propertySets: extractPropertySets(ds, lookup.expressId),
          quantitySets: extractQuantitySets(ds, lookup.expressId),
        }));
      }
      return;
    }

    case 'GET_SCREENSHOT': {
      // Screenshot requires canvas access - return placeholder for now
      if (requestId) {
        emitToParent(createResponse(requestId, undefined, {
          code: 'NOT_IMPLEMENTED',
          message: 'GET_SCREENSHOT not yet implemented',
        }));
      }
      return;
    }

    case 'GET_MODEL_INFO': {
      const models = Array.from(state.models.values());
      const info: ModelInfo = {
        models: models.map(m => ({
          modelId: m.id,
          name: m.name,
          entityCount: m.ifcDataStore?.entities?.count ?? 0,
          triangleCount: m.geometryResult?.totalTriangles ?? 0,
          visible: m.visible,
        })),
        totalEntities: models.reduce((sum, m) => sum + (m.ifcDataStore?.entities?.count ?? 0), 0),
        totalTriangles: models.reduce((sum, m) => sum + (m.geometryResult?.totalTriangles ?? 0), 0),
      };
      if (requestId) emitToParent(createResponse(requestId, info));
      return;
    }

    default:
      if (requestId) {
        emitToParent(createResponse(requestId, undefined, {
          code: 'UNKNOWN_COMMAND',
          message: `Unknown command: ${type}`,
        }));
      }
  }
}
