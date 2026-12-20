#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// Generated notice inputs are evidence, never a licence-compatibility decision.
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = 'licenses/retained';
const hash = value => createHash('sha256').update(value).digest('hex');
const OUTPUTS = [`${DIR}/THIRD_PARTY_NOTICES.txt`, 'packages/wasm/THIRD_PARTY_NOTICES.txt',
  'packages/cli/THIRD_PARTY_NOTICES.txt'];
function files(root) {
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const path = join(root, entry.name);
    return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : [];
  }).sort();
}
// Canonical (key-sorted) JSON so the digest is independent of key order and formatting.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
// Everything but the digest itself: `inputs` decides what --cargo-only may reuse, so it is
// as load-bearing as `components`.
export const manifestDigest = ({ manifestSha256, ...rest }) => hash(canonical(rest));
// manifest.json is generated and excluded from review, so a hand edit or merge resolution
// that drops one text from a multi-text component, or skews `inputs` against `components`,
// would otherwise pass: the textless check only catches a component with zero texts.
// The digest detects accidental damage, not a deliberate `--refresh` (the only writer).
export function verifyManifestIntegrity(manifest) {
  if (typeof manifest.manifestSha256 !== 'string') {
    throw new Error('Retained manifest has no manifestSha256 digest; only --refresh may write it');
  }
  if (manifest.manifestSha256 !== manifestDigest(manifest)) {
    throw new Error('Retained manifest does not match manifestSha256 (lost licence text, hand-edited inputs or components); '
      + 'restore manifest.json or rerun --refresh, never --write');
  }
}
export function inventoryInputs(root) {
  // The CLI prints the command error, which already includes the helper's stderr.
  return JSON.parse(execFileSync('python3', [join(ROOT, 'scripts/retained-notice-inputs.py'), root],
    { encoding: 'utf8', stdio: 'pipe' }));
}
export function applySupplemental(components, supplements) {
  for (const supplement of supplements) {
    if (supplement.policy) continue;
    const component = components.find(c => c.name === supplement.name && c.version === supplement.version);
    if (!component) throw new Error(`Stale supplemental notice: ${supplement.name}`);
    if (supplement.election) {
      // Deliberately support only explicit OR lists, never AND or compound SPDX expressions.
      const choices = component.license.split(' OR ');
      if (choices.length < 2 || choices.some(c => !/^[A-Za-z0-9.-]+$/.test(c)) ||
          !choices.includes(supplement.election) || !supplement.attribution || !supplement.notices.length) {
        throw new Error(`Invalid licence election: ${supplement.name}`);
      }
      component.election = supplement.election;
      component.attribution = supplement.attribution;
    }
    // Idempotent: a reused component may already carry the record from an earlier refresh.
    for (const notice of supplement.notices) {
      if (!component.notices.some(actual => canonical(actual) === canonical(notice))) component.notices.push(notice);
    }
  }
}
function defaultMitElection(license) {
  const conjunctive = license.match(/^\(([^()]+)\)\s+AND\s+([A-Za-z0-9.-]+)$/);
  if (conjunctive) {
    const choices = conjunctive[1].split(/\s+OR\s+/).map(choice => choice.trim());
    return choices.includes('MIT') ? `MIT AND ${conjunctive[2]}` : null;
  }
  if (/\bAND\b/.test(license)) return null;
  const choices = license.split(/\s+OR\s+/).map(choice => choice.trim());
  return choices.includes('MIT') ? 'MIT' : null;
}
// A filename or a licence declaration alone does not prove an MIT text was retained.
export function resolveElections(components, supplements, readText) {
  const policies = supplements.filter(s => s.policy);
  if (policies.some(s => s.policy !== 'MIT-when-offered' || s.election !== 'MIT' || !s.attribution) || policies.length > 1) {
    throw new Error('Invalid default licence election policy');
  }
  const unresolved = [];
  const resolved = components.map(original => {
    const component = { ...original };
    if (!/\bOR\b/.test(component.license)) return component;
    const explicit = supplements.find(s => !s.policy && s.name === component.name &&
      s.version === component.version && s.election);
    if (explicit && component.election === explicit.election) return component;
    const defaultElection = defaultMitElection(component.license);
    const mitText = policies.length && defaultElection && component.notices.some(notice => {
      const text = readText(notice.file);
      if (hash(text) !== notice.sha256) throw new Error(`Notice input hash mismatch: ${notice.file}`);
      // Rust's preserved copyright inventory is HTML; normalise markup and whitespace only.
      const plain = text.replace(/<[^>]*>/g, ' ').replace(/&quot;/g, '"').replace(/\s+/g, ' ');
      return /Permission is hereby granted,? free of charge/i.test(plain) &&
        /copyright notice and this permission notice(?: \(including the next paragraph\))? shall be included/i.test(plain) &&
        /THE SOFTWARE IS PROVIDED ["“]?AS IS/i.test(plain) && /IN NO EVENT SHALL/i.test(plain);
    });
    if (!mitText) {
      unresolved.push(`${component.name} ${component.version}: ${component.license}`);
      return component;
    }
    component.election = defaultElection;
    component.attribution = `${component.name} ${component.version}, licensed under ${component.election} by maintainer default from ${component.license}`;
    return component;
  });
  if (unresolved.length) throw new Error(`OR-licensed component without verified election: ${unresolved.join('; ')}`);
  return resolved;
}
// Cargo components carry a Cargo source; SDK/toolchain ones carry URLs.
const isCargo = c => /^(registry|sparse|git)\+/.test(c.source);
const cargoKey = p => `${p.name}@${p.version} ${p.source}`;
const CRATES_IO = 'registry+https://github.com/rust-lang/crates.io-index';
export function renderNotices(manifest, readText) {
  const chunks = ['IFC-Lite retained artifact third-party notices\nGenerated by scripts/retained-notices.mjs.\n'
    + 'Conservative source/build dependency inventory; not a link map or legal approval.\n'
    + 'IFC-Lite covered source is available under MPL-2.0 at https://github.com/LTplus-AG/ifc-lite/tree/<tag>.\n'
    + 'Release owner: replace <tag> with the exact v<version> release tag for the distributed build, before staging.\n'
    + 'See docs/architecture/retained-licensing.md for scope and unresolved release questions.\n'];
  const included = new Set();
  for (const component of manifest.components) {
    chunks.push(`\n=== ${component.name} ${component.version} ===\nLicence declaration: ${component.license}\nSource: ${component.source}\nScope: ${component.scope}\n`);
    // MPL-2.0 section 3.2: tell recipients of the executable where the covered source is.
    if (/\bMPL-2\.0\b/.test(component.license)) {
      chunks.push(component.source === CRATES_IO
        ? `Source code: https://crates.io/api/v1/crates/${component.name}/${component.version}/download\n`
        : 'OPEN: MPL-2.0 component from outside crates.io; state where its source code is before release.\n');
    }
    if (component.election) chunks.push(`Licence election: ${component.election}\nAttribution: ${component.attribution}\n`);
    if (!component.notices.length) chunks.push('OPEN: upstream package contains no licence text; obtain authoritative notice before release.\n');
    for (const notice of component.notices) {
      const text = readText(notice.file);
      if (hash(text) !== notice.sha256) throw new Error(`Notice input hash mismatch: ${notice.file}`);
      chunks.push(`\n--- ${notice.origin} (sha256 ${notice.sha256}) ---\n`);
      chunks.push(included.has(notice.sha256) ? 'Full text reproduced above under this SHA-256.\n' : `${text}\n`);
      included.add(notice.sha256);
    }
  }
  return chunks.join('');
}
// Everything --check requires of a manifest, on an in-memory value so --cargo-only can
// validate its result before writing anything. Returns the generated outputs.
function validateManifest(manifest, root, readText) {
  verifyManifestIntegrity(manifest);
  const { cargoClosures, ...otherInputs } = inventoryInputs(root);
  const { cargoClosures: previousCargo, ...previousOther } = manifest.inputs;
  if (canonical(otherInputs) !== canonical(previousOther)) {
    throw new Error('Retained notice inventory inputs changed. Run node scripts/retained-notices.mjs --refresh '
      + '--sdk /absolute/pinned-usd-brep --emscripten /absolute/emsdk/upstream/emscripten');
  }
  if (canonical(cargoClosures) !== canonical(previousCargo)) {
    throw new Error('Retained notice inventory inputs changed. Run node scripts/retained-notices.mjs --refresh --cargo-only');
  }
  for (const closure of Object.values(manifest.inputs.cargoClosures)) {
    for (const pkg of closure) {
      if (!manifest.components.some(c => c.name === pkg.name && c.version === pkg.version && c.source === pkg.source)) {
        throw new Error(`Missing inventory component: ${pkg.name} ${pkg.version}`);
      }
    }
  }
  // Exact set: a leftover crate (even under a recomputed digest) is not an inventory entry.
  const declared = new Set(Object.values(manifest.inputs.cargoClosures).flat().map(cargoKey));
  const undeclared = manifest.components.filter(c => isCargo(c) && !declared.has(cargoKey(c)));
  if (undeclared.length) throw new Error(`Undeclared Cargo component: ${undeclared.map(c => `${c.name} ${c.version}`).join(', ')}`);
  // Absence is not compliance: every inventoried component must preserve at least one
  // licence/notice text (directly or through a supplemental election).
  const textless = manifest.components.filter(c => !Array.isArray(c.notices) || c.notices.length === 0);
  if (textless.length) {
    throw new Error(`Component without preserved licence text: ${textless.map(c => `${c.name} ${c.version}`).join(', ')}`);
  }
  for (const supplement of manifest.inputs.supplemental) {
    if (supplement.policy) continue;
    const component = manifest.components.find(c => c.name === supplement.name && c.version === supplement.version);
    if (!component || (supplement.election && (component.election !== supplement.election ||
        component.attribution !== supplement.attribution)) || supplement.notices.some(n =>
        !component.notices.some(actual => canonical(actual) === canonical(n)))) {
      throw new Error(`Missing supplemental evidence: ${supplement.name}`);
    }
  }
  const components = resolveElections(manifest.components, manifest.inputs.supplemental, readText);
  const output = renderNotices({ ...manifest, components }, readText);
  const inventory = ['# Retained dependency inventory', '',
    'Generated by scripts/retained-notices.mjs. Refs #7955.', '',
    'Conservative inventory; scope and exact upstream origins are in [manifest.json](manifest.json).',
    'Nested Rust standard-library components are enumerated in its preserved COPYRIGHT-library.html.', '',
    '| Component | Version/pin | Licence declaration | Preserved texts |',
    '|---|---|---|---|', ...components.map(component =>
      `| ${component.name} | ${component.version} | ${component.license}${component.election ? ` (elected ${component.election})` : ''} | ${component.notices.length
        ? component.notices.map((notice, i) => `[${i + 1}](${notice.file})`).join(', ')
        : '**OPEN: missing text**'} |`), ''].join('\n');
  return [...OUTPUTS.map(path => [path, output]), [`${DIR}/README.md`, inventory]];
}
export function checkNotices(root = ROOT, check = true) {
  const manifest = JSON.parse(readFileSync(join(root, DIR, 'manifest.json')));
  const outputs = validateManifest(manifest, root, path => readFileSync(join(root, DIR, path), 'utf8'));
  for (const [path, contents] of outputs) {
    if (check) {
      if (!existsSync(join(root, path)) || readFileSync(join(root, path), 'utf8') !== contents) throw new Error(`Notice drift: ${path}`);
    } else writeFileSync(join(root, path), contents);
  }
}
// `defer` buffers text files so a refresh that fails validation leaves the tree untouched.
function collector(root, defer = false) {
  const components = [], pending = new Map();
  function add(name, version, license, source, scope, base, paths) {
    const notices = paths.map(path => {
      const bytes = readFileSync(join(base, path));
      const sha256 = hash(bytes), file = `texts/${sha256}.txt`;
      if (defer) pending.set(file, bytes); else writeFileSync(join(root, DIR, file), bytes);
      return { origin: path, file, sha256 };
    });
    components.push({ name, version, license, source, scope, notices });
  }
  return { components, add, pending };
}
const rustcVersion = root => execFileSync('rustc', ['--version'], { cwd: root, encoding: 'utf8' }).trim();
const cargoMetadata = root => JSON.parse(execFileSync('cargo', ['metadata', '--locked', '--format-version', '1', '--all-features'],
  { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
// Locked production closures of the shipped WASM roots, read from the Cargo archives.
function addCargoComponents(add, inputs, data) {
  const selected = new Map();
  for (const [rootName, closure] of Object.entries(inputs.cargoClosures)) {
    for (const entry of closure) {
      const key = JSON.stringify(entry);
      if (!selected.has(key)) selected.set(key, { entry, scopes: [] });
      const scope = { 'ifc-lite-diff-wasm': 'pkg-diff', 'ifc-lite-rhino-wasm': 'pkg-rhino', 'ifc-lite-geoparquet-wasm': 'pkg-geoparquet', 'ifc-lite-semantic-wasm': 'pkg-semantic' }[rootName] ?? 'default pkg + pkg-retained';
      selected.get(key).scopes.push(scope);
    }
  }
  for (const { entry, scopes } of [...selected.values()].sort((a, b) => `${a.entry.name}@${a.entry.version}`.localeCompare(`${b.entry.name}@${b.entry.version}`))) {
    const pkg = data.packages.find(p => p.name === entry.name && p.version === entry.version && p.source === entry.source);
    if (!pkg) throw new Error(`Missing archive metadata: ${entry.name} ${entry.version}`);
    const base = dirname(pkg.manifest_path);
    const paths = files(base).filter(path => /^(LICENSE|COPYING|COPYRIGHT|NOTICE|AUTHORS)/i.test(path.split('/').at(-1)))
      .map(path => relative(base, path));
    add(pkg.name, pkg.version, pkg.license ?? 'OPEN: no licence declaration', pkg.source,
      `${scopes.join('; ')} (locked production closure, includes optional/target-specific dependencies and build tools)`, base, paths);
  }
}
function buildManifest(inputs, components) {
  return { format: 2, manifestSha256: manifestDigest({ format: 2, inputs, components }), inputs, components };
}
function writeManifest(root, manifest) {
  writeFileSync(join(root, DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}
// A Cargo.lock change inside the WASM closure needs new Cargo archive texts and nothing from
// the SDK or Emscripten. `--refresh --cargo-only` reuses those components from the committed
// manifest, but only while that manifest is intact and every SDK/toolchain pin is unchanged;
// otherwise it fails closed and the full refresh with the pinned checkouts is required.
const PINNED_INPUTS = ['smlibRevision', 'emsdkRef', 'emscriptenVersion', 'rustChannel'];
// The pinned version as a whole token: 4.0.150 and 14.0.15 are not 4.0.15.
const versionToken = (text, version) => new RegExp(`(^|[^0-9A-Za-z.])${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^0-9A-Za-z.-])`).test(text);
export function splitReusableComponents(previous, inputs, rustVersion = () => rustcVersion(ROOT)) {
  verifyManifestIntegrity(previous);
  const changed = PINNED_INPUTS.filter(key => previous.inputs?.[key] !== inputs[key]);
  if (changed.length) {
    throw new Error(`--cargo-only refused: ${changed.join(', ')} changed; run the full --refresh with --sdk and --emscripten`);
  }
  const first = previous.components.findIndex(isCargo);
  const last = previous.components.findLastIndex(isCargo);
  if (first < 1 || last === previous.components.length - 1 ||
      previous.components.slice(first, last + 1).some(c => !isCargo(c))) {
    throw new Error('--cargo-only refused: committed components are not SDK/Emscripten, Cargo block, Rust std; run the full --refresh');
  }
  // The Cargo block must be exactly what the committed inputs say it is, so a stale crate
  // cannot hide in it (and none can be reused as an SDK/toolchain entry).
  const declared = new Set(Object.values(previous.inputs.cargoClosures).flat().map(cargoKey));
  const block = previous.components.slice(first, last + 1);
  if (block.length !== declared.size || block.some(c => !declared.has(cargoKey(c)))) {
    throw new Error('--cargo-only refused: committed Cargo components do not match the committed inventory inputs; run the full --refresh');
  }
  const head = previous.components.slice(0, first), tail = previous.components.slice(last + 1);
  // Reused entries must be the ones the (unchanged) pins name, not merely some earlier SDK.
  // SMLib and Emscripten carry their pinned version on every entry. The Rust std entry
  // records the compiler's own version string, which the channel pin does not spell, so it
  // is bound to the installed pinned toolchain: the same `rustc --version` a full refresh stamps.
  if (head[0].version !== inputs.smlibRevision) {
    throw new Error('--cargo-only refused: committed SDK components do not carry the pinned SMLib revision; run the full --refresh');
  }
  if (head.length < 2 || head.slice(1).some(c => !versionToken(c.version, inputs.emscriptenVersion))) {
    throw new Error('--cargo-only refused: committed Emscripten components do not all carry the pinned Emscripten version; run the full --refresh');
  }
  if (tail.length !== 1 || tail[0].version !== rustVersion()) {
    throw new Error('--cargo-only refused: committed Rust standard library is not the installed pinned toolchain; run the full --refresh');
  }
  return { head, tail };
}
export function refreshCargoOnly(root = ROOT, readMetadata = cargoMetadata, readRustVersion = () => rustcVersion(root)) {
  const previous = JSON.parse(readFileSync(join(root, DIR, 'manifest.json'), 'utf8'));
  const inputs = inventoryInputs(root);
  const { head, tail } = splitReusableComponents(previous, inputs, readRustVersion);
  // Reused components keep what earlier supplements gave them, and nothing here clears it: a
  // withdrawn or changed record for one needs the full --refresh. Adding a record is fine.
  const withdrawn = previous.inputs.supplemental.find(r => [...head, ...tail].some(c => c.name === r.name && c.version === r.version) &&
    !inputs.supplemental.some(now => canonical(now) === canonical(r)));
  if (withdrawn) throw new Error(`--cargo-only refused: supplemental record for ${withdrawn.name} was removed or changed; run the full --refresh`);
  const { components: cargo, add, pending } = collector(root, true);
  addCargoComponents(add, inputs, readMetadata(root));
  // Supplements (including elections) apply to rebuilt and reused components alike; reused
  // ones are copies, and applying is idempotent for records an earlier refresh already made.
  const components = [...structuredClone(head), ...cargo, ...structuredClone(tail)];
  applySupplemental(components, inputs.supplemental);
  // Build and validate the result in memory; write only once everything passes, so a refusal
  // (missing reused text, invalid election, ...) leaves the tree untouched.
  const manifest = buildManifest(inputs, components);
  validateManifest(manifest, root, path => pending.has(path) ? pending.get(path).toString('utf8') : readFileSync(join(root, DIR, path), 'utf8'));
  mkdirSync(join(root, DIR, 'texts'), { recursive: true });
  for (const [file, bytes] of pending) writeFileSync(join(root, DIR, file), bytes);
  writeManifest(root, manifest);
}
function refresh({ sdk, emscripten }, root = ROOT) {
  const inputs = inventoryInputs(root);
  const revision = readFileSync(join(root, 'native/smlib-adapter/CMakeLists.txt'), 'utf8')
    .match(/set\(IFCLITE_SMLIB_REVISION ([a-f0-9]{40})\)/)[1];
  const git = (...args) => execFileSync('git', ['-C', sdk, ...args], { encoding: 'utf8' }).trim();
  if (git('rev-parse', 'HEAD') !== revision || git('status', '--porcelain', '--untracked-files=all', '--ignored', '--',
    'source/SMLib', 'source/SM_API', 'LICENSE', 'THIRD_PARTY_NOTICES.md')) throw new Error('SDK pin/cleanliness mismatch');
  if (inputs.emscriptenVersion !== '4.0.15' || JSON.parse(readFileSync(join(emscripten, 'emscripten-version.txt'), 'utf8')) !== inputs.emscriptenVersion) throw new Error('Review runtime notice paths for the changed Emscripten version');
  if (execFileSync('git', ['-C', resolve(emscripten, '../..'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== inputs.emsdkRef) throw new Error('emsdk checkout pin mismatch');
  mkdirSync(join(root, DIR, 'texts'), { recursive: true });
  const { components, add } = collector(root);
  add('NVIDIA usd-brep SMLib + SM_API', revision, 'Apache-2.0 (kernel/API)',
    `https://github.com/NVIDIA-Omniverse/usd-brep/tree/${revision}`, 'native worker and Emscripten SDK module; full upstream notices retained conservatively',
    sdk, ['LICENSE', 'THIRD_PARTY_NOTICES.md']);
  add('Emscripten runtime (including Node path portions)', '4.0.15', 'MIT OR NCSA',
    'https://github.com/emscripten-core/emscripten/tree/4.0.15', 'SMLib wasm/JS, CLI engine; compiler tools are not shipped', emscripten, ['LICENSE', 'AUTHORS']);
  for (const [name, path, license] of [
    ['musl', 'libc/musl/COPYRIGHT', 'MIT AND BSD variants (see text)'],
    ['libc++', 'libcxx/LICENSE.TXT', 'Apache-2.0 WITH LLVM-exception AND legacy notices'],
    ['libc++abi', 'libcxxabi/LICENSE.TXT', 'Apache-2.0 WITH LLVM-exception AND legacy notices'],
    ['libunwind', 'libunwind/LICENSE.TXT', 'Apache-2.0 WITH LLVM-exception AND legacy notices'],
    ['compiler-rt', 'compiler-rt/LICENSE.TXT', 'Apache-2.0 WITH LLVM-exception AND legacy notices'],
    ['llvm-libc', 'llvm-libc/LICENSE.TXT', 'Apache-2.0 WITH LLVM-exception'],
  ]) add(name, 'bundled with Emscripten 4.0.15', license,
    `https://github.com/emscripten-core/emscripten/tree/4.0.15/system/lib/${path}`,
    'conservative runtime inventory; final linker map must identify used portions', join(emscripten, 'system/lib'), [path]);
  const allocatorPath = join(emscripten, 'system/lib/dlmalloc.c');
  const allocatorBytes = readFileSync(allocatorPath);
  const allocatorNotice = allocatorBytes.toString().match(/ This is a version \(aka dlmalloc\)[\s\S]*?(?= \* Quickstart)/)?.[0];
  if (!allocatorNotice) throw new Error('dlmalloc licence/version header changed');
  const allocatorHash = hash(allocatorNotice), allocatorFile = `texts/${allocatorHash}.txt`;
  writeFileSync(join(root, DIR, allocatorFile), allocatorNotice);
  components.push({ name: 'dlmalloc', version: '2.8.6 (Emscripten 4.0.15)',
    license: 'Public domain / CC0-1.0 dedication in source',
    source: 'https://github.com/emscripten-core/emscripten/blob/4.0.15/system/lib/dlmalloc.c',
    scope: 'Default SMLib WASM allocator; Emscripten modifications covered by Emscripten licence',
    sourceFileSha256: hash(allocatorBytes),
    notices: [{ origin: 'system/lib/dlmalloc.c licence/version header', file: allocatorFile, sha256: allocatorHash }] });
  // Resolve now: a stale user-supplied metadata file must not be stamped with
  // the current lockfile's hash and mistaken for a fresh dependency inventory.
  addCargoComponents(add, inputs, cargoMetadata(root));
  const sysroot = execFileSync('rustc', ['--print', 'sysroot'], { cwd: root, encoding: 'utf8' }).trim();
  const rustDocs = join(sysroot, 'share/doc/rust');
  add('Rust standard library', rustcVersion(root),
    'MIT OR Apache-2.0 plus bundled components', 'https://github.com/rust-lang/rust',
    'default pkg, pkg-retained and pkg-diff wasm; COPYRIGHT-library.html enumerates bundled library components', rustDocs,
    ['COPYRIGHT-library.html', ...files(join(rustDocs, 'licenses')).map(path => relative(rustDocs, path))]);
  applySupplemental(components, inputs.supplemental);
  writeManifest(root, buildManifest(inputs, components));
}
// CLI entry; throws on refusal so tests can drive it against a fixture root.
export function main(args, root = ROOT) {
  if (args[0] === '--refresh') {
    const cargoOnly = args.includes('--cargo-only');
    const options = {};
    for (let i = 1; i < args.length; i += 2) {
      if (args[i] === '--cargo-only') i -= 1; else options[args[i].replace(/^--/, '')] = args[i + 1];
    }
    if (cargoOnly) {
      if (Object.keys(options).length) throw new Error('--cargo-only reuses the committed SDK/Emscripten components and takes no --sdk/--emscripten');
      refreshCargoOnly(root);
    } else {
      if (!options.sdk || !options.emscripten) throw new Error('--refresh requires --sdk ABS --emscripten ABS (or --cargo-only)');
      refresh(options, root);
    }
  } else if (args.includes('--cargo-only')) throw new Error('--cargo-only is only valid with --refresh');
  checkNotices(root, args[0] !== '--refresh' && args[0] !== '--write');
  return 'Retained notice inventory and generated bundles match; human release review remains required.';
}
if (isMainEntry(import.meta.url)) {
  try { console.log(main(process.argv.slice(2))); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
