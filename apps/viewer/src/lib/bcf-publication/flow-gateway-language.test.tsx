/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #14777: Flow BCF write refusals, partial-batch failures, receipt/journal
// failures, and outbox failure causes render in all five viewer languages
// without English fallback, while redacting credentials first.

import '@/test/setup-dom.js';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { inspect } from 'node:util';
import { act } from 'react';
import { BcfApiError } from '@ifc-lite/bcf-api';
import { parseCapabilities } from '@ifc-lite/extensions';
import { runFlow, type FlowDocument } from '@ifc-lite/flow';
import { BROWSER_FEATURES, createStandardRegistry, type BcfWriteIntent, type FlowHost } from '@ifc-lite/flow-nodes';
import { createBimContext } from '@ifc-lite/sdk';
import { registerLocale, setLocale } from '@/i18n';
import de from '@/i18n/locales/de';
import fr from '@/i18n/locales/fr';
import italian from '@/i18n/locales/it';
import ru from '@/i18n/locales/ru';
import { BimProvider } from '@/sdk/BimProvider';
import { LocalBackend } from '@/sdk/local-backend';
import { useViewerStore } from '@/store';
import { cleanup, click, render, waitFor } from '@/test/render.js';
import { refuseContentWrites } from '@/test/content-fixture';
import { connectPeer as connectLoopbackPeer } from '@/test/bcf-publication-fixture';
import { LOCAL_BCF_PROJECT, LOCAL_BCF_TOKEN } from '@/test/bcf-http-server';
import { FlowPanel } from '@/components/viewer/flow/FlowPanel';
import { BCFOutboxEntry } from '@/components/viewer/bcf/BCFOutboxEntry';
import { flowRefusalFrom } from '@/lib/flow/flow-refusals';
import { newFlowDocument } from '@/lib/flow/persistence';
import { logRefusal, nodeRefusal, rememberRunRefusal } from '@/lib/flow/run-refusals';
import { refusal, RefusalError, shownRefusal, type Refusal } from '@/lib/refusal';
import { writeContent } from '@/lib/storage/content-database';
import { createViewerBcfWriteGateway, flowPublicationId } from './flow-gateway';
import { decodePublication } from './outbox-codec';
import { dispatchPublication } from './outbox-dispatch';
import { readPublication } from './outbox-store';
import { failureRefusal } from './outbox-text';
import type { BcfPublication, OutboxEntry } from './outbox-types';

registerLocale('de', de);
registerLocale('fr', fr);
registerLocale('it', italian);
registerLocale('ru', ru);

const NON_ENGLISH = ['de', 'fr', 'it', 'ru'] as const;
const DIALOG_TITLE: Record<'en' | (typeof NON_ENGLISH)[number], string> = {
  en: 'BCF drafts & publication',
  de: 'BCF-Entwürfe und Veröffentlichung',
  fr: 'Brouillons et publication BCF',
  it: 'Bozze e pubblicazione BCF',
  ru: 'Черновики и публикация BCF',
};
const UNKNOWN_MARKERS: Record<'en' | (typeof NON_ENGLISH)[number], RegExp> = {
  en: /outcome unknown.*may have applied/i,
  de: /unbekannt.*möglicherweise/i,
  fr: /inconnu.*peut-être/i,
  it: /sconosciuto.*potrebbe/i,
  ru: /неизвестен.*мог/i,
};
const ENGLISH_LEAKS = [
  'outcome unknown',
  'identical earlier write',
  'BCF publication refused',
  'BCF drafts & publication',
  'BCF server receipt',
  'could not be recorded in browser storage',
  'failed after creating',
  'check the server',
  'returned an error',
  'returned an unusable answer',
  'did not answer',
  'returned HTTP',
  'No reply arrived',
  'remote host rejected',
];

const initialState = useViewerStore.getState();
afterEach(() => {
  cleanup();
  act(() => setLocale('en'));
  localStorage.clear();
  useViewerStore.setState(initialState, true);
});

const PLANTED = ['beef', 'cafe', '2030'];
async function connectPeer(t: Parameters<typeof connectLoopbackPeer>[0], options: Parameters<typeof connectLoopbackPeer>[1] = {}) {
  for (;;) {
    const peer = await connectLoopbackPeer(t, { ...options, port: 0 });
    if (!PLANTED.some((planted) => new URL(peer.baseUrl).port.includes(planted))) return peer;
  }
}

function assertAllLocalesTranslated(refused: Refusal, label: string): Record<'en' | (typeof NON_ENGLISH)[number], string> {
  setLocale('en');
  const enText = shownRefusal(refused);
  const rendered: Record<'en' | (typeof NON_ENGLISH)[number], string> = { en: enText, de: '', fr: '', it: '', ru: '' };
  for (const locale of NON_ENGLISH) {
    setLocale(locale);
    const text = shownRefusal(refused);
    rendered[locale] = text;
    assert.notEqual(text, enText, `${label}: ${locale} must not fall back to English`);
    for (const leak of ENGLISH_LEAKS) {
      assert.equal(text.toLowerCase().includes(leak.toLowerCase()), false, `${label} (${locale}) leaked English "${leak}": ${text}`);
    }
  }
  setLocale('en');
  return rendered;
}

function flowHostForPeer(hostname: string, peerBaseUrl: string, gateway = createViewerBcfWriteGateway()): FlowHost {
  const grants = parseCapabilities([`network.fetch:${hostname}`]);
  assert.ok(grants.ok);
  return {
    bim: createBimContext({ backend: new LocalBackend(useViewerStore) }),
    grants: grants.value,
    networkGrants: grants.value,
    bcfWrites: gateway,
    networkTransport: (url, init) => {
      assert.equal(url.origin, `https://${hostname}`);
      return fetch(peerBaseUrl + url.pathname.replace(/^\/bcf/, '') + url.search, init);
    },
  };
}

test('real bcf.createTopic and bcf.addComment unknown outcomes and unresolved reruns render in all five languages and switch live in FlowPanel', async t => {
  const peer = await connectPeer(t);
  const hostname = 'bcf-i18n-flow.example.test';
  const baseUrl = `https://${hostname}/bcf`;
  const host = flowHostForPeer(hostname, peer.baseUrl);
  const registry = createStandardRegistry();

  // 1. bcf.createTopic lost response -> unknown outcome, then unresolved rerun
  const topicDoc: FlowDocument = {
    ...newFlowDocument('BCF topic'),
    capabilities: [`network.fetch:${hostname}`],
    nodes: [{ id: 'write', type: 'bcf.createTopic', params: { baseUrl, projectId: LOCAL_BCF_PROJECT, token: LOCAL_BCF_TOKEN, title: 'Missing damper' } }],
  };
  peer.state.loseNextWriteResponse = true;
  const lostRun = await runFlow(topicDoc, {
    host, registry, features: BROWSER_FEATURES,
    onError: (entry, err) => {
      const refused = flowRefusalFrom(err);
      if (refused.message) rememberRunRefusal(entry, refused);
    },
  });
  assert.equal(lostRun.ok, false);
  const lostRefusal = nodeRefusal(lostRun, lostRun.reports[0]);
  assert.ok(lostRefusal?.message, 'sendBcfWrite must preserve the localized refusal');
  const lostTexts = assertAllLocalesTranslated(lostRefusal, 'bcf.createTopic unknown outcome');
  for (const locale of ['en', ...NON_ENGLISH] as const) {
    assert.match(lostTexts[locale], UNKNOWN_MARKERS[locale], `${locale} must clearly warn the outcome is unknown`);
    assert.ok(lostTexts[locale].includes(DIALOG_TITLE[locale]), `${locale} must name the localized drafts dialog`);
  }

  // Mount FlowPanel and verify live switching from English to German and Russian
  useViewerStore.setState({ savedFlows: [{ doc: topicDoc, updatedAt: 1 }], activeFlowId: topicDoc.id, flowDoc: topicDoc, flowView: 'editor' });
  useViewerStore.getState().setFlowLastRun(lostRun);
  const container = render(<BimProvider><FlowPanel /></BimProvider>);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  assert.ok(container.textContent?.includes(lostTexts.en));
  await act(async () => setLocale('de'));
  assert.ok(container.textContent?.includes(lostTexts.de));
  assert.equal(container.textContent?.includes(lostTexts.en), false);
  await act(async () => setLocale('ru'));
  assert.ok(container.textContent?.includes(lostTexts.ru));
  cleanup();
  setLocale('en');

  // Rerun identical topic -> unresolved refusal
  const rerun = await runFlow(topicDoc, {
    host, registry, features: BROWSER_FEATURES,
    onError: (entry, err) => {
      const refused = flowRefusalFrom(err);
      if (refused.message) rememberRunRefusal(entry, refused);
    },
  });
  assert.equal(rerun.ok, false);
  assert.equal(peer.state.receivedWrites, 1, 'unresolved rerun never sends');
  const unresolvedRefusal = nodeRefusal(rerun, rerun.reports[0]);
  assert.ok(unresolvedRefusal?.message);
  const unresolvedTexts = assertAllLocalesTranslated(unresolvedRefusal, 'bcf.createTopic unresolved');
  for (const locale of ['en', ...NON_ENGLISH] as const) {
    assert.ok(unresolvedTexts[locale].includes(hostname), `${locale} must name the server host`);
    assert.ok(unresolvedTexts[locale].includes(DIALOG_TITLE[locale]), `${locale} must name the localized drafts dialog`);
    assert.notEqual(unresolvedTexts[locale], lostTexts[locale], `${locale} must distinguish unresolved rerun from fresh unknown outcome`);
  }

  // 2. bcf.addComment lost response -> comment-specific unknown outcome
  const parent = await peer.connection.client.createTopic(LOCAL_BCF_PROJECT, { title: 'Parent' });
  const commentDoc: FlowDocument = {
    ...newFlowDocument('BCF comment'),
    capabilities: [`network.fetch:${hostname}`],
    nodes: [{ id: 'comment', type: 'bcf.addComment', params: { baseUrl, projectId: LOCAL_BCF_PROJECT, token: LOCAL_BCF_TOKEN, topicGuid: parent.guid, comment: 'Checked on site' } }],
  };
  peer.state.loseNextWriteResponse = true;
  const lostComment = await runFlow(commentDoc, {
    host, registry, features: BROWSER_FEATURES,
    onError: (entry, err) => {
      const refused = flowRefusalFrom(err);
      if (refused.message) rememberRunRefusal(entry, refused);
    },
  });
  assert.equal(lostComment.ok, false);
  const commentRefusal = nodeRefusal(lostComment, lostComment.reports[0]);
  assert.ok(commentRefusal?.message);
  const commentTexts = assertAllLocalesTranslated(commentRefusal, 'bcf.addComment unknown outcome');
  for (const locale of ['en', ...NON_ENGLISH] as const) {
    assert.match(commentTexts[locale], UNKNOWN_MARKERS[locale]);
    assert.notEqual(commentTexts[locale], lostTexts[locale], `${locale} must distinguish comment from topic creation`);
  }
});

test('receipt-id and receipt-credential failures never nest English inside translated refusals or outbox entries', async t => {
  // 1. Credential in receipt via real bcf.createTopic (hits checkedSend in bcf-write-gateway.ts)
  const credPeer = await connectPeer(t, { token: 'beef', guidPrefix: 'beef' });
  const credHost = 'bcf-receipt-cred.example.test';
  const credBaseUrl = `https://${credHost}/bcf`;
  const credDoc: FlowDocument = {
    ...newFlowDocument('Cred receipt'),
    capabilities: [`network.fetch:${credHost}`],
    nodes: [{ id: 'write', type: 'bcf.createTopic', params: { baseUrl: credBaseUrl, projectId: LOCAL_BCF_PROJECT, token: 'beef', title: 'Cred receipt' } }],
  };
  const credRun = await runFlow(credDoc, {
    host: flowHostForPeer(credHost, credPeer.baseUrl),
    registry: createStandardRegistry(),
    features: BROWSER_FEATURES,
    onError: (entry, err) => {
      const refused = flowRefusalFrom(err);
      if (refused.message) rememberRunRefusal(entry, refused);
    },
  });
  assert.equal(credRun.ok, false);
  const credRefusal = nodeRefusal(credRun, credRun.reports[0]);
  assert.ok(credRefusal?.message);
  const credTexts = assertAllLocalesTranslated(credRefusal, 'receipt-credential via sendBcfWrite');

  // Outbox failure must carry cause: 'receipt-credential' and render localized in BCFOutboxEntry
  const credRecord = (await readPublication(flowPublicationId({ serverUrl: credBaseUrl, projectId: LOCAL_BCF_PROJECT })))?.record;
  assert.equal(credRecord?.entries[0].failure?.cause, 'receipt-credential');
  assertAllLocalesTranslated(failureRefusal(credRecord!.entries[0].failure!), 'outbox failure receipt-credential');

  // 2. Missing receipt identifier via raw gateway callback (hits flow-gateway.ts directly)
  const gateway = createViewerBcfWriteGateway();
  const badIdIntent: BcfWriteIntent = {
    nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl: 'https://bcf-receipt-id.example.test/bcf',
    version: '2.1', projectId: LOCAL_BCF_PROJECT, payload: { title: 'Missing guid receipt' },
  };
  let idError: unknown;
  try {
    await gateway.write(badIdIntent, async () => ({ guid: '' }));
  } catch (error) {
    idError = error;
  }
  const idRefusal = flowRefusalFrom(idError);
  assert.ok(idRefusal.message);
  const idTexts = assertAllLocalesTranslated(idRefusal, 'receipt-id');

  const idRecord = (await readPublication(flowPublicationId({ serverUrl: badIdIntent.baseUrl, projectId: LOCAL_BCF_PROJECT })))?.record;
  assert.equal(idRecord?.entries[0].failure?.cause, 'receipt-id');
  const idOutboxTexts = assertAllLocalesTranslated(failureRefusal(idRecord!.entries[0].failure!), 'outbox failure receipt-id');

  // Both receipt reasons must say their specific reason (not identical generic "refused")
  for (const locale of ['en', ...NON_ENGLISH] as const) {
    assert.notEqual(credTexts[locale], idTexts[locale], `${locale} must distinguish credential-in-receipt from missing-receipt-id`);
    assert.ok(idTexts[locale].includes(`(${idOutboxTexts[locale].replace(/\.$/, '')})`),
      `${locale} outer outcome-unknown must include translated receipt-id detail without inner period`);
    assert.equal(idTexts[locale].includes('.).'), false, `${locale} must not keep an inner full stop before ")."`);
  }
});

test('all pre-send and settle refusals translate in all five languages with distinct specific reasons', async t => {
  const peer = await connectPeer(t, { token: 'beef', guidPrefix: 'cafe' });
  const baseIntent: BcfWriteIntent = {
    nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl: peer.baseUrl,
    version: '2.1', projectId: LOCAL_BCF_PROJECT, payload: { title: 'Clean topic' },
  };
  const send = () => peer.connection.client.createTopic(LOCAL_BCF_PROJECT, { title: 'Clean topic' });

  // invalidIntent
  let invalidIntentErr: unknown;
  try { await createViewerBcfWriteGateway().write({ ...baseIntent, payload: { title: 'Contains beef secret' } }, send, ['beef']); }
  catch (e) { invalidIntentErr = e; }

  // noSafeEntryId
  t.mock.method(crypto, 'randomUUID', () => '00000000-0000-4000-8000-00000000beef');
  let noSafeIdErr: unknown;
  try { await createViewerBcfWriteGateway().write(baseIntent, send, ['beef']); }
  catch (e) { noSafeIdErr = e; }
  t.mock.restoreAll();

  // journalCredential (generated timestamp matches token)
  t.mock.method(crypto, 'randomUUID', () => '00000000-0000-4000-8000-00000000cafe');
  let journalCredErr: unknown;
  try { await createViewerBcfWriteGateway(() => new Date('2030-01-01T00:00:00.000Z')).write(baseIntent, send, ['2030']); }
  catch (e) { journalCredErr = e; }

  // storageRefused (browser storage refuses intent write before send)
  const blocked = refuseContentWrites();
  let storageRefusedErr: unknown;
  try { await createViewerBcfWriteGateway().write(baseIntent, send, ['beef']); }
  catch (e) { storageRefusedErr = e; }
  finally { blocked.mock.restore(); }

  // journalUnrecorded outbox failure refusal (defense-in-depth settle guard)
  const journalUnrecordedRefusal = failureRefusal({
    code: 'no-response',
    cause: 'journal-unrecorded',
    message: 'BCF write outcome unknown',
  });
  t.mock.restoreAll();

  const cases = [
    ['invalidIntent', flowRefusalFrom(invalidIntentErr)],
    ['noSafeEntryId', flowRefusalFrom(noSafeIdErr)],
    ['journalCredential', flowRefusalFrom(journalCredErr)],
    ['storageRefused', flowRefusalFrom(storageRefusedErr)],
    ['journalUnrecorded', journalUnrecordedRefusal],
  ] as const;

  const perLocale: Record<string, Set<string>> = { en: new Set(), de: new Set(), fr: new Set(), it: new Set(), ru: new Set() };
  for (const [name, refused] of cases) {
    assert.ok(refused.message, `${name} must carry a refusal message`);
    const texts = assertAllLocalesTranslated(refused, name);
    for (const locale of ['en', ...NON_ENGLISH] as const) perLocale[locale].add(texts[locale]);
  }
  for (const locale of ['en', ...NON_ENGLISH] as const) {
    assert.equal(perLocale[locale].size, cases.length, `${locale}: every refusal must state its own specific reason`);
  }
});

test('HTTP 503 echoing a literal token through bcf.createTopic renders in German with zero token leak', async t => {
  const token = 'literal"token\\path';
  const escaped = JSON.stringify(token).slice(1, -1);
  const server = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: `Backend failed for ${token} and ${escaped}` }));
  });
  await new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); ready(); });
  });
  t.after(() => new Promise<void>((done, reject) => { server.close(err => err ? reject(err) : done()); server.closeAllConnections(); }));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const hostname = 'bcf-503-redact.example.test';
  const baseUrl = `https://${hostname}/bcf`;
  const doc: FlowDocument = {
    ...newFlowDocument('503 redact'),
    capabilities: [`network.fetch:${hostname}`],
    nodes: [{ id: 'write', type: 'bcf.createTopic', params: { baseUrl, projectId: LOCAL_BCF_PROJECT, token, title: 'Redact 503' } }],
  };
  const result = await runFlow(doc, {
    host: flowHostForPeer(hostname, `http://127.0.0.1:${addr.port}/bcf`),
    registry: createStandardRegistry(),
    features: BROWSER_FEATURES,
    onError: (entry, err) => {
      const refused = flowRefusalFrom(err);
      if (refused.message) rememberRunRefusal(entry, refused);
    },
  });
  assert.equal(result.ok, false);
  const refused = nodeRefusal(result, result.reports[0]);
  assert.ok(refused?.message);
  const texts = assertAllLocalesTranslated(refused, 'HTTP 503 redacted');
  for (const locale of ['en', ...NON_ENGLISH] as const) {
    assert.match(texts[locale], /\[redacted\]/i);
    assert.equal(texts[locale].includes(token), false);
    assert.equal(texts[locale].includes(escaped), false);
  }
  const dumped = inspect({ result, refused }, { depth: null });
  assert.equal(dumped.includes(token), false);
  assert.equal(dumped.includes(escaped), false);
});

test('partial-batch bcf.createTopic keeps created GUIDs and translates both wrapper and inner refusal in all five languages', async t => {
  const peer = await connectPeer(t);
  const hostname = 'bcf-partial-batch.example.test';
  const baseUrl = `https://${hostname}/bcf`;
  const host = flowHostForPeer(hostname, peer.baseUrl);
  const registry = createStandardRegistry();

  // First seed an unresolved write for "Blocked topic"
  const seedDoc: FlowDocument = {
    ...newFlowDocument('Seed'),
    capabilities: [`network.fetch:${hostname}`],
    nodes: [{ id: 'seed', type: 'bcf.createTopic', params: { baseUrl, projectId: LOCAL_BCF_PROJECT, token: LOCAL_BCF_TOKEN, title: 'Blocked topic' } }],
  };
  peer.state.loseNextWriteResponse = true;
  assert.equal((await runFlow(seedDoc, { host, registry, features: BROWSER_FEATURES })).ok, false);

  // Now run a 3-row batch: first 2 succeed, 3rd hits unresolved earlier write
  const batchDoc: FlowDocument = {
    ...newFlowDocument('Batch'),
    capabilities: [`network.fetch:${hostname}`],
    nodes: [
      { id: 'csv', type: 'core.string', params: { value: 'title\nFresh topic 1\nFresh topic 2\nBlocked topic\n' } },
      { id: 'read', type: 'table.readCsv' },
      { id: 'create', type: 'bcf.createTopic', params: { baseUrl, projectId: LOCAL_BCF_PROJECT, token: LOCAL_BCF_TOKEN } },
    ],
    edges: [
      { from: ['csv', 'value'], to: ['read', 'text'] },
      { from: ['read', 'table'], to: ['create', 'rows'] },
    ],
  };
  const batchRun = await runFlow(batchDoc, {
    host, registry, features: BROWSER_FEATURES,
    onError: (entry, err) => {
      const refused = flowRefusalFrom(err);
      if (refused.message) rememberRunRefusal(entry, refused);
    },
  });
  assert.equal(batchRun.ok, false);
  const createdGuids = [...peer.state.topics.entries()]
    .filter(([, item]) => item.topic.title?.startsWith('Fresh topic '))
    .map(([guid]) => guid);
  assert.equal(createdGuids.length, 2);
  const errEntry = batchRun.log.find(e => e.nodeId === 'create' && e.level === 'error');
  assert.ok(errEntry);
  const refused = logRefusal(errEntry);
  assert.ok(refused.message);
  const texts = assertAllLocalesTranslated(refused, 'partial-batch bcf.createTopic');
  for (const locale of ['en', ...NON_ENGLISH] as const) {
    for (const guid of createdGuids) {
      assert.ok(texts[locale].includes(guid), `${locale} must list already-created topic ${guid}`);
    }
    assert.ok(texts[locale].includes(hostname), `${locale} must translate inner unresolved refusal naming host`);
    assert.ok(texts[locale].includes(DIALOG_TITLE[locale]), `${locale} must translate inner dialog title`);
  }
});

test('stored legacy outbox entries without a cause code still decode and show their English text in BCFOutboxEntry, while RefusalError actions translate', async t => {
  const legacyRaw = {
    version: 1,
    id: 'flow-legacy',
    origin: 'flow',
    target: { serverUrl: 'https://bcf.example.test/bcf', projectId: 'p1', userId: '' },
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    entries: [{
      id: 'e-legacy',
      operation: 'createTopic',
      topicGuid: '',
      payload: { title: 'Legacy entry' },
      digest: 'deadbeef',
      state: 'uncertain',
      attempts: 1,
      queuedAt: '2026-12-20T00:00:00.000Z',
      sentAt: '2026-12-20T00:00:00.000Z',
      failure: { code: 'no-response', message: 'Legacy server timeout 504', at: '2026-12-20T00:00:01.000Z' },
    }],
  };
  const decoded = decodePublication(legacyRaw);
  assert.ok(decoded, 'legacy entry without cause must still decode');
  assert.equal(decoded.entries[0].failure?.cause, undefined);

  setLocale('de');
  const container = render(<BCFOutboxEntry record={decoded} entry={decoded.entries[0]} label="Legacy entry" connection={null} />);
  assert.ok(container.textContent?.includes('Legacy server timeout 504'), 'legacy failure without cause keeps its stored English text');
  cleanup();

  // Entry with coded receipt-id failure renders localized and follows live switch
  const codedEntry: OutboxEntry = {
    ...decoded.entries[0],
    id: 'e-coded',
    failure: { code: 'no-response', cause: 'receipt-id', message: 'BCF server receipt has no valid identifier.', at: '2026-12-20T00:00:01.000Z' },
  };
  const codedRecord: BcfPublication = { ...decoded, entries: [codedEntry] };
  setLocale('en');
  const codedContainer = render(<BCFOutboxEntry record={codedRecord} entry={codedEntry} label="Coded entry" connection={null} />);
  assert.ok(codedContainer.textContent?.includes('BCF server receipt has no valid identifier.'));
  await act(async () => setLocale('de'));
  assert.ok(codedContainer.textContent?.includes('Die Antwort des BCF-Servers enthält keine gültige Kennung.'));
  assert.equal(codedContainer.textContent?.includes('BCF server receipt has no valid identifier.'), false);

  // Also verify RefusalError thrown during an entry check renders in the active language and follows live switch
  cleanup();
  const peer = await connectPeer(t);
  t.mock.method(peer.connection.client, 'getTopics', async () => {
    throw new RefusalError(refusal('featureRefusal.bcf.topicUnknown'));
  });
  const gw = createViewerBcfWriteGateway();
  await assert.rejects(
    gw.write(
      { nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl: peer.baseUrl, version: '2.1', projectId: LOCAL_BCF_PROJECT, payload: { title: 'Check action' } },
      async () => { throw new TypeError('offline'); },
    ),
    /outcome unknown/,
  );
  const seededId = flowPublicationId({ serverUrl: peer.baseUrl, projectId: LOCAL_BCF_PROJECT });
  const seeded = (await readPublication(seededId))?.record;
  assert.ok(seeded);
  setLocale('en');
  const actionContainer = render(<BCFOutboxEntry record={seeded} entry={seeded.entries[0]} label="Check action" connection={peer.connection} />);
  const checkButton = actionContainer.querySelector('button');
  assert.ok(checkButton);
  await click(checkButton);
  await waitFor(() => actionContainer.querySelector('[role="alert"]')?.textContent?.includes('The server topic of this entry is unknown.') ?? false,
    'entry action refusal shown in English');
  await act(async () => setLocale('de'));
  assert.ok(actionContainer.querySelector('[role="alert"]')?.textContent?.includes('Das zugehörige Thema auf dem Server ist unbekannt.'));
  assert.equal(actionContainer.querySelector('[role="alert"]')?.textContent?.includes('The server topic of this entry is unknown.'), false);
});

test('bearer "receipt" with a missing GUID still settles the entry to uncertain and keeps the receipt refusal', async () => {
  const token = 'receipt';
  const baseUrl = 'https://bcf-bearer-collision.example.test/bcf';
  const intent: BcfWriteIntent = {
    nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl,
    version: '2.1', projectId: LOCAL_BCF_PROJECT, payload: { title: 'Clean topic' },
  };
  let caught: unknown;
  let sendCalls = 0;
  try {
    await createViewerBcfWriteGateway().write(intent, async () => { sendCalls += 1; return { guid: '' }; }, [token]);
  } catch (error) {
    caught = error;
  }
  assert.equal(sendCalls, 1, 'bearer "receipt" must pass pre-send admission and reach send');
  const refused = flowRefusalFrom(caught);
  assert.equal(refused.message?.labelKey, 'workflowRefusal.bcf.outcomeUnknown.createTopic',
    'colliding bearer must not replace the receipt refusal with JournalUnrecordedError');
  assert.equal(inspect(caught, { depth: null }).includes(token), false, 'error must not echo the colliding bearer');
  const refusedTexts = assertAllLocalesTranslated(refused, 'bearer "receipt" outcome unknown');
  for (const locale of ['en', ...NON_ENGLISH] as const) {
    assert.equal(refusedTexts[locale].toLowerCase().includes(token), false, `${locale} rendered detail must not echo colliding bearer`);
  }
  const id = flowPublicationId({ serverUrl: baseUrl, projectId: LOCAL_BCF_PROJECT });
  const record = (await readPublication(id))?.record;
  assert.ok(record);
  assert.equal(record.entries[0].state, 'uncertain', 'entry must settle to uncertain rather than staying stuck at sending');
  assert.equal(record.entries[0].failure?.cause, 'server-answer', 'colliding receipt-id cause must fall back to localized server-answer');
  assert.equal(inspect(record, { depth: null }).includes(token), false, 'stored record must not contain the bearer');
  const storedLocalized = failureRefusal(record.entries[0].failure!);
  assert.equal(storedLocalized.message?.labelKey, 'featureRefusal.bcf.serverAnswer');
  const storedTexts = assertAllLocalesTranslated(storedLocalized, 'bearer "receipt" stored failure');
  for (const locale of ['en', ...NON_ENGLISH] as const) {
    assert.equal(storedTexts[locale].toLowerCase().includes(token), false, `${locale} stored failure must not echo colliding bearer`);
  }
});

test('non-JSON HTTP 503 with full request URL and header text renders only safe status and host in Flow and BCFOutboxEntry, and never logs the raw cause', async t => {
  const leakedQuery = 'api_key=leaked-query-secret-77';
  const leakedBody = 'X-Internal-Auth: Bearer leaked-header-88';
  const server = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end(`<html>${leakedBody}</html>`);
  });
  await new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); ready(); });
  });
  t.after(() => new Promise<void>((done, reject) => { server.close(err => err ? reject(err) : done()); server.closeAllConnections(); }));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const hostname = 'bcf-nonjson-503.example.test';
  const baseUrl = `https://${hostname}/bcf`;
  const doc: FlowDocument = {
    ...newFlowDocument('Non-JSON 503'),
    capabilities: [`network.fetch:${hostname}`],
    nodes: [{ id: 'write', type: 'bcf.createTopic', params: { baseUrl, projectId: LOCAL_BCF_PROJECT, token: LOCAL_BCF_TOKEN, title: 'Non-JSON 503' } }],
  };
  const run = await runFlow(doc, {
    host: flowHostForPeer(hostname, `http://127.0.0.1:${addr.port}/bcf`),
    registry: createStandardRegistry(),
    features: BROWSER_FEATURES,
    onError: (entry, err) => {
      const refused = flowRefusalFrom(err);
      if (refused.message) rememberRunRefusal(entry, refused);
    },
  });
  assert.equal(run.ok, false);
  const refused = nodeRefusal(run, run.reports[0]);
  assert.ok(refused?.message);
  const texts = assertAllLocalesTranslated(refused, 'non-JSON 503 safe summary');
  for (const locale of ['en', ...NON_ENGLISH] as const) {
    assert.ok(texts[locale].includes('503'), `${locale} must include HTTP status`);
    assert.ok(texts[locale].includes(hostname), `${locale} must include server host`);
    assert.equal(texts[locale].includes('.).'), false, `${locale} must not keep an inner full stop before ")."`);
    assert.equal(texts[locale].includes('/2.1/projects/'), false, `${locale} must not leak full request URL path`);
    assert.equal(texts[locale].includes(leakedBody), false, `${locale} must not leak server body/header text`);
  }
  const stored = (await readPublication(flowPublicationId({ serverUrl: baseUrl, projectId: LOCAL_BCF_PROJECT })))?.record;
  assert.equal(stored?.entries[0].failure?.cause, 'server-status');
  assert.equal(stored?.entries[0].failure?.status, 503);
  assert.equal(JSON.stringify(stored).includes('/2.1/projects/'), false);

  // BCFOutboxEntry action failure: raw BcfApiError with full URL + query + header text must neither render nor log raw cause
  const peer = await connectPeer(t);
  const rawApiError = new BcfApiError(
    `BCF request failed (HTTP 503) at https://${hostname}/bcf/2.1/projects/${LOCAL_BCF_PROJECT}/topics?${leakedQuery} ${leakedBody}`,
    { status: 503, url: `https://${hostname}/bcf/2.1/projects/${LOCAL_BCF_PROJECT}/topics?${leakedQuery}` },
  );
  t.mock.method(peer.connection.client, 'getTopics', async () => { throw rawApiError; });
  const warnCalls: unknown[][] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnCalls.push(args); });
  await assert.rejects(
    createViewerBcfWriteGateway().write(
      { nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl: peer.baseUrl, version: '2.1', projectId: LOCAL_BCF_PROJECT, payload: { title: 'Outbox safe check' } },
      async () => { throw new TypeError('offline'); },
    ),
    /outcome unknown/,
  );
  const seeded = (await readPublication(flowPublicationId({ serverUrl: peer.baseUrl, projectId: LOCAL_BCF_PROJECT })))?.record;
  assert.ok(seeded);
  setLocale('de');
  const container = render(<BCFOutboxEntry record={seeded} entry={seeded.entries[0]} label="Outbox safe check" connection={peer.connection} />);
  const checkBtn = container.querySelector('button');
  assert.ok(checkBtn);
  await click(checkBtn);
  await waitFor(() => container.querySelector('[role="alert"]')?.textContent?.includes('503') ?? false, 'safe 503 summary rendered in German');
  const alertText = container.querySelector('[role="alert"]')?.textContent ?? '';
  assert.ok(alertText.includes('antwortete mit HTTP 503'), alertText);
  assert.equal(alertText.includes(leakedQuery), false);
  assert.equal(alertText.includes(leakedBody), false);
  assert.equal(alertText.includes('/2.1/projects/'), false);
  const logged = inspect(warnCalls, { depth: null });
  assert.equal(logged.includes(leakedQuery), false, 'console.warn must not log raw cause or leaked query');
  assert.equal(logged.includes(leakedBody), false, 'console.warn must not log leaked header/body text');
});

test('flowRefusalFrom accepts complete carried refusals and falls back to the redacted reason when a required placeholder is missing', () => {
  const completeErr = new Error('complete fallback');
  Object.assign(completeErr, {
    refusal: {
      reason: 'complete fallback',
      message: {
        labelKey: 'workflowRefusal.bcf.unresolved',
        params: {
          node: 'bcf.createTopic',
          host: 'bcf.example.test',
          dialog: { reason: 'BCF drafts & publication', message: { labelKey: 'bcfDrafts.dialog.title' } },
        },
      },
    },
  });
  const complete = flowRefusalFrom(completeErr);
  assert.equal(complete.message?.labelKey, 'workflowRefusal.bcf.unresolved');
  setLocale('de');
  assert.ok(shownRefusal(complete).includes('BCF-Entwürfe und Veröffentlichung'));

  const missingErr = new Error('fallback redacted reason');
  Object.assign(missingErr, {
    refusal: {
      reason: 'fallback redacted reason',
      message: {
        labelKey: 'workflowRefusal.bcf.unresolved',
        params: { node: 'bcf.createTopic', host: 'bcf.example.test' },
      },
    },
  });
  const refused = flowRefusalFrom(missingErr);
  assert.equal(refused.message, undefined, 'missing {dialog} placeholder must fall back to plain reason');
  assert.equal(shownRefusal(refused), 'fallback redacted reason');
  assert.equal(shownRefusal(refused).includes('{dialog}'), false);

  const booleanParamErr = new Error('boolean fallback reason');
  Object.assign(booleanParamErr, {
    refusal: {
      reason: 'boolean fallback reason',
      message: {
        labelKey: 'workflowRefusal.bcf.unresolved',
        params: { node: 'bcf.createTopic', host: true, dialog: { reason: 'BCF', message: { labelKey: 'bcfDrafts.dialog.title' } } },
      },
    },
  });
  const boolRefused = flowRefusalFrom(booleanParamErr);
  assert.equal(boolRefused.message, undefined, 'boolean placeholder value must not interpolate raw true/false');
  assert.equal(shownRefusal(boolRefused), 'boolean fallback reason');
});

test('bearer colliding with classification code ("server-error") still settles HTTP 503 to uncertain', async () => {
  const token = 'server-error';
  const baseUrl = 'https://bcf-code-collision.example.test/bcf';
  const write: BcfWriteIntent = {
    nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl,
    version: '2.1', projectId: LOCAL_BCF_PROJECT, payload: { title: 'Code collision topic' },
  };
  let caught: unknown;
  let sendCalls = 0;
  try {
    await createViewerBcfWriteGateway(() => new Date('2026-12-26T00:00:00.000Z')).write(
      write,
      async () => { sendCalls += 1; throw new BcfApiError('Service unavailable', { status: 503, url: `${baseUrl}/2.1/projects/${LOCAL_BCF_PROJECT}/topics` }); },
      [token],
    );
  } catch (error) {
    caught = error;
  }
  assert.equal(sendCalls, 1, 'bearer "server-error" must pass pre-send admission and reach send');
  const refused = flowRefusalFrom(caught);
  assert.equal(refused.message?.labelKey, 'workflowRefusal.bcf.outcomeUnknown.createTopic');
  assert.equal(inspect(caught, { depth: null }).includes(token), false, 'error must not echo colliding code bearer');
  const record = (await readPublication(flowPublicationId({ serverUrl: baseUrl, projectId: LOCAL_BCF_PROJECT })))?.record;
  assert.ok(record);
  assert.equal(record.entries[0].state, 'uncertain', 'entry must settle to uncertain rather than staying stuck at sending');
  assert.notEqual(record.entries[0].failure?.code, 'server-error');
  assert.equal(inspect(record, { depth: null }).includes(token), false, 'stored record must not contain the colliding code bearer');
});

test('bearer colliding with HTTP status ("503") omits status in storage and settles cleanly to uncertain', async () => {
  const token = '503';
  const baseUrl = 'https://bcf-status-collision.example.test/bcf';
  const write: BcfWriteIntent = {
    nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl,
    version: '2.1', projectId: LOCAL_BCF_PROJECT, payload: { title: 'Status collision topic' },
  };
  let caught: unknown;
  let sendCalls = 0;
  try {
    await createViewerBcfWriteGateway(() => new Date('2026-12-26T00:00:00.000Z')).write(
      write,
      async () => { sendCalls += 1; throw new BcfApiError('Service unavailable', { status: 503, url: `${baseUrl}/2.1/projects/${LOCAL_BCF_PROJECT}/topics` }); },
      [token],
    );
  } catch (error) {
    caught = error;
  }
  assert.equal(sendCalls, 1, 'bearer "503" must pass pre-send admission and reach send');
  const refused = flowRefusalFrom(caught);
  assert.equal(refused.message?.labelKey, 'workflowRefusal.bcf.outcomeUnknown.createTopic');
  assert.equal(inspect(caught, { depth: null }).includes(token), false, 'error must not echo colliding status bearer');
  const refusedTexts = assertAllLocalesTranslated(refused, 'bearer "503" outcome unknown');
  for (const locale of ['en', ...NON_ENGLISH] as const) {
    assert.ok(refusedTexts[locale].includes('bcf-status-collision.example.test'), `${locale} must keep safe server host`);
    assert.equal(refusedTexts[locale].includes(token), false, `${locale} must not echo colliding HTTP status bearer`);
  }
  const record = (await readPublication(flowPublicationId({ serverUrl: baseUrl, projectId: LOCAL_BCF_PROJECT })))?.record;
  assert.ok(record);
  assert.equal(record.entries[0].state, 'uncertain', 'entry must settle to uncertain rather than staying stuck at sending');
  assert.equal(record.entries[0].failure?.cause, 'server-status');
  assert.equal(record.entries[0].failure?.status, undefined, 'colliding numeric status must be omitted from stored failure');
  assert.equal(inspect(record, { depth: null }).includes(token), false, 'stored record must not contain the colliding status bearer');
  const storedLocalized = failureRefusal(record.entries[0].failure!);
  assert.equal(storedLocalized.message?.labelKey, 'featureRefusal.bcf.serverError');
  const storedTexts = assertAllLocalesTranslated(storedLocalized, 'bearer "503" stored failure');
  for (const locale of ['en', ...NON_ENGLISH] as const) {
    assert.ok(storedTexts[locale].includes('bcf-status-collision.example.test'), `${locale} stored failure must keep safe server host`);
    assert.equal(storedTexts[locale].includes(token), false, `${locale} stored failure must not echo colliding HTTP status bearer`);
  }
});

for (const [idx, token] of (['uncertain', 'failed', 'done', 'response'] as const).entries()) {
  test(`bearer colliding with required settlement enum ("${token}") is refused before dispatch`, async () => {
    let calls = 0;
    const baseUrl = `https://bcf-enum-${idx}.example.test/bcf`;
    const write: BcfWriteIntent = {
      nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl,
      version: '2.1', projectId: LOCAL_BCF_PROJECT, payload: { title: `Enum check ${idx}` },
    };
    let caught: unknown;
    try {
      await createViewerBcfWriteGateway(() => new Date('2026-12-26T00:00:00.000Z')).write(write, async () => { calls++; return { guid: 'cafe-1' }; }, [token]);
    } catch (error) {
      caught = error;
    }
    assert.equal(calls, 0, `bearer "${token}" must be refused before dispatching to server`);
    assert.equal(flowRefusalFrom(caught).message?.labelKey, 'workflowRefusal.bcf.journalCredential');
    const record = (await readPublication(flowPublicationId({ serverUrl: baseUrl, projectId: LOCAL_BCF_PROJECT })))?.record;
    assert.equal(record, undefined, 'no sending row may be left behind when refused before dispatch');
  });
}

test('4xx BcfApiError thrown by gateway carries only server origin in .url (no path or query)', async () => {
  const baseUrl = 'https://bcf-4xx-origin.example.test/private/path?tenant=secret';
  const write: BcfWriteIntent = {
    nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl,
    version: '2.1', projectId: LOCAL_BCF_PROJECT, payload: { title: 'Bad request topic' },
  };
  let caught: unknown;
  try {
    await createViewerBcfWriteGateway().write(
      write,
      async () => { throw new BcfApiError('Bad request', { status: 400, url: `${baseUrl}/2.1/projects/${LOCAL_BCF_PROJECT}/topics` }); },
    );
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof BcfApiError);
  assert.equal(caught.status, 400);
  assert.equal(caught.url, 'https://bcf-4xx-origin.example.test', 'BcfApiError.url must contain origin only, never path or query');
});

test('BCFOutboxEntry uses neutral localized fallback when stored serverUrl is relative, never leaking it to UI or console', async t => {
  const relativeUrl = '/bcf?project=private';
  const peer = await connectPeer(t);
  const relativeConnection = { ...peer.connection, serverUrl: relativeUrl };
  const record: BcfPublication = {
    version: 1,
    id: 'flow-relative-url',
    origin: 'flow',
    target: { serverUrl: relativeUrl, projectId: LOCAL_BCF_PROJECT, userId: relativeConnection.userId },
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    entries: [{
      id: 'e-relative-url',
      operation: 'createTopic',
      topicGuid: '',
      payload: { title: 'Relative URL entry' },
      digest: 'deadbeef',
      state: 'uncertain',
      attempts: 1,
      queuedAt: '2026-12-20T00:00:00.000Z',
      failure: { code: 'no-response', message: 'No response', at: '2026-12-20T00:00:01.000Z' },
    }],
  };
  await writeContent('bcfOutbox', record.id, record, 0);

  // Verify neutral no-host refusals and disconnected tooltip translate in all five languages
  assertAllLocalesTranslated(refusal('featureRefusal.bcf.serverStatusNoHost', { status: 503 }), 'bcf.serverStatusNoHost');
  assertAllLocalesTranslated(refusal('featureRefusal.bcf.serverUnreachableNoHost'), 'bcf.serverUnreachableNoHost');
  assertAllLocalesTranslated(refusal('bcfDrafts.entry.connectFirstNoHost'), 'bcfDrafts.entry.connectFirstNoHost');

  // Disconnected Check server button tooltip must use neutral copy and never expose relative serverUrl in the DOM
  setLocale('de');
  const disconnected = render(<BCFOutboxEntry record={record} entry={record.entries[0]} label="Relative URL entry" connection={null} />);
  const disconnectedBtn = disconnected.querySelector('button');
  assert.ok(disconnectedBtn);
  const titleAttr = disconnectedBtn.getAttribute('title') ?? '';
  assert.ok(titleAttr.includes('BCF-Server'), titleAttr);
  assert.equal(titleAttr.includes(relativeUrl), false, 'disconnected button title must not leak relative serverUrl');
  assert.equal(disconnected.innerHTML.includes(relativeUrl), false, 'relative serverUrl must not appear anywhere in disconnected DOM');
  cleanup();

  const warnCalls: unknown[][] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnCalls.push(args); });
  t.mock.method(relativeConnection.client, 'getTopics', async () => {
    throw new BcfApiError('Gateway failure', { status: 503, url: relativeUrl });
  });
  setLocale('de');
  const container = render(<BCFOutboxEntry record={record} entry={record.entries[0]} label="Relative URL entry" connection={relativeConnection} />);
  const btn = container.querySelector('button');
  assert.ok(btn);
  await click(btn);
  await waitFor(() => container.querySelector('[role="alert"]')?.textContent?.includes('503') ?? false, 'neutral 503 alert shown');
  const alertText = container.querySelector('[role="alert"]')?.textContent ?? '';
  assert.ok(alertText.includes('Der BCF-Server antwortete mit HTTP 503.'), alertText);
  assert.equal(alertText.includes(relativeUrl), false, 'relative serverUrl must never appear in UI alert');
  assert.equal(inspect(warnCalls, { depth: null }).includes(relativeUrl), false, 'relative serverUrl must never appear in console.warn');

  // Network/unreachable error with relative serverUrl
  cleanup();
  t.mock.method(relativeConnection.client, 'getTopics', async () => { throw new TypeError('offline'); });
  const container2 = render(<BCFOutboxEntry record={record} entry={record.entries[0]} label="Relative URL entry" connection={relativeConnection} />);
  const btn2 = container2.querySelector('button');
  assert.ok(btn2);
  await click(btn2);
  await waitFor(
    () => container2.querySelector('[role="alert"]')?.textContent?.includes('Der BCF-Server hat nicht geantwortet.') ?? false,
    'neutral unreachable alert shown',
  );
  assert.equal((container2.querySelector('[role="alert"]')?.textContent ?? '').includes(relativeUrl), false);
  assert.equal(inspect(warnCalls, { depth: null }).includes(relativeUrl), false);
});

test('dispatchPublication preserves receipt-id cause for blank and oversized receipt GUIDs so outbox errors translate in all languages', async t => {
  const peer = await connectPeer(t);
  let call = 0;
  t.mock.method(peer.connection.client, 'createTopic', async () => {
    call += 1;
    return { guid: call === 1 ? '   ' : 'x'.repeat(201), title: `Bad receipt ${call}` };
  });
  const record: BcfPublication = {
    version: 1,
    id: 'pub-bad-receipt-id',
    origin: 'draft',
    target: { serverUrl: peer.connection.serverUrl, projectId: LOCAL_BCF_PROJECT, userId: peer.connection.userId },
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    entries: [
      {
        id: 'e-blank-guid',
        operation: 'createTopic',
        topicGuid: 'draft-1',
        payload: { title: 'Blank receipt topic' },
        digest: 'digest-blank-guid',
        state: 'queued',
        attempts: 0,
        queuedAt: '2026-12-20T00:00:00.000Z',
      },
      {
        id: 'e-long-guid',
        operation: 'createTopic',
        topicGuid: 'draft-2',
        payload: { title: 'Oversized receipt topic' },
        digest: 'digest-long-guid',
        state: 'queued',
        attempts: 0,
        queuedAt: '2026-12-20T00:00:00.000Z',
      },
    ],
  };
  await writeContent('bcfOutbox', record.id, record, 0);

  const report = await dispatchPublication(record.id, peer.connection, { now: () => new Date('2026-12-26T00:00:00.000Z') });
  assert.deepEqual(report.uncertain, ['e-blank-guid', 'e-long-guid']);
  const stored = (await readPublication(record.id))?.record;
  assert.ok(stored);
  for (const entry of stored.entries) {
    assert.equal(entry.state, 'uncertain');
    assert.equal(entry.failure?.code, 'no-response');
    assert.equal(entry.failure?.cause, 'receipt-id');
    const localized = failureRefusal(entry.failure!);
    assert.equal(localized.message?.labelKey, 'featureRefusal.bcf.receiptId');
    const texts = assertAllLocalesTranslated(localized, `dispatchPublication ${entry.id}`);
    setLocale('de');
    const container = render(<BCFOutboxEntry record={stored} entry={entry} label={String(entry.payload.title)} connection={null} />);
    assert.ok(container.textContent?.includes(texts.de), `German BCFOutboxEntry must render translated receiptId text: ${container.textContent}`);
    assert.equal(container.textContent?.includes(texts.en), false, 'German BCFOutboxEntry must not render English receiptId text');
    cleanup();
    setLocale('en');
  }
});

test('bearer colliding with "no-response" settles to neutral code and reports unreachable server rather than page close', async () => {
  const token = 'no-response';
  const hostname = 'bcf-fallback-net.example.test';
  const baseUrl = `https://${hostname}/bcf`;
  const write: BcfWriteIntent = {
    nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl,
    version: '2.1', projectId: LOCAL_BCF_PROJECT, payload: { title: 'Offline collision topic' },
  };
  let caught: unknown;
  let netCalls = 0;
  try {
    await createViewerBcfWriteGateway(() => new Date('2026-12-26T00:00:00.000Z')).write(
      write,
      async () => { netCalls += 1; throw new TypeError('Failed to fetch'); },
      [token],
    );
  } catch (error) {
    caught = error;
  }
  assert.equal(netCalls, 1, 'bearer "no-response" must pass pre-send admission and reach network send');
  const refused = flowRefusalFrom(caught);
  assert.equal(refused.message?.labelKey, 'workflowRefusal.bcf.outcomeUnknown.createTopic');
  assert.equal(inspect(caught, { depth: null }).includes(token), false, 'error must not echo colliding no-response bearer');
  const stored = (await readPublication(flowPublicationId({ serverUrl: baseUrl, projectId: LOCAL_BCF_PROJECT })))?.record;
  assert.ok(stored);
  const entry = stored.entries[0];
  assert.equal(entry.state, 'uncertain');
  assert.notEqual(entry.failure?.code, 'no-response');
  assert.notEqual(entry.failure?.code, 'interrupted');
  assert.notEqual(entry.failure?.code, 'discarded');
  assert.equal(entry.failure?.cause, 'server-unreachable');
  assert.equal(inspect(stored, { depth: null }).includes(token), false, 'stored record must not contain colliding no-response bearer');

  const localized = failureRefusal(entry.failure!);
  assert.equal(localized.message?.labelKey, 'featureRefusal.bcf.serverUnreachable');
  const texts = assertAllLocalesTranslated(localized, 'bearer no-response unreachable');
  setLocale('de');
  const interruptedDe = shownRefusal(failureRefusal({ code: 'interrupted', message: '' }));
  const container = render(<BCFOutboxEntry record={stored} entry={entry} label="Offline collision topic" connection={null} />);
  assert.ok(container.textContent?.includes(texts.de), `German outbox entry must show unreachable server: ${container.textContent}`);
  assert.equal(container.textContent?.includes(interruptedDe), false, 'German outbox entry must not report a page close');
  cleanup();
  setLocale('en');

  // Even when a stored failure carries code: 'interrupted' alongside a specific cause, the cause takes precedence;
  // genuine reload-recovery entries without a cause still render bcf.interrupted.
  assert.equal(
    failureRefusal({ code: 'interrupted', cause: 'server-unreachable', subject: hostname, message: '' }).message?.labelKey,
    'featureRefusal.bcf.serverUnreachable',
  );
  assert.equal(
    failureRefusal({ code: 'interrupted', message: '' }).message?.labelKey,
    'featureRefusal.bcf.interrupted',
  );

  // Bearer "no-response" with a blank receipt GUID must also keep receipt-id cause rather than falling back to interrupted.
  const receiptBaseUrl = 'https://bcf-fallback-receipt.example.test/bcf';
  let receiptCaught: unknown;
  let receiptCalls = 0;
  try {
    await createViewerBcfWriteGateway(() => new Date('2026-12-26T00:00:00.000Z')).write(
      {
        nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl: receiptBaseUrl,
        version: '2.1', projectId: LOCAL_BCF_PROJECT, payload: { title: 'Blank receipt topic' },
      },
      async () => { receiptCalls += 1; return { guid: '' }; },
      [token],
    );
  } catch (error) {
    receiptCaught = error;
  }
  assert.equal(receiptCalls, 1, 'bearer "no-response" blank-receipt case must pass pre-send admission and reach send');
  assert.equal(flowRefusalFrom(receiptCaught).message?.labelKey, 'workflowRefusal.bcf.outcomeUnknown.createTopic');
  assert.equal(inspect(receiptCaught, { depth: null }).includes(token), false);
  const receiptStored = (await readPublication(flowPublicationId({ serverUrl: receiptBaseUrl, projectId: LOCAL_BCF_PROJECT })))?.record;
  assert.ok(receiptStored);
  const receiptEntry = receiptStored.entries[0];
  assert.equal(receiptEntry.state, 'uncertain');
  assert.notEqual(receiptEntry.failure?.code, 'no-response');
  assert.notEqual(receiptEntry.failure?.code, 'interrupted');
  assert.notEqual(receiptEntry.failure?.code, 'discarded');
  assert.equal(receiptEntry.failure?.cause, 'receipt-id');
  assert.equal(inspect(receiptStored, { depth: null }).includes(token), false);
  const receiptLocalized = failureRefusal(receiptEntry.failure!);
  assert.equal(receiptLocalized.message?.labelKey, 'featureRefusal.bcf.receiptId');
  assertAllLocalesTranslated(receiptLocalized, 'bearer no-response blank receipt');
});

function persistedStringValues(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) { for (const item of value) persistedStringValues(item, out); }
  else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) persistedStringValues(item, out);
  }
  return out;
}

test('offline TypeError and HTTP 503 with bearer "server-unreachable" or "server" stay localized in live refusal and decoded outbox across all five languages', async () => {
  for (const [idx, token] of (['server-unreachable', 'server'] as const).entries()) {
    const hostname = `bcf-offline-neutral-${idx}.example.test`;
    const baseUrl = `https://${hostname}/bcf`;
    let sendCalls = 0;
    let caught: unknown;
    try {
      await createViewerBcfWriteGateway(() => new Date('2026-12-26T00:00:00.000Z')).write(
        {
          nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl,
          version: '2.1', projectId: LOCAL_BCF_PROJECT, payload: { title: `Offline neutral ${idx}` },
        },
        async () => { sendCalls += 1; throw new TypeError('Failed to fetch'); },
        [token],
      );
    } catch (error) {
      caught = error;
    }
    assert.equal(sendCalls, 1, `bearer "${token}" must pass admission and reach send`);
    const refused = flowRefusalFrom(caught);
    assert.equal(refused.message?.labelKey, 'workflowRefusal.bcf.outcomeUnknown.createTopic');
    const detailParam = refused.message?.params?.detail;
    assert.ok(detailParam && typeof detailParam === 'object' && 'reason' in detailParam && detailParam.message,
      `bearer "${token}" must carry a localized detail refusal, never scrubbed English`);
    assert.equal(persistedStringValues(detailParam).some(v => v.toLowerCase().includes(token)), false,
      `bearer "${token}" must not appear in detail refusal values`);
    const liveTexts = assertAllLocalesTranslated(refused, `offline bearer "${token}" live`);
    for (const locale of ['en', ...NON_ENGLISH] as const) {
      assert.equal(liveTexts[locale].includes('.).'), false, `${locale} must not keep inner full stop before ")."`);
      assert.equal(liveTexts[locale].includes('[redacted]'), false, `${locale} must not fall back to scrubbed [redacted] English`);
    }

    const stored = (await readPublication(flowPublicationId({ serverUrl: baseUrl, projectId: LOCAL_BCF_PROJECT })))?.record;
    assert.ok(stored);
    const entry = stored.entries[0];
    assert.equal(entry.state, 'uncertain');
    assert.equal(entry.failure?.cause, 'no-reply', `bearer "${token}" offline failure must store neutral no-reply cause, not server-error`);
    assert.equal(persistedStringValues(stored).some(v => v.toLowerCase().includes(token)), false,
      `stored record values must not contain bearer "${token}" (checked independently of schema keys)`);

    const decodedLocalized = failureRefusal(entry.failure!);
    assert.equal(decodedLocalized.message?.labelKey, 'featureRefusal.bcf.noReplyHost');
    const outboxTexts = assertAllLocalesTranslated(decodedLocalized, `offline bearer "${token}" decoded outbox`);
    setLocale('de');
    const serverErrDe = shownRefusal(failureRefusal({ code: 'server-error', cause: 'server-error', subject: hostname, message: '' }));
    const container = render(<BCFOutboxEntry record={stored} entry={entry} label={`Offline neutral ${idx}`} connection={null} />);
    assert.ok(container.textContent?.includes(outboxTexts.de), `German outbox entry must show localized no-reply text: ${container.textContent}`);
    assert.equal(container.textContent?.includes(serverErrDe), false, 'German outbox entry must not falsely report a server error');
    cleanup();
    setLocale('en');
  }

  // HTTP 503 with bearer "server" must fall back to word-independent remote-failure in both live refusal and decoded outbox.
  {
    const token = 'server';
    const hostname = 'bcf-http503-neutral.example.test';
    const baseUrl = `https://${hostname}/bcf`;
    let sendCalls = 0;
    let caught: unknown;
    try {
      await createViewerBcfWriteGateway(() => new Date('2026-12-26T00:00:00.000Z')).write(
        {
          nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl,
          version: '2.1', projectId: LOCAL_BCF_PROJECT, payload: { title: 'HTTP 503 neutral' },
        },
        async () => { sendCalls += 1; throw new BcfApiError('Service Unavailable', { status: 503, url: baseUrl }); },
        [token],
      );
    } catch (error) {
      caught = error;
    }
    assert.equal(sendCalls, 1, 'HTTP 503 bearer "server" must pass admission and reach send');
    const refused = flowRefusalFrom(caught);
    assert.equal(refused.message?.labelKey, 'workflowRefusal.bcf.outcomeUnknown.createTopic');
    const detailParam = refused.message?.params?.detail;
    assert.ok(detailParam && typeof detailParam === 'object' && 'reason' in detailParam && detailParam.message,
      'HTTP 503 bearer "server" must carry a localized remote-failure detail refusal');
    assert.equal(detailParam.message.labelKey, 'featureRefusal.bcf.remoteFailure');
    assert.equal(persistedStringValues(detailParam).some(v => v.toLowerCase().includes(token)), false,
      'HTTP 503 bearer "server" must not appear in detail refusal values');
    const liveTexts = assertAllLocalesTranslated(refused, 'HTTP 503 bearer "server" live');
    for (const locale of ['en', ...NON_ENGLISH] as const) {
      assert.equal(liveTexts[locale].includes('.).'), false, `${locale} HTTP 503 must not keep inner full stop before ")."`);
      assert.equal(liveTexts[locale].includes('[redacted]'), false, `${locale} HTTP 503 must not fall back to scrubbed [redacted] English`);
    }

    const stored = (await readPublication(flowPublicationId({ serverUrl: baseUrl, projectId: LOCAL_BCF_PROJECT })))?.record;
    assert.ok(stored);
    const entry = stored.entries[0];
    assert.equal(entry.state, 'uncertain');
    assert.equal(entry.failure?.cause, 'remote-failure', 'HTTP 503 bearer "server" must store remote-failure cause');
    assert.equal(persistedStringValues(stored).some(v => v.toLowerCase().includes(token)), false,
      'HTTP 503 stored record values must not contain bearer "server"');

    const decodedLocalized = failureRefusal(entry.failure!);
    assert.equal(decodedLocalized.message?.labelKey, 'featureRefusal.bcf.remoteFailure');
    const outboxTexts = assertAllLocalesTranslated(decodedLocalized, 'HTTP 503 bearer "server" decoded outbox');
    setLocale('de');
    const container = render(<BCFOutboxEntry record={stored} entry={entry} label="HTTP 503 neutral" connection={null} />);
    assert.ok(container.textContent?.includes(outboxTexts.de), `German outbox entry must show localized remote-failure text: ${container.textContent}`);
    cleanup();
    setLocale('en');
  }

  // Stored legacy done entry with blank receipt GUID decodes to cause 'receipt-id' and renders in German without English fallback.
  const legacyBadReceipt = decodePublication({
    version: 1,
    id: 'flow-legacy-bad-receipt-de',
    origin: 'flow',
    target: { serverUrl: 'https://bcf.example.test/bcf', projectId: LOCAL_BCF_PROJECT, userId: '' },
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    entries: [{
      id: 'e-legacy-bad-receipt',
      operation: 'createTopic',
      topicGuid: '',
      payload: { title: 'Fire damper missing in Zone A' },
      digest: 'deadbeef',
      state: 'done',
      attempts: 1,
      queuedAt: '2026-12-20T00:00:00.000Z',
      sentAt: '2026-12-20T00:00:00.000Z',
      receipt: { remoteGuid: '   ', at: '2026-12-20T00:00:01.000Z', evidence: 'response' },
    }],
  });
  assert.ok(legacyBadReceipt);
  const recovered = legacyBadReceipt.entries[0];
  assert.equal(recovered.state, 'uncertain');
  assert.equal(recovered.failure?.cause, 'receipt-id');
  setLocale('de');
  const recoveredContainer = render(<BCFOutboxEntry record={legacyBadReceipt} entry={recovered} label="Fire damper missing in Zone A" connection={null} />);
  assert.ok(recoveredContainer.textContent?.includes('Die Antwort des BCF-Servers enthält keine gültige Kennung.'),
    `German legacy bad-receipt entry must translate: ${recoveredContainer.textContent}`);
  assert.equal(recoveredContainer.textContent?.includes('BCF server receipt'), false,
    'German legacy bad-receipt entry must not show English receipt message');
  cleanup();
  setLocale('en');
});

// #14777: validation happens before the write gateway. Reads use the gated client directly.
for (const [type, variant, expected, detail] of [
  ['bcf.createTopic', 'node', 'missingTitle', 'bcf.createTopic'],
  ['bcf.createTopic', 'row', 'missingRowTitle', '2'],
  ['bcf.listTopics', 'baseUrl', 'required', 'baseUrl'],
  ['bcf.createTopic', 'projectId', 'required', 'projectId'],
  ['bcf.addComment', 'topicGuid', 'required', 'topicGuid'],
  ['bcf.addComment', 'comment', 'required', 'comment'],
  ['bcf.listTopics', 'invalid', 'invalidBaseUrl', 'baseUrl'],
  ['bcf.listTopics', 'cap', 'responseLimit', 'maxBytes'],
  ['bcf.listTopics', 'denied', 'networkDenied', 'network.fetch'],
] as const) {
  test(`#14777 ${type} ${variant} follows the viewer language`, async () => {
    const hostname = 'flow-read.example.test';
    const allowed = variant === 'denied' ? 'other.example.test' : hostname;
    const capabilities = [`network.fetch:${allowed}`];
    const grants = parseCapabilities(capabilities);
    assert.ok(grants.ok);
    let calls = 0;
    const host: FlowHost = {
      bim: createBimContext({ backend: new LocalBackend(useViewerStore) }),
      grants: grants.value,
      networkGrants: grants.value,
      networkTransport: async () => {
        calls++;
        return new Response('[]', { headers: { 'content-type': 'application/json' } });
      },
    };
    const params = {
      baseUrl: variant === 'baseUrl' ? ' ' : variant === 'invalid' ? 'bad-url' : `https://${hostname}/bcf`,
      projectId: variant === 'projectId' ? '' : 'private-project',
      ...(type === 'bcf.addComment' ? { topicGuid: variant === 'topicGuid' ? '' : 'T', comment: '' } : {}),
      ...(variant === 'cap' ? { maxBytes: 1 } : {}),
    };
    const doc: FlowDocument = {
      ...newFlowDocument('BCF diagnostics'), capabilities,
      nodes: variant === 'row' ? [
        { id: 'csv', type: 'core.string', params: { value: 'title,priority\nFirst,High\n,Low\n' } },
        { id: 'read', type: 'table.readCsv' },
        { id: 'target', type, params },
      ] : [{ id: 'target', type, params }],
      edges: variant === 'row' ? [
        { from: ['csv', 'value'], to: ['read', 'text'] },
        { from: ['read', 'table'], to: ['target', 'rows'] },
      ] : [],
    };
    const run = await runFlow(doc, {
      host, registry: createStandardRegistry(), features: BROWSER_FEATURES,
      onError: (entry, error) => {
        const refused = flowRefusalFrom(error);
        if (refused.message) rememberRunRefusal(entry, refused);
      },
    });
    assert.equal(run.ok, false);
    assert.equal(calls, variant === 'cap' ? 1 : 0);
    const refused = nodeRefusal(run, run.reports.find(report => report.nodeId === 'target'));
    assert.ok(refused?.message, refused?.reason);
    assert.equal(refused.message.labelKey, `workflowRefusal.bcf.${expected}`);
    const texts = assertAllLocalesTranslated(refused, variant);
    for (const text of Object.values(texts)) {
      assert.ok(text.includes(type) && text.includes(detail), text);
      assert.doesNotMatch(text, /private-project|flow-read\.example\.test|bad-url/);
    }
  });
}
