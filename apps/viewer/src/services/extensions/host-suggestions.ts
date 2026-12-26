/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The pattern-miner suggestion feed behind `ExtensionHostService`'s
 * `onSuggestions` / `getSuggestions` (`host.ts`): filters each mine
 * result against the installed extensions, keeps the latest one for late
 * subscribers, and fans it out to listeners.
 */

import { filterAgainstInstalled, type InstalledExtensionRecord, type MineEvent } from '@ifc-lite/extensions';

export class HostSuggestionFeed {
  private latest: MineEvent | undefined;
  private listeners = new Set<(event: MineEvent) => void>();
  private generation = 0;

  constructor(private readonly listInstalled: () => Promise<InstalledExtensionRecord[]>) {}

  /** Subscribe to mine results (already filtered against installs). */
  subscribe(listener: (event: MineEvent) => void): () => void {
    this.listeners.add(listener);
    // Surface the most recent event immediately so late subscribers
    // (panels that mount after a mine fired) don't miss it.
    if (this.latest) {
      try {
        listener(this.latest);
      } catch (err) {
        console.error('[ext-host] Suggestion listener threw on replay:', err);
      }
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Read the last mine result, if any. */
  get(): MineEvent | undefined {
    return this.latest;
  }

  /** Filter a raw mine result against installs and publish it. */
  async handle(event: MineEvent): Promise<void> {
    const gen = this.generation;
    let filtered = event.patterns;
    try {
      const installed = await this.listInstalled();
      if (this.generation !== gen) return;
      filtered = filterAgainstInstalled(
        event.patterns,
        installed.map((ext) => ({
          id: ext.id,
          grantedCapabilities: ext.grantedCapabilities,
        })),
      );
    } catch (err) {
      if (this.generation !== gen) return;
      // If storage fails we still surface the unfiltered patterns —
      // worst case the user sees a "you already have this" duplicate.
      console.warn('[ext-host] filterAgainstInstalled failed; surfacing raw patterns:', err);
    }
    if (this.generation !== gen) return;
    const next: MineEvent = { ...event, patterns: filtered };
    this.latest = next;
    for (const listener of this.listeners) {
      try {
        listener(next);
      } catch (err) {
        console.error('[ext-host] Suggestion listener threw:', err);
      }
    }
  }

  /** Drop every listener and the retained result. */
  clear(): void {
    this.generation += 1;
    this.listeners.clear();
    this.latest = undefined;
  }
}
