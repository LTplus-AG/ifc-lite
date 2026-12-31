/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runs the steps of a real workflow job, so a test can assert what the lane DOES.
 *
 * Every `if:` is evaluated and every `run:` is executed by bash, with stand-ins
 * for `node`, `gh` and `npm` on PATH that log each call. Tests then assert on
 * the calls: which script ran, with which arguments, and with which environment.
 * Rewording a step changes nothing; breaking one does.
 *
 * What it does not do: `uses:` steps are recorded and not run, and `permissions`,
 * `concurrency` and `timeout-minutes` have no effect here.
 *
 * Needs the `yaml` package. A test that CI runs without installing packages
 * must not import this; put its workflow tests in a file of their own.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { conditionHolds, interpolate } from './workflow-expressions.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..', '..', '..');
const WORKFLOWS = join(ROOT, '.github', 'workflows');
const COMMANDS = ['node', 'gh', 'npm'];

export const loadWorkflow = (file) => parse(readFileSync(join(WORKFLOWS, file), 'utf8'));
/** Every workflow, parsed, by file name. */
export const loadWorkflows = () =>
  new Map(readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f)).map((f) => [f, loadWorkflow(f)]));

/**
 * One rule of a stand-in: `on('gh', ['issues/1/labels', 'POST'], { exit: 1 })`.
 * Later answers go to later calls; the last one repeats.
 */
export const on = (command, match, ...answers) => ({ command, match: [match].flat(), answers: answers.length > 0 ? answers : [{}] });
/** Let the real script run, for a script whose decision is part of the lane. */
export const REAL = { real: true };

/** Whether GitHub would start a job, given its event and the results of its `needs`. */
export function jobRuns(workflow, jobId, context) {
  const results = [workflow.jobs[jobId].needs ?? []].flat().map((id) => context.needs[id].result);
  const status = results.some((r) => r === 'failure') ? 'failure' : results.every((r) => r === 'success') ? 'success' : 'skipped';
  return conditionHolds(workflow.jobs[jobId].if, { ...context, status });
}

/** `key=value` and `key<<EOF` lines of a GITHUB_OUTPUT or GITHUB_ENV file. */
function readKeyValues(file) {
  const out = {};
  const lines = readFileSync(file, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const heredoc = /^([\w-]+)<<(.+)$/.exec(lines[i]);
    if (heredoc) {
      const end = lines.indexOf(heredoc[2], i + 1);
      // GitHub fails the step on this. Going on from -1 would start the file over, forever.
      if (end === -1) throw new Error(`\`${heredoc[1]}\` has no closing line \`${heredoc[2]}\`.`);
      out[heredoc[1]] = lines.slice(i + 1, end).join('\n');
      i = end;
      continue;
    }
    const at = lines[i].indexOf('=');
    if (at > 0) out[lines[i].slice(0, at)] = lines[i].slice(at + 1);
  }
  return out;
}

const shellArgs = (shell) => {
  if (shell === undefined) return ['-e'];
  if (shell === 'bash') return ['--noprofile', '--norc', '-eo', 'pipefail'];
  throw new Error(`This runner does not implement \`shell: ${shell}\`.`);
};

/**
 * @param {object} workflow a parsed workflow
 * @param {string} jobId
 * @param {object} opts
 * @param {object} opts.context `github`, `secrets`, `vars`, `needs`
 * @param {object[]} opts.rules answers of the stand-ins, first match wins
 * @param {string[]} [opts.only] run just these steps (by name), with
 *   `context.steps` standing in for the ones before them
 * @param {Record<string, string>} [opts.files] files already in RUNNER_TEMP
 * @returns {{ status: string, steps: object[], calls: object[], temp: Record<string, string> }}
 */
export function runJob(workflow, jobId, { context, rules, only, files = {} }) {
  const job = workflow.jobs[jobId];
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-lane-')));
  try {
    const [bin, temp, state] = ['bin', 'temp', 'state'].map((name) => join(dir, name));
    for (const d of [bin, temp, state]) mkdirSync(d);
    const calls = join(state, 'calls.jsonl');
    writeFileSync(calls, '');
    for (const [name, content] of Object.entries(files)) writeFileSync(join(temp, name), content);
    for (const command of COMMANDS) {
      const target = [process.execPath, join(HERE, 'command-double.mjs'), state, command].map((a) => `'${a}'`).join(' ');
      writeFileSync(join(bin, command), `#!/bin/sh\nexec ${target} "$@"\n`, { mode: 0o755 });
    }

    const live = { ...context, runner: { temp }, steps: { ...context.steps }, status: 'success', env: {} };
    const addEnv = (block) => {
      for (const [k, v] of Object.entries(block ?? {})) live.env[k] = interpolate(v, live);
    };
    addEnv(workflow.env);
    addEnv(job.env);
    const jobEnv = { ...live.env };

    if (only) {
      const names = new Set(job.steps.map((s) => s.name));
      const missing = only.filter((name) => !names.has(name));
      if (missing.length > 0) throw new Error(`Job ${jobId} has no step named ${missing.join(', ')}`);
    }

    const steps = [];
    for (const [i, step] of job.steps.entries()) {
      if (only && !only.some((name) => name === step.name)) continue;
      live.env = { ...jobEnv };
      const ran = conditionHolds(step.if, live);
      if (ran) addEnv(step.env);
      let result = { outcome: ran ? 'success' : 'skipped', output: '' };
      const outputs = {};
      if (ran && step.run !== undefined) {
        const [out, env, summary] = ['output', 'env', 'summary'].map((name) => join(state, `${i}.${name}`));
        for (const f of [out, env, summary]) writeFileSync(f, '');
        writeFileSync(join(state, 'state.json'), JSON.stringify({ rules, step: step.name }));
        const r = spawnSync('bash', [...shellArgs(step.shell ?? job.defaults?.run?.shell ?? workflow.defaults?.run?.shell), '-c', interpolate(step.run, live)], {
          cwd: step['working-directory'] === undefined ? ROOT : interpolate(step['working-directory'], live),
          encoding: 'utf8',
          env: {
            ...live.env,
            PATH: [bin, '/usr/local/bin', '/usr/bin', '/bin'].join(delimiter),
            HOME: dir,
            RUNNER_TEMP: temp,
            GITHUB_WORKSPACE: ROOT,
            GITHUB_OUTPUT: out,
            GITHUB_ENV: env,
            GITHUB_STEP_SUMMARY: summary,
          },
        });
        if (r.error) throw r.error;
        result = { outcome: r.status === 0 ? 'success' : 'failure', output: `${r.stdout}${r.stderr}` };
        Object.assign(outputs, readKeyValues(out));
        Object.assign(jobEnv, readKeyValues(env));
      }
      const conclusion = result.outcome === 'failure' && step['continue-on-error'] === true ? 'success' : result.outcome;
      if (conclusion === 'failure') live.status = 'failure';
      if (step.id !== undefined) live.steps[step.id] = { outputs, outcome: result.outcome, conclusion };
      steps.push({ name: step.name ?? step.uses, uses: step.uses, ran, conclusion, outputs, ...result });
    }

    const logged = readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const unexpected = logged.filter((c) => c.rule === -1).map((c) => `${c.step}: ${c.command} ${c.argv.join(' ')}`);
    if (unexpected.length > 0) throw new Error(`The job made calls no rule answers:\n${unexpected.join('\n')}`);
    const refused = logged.filter((c) => c.refused !== undefined).map((c) => `${c.step}: ${c.command} ${c.argv.join(' ')}: ${c.refused}`);
    if (refused.length > 0) throw new Error(`An answer could not write its file:\n${refused.join('\n')}`);
    const left = Object.fromEntries(
      readdirSync(temp).map((f) => [f, readFileSync(join(temp, f), 'utf8')]),
    );
    return { status: live.status, steps, calls: logged, temp: left };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The calls that ran one script of this repository, however its path was spelled. */
export const scriptCalls = (calls, script) =>
  calls.filter((c) => c.command === 'node' && c.argv.some((a) => a === script || a === join(ROOT, script)));

/** `--flag value` pairs of a call; a flag without a value is `true`. */
export function flags(call) {
  const out = {};
  for (const [i, arg] of call.argv.entries()) {
    if (!arg.startsWith('--')) continue;
    const next = call.argv[i + 1];
    out[arg] = next === undefined || next.startsWith('--') ? true : next;
  }
  return out;
}
