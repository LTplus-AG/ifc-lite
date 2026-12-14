/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `HostSuggestionFeed` backs `ExtensionHostService.onSuggestions` /
 * `getSuggestions`: a mine result is filtered against installed extensions,
 * kept for subscribers that mount later, and fanned out so that one throwing
 * listener cannot starve the rest.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { InstalledExtensionRecord, MinedPattern, MineEvent } from '@ifc-lite/extensions';
import { HostSuggestionFeed } from './host-suggestions.js';

function pattern(sequence: MinedPattern['sequence']): MinedPattern {
  return { sequence, occurrences: 3, sessionsTouched: 2, lastSeenAt: '2026-01-01T00:00:00.000Z', score: 1 };
}

function mine(patterns: MinedPattern[]): MineEvent {
  return { patterns, eventCount: 10, at: '2026-01-01T00:00:00.000Z' };
}

function installed(grantedCapabilities: string[]): InstalledExtensionRecord {
  return {
    id: 'ext.colorize',
    version: '1.0.0',
    bundleHash: 'hash',
    grantedCapabilities,
    enabled: true,
    installedAt: '2026-01-01T00:00:00.000Z',
    source: 'local',
  };
}

const lens = pattern(['lens.apply', 'lens.apply']);
const exportRun = pattern(['query.run', 'export.run']);

describe('HostSuggestionFeed', () => {
  it('drops patterns an installed extension already covers', async () => {
    const feed = new HostSuggestionFeed(async () => [installed(['viewer.colorize'])]);
    const seen: MineEvent[] = [];
    feed.subscribe((event) => seen.push(event));
    await feed.handle(mine([lens, exportRun]));
    assert.deepEqual(seen.map((event) => event.patterns), [[exportRun]]);
    assert.deepEqual(feed.get()?.patterns, [exportRun]);
  });

  it('surfaces the raw patterns when the installed list cannot be read', async () => {
    const feed = new HostSuggestionFeed(async () => {
      throw new Error('idb unavailable');
    });
    await feed.handle(mine([lens, exportRun]));
    assert.deepEqual(feed.get()?.patterns, [lens, exportRun]);
  });

  it('replays the latest result to a late subscriber, and stops after unsubscribe', async () => {
    const feed = new HostSuggestionFeed(async () => []);
    await feed.handle(mine([lens]));
    const seen: MineEvent[] = [];
    const unsubscribe = feed.subscribe((event) => seen.push(event));
    assert.equal(seen.length, 1, 'the retained result is delivered on subscribe');
    unsubscribe();
    await feed.handle(mine([exportRun]));
    assert.equal(seen.length, 1, 'an unsubscribed listener hears nothing more');
  });

  it('keeps delivering to other listeners when one throws', async () => {
    const feed = new HostSuggestionFeed(async () => []);
    const seen: MineEvent[] = [];
    feed.subscribe(() => {
      throw new Error('listener bug');
    });
    feed.subscribe((event) => seen.push(event));
    await feed.handle(mine([lens]));
    assert.equal(seen.length, 1);
  });

  it('clear drops the retained result and every listener', async () => {
    const feed = new HostSuggestionFeed(async () => []);
    const seen: MineEvent[] = [];
    feed.subscribe((event) => seen.push(event));
    await feed.handle(mine([lens]));
    feed.clear();
    assert.equal(feed.get(), undefined);
    await feed.handle(mine([exportRun]));
    assert.equal(seen.length, 1, 'a cleared listener hears nothing more');
  });
});
