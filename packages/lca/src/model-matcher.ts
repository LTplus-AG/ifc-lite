/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Retrieve and rerank: a {@link Matcher} that shortlists KBOB entries with
 * the lexical matcher and lets a language model rank the shortlist by
 * physical plausibility for the element type. Ported from the
 * llm-lca-material-match hybrid engine.
 *
 * Every model failure throws {@link ModelMatchError}. Falling back to the
 * retriever's order without saying so would turn a spent budget or a provider
 * outage into confident-looking assignments.
 */

import { parseJsonOutput, runModelRequest, type AiTransport, type RootBudget, type UsageReceipt } from '@ifc-lite/ai';
import type { LcaDataset, LcaMaterial } from './dataset.js';
import { admissible, lexicalMatch, type MatchCandidate, type Matcher, type MatchQuery } from './match.js';
import { hintedGroups } from './hints.js';

export interface ModelMatcherOptions {
  model: string;
  /** An OpenAI-compatible or host transport, e.g. `chatCompletionsTransport` from `@ifc-lite/ai/chat-completions`. */
  transport: AiTransport<string>;
  /** Shared by every match of one run; a refused request throws. */
  budget: RootBudget;
  /** Per request. Default 60 s. */
  timeoutMs?: number;
  onReceipt?: (receipt: UsageReceipt) => void;
}

export type ModelMatchFailure = 'refused' | 'timeout' | 'error' | 'truncated' | 'invalid-output';

export class ModelMatchError extends Error {
  readonly name = 'ModelMatchError';
  constructor(
    readonly kind: ModelMatchFailure,
    readonly materialName: string,
    message: string,
  ) {
    super(`matching '${materialName}': ${message}`);
  }
}

/** Entries the lexical stage passes to the model, and the most candidates a match returns. */
const SHORTLIST = 15;

const SYSTEM = [
  'You are a building-materials expert matching materials authored in BIM models to entries of the Swiss KBOB life cycle inventory.',
  'Given the authored material name, the IFC element type and a numbered list of KBOB entries, rank the entries from most to least physically plausible match.',
  'Authored names may be German, French, English or Dutch and may carry tool noise such as ids, prefixes or colour codes.',
  'Score each ranked entry 0-1 for how confident you are that it is the right inventory entry. Leave out entries that cannot be right.',
  // Spelled out for transports without structured output.
  'Answer with JSON only, no prose: {"ranking": [{"candidate": <entry number>, "score": <0-1>}]}.',
].join(' ');

// Receipts keep only [A-Za-z0-9._-]; bump it with SYSTEM, OUTPUT_SCHEMA or the prompt layout.
const PROMPT_VERSION = 'lca-rerank.v3';

const OUTPUT_SCHEMA = {
  name: 'kbob_ranking',
  schema: {
    type: 'object',
    properties: {
      ranking: {
        type: 'array',
        items: {
          type: 'object',
          properties: { candidate: { type: 'integer' }, score: { type: 'number' } },
          required: ['candidate', 'score'],
          additionalProperties: false,
        },
      },
    },
    required: ['ranking'],
    additionalProperties: false,
  },
} as const;

/**
 * Below this best lexical score the shortlist is the element type's KBOB
 * groups (or the whole edition), so a name the lexical stage cannot read
 * still reaches the model.
 */
const WIDEN_BELOW = 0.5;

/** Output ceiling for one ranking: a few dozen short objects. */
const MAX_OUTPUT_TOKENS = 1024;

/** JSON-quoted, with the line separators JSON leaves raw escaped too: a name adds no prompt line. */
const quoted = (text: string) => JSON.stringify(text).replace(/[\u0085\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);

function describe(m: LcaMaterial): string {
  return `${m.code} ${m.name.de} [${m.group.de}; per ${m.unit}]`;
}

const byCode = new WeakMap<LcaDataset, ReadonlyMap<string, LcaMaterial>>();

function materialsByCode(dataset: LcaDataset): ReadonlyMap<string, LcaMaterial> {
  let map = byCode.get(dataset);
  if (!map) byCode.set(dataset, (map = new Map(dataset.materials.map((m) => [m.code, m]))));
  return map;
}

function shortlistFor(query: MatchQuery, dataset: LcaDataset): readonly LcaMaterial[] {
  const retrieved = lexicalMatch(query, dataset, SHORTLIST);
  const materials = materialsByCode(dataset);
  const first = retrieved.flatMap((c) => materials.get(c.code) ?? []);
  if ((retrieved[0]?.score ?? 0) >= WIDEN_BELOW) return first;
  // The retrieved entries first, so an off-hint hit below the threshold is
  // kept; then what the name's negations leave in the element type's groups,
  // or in the whole edition.
  const left = admissible(query.name, dataset);
  const inHinted = hintedGroups(query.ifcType);
  // A hint the negations emptied stays empty, not the whole edition; a
  // dataset with nothing under the hinted groups widens to all it has.
  const hintCovers = inHinted !== undefined && dataset.materials.some((m) => inHinted(m.code));
  const widened = hintCovers ? left.filter((m) => inHinted(m.code)) : left;
  const codes = new Set(first.map((m) => m.code));
  return [...first, ...widened.filter((m) => !codes.has(m.code))];
}

function parseRanking(text: string, shortlist: readonly LcaMaterial[], materialName: string): MatchCandidate[] {
  const parsed = parseJsonOutput(text);
  if (!parsed.ok) throw new ModelMatchError('invalid-output', materialName, parsed.message);
  const ranking = parsed.value !== null && typeof parsed.value === 'object' ? (parsed.value as { ranking?: unknown }).ranking : undefined;
  if (!Array.isArray(ranking)) throw new ModelMatchError('invalid-output', materialName, 'no ranking array');
  const seen = new Set<string>();
  const out: MatchCandidate[] = [];
  for (const item of ranking) {
    const { candidate, score } = (item ?? {}) as { candidate?: unknown; score?: unknown };
    const material = typeof candidate === 'number' && Number.isInteger(candidate) ? shortlist[candidate - 1] : undefined;
    // An unknown number or a repeat is the model's mistake; skip it rather than guess.
    if (!material || seen.has(material.code) || typeof score !== 'number' || !Number.isFinite(score)) continue;
    seen.add(material.code);
    out.push({ code: material.code, score: Math.min(1, Math.max(0, score)) });
  }
  // A ranking with items, none of them readable, is unreadable output, not "no match".
  if (out.length === 0 && ranking.length > 0) throw new ModelMatchError('invalid-output', materialName, 'no ranking item names a listed entry with a numeric score');
  return out.sort((a, b) => b.score - a.score);
}

/** Returns at most {@link SHORTLIST} (15) candidates a match, whatever `topK` asks. */
export function modelMatcher(options: ModelMatcherOptions): Matcher {
  const { model, transport, budget, timeoutMs = 60_000, onReceipt } = options;
  return {
    async match(query, dataset, topK, signal) {
      if (!Number.isInteger(topK) || topK < 0) throw new RangeError(`topK must be an integer >= 0, got ${topK}`);
      // A cancelled caller hears so, also where no request would be sent.
      signal?.throwIfAborted();
      // A paid request whose answer would be sliced away.
      if (topK === 0) return [];
      const limit = Math.min(topK, SHORTLIST);
      const candidates = shortlistFor(query, dataset);
      if (candidates.length === 0) return [];
      const ifcType = query.ifcType?.trim();
      const prompt = [
        // Quoted, so a name cannot add lines that read as instructions or entries.
        `Authored material name: ${quoted(query.name)}`,
        `IFC element type: ${ifcType ? quoted(ifcType) : 'unknown'}`,
        '',
        'KBOB entries:',
        ...candidates.map((m, i) => `${i + 1}. ${describe(m)}`),
        '',
        // Keeps a widened list of hundreds of entries under the output ceiling.
        `Rank at most ${limit} entries.`,
      ].join('\n');
      const outcome = await runModelRequest(
        {
          model,
          route: 'lca-match',
          transport,
          budget,
          messages: [prompt],
          system: SYSTEM,
          outputSchema: OUTPUT_SCHEMA,
          prepareInput: () => JSON.stringify({ messages: [prompt], system: SYSTEM, outputSchema: OUTPUT_SCHEMA }),
          promptVersion: PROMPT_VERSION,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          routeCeiling: MAX_OUTPUT_TOKENS,
          timeoutMs,
          signal,
        },
        { onReceipt },
      );
      switch (outcome.kind) {
        case 'completed':
          return parseRanking(outcome.text, candidates, query.name).slice(0, limit);
        case 'cancelled':
          // Surface the caller's own reason, as `matchMaterials` does for its batch.
          signal?.throwIfAborted();
          throw new ModelMatchError('error', query.name, 'request cancelled');
        case 'truncated':
          throw new ModelMatchError('truncated', query.name, `output stopped at the ceiling (${outcome.finishReason})`);
        case 'timeout':
          // The effective timer. A timeout before the hand-off carries no provenance,
          // so the fallback clamps the way @ifc-lite/ai's requestTimeoutMs does.
          const effective = outcome.receipt.provenance?.timeoutMs
            ?? (Number.isFinite(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 2_147_483_647 ? Math.trunc(timeoutMs) : 1);
          throw new ModelMatchError('timeout', query.name, `no answer within ${effective} ms`);
        case 'error':
          throw new ModelMatchError('error', query.name, outcome.message);
        case 'refused':
          throw new ModelMatchError('refused', query.name, outcome.reason === 'budget-exhausted' ? 'the AI budget is spent' : outcome.message);
      }
    },
  };
}
