/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { AutoColorSpec, ClassificationInfo, LensDataProvider } from './types.js';

/**
 * Pick the classification reference to group by - the one whose system matches
 * `lowerPsetName` (already lowercased substring) when non-empty, else the first.
 *
 * When `psetName` is set it acts as a classification-system FILTER: an entity
 * that carries classifications but none from the selected system must not be
 * grouped under some other, unrelated system. Returns `undefined` in that
 * case so the caller ghosts or absence-buckets the entity instead of silently
 * falling back to `cls[0]` (#1923).
 */
function selectClassificationRefLower(
  cls: ReadonlyArray<ClassificationInfo>,
  lowerPsetName: string,
): ClassificationInfo | undefined {
  if (!lowerPsetName) return cls[0];
  for (let i = 0; i < cls.length; i++) {
    const ref = cls[i];
    if (ref.system && ref.system.toLowerCase().includes(lowerPsetName)) {
      return ref;
    }
  }
  return undefined;
}

/** Build the grouping key ("System: Code" or name) and parts for a classification ref. */
function classificationKeyParts(c: ClassificationInfo): {
  key: string;
  code: string;
  identification: string;
  name: string;
} {
  const sys = c.system?.trim() ?? '';
  const identification = c.identification?.trim() ?? '';
  const code = sys ? (identification ? `${sys}: ${identification}` : sys) : identification;
  const name = c.name?.trim() ?? '';
  return { key: code || name, code, identification, name };
}

/** Format legend label, appending ` (name)` only when `name` adds information beyond `code`. */
function formatClassificationLabel(
  key: string,
  code: string,
  identification: string,
  name: string,
): string {
  const nameAddsInfo = name.length > 0 && name !== identification && name !== code;
  return code && nameAddsInfo ? `${code} (${name})` : key;
}

/**
 * Group all in-scope entities by their auto-color value in one pass without
 * per-entity wrapper objects, per-entity source dispatch, or duplicate
 * classification lookups when `includeUnclassified` is enabled.
 */
export function collectAutoColorGroups(
  spec: AutoColorSpec,
  provider: LensDataProvider,
  scopedIds: ReadonlySet<number> | undefined,
): {
  valueGroups: Map<string, number[]>;
  valueLabels: Map<string, string> | undefined;
  ghostIds: number[];
  noClassificationIds: number[];
  notInSystemIds: number[];
  hasMultiGroupEntity: boolean;
} {
  const valueGroups = new Map<string, number[]>();
  // Only classifications need a separate display label for each grouping key.
  let valueLabels: Map<string, string> | undefined;
  const ghostIds: number[] = [];
  const noClassificationIds: number[] = [];
  const notInSystemIds: number[] = [];
  let hasMultiGroupEntity = false;

  const pushKey = (key: string, globalId: number): void => {
    let group = valueGroups.get(key);
    if (!group) {
      group = [globalId];
      valueGroups.set(key, group);
    } else {
      group.push(globalId);
    }
  };

  const pushTrimmed = (raw: unknown, globalId: number): void => {
    if (raw == null) {
      ghostIds.push(globalId);
      return;
    }
    const value = (typeof raw === 'string' ? raw : String(raw)).trim();
    if (value === '') ghostIds.push(globalId);
    else pushKey(value, globalId);
  };

  const ghostAll = (): void => {
    provider.forEachEntity((globalId) => {
      if (scopedIds && !scopedIds.has(globalId)) return;
      ghostIds.push(globalId);
    });
  };

  switch (spec.source) {
    case 'ifcType': {
      provider.forEachEntity((globalId) => {
        if (scopedIds && !scopedIds.has(globalId)) return;
        pushTrimmed(provider.getEntityType(globalId), globalId);
      });
      break;
    }

    case 'attribute': {
      const propName = spec.propertyName;
      const getAttr = provider.getEntityAttribute;
      if (!propName || !getAttr) {
        ghostAll();
      } else {
        provider.forEachEntity((globalId) => {
          if (scopedIds && !scopedIds.has(globalId)) return;
          pushTrimmed(getAttr.call(provider, globalId, propName), globalId);
        });
      }
      break;
    }

    case 'property': {
      const psetName = spec.psetName;
      const propName = spec.propertyName;
      if (!psetName || !propName) {
        ghostAll();
      } else {
        provider.forEachEntity((globalId) => {
          if (scopedIds && !scopedIds.has(globalId)) return;
          pushTrimmed(provider.getPropertyValue(globalId, psetName, propName), globalId);
        });
      }
      break;
    }

    case 'quantity': {
      const psetName = spec.psetName;
      const propName = spec.propertyName;
      const getQty = provider.getQuantityValue;
      if (!psetName || !propName || !getQty) {
        ghostAll();
      } else {
        provider.forEachEntity((globalId) => {
          if (scopedIds && !scopedIds.has(globalId)) return;
          pushTrimmed(getQty.call(provider, globalId, psetName, propName), globalId);
        });
      }
      break;
    }

    case 'classification': {
      const labels = new Map<string, string>();
      valueLabels = labels;
      const getCls = provider.getClassifications;
      const wantsAbsence = spec.includeUnclassified === true;
      const lowerPset = spec.psetName ? spec.psetName.toLowerCase() : '';
      if (!getCls) {
        provider.forEachEntity((globalId) => {
          if (scopedIds && !scopedIds.has(globalId)) return;
          if (wantsAbsence) noClassificationIds.push(globalId);
          else ghostIds.push(globalId);
        });
      } else {
        provider.forEachEntity((globalId) => {
          if (scopedIds && !scopedIds.has(globalId)) return;
          const cls = getCls.call(provider, globalId);
          if (!cls || cls.length === 0) {
            if (wantsAbsence) noClassificationIds.push(globalId);
            else ghostIds.push(globalId);
            return;
          }
          const c = selectClassificationRefLower(cls, lowerPset);
          if (!c) {
            if (wantsAbsence) notInSystemIds.push(globalId);
            else ghostIds.push(globalId);
            return;
          }
          const { key, code, identification, name } = classificationKeyParts(c);
          if (key === '') {
            if (wantsAbsence) noClassificationIds.push(globalId);
            else ghostIds.push(globalId);
            return;
          }
          let group = valueGroups.get(key);
          if (!group) {
            group = [globalId];
            valueGroups.set(key, group);
            labels.set(key, formatClassificationLabel(key, code, identification, name));
          } else {
            group.push(globalId);
          }
        });
      }
      break;
    }

    case 'material': {
      const getMany = provider.getMaterialNames;
      const getOne = provider.getMaterialName;
      if (!getMany && !getOne) {
        ghostAll();
      } else {
        const seen = new Set<string>();
        provider.forEachEntity((globalId) => {
          if (scopedIds && !scopedIds.has(globalId)) return;
          if (getMany) {
            const names = getMany.call(provider, globalId);
            if (names && names.length > 0) {
              if (names.length === 1) {
                const t = (names[0] ?? '').trim();
                if (t !== '') {
                  pushKey(t, globalId);
                  return;
                }
              } else {
                seen.clear();
                for (let i = 0; i < names.length; i++) {
                  const t = (names[i] ?? '').trim();
                  if (t !== '' && !seen.has(t)) {
                    seen.add(t);
                    pushKey(t, globalId);
                  }
                }
                if (seen.size > 0) {
                  if (seen.size > 1) hasMultiGroupEntity = true;
                  return;
                }
              }
            }
          }
          if (getOne) {
            const raw = getOne.call(provider, globalId);
            const value = raw != null ? (typeof raw === 'string' ? raw : String(raw)).trim() : '';
            if (value !== '') {
              pushKey(value, globalId);
              return;
            }
          }
          ghostIds.push(globalId);
        });
      }
      break;
    }

    case 'model': {
      const getModel = provider.getModelId;
      if (!getModel) {
        ghostAll();
      } else {
        provider.forEachEntity((globalId) => {
          if (scopedIds && !scopedIds.has(globalId)) return;
          pushTrimmed(getModel.call(provider, globalId), globalId);
        });
      }
      break;
    }

    case 'group': {
      const getGroups = provider.getEntityGroups;
      if (!getGroups) {
        ghostAll();
      } else {
        provider.forEachEntity((globalId) => {
          if (scopedIds && !scopedIds.has(globalId)) return;
          const groups = getGroups.call(provider, globalId);
          if (!groups || groups.length === 0) {
            ghostIds.push(globalId);
            return;
          }
          let g = groups[0];
          for (let i = 0; i < groups.length; i++) {
            if (groups[i].type === 'IfcZone') {
              g = groups[i];
              break;
            }
          }
          let value: string;
          if (g.name && g.name.trim() !== '') {
            value = g.name.trim();
          } else if (g.objectType && g.objectType.trim() !== '') {
            value = `${g.type}: ${g.objectType}`.trim();
          } else {
            value = `${g.type} #${g.id}`.trim();
          }
          if (value === '') ghostIds.push(globalId);
          else pushKey(value, globalId);
        });
      }
      break;
    }

    default: {
      ghostAll();
      break;
    }
  }

  return {
    valueGroups,
    valueLabels,
    ghostIds,
    noClassificationIds,
    notInSystemIds,
    hasMultiGroupEntity,
  };
}
