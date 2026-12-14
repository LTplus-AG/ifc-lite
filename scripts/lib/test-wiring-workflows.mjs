/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Workflow-text readers for `scripts/check-test-wiring.mjs`: does a workflow
 * line run a script, which root package.json scripts and fanned-out tasks CI
 * reaches, and which files its `node --test` steps name. Pure functions over
 * text; reading the workflow files stays in the gate.
 *
 * WHAT THE GATE CANNOT SEE. It is lexical throughout — it reads workflow
 * text, it never evaluates it — and two consequences are worth stating rather
 * than discovering:
 *
 *   - JOB AND STEP CONDITIONS ARE NOT EVALUATED. A gate whose only step sits
 *     in a job with `if: false`, or behind a `github.event_name` guard that
 *     never holds, counts as wired here. Deciding otherwise would mean
 *     evaluating GitHub Actions expressions against a hypothetical event
 *     payload, which is a different program from this one. "Wired" here means
 *     "some workflow line spawns it", not "it ran on this commit".
 *
 *   - THE SPAWN TEST IS PER-LINE, NOT PER-COMMAND. `workflowInvokes` asks
 *     whether a line both names the path and spawns node, so
 *     `node -e "1" && cp scripts/check-copied.mjs /tmp/x` satisfies it even
 *     though the `node` and the path belong to different commands. It is a
 *     heuristic, chosen over a shell parser: it already rejects the shapes
 *     that occur (a `paths:` filter, an artifact glob, a commented-out step),
 *     and the residue takes deliberate effort to construct.
 */

/**
 * True when some workflow RUNS `rel` — the path has to sit on a line that also
 * spawns node. A path can appear in a workflow for reasons that execute
 * nothing (a `paths:` trigger filter, an artifact glob, a `cp`), and reading a
 * bare mention as wiring is the same false green the gate exists to
 * reject, one level up.
 *
 * PER LINE, NOT PER COMMAND: this asks only whether ONE line carries both the
 * path and a `node` spawn, so `node -e "1" && cp scripts/check-copied.mjs
 * /tmp/x` passes even though the `node` and the path belong to different
 * commands, as does any other line that pairs an unrelated node invocation
 * with a mention. Splitting on shell operators would not fix it either — the
 * honest fix is a shell parser, and this is a heuristic instead: it rejects
 * the shapes that actually occur, and the residue has to be built on purpose.
 */
export function workflowInvokes(workflows, rel) {
  return workflows.some(({ text }) =>
    text.split('\n').some((line) => line.includes(rel) && /(?:^|[\s;&|"'(])node\s/.test(line)),
  );
}

/**
 * A workflow with its `name:` values removed. A step's `name:` is a LABEL — it
 * executes nothing — so a step called `name: run pnpm lint first` must not
 * count as invoking `pnpm lint`. Not live today (`pnpm lint` is a real `run:`
 * in the Lint job), but a gate that can be wired by naming a step is a gate
 * that can be wired by writing a sentence.
 *
 * Only `name:` is dropped, deliberately, and NOT everything outside `run:`:
 * `verify-esm-entrypoints.mjs`'s real wiring is `publish-script: pnpm run
 * release` — a `with:` input the changesets action executes — and a `run:`-only
 * reading red-lines it. This is a lexical filter, so it also drops a shell line
 * inside a `run:` block that happens to look like a YAML `name:` key; that
 * narrows what counts as wiring, never widens it.
 */
export function workflowExecutableText(workflows) {
  return workflows
    .map(({ text }) => text.split('\n').filter((line) => !/^\s*(?:-\s+)?name:\s/.test(line)).join('\n'))
    .join('\n');
}

/** True when `text` invokes the root package.json script `name` as `pnpm [run] <name>`. */
export function invokesPnpmScript(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[\\s;&|"'(])pnpm\\s+(?:run\\s+)?${escaped}(?=$|[\\s;&|"')])`, 'm').test(text);
}

/**
 * Root package.json script names CI actually reaches: seeded from the
 * workflows, then closed transitively over scripts that call other scripts
 * (`release` runs `pnpm test:esm`, so `test:esm` is reached too).
 */
export function reachableScriptNames(pkgScripts, workflowText) {
  const all = Object.keys(pkgScripts);
  const reached = new Set(all.filter((name) => invokesPnpmScript(workflowText, name)));
  const queue = [...reached];
  while (queue.length > 0) {
    const command = pkgScripts[queue.pop()];
    for (const name of all) {
      if (reached.has(name)) continue;
      if (invokesPnpmScript(command, name)) {
        reached.add(name);
        queue.push(name);
      }
    }
  }
  return reached;
}

/**
 * Task names CI fans out across the workspace: `turbo <task>`, `pnpm -r
 * <task>`, `pnpm --filter=<pkg> <task>`. A gate can legitimately live in a
 * WORKSPACE package's script rather than a root one — `check-tla-chunk-await`
 * is the viewer's `build` tail, deliberately, so that Vercel runs it too and
 * not only CI — and reading root scripts alone would red-line it.
 */
const TURBO_TASK_RES = [
  /(?:^|[\s;&|"'(])(?:pnpm\s+(?:exec\s+)?)?turbo\s+(?:run\s+)?([\w:-]+)/gm,
  /(?:^|[\s;&|"'(])pnpm\s+-r\s+(?:run\s+)?([\w:-]+)/gm,
  /(?:^|[\s;&|"'(])pnpm\s+--filter[=\s][^\s]+\s+(?:run\s+)?([\w:-]+)/gm,
];

export function reachableTaskNames(sources) {
  const tasks = new Set();
  for (const source of sources) {
    for (const re of TURBO_TASK_RES) {
      for (const m of source.matchAll(re)) tasks.add(m[1]);
    }
  }
  return tasks;
}

/**
 * Paths a workflow's `node --test` invocations reach: literal file arguments,
 * plus `<dir>/*.test.mjs` shell globs, which match ONE directory level only —
 * no `**` behaviour, which is precisely why 2b cannot be assumed from #3038's
 * catch-all alone. Only lines that actually carry `--test` are read, so a
 * path mentioned in a workflow for some other reason is not mistaken for a
 * runner.
 */
export function testRunnerTargets(workflows) {
  const literals = new Set();
  const globDirs = new Set();
  for (const { text } of workflows) {
    for (const line of text.replace(/\\\r?\n/g, ' ').split('\n')) {
      if (!line.includes('--test')) continue;
      for (const [token] of line.matchAll(/scripts\/[\w./*-]*\.test\.mjs/g)) {
        if (token.includes('*')) {
          const slash = token.lastIndexOf('/');
          const dir = token.slice(0, slash);
          if (!dir.includes('*')) globDirs.add(dir);
        } else {
          literals.add(token);
        }
      }
    }
  }
  return { literals, globDirs };
}
