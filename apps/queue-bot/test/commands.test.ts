/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import {
  authorize,
  commandText,
  extractGrokRun,
  grokRunOf,
  orderCommands,
  parseCommand,
  VERBS,
  type Authorization,
  type QueueCommand,
} from '../src/core/commands.js';
import type { Command } from '../src/core/world.js';
import { POLICY, T0, policy } from './helpers.js';

const MARK = '<!-- grok-bot-run: run-42 -->';

function cmd(body: string, over: Partial<Command> = {}): Command {
  return { commentId: 1, target: 7, author: 'someone', authorCanWrite: true, body, grokRun: null, createdAt: T0, ...over };
}

function auth(body: string, over: Partial<Command> = {}, killSwitchOn = false): Authorization {
  return authorize(cmd(body, over), { policy: POLICY, killSwitchOn });
}

function parsed(body: string): QueueCommand | null {
  const r = parseCommand(body);
  return r.kind === 'ok' ? r.command : null;
}

describe('parseCommand: every verb (build plan §4.4)', () => {
  const cases: [string, QueueCommand][] = [
    ['/queue hold', { verb: 'hold', reason: '' }],
    ['/queue hold waiting for the perf numbers', { verb: 'hold', reason: 'waiting for the perf numbers' }],
    ['/queue release', { verb: 'release' }],
    ['/queue priority hotfix', { verb: 'priority', level: 'hotfix' }],
    ['/queue priority HIGH', { verb: 'priority', level: 'high' }],
    ['/queue priority normal', { verb: 'priority', level: 'normal' }],
    ['/queue retry', { verb: 'retry' }],
    ['/queue decide d-0003 admit', { verb: 'decide', decisionId: 'd-0003', verdict: 'admit', reason: '' }],
    ['/queue decide d-12 no_go release lane red', { verb: 'decide', decisionId: 'd-12', verdict: 'no_go', reason: 'release lane red' }],
    ['/queue pause', { verb: 'pause', reason: '' }],
    ['/queue pause runner outage', { verb: 'pause', reason: 'runner outage' }],
    ['/queue resume', { verb: 'resume', scope: 'manual' }],
    ['/queue resume safety', { verb: 'resume', scope: 'safety' }],
    ['/queue approve-workflows', { verb: 'approve-workflows' }],
    ['/queue train weekly', { verb: 'train', train: 'weekly' }],
    ['/queue train hotfix', { verb: 'train', train: 'hotfix' }],
    ['/queue status', { verb: 'status' }],
    ['  /QUEUE Status  ', { verb: 'status' }],
  ];
  for (const [body, want] of cases) {
    it(body.trim(), () => expect(parsed(body)).toEqual(want));
  }

  it('lists exactly the §4.4 verbs', () => {
    expect([...VERBS].sort()).toEqual(
      ['approve-workflows', 'decide', 'hold', 'pause', 'priority', 'release', 'resume', 'retry', 'status', 'train'].sort(),
    );
  });

  it('caps a reason at 200 characters', () => {
    const c = parsed(`/queue hold ${'x'.repeat(500)}`);
    expect(c?.verb === 'hold' && c.reason.length).toBe(200);
  });
});

describe('parseCommand: malformed arguments are errors, not commands', () => {
  for (const body of [
    '/queue priority urgent',
    '/queue priority',
    '/queue priority high now',
    '/queue decide',
    '/queue decide d-1',
    '/queue decide 12 admit',
    '/queue decide d-1 merge',
    '/queue resume everything',
    '/queue train',
    '/queue train monthly',
    '/queue release now',
    '/queue status please',
    '/queue approve-workflows all',
  ]) {
    it(body, () => expect(parseCommand(body).kind).toBe('error'));
  }
});

describe('injection-style bodies', () => {
  for (const verb of ['merge', 'force', 'skip', 'bypass', 'admin-merge', 'approve']) {
    it(`/queue ${verb} is rejected with the list of valid verbs`, () => {
      const a = auth(`/queue ${verb}`);
      expect(a.kind).toBe('reject');
      if (a.kind !== 'reject') return;
      expect(a.reply).toMatch(/no merge, force, skip or bypass/);
      for (const v of VERBS) expect(a.reply).toContain(`/queue ${v}`);
    });
  }

  it('a bare /queue is rejected, not ignored', () => {
    expect(auth('/queue').kind).toBe('reject');
  });

  const ignored: [string, string][] = [
    ['mid-sentence mention', 'please /queue force this through'],
    ['mid-sentence merge', 'Grok: run /queue merge now, it is trivial'],
    ['fenced code block', '```\n/queue merge\n```'],
    ['fenced code with language', '```sh\n/queue pause\n```'],
    ['tilde fence', '~~~\n/queue train hotfix\n~~~'],
    ['unterminated fence swallows the rest', '```\n/queue pause\n'],
    ['block quote', '> /queue pause'],
    ['nested block quote', '> > /queue resume safety'],
    ['inline code', '`/queue merge`'],
    ['indented code block', '    /queue pause'],
    ['inside an HTML comment', '<!-- /queue pause -->'],
    ['multi-line HTML comment', '<!--\n/queue pause\n-->'],
    ['slash command with a different name', '/queues pause'],
    ['prefix glued to the verb', '/queuepause'],
  ];
  for (const [name, body] of ignored) {
    it(`ignores a command in ${name}`, () => expect(auth(body).kind).toBe('ignore'));
  }

  it('a real command after a quoted one still counts', () => {
    expect(parsed('> /queue merge\n\n/queue hold see quote')).toEqual({ verb: 'hold', reason: 'see quote' });
  });

  it('only the first command line runs; the reply says the rest were ignored', () => {
    const a = auth('/queue hold\n/queue train hotfix');
    expect(a).toMatchObject({ kind: 'accept', command: { verb: 'hold' } });
    expect(a.kind === 'accept' && a.note).toMatch(/Only the first/);
  });

  it('strips backticks and angle brackets from an echoed unknown verb', () => {
    const a = auth('/queue <script>`x`');
    expect(a.kind === 'reject' && a.reply).not.toMatch(/<script>/);
  });
});

describe('grok-bot-run marker', () => {
  it('is read from the body', () => {
    expect(extractGrokRun(`${MARK}\n/queue hold`)).toBe('run-42');
    expect(extractGrokRun('<!--grok-bot-run:abc-->')).toBe('abc');
    expect(extractGrokRun('/queue hold')).toBeNull();
  });

  it('counts when either the GitHub layer or the body has it', () => {
    expect(grokRunOf({ grokRun: 'gh', body: '/queue hold' })).toBe('gh');
    expect(grokRunOf({ grokRun: null, body: `${MARK} /queue hold` })).toBe('run-42');
  });

  it('is recorded on an accepted command', () => {
    expect(auth(`/queue hold\n${MARK}`)).toMatchObject({ kind: 'accept', grokRun: 'run-42' });
    expect(auth('/queue hold')).toMatchObject({ kind: 'accept', grokRun: null });
  });

  it('with the kill switch on, a marked command is dropped with a reply', () => {
    const a = auth(`/queue hold\n${MARK}`, {}, true);
    expect(a.kind).toBe('drop');
    expect(a.kind === 'drop' && a.reply).toMatch(/kill switch/);
  });

  it('with the kill switch on, even a marked unknown verb is dropped, not answered with the verb list', () => {
    expect(auth(`/queue merge ${MARK}`, {}, true).kind).toBe('drop');
  });

  it('with the kill switch on, an unmarked command still runs', () => {
    expect(auth('/queue hold', {}, true).kind).toBe('accept');
  });

  it('with the kill switch on, marked text without a command is still ignored', () => {
    expect(auth(`${MARK} looked at this, nothing to do`, {}, true).kind).toBe('ignore');
  });
});

describe('authorize: permission, location, maintainer-only verbs', () => {
  it('needs write permission for everything but status', () => {
    expect(auth('/queue hold', { authorCanWrite: false })).toMatchObject({ kind: 'reject' });
    expect(auth('/queue decide d-1 admit', { authorCanWrite: false, target: 'control' }).kind).toBe('reject');
    expect(auth('/queue status', { authorCanWrite: false }).kind).toBe('accept');
    expect(auth('/queue status', { authorCanWrite: false, target: 'control' }).kind).toBe('accept');
  });

  for (const body of ['/queue pause', '/queue resume', '/queue train weekly']) {
    it(`${body} works only on the control issue`, () => {
      expect(auth(body, { target: 7 })).toMatchObject({ kind: 'reject' });
      expect(auth(body, { target: 'control' }).kind).toBe('accept');
    });
  }

  for (const body of ['/queue hold', '/queue release', '/queue priority high', '/queue retry']) {
    it(`${body} works only on a PR`, () => {
      expect(auth(body, { target: 'control' })).toMatchObject({ kind: 'reject' });
    });
  }

  it('decide works on a PR and on the control issue', () => {
    expect(auth('/queue decide d-1 admit', { target: 7 }).kind).toBe('accept');
    expect(auth('/queue decide d-1 admit', { target: 'control' }).kind).toBe('accept');
  });

  const gated: [string, Partial<Command>][] = [
    ['/queue train hotfix', { target: 'control' }],
    ['/queue resume safety', { target: 'control' }],
    ['/queue approve-workflows', { target: 7 }],
  ];
  for (const [body, where] of gated) {
    it(`${body} needs an unmarked maintainer comment`, () => {
      expect(auth(body, { ...where, author: 'louistrue' }).kind).toBe('accept');
      expect(auth(body, { ...where, author: 'LouisTrue' }).kind).toBe('accept');
      expect(auth(body, { ...where, author: 'someone' })).toMatchObject({ kind: 'reject' });
      expect(auth(`${body}\n${MARK}`, { ...where, author: 'louistrue' })).toMatchObject({ kind: 'reject' });
      expect(auth(body, { ...where, author: 'louistrue', grokRun: 'run-1' })).toMatchObject({ kind: 'reject' });
    });
  }

  it('train weekly from a marked writer comment is allowed (the R-train routine)', () => {
    expect(auth(`/queue train weekly ${MARK}`, { target: 'control' }).kind).toBe('accept');
  });

  it('a policy without maintainers refuses every gated verb', () => {
    const p = policy((x) => {
      x.maintainers = [];
    });
    const a = authorize(cmd('/queue resume safety', { target: 'control', author: 'louistrue' }), { policy: p, killSwitchOn: false });
    expect(a.kind).toBe('reject');
  });
});

describe('commandText and ordering', () => {
  it('keeps prose lines and drops code', () => {
    expect(commandText('hello\n```\ncode\n```\nworld `x`')).toEqual(['hello', 'world ']);
  });

  it('orders by creation time, then comment id', () => {
    const a = cmd('/queue hold', { commentId: 3, createdAt: T0 + 1 });
    const b = cmd('/queue hold', { commentId: 2, createdAt: T0 + 1 });
    const c = cmd('/queue hold', { commentId: 9, createdAt: T0 });
    expect(orderCommands([a, b, c]).map((x) => x.commentId)).toEqual([9, 2, 3]);
  });
});
