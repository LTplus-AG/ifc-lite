/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The workflow-change gate end to end through `runTick` (read stub → `step`
 * → journal → `apply` against a fake GitHub). The live sandbox cannot
 * exercise it: its push ruleset blocks workflow edits and the App has no
 * `workflows` permission, so a PR touching `.github/workflows/**` never
 * reaches the queue there. This replays what would happen on ifc-lite.
 */

import { describe, expect, it } from 'vitest';

import { WORKFLOW_HOLD_REASON } from '../../src/core/readiness.js';
import type { Command, DoMemory, PrState, World } from '../../src/core/world.js';
import type { ReadWorldOptions, ReadWorldResult } from '../../src/github/read-world.js';
import { runTick, type TickDeps, type TickReport } from '../../src/runtime/tick.js';
import { API, REPO, harness, sha, type FakeGitHub, type RecordedRequest } from '../github/fake-github.js';
import { MAIN, T0, memory, pr, world } from '../helpers.js';
import { MemoryStorage } from './doubles.js';

const WF = pr(7, { changesFiles: ['.github/workflows/test.yml', 'packages/x/src/index.ts'] });

function approve(id: number, author: string, atHead: string, over: Partial<Command> = {}): Command {
  return { commentId: id, target: 7, author, authorCanWrite: true, body: '/queue approve-workflows', grokRun: null, createdAt: T0 + id, prHeadSha: atHead, ...over };
}

/** Enough of the Git Data API for one single-entry batch build, plus checks and comments. */
function scriptGit(gh: FakeGitHub): void {
  const refs = new Map<string, string>();
  gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
  gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
  gh.on('GET', `${API}/git/commits/${MAIN}`, { status: 200, body: { sha: MAIN, tree: { sha: 'tree-main' }, parents: [] } });
  gh.on('GET', /\/git\/ref\/heads\//, (req: RecordedRequest) => {
    const at = refs.get(`refs/heads/${req.path.split('/git/ref/heads/')[1]}`);
    return at === undefined ? { status: 404, body: { message: 'Not Found' } } : { status: 200, body: { object: { sha: at } } };
  });
  gh.on('POST', `${API}/git/refs`, (req: RecordedRequest) => {
    const { ref, sha: at } = req.body as { ref: string; sha: string };
    refs.set(ref, at);
    return { status: 201, body: { ref, object: { sha: at } } };
  });
  gh.on('POST', `${API}/merges`, (req: RecordedRequest) => {
    const { base } = req.body as { base: string };
    refs.set(`refs/heads/${base}`, sha('merge1'));
    return { status: 201, body: { sha: sha('merge1'), commit: { tree: { sha: sha('t7') } }, parents: [] } };
  });
  gh.on('POST', `${API}/git/commits`, { status: 201, body: { sha: sha('squash7'), tree: { sha: sha('t7') } } });
  gh.on('PATCH', /\/git\/refs\/heads\//, (req: RecordedRequest) => {
    refs.set(`refs/${req.path.split('/git/refs/')[1]}`, (req.body as { sha: string }).sha);
    return { status: 200, body: {} };
  });
  gh.on('DELETE', /\/git\/refs\/heads\//, (req: RecordedRequest) => {
    refs.delete(`refs/${req.path.split('/git/refs/')[1]}`);
    return { status: 204 };
  });
}

function rig() {
  const storage = new MemoryStorage();
  storage.data.set('memory', memory());
  storage.data.set('cursor', { since: T0 - 1, seen: [] });
  const h = harness();
  scriptGit(h.gh);
  const reports: TickReport[] = [];
  let commands: Command[] = [];
  let approval: PrState['workflowApproval'] = null;
  let n = 0;
  const read = async (o: ReadWorldOptions): Promise<ReadWorldResult> => ({
    // Kill switch on: admission takes its default (admit) at once, so a ready PR builds in the same tick.
    world: world({ prs: [{ ...WF, workflowApproval: approval }], commands, memory: o.memory, now: o.now, switches: { queueEnabled: true, grokKill: 'on' } } as Partial<World>),
    meta: new Map([[7, { title: 'ci: change the test workflow', body: '', author: 'dev' }]]),
    grokCommits: [],
    requests: 0,
  });
  const deps: TickDeps = { storage, client: h.client, repo: REPO, now: () => T0 + n * 60_000, grokManagerEnabled: true, budget: 200, readWorld: read, newId: () => `t-${++n}`, telemetry: { write: async (r) => void reports.push(r) } };
  return {
    gh: h.gh,
    storage,
    reports,
    // The reader binds the PR's approval from its latest approval comment, the command's own here (read-world-query.ts).
    tick: async (cmds: Command[] = []) => {
      commands = cmds;
      const c = cmds.at(-1);
      approval = c ? { by: c.author, atHeadSha: c.prHeadSha ?? '', grokRun: c.grokRun, commentId: c.commentId } : null;
      return (await runTick(deps)).report;
    },
  };
}

const queueChecks = (gh: FakeGitHub) => gh.calls('POST', `${API}/check-runs`).map((r) => (r.body as { output: { title: string } }).output.title);
const queueRefCreates = (gh: FakeGitHub) =>
  gh.calls('POST', `${API}/git/refs`).filter((r) => (r.body as { ref: string }).ref.startsWith('refs/heads/queue/main/'));

describe('workflow-change gate through step() and apply', () => {
  it('holds a PR touching .github/workflows/** until a maintainer approves its current head, then builds it', async () => {
    const r = rig();

    // 1. Ready in every other way, but it changes a workflow: held, and the Queue check says why.
    const t1 = await r.tick();
    expect(t1.ok).toBe(true);
    expect(t1.actions.map((a) => a.kind)).not.toContain('buildBatch');
    expect(queueChecks(r.gh)).toContain(WORKFLOW_HOLD_REASON);
    expect(queueRefCreates(r.gh)).toHaveLength(0);

    // 2. A writer who is not a policy maintainer approves: still held.
    const t2 = await r.tick([approve(1, 'some-writer', WF.headSha)]);
    expect(t2.actions.map((a) => a.kind)).not.toContain('buildBatch');
    expect(queueRefCreates(r.gh)).toHaveLength(0);

    // 3. The maintainer approves an older head: refused, still held.
    const t3 = await r.tick([approve(2, 'louistrue', sha('old7'))]);
    expect(t3.actions.map((a) => a.kind)).not.toContain('buildBatch');
    expect(queueRefCreates(r.gh)).toHaveLength(0);
    const replies = r.gh.calls('POST', `${API}/issues/7/comments`).map((c) => (c.body as { body: string }).body);
    expect(replies.some((b) => b.includes('Not approved: the comment was made at'))).toBe(true);

    // 4. A Grok-marked approval from the maintainer's own account is never an approval.
    const t4 = await r.tick([approve(3, 'louistrue', WF.headSha, { grokRun: 'run-9', body: '/queue approve-workflows\n<!-- grok-bot-run: run-9 -->' })]);
    expect(t4.actions.map((a) => a.kind)).not.toContain('buildBatch');
    expect(queueRefCreates(r.gh)).toHaveLength(0);

    // 5. The maintainer approves the current head, unmarked: admitted and built through apply.
    const t5 = await r.tick([approve(4, 'louistrue', WF.headSha)]);
    const build = t5.actions.find((a) => a.kind === 'buildBatch');
    expect(build).toMatchObject({ status: 'done', pr: 7 });
    expect(queueRefCreates(r.gh).map((c) => c.body)).toEqual([{ ref: 'refs/heads/queue/main/b-0001', sha: sha('squash7') }]);
    const m = r.storage.data.get('memory') as DoMemory;
    expect(m.batches.map((b) => [b.id, b.status, b.entries[0].pr])).toEqual([['b-0001', 'testing', 7]]);
  });
});
