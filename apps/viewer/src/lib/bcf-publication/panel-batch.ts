/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Publish all changes" (#16003): the topic panel's own publish, one topic
 * after another. Every write keeps its lock, conflict check and open decision
 * from `publishPanelTopic`; this only orders the topics and counts the results.
 */

import type { BCFTopic } from '@ifc-lite/bcf';
import { sameBcfTopicContent } from '../bcf-topic-number.js';
import type { PublicationConnection } from './outbox-dispatch.js';
import type { PreflightIssue } from './outbox-preflight.js';
import { publishPanelTopic, type PanelResult, type PanelSource } from './panel-topic.js';

/** Why the topics after this point were not tried: they would have met the same obstacle. */
export type PanelBatchStop = 'target' | 'storage' | 'connection';

export interface PanelBatchProblem {
  guid: string;
  title: string;
  kind: 'refused' | 'decision';
  /** Preflight refusals. Other reasons are in the topic's outbox entry. */
  issues: readonly PreflightIssue[];
}

export interface PanelBatchOutcome {
  published: number;
  problems: PanelBatchProblem[];
  /** Local changes the panel does not send, for example a comment. */
  local: number;
  /** Edited or deleted after the click, so the authorized version is out of date. */
  changed: number;
  /** Left over when the batch stopped. */
  remaining: number;
  stopped?: PanelBatchStop;
}

export interface PanelBatchProgress { current: number; total: number }

export interface PanelBatchOptions {
  /** The run, the project and the account are still the ones the user clicked for. */
  isLive: () => boolean;
  /** The topic as it is now; undefined once deleted. */
  currentTopic: (guid: string) => BCFTopic | undefined;
  onProgress?: (progress: PanelBatchProgress) => void;
}

type TopicOutcome = { kind: 'published' | 'refused' | 'decision' | 'local' | 'unsent'; stop?: PanelBatchStop };

/** One topic's result, worst news first: `published` only when nothing of it is open. */
function readResult(result: PanelResult): TopicOutcome {
  if (result === 'unchanged') return { kind: 'local' };
  if (result === 'decision') return { kind: 'decision' };
  if (result === 'storage' || result === 'target') return { kind: 'unsent', stop: result };
  if (result.uncertain.length > 0) return { kind: 'decision', stop: 'connection' };
  if (result.blocked.length > 0) return { kind: 'decision' };
  // Storage refused after a request may have left, so its result is not on record.
  if (result.stopped === 'storage') return { kind: result.sent > 0 ? 'decision' : 'unsent', stop: 'storage' };
  if (result.stopped === 'target' || result.stopped === 'aborted') return { kind: 'unsent', stop: 'target' };
  if (result.stopped === 'preflight' || result.failed.length > 0) return { kind: 'refused' };
  if (result.waiting.length > 0) return { kind: 'unsent', stop: 'connection' };
  // Another tab took the staged entry over; its record has the result.
  return { kind: result.receipts.length > 0 ? 'published' : 'decision' };
}

/** The outcome of a batch that could not start. */
export function unsentBatch(count: number, stopped: PanelBatchStop): PanelBatchOutcome {
  return { published: 0, problems: [], local: 0, changed: 0, remaining: count, stopped };
}

/**
 * Publish each topic as it was when the user clicked. A refusal or a conflict
 * concerns one topic, so the batch goes on. A lost connection, a changed
 * account or refused storage stops it before the next request.
 */
export async function publishPanelTopics(source: PanelSource, topics: readonly BCFTopic[], connection: PublicationConnection,
  { isLive, currentTopic, onProgress }: PanelBatchOptions): Promise<PanelBatchOutcome> {
  const outcome: PanelBatchOutcome = { published: 0, problems: [], local: 0, changed: 0, remaining: 0 };
  for (const [index, topic] of topics.entries()) {
    // The create's receipt gives the topic its server number, which replaces the object before its comments are sent.
    const isCurrent = () => {
      const current = currentTopic(topic.guid);
      return !!current && sameBcfTopicContent(current, topic);
    };
    let result: TopicOutcome;
    let issues: readonly PreflightIssue[] = [];
    if (!isLive()) result = { kind: 'unsent', stop: 'target' };
    else if (!isCurrent()) { outcome.changed += 1; continue; }
    else {
      onProgress?.({ current: index + 1, total: topics.length });
      try {
        // No abort signal: a request cut off half-way has an unknown outcome. `isLive` stops the ones not sent yet.
        const answer = await publishPanelTopic(source, topic, connection, undefined, () => isLive() && isCurrent());
        result = readResult(answer);
        if (typeof answer === 'object') issues = answer.preflight?.issues ?? [];
      } catch (error) {
        console.warn('[BCF publish all] A topic could not be checked; stopping', error);
        result = { kind: 'unsent', stop: 'connection' };
      }
      if (result.stop === 'target' && isLive() && !isCurrent()) { outcome.changed += 1; continue; }
    }
    if (result.kind === 'published' || result.kind === 'local') outcome[result.kind] += 1;
    else if (result.kind !== 'unsent') outcome.problems.push({ guid: topic.guid, title: topic.title, kind: result.kind, issues });
    if (result.stop) {
      outcome.stopped = result.stop;
      outcome.remaining = topics.length - index - (result.kind === 'unsent' ? 0 : 1);
      break;
    }
  }
  return outcome;
}
