/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';

/**
 * Second-site retrieval for the reviewer's context pack: which keys a diff
 * yields, and which unchanged sites in the base tree still carry them.
 * build-context-pack.mjs ranks the hits across keys and spends the budget.
 *
 * The largest defect family in build-context-pack.mjs's table, five of
 * twelve, and the one nothing on the market catches. Running the CodeRabbit
 * CLI over three of these five cases found the sibling in none of them: one
 * returned "No findings", one a minor test nit, one a real but unrelated
 * key-collision bug. That is not a knock on it -- it is evidence that
 * diff-scoped review, however good, cannot answer a question about a file it
 * was never asked to open.
 *
 * The shape of the defect: the PR changed pattern P at site A, and P survives
 * unchanged at site B. Every time it has bitten this repo, B was the PUBLISHED
 * site and the PR's own tests could not see it -- two GLB importers, two
 * `getForEntity` copies, three query backends.
 *
 * So the search keys come from the diff itself, and the strongest ones come
 * from the REMOVED lines: whatever the PR deleted at A is, by definition, still
 * present at B. Added-line identifiers are weaker but catch a widened check.
 *
 * Searched against the BASE tree, never the head. The sibling is untouched, so
 * base and head agree on it, and base content is merged and reviewed -- the
 * lower-risk half of an already-fenced input.
 */

// Caps a key at MAX_KEY_LENGTH with an explicit `…` marker (#3732 item 2): a
// base64/hash constant was otherwise an arbitrarily long key. siblingSites
// strips the marker before grepping, so the kept prefix still matches.
export const MAX_KEY_LENGTH = 60;
const capKey = (t) => (t.length <= MAX_KEY_LENGTH ? t : `${t.slice(0, MAX_KEY_LENGTH - 1)}…`);

/** Identifiers and literals worth searching for. Longer is more distinctive. */
export function searchKeys(patch, { path = '', max = 12 } = {}) {
  // PROSE EATS THE BUDGET. The first version took the first ten tokens of five
  // or more characters, and on two real cases every one of them came from the
  // MPL licence header -- "Source, subject, terms, Mozilla, Public, License" --
  // or from changeset markdown, so the identifiers that actually find the
  // sibling (`missingLanes`, `siScale`, `baseColorFactor`) never got a slot.
  // Markdown carries no implementation, so a key has to LOOK like code.
  if (/\.(md|txt|snap|lock)$/.test(path)) return [];

  const isIdentifier = (t) =>
    /[a-z][A-Z]/.test(t) ||          // camelCase
    /^[A-Z][a-z]+[A-Z]/.test(t) ||   // PascalCase
    /_/.test(t) ||                   // snake_case / SCREAMING_CASE
    /^[a-z]+[0-9]/.test(t);          // trailing digits

  const removed = [];
  const added = [];
  for (const line of String(patch).split(/\r?\n/)) {
    if (line.startsWith('---') || line.startsWith('+++')) continue;
    const bucket = line.startsWith('-') ? removed : line.startsWith('+') ? added : null;
    if (!bucket) continue;
    const body = line.slice(1);
    // Licence headers and comment prose are not evidence of a second site.
    if (/^\s*(\/\*|\*|\/\/|#)/.test(body)) continue;
    // Neither is an import line. `@ifc-lite/data` appears in every consumer of
    // that package, so it retrieves the whole dependency graph and crowds the
    // pack with sites that share a dependency rather than an implementation --
    // measured: it took all four top slots and pushed the real sibling out.
    if (/^\s*(import|export)\s|require\(/.test(body)) continue;
    for (const m of body.matchAll(/[A-Za-z_$][A-Za-z0-9_$]{4,}/g)) bucket.push(capKey(m[0]));
    for (const m of body.matchAll(/'([^'\n]{6,60})'|"([^"\n]{6,60})"/g)) bucket.push(m[1] ?? m[2]);
  }

  // Removed lines first: whatever this PR deleted at site A is, by definition,
  // still sitting at site B.
  const seen = new Set();
  const strong = [];
  const weak = [];
  for (const raw of [...removed, ...added]) {
    const t = String(raw).trim();
    if (t.length < 5 || seen.has(t)) continue;
    if (t.startsWith('@') || t.includes('/')) continue;   // package or path, not an identifier
    if (/^(const|return|function|import|export|require|string|number|boolean|undefined|null|true|false|class|interface|extends|public|license|Mozilla|Source)$/i.test(t)) continue;
    seen.add(t);
    (isIdentifier(t) ? strong : weak).push(t);
  }
  return [...strong, ...weak].slice(0, max);
}

/**
 * Sites matching one key that this PR did NOT change.
 *
 * ONE GREP PER KEY, and that is deliberate after measuring the alternative.
 * A batched `git grep -e k1 -e k2 ...` looks obviously cheaper -- one process
 * instead of N -- and is dramatically worse, because git's fixed-string matcher
 * degrades superlinearly in pattern count. Measured on this repo with the real
 * key set `searchKeys` produces:
 *
 *   keys   per-key loop   one batched grep
 *     10        748 ms           2,026 ms
 *     25      1,832 ms           5,615 ms
 *     54      3,955 ms          26,020 ms
 *
 * The batch was written against a figure of "274 keys, 22.9 seconds, ~79 ms
 * each" that had been measured on a SHALLOW checkout, where every grep exited in
 * milliseconds having found nothing. It timed the bug, not the work. Batching
 * also broke retrieval three ways: attribution ran against a 120-char-truncated
 * line so hits with the key past column 120 were dropped, the per-key `keep` cap
 * became a cap on a partition so crowded-out sites vanished, and one shared
 * maxBuffer meant an overflow silently returned zero siblings.
 */
export function siblingSites(key, changedPaths, ref, { cwd = process.cwd(), exec = execFileSync, keep = 6, rankBy = changedPaths } = {}) {
  // `git grep <pattern> <ref>` searches that COMMIT'S TREE. No working tree, no
  // checkout, no dependency on ripgrep being installed on the runner. It also
  // makes the security posture stricter rather than weaker: the tree is read out
  // of the object database, so there is never a moment where PR content sits on
  // disk for a config-autoloading tool to find.
  //
  // TWO REFS, ON PURPOSE. This said only "the base tree", which reads as though
  // all retrieval used it -- the lane's own review of the PR that added this
  // flagged the mismatch. Siblings come from `baseRef`, because a sibling is by
  // definition a site the PR did NOT touch. Whole-file evidence (buildPack, in
  // build-context-pack.mjs) comes from `input.headSha`, because that section is
  // the changed files AFTER the PR and reading them from the base would show
  // the reviewer the wrong content. So file evidence IS author-controlled text;
  // it is nonce-fenced as untrusted like the diff, and that is what makes it
  // safe, not its provenance.
  //
  // The no-checkout property holds for both: `git show <sha>:<path>` and
  // `git grep <sha>` read the object database either way.
  const searchKey = key.length === MAX_KEY_LENGTH && /^[A-Za-z_$][A-Za-z0-9_$]*…$/.test(key) ? key.slice(0, -1) : key; // strip only a key shaped exactly like capKey output; other keys reach grep intact
  let out;
  try {
    out = exec('git', ['grep', '-n', '--fixed-strings', '--no-color', '-I', '-e', searchKey, ref],
      { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return [];                       // exit 1 means no matches, which is normal
  }
  return rankHits(parseGrep(out, changedPaths), rankBy).slice(0, keep);
}

/** Hits from `git grep <ref>` output, minus the paths a sibling is never in. */
function parseGrep(out, changedPaths) {
  const changed = new Set(changedPaths);
  const hits = [];
  for (const line of out.split('\n')) {
    // `git grep <ref>` prefixes every hit with `<ref>:`
    const m = /^[^:]+:(.+?):(\d+):(.*)$/.exec(line);
    if (!m) continue;
    const [, path, num, text] = m;
    if (changed.has(path)) continue;
    if (/^(node_modules|dist|pkg|build|coverage)\//.test(path)) continue;
    if (/(^|\/)(__fixtures__|__snapshots__|eval-cases)\//.test(path)) continue;
    // CHANGELOGs mention every identifier the package ever shipped and are
    // not a second implementation of anything.
    if (/(^|\/)(CHANGELOG\.md|.*\.changeset\/)/.test(path)) continue;
    if (/\.(md|txt|json|lock|snap)$/.test(path)) continue;
    hits.push({ path, line: Number(num), text: text.trim().slice(0, 120) });
  }

  return hits;
}

/** Rank by shape, never by rarity. */
function rankHits(hits, changedPaths) {
  const changedBases = new Set(changedPaths.map((p) => p.split('/').pop()));
  // RANK, DO NOT DISCARD. The first version dropped any key with more than
  // eight hits as "not distinctive", and that rule threw away the exact key
  // that finds the real #3609 sibling: `baseColorFactor` has 33 hits across 17
  // files, and one of them is the unfixed published importer. Commonness is not
  // the signal; SHAPE is.
  //
  // Strongest signal by a distance: a file with the SAME BASENAME as one the PR
  // changed, in a different package. packages/cache/src/glb.ts changed and
  // packages/export/src/glb.ts is the twin -- that is what a copied module
  // looks like on disk. Tests rank last: a hit in a test proves the key is
  // used, not that a second implementation exists.
  const score = (h) => {
    const base = h.path.split('/').pop();
    let s = 0;
    if (changedBases.has(base)) s += 100;
    if (/\.(test|spec)\./.test(base)) s -= 50;
    if (h.path.startsWith('packages/')) s += 10;
    if (/^(apps|rust)\//.test(h.path)) s += 5;
    return s;
  };
  return [...hits].sort((a, b) => score(b) - score(a) || a.path.localeCompare(b.path));
}
