/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ToolErrorCode, ToolExecutionError } from '@ifc-lite/mcp/browser';
import {
  addCommentToTopic,
  addTopicToProject,
  addViewpointToTopic,
  createBCFComment,
  createBCFProject,
  createBCFTopic,
  updateTopicStatus,
  writeBCF,
  type BCFProject,
  type BCFTopic,
} from '@ifc-lite/bcf';
import { formatBytes } from '@/lib/agent-tools/refs';
import { playgroundFiles } from './playground-files';
import { playgroundAuthor } from './playground-tool-host';
import {
  coerceFilename,
  cryptoRandomUuid,
  type ToolDispatchResult,
  type ToolImpl,
} from './playground-dispatch-types';

let bcfProject: BCFProject | null = null;
function getBcfProject(): BCFProject {
  if (!bcfProject) bcfProject = createBCFProject({ name: 'ifc-lite-playground', version: '2.1' });
  return bcfProject;
}

let stagedBcfFileId: string | null = null;
async function autoStageBcfDownload(): Promise<NonNullable<ToolDispatchResult['download']> | null> {
  const project = getBcfProject();
  if (project.topics.size === 0) return null;
  const blob = await writeBCF(project);
  if (stagedBcfFileId) playgroundFiles.remove(stagedBcfFileId);
  const filename = coerceFilename(undefined, 'bcf', 'topics');
  const file = playgroundFiles.add({
    filename,
    mimeType: 'application/zip',
    size: blob.size,
    blob,
    source: 'bcf (auto-staged)',
    description: `${project.topics.size} topic(s) · auto-updates as you edit`,
  });
  stagedBcfFileId = file.id;
  playgroundFiles.pin(file.id);
  return {
    fileId: file.id,
    filename,
    mimeType: 'application/zip',
    size: blob.size,
    label: 'Get .bcf',
  };
}

export const bcfTools: Record<string, ToolImpl> = {
  async bcf_topic_list(_m, args) {
    const project = getBcfProject();
    const filter = typeof args.status === 'string' ? args.status : undefined;
    const topics: BCFTopic[] = Array.from(project.topics.values()).filter((t) => !filter || t.topicStatus === filter);
    return {
      text: `${topics.length} topic(s).${topics.length === 0 ? '' : '\n' + topics.map((t) => `• ${t.guid} · ${t.topicStatus} · ${t.title}`).join('\n')}`,
      structured: {
        count: topics.length,
        topics: topics.map((t) => ({
          guid: t.guid,
          title: t.title,
          status: t.topicStatus,
          type: t.topicType,
          priority: t.priority,
          comments: t.comments.length,
        })),
      },
    };
  },

  async bcf_topic_create(_m, args) {
    const title = String(args.title ?? '').trim();
    if (!title) throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'title is required.' });
    const project = getBcfProject();
    const topic = createBCFTopic({
      title,
      description: typeof args.description === 'string' ? args.description : undefined,
      author: playgroundAuthor(args.author),
      topicType: typeof args.type === 'string' ? args.type : 'Issue',
      topicStatus: typeof args.status === 'string' ? args.status : 'Open',
      priority: typeof args.priority === 'string' ? args.priority : undefined,
      assignedTo: typeof args.assigned_to === 'string' ? args.assigned_to : undefined,
      labels: Array.isArray(args.labels) ? (args.labels as string[]) : undefined,
    });
    addTopicToProject(project, topic);
    const download = await autoStageBcfDownload();
    return {
      text: `Created topic '${topic.title}' · guid=${topic.guid}`,
      structured: { guid: topic.guid, title: topic.title },
      ...(download ? { download } : {}),
    };
  },

  async bcf_topic_update(_m, args) {
    const project = getBcfProject();
    const guid = String(args.guid ?? '');
    const topic = project.topics.get(guid);
    if (!topic) throw new ToolExecutionError({ code: ToolErrorCode.ENTITY_NOT_FOUND, message: `Topic ${guid} not found.` });
    const author = playgroundAuthor(args.modified_by);
    if (typeof args.status === 'string') updateTopicStatus(topic, args.status, author);
    if (typeof args.priority === 'string') topic.priority = args.priority;
    if (typeof args.comment === 'string') {
      addCommentToTopic(topic, createBCFComment({ author, comment: args.comment }));
    }
    const download = await autoStageBcfDownload();
    return {
      text: `Topic ${guid} updated.`,
      structured: { guid, status: topic.topicStatus },
      ...(download ? { download } : {}),
    };
  },

  async bcf_topic_close(_m, args) {
    const project = getBcfProject();
    const guid = String(args.guid ?? '');
    const topic = project.topics.get(guid);
    if (!topic) throw new ToolExecutionError({ code: ToolErrorCode.ENTITY_NOT_FOUND, message: `Topic ${guid} not found.` });
    updateTopicStatus(topic, 'Closed', playgroundAuthor(args.modified_by));
    const download = await autoStageBcfDownload();
    return {
      text: `Closed ${guid}.`,
      structured: { guid },
      ...(download ? { download } : {}),
    };
  },

  async bcf_viewpoint_create(_m, args) {
    const project = getBcfProject();
    const guid = String(args.guid ?? '');
    const topic = project.topics.get(guid);
    if (!topic) throw new ToolExecutionError({ code: ToolErrorCode.ENTITY_NOT_FOUND, message: `Topic ${guid} not found.` });
    const selection = (args.selection_global_ids as string[] | undefined) ?? [];
    const viewpoint: Parameters<typeof addViewpointToTopic>[1] = {
      guid: cryptoRandomUuid(),
      components: { selection: selection.map((g) => ({ ifcGuid: g, originatingSystem: 'ifc-lite-playground' })) },
    };
    addViewpointToTopic(topic, viewpoint);
    const download = await autoStageBcfDownload();
    return {
      text: `Viewpoint added (${selection.length} entity selection).`,
      structured: { viewpointGuid: viewpoint.guid, selection: selection.length },
      ...(download ? { download } : {}),
    };
  },

  async bcf_export(_m, args) {
    const project = getBcfProject();
    const filename = coerceFilename(args.file_path as string | undefined, 'bcf', 'topics');
    const blob = await writeBCF(project);
    const file = playgroundFiles.add({
      filename,
      mimeType: 'application/zip',
      size: blob.size,
      blob,
      source: 'bcf_export',
      description: `${project.topics.size} topic(s)`,
    });
    return {
      text: `Bundled ${filename} (${formatBytes(blob.size)}, ${project.topics.size} topic(s)).`,
      structured: { fileId: file.id, filename, bytes: blob.size, topics: project.topics.size },
      download: { fileId: file.id, filename, mimeType: 'application/zip', size: blob.size, label: 'Get .bcf' },
    };
  },
};
