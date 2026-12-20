/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Clash <-> BCF bridge.
 *
 * Turns grouped clash results into a BCF 2.1 project (one topic per clash
 * group, with a framing viewpoint, selection and coloring) and reads such a
 * project back into a map of clash-id -> { topicGuid, status } for status
 * round-tripping. Topic GUIDs are a deterministic function of the group id, so
 * topic identity is stable across re-exports (timestamps and viewpoint guids
 * come from @ifc-lite/bcf and are not deterministic, so the archive bytes are
 * not identical — but the clash<->topic anchoring is).
 *
 * Transparency is a first-class concern: when the group count exceeds the cap,
 * we never silently drop the overflow. We emit the top topics and one extra
 * marker topic that records exactly how many groups were not exported.
 */

import {
  createBCFProject,
  createBCFTopic,
  createViewpoint,
  addViewpointToTopic,
  addTopicToProject,
  toARGBColor,
  translateViewpoint,
  type BCFProject,
} from '@ifc-lite/bcf';
import type {
  Clash,
  ClashGroup,
  ClashResult,
  ClashReviewStatus,
} from './types.js';
import { uuidFromSeed } from './deterministic-uuid.js';
import { aggregateReviewStatus, reviewStatusToBcfTopicStatus } from './review.js';
import {
  SEVERITY_PRIORITY,
  sortGroups,
  unique,
  toViewerBounds,
  cameraForBounds,
  buildDescription,
  headerFilesForGroup,
  extractClashIds,
} from './bcf-bridge-helpers.js';

export interface ClashBcfOptions {
  author: string;
  /**
   * Fallback topic status for topics whose members have no review status (and
   * for the overflow marker). Ignored per-topic when `reviewStatusOf` resolves a
   * status from the members. Defaults to `Open`.
   */
  status?: string;
  /**
   * Resolve a clash's REVIEW status (#1468). When provided, each topic's status
   * is the least-resolved status among its members, mapped to a BCF TopicStatus
   * (`open` -> Open, `resolved`/`accepted` -> Closed). Omit to keep the flat
   * `status` for every topic (the pre-review behaviour).
   */
  reviewStatusOf?: (clash: Clash) => ClashReviewStatus;
  /**
   * Resolve a `ClashElementRef.model` id to its display file name for the BCF
   * `<Header>` source files (#1591). The viewer's model ids are opaque UUIDs,
   * so without this the Header would record UUIDs instead of file names. Omit
   * when the ids are already human-readable (e.g. the CLI uses file paths).
   */
  modelNameOf?: (model: string) => string;
  projectName?: string;
  maxTopics?: number;
  maxMembersPerTopic?: number;
  cameraDistanceFactor?: number;
  snapshotProvider?: (group: ClashGroup) => Promise<Uint8Array | undefined>;
  /** Clash-bounds (render) frame -> IFC world, Z-up metres: `renderFrameWorldOffset(coordinateInfo)` from `@ifc-lite/geometry/world-frame` (#4806, #4879). */
  worldOffset?: { x: number; y: number; z: number };
}

const DEFAULT_MAX_TOPICS = 1000;
const DEFAULT_MAX_MEMBERS = 50;
const DEFAULT_CAMERA_DISTANCE_FACTOR = 2.5;

/** Build the topic + framing viewpoint for one group. */
async function buildTopicForGroup(
  project: BCFProject,
  group: ClashGroup,
  opts: ClashBcfOptions,
  maxMembers: number,
  cameraDistanceFactor: number,
): Promise<void> {
  const description = buildDescription(group, maxMembers, opts.reviewStatusOf);
  const priority = SEVERITY_PRIORITY[group.severity];
  const labels = [group.discipline, 'Clash'].filter((l): l is string => Boolean(l));

  // Topic status follows the members' review status when a resolver is given
  // (least-resolved wins); otherwise the flat `opts.status`. (#1468)
  const topicStatus = opts.reviewStatusOf
    ? reviewStatusToBcfTopicStatus(aggregateReviewStatus(group.members.map(opts.reviewStatusOf)))
    : opts.status ?? 'Open';

  const topic = createBCFTopic({
    title: group.title,
    description,
    author: opts.author,
    topicType: 'Clash',
    topicStatus,
    priority,
    labels,
  });
  // Deterministic guid: stable function of the group id (input-only).
  topic.guid = uuidFromSeed(group.id);
  // Record the source model(s) this clash spans so the topic round-trips its
  // provenance across a federation.
  const header = headerFilesForGroup(group, topic.creationDate, opts.modelNameOf);
  if (header.length > 0) topic.header = header;

  const selectedGuids = unique(group.members.flatMap((m) => [m.a.key, m.b.key]));
  const coloredGuids = [
    { color: toARGBColor(255, 51, 51), guids: unique(group.members.map((m) => m.a.key)) },
    { color: toARGBColor(255, 165, 0), guids: unique(group.members.map((m) => m.b.key)) },
  ];

  const camera = cameraForBounds(group.bounds, cameraDistanceFactor);
  const bounds = toViewerBounds(group.bounds);
  const snapshotData = opts.snapshotProvider ? await opts.snapshotProvider(group) : undefined;

  const localViewpoint = createViewpoint({ camera, bounds, selectedGuids, coloredGuids, snapshotData });
  const viewpoint = opts.worldOffset ? translateViewpoint(localViewpoint, opts.worldOffset) : localViewpoint;

  addViewpointToTopic(topic, viewpoint);
  addTopicToProject(project, topic);
}

/**
 * Build a BCF 2.1 project from a clash result and its precomputed groups.
 *
 * Groups are sorted (critical first, then larger groups), capped at
 * `maxTopics`, and any overflow is recorded in one transparency topic.
 */
export async function createBCFFromClashResult(
  result: ClashResult,
  groups: ClashGroup[],
  opts: ClashBcfOptions,
): Promise<BCFProject> {
  // `result` carries run-level settings; reference it so the summary in the
  // overflow topic can quote the real total even when groups are partial.
  const totalClashes = result.summary.total;

  const project = createBCFProject({
    name: opts.projectName ?? 'Clash report',
    version: '2.1',
  });

  const maxTopics = opts.maxTopics ?? DEFAULT_MAX_TOPICS;
  const maxMembers = opts.maxMembersPerTopic ?? DEFAULT_MAX_MEMBERS;
  const cameraDistanceFactor = opts.cameraDistanceFactor ?? DEFAULT_CAMERA_DISTANCE_FACTOR;

  const sorted = sortGroups(groups);
  const exported = sorted.slice(0, maxTopics);
  const droppedCount = sorted.length - exported.length;

  for (const group of exported) {
    await buildTopicForGroup(project, group, opts, maxMembers, cameraDistanceFactor);
  }

  if (droppedCount > 0) {
    // Transparency: never silently drop. One marker topic records the overflow.
    const overflowTitle = `... ${droppedCount} more clash groups not exported`;
    const overflowDescription = [
      `${droppedCount} clash group(s) exceeded the maxTopics cap of ${maxTopics} and were not exported.`,
      `Total clash groups: ${sorted.length}. Exported: ${exported.length}.`,
      `Total clashes in result: ${totalClashes}.`,
      'Increase maxTopics to export the remaining groups.',
    ].join('\n');

    const overflowTopic = createBCFTopic({
      title: overflowTitle,
      description: overflowDescription,
      author: opts.author,
      topicType: 'Clash',
      topicStatus: opts.status ?? 'Open',
      priority: 'Low',
      labels: ['Clash'],
    });
    // Stable guid for the overflow marker too, keyed off the project name and
    // count so a re-run with the same overflow is idempotent.
    overflowTopic.guid = uuidFromSeed(
      `overflow:${opts.projectName ?? 'Clash report'}:${maxTopics}:${droppedCount}`,
    );
    addTopicToProject(project, overflowTopic);
  }

  return project;
}

/**
 * Read a BCF project back into a map of clash-id -> [{ topicGuid, status }, ...].
 *
 * Parses the machine-readable `clash-ids:` line that `createBCFFromClashResult`
 * embeds in each topic description. Topics without that line (e.g. the overflow
 * marker, or unrelated topics) are skipped.
 *
 * A clash id can legitimately appear in more than one topic: element-mode
 * grouping (see `groupClashes(result, { by: 'element' })`) emits one group per
 * participating element, so a clash between two elements lands in two topics.
 * We therefore accumulate one entry per topic the id appears in rather than
 * overwriting, so no topic mapping is silently lost.
 */
export function mapBcfToClashes(
  project: BCFProject,
): Map<string, Array<{ topicGuid: string; status: string }>> {
  const map = new Map<string, Array<{ topicGuid: string; status: string }>>();

  for (const topic of project.topics.values()) {
    const ids = extractClashIds(topic);
    if (ids.length === 0) continue;
    const status = topic.topicStatus ?? 'Open';
    for (const id of ids) {
      const entry = { topicGuid: topic.guid, status };
      const existing = map.get(id);
      if (existing) {
        existing.push(entry);
      } else {
        map.set(id, [entry]);
      }
    }
  }

  return map;
}
