/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `/queue` comment commands (build plan C-6, §4.4): parsing and
 * authorisation. Pure; `plan-commands.ts` applies what this accepts.
 *
 * A command is a line that *starts* with `/queue` outside fenced code blocks,
 * inline code, block quotes and HTML comments. Text that merely mentions
 * `/queue` mid-sentence ("please /queue force") is not a command at all.
 * Only the first command line of a comment counts.
 *
 * There is no `merge`, `force`, `skip` or `bypass` verb: unknown verbs are
 * rejected with a reply that lists the valid ones.
 */

import type { QueuePolicy } from './policy.js';
import type { Command, Hook, Verdict } from './world.js';

export type QueueCommand =
  | { verb: 'hold'; reason: string }
  | { verb: 'release' }
  | { verb: 'priority'; level: 'hotfix' | 'high' | 'normal' }
  | { verb: 'retry' }
  | { verb: 'decide'; decisionId: string; verdict: Verdict; reason: string }
  | { verb: 'pause'; reason: string }
  | { verb: 'resume'; scope: 'manual' | 'safety' }
  | { verb: 'approve-workflows' }
  | { verb: 'train'; train: 'weekly' | 'hotfix' }
  | { verb: 'status' };

export type Verb = QueueCommand['verb'];

export const VERBS: readonly Verb[] = [
  'hold',
  'release',
  'priority',
  'retry',
  'decide',
  'pause',
  'resume',
  'approve-workflows',
  'train',
  'status',
];

export const USAGE: Record<Verb, string> = {
  hold: '/queue hold [reason]',
  release: '/queue release',
  priority: '/queue priority hotfix|high|normal',
  retry: '/queue retry',
  decide: '/queue decide <id> <verdict> [reason]',
  pause: '/queue pause [reason]',
  resume: '/queue resume | /queue resume safety',
  'approve-workflows': '/queue approve-workflows',
  train: '/queue train weekly|hotfix',
  status: '/queue status',
};

/** Verdicts each hook accepts from `/queue decide`. */
export const HOOK_VERDICTS: Record<Hook, readonly Verdict[]> = {
  admit: ['admit', 'hold'],
  admit_high_risk: ['admit', 'hold'],
  classify_unknown: ['pr', 'flake', 'infra'],
  pause_resume: ['keep_retrying', 'hold'],
  train_go: ['go', 'no_go'],
  revert_offer: ['open', 'skip'],
};

const ALL_VERDICTS: ReadonlySet<string> = new Set(Object.values(HOOK_VERDICTS).flat());

/** Commands honoured only on the queue control issue (policy `control_issue`). */
const GLOBAL_VERBS: ReadonlySet<Verb> = new Set<Verb>(['pause', 'resume', 'train']);
/** Commands that act on one PR and make no sense on the control issue. */
const PR_VERBS: ReadonlySet<Verb> = new Set<Verb>(['hold', 'release', 'priority', 'retry', 'approve-workflows']);

/** The hidden marker every Grok-originated comment carries. */
export const GROK_MARKER_RE = /<!--\s*grok-bot-run:\s*([^\s>]+)\s*-->/i;

const MAX_REASON = 200;

export function extractGrokRun(body: string): string | null {
  return GROK_MARKER_RE.exec(body)?.[1] ?? null;
}

/** Marked when either the GitHub layer or the body says so: a marker anywhere counts. */
export function grokRunOf(cmd: Pick<Command, 'grokRun' | 'body'>): string | null {
  return cmd.grokRun ?? extractGrokRun(cmd.body);
}

/**
 * Removes the parts of a Markdown body that never carry a command: fenced code
 * blocks, HTML comments, block-quote lines and inline code spans.
 */
export function commandText(body: string): string[] {
  const noComments = body.replace(/<!--[\s\S]*?(-->|$)/g, '');
  const out: string[] = [];
  let fence: string | null = null;
  for (const raw of noComments.split(/\r?\n/)) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
    if (fence !== null) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) fence = null;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      continue;
    }
    if (/^ {0,3}>/.test(raw)) continue;
    // An indented code block (4+ spaces) is code, not a command.
    if (/^( {4}|\t)/.test(raw)) continue;
    out.push(raw.replace(/`+[^`]*`+/g, ''));
  }
  return out;
}

export type ParseResult =
  | { kind: 'none' }
  | { kind: 'ok'; command: QueueCommand; extraLines: number }
  | { kind: 'error'; verb: string; message: string };

/** The `/queue` command lines of a comment body, in order. */
export function commandLines(body: string): string[] {
  return commandText(body).filter((l) => /^\s*\/queue(\s|$)/i.test(l));
}

/** Finds and parses the first `/queue` command line of a comment body. */
export function parseCommand(body: string): ParseResult {
  const lines = commandLines(body);
  if (lines.length === 0) return { kind: 'none' };
  const tokens = lines[0].trim().split(/\s+/).slice(1);
  const result = parseTokens(tokens);
  return result.kind === 'ok' ? { ...result, extraLines: lines.length - 1 } : result;
}

/** The verb a comment runs, as `parseCommand` reads its first `/queue` line; null when none runs. */
export function commandVerb(body: string): Verb | null {
  const p = parseCommand(body);
  return p.kind === 'ok' ? p.command.verb : null;
}

function reasonOf(tokens: string[]): string {
  return tokens.join(' ').slice(0, MAX_REASON);
}

function parseTokens(tokens: string[]): ParseResult {
  const verb = (tokens[0] ?? '').toLowerCase();
  const args = tokens.slice(1);
  const bad = (message: string): ParseResult => ({ kind: 'error', verb, message });
  const ok = (command: QueueCommand): ParseResult => ({ kind: 'ok', command, extraLines: 0 });
  switch (verb) {
    case 'hold':
      return ok({ verb: 'hold', reason: reasonOf(args) });
    case 'release':
    case 'retry':
    case 'approve-workflows':
    case 'status':
      if (args.length > 0) return bad(`\`${verb}\` takes no arguments. Usage: \`${USAGE[verb]}\``);
      return ok({ verb });
    case 'priority': {
      const level = (args[0] ?? '').toLowerCase();
      if (args.length !== 1 || (level !== 'hotfix' && level !== 'high' && level !== 'normal')) {
        return bad(`Usage: \`${USAGE.priority}\``);
      }
      return ok({ verb: 'priority', level });
    }
    case 'decide': {
      const [id, verdictRaw, ...rest] = args;
      const verdict = (verdictRaw ?? '').toLowerCase();
      if (!id || !/^d-\d+$/.test(id) || !ALL_VERDICTS.has(verdict)) {
        return bad(`Usage: \`${USAGE.decide}\`; verdicts: ${[...ALL_VERDICTS].join(', ')}`);
      }
      return ok({ verb: 'decide', decisionId: id, verdict: verdict as Verdict, reason: reasonOf(rest) });
    }
    case 'pause':
      return ok({ verb: 'pause', reason: reasonOf(args) });
    case 'resume': {
      if (args.length === 0) return ok({ verb: 'resume', scope: 'manual' });
      if (args.length === 1 && args[0].toLowerCase() === 'safety') return ok({ verb: 'resume', scope: 'safety' });
      return bad(`Usage: \`${USAGE.resume}\``);
    }
    case 'train': {
      const kind = (args[0] ?? '').toLowerCase();
      if (args.length !== 1 || (kind !== 'weekly' && kind !== 'hotfix')) return bad(`Usage: \`${USAGE.train}\``);
      return ok({ verb: 'train', train: kind });
    }
    default:
      return bad(unknownVerbMessage(verb));
  }
}

export function unknownVerbMessage(verb: string): string {
  const shown = verb === '' ? 'no verb' : `unknown verb \`${verb.slice(0, 40).replace(/[`<>]/g, '')}\``;
  return `${shown}. There is no merge, force, skip or bypass. Valid commands:\n${VERBS.map((v) => `- \`${USAGE[v]}\``).join('\n')}`;
}

export type Authorization =
  /** Not a command: no reply, nothing happens. */
  | { kind: 'ignore' }
  /** Refused, with the reason to reply. */
  | { kind: 'reject'; reply: string }
  /** Marker-carrying command while the kill switch is on (or unknown). */
  | { kind: 'drop'; reply: string }
  | { kind: 'accept'; command: QueueCommand; grokRun: string | null; note: string | null };

export interface AuthContext {
  policy: QueuePolicy;
  /** `grokKill` is `on` or `unknown` (fails closed). */
  killSwitchOn: boolean;
}

/** True for a policy maintainer's comment without the Grok marker. */
export function isUnmarkedMaintainer(cmd: Command, policy: QueuePolicy): boolean {
  if (grokRunOf(cmd) !== null) return false;
  const by = cmd.author.toLowerCase();
  return policy.maintainers.some((m) => m.toLowerCase() === by);
}

/**
 * Decides whether a comment's command may run, in this order: not a command →
 * ignore; marker + kill switch → drop; parse error → reject; permission;
 * location; maintainer-only verbs. `status` needs no permission.
 */
export function authorize(cmd: Command, ctx: AuthContext): Authorization {
  const parsed = parseCommand(cmd.body);
  if (parsed.kind === 'none') return { kind: 'ignore' };
  const grokRun = grokRunOf(cmd);
  if (grokRun !== null && ctx.killSwitchOn) {
    return { kind: 'drop', reply: 'Dropped: the Grok Bot kill switch is on, so commands from Grok Bot runs are ignored.' };
  }
  if (parsed.kind === 'error') return { kind: 'reject', reply: `Not run: ${parsed.message}` };
  const command = parsed.command;
  const note = parsed.extraLines > 0 ? 'Only the first `/queue` line of a comment runs; the others were ignored.' : null;
  if (command.verb === 'status') return { kind: 'accept', command, grokRun, note };
  if (!cmd.authorCanWrite) return { kind: 'reject', reply: `Not run: \`/queue ${command.verb}\` needs write permission on the repository.` };

  const onControl = cmd.target === 'control';
  if (GLOBAL_VERBS.has(command.verb) && !onControl) {
    return { kind: 'reject', reply: `Not run: \`/queue ${command.verb}\` works only on the queue control issue.` };
  }
  if (PR_VERBS.has(command.verb) && onControl) {
    return { kind: 'reject', reply: `Not run: \`/queue ${command.verb}\` works only on a pull request.` };
  }
  if (needsUnmarkedMaintainer(command) && !isUnmarkedMaintainer(cmd, ctx.policy)) {
    return {
      kind: 'reject',
      reply: `Not run: \`${commandLabel(command)}\` needs a comment by a maintainer without the Grok Bot marker.`,
    };
  }
  return { kind: 'accept', command, grokRun, note };
}

export function needsUnmarkedMaintainer(c: QueueCommand): boolean {
  return (
    (c.verb === 'train' && c.train === 'hotfix') ||
    (c.verb === 'resume' && c.scope === 'safety') ||
    c.verb === 'approve-workflows'
  );
}

export function commandLabel(c: QueueCommand): string {
  if (c.verb === 'train') return `/queue train ${c.train}`;
  if (c.verb === 'resume') return c.scope === 'safety' ? '/queue resume safety' : '/queue resume';
  if (c.verb === 'priority') return `/queue priority ${c.level}`;
  return `/queue ${c.verb}`;
}

/** Commands in the order they were written; the comment id breaks ties. */
export function orderCommands(cmds: readonly Command[]): Command[] {
  return [...cmds].sort((a, b) => a.createdAt - b.createdAt || a.commentId - b.commentId);
}
