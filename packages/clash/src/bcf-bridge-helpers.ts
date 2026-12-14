/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure formatting, geometry framing, sorting, and token helpers for the Clash <-> BCF bridge.
 */

import type {
  BCFTopic,
  BCFHeaderFile,
  ViewerCameraState,
  ViewerBounds,
} from '@ifc-lite/bcf';
import type {
  AABB,
  Clash,
  ClashGroup,
  ClashReviewStatus,
  ClashSeverity,
  Vec3,
} from './types.js';

/** Minimum eye-to-target standoff (m) so the camera is never coincident with the target. */
const STANDOFF_FLOOR = 1e-3;
const CLASH_IDS_PREFIX = 'clash-ids: ';

const SEVERITY_RANK: Record<ClashSeverity, number> = {
  critical: 0,
  major: 1,
  minor: 2,
  info: 3,
};

export const SEVERITY_PRIORITY: Record<ClashSeverity, string> = {
  critical: 'High',
  major: 'Normal',
  minor: 'Low',
  info: 'Low',
};

/** Deterministic sort: severity (critical first), then member count desc, then id. */
export function sortGroups(groups: ClashGroup[]): ClashGroup[] {
  return [...groups].sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    const countDiff = b.members.length - a.members.length;
    if (countDiff !== 0) return countDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** Unique, insertion-ordered list of values. */
export function unique(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

function midpoint(b: AABB): Vec3 {
  return [
    (b.min[0] + b.max[0]) / 2,
    (b.min[1] + b.max[1]) / 2,
    (b.min[2] + b.max[2]) / 2,
  ];
}

function diagonalLength(b: AABB): number {
  const dx = b.max[0] - b.min[0];
  const dy = b.max[1] - b.min[1];
  const dz = b.max[2] - b.min[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function toViewerBounds(b: AABB): ViewerBounds {
  return {
    min: { x: b.min[0], y: b.min[1], z: b.min[2] },
    max: { x: b.max[0], y: b.max[1], z: b.max[2] },
  };
}

/** Frame `bounds` from a fixed oblique direction so the group is fully in view. */
export function cameraForBounds(bounds: AABB, distanceFactor: number): ViewerCameraState {
  const centerPt = midpoint(bounds);
  const radius = 0.5 * diagonalLength(bounds);

  // normalize([1, 0.7, 1])
  const dirLen = Math.sqrt(1 * 1 + 0.7 * 0.7 + 1 * 1);
  const dir: Vec3 = [1 / dirLen, 0.7 / dirLen, 1 / dirLen];

  // Degenerate bounds (single point) -> use a fixed standoff so the camera is
  // never coincident with the target.
  const standoff = Math.max(radius > 0 ? radius * distanceFactor : distanceFactor, STANDOFF_FLOOR);

  const position: Vec3 = [
    centerPt[0] + dir[0] * standoff,
    centerPt[1] + dir[1] * standoff,
    centerPt[2] + dir[2] * standoff,
  ];

  return {
    position: { x: position[0], y: position[1], z: position[2] },
    target: { x: centerPt[0], y: centerPt[1], z: centerPt[2] },
    up: { x: 0, y: 1, z: 0 },
    fov: 0.9,
  };
}

/** Count members by a string-valued key. */
function tally(members: Clash[], pick: (c: Clash) => string): Record<string, number> {
  const out: Record<string, number> = Object.create(null);
  for (const m of members) {
    const k = pick(m);
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

function formatCounts(counts: Record<string, number>): string {
  const keys = Object.keys(counts).sort();
  return keys.map((k) => `${k}: ${counts[k]}`).join(', ');
}

/** A readable, human-facing summary plus the machine-readable clash-ids line. */
export function buildDescription(
  group: ClashGroup,
  maxMembers: number,
  reviewStatusOf?: (clash: Clash) => ClashReviewStatus,
): string {
  const lines: string[] = [];
  lines.push(`Clash group "${group.title}" with ${group.members.length} member(s).`);
  if (group.discipline) lines.push(`Discipline: ${group.discipline}`);
  if (group.storey) lines.push(`Storey: ${group.storey}`);
  lines.push(`Severity: ${group.severity}`);

  lines.push(`By status: ${formatCounts(tally(group.members, (c) => c.status))}`);
  lines.push(`By severity: ${formatCounts(tally(group.members, (c) => c.severity))}`);
  // Preserve the review breakdown here: the max-interop TopicStatus collapses
  // resolved+accepted to Closed, so this line keeps the finer split visible.
  if (reviewStatusOf) {
    lines.push(`By review: ${formatCounts(tally(group.members, reviewStatusOf))}`);
  }

  const typePairs = tally(group.members, (c) => {
    const ta = c.a.tag;
    const tb = c.b.tag;
    return ta < tb ? `${ta} x ${tb}` : `${tb} x ${ta}`;
  });
  lines.push(`Type pairs: ${formatCounts(typePairs)}`);

  lines.push('');
  lines.push('Members:');
  const shown = group.members.slice(0, maxMembers);
  for (const m of shown) {
    const nameA = m.a.name ? ` (${m.a.name})` : '';
    const nameB = m.b.name ? ` (${m.b.name})` : '';
    lines.push(
      `- [${m.rule}/${m.status}] ${m.a.tag}${nameA} ${m.a.key} <-> ${m.b.tag}${nameB} ${m.b.key} | gap ${m.distance.toFixed(4)}`,
    );
  }
  const remaining = group.members.length - shown.length;
  if (remaining > 0) {
    lines.push(`...and ${remaining} more`);
  }

  lines.push('');
  // Machine-readable, uncapped: every member id so the round-trip recovers all.
  // Ids are percent-encoded so commas inside a model name / rule id cannot break
  // the comma-delimited list (clash ids are otherwise free-form strings).
  lines.push(`${CLASH_IDS_PREFIX}${group.members.map((m) => encodeURIComponent(m.id)).join(',')}`);

  return lines.join('\n');
}

/**
 * Derive the BCF `<Header>` source files for a clash group: one entry per
 * distinct source model its members reference (#1591 federation provenance).
 *
 * A clash is cross-model by nature, so a group typically touches two models.
 * `ClashElementRef.model` is a MODEL ID (the viewer uses opaque UUIDs), not a
 * file name, so callers pass `modelNameOf` to resolve it to the display file
 * name; it falls back to the id when unresolved. The clash package cannot see
 * the IfcProject GlobalId, so `ifcProject` is left empty (acceptable per the
 * BCF schema). `filename`/`reference` carry the resolved name.
 */
export function headerFilesForGroup(
  group: ClashGroup,
  date: string | undefined,
  modelNameOf?: (model: string) => string,
): BCFHeaderFile[] {
  const ids = unique(
    group.members.flatMap((m) => [m.a.model, m.b.model]).filter((n): n is string => Boolean(n)),
  );
  return ids.map((id) => {
    const filename = modelNameOf?.(id) ?? id;
    return { isExternal: true, filename, date, reference: filename };
  });
}

/** decodeURIComponent that tolerates malformed input (keeps the raw token). */
function safeDecode(token: string): string {
  try {
    return decodeURIComponent(token);
  } catch (err) {
    console.warn('[clash/bcf] malformed clash-id token; keeping it raw', token, err);
    return token;
  }
}

/** Pull the comma-separated ids out of a topic's `clash-ids:` line. */
export function extractClashIds(topic: BCFTopic): string[] {
  const description = topic.description;
  if (!description) return [];
  for (const line of description.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith(CLASH_IDS_PREFIX.trim())) {
      const payload = trimmed.slice(CLASH_IDS_PREFIX.trim().length).trim();
      if (payload.length === 0) return [];
      return payload
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .map((s) => safeDecode(s));
    }
  }
  return [];
}
