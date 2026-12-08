/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Controlled HTTP peer for publication/recovery tests, not a conformance server. */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { BcfCommentDto, BcfTopicDto, BcfViewpointDto } from '@ifc-lite/bcf-api';

export const LOCAL_BCF_PROJECT = '00000000-0000-4000-8000-000000000001';
export const LOCAL_BCF_TOKEN = 'local-test-token';
export const LOCAL_BCF_USER = 'coordinator@example.test';
const STATUSES = ['Open', 'Resolved'];
const TYPES = ['Issue', 'Clash'];
const PRIORITIES = ['Normal', 'High'];

interface StoredTopic {
  topic: BcfTopicDto;
  comments: BcfCommentDto[];
  viewpoints: BcfViewpointDto[];
}
export interface LocalBcfState {
  topics: Map<string, StoredTopic>;
  writesAllowed: boolean;
  tokenValid: boolean;
  /** Close the connection after the next accepted write is committed. */
  loseNextWriteResponse: boolean;
  /** Drop one actual write request before storing any effect. */
  dropNextWriteBeforeCommit: boolean;
  /** Accepted-write ordinals (1-based) whose responses are dropped after commit. */
  loseResponsesOfWrites: Set<number>;
  acceptedWrites: number;
  receivedWrites: number;
  /** Includes write requests refused by authentication before routing. */
  receivedWriteAttempts: number;
  /** Times the project list was read. */
  projectListReads: number;
}

/** Server-assigned timestamps use the peer's clock, as a real server's do. */
const now = (): string => new Date().toISOString();
function json(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(value));
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
async function body(request: IncomingMessage): Promise<unknown> {
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    bytes += buffer.length;
    if (bytes > 1_000_000) throw new Error('Test request exceeds 1 MB');
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

/** Independent server validation: unsupported fields/vocabulary fail before commit. */
function topicFields(value: unknown, vocabulary: { types: readonly string[]; statuses: readonly string[] }): Record<string, unknown> | undefined {
  if (!record(value) || typeof value.title !== 'string' || !value.title.trim()) return;
  const keys = ['title', 'description', 'topic_type', 'topic_status', 'priority', 'labels', 'assigned_to', 'stage', 'due_date'];
  if (Object.keys(value).some(key => !keys.includes(key))) return;
  for (const [key, values] of [['topic_status', vocabulary.statuses], ['topic_type', vocabulary.types], ['priority', PRIORITIES]] as const) {
    const field = value[key];
    if (field !== undefined && field !== null && (typeof field !== 'string' || !values.includes(field))) return;
  }
  for (const key of keys.filter(key => key !== 'labels')) {
    if (value[key] !== undefined && value[key] !== null && typeof value[key] !== 'string') return;
  }
  if (value.labels !== undefined && value.labels !== null &&
      (!Array.isArray(value.labels) || !value.labels.every(label => typeof label === 'string'))) return;
  return value;
}

/** Server behaviours some real BCF servers have and the BCF API does not describe. */
export interface LocalBcfQuirks {
  /** The project's topic types (default `Issue`, `Clash`). */
  topicTypes?: string[];
  /** The project's topic statuses (default `Open`, `Resolved`). */
  topicStatuses?: string[];
  /** Only these types keep a status; any other type's status is accepted and stored as null, silently. */
  statusOnlyForTypes?: string[];
  /** How a dropped status is stored and served: as null (default) or left out of the topic altogether. */
  droppedStatus?: 'null' | 'omit';
  /** The topic list ignores `$skip` but honours `$orderby=modified_date asc` and `$filter=modified_date ge <date>`. */
  ignoreSkip?: boolean;
  /** Serve at most this many topics per list request, whatever `$top` asks for (a silent server-side cap). */
  maxTop?: number;
  /**
   * BCF API versions served under `/bcf/{version}` (default `['2.1']`), listed at `/bcf/versions` when 2.1 is among them.
   * 3.0 moves `/auth` and `/current-user` to the Foundation API (`/foundation/1.0/...`), names the
   * extensions' users `users`, and gives topics a `server_assigned_id`.
   */
  bcfVersions?: readonly ('2.1' | '3.0')[];
}

/** `$orderby` / `$filter` on `modified_date`, the only list query an `ignoreSkip` server pages by. */
function modifiedDateQuery(all: BcfTopicDto[], url: URL): BcfTopicDto[] {
  const filter = url.searchParams.get('$filter');
  const bound = filter?.match(/^modified_date ge (\S+)$/)?.[1];
  if (filter && !bound) throw new Error(`Unsupported local $filter ${filter}`);
  const after = bound ? all.filter(topic => Date.parse(topic.modified_date ?? '') >= Date.parse(bound)) : all;
  return url.searchParams.get('$orderby') === 'modified_date asc'
    ? [...after].sort((a, b) => Date.parse(a.modified_date ?? '') - Date.parse(b.modified_date ?? '')) : after;
}

export async function startLocalBcfServer(options: LocalBcfQuirks & { port?: number; anonymousReadVisibility?: 'filtered' | 'full'; allowAnonymousWrites?: boolean; token?: string; echoWriteToken?: boolean; afterWriteStatus?: 303 | 409 | 500; guidPrefix?: string; commentResponseTopicGuid?: string; commentResponseViewpointGuid?: string | null; commentResponseReplyToCommentGuid?: string | null } = {}): Promise<{
  baseUrl: string;
  state: LocalBcfState;
  close: () => Promise<void>;
}> {
  const state: LocalBcfState = { topics: new Map(), writesAllowed: true, tokenValid: true,
    dropNextWriteBeforeCommit: false, loseNextWriteResponse: false, loseResponsesOfWrites: new Set(), acceptedWrites: 0, receivedWrites: 0, receivedWriteAttempts: 0, projectListReads: 0 };
  let baseUrl = '';
  const token = options.token ?? LOCAL_BCF_TOKEN;
  if (options.guidPrefix !== undefined && !/^[0-9a-f]{4}$/.test(options.guidPrefix)) {
    throw new Error('Controlled GUID prefix needs four hexadecimal characters');
  }
  const vocabulary = { types: options.topicTypes ?? TYPES, statuses: options.topicStatuses ?? STATUSES };
  const versions: readonly string[] = options.bcfVersions ?? ['2.1'];
  const speaks30 = versions.includes('3.0');
  let topicOrdinal = 0;
  // 2.1 serves /auth and /current-user under its version segment; 3.0 leaves them to the Foundation API.
  const identityRoots = [...(versions.includes('2.1') ? ['/bcf/2.1'] : []), ...(speaks30 ? ['/foundation/1.0'] : [])];
  const authPaths = new Set(identityRoots.map(root => `${root}/auth`));
  const currentUserPaths = new Set(identityRoots.map(root => `${root}/current-user`));
  const kept = (fields: Record<string, unknown>): Record<string, unknown> =>
    options.statusOnlyForTypes && !options.statusOnlyForTypes.includes(String(fields.topic_type))
      ? options.droppedStatus === 'omit' ? (({ topic_status: _dropped, ...kept }) => kept)(fields) : { ...fields, topic_status: null }
      : fields;
  let guidOrdinal = 0;
  const newGuid = () => options.guidPrefix === undefined ? randomUUID()
    : `${options.guidPrefix}0000-0000-4000-8000-${(++guidOrdinal).toString(16).padStart(12, '0')}`;
  const commit = (response: ServerResponse, value: unknown, status = 201): void => {
    state.acceptedWrites += 1;
    if (state.loseNextWriteResponse || state.loseResponsesOfWrites.has(state.acceptedWrites)) {
      state.loseNextWriteResponse = false;
      response.destroy();
    } else {
      // A real response channel may echo credentials while retaining the original effect.
      const echoed = options.echoWriteToken && record(value)
        ? { ...value, [typeof value.comment === 'string' ? 'comment' : 'description']: `Server echoed ${token}` }
        : value;
      // Override only the actual response DTO; independently retained relationships stay intact.
      const outgoing = record(echoed) && typeof echoed.comment === 'string' ? {
        ...echoed,
        ...(options.commentResponseTopicGuid !== undefined ? { topic_guid: options.commentResponseTopicGuid } : {}),
        ...(options.commentResponseViewpointGuid !== undefined ? { viewpoint_guid: options.commentResponseViewpointGuid } : {}),
        ...(options.commentResponseReplyToCommentGuid !== undefined ? { reply_to_comment_guid: options.commentResponseReplyToCommentGuid } : {}),
      } : echoed;
      if (options.afterWriteStatus === 303) response.setHeader('location', 'https://redirect.invalid/');
      json(response, options.afterWriteStatus && options.afterWriteStatus >= 400
        ? { message: options.echoWriteToken ? `Server echoed ${token}` : 'Retained write response failed' }
        : outgoing, options.afterWriteStatus ?? status);
    }
  };
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', baseUrl);
    const method = request.method ?? 'GET';
    if ((method === 'POST' || method === 'PUT') && url.pathname.includes('/topics')) state.receivedWriteAttempts += 1;
    if (method === 'OPTIONS') { response.writeHead(204); response.end(); return; }
    if (authPaths.has(url.pathname)) {
      json(response, { oauth2_auth_url: `${baseUrl}/oauth/authorize`, oauth2_token_url: `${baseUrl}/oauth/token` }); return;
    }
    // `/bcf/versions` is 2.1's (BCF API 2.1 §3.1); a 3.0-only server lists itself in /foundation/versions alone.
    if (url.pathname === '/bcf/versions' && versions.includes('2.1')) {
      json(response, { versions: versions.map(version_id => ({ version_id })) }); return;
    }
    if (speaks30 && url.pathname === '/foundation/versions') {
      json(response, { versions: [{ api_id: 'foundation', version_id: '1.0' }, ...versions.map(version_id => ({ api_id: 'bcf', version_id }))] }); return;
    }
    const anonymous = request.headers.authorization === undefined;
    if (anonymous && method === 'GET' && options.anonymousReadVisibility === 'filtered'
      && /^\/bcf\/[^/]+\/projects\/[^/]+\/topics(?:\/[^/]+\/comments)?$/.test(url.pathname)) {
      json(response, []); return;
    }
    const anonymousAllowed = anonymous && (method === 'GET' && options.anonymousReadVisibility === 'full'
      || options.allowAnonymousWrites && method === 'POST');
    if (!anonymousAllowed && (!state.tokenValid || request.headers.authorization !== `Bearer ${token}`)) {
      json(response, { message: options.echoWriteToken ? `Server echoed ${token}` : 'Local test token rejected' }, 401); return;
    }
    if (currentUserPaths.has(url.pathname)) {
      json(response, { id: LOCAL_BCF_USER, name: 'Local coordinator' }); return;
    }
    const project = { project_id: LOCAL_BCF_PROJECT, name: 'Local coordination',
      authorization: { project_actions: state.writesAllowed ? ['createTopic'] : [] } };
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] !== 'bcf' || !versions.includes(parts[1]) || parts[2] !== 'projects') {
      json(response, { message: 'Unknown route' }, 404); return;
    }
    if (parts.length === 3) { state.projectListReads += 1; json(response, [project]); return; }
    if (parts[3] !== LOCAL_BCF_PROJECT) { json(response, { message: 'Unknown project or route' }, 404); return; }
    if (parts.length === 4) { json(response, project); return; }
    if (parts[4] === 'extensions') {
      json(response, { topic_type: vocabulary.types, topic_status: vocabulary.statuses, priority: PRIORITIES,
        [parts[1] === '3.0' ? 'users' : 'user_id_type']: [LOCAL_BCF_USER], project_actions: project.authorization.project_actions }); return;
    }
    if (parts[4] !== 'topics') { json(response, { message: 'Unknown route' }, 404); return; }
    const write = method === 'POST' || method === 'PUT';
    if (write) {
      state.receivedWrites += 1;
      if (state.dropNextWriteBeforeCommit) {
        state.dropNextWriteBeforeCommit = false;
        response.destroy(); return;
      }
      if (!state.writesAllowed) { json(response, { message: 'Project write permission revoked' }, 403); return; }
    }
    if (parts.length === 5) {
      if (method === 'GET') {
        const listed = [...state.topics.values()].map(item => item.topic);
        const all = options.ignoreSkip ? modifiedDateQuery(listed, url) : listed;
        const skip = options.ignoreSkip ? 0 : Number(url.searchParams.get('$skip') ?? 0);
        const top = Math.min(Number(url.searchParams.get('$top') ?? all.length), options.maxTop ?? Infinity);
        json(response, all.slice(skip, skip + top)); return;
      }
      if (method === 'POST') {
        const fields = topicFields(await body(request), vocabulary);
        if (!fields) { json(response, { message: 'Invalid topic fields or project vocabulary' }, 400); return; }
        const topic: BcfTopicDto = { ...kept(fields), guid: newGuid(), title: String(fields.title),
          ...(speaks30 ? { server_assigned_id: `ISSUE-${String(++topicOrdinal).padStart(5, '0')}` } : {}),
          creation_date: now(), creation_author: LOCAL_BCF_USER, modified_date: now(),
          authorization: { topic_actions: ['update', 'createComment', 'createViewpoint'] } };
        state.topics.set(topic.guid, { topic, comments: [], viewpoints: [] });
        commit(response, topic); return;
      }
    }
    const stored = state.topics.get(parts[5]);
    if (!stored) { json(response, { message: 'Unknown topic' }, 404); return; }
    if (parts.length === 6) {
      if (method === 'GET') { json(response, stored.topic); return; }
      if (method === 'PUT') {
        const fields = topicFields(await body(request), vocabulary);
        if (!fields) { json(response, { message: 'Invalid topic fields or project vocabulary' }, 400); return; }
        stored.topic = { ...stored.topic, ...kept(fields), modified_author: LOCAL_BCF_USER, modified_date: now() };
        commit(response, stored.topic, 200); return;
      }
    }
    if (parts[6] === 'comments' && parts.length === 7) {
      if (method === 'GET') { json(response, stored.comments); return; }
      if (method === 'POST') {
        const value = await body(request);
        if (!record(value) || typeof value.comment !== 'string' || !value.comment.trim()) {
          json(response, { message: 'Comment text required' }, 400); return;
        }
        const comment: BcfCommentDto = { guid: newGuid(), comment: value.comment, date: now(),
          author: LOCAL_BCF_USER, topic_guid: stored.topic.guid,
          viewpoint_guid: typeof value.viewpoint_guid === 'string' ? value.viewpoint_guid : undefined };
        stored.comments.push(comment); commit(response, comment); return;
      }
    }
    if (parts[6] === 'viewpoints') {
      if (parts.length === 7) {
        if (method === 'GET') { json(response, stored.viewpoints); return; }
        if (method === 'POST') {
          const value = await body(request);
          if (!record(value) || typeof value.guid !== 'string' || !value.guid) {
            json(response, { message: 'Viewpoint guid required' }, 400); return;
          }
          if (stored.viewpoints.some(viewpoint => viewpoint.guid === value.guid)) {
            json(response, { message: 'Viewpoint already exists' }, 409); return;
          }
          // JSON payload is retained independently; production mapping occurs only on pull.
          const viewpoint = value as unknown as BcfViewpointDto;
          stored.viewpoints.push(viewpoint); commit(response, viewpoint); return;
        }
      }
      const viewpoint = stored.viewpoints.find(item => item.guid === parts[7]);
      if (viewpoint && method === 'GET') {
        if (parts.length === 8) { json(response, viewpoint); return; }
        if (parts[8] === 'selection') { json(response, { selection: viewpoint.components?.selection }); return; }
        if (parts[8] === 'coloring') { json(response, { coloring: viewpoint.components?.coloring }); return; }
        if (parts[8] === 'visibility') { json(response, { visibility: viewpoint.components?.visibility }); return; }
      }
    }
    json(response, { message: 'Unsupported local test route' }, 404);
  };
  const server = createServer((request, response) => {
    // Only local browser journeys; the listener and all data remain loopback-only.
    const origin = request.headers.origin;
    if (origin) {
      if (!URL.canParse(origin)) {
        json(response, { message: 'Local viewer origin required' }, 403); return;
      }
      const parsed = new URL(origin);
      if (!['localhost', '127.0.0.1'].includes(parsed.hostname)) {
        json(response, { message: 'Only local viewer origins are supported' }, 403); return;
      }
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
    }
    response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    void handle(request, response).catch(error => {
      console.warn('[Local BCF test server] request failed', error);
      if (!response.headersSent && !response.destroyed) json(response, { message: 'Invalid test request' }, 400);
      else response.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local BCF server has no TCP address');
  baseUrl = `http://127.0.0.1:${address.port}/bcf`;
  return { baseUrl, state, close: () => new Promise<void>((resolve, reject) => {
    server.close(error => { if (error) reject(error); else resolve(); });
    server.closeAllConnections();
  }) };
}
