/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Safe path resolution for LLM-supplied file paths.
 *
 * Every tool that reads from or writes to a path passed in by the LLM should
 * route through `resolveSafePath`. The helper:
 *
 *   1. Verifies the resolved absolute path falls inside an allowed root.
 *      - When the operator passed `--allow <dir>` flags, those are the only
 *        roots. This is the strict mode for production deployments.
 *      - Otherwise a "sensible workspace" default is used: the directories
 *        of the loaded models the caller's token may read, the operator's
 *        working directory, and `os.tmpdir()`. This keeps the OOTB experience
 *        usable without defaulting to the whole filesystem.
 *   2. Follows symlinks (via realpath) and re-checks the canonical target
 *      against the allowlist — a link sitting in an allowed directory
 *      cannot redirect to arbitrary locations.
 *   3. Refuses paths that land in a small fixed list of sensitive
 *      $HOME subdirectories (credentials stores), regardless of how the
 *      allowlist is configured.
 *   4. Applies the rules for the files of loaded models
 *      (`loaded-model-guard.ts`).
 */

import { lstat, realpath, stat } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, resolve, sep } from 'node:path';
import type { AuthScope } from './auth/scope.js';
import type { LoadedModel, ServerConfig } from './context.js';
import { ToolErrorCode, ToolExecutionError } from './errors.js';
import { mayRead, rejectHiddenSource, rejectLoadedModel, tokenOf } from './loaded-model-guard.js';
import { getLoadedSource } from './loaded-source.js';
import type { FileIdentity } from './open-file.js';
import { buildSafeWritePlan, type SafeWritePlan } from './safe-write-plan.js';
import { canonicalise, lstatIfPresent, type PathMode } from './canonical-path.js';

export type { PathMode };

/**
 * The slice of the server context this module actually reads. Only
 * `filePath` and `id` are consulted on each listed model, so the registry is
 * described by those members alone — a real `ModelRegistry` satisfies it, and
 * so does a test double that need not fabricate a whole `LoadedModel`.
 */
export interface PathContext {
  config: Pick<ServerConfig, 'allowedPaths'>;
  registry: { list(): ReadonlyArray<Pick<LoadedModel, 'filePath'> & Partial<Pick<LoadedModel, 'id'>>> };
  /** The caller's token. Absent, every model may be read. */
  scope?: AuthScope;
  /** The token as it is now, when it can change during the call. */
  currentScope?: () => AuthScope;
  /** Cancels an in-flight write helper (a tool call's `ctx.signal`). */
  signal?: AbortSignal;
  /** Roots fixed by `pinAllowedRoots`, used as they are in place of `config`: empty allows nothing. */
  pinnedRoots?: readonly string[];
}

/**
 * A context whose allowed roots are fixed to the ones in force now. Without
 * `--allow`, roots include loaded models' directories; a long-lived writer
 * (a flow's checkpoint store) must not lose its root when a model unloads.
 * The token is fixed with them: the roots are the ones of the call they were
 * made for. The live registry still guards the files of loaded models. If no
 * root survives (every one inaccessible), the pin stays empty and refuses
 * everything; it never falls back to the default workspace roots.
 */
export async function pinAllowedRoots(ctx: PathContext): Promise<PathContext> {
  return { config: {}, registry: ctx.registry, scope: tokenOf(ctx), pinnedRoots: await buildAllowedRoots(ctx) };
}

/**
 * Top-level entries under $HOME we always refuse, even when other guards
 * would allow them. Credentials and key material live here; legitimate tool
 * workflows almost never need to touch them.
 */
const SENSITIVE_HOME_ENTRIES = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.gpg',
  '.kube',
  '.docker',
  '.gcloud',
  '.azure',
  '.npmrc',
  '.netrc',
  '.pgpass',
  // Shell startup / persistence files: a write here is a write-to-execute
  // escalation — the next shell (or tool that sources them) runs whatever was
  // injected. Blocked for both read and write so tools can't exfiltrate or
  // tamper with them.
  '.bashrc',
  '.bash_profile',
  '.profile',
  '.zshrc',
  '.zprofile',
  '.zshenv',
  '.gitconfig',
  // `.config` is a directory holding many apps' credentials/tokens and,
  // increasingly, auto-run hooks; matched as a top-level entry so everything
  // beneath it is refused too.
  '.config',
]);

/**
 * Validate and canonicalise a path supplied by an MCP tool caller.
 *
 * - `mode === 'read'`: the file must exist; its realpath must land in an
 *   allowed root.
 * - `mode === 'write'`: the file may not exist yet. The realpath of the
 *   closest existing ancestor is used for the bounds check, then the missing
 *   tail is reattached.
 */
export async function resolveSafePath(
  raw: unknown,
  ctx: PathContext,
  mode: PathMode,
): Promise<string> {
  return (await resolveSafePathWithRoots(raw, ctx, mode, mode, `'${String(raw)}'`)).canonical;
}

/**
 * Check the file `loaded` was read from once more after the parse, as {@link recheckReadFiles} does. A model without a
 * local file passes. `source` is the path the caller gave.
 */
export async function recheckLoadedFile(loaded: LoadedModel, ctx: PathContext, source: string): Promise<() => boolean> {
  const file = getLoadedSource(loaded);
  return recheckReadFiles(file ? [{ path: file.path, source, opened: file }] : [], ctx);
}

/** The models the token is limited to. Empty without a limit, as in `modelAllowed`. */
function limitOf(ctx: PathContext): string {
  const ids = tokenOf(ctx)?.modelIds;
  return ids?.length ? JSON.stringify(ids) : '';
}

/**
 * `ctx` with the token as it is now. A check that waits asks this one throughout: with the live token, a limit that
 * changes and changes back could let one file pass that neither the first nor the last limit allows.
 */
function withTokenNow(ctx: PathContext): PathContext {
  const token = tokenOf(ctx);
  const scope = token && { ...token, modelIds: token.modelIds && [...token.modelIds] };
  return { config: ctx.config, registry: ctx.registry, pinnedRoots: ctx.pinnedRoots, scope };
}

/** A file a tool has read. `source` is the path the caller gave, `opened` the file that was opened there. */
export interface ReadFile { readonly path: string; readonly source: string; readonly opened?: FileIdentity }

/**
 * Check files that were read once more, with the token as it is now: each must be in an allowed folder, and not be the
 * file of a model the token may not read. The file is the one that was opened, whatever is at the path now. A tool gets
 * this check through `withSafeReads` (safe-read.ts).
 *
 * Without `modelIds` no model is hidden, and the folders are not checked again: they can only have changed because a
 * model was unloaded.
 *
 * Gives a test whether the token still has the limit the files were checked with. If not, check again.
 */
export async function recheckReadFiles(files: readonly ReadFile[], live: PathContext): Promise<() => boolean> {
  const ctx = withTokenNow(live);
  const checked = limitOf(ctx);
  if (checked && files.length > 0) {
    const roots = await buildAllowedRoots(ctx);
    for (const { path, source, opened } of files) {
      ensureWithinRoots(path, roots, source);
      await rejectHiddenSource(path, ctx, `'${source}'`, opened);
    }
  }
  return () => limitOf(live) === checked;
}

/**
 * Resolve a write target and bind it to the deepest matching allowed root.
 * The writer starts an isolated process in `anchor`, verifies this identity,
 * and walks `parentSegments` relative to that retained directory reference.
 */
export async function prepareSafeWritePath(
  raw: unknown,
  ctx: PathContext,
  purpose: PathMode = 'write',
): Promise<SafeWritePlan> {
  // A read through the anchored helper (checkpoint load) never overwrites, so
  // it runs the guard for reads. `raw` is resolved already, so it can be the
  // target of a link the caller named: the refusal does not spell it.
  const shown = purpose === 'write' ? 'the output file' : 'the file';
  const { canonical, roots } = await resolveSafePathWithRoots(raw, ctx, 'write', purpose, shown);
  const candidates = roots
    .filter((root) => isWithinRoot(canonical, root))
    .sort((a, b) => b.length - a.length);

  for (const root of candidates) {
    // The target is the allowed root itself, so its folder is not allowed:
    // the swap may stage a temp there, but the helper must not reap it.
    // A directory root that also holds the target keeps reaping on.
    const fileRoot = canonical === root && candidates.every((other) => other === root);
    const rootStat = await lstatIfPresent(root);
    if (!rootStat) {
      // An absent configured root has no descriptor yet. Retain its closest
      // existing ancestor and let the child create only the exact downward
      // components that lead to the approved target.
      return writePlan(canonical, await closestExistingDirectory(dirname(root)), fileRoot);
    }
    if (rootStat.isSymbolicLink()) continue;
    if (rootStat.isDirectory()) return writePlan(canonical, root);
    if (fileRoot && rootStat.isFile()) return writePlan(canonical, dirname(root), true);
  }

  throw new ToolExecutionError({
    code: ToolErrorCode.PERMISSION_DENIED,
    message: `Cannot retain an existing allowed-root directory for the output file. Create the allowed directory before writing.`,
    details: { roots, reason: 'unanchored-root' },
  });
}

async function verifiedDirectoryStat(path: string): Promise<BigIntStats> {
  const entry = await lstat(path, { bigint: true });
  if (entry.isSymbolicLink() || !entry.isDirectory()) {
    throw new ToolExecutionError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: `Cannot retain non-directory output anchor '${path}'.`,
      details: { reason: 'unanchored-root' },
    });
  }
  const opened = await stat(path, { bigint: true });
  if (entry.dev !== opened.dev || entry.ino !== opened.ino) {
    throw new ToolExecutionError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: `Output anchor '${path}' changed during validation.`,
      details: { reason: 'path-changed' },
    });
  }
  return opened;
}

async function closestExistingDirectory(start: string): Promise<string> {
  let cursor = start;
  while (true) {
    const existing = await lstatIfPresent(cursor);
    if (existing) {
      if (!existing.isDirectory() || existing.isSymbolicLink()) {
        throw new ToolExecutionError({
          code: ToolErrorCode.PERMISSION_DENIED,
          message: `Cannot anchor output beneath non-directory '${cursor}'.`,
          details: { reason: 'unanchored-root' },
        });
      }
      return cursor;
    }
    const parent = dirname(cursor);
    if (parent === cursor) {
      throw new ToolExecutionError({
        code: ToolErrorCode.PERMISSION_DENIED,
        message: `Cannot retain an existing directory for '${start}'.`,
        details: { reason: 'unanchored-root' },
      });
    }
    cursor = parent;
  }
}

/** `purpose` picks the guard for the files of loaded models; its refusal calls the target `shown`. */
async function resolveSafePathWithRoots(
  raw: unknown,
  ctx: PathContext,
  mode: PathMode,
  purpose: PathMode,
  shown: string,
): Promise<{ canonical: string; roots: string[] }> {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new ToolExecutionError({
      code: ToolErrorCode.INVALID_INPUT,
      message: 'file_path must be a non-empty string',
    });
  }
  try {
    const requested = resolve(raw);
    const roots = await buildAllowedRoots(ctx);
    rejectIfSensitiveHome(requested, requested);
    ensureWithinRoots(requested, roots, requested);
    const canonical = await canonicalise(requested, mode);
    // A link leads elsewhere: a refusal names the path given, not where it leads.
    rejectIfSensitiveHome(canonical, raw);
    ensureWithinRoots(canonical, roots, raw);
    if (purpose === 'write') await rejectLoadedModel(canonical, ctx, shown);
    else await rejectHiddenSource(canonical, ctx, shown);
    return { canonical, roots };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM') {
      throw new ToolExecutionError({
        code: ToolErrorCode.PERMISSION_DENIED,
        message: `Permission denied while validating file path '${raw}'.`,
        details: { reason: 'permission', errno: code },
      });
    }
    throw error;
  }
}

async function writePlan(path: string, anchor: string, fileRoot = false): Promise<SafeWritePlan> {
  const anchorStat = await verifiedDirectoryStat(anchor);
  const plan = buildSafeWritePlan(path, anchor, anchorStat, await lstatIfPresent(path));
  return fileRoot ? { ...plan, fileRoot } : plan;
}

async function buildAllowedRoots(ctx: PathContext): Promise<string[]> {
  if (ctx.pinnedRoots) {
    // Fixed as pinned: resolving them again would follow a link retargeted since.
    if (ctx.pinnedRoots.length > 0) return [...ctx.pinnedRoots];
    throw new ToolExecutionError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: 'Every allowed root was inaccessible when this checkpoint store was created; fix access and retry.',
      details: { reason: 'no-pinned-roots' },
    });
  }
  const raw = new Set((ctx.config.allowedPaths ?? []).map((p) => resolve(p)));
  if (raw.size === 0) {
    for (const m of ctx.registry.list()) {
      if (m.filePath && mayRead(ctx, m)) raw.add(dirname(m.filePath));
    }
    raw.add(resolve(process.cwd()));
    raw.add(resolve(tmpdir()));
  }
  // Include both the configured form and its realpath. The bounds check
  // runs first against the requested path (configured form) and then
  // against its realpath (canonical form); covering both shapes here
  // ensures a symlinked root (e.g. --allow /workspace where /workspace is
  // itself a symlink) still accepts files that legitimately live inside.
  const roots = new Set<string>();
  for (const root of raw) {
    try {
      const resolved = await realpath(root);
      roots.add(root);
      roots.add(resolved);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        // The root is absent. Keep its configured path for future writes.
        roots.add(root);
        continue;
      }
      // Report and exclude an inaccessible root instead of denying targets
      // authorized by another verified root.
      console.warn(`[safe-path] Ignoring inaccessible allowed root '${root}':`, error);
    }
  }
  return [...roots];
}

/** `shown` is what a refusal calls the path. */
function ensureWithinRoots(absolute: string, roots: string[], shown: string): void {
  if (roots.length === 0) {
    throw new ToolExecutionError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message:
        'No allowed roots configured; pass --allow <dir> or load a model first.',
    });
  }
  const ok = roots.some((root) => isWithinRoot(absolute, root));
  if (!ok) {
    throw new ToolExecutionError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: `Path '${shown}' is outside allowed roots`,
      details: { roots, reason: 'outside' },
    });
  }
}

function isWithinRoot(absolute: string, root: string): boolean {
  // A filesystem root ('/', 'C:\\') already ends in the separator (#13674).
  return absolute === root || absolute.startsWith(root.endsWith(sep) ? root : root + sep);
}

function rejectIfSensitiveHome(absolute: string, shown: string): void {
  const home = resolve(homedir());
  if (absolute !== home && !absolute.startsWith(home + sep)) return;
  const rest = absolute === home ? '' : absolute.slice(home.length + 1);
  if (rest.length === 0) return;
  const first = rest.split(sep)[0];
  if (first && SENSITIVE_HOME_ENTRIES.has(first)) {
    throw new ToolExecutionError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: `Refusing to access '${shown}': sensitive home entry '${first}'`,
      details: { reason: 'protected' },
    });
  }
}
