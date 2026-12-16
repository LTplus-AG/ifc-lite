/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * check-doc-samples.mjs's reading of the compiler's answer: did tsc run, did
 * it build the program, which snippet diagnostics map back to which doc
 * line, and did every snippet the gate wrote reach the program. Any of those
 * failing prints the reason and exits 1. The header of check-doc-samples.mjs
 * explains why the evidence is `--listFiles`, not tsc's exit status (#3200).
 *
 * No imports: check-doc-samples.test.mjs copies this file beside the gate
 * into its synthetic trees.
 */

/**
 * Judge one `tsc --noEmit --listFiles` run over the snippet program.
 *
 * `res` is the spawnSync result, `tsc` the binary that was spawned, `tmp` the
 * program directory, `byTmpName` maps `snippet-NNN.ts` to its block, and
 * `checkedCount` is how many snippets were written. Returns the set of
 * snippet file names tsc confirmed; every failure exits 1 instead.
 */
export function judgeTscRun({ res, tsc, tmp, byTmpName, checkedCount }) {
  // The compiler could not be RUN AT ALL - missing binary, not executable, no
  // memory to fork. This is the #3194 shape exactly: an absent instrument read
  // as a clean report. It is distinct from, and louder than, a compiler that
  // ran and disliked something.
  if (res.error) {
    console.error(`\n❌ The doc-samples typecheck could not be RUN: ${res.error.message}\n`);
    console.error(`   Tried to spawn: ${tsc}`);
    console.error(
      '   Refusing a vacuous pass: no snippet was typechecked, so this run has proved\n' +
        '   nothing about the docs. Run `pnpm install` and try again.\n',
    );
    process.exit(1);
  }
  if (res.signal) {
    console.error(`\n❌ The doc-samples typecheck was KILLED by ${res.signal} before it finished.\n`);
    console.error(
      '   Refusing a vacuous pass: a compiler that died partway through has not\n' +
        '   cleared the snippets it never reached (an OOM here looks exactly like a\n' +
        '   clean run to anything that only reads the output).\n',
    );
    process.exit(1);
  }

  const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;
  // Only diagnostics in the snippet files are in scope: a doc snippet's use
  // of the API. Errors inside the imported package SOURCE (e.g. a missing
  // WebGPU ambient in @ifc-lite/renderer, a `?url` import) are that package's
  // concern — it has its own `turbo typecheck` lane — so they are ignored
  // here. Diagnostics in our own support files or the generated tsconfig do
  // fail: they mean this harness is misconfigured.
  // `\d{3,}`, not `\d{3}`, for the same reason `listedSnippet` below carries
  // it: `padStart(3, '0')` pads TO three digits, it does not cap at three, so
  // index 1000 is written as `snippet-1000.ts`. This anchor fails in the worse
  // direction of the two. A diagnostic line matching none of these three
  // regexes is dropped where the loop below falls off the end, so a real
  // TS2322 in `snippet-1000.ts` would leave `failures` empty and the gate
  // would print its ✅ over a snippet tsc had just rejected — a clean report
  // over broken code, rather than the false alarm the listed-snippet anchor
  // would have raised. 261 snippets today, so this is latent, not live.
  const snippetRe = /(?:^|[/\\])(snippet-\d{3,})\.ts\((\d+),(\d+)\):\s*(error\s+TS\d+:\s*.*)$/;
  const supportRe = /(?:^|[/\\])(doc-samples-globals\.d\.ts|doc-samples-externals\.d\.ts|tsconfig\.json)(?:\((\d+),(\d+)\))?:\s*(error\s+TS\d+:\s*.*)$/;
  // A `--listFiles` line is a bare path with no `(line,col): error` tail. One
  // per file tsc actually placed in the program - the proof of work.
  const listedSnippet = (line) => {
    const t = line.trim();
    if (!t.startsWith(tmp)) return null;
    const rest = t.slice(tmp.length).replace(/^[/\\]/, '');
    return /^snippet-\d{3,}\.ts$/.test(rest) ? rest : null;
  };
  // A diagnostic with NO file prefix is tsc talking about the invocation
  // itself, not about any code: TS5083 (cannot read tsconfig), TS6053 (file
  // not found), TS18003 (no inputs were found), a bad flag. The program was
  // never built, so nothing was checked.
  const configErrorRe = /^error TS(\d+): (.*)$/;

  const failures = [];
  const supportFailures = [];
  const configErrors = [];
  const confirmed = new Set();
  for (const line of out.split('\n')) {
    const listed = listedSnippet(line);
    if (listed) {
      confirmed.add(listed);
      continue;
    }
    const cfg = line.match(configErrorRe);
    if (cfg) {
      configErrors.push(`TS${cfg[1]}: ${cfg[2]}`);
      continue;
    }
    const m = line.match(snippetRe);
    if (m) {
      const block = byTmpName.get(`${m[1]}.ts`);
      if (!block) continue;
      const docLine = block.startLine + (Number(m[2]) - 1);
      failures.push({
        file: block.file,
        fenceIndex: block.fenceIndex,
        docLine,
        message: m[4],
      });
      continue;
    }
    const s = line.match(supportRe);
    if (s) supportFailures.push(`${s[1]}: ${s[4]}`);
  }

  // The compiler RAN and refused the job. Reported before snippet diagnostics
  // because there are none to report: no program was built.
  if (configErrors.length > 0) {
    console.error(
      `\n❌ The doc-samples typecheck could not be CONFIGURED (tsc exited ${res.status}):\n`,
    );
    for (const e of configErrors) console.error(`   ${e}`);
    console.error(
      `\n   Refusing a vacuous pass: tsc reported on the invocation rather than on any\n` +
        `   code, so none of the ${checkedCount} snippets was typechecked.\n`,
    );
    process.exit(1);
  }

  if (supportFailures.length > 0) {
    console.error('❌ The doc-samples typecheck harness is misconfigured:\n');
    for (const f of supportFailures) console.error(`   ${f}`);
    console.error('\nFix scripts/docs/doc-samples-globals.d.ts or doc-samples-externals.d.ts.');
    process.exit(1);
  }

  if (failures.length > 0) {
    console.error(
      `\n❌ Doc code samples failed to typecheck (${failures.length} error${failures.length === 1 ? '' : 's'}):\n`,
    );
    for (const f of failures) {
      console.error(`   ${f.file}:${f.docLine} (fence #${f.fenceIndex})`);
      console.error(`      ${f.message}\n`);
    }
    console.error(
      `Fix the snippet against the real API (verify against the package source),\n` +
        `or, only for deliberately illustrative pseudo-code, opt it out with a\n` +
        `\`<!-- docs-check: skip -->\` comment on the line above the fence.\n`,
    );
    process.exit(1);
  }

  // The floor. Not a heuristic threshold: the exact set of snippets written is
  // known, so the exact set tsc compiled must match it. Anything less means a
  // snippet silently dropped out of the program, and a clean report over a
  // snippet nobody compiled is the whole subject of #3200.
  const missing = [...byTmpName.keys()].filter((n) => !confirmed.has(n));
  if (missing.length > 0) {
    console.error(
      `\n❌ tsc exited ${res.status} but confirmed only ${confirmed.size} of ${checkedCount} snippets in its program.\n`,
    );
    for (const name of missing.slice(0, 10)) {
      const block = byTmpName.get(name);
      console.error(`   never compiled: ${block.file}:${block.startLine} (fence #${block.fenceIndex})`);
    }
    if (missing.length > 10) console.error(`   … and ${missing.length - 10} more`);
    console.error(
      '\n   Refusing a vacuous pass: this gate reports on snippets tsc actually\n' +
        '   compiled (`--listFiles`), not on snippets it wrote to a temp dir. A\n' +
        '   compiler that never ran, was killed, or bailed out before building the\n' +
        '   program lands here rather than printing a clean tick.\n',
    );
    process.exit(1);
  }

  return confirmed;
}
