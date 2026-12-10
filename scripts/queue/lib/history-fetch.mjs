/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The GitHub reads behind `collect-history.mjs` (build plan C-10). Every call
 * goes through `GhCache` (GET / GraphQL query only, cached on disk).
 */

import { pool } from './gh-cache.mjs';
import {
  KEEP_LABELS,
  PR_CHECKS,
  QUEUE_DRAFT_PREFIX,
  QUEUE_LABELS,
  cancelledAttempt,
  compactRun,
  draftHistory,
  foldConclusion,
  foldStatus,
  headsFromCommits,
  iso,
  latestCheck,
  ms,
  parseQueueDraft,
} from './history-normalize.mjs';

const SEARCH = `query($q:String!,$after:String){search(query:$q,type:ISSUE,first:100,after:$after){
  pageInfo{hasNextPage endCursor}
  nodes{... on PullRequest{number title body headRefName createdAt closedAt merged state author{login}}}}}`;

/** Paths kept per PR: singleton paths (ceilings) and changesets. */
const KEEP_PATH = /^(tests\/perf-ratchets\/|\.changeset\/)/;

async function search(gh, q) {
  const out = [];
  let after = null;
  for (;;) {
    const res = await gh.graphql(SEARCH, { q, after });
    out.push(...res.data.search.nodes);
    if (!res.data.search.pageInfo.hasNextPage) break;
    after = res.data.search.pageInfo.endCursor;
  }
  return out;
}

const day = (t) => iso(t).slice(0, 10);

export async function collectQueueDrafts(gh, { owner, name, from, to }) {
  const nodes = await search(gh, `repo:${owner}/${name} is:pr head:${QUEUE_DRAFT_PREFIX} updated:>=${day(from)} created:<=${day(to)}`);
  return nodes
    .filter((n) => n.headRefName?.startsWith(QUEUE_DRAFT_PREFIX) && n.author?.login === 'mergify')
    .map((n) => ({
      number: n.number,
      headRef: n.headRefName,
      createdAt: ms(n.createdAt),
      closedAt: ms(n.closedAt),
      ...parseQueueDraft(n.title, n.body),
      runs: [],
    }))
    .filter((d) => d.createdAt <= to && (d.closedAt === null || d.closedAt >= from));
}

/** Test runs on queue drafts, listed in 6-hour slices (the runs API caps a listing at 1000). */
export async function collectQueueRuns(gh, { owner, name, from, to, prefix, log }) {
  const SLICE = 6 * 3600_000;
  const runs = [];
  for (let a = from; a < to; a += SLICE) {
    const b = Math.min(a + SLICE, to);
    const range = `${iso(a).slice(0, 19)}Z..${iso(b).slice(0, 19)}Z`;
    for (let page = 1; ; page += 1) {
      const res = await gh.get(
        `repos/${owner}/${name}/actions/workflows/test.yml/runs?event=pull_request&created=${encodeURIComponent(range)}&per_page=100&page=${page}`,
      );
      if (res.total_count > 1000) log(`warning: ${range} has ${res.total_count} runs; the API returns at most 1000`);
      runs.push(...res.workflow_runs.filter((r) => r.head_branch?.startsWith(prefix)));
      if (res.workflow_runs.length < 100) break;
    }
  }
  const unique = [...new Map(runs.map((r) => [r.id, r])).values()];
  let done = 0;
  return pool(unique, 8, async (run) => {
    // A cancelled run (superseded on the same draft, or the draft closed) has
    // no verdict; its run-level record is enough and saves a jobs call.
    if (run.conclusion === 'cancelled') return { headRef: run.head_branch, attempts: [cancelledAttempt(run)] };
    const jobs = [];
    for (let page = 1; ; page += 1) {
      const res = await gh.get(`repos/${owner}/${name}/actions/runs/${run.id}/jobs?filter=all&per_page=100&page=${page}`);
      jobs.push(...res.jobs);
      if (res.jobs.length < 100) break;
    }
    done += 1;
    if (done % 100 === 0) log(`  jobs read for ${done}/${unique.length} runs`);
    return { headRef: run.head_branch, attempts: compactRun(run, jobs) };
  });
}

const LIGHT_FIELDS = `number mergedAt mergedBy{login}
  timelineItems(first:100,itemTypes:[LABELED_EVENT,UNLABELED_EVENT]){nodes{__typename
    ... on LabeledEvent{label{name}} ... on UnlabeledEvent{label{name}}}}`;

const DEEP = `query($owner:String!,$name:String!,$n:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$n){
  number headRefName isCrossRepository isDraft createdAt closedAt mergedAt mergedBy{login} mergeCommit{oid}
  files(first:100){nodes{path}}
  reviewThreads(first:100){nodes{isResolved first:comments(first:1){nodes{createdAt}} last:comments(last:1){nodes{createdAt}}}}
  timelineItems(first:250,after:$after,itemTypes:[LABELED_EVENT,UNLABELED_EVENT,READY_FOR_REVIEW_EVENT,CONVERT_TO_DRAFT_EVENT,HEAD_REF_FORCE_PUSHED_EVENT,PULL_REQUEST_COMMIT]){
    pageInfo{hasNextPage endCursor}
    nodes{__typename
      ... on LabeledEvent{createdAt label{name}} ... on UnlabeledEvent{createdAt label{name}}
      ... on ReadyForReviewEvent{createdAt} ... on ConvertToDraftEvent{createdAt}
      ... on HeadRefForcePushedEvent{createdAt afterCommit{oid}}
      ... on PullRequestCommit{commit{oid}}}}}}}`;

/**
 * Check runs per PR check, aliased under each check suite. (`checkSuites`'
 * own `filterBy.checkName` matches nothing here; the run-level filter works.)
 */
function checkAliases() {
  return PR_CHECKS.map((c, i) => `k${i}:checkRuns(first:3,filterBy:{checkName:${JSON.stringify(c)}}){nodes{status conclusion startedAt completedAt}}`).join('\n');
}

const repoSel = (owner, name) => `repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)})`;

/** Pass 1 (cheap): which commits CI saw at all, i.e. were a PR head at some point. */
async function seenByCi(gh, owner, name, oids) {
  const seen = [];
  for (let i = 0; i < oids.length; i += 25) {
    const chunk = oids.slice(i, i + 25);
    const body = chunk
      .map((oid, j) => `c${j}:object(oid:${JSON.stringify(oid)}){... on Commit{checkSuites(first:1){totalCount} status{state}}}`)
      .join('\n');
    const res = await gh.graphql(`query{${repoSel(owner, name)}{${body}}}`);
    chunk.forEach((oid, j) => {
      const c = res.data.repository[`c${j}`];
      if (c && (c.checkSuites.totalCount > 0 || c.status)) seen.push(oid);
    });
  }
  return seen;
}

const commitBody = (oid, j) => `c${j}:object(oid:${JSON.stringify(oid)}){... on Commit{oid
  suites:checkSuites(first:60){nodes{createdAt ${checkAliases()}}}
  status{contexts{context state createdAt}}}}`;

/**
 * Runs the pass-2 query for `chunk`; when GitHub refuses it for its resource
 * limits, asks again one commit at a time. Returns `{ c0, c1, ... }`.
 */
async function checksQuery(gh, owner, name, chunk, body) {
  try {
    return (await gh.graphql(`query{${repoSel(owner, name)}{${body}}}`)).data.repository;
  } catch (err) {
    const text = `${err?.message ?? ''}${err?.stdout ?? ''}`;
    // Offline replays of a collection that fell back hit the per-commit cache entries.
    if (chunk.length === 1 || !/Resource limits|offline and not cached/.test(text)) throw err;
    const out = {};
    for (let j = 0; j < chunk.length; j += 1) {
      const one = await gh.graphql(`query{${repoSel(owner, name)}{${commitBody(chunk[j], 0)}}}`);
      out[`c${j}`] = one.data.repository.c0;
    }
    return out;
  }
}

/** Pass 2: for head commits, the first CI reaction and the PR checks readiness reads. */
async function commitChecks(gh, owner, name, oids) {
  const out = [];
  for (let i = 0; i < oids.length; i += 3) {
    const chunk = oids.slice(i, i + 3);
    const body = chunk.map(commitBody).join('\n');
    const res = await checksQuery(gh, owner, name, chunk, body);
    chunk.forEach((oid, j) => {
      const c = res[`c${j}`];
      if (!c) return;
      const statuses = c.status?.contexts ?? [];
      const checks = {};
      PR_CHECKS.forEach((check, k) => {
        const runs = (c.suites?.nodes ?? []).flatMap((s) => s[`k${k}`]?.nodes ?? []).map((r) => ({
          startedAt: ms(r.startedAt),
          completedAt: r.status === 'COMPLETED' ? ms(r.completedAt) : null,
          conclusion: foldConclusion(r.status, r.conclusion),
        }));
        for (const s of statuses.filter((x) => x.context === check)) {
          const folded = foldStatus(s.state);
          runs.push({ startedAt: ms(s.createdAt), completedAt: folded === 'pending' ? null : ms(s.createdAt), conclusion: folded });
        }
        const latest = latestCheck(runs);
        if (latest) checks[check] = latest;
      });
      const suiteTimes = (c.suites?.nodes ?? []).map((s) => ms(s.createdAt));
      const statusTimes = statuses.map((s) => ms(s.createdAt));
      out.push({
        oid,
        firstSuiteAt: suiteTimes.length ? Math.min(...suiteTimes) : null,
        firstStatusAt: statusTimes.length ? Math.min(...statusTimes) : null,
        checks,
      });
    });
  }
  return out;
}

async function deepPr(gh, owner, name, n) {
  let pr = null;
  const items = [];
  let after = null;
  for (;;) {
    const res = await gh.graphql(DEEP, { owner, name, n, after });
    pr = res.data.repository.pullRequest;
    items.push(...pr.timelineItems.nodes);
    if (!pr.timelineItems.pageInfo.hasNextPage) break;
    after = pr.timelineItems.pageInfo.endCursor;
  }
  const labels = items
    .filter((x) => (x.__typename === 'LabeledEvent' || x.__typename === 'UnlabeledEvent') && x.label && KEEP_LABELS.has(x.label.name))
    .map((x) => ({ t: ms(x.createdAt), label: x.label.name, add: x.__typename === 'LabeledEvent' }));
  const toggles = items
    .filter((x) => x.__typename === 'ReadyForReviewEvent' || x.__typename === 'ConvertToDraftEvent')
    .map((x) => ({ t: ms(x.createdAt), draft: x.__typename === 'ConvertToDraftEvent' }));
  const oids = [];
  for (const x of items) {
    if (x.__typename === 'PullRequestCommit' && x.commit) oids.push(x.commit.oid);
    if (x.__typename === 'HeadRefForcePushedEvent' && x.afterCommit) oids.push(x.afterCommit.oid);
  }
  const unique = [...new Set(oids)].slice(-80);
  const heads = headsFromCommits(await commitChecks(gh, owner, name, await seenByCi(gh, owner, name, unique)));
  return {
    number: pr.number,
    headRef: pr.headRefName,
    isFork: pr.isCrossRepository,
    createdAt: ms(pr.createdAt),
    closedAt: ms(pr.closedAt),
    mergedAt: ms(pr.mergedAt),
    mergedBy: pr.mergedBy?.login ?? null,
    mergeCommit: pr.mergeCommit?.oid ?? null,
    files: pr.files.nodes.map((f) => f.path).filter((p) => KEEP_PATH.test(p)),
    labels: labels.sort((a, b) => a.t - b.t),
    draft: draftHistory(ms(pr.createdAt), pr.isDraft, toggles),
    heads,
    lastCommit: unique[unique.length - 1] ?? null,
    threads: pr.reviewThreads.nodes.map((t) => ({
      openedAt: ms(t.first.nodes[0]?.createdAt),
      resolved: t.isResolved,
      lastCommentAt: ms(t.last.nodes[0]?.createdAt),
    })),
  };
}

export async function collectPrs(gh, { owner, name, from, to, log }) {
  const all = await search(gh, `repo:${owner}/${name} is:pr updated:>=${day(from)} created:<=${day(to)}`);
  const candidates = all.filter((n) => !n.headRefName?.startsWith(QUEUE_DRAFT_PREFIX)).map((n) => n.number);
  log(`PRs updated in the window (excluding queue drafts): ${candidates.length}`);
  const keep = [];
  for (let i = 0; i < candidates.length; i += 25) {
    const chunk = candidates.slice(i, i + 25);
    const body = chunk.map((n) => `p${n}:pullRequest(number:${n}){${LIGHT_FIELDS}}`).join('\n');
    const res = await gh.graphql(`query{${repoSel(owner, name)}{${body}}}`);
    for (const n of chunk) {
      const p = res.data.repository[`p${n}`];
      const labelled = p.timelineItems.nodes.some((x) => x.label && QUEUE_LABELS.includes(x.label.name));
      if (labelled || p.mergedBy?.login === 'mergify') keep.push(n);
    }
  }
  let done = 0;
  // One PR at a time: the commit-check queries are heavy, and GitHub caps GraphQL points per minute.
  return pool(keep, 1, async (n) => {
    const pr = await deepPr(gh, owner, name, n);
    done += 1;
    if (done % 25 === 0) log(`  deep-read ${done}/${keep.length} PRs`);
    return pr;
  });
}
