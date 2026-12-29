/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CheckpointError } from '@ifc-lite/flow/checkpoint';
import { runFlow, type NodeAvailability, type FlowDocument } from '@ifc-lite/flow';
import { registerLocale, setLocale } from '@/i18n';
import de from '@/i18n/locales/de';
import fr from '@/i18n/locales/fr';
import italian from '@/i18n/locales/it';
import { shownRefusal } from '@/lib/refusal';
import { detailedFlowRefusal, flowError, flowRefusal, flowRefusalFrom, parsedForFlow, unavailableNodes } from './flow-refusals';
import { logRefusal, nodeRefusal, rememberRunRefusal } from './run-refusals';
import { flowRegistry } from './runner';
import { flowStorageProblems } from './storage-problems';
import { newFlowDocument } from './persistence';
import { startWorkflowRun, WorkflowBusy, WorkflowResourceError } from './run-session';

registerLocale('de', de);
registerLocale('fr', fr);
registerLocale('it', italian);

const node = (extra: Partial<NodeAvailability>): NodeAvailability => ({ nodeId: 'n1', type: 'x.y', status: 'unavailable', reasons: ['backend feature "ai" is not available'], ...extra } as NodeAvailability);

describe('why a workflow run failed', () => {
  afterEach(() => setLocale('en'));

  it('keeps English for scripts and follows the language where it is shown', async () => {
    const refused = flowError('noMatch', { selector: 'A*' });
    setLocale('de');
    assert.equal(refused.message, 'No model matches A*');
    assert.equal(flowRefusal('noMatch', { selector: 'A*' }).reason, 'No model matches A*');
    const german = shownRefusal(refused.refusal);
    assert.notEqual(german, refused.message);
    setLocale('fr');
    assert.notEqual(shownRefusal(refused.refusal), german);
  });

  it('names a node that needs a model by its key, not by the words of the engine', () => {
    assert.equal(unavailableNodes([node({ type: 'ai.classify' })]).refusal.message?.labelKey, 'workflowRefusal.needsAi');
    assert.equal(unavailableNodes([node({ status: 'unknown', reasons: ['unknown node type'] })]).refusal.message?.labelKey, 'workflowRefusal.unknownNodes');
    const other = unavailableNodes([node({})]);
    assert.equal(other.refusal.message?.labelKey, 'workflowRefusal.unavailableNodes');
    assert.equal(other.message, 'n1: backend feature "ai" is not available', 'the English of the engine stays');
  });

  it('words what the run session, a checkpoint and a cancelled run throw', async () => {
    const run = startWorkflowRun();
    try { assert.throws(() => startWorkflowRun(), (error) => error instanceof WorkflowBusy && flowRefusalFrom(error).message?.labelKey === 'workflowRefusal.busy'); }
    finally { run.release(); }
    assert.equal(flowRefusalFrom(new WorkflowResourceError('files')).message?.labelKey, 'workflowRefusal.resource');
    assert.equal(flowRefusalFrom(new CheckpointError('not-owner', 'x')).message?.labelKey, 'workflowRefusal.review.not-owner');
    assert.equal(flowRefusalFrom(new DOMException('gone', 'AbortError')).message?.labelKey, 'workflowRefusal.cancelled');
    assert.deepEqual(flowRefusalFrom(new Error('a package sentence')), { reason: 'a package sentence' });
  });

  it('keeps the words of a parser as the English reason, and a refusal of its own as it is', () => {
    const parse = (error: Error) => () => parsedForFlow(() => { throw error; }, 'checkFile', { name: 'a.json' });
    assert.throws(parse(new Error('rules[0].id missing')), (error) => {
      const { reason, message } = flowRefusalFrom(error);
      return reason === 'rules[0].id missing' && message?.labelKey === 'workflowRefusal.checkFile';
    });
    const own = flowError('noModels');
    assert.throws(parse(own), (error) => error === own);
  });

  it('shows for a failed node what its host refused', async () => {
    const doc: FlowDocument = { ...newFlowDocument('Host'), nodes: [{ id: 'load', type: 'session.loadModels', params: {} }] };
    const registry = flowRegistry();
    const result = await runFlow(doc, { host: { automation: { loadModels: () => { throw flowError('noModels'); } }, grants: [] } as never, registry,
      onError: (entry, error) => rememberRunRefusal(entry, flowRefusalFrom(error)) });
    const report = result.reports[0];
    assert.equal(report.status, 'error', report.error);
    setLocale('it');
    const refused = nodeRefusal(result, report)!;
    assert.equal(refused.reason, report.error);
    if (report.error === flowRefusal('noModels').reason) assert.equal(shownRefusal(refused), shownRefusal(flowRefusal('noModels')));
    assert.equal(logRefusal({ nodeId: 'x', laneKey: null, level: 'error', message: 'engine words' }).reason, 'engine words');
  });

  it('has the same English for the store and for the catalogue', () => {
    for (const [name, { reason, message }] of Object.entries(flowStorageProblems)) assert.equal(shownRefusal({ reason: '', message }), reason, name);
  });

  it('says a refusal quoted in another one in the same language', async () => {
    const outer = flowRefusal('alsoNotFinalized', { reason: detailedFlowRefusal('raw details', 'noModels') });
    assert.ok(outer.reason.startsWith('raw details '));
    setLocale('de');
    assert.ok(shownRefusal(outer).startsWith(shownRefusal(flowRefusal('noModels'))));
  });
});
