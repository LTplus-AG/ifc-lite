/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Element identity validation against the loaded models (P18, #6922).
 *
 * A finding only joins a coordination card when every element it names
 * resolves to exactly one loaded model that contains the GlobalId, under a
 * model name no other loaded model shares. Revisions and federations reuse
 * GlobalIds across models, so an element named without a model (a BCF
 * component, a linked record) that occurs in two loaded models is ambiguous
 * and is never merged on a guess.
 */

import type { FindingElement, ReviewModel } from './types.js';
import { isFullSourceSHA256 } from './portable-source-contract.js';

export type ElementResolution =
  | { state: 'resolved'; modelId: string; modelName: string; expressId: number }
  | { state: 'ambiguous'; modelNames: string[] }
  | { state: 'missing' };

/** Call-local lookup index built once per card-assembly pass so element
 * resolution avoids scanning `models` repeatedly for every finding element. */
export interface ReviewModelIndex {
  readonly models: readonly ReviewModel[];
  readonly byId: ReadonlyMap<string, ReviewModel>;
  readonly byName: ReadonlyMap<string, readonly ReviewModel[]>;
  readonly sourceIdentityCount: ReadonlyMap<string, number>;
}

export function createReviewModelIndex(models: readonly ReviewModel[]): ReviewModelIndex {
  const byId = new Map<string, ReviewModel>();
  const byName = new Map<string, ReviewModel[]>();
  const sourceIdentityCount = new Map<string, number>();
  for (const model of models) {
    if (!byId.has(model.id)) byId.set(model.id, model);
    let named = byName.get(model.name);
    if (!named) {
      named = [];
      byName.set(model.name, named);
    }
    named.push(model);
    if (isFullSourceSHA256(model.sourceIdentity)) {
      sourceIdentityCount.set(model.sourceIdentity, (sourceIdentityCount.get(model.sourceIdentity) ?? 0) + 1);
    }
  }
  return { models, byId, byName, sourceIdentityCount };
}

function finishIndexedResolution(model: ReviewModel, expressId: number, index: ReviewModelIndex): ElementResolution {
  // Legacy name-based card keys cannot distinguish two loaded models with the same name.
  // A name and GlobalId match does not prove the same source bytes or revision.
  const sameName = index.byName.get(model.name);
  if (sameName && sameName.length > 1) {
    const sourceScoped = isFullSourceSHA256(model.sourceIdentity)
      && index.sourceIdentityCount.get(model.sourceIdentity) === 1;
    if (!sourceScoped) return { state: 'ambiguous', modelNames: sameName.map(other => other.name) };
  }
  return { state: 'resolved', modelId: model.id, modelName: model.name, expressId };
}

export function resolveElementWithIndex(element: FindingElement, index: ReviewModelIndex): ElementResolution {
  // A native identity failure is authoritative; a GlobalId match must not overrule it.
  if (element.nativeUnresolved === 'ambiguous') return { state: 'ambiguous', modelNames: [] };
  if (element.nativeUnresolved === 'unmatched') return { state: 'missing' };

  let candidates: readonly ReviewModel[];
  if (element.modelId !== null) {
    const named = index.byId.get(element.modelId);
    if (named) {
      const expressId = named.expressIdOf(element.globalId);
      return expressId > 0 ? finishIndexedResolution(named, expressId, index) : { state: 'missing' };
    }
    candidates = element.modelName !== null ? (index.byName.get(element.modelName) ?? []) : [];
  } else if (element.modelName !== null) {
    candidates = index.byName.get(element.modelName) ?? [];
  } else {
    candidates = index.models;
  }

  let firstModel: ReviewModel | null = null;
  let firstExpressId = 0;
  let ambiguousNames: string[] | null = null;
  for (const model of candidates) {
    const expressId = model.expressIdOf(element.globalId);
    if (expressId > 0) {
      if (firstModel === null) {
        firstModel = model;
        firstExpressId = expressId;
      } else {
        if (ambiguousNames === null) ambiguousNames = [firstModel.name];
        ambiguousNames.push(model.name);
      }
    }
  }
  if (firstModel === null) return { state: 'missing' };
  if (ambiguousNames !== null) return { state: 'ambiguous', modelNames: ambiguousNames };
  return finishIndexedResolution(firstModel, firstExpressId, index);
}

export function resolveElement(element: FindingElement, models: readonly ReviewModel[]): ElementResolution {
  // A native identity failure is authoritative; a GlobalId match must not overrule it.
  if (element.nativeUnresolved === 'ambiguous') return { state: 'ambiguous', modelNames: [] };
  if (element.nativeUnresolved === 'unmatched') return { state: 'missing' };
  let firstModel: ReviewModel | null = null;
  let firstExpressId = 0;
  let ambiguousNames: string[] | null = null;
  if (element.modelId !== null) {
    const named = models.find(model => model.id === element.modelId);
    if (named) {
      const expressId = named.expressIdOf(element.globalId);
      if (!(expressId > 0)) return { state: 'missing' };
      firstModel = named;
      firstExpressId = expressId;
    } else if (element.modelName !== null) {
      for (const model of models) {
        if (model.name !== element.modelName) continue;
        const expressId = model.expressIdOf(element.globalId);
        if (expressId > 0) {
          if (firstModel === null) { firstModel = model; firstExpressId = expressId; }
          else {
            if (ambiguousNames === null) ambiguousNames = [firstModel.name];
            ambiguousNames.push(model.name);
          }
        }
      }
    }
  } else {
    for (const model of models) {
      if (element.modelName !== null && model.name !== element.modelName) continue;
      const expressId = model.expressIdOf(element.globalId);
      if (expressId > 0) {
        if (firstModel === null) { firstModel = model; firstExpressId = expressId; }
        else {
          if (ambiguousNames === null) ambiguousNames = [firstModel.name];
          ambiguousNames.push(model.name);
        }
      }
    }
  }
  if (firstModel === null) return { state: 'missing' };
  if (ambiguousNames !== null) return { state: 'ambiguous', modelNames: ambiguousNames };
  // Legacy name-based card keys cannot distinguish two loaded models with the same name.
  // A name and GlobalId match does not prove the same source bytes or revision.
  const hasFullHash = isFullSourceSHA256(firstModel.sourceIdentity);
  let sameNameCount = 0;
  let sameSourceCount = 0;
  for (const other of models) {
    if (other.name === firstModel.name) sameNameCount++;
    if (hasFullHash && other.sourceIdentity === firstModel.sourceIdentity) sameSourceCount++;
  }
  if (sameNameCount > 1 && !(hasFullHash && sameSourceCount === 1)) {
    return { state: 'ambiguous', modelNames: Array.from({ length: sameNameCount }, () => firstModel.name) };
  }
  return { state: 'resolved', modelId: firstModel.id, modelName: firstModel.name, expressId: firstExpressId };
}

/** Legacy name-based display/navigation key, stable only while name and GlobalId stay unchanged.
 * It does not prove source identity or revision equality across sessions. */
export function elementKey(modelName: string, globalId: string, sourceIdentity?: string): string {
  if (isFullSourceSHA256(sourceIdentity)) return `sha256:${sourceIdentity}\u001f${globalId}`;
  return `${modelName}\u001f${globalId}`;
}
