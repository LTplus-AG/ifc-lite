/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The stand-in for `node`, `gh` and `npm` that workflow-lane.mjs puts on PATH.
 * argv: <state dir> <command> <the arguments the workflow passed>.
 *
 * It logs the call, then gives the first rule's answer whose `match` strings all
 * occur in the arguments. A call no rule covers fails AND is logged as
 * unexpected, because `|| true` in a step would otherwise hide it. An answer
 * that cannot write its file, or would write it into the repository, is refused
 * in the same way.
 */

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathInRepository } from './repository-path.mjs';

const [stateDir, command, ...argv] = process.argv.slice(2);
const log = join(stateDir, 'calls.jsonl');
const { rules, step } = JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8'));
const line = argv.join(' ');
const index = rules.findIndex((r) => r.command === command && r.match.every((part) => line.includes(part)));
const earlier = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

const answers = rules[index]?.answers ?? [{}];
const answer = answers[Math.min(earlier.filter((c) => c.rule === index).length, answers.length - 1)];

/** Where the answer writes, or why it may not. Settled before the first byte is written. */
function plannedWrites() {
  const files = [];
  for (const [flag, content] of Object.entries(answer.writes ?? {})) {
    const idx = argv.indexOf(flag);
    if (idx === -1 || idx + 1 >= argv.length) return { refused: `the answer writes the file named by ${flag}, which the call does not pass` };
    const path = argv[idx + 1];
    try {
      const inside = pathInRepository(path);
      if (inside !== null) return { refused: `${flag} names ${inside || 'the root'}, which is part of the repository` };
    } catch (error) {
      return { refused: `${flag} names ${path}, which cannot be checked: ${error.message}` };
    }
    files.push([path, content]);
  }
  return { files };
}

/** Writes the answer's files, and says why when it cannot. */
function writeFailure(files) {
  try {
    for (const [path, content] of files) writeFileSync(path, content);
    return undefined;
  } catch (error) {
    return `the write failed: ${error.message}`;
  }
}

// Written before the call is logged: behind `|| true`, the log is all that shows a failed write.
const plan = plannedWrites();
const refused = plan.refused ?? (answer.real ? undefined : writeFailure(plan.files));

appendFileSync(log, `${JSON.stringify({ command, argv, step, rule: index, refused, cwd: process.cwd(), env: process.env })}\n`);
if (index === -1 || refused !== undefined) {
  console.error(`workflow-lane: ${refused ?? 'no rule answers'}: \`${command} ${line}\``);
  process.exit(97);
}

if (answer.real) {
  const r = spawnSync(process.execPath, argv, { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
if (answer.outputs) {
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(answer.outputs).map(([k, v]) => `${k}=${v}\n`).join(''));
}
if (answer.json !== undefined) {
  // The workflow's own `--jq` program is part of what is under test.
  const jq = argv.indexOf('--jq');
  const r = spawnSync('jq', ['-r', jq === -1 ? '.' : argv[jq + 1]], { input: JSON.stringify(answer.json), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`jq: ${r.stderr ?? r.error}`);
  process.stdout.write(r.stdout);
}
process.stdout.write(answer.stdout ?? '');
process.stderr.write(answer.stderr ?? '');
process.exitCode = answer.exit ?? 0;
