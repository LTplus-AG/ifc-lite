/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CommandPalette search — fuzzy scoring, ranking, and "recent commands"
 * persistence. Split out of `CommandPalette.tsx`: these are pure functions
 * (no React, no store) that the palette component composes.
 */

import type { TranslationKey, TranslationParameters } from '@/i18n';
import type { KeyCommandId } from '@/lib/commands/keyboard-commands';
import { safeStorageGetJson, safeStorageSet } from '@/utils/safeStorage';

export type Category =
  | 'Recent'
  | 'File'
  | 'View'
  | 'Tools'
  | 'Visibility'
  | 'Panels'
  | 'Export'
  | 'Automation'
  | 'Preferences'
  | 'Extensions'
  | 'Learn';

/** Category header text, browse mode (#4918 slice 3). Exhaustive by type: a
 *  new `Category` value doesn't compile until it has a translation key. */
export const CATEGORY_LABEL_KEY: Record<Category, TranslationKey> = {
  Recent: 'commandPalette.category.recent',
  File: 'commandPalette.category.file',
  View: 'commandPalette.category.view',
  Tools: 'commandPalette.category.tools',
  Visibility: 'commandPalette.category.visibility',
  Panels: 'commandPalette.category.panels',
  Export: 'commandPalette.category.export',
  Automation: 'commandPalette.category.automation',
  Preferences: 'commandPalette.category.preferences',
  Extensions: 'commandPalette.category.extensions',
  Learn: 'commandPalette.category.learn',
};

interface CommandBase {
  id: string;
  /**
   * English text used ONLY for search ranking (`rankCommand` below) — never
   * rendered. Commands with a `labelKey` are DISPLAYED via `t(labelKey, …)`
   * instead (#4918 slice 3); this stays because search matches by the
   * literal typed query, independent of the active locale.
   */
  label: string;
  /** When set, the row's display text — `t(labelKey, labelKeyParams)`. Data
   *  rows built from runtime content (recent files, tour titles, extension
   *  contributions, script templates) have none and render `label` as-is. */
  keywords: string;           // extra search tokens (no UI display)
  /** Comma-separated words people type for this command, in the active language
   *  (`i18n/catalogues/command-words.en.ts`). A whole one counts as much as a name. */
  words?: string;
  category: Exclude<Category, 'Recent'>;
  icon: React.ElementType;
  /** Keyboard command whose keys the row shows (`lib/commands`). */
  shortcut?: KeyCommandId;
  detail?: string;            // subtle secondary text (e.g. file size)
  /** Translated counterpart of `detail` — e.g. a tour's "{minutes} min". */
  detailKey?: TranslationKey;
  detailKeyParams?: TranslationParameters;
  availability?: import('./palette-availability').PaletteAvailability;
  /** Reads current prerequisites again at activation, including deferred frames. */
  checkAvailability?: () => import('./palette-availability').PaletteAvailability;
  stateKey?: TranslationKey;
  action: () => void;
  /**
   * Run the action synchronously in the click handler instead of deferring to the
   * next animation frame — needed for a file dialog: Chrome only honours
   * `input.click()` / `showOpenFilePicker()` while transient user activation is
   * live, which a `requestAnimationFrame` hop would discard.
   */
  immediate?: boolean;
}

/**
 * A static command has a registry id/name; runtime content declares its owner.
 * A registered row renders only its registry label (`RegisteredPaletteOption`),
 * while projected detail, toggle state and availability remain palette-owned.
 */
export type Command = CommandBase & (
  | { registryOwned: true; labelKey: TranslationKey; runtimeSource?: never;
      labelKeyParams?: never }
  | { registryOwned?: never; runtimeSource: 'recent-file' | 'script-template' | 'tour' | 'extension-command' | 'extension-export' | 'extension-widget';
      labelKey?: TranslationKey; labelKeyParams?: TranslationParameters }
);

export interface FlatItem {
  cmd: Command;
  flatIdx: number;
}

// ── Constants ──────────────────────────────────────────────────────────

export const RECENT_KEY = 'ifc-lite:cmd-palette:recent';
export const MAX_RECENT = 5;
const CATEGORY_POSITION = {
  Recent: 0,
  File: 1,
  View: 2,
  Tools: 3,
  Visibility: 4,
  Panels: 5,
  Export: 6,
  Automation: 7,
  Preferences: 8,
  Extensions: 9,
  Learn: 10,
} satisfies Record<Category, number>;

/** Every category must have a browse position, including extension rows. */
export const CATEGORY_ORDER = (Object.keys(CATEGORY_POSITION) as Category[])
  .sort((a, b) => CATEGORY_POSITION[a] - CATEGORY_POSITION[b]);

// Contextual actions belong in browse only while they can act. Search keeps the full catalogue.
const ACTIVE_ONLY_BROWSE_IDS = new Set([
  'file:cancel-load', 'file:retry-load', 'file:dismiss-load-error', 'vis:reset-filters',
]);

/** Group browse rows, including extension and Learn commands, in one place. */
export function browseCommands(commands: readonly Command[], recentIds: readonly string[]) {
  const browseRows = commands.filter(command =>
    !ACTIVE_ONLY_BROWSE_IDS.has(command.id) || command.availability?.status === 'available');
  const grouped: { category: Category; items: FlatItem[] }[] = [];
  const flatItems: FlatItem[] = [];
  const addGroup = (category: Category, rows: readonly Command[]) => {
    if (rows.length === 0) return;
    const items = rows.map((cmd) => {
      const item = { cmd, flatIdx: flatItems.length };
      flatItems.push(item);
      return item;
    });
    grouped.push({ category, items });
  };

  addGroup('Recent', recentIds
    .map((id) => browseRows.find((command) => command.id === id))
    .filter((command): command is Command => command !== undefined).slice(0, MAX_RECENT));
  for (const category of CATEGORY_ORDER) {
    if (category !== 'Recent') addGroup(category, browseRows.filter((command) => command.category === category));
  }
  return { grouped, flatItems };
}

// ── Search scoring ─────────────────────────────────────────────────────

/** Lower case without accents: "wand" finds "Wände", "eclate" finds "Éclaté". */
const fold = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** Semantic tiers leave recency to break ties, never to outrank a better match. */
export function score(query: string, text: string): number {
  const q = fold(query.trim());
  const t = fold(text);
  if (!q) return 0;
  if (t === q) return 800;
  if (t.startsWith(q)) return 700;
  const words = t.split(/[\s_:,\u002F-]+/).filter(Boolean);
  if (words.some(word => word.startsWith(q))) return 600;

  // Ordered word initials: "cs" finds "Color Spaces".
  let qi = 0;
  for (const word of words) {
    if (word[0] === q[qi]) qi++;
    if (qi === q.length) return 500;
  }
  if (t.includes(q)) return 400;

  // Tight subsequence fallback, below every direct metadata match.
  let lastIdx = -1, totalGap = 0;
  qi = 0;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) {
      if (lastIdx >= 0) totalGap += i - lastIdx - 1;
      lastIdx = i;
      qi++;
    }
  }
  if (qi < q.length) return 0;
  const avgGap = q.length > 1 ? totalGap / (q.length - 1) : 0;
  return avgGap > 5 ? 0 : Math.max(1, 25 - Math.round(avgGap * 3));
}

const wordsOf = (text: string) => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** A whole phrase from the command's own word list beats every label but a leading one; part of one beats metadata. */
function scoreWords(query: string, words: string | undefined): number {
  const q = fold(query.trim());
  if (!words || !q) return 0;
  const phrases = fold(words).split(',').map(phrase => phrase.trim());
  if (phrases.includes(q)) return 650;
  if (q.length < 3) return 0;
  return phrases.some(phrase => phrase.startsWith(q) || wordsOf(phrase).some(word => word.startsWith(q))) ? 450 : 0;
}

/** "overlaps" knows "overlap", "Raumfläche" knows "Fläche": inflected and compound words share a long start or end. */
function sameWord(asked: string, known: string): boolean {
  if (known.startsWith(asked)) return true;
  if (known.length >= 5 && (asked.startsWith(known) || asked.endsWith(known))) return true;
  let same = 0;
  while (same < asked.length && asked[same] === known[same]) same++;
  return same >= 5 && same >= Math.max(asked.length, known.length) - 2;
}

/**
 * Ranks for a query by its single words, in any order ("cut through building"),
 * below every direct match. A word few commands know says more than "model" or
 * "save"; a command needs half of what the query says.
 */
function rankByWords(query: string, texts: readonly string[]): number[] {
  const asked = [...new Set(wordsOf(query))].filter(word => word.length >= 3);
  const found = texts.map(text => {
    const known = wordsOf(text);
    return asked.map(word => known.some(other => sameWord(word, other)));
  });
  const weights = asked.map((_, index) => {
    const commands = found.filter(hits => hits[index]).length;
    return commands > 0 ? 1 / Math.sqrt(commands) : 0;
  });
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return found.map(hits => {
    const share = total > 0 ? weights.reduce((sum, weight, index) => sum + (hits[index] ? weight : 0), 0) / total : 0;
    return share >= 0.5 ? 200 + Math.round(90 * share) : 0;
  });
}

/** Localized and English labels share tiers. Metadata cannot outrank a label. */
export function rankCommand(cmd: Command, query: string, displayLabel?: string, displayCategory?: string): number {
  const label = Math.max(score(query, cmd.label), score(query, displayLabel ?? ''));
  const keywords = score(query, cmd.keywords);
  const category = Math.max(score(query, cmd.category), score(query, displayCategory ?? ''));
  // A typo in the visible name must beat the same typo in hidden metadata
  // ("secton" → Section, ahead of Down's "section" keyword, #8947).
  return Math.max(label >= 400 ? label : label > 0 ? 100 + label : 0,
    keywords >= 400 ? 300 : keywords > 0 ? 50 + keywords : 0,
    category >= 400 ? 200 : category,
    scoreWords(query, cmd.words));
}

interface RankedCommand { cmd: Command; index: number; rank: number }

function rankAll(
  commands: readonly Command[], query: string,
  displayLabel: (command: Command) => string, displayCategory: (command: Command) => string,
): RankedCommand[] {
  const byWords = rankByWords(query, commands.map(cmd => `${cmd.label} ${displayLabel(cmd)} ${cmd.words ?? ''} ${cmd.keywords}`));
  return commands.map((cmd, index) => ({
    cmd, index, rank: Math.max(rankCommand(cmd, query, displayLabel(cmd), displayCategory(cmd)), byWords[index]),
  }));
}

/** Equal matches use most-recent usage, then the original registry order. */
export function searchCommands(
  commands: readonly Command[], query: string, recentIds: readonly string[],
  displayLabel: (command: Command) => string = command => command.label,
  displayCategory: (command: Command) => string = command => command.category,
): Command[] {
  const recent = new Map(recentIds.map((id, index) => [id, index]));
  const ranked = rankAll(commands, query, displayLabel, displayCategory);
  // Direct label/metadata hits answer the query; loose subsequences only help
  // recover a typo when there are no direct hits (#8946). Category hits start at 200.
  const minimumRank = ranked.some(item => item.rank >= 200) ? 200 : 1;
  return ranked.filter(item => item.rank >= minimumRank).sort((a, b) =>
    b.rank - a.rank
    || (recent.get(a.cmd.id) ?? Infinity) - (recent.get(b.cmd.id) ?? Infinity)
    || a.index - b.index,
  ).map(item => item.cmd);
}

/** The commands a query names outright: no typo guesses and no whole categories. `loose` also takes single words of a longer query. */
export function namedCommands(
  commands: readonly Command[], query: string, loose: boolean, displayLabel: (command: Command) => string,
): Command[] {
  return rankAll(commands, query, displayLabel, () => '').filter(item => item.rank >= (loose ? 201 : 300))
    .sort((a, b) => b.rank - a.rank || a.index - b.index).map(item => item.cmd);
}

// ── Recent usage ───────────────────────────────────────────────────────

export function getRecentIds(): string[] {
  const ids = safeStorageGetJson(RECENT_KEY);
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}
export function recordUsage(id: string) {
  const r = getRecentIds().filter(x => x !== id);
  r.unshift(id);
  safeStorageSet(RECENT_KEY, JSON.stringify(r.slice(0, 30)));
}
