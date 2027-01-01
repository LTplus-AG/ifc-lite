/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runs the real report step of .github/workflows/test-red-on-main.yml, exactly
 * as written there, against a fake `gh` that keeps runs, jobs and issues in a
 * JSON file. No logic of the step is repeated here.
 *
 * To see the cases an older copy gets wrong, point the suite at it:
 *   git show <rev>:.github/workflows/test-red-on-main.yml > /tmp/old.yml
 *   TEST_RED_ON_MAIN_WORKFLOW=/tmp/old.yml node --test scripts/test-red-on-main.test.mjs
 * (the copy before this suite used `gh --jq`, for which the fake needs `jq`).
 *
 * Run: node --test scripts/test-red-on-main.test.mjs
 * (picked up by the scripts/*.test.mjs catch-all in test.yml).
 */

import { describe, test as it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFile, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKFLOW = process.env.TEST_RED_ON_MAIN_WORKFLOW
  ?? fileURLToPath(new URL('../.github/workflows/test-red-on-main.yml', import.meta.url));
const TITLE = 'ci: Test is red on main';
const BOT = 'github-actions[bot]';
const REPO = 'acme/widgets';
const NOW = Date.parse('2027-01-01T12:00:00Z');

// Each case has its own temp dir and spends its time in child processes, so they
// all run side by side, from the end of this file.
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

// --- Reading the workflow (stdlib only, so the suite runs without an install) ---

const LINES = readFileSync(WORKFLOW, 'utf8').split('\n');
const indentOf = (line) => line.length - line.trimStart().length;

/** The lines nested under `key:` at `indent`, comments and blanks dropped unless `raw`. */
function block(lines, key, indent, raw = false) {
  const start = lines.findIndex((l) => indentOf(l) === indent && l.trimStart().replace(/^- /, '').startsWith(`${key}:`));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.trim() !== '' && indentOf(l) <= indent);
  const body = end === -1 ? rest : rest.slice(0, end);
  return raw ? body : body.filter((l) => l.trim() !== '' && !l.trimStart().startsWith('#'));
}

const mapping = (lines) => Object.fromEntries(lines.map((l) => {
  const at = l.indexOf(':');
  return [l.slice(0, at).trim(), l.slice(at + 1).trim()];
}));

/** The steps of jobs.report: name, if, env and the dedented run script. */
function readSteps() {
  const lines = block(block(LINES, 'jobs', 0, true), 'report', 2, true);
  const steps = block(lines, 'steps', 4, true);
  const starts = steps.flatMap((l, i) => (/^ {6}- /.test(l) ? [i] : []));
  return starts.map((start, n) => {
    const own = steps.slice(start, starts[n + 1]).map((l) => l.replace(/^ {6}- /, '        '));
    const run = block(own, 'run', 8, true) ?? [];
    return {
      ...mapping(own.filter((l) => indentOf(l) === 8 && !l.trimStart().startsWith('#'))),
      env: mapping(block(own, 'env', 8) ?? []),
      run: run.map((l) => l.slice(10)).join('\n'),
    };
  });
}

const STEPS = readSteps();
const JOB_IF = mapping(block(block(LINES, 'jobs', 0, true), 'report', 2).filter((l) => indentOf(l) === 4)).if;
/** The run conclusions the job's `if` lets through. */
const ACCEPTED = JSON.parse(/fromJSON\('(\[.*?\])'\)/.exec(JOB_IF)[1]);

// --- The fake gh ---

const FAKE_GH = `#!${process.execPath}
const fs = require('node:fs');
const file = process.env.FAKE_GH_DB;
const db = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
db.calls.push(args);
const done = () => fs.writeFileSync(file, JSON.stringify(db));
const die = (why) => { done(); console.error('fake gh: ' + why); process.exit(1); };
if (db.failOn && args.join(' ').includes(db.failOn)) die('injected failure');
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const print = (value) => {
  done();
  const jq = opt('--jq');
  const text = JSON.stringify(value);
  if (jq === undefined) return process.stdout.write(text);
  const r = require('node:child_process').spawnSync('jq', ['-r', jq], { input: text, encoding: 'utf8' });
  if (r.status !== 0) die('jq: ' + (r.error ? r.error.message : r.stderr));
  process.stdout.write(r.stdout);
};
const issue = (n) => db.issues.find((i) => i.number === Number(n)) || die('no issue ' + n);
const comment = (n, body) => {
  const item = { user: { login: db.bot }, body };
  (db.comments[n] = db.comments[n] || []).push(item);
};
if (args[0] === 'issue') {
  if (opt('--repo') !== db.repo) die('wrong repo');
  if (args[1] === 'list') {
    print(db.issues.filter((i) => i.state === opt('--state')).sort((a, b) => b.number - a.number));
  } else if (args[1] === 'create') {
    const number = 1 + Math.max(0, ...db.issues.map((i) => i.number));
    db.issues.push({ number, title: opt('--title'), body: opt('--body'), state: 'open', user: { login: db.bot }, closed_at: null });
    done();
    console.log('https://github.com/' + db.repo + '/issues/' + number);
  } else if (args[1] === 'comment') {
    issue(args[2]); comment(args[2], opt('--body')); done();
  } else if (args[1] === 'close') {
    const i = issue(args[2]);
    if (opt('--comment')) comment(args[2], opt('--comment'));
    i.state = 'closed'; i.closed_at = db.now; done();
  } else die('unknown: ' + args.join(' '));
} else if (args[0] === 'api') {
  const target = args.find((a) => a.startsWith('repos/'));
  const u = new URL('https://api.invalid/' + target);
  const q = u.searchParams;
  const path = u.pathname.slice(('/repos/' + db.repo + '/').length);
  const size = Number(q.get('per_page') || 30);
  const pages = (list, wrap) => {
    const out = [];
    for (let i = 0; i === 0 || i < list.length; i += size) out.push(wrap(list.slice(i, i + size)));
    if (args.includes('--slurp')) return out;
    return args.includes('--paginate') ? wrap(list) : out[Number(q.get('page') || 1) - 1] || wrap([]);
  };
  const method = opt('-X') || 'GET';
  let m;
  if (method === 'PATCH' && (m = /^issues\\/(\\d+)$/.exec(path))) {
    const field = opt('-f');
    if (!field.startsWith('body=')) die('unexpected field');
    issue(m[1]).body = field.slice(5); done();
  } else if (method !== 'GET') die('unexpected ' + method);
  else if (path === 'actions/workflows/test.yml/runs') {
    if (q.get('branch') !== 'main' || q.get('event') !== 'push' || q.get('status') !== 'completed') die('unfiltered run list');
    const list = db.runs.filter((r) => r.status === 'completed' && !r.unlisted)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    print(pages(list, (workflow_runs) => ({ workflow_runs })));
  } else if ((m = /^actions\\/runs\\/(\\d+)\\/jobs$/.exec(path))) {
    const run = db.runs.find((r) => r.id === Number(m[1])) || die('no run');
    const jobs = run.unsettledReads > 0 ? run.jobs.map((j) => ({ ...j, conclusion: null })) : run.jobs;
    if (run.unsettledReads > 0) run.unsettledReads--;
    print(pages(jobs, (page) => ({ jobs: page })));
  } else if ((m = /^actions\\/runs\\/(\\d+)$/.exec(path))) {
    print(db.runs.find((r) => r.id === Number(m[1])) || die('no run'));
  } else if (path === 'issues') {
    print(pages(db.issues
      .filter((i) => i.state === q.get('state') && (!q.get('creator') || i.user.login === q.get('creator')))
      .sort((a, b) => b.number - a.number), (page) => page));
  } else if ((m = /^issues\\/(\\d+)\\/comments$/.exec(path))) {
    print(pages(db.comments[m[1]] || [], (page) => page));
  } else die('unknown path ' + path);
} else die('unknown: ' + args.join(' '));
`;

// --- The world a case runs in ---

const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const shaOf = (number) => String(number).padStart(40, 'a');
const urlOf = (run) => `https://github.com/${REPO}/actions/runs/${run.id}`;

/**
 * A job as the API lists it: `from` and `seconds` after the run started, and how
 * many steps it ran. By default `cancelled` is a job that hit a 15 minute limit.
 */
function job(started, id, name, conclusion, from = 0, seconds = conclusion === 'cancelled' ? 902 : 60, steps = conclusion === 'skipped' ? 0 : 3) {
  const at = (offset) => new Date(Date.parse(ago(started)) + offset * 1000).toISOString();
  return { id, name, conclusion, started_at: at(from), completed_at: at(from + seconds), steps: Array.from({ length: steps }, () => ({})) };
}

/**
 * A finished main push run. `jobs` maps a job name to its conclusion, or lists
 * [name, conclusion, from, seconds, steps].
 */
function run(number, conclusion, jobs, { finished = 10, started = finished + 5, ...more } = {}) {
  return {
    id: 9000 + number, run_number: number, run_attempt: 1, status: 'completed', conclusion,
    event: 'push', head_branch: 'main', head_sha: shaOf(number), html_url: `https://github.com/${REPO}/actions/runs/${9000 + number}`,
    created_at: ago(started), updated_at: ago(finished),
    jobs: (Array.isArray(jobs) ? jobs : Object.entries(jobs)).map((spec, i) => job(started, i + 1, ...spec)),
    ...more,
  };
}

class World {
  constructor(t) {
    this.dir = mkdtempSync(join(tmpdir(), 'test-red-on-main-'));
    t.after(() => rmSync(this.dir, { recursive: true, force: true }));
    writeFileSync(join(this.dir, 'gh'), FAKE_GH, { mode: 0o755 });
    this.file = join(this.dir, 'db.json');
    this.write({ repo: REPO, bot: BOT, now: ago(0), runs: [], issues: [], comments: {}, calls: [], failOn: null });
  }
  get db() { return JSON.parse(readFileSync(this.file, 'utf8')); }
  write(db) { writeFileSync(this.file, JSON.stringify(db)); }
  change(fn) { const { db } = this; fn(db); this.write(db); return this; }
  /** Makes runs visible without a pass of their own: their report was dropped. */
  finish(...runs) { return this.change((db) => db.runs.push(...runs)); }

  /** Runs the step for the event of `r`; returns the calls it made. */
  async event(r, { status = 0, attempt = r.run_attempt } = {}) {
    if (!this.db.runs.some((known) => known.id === r.id)) this.finish(r);
    this.change((db) => { db.calls = []; });
    if (!ACCEPTED.includes(r.conclusion)) return [];
    const values = {
      'github.token': 'fake', 'github.repository': REPO,
      'github.event.workflow_run.id': r.id, 'github.event.workflow_run.run_attempt': attempt,
      'github.event.workflow_run.conclusion': r.conclusion, 'github.event.workflow_run.html_url': r.html_url,
      'github.event.workflow_run.head_sha': r.head_sha,
    };
    const env = Object.fromEntries(Object.entries(STEPS[0].env).map(([key, value]) => {
      const expression = /^\$\{\{ (.+) \}\}$/.exec(value)?.[1];
      assert.ok(expression in values, `the harness knows no value for ${key}: ${value}`);
      return [key, String(values[expression])];
    }));
    const result = await new Promise((resolve) => {
      execFile('bash', ['-e', '-c', STEPS[0].run], {
        encoding: 'utf8',
        env: { PATH: `${this.dir}${delimiter}${process.env.PATH}`, HOME: this.dir, FAKE_GH_DB: this.file, ...env },
      }, (error, stdout, stderr) => resolve({ status: error ? error.code : 0, stdout, stderr }));
    });
    assert.equal(result.status, status, `${result.stdout}${result.stderr}`);
    return this.db.calls;
  }

  issue(number = 1) { return this.db.issues.find((i) => i.number === number); }
  comments(number = 1) { return (this.db.comments[number] ?? []).map((c) => c.body); }
  state(number = 1) { return JSON.parse(/<!-- test-red-on-main-state: (.*) -->/.exec(this.issue(number).body)[1]); }
}

const jobCalls = (calls) => calls.filter((args) => args.some((a) => a.includes('/jobs?')));
const writes = (calls) => calls.filter((args) => args[0] === 'issue' ? args[1] !== 'list' : args.includes('-X'));
const names = (r) => new RegExp(`${r.head_sha}: ${urlOf(r)}`);

const SWEEP = 'Corpus sweep';
const LINT = 'Lint';

// --- Opening and closing ---

test('a red run opens one issue, and a newer run that passes the job closes it', async (t) => {
  const w = new World(t);
  const bad = run(1, 'failure', { [SWEEP]: 'failure', [LINT]: 'success' });
  await w.event(bad);
  assert.equal(w.issue().title, TITLE);
  assert.match(w.issue().body, /^First bad commit seen: `Test` ended `failure` on main at /);
  assert.match(w.issue().body, names(bad));
  assert.match(w.issue().body, /Failed jobs:\n- Corpus sweep(\n|$)/);
  const good = run(2, 'success', { [SWEEP]: 'success' }, { finished: 5 });
  await w.event(good);
  assert.equal(w.issue().state, 'closed');
  assert.equal(w.comments().length, 1);
  assert.match(w.comments()[0], /^Green again at /);
  assert.match(w.comments()[0], names(good));
});

test('a slow red run that finishes after a newer green run of the same job is reported and closed', async (t) => {
  const w = new World(t);
  const slow = run(1, 'failure', { [SWEEP]: 'failure' }, { started: 60, finished: 1 });
  const newer = run(3, 'success', { [SWEEP]: 'success' }, { started: 20, finished: 10 });
  await w.event(newer);
  assert.equal(w.db.issues.length, 0);
  await w.event(slow);
  assert.equal(w.db.issues.length, 1, 'the slow red run must be reported');
  assert.match(w.issue().body, names(slow));
  assert.equal(w.issue().state, 'closed');
  assert.match(w.comments().at(-1), /^Already green again at /);
  assert.match(w.comments().at(-1), names(newer));
});

test('a slow red run that finishes after a newer green run that skipped the job stays open', async (t) => {
  const w = new World(t);
  const newer = run(3, 'success', { [SWEEP]: 'skipped', [LINT]: 'success' }, { started: 20, finished: 10 });
  await w.event(newer);
  await w.event(run(1, 'failure', { [SWEEP]: 'failure', [LINT]: 'failure' }, { started: 60, finished: 1 }));
  assert.equal(w.db.issues.length, 1, 'the slow red run must be reported');
  assert.equal(w.issue().state, 'open');
  assert.equal(w.state().jobs[SWEEP].recovered, null);
  assert.equal(w.state().jobs[LINT].recovered.runNumber, 3);
});

for (const result of ['skipped', 'cancelled', 'absent']) {
  test(`a newer green run whose job is ${result} never closes the issue`, async (t) => {
    const w = new World(t);
    await w.event(run(1, 'failure', { [SWEEP]: 'failure' }, { finished: 20 }));
    const jobs = { [LINT]: 'success', ...(result === 'absent' ? {} : { [SWEEP]: result }) };
    await w.event(run(2, 'success', jobs, { finished: 5 }));
    assert.equal(w.issue().state, 'open');
    assert.deepEqual(w.comments(), []);
  });
}

test('two jobs of the same name both have to pass', async (t) => {
  const w = new World(t);
  await w.event(run(1, 'failure', { [SWEEP]: 'failure' }, { finished: 20 }));
  const mixed = run(2, 'success', { [SWEEP]: 'success' }, { finished: 5 });
  mixed.jobs.push({ name: SWEEP, conclusion: 'skipped', steps: [] });
  await w.event(mixed);
  assert.equal(w.issue().state, 'open');
});

test('an older green run never closes the issue', async (t) => {
  const w = new World(t);
  await w.event(run(5, 'failure', { [SWEEP]: 'failure' }, { finished: 20 }));
  await w.event(run(4, 'success', { [SWEEP]: 'success' }, { started: 60, finished: 5 }));
  assert.equal(w.issue().state, 'open');
});

test('partial recovery stays open until every job passed after its own last failure', async (t) => {
  const w = new World(t);
  await w.event(run(1, 'failure', { A: 'failure', B: 'failure' }, { finished: 60 }));
  await w.event(run(2, 'failure', { A: 'success', B: 'failure' }, { finished: 50 }));
  assert.equal(w.issue().state, 'open');
  assert.equal(w.state().jobs.A.recovered.runNumber, 2, 'a red run can still clear another job');
  assert.equal(w.state().jobs.B.lastBad.runNumber, 2);
  assert.match(w.issue().body, /Failed jobs:\n- B\n\nPassed again in a newer run:\n- A\n/);
  await w.event(run(3, 'success', { A: 'success', B: 'skipped' }, { finished: 40 }));
  assert.equal(w.issue().state, 'open');
  // A breaks again, so its old recovery no longer counts.
  await w.event(run(4, 'failure', { A: 'failure', B: 'success' }, { finished: 30 }));
  assert.equal(w.issue().state, 'open');
  assert.equal(w.state().jobs.A.recovered, null);
  await w.event(run(5, 'success', { A: 'success', B: 'skipped' }, { finished: 20 }));
  assert.equal(w.issue().state, 'closed');
  assert.equal(w.db.issues.length, 1);
});

test('a late failure between two looked-at runs finds a recovery that was seen before it mattered', async (t) => {
  const w = new World(t);
  await w.event(run(1, 'failure', { B: 'failure' }, { finished: 60 }));
  await w.event(run(5, 'success', { A: 'success', B: 'skipped' }, { finished: 50 }));
  await w.event(run(3, 'failure', { A: 'failure' }, { started: 90, finished: 40 }));
  assert.equal(w.issue().state, 'open');
  assert.equal(w.state().jobs.A.recovered.runNumber, 5);
  assert.match(w.comments().at(-1), /^An older run|^Still red/);
});

// --- Time limits: GitHub ends a job that hits timeout-minutes as `cancelled` ---

const GATE = 'Build + WASM + Rust + Node';

test('a cancelled run with a timed-out job opens an issue, and closes when that job passes', async (t) => {
  // The shape of run 53014444689.
  const w = new World(t);
  const bad = run(1, 'cancelled', { 'Rust tests': 'cancelled', [GATE]: 'failure', [LINT]: 'success' }, { finished: 40 });
  await w.event(bad);
  assert.equal(w.db.issues.length, 1, 'the cancelled run must be reported');
  assert.match(w.issue().body, /^First bad commit seen: `Test` ended `cancelled` on main at /);
  assert.match(w.issue().body, names(bad));
  assert.deepEqual(Object.keys(w.state().jobs), ['Rust tests', GATE]);
  await w.event(run(2, 'success', { 'Rust tests': 'skipped', [GATE]: 'success' }, { finished: 30 }));
  assert.equal(w.issue().state, 'open');
  assert.equal(w.state().jobs[GATE].recovered.runNumber, 2);
  await w.event(run(3, 'success', { 'Rust tests': 'success', [GATE]: 'success' }, { finished: 20 }));
  assert.equal(w.issue().state, 'closed');
});

test('a cancelled run with a timed-out job and a failed job tracks both', async (t) => {
  // The shape of run 52542698468.
  const w = new World(t);
  await w.event(run(1, 'cancelled', { 'MPL license headers': 'cancelled', 'Viewer tests': 'failure' }, { finished: 40 }));
  assert.equal(w.db.issues.length, 1, 'the cancelled run must be reported');
  assert.deepEqual(Object.keys(w.state().jobs), ['MPL license headers', 'Viewer tests']);
  await w.event(run(2, 'success', { 'MPL license headers': 'success', 'Viewer tests': 'skipped' }, { finished: 30 }));
  assert.equal(w.issue().state, 'open');
});

test('a failed run with a timed-out job waits for that job too', async (t) => {
  // The shape of run 52513451327.
  const w = new World(t);
  await w.event(run(1, 'failure', { [LINT]: 'cancelled', 'Viewer tests': 'failure' }, { finished: 40 }));
  await w.event(run(2, 'success', { [LINT]: 'skipped', 'Viewer tests': 'success' }, { finished: 30 }));
  assert.equal(w.issue().state, 'open', 'Lint has not passed yet');
  assert.deepEqual(Object.keys(w.state().jobs), [LINT, 'Viewer tests']);
  await w.event(run(3, 'success', { [LINT]: 'success', 'Viewer tests': 'skipped' }, { finished: 20 }));
  assert.equal(w.issue().state, 'closed');
});

// The 12 cancelled runs among the last 500 main pushes up to 1 January 2027, and
// the failed run with a timed-out Lint: [name, conclusion, from, seconds, steps] of its red jobs.
const TIMEOUTS = {
  52103547222: [['Node tests (shard 3/4)', 'cancelled', 1359, 1503, 27], [GATE, 'failure', 2867, 2, 12]],
  52103995786: [['Node tests (shard 3/4)', 'cancelled', 2047, 1503, 27], [GATE, 'failure', 3557, 6, 12]],
  52218717890: [['Node tests (shard 4/4)', 'cancelled', 1465, 1501, 27], [GATE, 'failure', 2971, 3, 12]],
  52344510422: [['Node tests (shard 2/4)', 'cancelled', 1741, 1502, 27], [GATE, 'failure', 3271, 4, 12]],
  52364844013: [['Plato clash-math freshness', 'cancelled', 36, 903, 11], [GATE, 'failure', 944, 21, 13]],
  52382595001: [['Plato clash-math freshness', 'cancelled', 37, 902, 11], [GATE, 'failure', 946, 29, 13]],
  52387801170: [[GATE, 'cancelled', 628, 302, 13]],
  52452262464: [['Detect changes', 'cancelled', 6, 302, 20], [GATE, 'failure', 314, 2, 12]],
  52462389959: [['Detect changes', 'cancelled', 189, 302, 20], [GATE, 'failure', 551, 2, 12]],
  52512655773: [['Node tests (shard 3/4)', 'cancelled', 1147, 1502, 27], [GATE, 'failure', 2655, 2, 12]],
  52513451327: [[LINT, 'cancelled', 1835, 902, 11], ['Viewer tests (shard 16)', 'failure', 1902, 446, 28], [GATE, 'failure', 2744, 3, 12]],
  52542698468: [['MPL license headers', 'cancelled', 35, 301, 8], ['Viewer tests (shard 17)', 'failure', 1756, 367, 26], [GATE, 'failure', 2553, 3, 12]],
  53014444689: [['Rust tests (feature builds (geometry))', 'cancelled', 39, 2720, 28], [GATE, 'failure', 2761, 3, 12]],
  // Not seen yet: the job that is to run on after the gate, with its 60 minutes.
  'a sweep that outlives the gate': [[GATE, 'success', 900, 3, 12], [SWEEP, 'cancelled', 300, 3602, 9]],
  'a job GitHub took 50 s to end': [['Node tests', 'cancelled', 40, 1550, 27], [GATE, 'failure', 1595, 3, 12]],
  'a 2 minute limit': [['Quick', 'cancelled', 10, 121, 4], [GATE, 'failure', 140, 3, 12]],
};
for (const [what, jobs] of Object.entries(TIMEOUTS)) {
  test(`timed-out job: ${what} tracks every red job`, async (t) => {
    const w = new World(t);
    await w.event(run(1, what === '52513451327' ? 'failure' : 'cancelled', [[LINT + ' config', 'success', 5, 60, 4], ...jobs]));
    assert.equal(w.db.issues.length, 1, 'the run must be reported');
    assert.deepEqual(Object.keys(w.state().jobs), jobs.filter(([, result]) => result !== 'success').map(([name]) => name));
  });
}

const STOPPED = {
  // A pull request run that a newer push replaced: 330 s is near a whole minute.
  'run 53127775985': [
    ['Build packages + WASM', 'cancelled', 45, 330, 34], ['Rust crate semver', 'cancelled', 46, 330, 9],
    ['Viewer tests', 'cancelled', 376, -1, 0], [GATE, 'cancelled', 376, 0, 0],
  ],
  'a run whose gate never started': [['Node tests', 'cancelled', 40, 902, 27], [GATE, 'skipped', 942, 0, 0]],
  'the gate, stopped after 47 s': [[LINT, 'success', 10, 60, 4], [GATE, 'cancelled', 628, 47, 13]],
  'a sweep, stopped after 180 s': [[GATE, 'success', 300, 3, 12], [SWEEP, 'cancelled', 200, 180, 9]],
  'a job off the minute, without the gate after it': [['Node tests', 'cancelled', 40, 1550, 27], [LINT, 'success', 1595, 60, 4]],
  'a sweep, stopped between two minutes': [[GATE, 'success', 300, 3, 12], [SWEEP, 'cancelled', 200, 1245, 9]],
};
for (const [what, jobs] of Object.entries(STOPPED)) {
  test(`a stopped run is ignored: ${what}`, async (t) => {
    const w = new World(t);
    assert.deepEqual(writes(await w.event(run(1, 'cancelled', jobs))), []);
    await w.event(run(2, 'failure', { A: 'failure' }, { finished: 5 }));
    assert.deepEqual(Object.keys(w.state().jobs), ['A']);
  });
}

test('a stopped run still reports the job that failed before the stop', async (t) => {
  const w = new World(t);
  await w.event(run(1, 'cancelled', [[LINT, 'failure', 10, 60, 4], ['Node tests', 'cancelled', 40, 300, 27], [GATE, 'cancelled', 340, 0, 0]]));
  assert.deepEqual(Object.keys(w.state().jobs), [LINT]);
});

// --- Late red runs of an incident that is already closed ---

/** Issue 1: `bad` failed job A, `good` cleared it. */
async function closedIncident(w, bad, good) {
  await w.event(run(bad, 'failure', { A: 'failure' }, { finished: 60 - bad }));
  await w.event(run(good, 'success', { A: 'success', B: 'success', C: 'skipped' }, { finished: 60 - good }));
  assert.equal(w.issue().state, 'closed');
}
const late = (number, jobs) => run(number, 'failure', jobs, { started: 120, finished: 20 });

test('a late red run older than a closed incident corrects its first bad commit and opens nothing', async (t) => {
  const w = new World(t);
  await closedIncident(w, 5, 8);
  const r = late(3, { A: 'failure', B: 'failure' });
  await w.event(r);
  assert.equal(w.db.issues.length, 1);
  assert.equal(w.issue().state, 'closed');
  assert.match(w.issue().body.split('\n')[0], names(r));
  assert.doesNotMatch(w.issue().body, /Failed jobs:/);
  assert.deepEqual(w.state().reportedAttempts.at(-1), `${r.id}#1`);
  assert.equal(w.state().jobs.A.firstBad.runNumber, 3);
  assert.equal(w.state().jobs.B.recovered.runNumber, 8);
  assert.equal(w.comments().length, 2);
  assert.match(w.comments()[1], /^An earlier run was red too, so the first bad commit changes\./);
  assert.match(w.comments()[1], names(r));
  assert.match(w.comments()[1], /This issue stays closed, passed again:\n- A: \S+\/9008\n- B: \S+\/9008$/);
  assert.deepEqual(writes(await w.event(r)), []);
  assert.deepEqual(writes(await w.event(run(9, 'success', { A: 'skipped' }, { finished: 5 }))), []);
});

test('a late red run inside a closed incident is commented there and keeps the first bad commit', async (t) => {
  const w = new World(t);
  await closedIncident(w, 5, 8);
  await w.event(late(6, { A: 'failure' }));
  assert.equal(w.db.issues.length, 1);
  assert.equal(w.issue().state, 'closed');
  assert.match(w.issue().body.split('\n')[0], /\/9005$/);
  assert.match(w.comments()[1], /^An older run that finished late was red too\./);
});

test('a late red run with a job that has not passed since opens a new issue', async (t) => {
  const w = new World(t);
  await closedIncident(w, 5, 8);
  const before = w.issue().body;
  await w.event(late(6, { A: 'failure', C: 'failure' }));
  assert.equal(w.issue(2).state, 'open');
  assert.equal(w.state(2).jobs.C.recovered, null);
  assert.equal(w.issue().body, before);
  assert.equal(w.comments().length, 1);
});

test('a red run newer than the closing run opens a new issue, even if it is green again', async (t) => {
  const w = new World(t);
  await closedIncident(w, 5, 8);
  w.finish(run(12, 'success', { A: 'success' }, { finished: 30 }));
  await w.event(late(10, { A: 'failure' }));
  assert.equal(w.db.issues.length, 2);
  assert.equal(w.issue(2).state, 'closed');
  assert.match(w.comments(2).at(-1), /^Already green again/);
  assert.equal(w.comments(1).length, 1);
});

test('a late red run goes to the closed incident of its own time', async (t) => {
  const w = new World(t);
  await closedIncident(w, 5, 8);
  await w.event(run(15, 'failure', { A: 'failure' }, { finished: 40 }));
  await w.event(run(18, 'success', { A: 'success' }, { finished: 35 }));
  await w.event(late(6, { A: 'failure' }));
  await w.event(late(16, { A: 'failure' }));
  assert.equal(w.db.issues.length, 2);
  assert.match(w.comments(1).at(-1), /\/9006\n/);
  assert.match(w.comments(2).at(-1), /\/9016\n/);
});

test('a late red run of a closed incident leaves an unrelated open issue alone', async (t) => {
  const w = new World(t);
  await closedIncident(w, 5, 8);
  await w.event(run(15, 'failure', { C: 'failure' }, { finished: 40 }));
  const before = w.issue(2).body;
  const r = late(6, { A: 'failure' });
  await w.event(r);
  assert.match(w.comments(1).at(-1), names(r));
  assert.equal(w.issue(1).state, 'closed');
  assert.equal(w.issue(2).body, before);
  assert.deepEqual(w.comments(2), []);
  // The pass that closes the open issue also picks up another late run.
  w.finish(late(7, { A: 'failure' }));
  await w.event(run(16, 'success', { C: 'success' }, { finished: 5 }));
  assert.match(w.comments(1).at(-1), /\/9007\n/);
  assert.match(w.comments(2).at(-1), /^Green again/);
  assert.equal(w.db.issues.length, 2);
});

test('one pass sorts late red runs between the closed incident and a new issue', async (t) => {
  const w = new World(t);
  await closedIncident(w, 5, 8);
  w.finish(late(3, { A: 'failure' }), late(4, { C: 'failure' }));
  await w.event(late(6, { A: 'failure' }));
  assert.equal(w.db.issues.length, 2);
  assert.equal(w.issue(1).state, 'closed');
  assert.match(w.issue(1).body.split('\n')[0], /\/9003$/);
  assert.equal(w.comments(1).length, 3);
  assert.match(w.comments(1)[2], /\/9006\n/);
  assert.equal(w.issue(2).state, 'open');
  assert.match(w.issue(2).body.split('\n')[0], /\/9004$/);
  assert.deepEqual(w.comments(2), []);
});

test('a late red run that was fixed before a closed incident began is not its first bad commit', async (t) => {
  const w = new World(t);
  await w.event(run(10, 'success', { A: 'success' }, { finished: 50 }));
  await closedIncident(w, 15, 18);
  const before = w.issue().body;
  await w.event(late(6, { A: 'failure' }));
  assert.equal(w.issue(1).body, before);
  assert.equal(w.comments(1).length, 1);
  assert.match(w.issue(2).body.split('\n')[0], /\/9006$/);
  assert.equal(w.issue(2).state, 'closed');
  assert.match(w.comments(2).at(-1), /^Already green again at \S+ \S+\/9010\n/);
});

test('a late red run that was fixed before an open incident began is not its first bad commit', async (t) => {
  const w = new World(t);
  await w.event(run(10, 'success', { A: 'success' }, { finished: 50 }));
  await w.event(run(15, 'failure', { A: 'failure' }, { finished: 40 }));
  await w.event(late(6, { A: 'failure' }));
  assert.equal(w.db.issues.length, 1);
  assert.equal(w.issue().state, 'open');
  assert.match(w.issue().body.split('\n')[0], /\/9015$/);
  assert.match(w.comments()[0], /^An older run that finished late was red too\./);
});

test('an issue that was closed by hand before any job passed covers nothing', async (t) => {
  const w = new World(t);
  await w.event(run(5, 'failure', { A: 'failure' }, { finished: 50 }));
  w.change((db) => Object.assign(db.issues[0], { state: 'closed', closed_at: ago(45) }));
  await w.event(late(3, { A: 'failure' }));
  assert.equal(w.db.issues.length, 2);
  assert.equal(w.issue(2).state, 'open');
});

test('a pass that died on a closed issue is finished without a second comment', async (t) => {
  const w = new World(t);
  await closedIncident(w, 5, 8);
  w.change((db) => { db.failOn = 'PATCH'; });
  const r = late(3, { A: 'failure' });
  await w.event(r, { status: 1 });
  w.change((db) => { db.failOn = null; });
  await w.event(run(9, 'success', { A: 'skipped' }, { finished: 5 }));
  assert.equal(w.comments().length, 2);
  assert.equal(w.db.issues.length, 1);
  assert.match(w.issue().body.split('\n')[0], names(r));
});

// --- Re-runs: same run id and number, next attempt ---

/** Finishes attempt `attempt` of the run `r` with new job results. */
function rerun(w, r, attempt, conclusion, jobs) {
  const next = { ...run(r.run_number, conclusion, jobs, { finished: 30 - attempt }), run_attempt: attempt };
  w.change((db) => { db.runs = db.runs.map((known) => (known.id === r.id ? next : known)); });
  return next;
}

test('a re-run that fails in another job is recorded, once per attempt', async (t) => {
  const w = new World(t);
  const first = run(1, 'failure', { Build: 'failure', Tests: 'skipped' }, { finished: 40 });
  await w.event(first);
  const second = rerun(w, first, 2, 'failure', { Build: 'success', Tests: 'failure' });
  await w.event(second);
  assert.deepEqual(Object.keys(w.state().jobs), ['Build', 'Tests']);
  assert.deepEqual(w.state().reportedRuns, [first.id]);
  assert.deepEqual(w.state().reportedAttempts, [`${first.id}#1`, `${first.id}#2`]);
  assert.equal(w.comments().length, 1);
  assert.ok(w.comments()[0].includes(`${urlOf(first)}/attempts/2\n\nFailed jobs:\n- Tests`));
  assert.deepEqual(writes(await w.event(second)), []);
  await w.event(run(2, 'success', { Build: 'success', Tests: 'skipped' }, { finished: 20 }));
  assert.equal(w.issue().state, 'open', 'Tests has not passed yet');
  await w.event(run(3, 'success', { Build: 'skipped', Tests: 'success' }, { finished: 10 }));
  assert.equal(w.issue().state, 'closed');
  assert.deepEqual(writes(await w.event(second)), []);
  // A third attempt is news again, but the newer runs already cleared it.
  await w.event(rerun(w, first, 3, 'failure', { Build: 'success', Tests: 'failure' }));
  assert.equal(w.db.issues.length, 1);
  assert.equal(w.issue().state, 'closed');
  assert.match(w.comments().at(-1), /\/attempts\/3\n/);
});

for (const state of ['open', 'closed']) {
  test(`a record without attempts stands for every re-run (${state} issue)`, async (t) => {
    const w = new World(t);
    const first = run(1, 'failure', { Build: 'failure' }, { finished: 40 });
    await w.event(first);
    w.change((db) => {
      const [issue] = db.issues;
      issue.body = issue.body.replace(/"reportedAttempts":\[[^\]]*\],/, '');
      Object.assign(issue, { state, closed_at: state === 'closed' ? ago(35) : null });
    });
    assert.equal(w.state().reportedAttempts, undefined);
    await w.event(rerun(w, first, 2, 'failure', { Build: 'failure' }));
    assert.equal(w.db.issues.length, 1);
    assert.deepEqual(w.comments(), []);
  });
}

// --- First bad commit ---

test('an earlier red run that finishes later becomes the first bad commit, with a comment', async (t) => {
  const w = new World(t);
  const later = run(5, 'failure', { [SWEEP]: 'failure' }, { finished: 20 });
  const earlier = run(3, 'timed_out', { [SWEEP]: 'timed_out' }, { started: 90, finished: 5 });
  await w.event(later);
  await w.event(earlier);
  const { body } = w.issue();
  assert.match(body, /^First bad commit seen: `Test` ended `timed_out` on main at /);
  assert.match(body.split('\n')[0], names(earlier));
  assert.equal(w.comments().length, 1);
  assert.match(w.comments()[0], names(earlier));
  assert.equal(w.state().jobs[SWEEP].firstBad.runNumber, 3);
  assert.equal(w.state().jobs[SWEEP].lastBad.runNumber, 5);
  assert.equal(w.issue().state, 'open');
});

// --- Dropped reports ---

test('a pass picks up every unreported red run of the last 6 hours in order, and nothing older', async (t) => {
  const w = new World(t);
  const stale = run(1, 'failure', { Old: 'failure' }, { finished: 6 * 60 + 11 });
  const inside = run(2, 'failure', { [SWEEP]: 'failure' }, { finished: 6 * 60 + 9 });
  const middle = run(4, 'timed_out', { [SWEEP]: 'timed_out' }, { finished: 12 });
  const first = run(3, 'failure', { [SWEEP]: 'failure' }, { started: 200, finished: 11 });
  const cancelled = run(5, 'cancelled', { [SWEEP]: 'cancelled' }, { finished: 11 });
  w.finish(middle, stale, cancelled, first, inside);
  await w.event(run(6, 'success', { [SWEEP]: 'skipped' }, { finished: 10 }));
  assert.equal(w.db.issues.length, 1);
  assert.match(w.issue().body, names(inside));
  assert.deepEqual(w.state().reportedRuns, [inside.id, first.id, middle.id, cancelled.id]);
  assert.equal(w.comments().length, 3);
  assert.match(w.comments()[0], names(first));
  assert.match(w.comments()[1], names(middle));
  assert.match(w.comments()[2], names(cancelled));
  assert.ok(!('Old' in w.state().jobs));
});

test('the run that started the pass is always reported, even when the run list lacks it', async (t) => {
  const w = new World(t);
  const bad = run(1, 'failure', { [SWEEP]: 'failure' }, { unlisted: true });
  await w.event(bad);
  assert.match(w.issue().body, names(bad));
});

test('a burst over more than one page of runs loses no report', async (t) => {
  const w = new World(t);
  const quiet = Array.from({ length: 130 }, (_, i) => run(10 + i, 'success', {}, { started: 130 - i, finished: 129 - i }));
  const bad = run(1, 'failure', { [SWEEP]: 'failure' }, { started: 200, finished: 20 });
  w.finish(bad, ...quiet);
  await w.event(quiet.at(-1));
  assert.match(w.issue().body, names(bad));
});

test('a recovery whose own pass was dropped still closes the issue', async (t) => {
  const w = new World(t);
  await w.event(run(1, 'failure', { [SWEEP]: 'failure' }, { finished: 30 }));
  const good = run(2, 'success', { [SWEEP]: 'success' }, { finished: 20 });
  w.finish(good);
  await w.event(run(3, 'success', { [SWEEP]: 'skipped' }, { finished: 10 }));
  assert.equal(w.issue().state, 'closed');
  assert.match(w.comments().at(-1), names(good));
});

// --- Odd runs ---

test('a red run without a failed job is tracked as a whole and clears on a newer green run', async (t) => {
  const w = new World(t);
  await w.event(run(1, 'failure', { [LINT]: 'skipped' }, { finished: 30 }));
  assert.match(w.issue().body, /Failed jobs:\n- \(none reported\)\n/);
  assert.deepEqual(Object.keys(w.state().jobs), ['(none reported)']);
  await w.event(run(2, 'failure', { [LINT]: 'failure' }, { finished: 20 }));
  assert.equal(w.issue().state, 'open');
  await w.event(run(3, 'success', { [LINT]: 'success' }, { finished: 10 }));
  assert.equal(w.issue().state, 'closed');
});

test('failed jobs beyond the first page of 100 are tracked', async (t) => {
  const w = new World(t);
  const jobs = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`Job ${i}`, i === 115 ? 'failure' : 'success']));
  await w.event(run(1, 'failure', jobs));
  assert.deepEqual(Object.keys(w.state().jobs), ['Job 115']);
});

test('jobs the API has not settled yet are read again', async (t) => {
  const w = new World(t);
  await w.event(run(1, 'failure', { [SWEEP]: 'failure' }, { unsettledReads: 1 }));
  assert.deepEqual(Object.keys(w.state().jobs), [SWEEP]);
});

test('a run that is being re-run is left to its next attempt', async (t) => {
  const w = new World(t);
  const rerun = run(1, 'failure', { [SWEEP]: 'failure' });
  w.finish({ ...rerun, run_attempt: 2, status: 'in_progress', conclusion: null });
  await w.event(rerun, { attempt: 1 });
  assert.equal(w.db.issues.length, 0);
  w.change((db) => Object.assign(db.runs[0], { status: 'completed', conclusion: 'failure' }));
  await w.event({ ...rerun, run_attempt: 2 });
  assert.equal(w.db.issues.length, 1);
});

test('a job name cannot break out of the state comment', async (t) => {
  const w = new World(t);
  const name = 'x --> <b>$& `y`';
  await w.event(run(1, 'failure', { [name]: 'failure' }, { finished: 20 }));
  assert.deepEqual(Object.keys(w.state().jobs), [name]);
  assert.equal(w.issue().body.split('-->').length - 1, 2, 'one in the visible list, one ending the comment');
  await w.event(run(2, 'success', { [name]: 'success' }, { finished: 10 }));
  assert.equal(w.issue().state, 'closed');
});

// --- No second issue, no second comment ---

test('the same run is never reported twice, open or closed', async (t) => {
  const w = new World(t);
  const bad = run(1, 'failure', { [SWEEP]: 'failure' }, { finished: 20 });
  await w.event(bad);
  assert.deepEqual(writes(await w.event(bad)), []);
  const good = run(2, 'success', { [SWEEP]: 'success' }, { finished: 10 });
  await w.event(good);
  assert.equal(w.issue().state, 'closed');
  assert.deepEqual(writes(await w.event(bad)), []);
  assert.deepEqual(writes(await w.event(good)), []);
  assert.equal(w.db.issues.length, 1);
});

for (const [what, conclusion, attempt] of [['failed', 'failure', 1], ['cancelled', 'cancelled', 1], ['re-run', 'failure', 2]]) {
  test(`a pass that died after its comment on a ${what} run does not comment again`, async (t) => {
    const w = new World(t);
    await w.event(run(1, 'failure', { [SWEEP]: 'failure' }, { finished: 30 }));
    w.change((db) => { db.failOn = 'PATCH'; });
    const second = run(2, conclusion, { [SWEEP]: conclusion }, { finished: 20, run_attempt: attempt });
    await w.event(second, { status: 1 });
    assert.equal(w.comments().length, 1);
    w.change((db) => { db.failOn = null; });
    await w.event(run(3, 'success', { [SWEEP]: 'skipped' }, { finished: 10 }));
    assert.equal(w.comments().length, 1);
    assert.equal(w.state().jobs[SWEEP].lastBad.runNumber, 2);
  });
}

test('a pass that died before closing is finished by the next one', async (t) => {
  const w = new World(t);
  await w.event(run(1, 'failure', { [SWEEP]: 'failure' }, { finished: 30 }));
  w.change((db) => { db.failOn = 'issue close'; });
  await w.event(run(2, 'success', { [SWEEP]: 'success' }, { finished: 20 }), { status: 1 });
  assert.equal(w.issue().state, 'open');
  w.change((db) => { db.failOn = null; });
  await w.event(run(3, 'success', { [SWEEP]: 'skipped' }, { finished: 10 }));
  assert.equal(w.issue().state, 'closed');
});

test('an issue or a comment by anyone else cannot suppress a report', async (t) => {
  const w = new World(t);
  const bad = run(1, 'failure', { [SWEEP]: 'failure' });
  const claim = `\`Test\` ended \`failure\` on main at ${bad.head_sha}: ${urlOf(bad)}`;
  w.change((db) => {
    db.issues.push({ number: 1, title: TITLE, state: 'open', user: { login: 'someone' }, body: claim, closed_at: null });
    db.issues.push({ number: 2, title: TITLE, state: 'closed', user: { login: BOT }, body: 'x', closed_at: ago(1) });
    db.comments[2] = [{ user: { login: 'someone' }, body: claim }];
  });
  await w.event(bad);
  assert.match(w.issue(3).body, names(bad));
});

// --- Issues written before the state comment existed ---

const legacyReport = (r, jobs) =>
  `\`Test\` ended \`${r.conclusion}\` on main at ${r.head_sha}: ${urlOf(r)}\n\nFailed jobs:\n${jobs.map((j) => `- ${j}`).join('\n') || '(none reported)'}`;
const legacyIssue = (body, more) => ({ number: 1, title: TITLE, state: 'open', user: { login: BOT }, closed_at: null, body, ...more });

test('an open issue without state is taken over from its own reports', async (t) => {
  const w = new World(t);
  const first = run(1, 'failure', { A: 'failure' }, { finished: 9 * 60 });
  const second = run(2, 'failure', { B: 'failure' }, { finished: 60 });
  w.finish(first, second).change((db) => {
    db.issues.push(legacyIssue(`First bad commit seen: ${legacyReport(first, ['A'])}`));
    db.comments[1] = [{ user: { login: BOT }, body: `Still red. ${legacyReport(second, ['B'])}` }];
  });
  await w.event(run(3, 'success', { A: 'success', B: 'skipped' }, { finished: 20 }));
  assert.equal(w.issue().state, 'open', 'B has not passed yet');
  assert.equal(w.comments().length, 1, 'the second run was already reported');
  assert.match(w.issue().body, names(first));
  assert.deepEqual(w.state().reportedRuns, [first.id, second.id]);
  await w.event(run(4, 'success', { A: 'skipped', B: 'success' }, { finished: 10 }));
  assert.equal(w.issue().state, 'closed');
  assert.equal(w.db.issues.length, 1);
});

test('an open issue without state whose run is gone waits for a run newer than now', async (t) => {
  const w = new World(t);
  const gone = run(1, 'failure', { A: 'failure' });
  w.change((db) => db.issues.push(legacyIssue(`First bad commit seen: ${legacyReport(gone, ['A'])}`)));
  await w.event(run(7, 'success', { A: 'success' }, { finished: 20 }));
  assert.equal(w.issue().state, 'open');
  await w.event(run(8, 'success', { A: 'success' }, { finished: 10 }));
  assert.equal(w.issue().state, 'closed');
});

for (const [what, body] of [
  ['no report', 'Looking into it.'],
  ['a broken state', 'Looking into it.\n\n<!-- test-red-on-main-state: {"jobs":} -->'],
  ['an empty state', 'Looking into it.\n\n<!-- test-red-on-main-state: {"jobs":{},"reportedRuns":[],"checkedRuns":[]} -->'],
]) {
  test(`an open issue with ${what} keeps its text and is never closed by itself`, async (t) => {
    const w = new World(t);
    w.change((db) => db.issues.push(legacyIssue(body)));
    await w.event(run(1, 'success', { A: 'success' }, { finished: 30 }));
    await w.event(run(2, 'failure', { A: 'failure' }, { finished: 20 }));
    await w.event(run(3, 'success', { A: 'success' }, { finished: 10 }));
    assert.equal(w.issue().state, 'open');
    assert.equal(w.db.issues.length, 1);
    assert.match(w.issue().body, /Looking into it\.$/);
    assert.equal(w.comments().length, 1);
  });
}

test('a run that a closed issue without state reports opens no second issue', async (t) => {
  const w = new World(t);
  const first = run(1, 'failure', { A: 'failure' }, { finished: 60 });
  const second = run(2, 'failure', { A: 'failure' }, { finished: 50 });
  w.finish(first, second).change((db) => {
    db.issues.push(legacyIssue(`First bad commit seen: ${legacyReport(first, ['A'])}`, { state: 'closed', closed_at: ago(40) }));
    db.comments[1] = [{ user: { login: BOT }, body: `Still red. ${legacyReport(second, ['A'])}` }];
  });
  assert.deepEqual(writes(await w.event(run(3, 'success', { A: 'skipped' }))), []);
});

// --- API use ---

test('a quiet green push reads no jobs and writes nothing', async (t) => {
  const w = new World(t);
  w.finish(run(1, 'success', { A: 'success' }, { finished: 30 }));
  const calls = await w.event(run(2, 'success', { A: 'success' }));
  assert.equal(jobCalls(calls).length, 0);
  assert.deepEqual(writes(calls), []);
});

test('red runs that are already reported cost a quiet green push no job reads', async (t) => {
  const w = new World(t);
  await w.event(run(1, 'failure', { A: 'failure' }, { finished: 30 }));
  await w.event(run(2, 'success', { A: 'success' }, { finished: 20 }));
  assert.equal(jobCalls(await w.event(run(3, 'success', { A: 'success' }))).length, 0);
});

test('while the issue stays open, each newer run is read once', async (t) => {
  const w = new World(t);
  await w.event(run(1, 'failure', { A: 'failure' }, { finished: 60 }));
  for (const number of [2, 3, 4]) {
    const calls = await w.event(run(number, 'success', { A: 'skipped' }, { finished: 60 - number }));
    assert.equal(jobCalls(calls).length, 1);
  }
});

test('the body stays under the GitHub limit when every job fails', async (t) => {
  const w = new World(t);
  const jobs = (result) => Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`A rather long job name, shard number ${i}`, result]));
  await w.event(run(1, 'failure', jobs('failure'), { finished: 30 }));
  await w.event(run(2, 'failure', { ...jobs('success'), Last: 'failure' }, { finished: 20 }));
  assert.equal(w.issue().state, 'open');
  assert.ok(w.issue().body.length < 65_536, `${w.issue().body.length} characters`);
});

// --- The workflow around the script ---

test('the workflow keeps its rights, checks out nothing and queues per job', () => {
  assert.deepEqual(mapping(block(LINES, 'permissions', 0)), { actions: 'read', issues: 'write' });
  assert.equal(block(LINES, 'concurrency', 0), null, 'not on the workflow: a skipped run would take the pending slot');
  const report = block(block(LINES, 'jobs', 0, true), 'report', 2, true);
  assert.deepEqual(mapping(block(report, 'concurrency', 4)), { group: 'test-red-on-main' });
  assert.equal(block(report, 'permissions', 4), null);
  assert.equal(JOB_IF, `github.event.workflow_run.event == 'push' && contains(fromJSON('["success","failure","timed_out","cancelled"]'), github.event.workflow_run.conclusion)`);
  assert.deepEqual(STEPS.map((s) => s.uses), [undefined, undefined], 'no action, so no checkout');
  assert.deepEqual(STEPS.map((s) => s.name), ['Open, update or close the issue', 'Warn when the scripts-tests shards drift apart']);
  assert.deepEqual(STEPS.map((s) => s.if), [undefined, 'always()']);
  // Workflow values reach the scripts as environment variables only.
  for (const step of STEPS) assert.doesNotMatch(step.run, /\$\{\{/);
});

test('the shard drift step still warns', async (t) => {
  const w = new World(t);
  const shard = (n, seconds) => ({
    name: `Node scripts tests (shard ${n}/2)`, conclusion: 'success',
    steps: [{ name: 'Run every scripts/ test file (glob catch-all)', started_at: '2027-01-01T10:00:00Z', completed_at: new Date(Date.parse('2027-01-01T10:00:00Z') + seconds * 1000).toISOString().replace('.000', '') }],
  });
  const r = { ...run(1, 'success', {}), jobs: [shard(1, 100), shard(2, 400)] };
  w.finish(r);
  const result = spawnSync('bash', ['-e', '-c', STEPS[1].run], {
    encoding: 'utf8',
    env: { PATH: `${w.dir}${delimiter}${process.env.PATH}`, FAKE_GH_DB: w.file, REPO, RUN_ID: String(r.id), RUN_URL: r.html_url, MAX_RATIO: '1.5' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /::warning title=scripts-tests shard drift::.*shard 2\/2\) took 400s/);
});

describe('test-red-on-main', { concurrency: true }, () => {
  for (const [name, fn] of cases) it(name, fn);
});
