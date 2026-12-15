#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFCX entry to the load scoreboard. It fixes what an IFCX plan may ask for, fills in the two sides, and runs
 * `load-scoreboard.mjs` unchanged:
 *
 *   node scripts/perf/load-scoreboard-ifcx.mjs run --out DIR --base-dist DIST --branch-dist DIST [--aa] [--rounds N] \
 *     [--plan scripts/perf/ifcx-load-plan.json] [--resume] [--fixtures a,b] [--aa-reference aa/report.json]
 *
 * Lanes are `browser-cold` and `browser-cold-settled` only (README, "IFCX load probe"):
 * - `native-cold` runs Rust `perf_probe`, which cannot load IFCX (load-scoreboard-native.mjs);
 * - the warm lanes read a cache the IFCX branch does not write: it returns before the cache lookup
 *   (useIfcLoader.ts, the `format === 'ifcx'` branch precedes `cache.lookup`), so a reopen would time another cold load;
 * - `boot` and `-early` do not depend on the format and keep their own plans.
 * `--aa` labels the two sides main-A and main-B, two copies of one build (the noise-floor run).
 * Output identity is unverifiable for IFCX rows: its meshes carry no element geometry hash, and the report says so.
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkReferenceLaunchMode, checkResumeLaunchMode, measuredFixturePaths, runLaunch, stageHandDown } from './load-scoreboard-launch.mjs';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import { isIfcxPath } from './viewer-load-probe-ifcx.mjs';
import { loadPlan } from './load-scoreboard.mjs';
import { primaryKey } from './load-scoreboard-frame-mark.mjs';

export const IFCX_LANES = ['browser-cold', 'browser-cold-settled'];
const HERE = fileURLToPath(new URL('.', import.meta.url));

/**
 * The plan with its sides filled in; throws on a lane, fixture, side, round count or floor the IFCX probe cannot use.
 * A comparison carries its A/A reference in the plan, so a later `load-scoreboard.mjs report` keeps the floor.
 */
export function ifcxPlan(template, { baseDist, branchDist, aa = false, rounds, aaReference } = {}) {
  const lanes = template.lanes ?? IFCX_LANES;
  if (lanes.length === 0) throw new Error('plan.lanes is empty');
  for (const lane of lanes) if (!IFCX_LANES.includes(lane)) throw new Error(`lane ${lane} is not measurable for IFCX (allowed: ${IFCX_LANES.join(', ')})`);
  if (!Array.isArray(template.fixtures) || template.fixtures.length === 0) throw new Error('plan.fixtures is empty');
  for (const f of template.fixtures) if (!isIfcxPath(f.path)) throw new Error(`fixture ${f.name} is not an .ifcx file: ${f.path}`);
  if (template.warmOpens) throw new Error('warmOpens has no IFCX lane to feed: the IFCX branch never writes the cache');
  if (!baseDist || !branchDist) throw new Error('--base-dist and --branch-dist are required (an A/A run passes the same dist twice)');
  const n = rounds ?? template.rounds;
  if (!Number.isInteger(n) || n < 1) throw new Error(`rounds must be a positive integer, got ${n}`);
  const floor = aaReference ?? template.aaReference;
  if (aa && resolve(baseDist) !== resolve(branchDist)) throw new Error('an A/A run passes the same dist twice');
  if (aa && floor) throw new Error('an A/A run is judged on its own floor; drop --aa-reference');
  if (!aa && !floor) throw new Error('an IFCX comparison needs --aa-reference (an IFCX A/A report.json); without it the verdict has no noise floor');
  const [base, branch] = aa ? ['main-A', 'main-B'] : ['base', 'branch'];
  return { ...template, kind: aa ? 'aa' : 'compare', lanes, rounds: n, ...(floor ? { aaReference: resolve(floor) } : {}),
    sides: { base: { label: base, dist: resolve(baseDist) }, branch: { label: branch, dist: resolve(branchDist) } } };
}

/** The floor must be an A/A report of this run's launch with a floor for every fixture and lane of the plan, or the verdicts would fall back to own floors. */
function checkAaReference(plan, selected, launch) {
  let ref;
  try { ref = JSON.parse(readFileSync(plan.aaReference, 'utf8')); } catch (err) { throw new Error(`--aa-reference is not a readable JSON report: ${plan.aaReference} (${err.message})`); }
  if (ref?.kind !== 'aa' || typeof ref.floors !== 'object' || ref.floors === null) throw new Error(`--aa-reference is not an A/A report with floors: ${plan.aaReference}`);
  if (ref.host?.timedEvidence !== true) throw new Error(`--aa-reference was a dry run, not timed evidence from the benchmark host: ${plan.aaReference}`);
  // Before the plan lands, so a reference of another launch never strands the out dir (load-scoreboard checks it again).
  checkReferenceLaunchMode(ref.host, launch.provenance, plan.aaReference);
  // Only the fixtures this run measures (--fixtures): an A/A run over a subset has no floors for the rest.
  const fixtures = selected ? plan.fixtures.filter((f) => selected.includes(f.name)) : plan.fixtures;
  for (const f of fixtures) for (const lane of plan.lanes) for (const key of new Set(['interactiveMs', primaryKey(lane, plan.reopenVerdictMark)])) {
    if (!Number.isFinite(ref.floors[f.name]?.[lane]?.[key])) throw new Error(`--aa-reference has no ${key} floor for ${f.name} / ${lane}`);
  }
}

const FLAGS = new Set(['resume', 'aa']);
const OPTIONS = new Set(['out', 'base-dist', 'branch-dist', 'rounds', 'plan', 'fixtures', 'aa-reference']);

function parseArgs(argv) {
  const opt = { command: argv[0] };
  for (let i = 1; i < argv.length; i++) {
    const key = argv[i].startsWith('--') ? argv[i].slice(2) : null;
    const value = argv[i + 1];
    if (key !== null && opt[key] !== undefined) throw new Error(`--${key} given twice`);
    if (FLAGS.has(key)) opt[key] = true;
    else if (OPTIONS.has(key) && value !== undefined && !value.startsWith('--')) { opt[key] = value; i++; }
    else throw new Error(`unknown or incomplete argument ${argv[i]}`);
  }
  return opt;
}

function main(opt) {
  if (opt.command !== 'run' || !opt.out) throw new Error('usage: load-scoreboard-ifcx.mjs run --out DIR --base-dist DIST --branch-dist DIST [--aa] [--rounds N] [--plan FILE] [--resume] [--fixtures a,b] [--aa-reference FILE]');
  const out = resolve(opt.out);
  const planPath = join(out, 'ifcx-plan.json');
  // Once, ignoring any inherited hand-down: the child gets this stage dir, so the check and the rows see one launch.
  const { stageDir } = runLaunch(true, { ...process.env, IFC_SCOREBOARD_STAGE_DIR: undefined });
  const handDown = stageHandDown(stageDir); // from wslpath: trusted where no mount table can check it, with no second lookup
  const selected = opt.fixtures?.split(',');
  const launchOf = (plan) => runLaunch(true, { ...process.env, ...handDown }, undefined,
    measuredFixturePaths(plan.fixtures, selected, resolve(HERE, '../..'))); // the measured fixtures decide 9P or not
  if (opt.resume) {
    // The run reuses its order.json, sides and floor: resume exactly the plan it started with.
    if (!existsSync(planPath)) throw new Error(`--resume needs ${planPath}; start a new run without --resume`);
    const changed = ['plan', 'rounds', 'aa', 'base-dist', 'branch-dist', 'aa-reference'].filter((key) => opt[key] !== undefined);
    if (changed.length) throw new Error(`--resume takes the plan already in ${planPath}; drop ${changed.map((k) => `--${k}`).join(', ')}`);
    const saved = JSON.parse(readFileSync(planPath, 'utf8'));
    checkResumeLaunchMode([], launchOf(saved).provenance); // a mixed or unknown fixture read: refused here, not in the child
    if (saved.aaReference) checkAaReference(saved, selected, launchOf(saved));
  } else {
    for (const f of ['ifcx-plan.json', 'samples.jsonl', 'order.json']) if (existsSync(join(out, f))) throw new Error(`${join(out, f)} exists; pass --resume or use a new --out`);
    const template = JSON.parse(readFileSync(resolve(opt.plan ?? join(HERE, 'ifcx-load-plan.json')), 'utf8'));
    const plan = ifcxPlan(template, { baseDist: opt['base-dist'], branchDist: opt['branch-dist'], aa: opt.aa === true,
      rounds: opt.rounds === undefined ? undefined : Number(opt.rounds), aaReference: opt['aa-reference'] });
    for (const side of Object.values(plan.sides)) if (!existsSync(join(side.dist, 'index.html'))) throw new Error(`dist has no index.html: ${side.dist}`);
    for (const name of opt.fixtures?.split(',') ?? []) if (!plan.fixtures.some((f) => f.name === name)) throw new Error(`--fixtures: ${name} is not in the plan`);
    checkResumeLaunchMode([], launchOf(plan).provenance); // before the plan lands, so the out dir stays reusable
    if (plan.aaReference) checkAaReference(plan, selected, launchOf(plan));
    // Run load-scoreboard's own plan checks (fixture files, unique names) from the repo root before the plan lands,
    // so a plan the child would refuse never strands the out dir.
    mkdirSync(out, { recursive: true });
    const draft = `${planPath}.draft`;
    writeFileSync(draft, JSON.stringify(plan, null, 2) + '\n');
    const cwd = process.cwd();
    try { process.chdir(resolve(HERE, '../..')); loadPlan(draft); } catch (err) { rmSync(draft, { force: true }); throw err; } finally { process.chdir(cwd); }
    renameSync(draft, planPath);
  }
  const args = [join(HERE, 'load-scoreboard.mjs'), 'run', '--plan', planPath, '--out', out];
  if (opt.resume) args.push('--resume');
  if (opt.fixtures) args.push('--fixtures', opt.fixtures);
  // Fixture paths in the plan are relative to the repository root; the floor travels in the plan.
  const child = spawnSync(process.execPath, args, { stdio: 'inherit', cwd: resolve(HERE, '../..'),
    env: { ...process.env, ...handDown } });
  if (child.error) throw child.error;
  if (child.signal) throw new Error(`load-scoreboard.mjs was killed by ${child.signal}`);
  return child.status ?? 1;
}

if (isMainEntry(import.meta.url)) {
  try { process.exit(main(parseArgs(process.argv.slice(2)))); } catch (err) { console.error(err.message); process.exit(2); }
}
