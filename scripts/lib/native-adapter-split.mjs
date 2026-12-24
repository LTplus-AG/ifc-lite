/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The parallel native-adapter lane. Six jobs run the lane's steps at once and
 * the strict judge, job id `native-adapter` (no `name:`), is the verdict the
 * nightly record, the bisect and test.yml already read. A failing lane step
 * stays continue-on-error so the job's other lanes still report, then that
 * job's verdict step exits non-zero. The judge runs under `!cancelled()` and
 * fails unless every lane succeeded.
 *
 * One Rust cache: `na-native` saves `geometry-platform-adapter-v1` on the
 * single job's old condition. Every other setup-wasm-build in this workflow
 * restores that prefix and does not save.
 *
 * This module is the single source of that shape. splitProblems is the audit
 * check-native-adapter-triggers.mjs runs. Node built-ins only (the guard runs
 * before `pnpm install`).
 */

import { jobCondition } from './workflow-job-condition.mjs';
import { jobBlock, WORKFLOW } from './native-adapter-nightly.mjs';

/**
 * Lane jobs and what each needs. na-cli-parity stages its own retained engine and
 * builds its own CLI (cli-stage) instead of waiting for na-viewer, whose real
 * retained viewer step is the longest step in the lane and hands it nothing.
 */
export const SPLIT_NEEDS = {
  'na-native': [],
  'na-emscripten': [],
  'na-wasm': [],
  'na-viewer': ['na-emscripten', 'na-wasm'],
  'na-browser': ['na-native', 'na-emscripten'],
  'na-cli-parity': ['na-native', 'na-emscripten', 'na-wasm'],
};
export const SPLIT_LANE_JOBS = Object.keys(SPLIT_NEEDS);
/** The strict judge. Its id is what the coverage record and the bisect read. */
export const SPLIT_JUDGE = 'native-adapter';
export const SPLIT_JOBS = [...SPLIT_LANE_JOBS, SPLIT_JUDGE];

/** The opt-in gate, whitespace collapsed (check-native-adapter-triggers.mjs holds the judge's exact lines). */
export const OPT_IN_GATE = "(!inputs.bisect_sha || inputs.bisect_adapter) && ( inputs.batch == true || github.event_name != 'pull_request' || (contains(github.event.pull_request.labels.*.name, 'ci:native-adapter') && github.event.pull_request.draft != true && (github.event.action != 'labeled' || github.event.label.name == 'ci:native-adapter')))";

/** The one job that writes the adapter Rust cache. Siblings restore it. */
export const CACHE_WRITER = 'na-native';
export const CACHE_PREFIX = 'geometry-platform-adapter-v1';
/** The single job's save condition: main, nightly or a manual run, never a bisect probe. */
export const CACHE_SAVE_IF = `\${{ github.ref == 'refs/heads/main' && !inputs.bisect_sha && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') }}`;

/**
 * Every judged lane and the split's [job, step id] pairs. A lane is green only
 * when all its split steps are. Eighteen lanes: the seventeen the single job
 * gathered, plus FINISH_JOIN, which that job ran as a hard step with no id.
 */
export const LANES = [
  ['HALFSPACE_GENERATED', [['na-native', 'halfspace-generated']]],
  ['HALFSPACE_FETCH', [['na-native', 'halfspace-fetch']]],
  ['M3_NATIVE', [['na-native', 'm3-native']]],
  ['M3_BROWSER', [['na-browser', 'm3-browser']]],
  ['NATIVE_COMPARE', [['na-native', 'native-compare']]],
  ['NATIVE_CTEST', [['na-native', 'native-ctest']]],
  ['NATIVE_CONSUMERS', [['na-native', 'native-consumers']]],
  ['WASM_CTEST', [['na-emscripten', 'wasm-ctest']]],
  ['BROWSER_WORKERS', [['na-emscripten', 'browser-workers']]],
  ['BROWSER_RUNTIME', [['na-browser', 'browser-runtime']]],
  // retained-browser-contract.mjs reads rust/wasm-bindings/smlib/m11-i-native-instances.json, a native reference.
  ['BROWSER_API', [['na-cli-parity', 'browser-api']]],
  ['GENERATED_TYPES', [['na-wasm', 'generated-types']]],
  ['PACKAGE_BOUNDARY', [['na-wasm', 'package-boundary']]],
  ['RETAINED_CLIPPY', [['na-wasm', 'retained-clippy']]],
  // cli-stage stages the engine and builds the CLI the parity tests run on.
  ['CLI_RETAINED', [['na-viewer', 'cli-retained'], ['na-cli-parity', 'cli-stage'], ['na-cli-parity', 'cli-parity']]],
  ['VIEWER_RETAINED', [['na-viewer', 'viewer-retained'], ['na-cli-parity', 'browser-parity']]],
  ['OPEN_TESSELLATION', [['na-native', 'open-tessellation']]],
  ['FINISH_JOIN', [['na-native', 'finish-join']]],
].map(([lane, split]) => ({ lane, split }));

/** The judged step ids of one split job. */
export const jobLaneSteps = (job) => LANES.flatMap((l) => l.split.filter(([j]) => j === job).map(([, step]) => step));

/** Whether every one of `steps` (a `toJSON(steps)` object) has outcome success; `missing` lists the others. */
export function stepVerdict(steps, ids) {
  const missing = ids.filter((id) => steps?.[id]?.outcome !== 'success').map((id) => `${id}=${steps?.[id]?.outcome ?? 'absent'}`);
  return { ok: missing.length === 0, missing };
}

/** One lane's outcome across split jobs: success only if every mapped step succeeded. */
export function splitLaneOutcome(lane, stepsByJob) {
  const outcomes = lane.split.map(([job, step]) => stepsByJob[job]?.[step]?.outcome ?? 'absent');
  return outcomes.find((o) => o !== 'success') ?? 'success';
}

/**
 * The strict judge over `needs` (the `toJSON(needs)` object). A skipped or
 * cancelled job, a verdict other than success, and two different commits all
 * fail, and so does any lane whose steps did not.
 */
export function judge(needs) {
  const problems = [];
  const stepsByJob = {};
  const heads = new Set();
  for (const job of SPLIT_LANE_JOBS) {
    const n = needs?.[job];
    if (!n) { problems.push(`${job}: not in needs`); continue; }
    if (n.result !== 'success') problems.push(`${job}: result ${n.result}`);
    if (n.outputs?.verdict !== 'success') problems.push(`${job}: verdict ${n.outputs?.verdict || 'absent'}`);
    if (n.outputs?.head) heads.add(n.outputs.head); else problems.push(`${job}: no head commit`);
    try { stepsByJob[job] = JSON.parse(n.outputs?.steps || '{}'); } catch { problems.push(`${job}: unreadable steps output`); }
  }
  if (heads.size > 1) problems.push(`lane jobs ran different commits: ${[...heads].join(', ')}`);
  const lanes = LANES.map((lane) => ({ lane: lane.lane, outcome: splitLaneOutcome(lane, stepsByJob) }));
  for (const { lane, outcome } of lanes) if (outcome !== 'success') problems.push(`${lane}=${outcome}`);
  return { ok: problems.length === 0, problems, lanes };
}

const GROUP = (id) => `geometry-platform-${id}-\${{ !inputs.batch && github.event.pull_request.number || github.run_id }}`;
/** The verdict job keeps the group the nightly guard already requires, so a lane job cannot share it. */
const JUDGE_GROUP = `geometry-platform-\${{ !inputs.batch && github.event.pull_request.number || github.run_id }}`;
const CANCEL = `\${{ github.event_name == 'pull_request' && !inputs.batch }}`;
const steps = (block) => block.split(/^ {6}- /m).slice(1);
const has = (block, line) => block.split('\n').some((l) => l.trim() === line);
/** The setup-wasm-build inputs that pick the restored cache; shared-key defaults to main in the action. */
const CACHE_KEYS = ['cache-prefix', 'shared-key', 'pinned-rust-cache', 'cache-bin'];
const CACHE_SPEC = { 'cache-prefix': CACHE_PREFIX, 'shared-key': 'main', 'pinned-rust-cache': "'true'", 'cache-bin': "'false'" };
const cacheInputs = (step) => ({ 'shared-key': 'main', ...Object.fromEntries([...step.matchAll(/^ {10}([\w-]+): (.+?)\s*$/gm)].map((m) => [m[1], m[2]])) });
/** browser-corpus downloads these by name. Only na-viewer uploads them, and only for a corpus run, so a batch call does not put them in test.yml's artifact namespace. */
const CONSUMED_ARTIFACTS = ['cli-retained-engine', 'cli-dist'];
const CORPUS_UPLOAD_IF = "if: inputs.corpus == true || github.event_name == 'schedule'";

/** Blocks of the jobs that run the lane: the six lane jobs and the judge. */
export function laneJobBlocks(text) {
  return SPLIT_JOBS.map((id) => ({ id, block: jobBlock(text, id) })).filter((j) => j.block !== null);
}

/** The audit of the parallel lane. Every job must be present. */
export function splitProblems(text) {
  const out = [];
  const missing = SPLIT_JOBS.filter((id) => jobBlock(text, id) === null);
  if (missing.length > 0) return [`${WORKFLOW}: the native-adapter split is partial; missing job(s) ${missing.join(', ')} (scripts/lib/native-adapter-split.mjs)`];
  for (const retired of ['na-split-judge', 'na-split-compare']) {
    if (jobBlock(text, retired) !== null) out.push(`${WORKFLOW}: retired shadow job ${retired} must be removed now that ${SPLIT_JUDGE} is the verdict`);
  }
  const lanes = LANES.map((l) => l.lane);
  if (lanes.length !== 18 || new Set(lanes).size !== 18) out.push(`${WORKFLOW}: LANES must name exactly 18 judged lanes, got ${lanes.join(' ')}`);
  for (const id of SPLIT_JOBS) {
    const block = jobBlock(text, id);
    const needs = id === SPLIT_JUDGE ? SPLIT_LANE_JOBS : SPLIT_NEEDS[id];
    // Downstream lane jobs skip a superseded run's leftovers; the judge must still run and fail.
    const prefix = needs.length === 0 ? '' : id === SPLIT_JUDGE ? '!cancelled() && ' : "!cancelled() && !contains(needs.*.result, 'cancelled') && ";
    const expected = `${prefix}${OPT_IN_GATE}`;
    let condition;
    try {
      condition = jobCondition(block, id)?.replace(/\s+/g, ' ') ?? null;
    } catch (err) {
      out.push(`${WORKFLOW}: ${err.message}`);
    }
    if (condition !== undefined && condition !== expected) out.push(`${WORKFLOW}: split job ${id} must be gated on exactly: ${expected}`);
    const group = id === SPLIT_JUDGE ? JUDGE_GROUP : GROUP(id);
    if (!block.includes(`\n    concurrency:\n      group: ${group}\n      cancel-in-progress: ${CANCEL}\n`)) {
      out.push(`${WORKFLOW}: split job ${id} needs its own job-level concurrency group ${group} (a shared group serialises or cancels sibling jobs) with cancel-in-progress only for labelled pull_request runs`);
    }
    // An absent key is a root job; any other form (a scalar `needs: na-wasm`, a block list) is
    // unreadable here and must not pass as "no needs": GitHub would still serialise on it.
    const declared = /^ {4}needs:/m.test(block);
    const flow = block.match(/^ {4}needs: \[([^\]]*)\]\s*$/m);
    const listed = flow ? flow[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
    if (declared && !flow) out.push(`${WORKFLOW}: split job ${id} declares needs: in a form this audit cannot read; write it as a flow list, needs: [${needs.join(', ')}], or drop the key for a root job`);
    else if (listed.length !== needs.length || needs.some((n) => !listed.includes(n))) out.push(`${WORKFLOW}: split job ${id} must need exactly [${needs.join(', ')}]`);
    if (/^ {4}name:/m.test(block)) out.push(`${WORKFLOW}: split job ${id} must not set name: (the judge is native-adapter, which the coverage record reads by id)`);
    if (/^ {4}continue-on-error:/m.test(block)) out.push(`${WORKFLOW}: split job ${id} must not set job-level continue-on-error (a failing lane is red immediately; the judge still prints every lane)`);
    const budget = block.match(/^ {4}timeout-minutes: (\d+)\s*$/m);
    if (!budget || Number(budget[1]) > 90) out.push(`${WORKFLOW}: split job ${id} needs a literal timeout-minutes of at most 90`);
    const own = steps(block).filter((s) => /\buses: actions\/checkout@/.test(s) && !/^\s*repository:/m.test(s));
    if (own.length === 0 || own.some((s) => !has(s, `ref: \${{ inputs.bisect_sha }}`))) out.push(`${WORKFLOW}: every checkout of this repository in split job ${id} must use ref: \${{ inputs.bisect_sha }} (a bisect probe tests that commit)`);
    for (const s of steps(block).filter((t) => /\buses: actions\/upload-artifact@/.test(t))) {
      const name = s.match(/^\s*name: (\S+)\s*$/m)?.[1] ?? '';
      const consumed = CONSUMED_ARTIFACTS.includes(name);
      if (consumed) {
        if (id !== 'na-viewer' || !has(s, CORPUS_UPLOAD_IF)) out.push(`${WORKFLOW}: ${name} is downloaded by browser-corpus; only na-viewer may upload it, and only when ${CORPUS_UPLOAD_IF}`);
      } else if (!name.startsWith('na-')) {
        out.push(`${WORKFLOW}: split job ${id} uploads '${name}'; split artifacts are named na-* (test.yml shares the run's artifact namespace) unless browser-corpus downloads them by name`);
      }
      if (!has(s, 'overwrite: true')) out.push(`${WORKFLOW}: split job ${id} uploads '${name}' without overwrite: true (a re-run replaces them)`);
    }
    for (const s of steps(block).filter((t) => /uses: \.\/\.github\/actions\/setup-wasm-build/.test(t))) {
      out.push(...cacheStepProblems(id, s));
    }
    if (SPLIT_LANE_JOBS.includes(id)) {
      for (const step of jobLaneSteps(id)) {
        const s = steps(block).find((t) => has(t, `id: ${step}`));
        if (!s || !has(s, 'continue-on-error: true')) out.push(`${WORKFLOW}: split job ${id} must run lane step ${step} with continue-on-error (the job's other lanes still report; the verdict step fails the job)`);
      }
      const verdict = steps(block).find((t) => has(t, 'id: verdict'));
      if (!verdict || !has(verdict, 'if: always()') || !verdict.includes(`node scripts/native-adapter-split.mjs verdict --job ${id}`) || !has(block, `verdict: \${{ steps.verdict.outputs.verdict }}`) || /^\s*continue-on-error:/m.test(verdict)) {
        out.push(`${WORKFLOW}: split job ${id} must end with an if: always() step id verdict running scripts/native-adapter-split.mjs verdict --job ${id}, published as the job output verdict, and that step must not be continue-on-error (it exits non-zero when a lane it owns failed)`);
      }
    }
  }
  out.push(...cacheWriterProblems(text));
  // A named list dropped pkg-diff, which the viewer build imports.
  const wasmUpload = steps(jobBlock(text, 'na-wasm')).find((t) => has(t, 'name: na-split-wasm-pkg'));
  if (!wasmUpload || !has(wasmUpload, 'path: packages/wasm/pkg*') || !has(wasmUpload, 'include-hidden-files: true')) out.push(`${WORKFLOW}: na-wasm must hand over every bundle build-wasm.sh writes (path: packages/wasm/pkg*, include-hidden-files: true) as na-split-wasm-pkg`);
  // tiles3d's build refuses an engine without its context WASM, which @ifc-lite/wasm does not carry (#14696).
  const contextWasm = 'packages/tiles3d/src/metadata-wasm';
  if (!steps(jobBlock(text, 'na-wasm')).some((t) => has(t, 'name: na-split-context-wasm') && has(t, `path: ${contextWasm}/ifc_lite_context_bg.wasm`))) out.push(`${WORKFLOW}: na-wasm must hand over the tiles3d context WASM as na-split-context-wasm`);
  const wasmSteps = steps(jobBlock(text, 'na-wasm'));
  const glueAt = wasmSteps.findIndex((t) => has(t, `run: git diff --exit-code -- ${contextWasm}`) && !/^\s*(continue-on-error|if):/m.test(t));
  const builtAt = wasmSteps.findIndex((t) => has(t, 'run: node packages/tiles3d/scripts/build-metadata-wasm.mjs'));
  if (builtAt < 0 || glueAt < builtAt) out.push(`${WORKFLOW}: na-wasm must compare the committed context glue with the generated one after building it (git diff --exit-code -- ${contextWasm}); only the binary is handed over`);
  for (const id of SPLIT_LANE_JOBS) {
    const own = steps(jobBlock(text, id));
    if (own.some((t) => /download-artifact@/.test(t) && has(t, 'name: na-split-wasm-pkg')) && !own.some((t) => /download-artifact@/.test(t) && has(t, 'name: na-split-context-wasm') && has(t, `path: ${contextWasm}`))) out.push(`${WORKFLOW}: split job ${id} takes na-wasm's engine, so it must also download na-split-context-wasm to ${contextWasm}`);
  }
  const viewerUploads = steps(jobBlock(text, 'na-viewer')).filter((t) => /\buses: actions\/upload-artifact@/.test(t));
  const engine = viewerUploads.find((t) => has(t, 'name: cli-retained-engine'));
  const dist = viewerUploads.find((t) => has(t, 'name: cli-dist'));
  if (!engine || !has(engine, 'include-hidden-files: true') || !has(engine, `path: \${{ runner.temp }}/cli-retained-engine`)) {
    out.push(`${WORKFLOW}: na-viewer must upload cli-retained-engine (path: \${{ runner.temp }}/cli-retained-engine, include-hidden-files: true); browser-corpus downloads that artifact`);
  }
  if (!dist || !has(dist, 'path: packages/cli/dist')) out.push(`${WORKFLOW}: na-viewer must upload cli-dist (path: packages/cli/dist); browser-corpus downloads that artifact`);
  // na-cli-parity no longer needs na-viewer: it stages its own engine and builds its own
  // CLI from na-wasm's packages, behind the same no-rebuild guard na-viewer runs.
  const parity = steps(jobBlock(text, 'na-cli-parity'));
  const stageAt = parity.findIndex((t) => has(t, 'id: cli-stage'));
  const guardAt = parity.findIndex((t) => t.includes('wasm-pack is on this runner'));
  const stage = parity[stageAt] ?? '';
  if (stageAt < 0 || !stage.includes('node scripts/stage-cli-retained-engine.mjs') || !stage.includes('pnpm build --filter=@ifc-lite/cli') || !stage.includes('--out "$RUNNER_TEMP/cli-retained-engine"')) {
    out.push(`${WORKFLOW}: na-cli-parity must stage its retained engine (node scripts/stage-cli-retained-engine.mjs --out "$RUNNER_TEMP/cli-retained-engine") and build the CLI (pnpm build --filter=@ifc-lite/cli) in step id cli-stage`);
  }
  if (guardAt < 0 || (stageAt >= 0 && guardAt > stageAt)) out.push(`${WORKFLOW}: na-cli-parity must refuse a wasm-pack runner before cli-stage (the CLI build would rebuild instead of using na-wasm's packages)`);
  // An executed run: line, not a comment or an echo that only names the command. Not continue-on-error: the job is the verdict.
  const judge = jobBlock(text, SPLIT_JUDGE) ?? '';
  const judgeStep = steps(judge).find((t) => /^ {8}run: node scripts\/native-adapter-split\.mjs judge\s*$/m.test(t));
  if (!judgeStep || /^\s*continue-on-error:/m.test(judgeStep) || !has(judgeStep, 'if: always()') || !has(judgeStep, `NEEDS_JSON: \${{ toJSON(needs) }}`)) {
    out.push(`${WORKFLOW}: ${SPLIT_JUDGE} must run scripts/native-adapter-split.mjs judge in an if: always() step with NEEDS_JSON: \${{ toJSON(needs) }} and no continue-on-error (success only if every lane job succeeded, skipped included)`);
  }
  return out;
}

/** One setup-wasm-build step: the shared prefix, and save only from the writer. */
function cacheStepProblems(id, step) {
  const inputs = cacheInputs(step);
  const out = [];
  if (CACHE_KEYS.some((k) => inputs[k] !== CACHE_SPEC[k])) {
    out.push(`${WORKFLOW}: split job ${id} must use the single adapter Rust cache (setup-wasm-build ${CACHE_KEYS.map((k) => `${k}: ${CACHE_SPEC[k]}`).join(', ')})`);
  }
  if (id === CACHE_WRITER) {
    if (inputs['save-if'] !== CACHE_SAVE_IF) out.push(`${WORKFLOW}: ${CACHE_WRITER} must save the adapter Rust cache on the single job's condition (save-if: ${CACHE_SAVE_IF}); it is the only writer`);
  } else if (inputs['save-if'] !== "'false'") {
    out.push(`${WORKFLOW}: split job ${id} must restore its Rust cache only (setup-wasm-build save-if: 'false'); ${CACHE_WRITER} is the only writer`);
  }
  return out;
}

/** native-corpus builds one shard. It restores the same prefix and must not save a second copy. */
function cacheWriterProblems(text) {
  const corpus = steps(jobBlock(text, 'native-corpus') ?? '').filter((t) => /uses: \.\/\.github\/actions\/setup-wasm-build/.test(t));
  if (corpus.length !== 1) return [`${WORKFLOW}: native-corpus must restore the adapter Rust cache once and not save it`];
  const inputs = cacheInputs(corpus[0]);
  const out = [];
  if (inputs['save-if'] !== "'false'" || inputs['cache-prefix'] !== CACHE_PREFIX) {
    out.push(`${WORKFLOW}: native-corpus must restore ${CACHE_PREFIX} only (save-if: 'false'); a shard must not seed the adapter cache`);
  }
  const writers = SPLIT_JOBS.filter((id) => steps(jobBlock(text, id)).some((t) => /uses: \.\/\.github\/actions\/setup-wasm-build/.test(t) && cacheInputs(t)['save-if'] === CACHE_SAVE_IF));
  if (writers.length !== 1 || writers[0] !== CACHE_WRITER) out.push(`${WORKFLOW}: exactly ${CACHE_WRITER} may save the adapter Rust cache, found ${writers.join(', ') || 'none'}`);
  return out;
}
