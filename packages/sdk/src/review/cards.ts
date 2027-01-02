/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Coordination cards (P18, #6922): findings that refer to exactly the same
 * set of validated elements form one card. Cards are not transitive clusters:
 * a clash between A and B is its own card, and links to the card of findings
 * on A alone as *related* instead of absorbing it, so no finding is ever in
 * two cards and one busy element cannot swallow the whole model.
 *
 * A finding with any element that does not resolve to exactly one loaded
 * model (ambiguous, missing, or unresolved by its native source) is never
 * merged: it gets a card of its own marked unvalidated.
 */

import {
  createReviewModelIndex,
  elementKey,
  resolveElementWithIndex,
  type ElementResolution,
  type ReviewModelIndex,
} from './identity.js';
import type { FindingElement, FindingSourceKind, ReviewFinding, ReviewModel, ReviewMessage } from './types.js';

export interface CardElement extends FindingElement {
  /** Durable key when validated; null otherwise. */
  key: string | null;
  resolution: ElementResolution['state'];
  /** Live express id in `resolvedModelId` when validated. */
  expressId: number | null;
  resolvedModelId: string | null;
}

/**
 * `current`: an analysis observes it now. `not-evaluated`: only historical
 * evidence, and no complete compatible run looked again. `resolution-candidate`:
 * only historical evidence, every item re-examined by a complete current run
 * and no longer observed; a human decides. `record`: only coordination records (BCF topics or saved grouping receipts).
 */
export type CardState = 'current' | 'not-evaluated' | 'resolution-candidate' | 'record';

export interface CoordinationCard<Message extends ReviewMessage = ReviewMessage> {
  /** Durable identity: the sorted validated element keys, or the single finding for an unvalidated card. */
  key: string;
  identity: 'validated' | 'unvalidated';
  elements: CardElement[];
  findings: ReviewFinding<Message>[];
  sources: FindingSourceKind[];
  state: CardState;
  /** BCF topic GUIDs among the findings. */
  topics: string[];
  /** Cards sharing at least one validated element with this one. */
  related: string[];
  disciplines: string[];
  storeys: string[];
  models: string[];
}

/** Each total counts a different thing; none is derived from another. */
export interface ReviewTotals {
  uniqueElements: number;
  unverifiedElements: number;
  currentFindings: number;
  historicalFindings: number;
  cards: number;
  topics: number;
}

const ANALYSIS_CURRENT = new Set(['observed', 'new', 'persistent', 'changed']);

function cardState<Message extends ReviewMessage>(findings: readonly ReviewFinding<Message>[]): CardState {
  let hasHistorical = false;
  let allNoLongerObserved = true;
  for (const finding of findings) {
    if (finding.source !== 'bcf' && ANALYSIS_CURRENT.has(finding.lifecycle)) return 'current';
    if (finding.lifecycle !== 'record') {
      hasHistorical = true;
      // A partial or missing re-run leaves at least one item not evaluated, which blocks a resolution candidate.
      if (finding.lifecycle !== 'no-longer-observed') allNoLongerObserved = false;
    }
  }
  if (!hasHistorical) return 'record';
  return allNoLongerObserved ? 'resolution-candidate' : 'not-evaluated';
}

const STATE_ORDER: Record<CardState, number> = { current: 0, 'not-evaluated': 1, 'resolution-candidate': 2, record: 3 };

function validatedCardKey(elements: readonly CardElement[]): string {
  if (elements.length === 1) {
    return elements[0]?.key ?? '';
  }
  if (elements.length === 2) {
    const k0 = elements[0]?.key ?? '';
    const k1 = elements[1]?.key ?? '';
    return k0 === k1 ? k0 : (k0 < k1 ? `${k0}\n${k1}` : `${k1}\n${k0}`);
  }
  const uniqueKeys = new Set<string>();
  for (const element of elements) {
    if (element.key !== null) uniqueKeys.add(element.key);
  }
  const sorted = [...uniqueKeys];
  if (sorted.length > 1) sorted.sort();
  return sorted.join('\n');
}

function relatedCardKeys(
  key: string,
  elements: ReadonlyMap<string, CardElement>,
  byElement: ReadonlyMap<string, readonly string[]>,
): string[] {
  let singleList: readonly string[] | null = null;
  let multiSet: Set<string> | null = null;
  for (const elementId of elements.keys()) {
    const list = byElement.get(elementId);
    if (!list || list.length <= 1) continue;
    if (multiSet !== null) {
      for (const other of list) if (other !== key) multiSet.add(other);
    } else if (singleList === null) {
      singleList = list;
    } else {
      multiSet = new Set<string>();
      for (const other of singleList) if (other !== key) multiSet.add(other);
      for (const other of list) if (other !== key) multiSet.add(other);
    }
  }
  if (multiSet !== null) {
    const related = [...multiSet];
    if (related.length > 1) related.sort();
    return related;
  }
  if (singleList !== null) {
    const related: string[] = [];
    for (const other of singleList) if (other !== key) related.push(other);
    return related;
  }
  return [];
}

export function buildCards<Message extends ReviewMessage>(
  findings: readonly ReviewFinding<Message>[],
  models: readonly ReviewModel[],
): { cards: CoordinationCard<Message>[]; totals: ReviewTotals } {
  if (findings.length === 0) {
    return {
      cards: [],
      totals: { uniqueElements: 0, unverifiedElements: 0, currentFindings: 0, historicalFindings: 0, cards: 0, topics: 0 },
    };
  }
  const modelIndex: ReviewModelIndex = createReviewModelIndex(models);
  const groups = new Map<string, { identity: CoordinationCard<Message>['identity']; elements: Map<string, CardElement>; findings: ReviewFinding<Message>[] }>();
  for (const finding of findings) {
    const elements: CardElement[] = [];
    let validated = finding.elements.length > 0;
    for (const element of finding.elements) {
      const resolution = resolveElementWithIndex(element, modelIndex);
      if (resolution.state !== 'resolved') {
        validated = false;
        elements.push({ ...element, key: null, resolution: resolution.state, expressId: null, resolvedModelId: null });
      } else {
        const sourceIdentity = modelIndex.byId.get(resolution.modelId)?.sourceIdentity;
        elements.push({
          ...element,
          modelName: resolution.modelName,
          key: elementKey(resolution.modelName, element.globalId, sourceIdentity),
          resolution: 'resolved',
          expressId: resolution.expressId,
          resolvedModelId: resolution.modelId,
        });
      }
    }
    const key = validated ? validatedCardKey(elements) : `finding:${finding.id}`;
    let group = groups.get(key);
    if (!group) {
      group = { identity: validated ? 'validated' : 'unvalidated', elements: new Map<string, CardElement>(), findings: [] };
      groups.set(key, group);
    }
    for (const element of elements) {
      const id = element.key ?? `${element.modelName ?? ''}\u001f${element.globalId}`;
      if (!group.elements.has(id)) group.elements.set(id, element);
    }
    group.findings.push(finding);
  }
  const byElement = new Map<string, string[]>();
  for (const [key, group] of groups) {
    if (group.identity !== 'validated') continue;
    for (const elementId of group.elements.keys()) {
      let list = byElement.get(elementId);
      if (!list) {
        list = [];
        byElement.set(elementId, list);
      }
      list.push(key);
    }
  }
  for (const list of byElement.values()) {
    if (list.length > 1) list.sort();
  }
  const cards: CoordinationCard<Message>[] = [];
  for (const [key, group] of groups) {
    const related = group.identity === 'validated' ? relatedCardKeys(key, group.elements, byElement) : [];
    const elements = [...group.elements.values()];
    const sourcesSet = new Set<FindingSourceKind>();
    const topicsSet = new Set<string>();
    const disciplinesSet = new Set<string>();
    const storeysSet = new Set<string>();
    for (const finding of group.findings) {
      sourcesSet.add(finding.source);
      if (finding.evidence.kind === 'bcf') topicsSet.add(finding.evidence.topicGuid);
      for (const discipline of finding.disciplines) disciplinesSet.add(discipline);
      for (const storey of finding.storeys) storeysSet.add(storey);
    }
    const modelsSet = new Set<string>();
    for (const element of elements) {
      if (element.modelName) modelsSet.add(element.modelName);
    }
    const disciplines = [...disciplinesSet];
    if (disciplines.length > 1) disciplines.sort();
    const storeys = [...storeysSet];
    if (storeys.length > 1) storeys.sort();
    const cardModels = [...modelsSet];
    if (cardModels.length > 1) cardModels.sort();
    cards.push({
      key,
      identity: group.identity,
      elements,
      findings: group.findings,
      sources: [...sourcesSet],
      state: cardState(group.findings),
      topics: [...topicsSet],
      related,
      disciplines,
      storeys,
      models: cardModels,
    });
  }
  if (cards.length > 1) {
    cards.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || b.sources.length - a.sources.length
      || b.findings.length - a.findings.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
  return { cards, totals: totalsForCards(cards) };
}

/** Totals for the exact cards included in an action, independently of workspace filters. */
export function totalsForCards<Message extends ReviewMessage>(cards: readonly CoordinationCard<Message>[]): ReviewTotals {
  const validatedElements = new Set<string>();
  const unverifiedElements = new Set<string>();
  const topics = new Set<string>();
  let currentFindings = 0;
  let historicalFindings = 0;
  for (const card of cards) {
    for (const element of card.elements) {
      if (element.key) validatedElements.add(element.key);
      else unverifiedElements.add(`${element.modelName ?? ''}\u001f${element.globalId}`);
    }
    for (const finding of card.findings) {
      if (finding.lifecycle === 'record') continue;
      if (finding.run.temporal === 'current') currentFindings++;
      else if (finding.run.temporal === 'historical') historicalFindings++;
    }
    for (const topic of card.topics) topics.add(topic);
  }
  return {
    uniqueElements: validatedElements.size,
    unverifiedElements: unverifiedElements.size,
    currentFindings,
    historicalFindings,
    cards: cards.length,
    topics: topics.size,
  };
}
