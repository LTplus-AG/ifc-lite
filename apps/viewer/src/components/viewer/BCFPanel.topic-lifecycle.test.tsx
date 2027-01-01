/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted behavioral tests for BCFPanel topic and project lifecycle:
 * - Creating a topic auto-initializes a project named from the model stem
 * - Editing a topic updates metadata and activeTopicId change clears the edit form (#1461)
 * - Adding comments and deleting the active topic updates store and view
 * - Capture-include summary de-duplicates scalar and multi-select entity IDs
 */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createBCFProject, createBCFTopic } from '@ifc-lite/bcf';
import { cleanup, click, render, settle, type, waitFor } from '@/test/render.js';
import { resolve } from '@/i18n/registry.js';
import { clearGlobalRefs } from '@/hooks/useBCF.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store/index.js';
import { BCFPanel } from './BCFPanel.js';

installLayout();

function resetBcfState(): void {
  useViewerStore.setState({
    models: new Map(),
    activeModelId: null,
    bcfProject: null,
    activeTopicId: null,
    bcfError: null,
    bcfLoading: false,
    bcfAuthor: 'user@example.com',
    selectedEntityId: null,
    selectedEntityIds: new Set(),
    hiddenEntities: new Set(),
    isolatedEntities: null,
    clashSelectedId: null,
    clashHighlightColors: null,
  });
}

afterEach(() => {
  cleanup();
  clearGlobalRefs();
  resetBcfState();
});

describe('BCFPanel — topic and project lifecycle', () => {
  it('uses an h3 for Set Author under the empty BCF panel title (#13381)', () => {
    resetBcfState();
    const ui = render(<BCFPanel onClose={() => {}} />);
    assert.equal(ui.querySelector('h2')?.textContent, resolve('bcf.panel.title'));
    const overflow = ui.querySelector('[data-panel-overflow]');
    assert.ok(overflow, 'the empty panel has a More actions menu');
    act(() => overflow.dispatchEvent(new window.PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, button: 0, pointerType: 'mouse',
    })));
    const setAuthor = document.querySelector('[data-panel-action="bcf-author"]');
    assert.ok(setAuthor, 'Set Author is in the panel actions');
    click(setAuthor);
    assert.equal(ui.querySelector('h3')?.textContent, resolve('bcf.panel.setAuthorHeading'));
  });

  it('opens the form when a selected element asks for an issue, once', async () => {
    useViewerStore.setState({ bcfTopicFormRequested: true });
    const first = render(<BCFPanel onClose={() => {}} />);
    await settle();
    assert.ok(first.querySelector('#title'), 'the form is open');
    assert.equal(useViewerStore.getState().bcfTopicFormRequested, false, 'the request is taken back');
    cleanup();

    const again = render(<BCFPanel onClose={() => {}} />);
    await settle();
    assert.equal(again.querySelector('#title'), null, 'the next opening shows the list');
  });

  it('keeps an issue that is being edited when another one is asked for', async () => {
    const project = createBCFProject({ name: 'Tower_Topics' });
    const topic = createBCFTopic({ title: 'Initial issue', author: 'alice@example.test' });
    project.topics.set(topic.guid, topic);
    useViewerStore.setState({ bcfProject: project, activeTopicId: topic.guid });
    const ui = render(<BCFPanel onClose={() => {}} />);
    click(ui.querySelector(`button[aria-label="${resolve('bcf.topicDetail.editTopic')}"]`)!);
    type(ui.querySelector<HTMLTextAreaElement>('#description')!, 'not saved yet');
    act(() => useViewerStore.setState({ bcfTopicFormRequested: true }));
    await settle();
    assert.equal(ui.querySelector<HTMLTextAreaElement>('#description')?.value, 'not saved yet');
    assert.equal(useViewerStore.getState().bcfTopicFormRequested, false, 'the request is taken back');
  });

  it('creates a topic and derives the project name from the first loaded model stem', async () => {
    clearGlobalRefs();
    useViewerStore.setState({
      ...fixtureModels(fixtureModel('Tower.ifc')),
      bcfProject: null,
      activeTopicId: null,
      bcfAuthor: 'alice@example.test',
      bcfError: null,
      bcfLoading: false,
      selectedEntityId: null,
      selectedEntityIds: new Set(),
      hiddenEntities: new Set(),
      isolatedEntities: null,
    });

    const ui = render(<BCFPanel onClose={() => {}} />);
    const newTopicBtn = ui.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('bcf.topicList.newTopicAria')}"]`,
    );
    assert.ok(newTopicBtn, 'topic list renders the New topic trigger');
    click(newTopicBtn);

    const titleInput = ui.querySelector<HTMLInputElement>('#title');
    const descInput = ui.querySelector<HTMLTextAreaElement>('#description');
    assert.ok(titleInput && descInput, 'create form mounts title and description fields');
    type(titleInput, 'Check beam clash');
    type(descInput, 'Level 2');

    const form = titleInput.closest('form');
    assert.ok(form, 'title input belongs to topic create form');
    act(() => {
      form.requestSubmit();
    });

    await waitFor(
      () => (useViewerStore.getState().bcfProject?.topics.size ?? 0) === 1,
      'created topic is stored on bcfProject',
    );

    const state = useViewerStore.getState();
    assert.equal(state.bcfProject?.name, 'Tower_Topics');
    const [created] = [...state.bcfProject!.topics.values()];
    assert.equal(created.title, 'Check beam clash');
    assert.equal(created.description, 'Level 2');
    assert.equal(created.creationAuthor, 'alice@example.test');
    assert.equal(ui.querySelector('#title'), null, 'create form unmounts after submit');
  });

  it('edits the active topic in place and dismisses the edit form when activeTopicId changes (#1461)', () => {
    const project = createBCFProject({ name: 'Tower_Topics' });
    const t1 = createBCFTopic({ title: 'Initial issue', author: 'alice@example.test' });
    const t2 = createBCFTopic({ title: 'Second issue', author: 'alice@example.test' });
    project.topics.set(t1.guid, t1);
    project.topics.set(t2.guid, t2);

    useViewerStore.setState({
      ...fixtureModels(fixtureModel('Tower.ifc')),
      bcfProject: project,
      activeTopicId: t1.guid,
      bcfAuthor: 'bob@example.test',
      bcfError: null,
      bcfLoading: false,
      selectedEntityId: null,
      selectedEntityIds: new Set(),
      hiddenEntities: new Set(),
      isolatedEntities: null,
    });

    const ui = render(<BCFPanel onClose={() => {}} />);
    const editBtn = ui.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('bcf.topicDetail.editTopic')}"]`,
    );
    assert.ok(editBtn, 'detail view renders the Edit topic action');
    click(editBtn);

    const titleInput = ui.querySelector<HTMLInputElement>('#title');
    assert.equal(titleInput?.value, 'Initial issue');
    type(titleInput!, 'Updated title');
    act(() => {
      titleInput!.closest('form')!.requestSubmit();
    });

    const updated = useViewerStore.getState().bcfProject?.topics.get(t1.guid);
    assert.equal(updated?.title, 'Updated title');
    assert.equal(updated?.modifiedAuthor, 'bob@example.test');
    assert.equal(ui.querySelector('#title'), null, 'edit form unmounts after saving');

    const reopenEditBtn = ui.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('bcf.topicDetail.editTopic')}"]`,
    );
    assert.ok(reopenEditBtn);
    click(reopenEditBtn);
    assert.ok(ui.querySelector('#title'), 'edit form reopens before switching topic');

    act(() => {
      useViewerStore.setState({ activeTopicId: t2.guid });
    });

    assert.equal(ui.querySelector('#title'), null, 'switching activeTopicId dismisses the edit form');
    assert.ok(ui.textContent?.includes('Second issue'), 'detail view displays the newly active topic');
  });

  it('adds a comment and deletes the active topic after confirmation', () => {
    const project = createBCFProject({ name: 'Tower_Topics' });
    const topic = createBCFTopic({ title: 'Inspect opening', author: 'alice@example.test' });
    project.topics.set(topic.guid, topic);

    useViewerStore.setState({
      ...fixtureModels(fixtureModel('Tower.ifc')),
      bcfProject: project,
      activeTopicId: topic.guid,
      bcfAuthor: 'carol@example.test',
      bcfError: null,
      bcfLoading: false,
      selectedEntityId: null,
      selectedEntityIds: new Set(),
      hiddenEntities: new Set(),
      isolatedEntities: null,
    });

    const ui = render(<BCFPanel onClose={() => {}} />);
    const commentInput = ui.querySelector<HTMLInputElement>(
      `input[aria-label="${resolve('bcf.topicDetail.commentInputLabel')}"]`,
    );
    assert.ok(commentInput, 'detail view renders comment input');
    type(commentInput, 'Check slab edge');

    const sendBtn = ui.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('bcf.topicDetail.sendCommentAria')}"]`,
    );
    assert.ok(sendBtn && !sendBtn.disabled, 'send comment button is enabled once text is entered');
    click(sendBtn);

    const afterComment = useViewerStore.getState().bcfProject?.topics.get(topic.guid);
    assert.equal(afterComment?.comments.length, 1);
    assert.equal(afterComment?.comments[0]?.comment, 'Check slab edge');
    assert.equal(afterComment?.comments[0]?.author, 'carol@example.test');

    const deleteBtn = ui.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('bcf.topicDetail.deleteTopicAria')}"]`,
    );
    assert.ok(deleteBtn, 'detail view renders delete topic trigger');
    click(deleteBtn);

    const deleteLabel = resolve('common.delete');
    const confirmDeleteBtn = [...ui.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === deleteLabel,
    );
    assert.ok(confirmDeleteBtn, 'delete confirmation button renders');
    click(confirmDeleteBtn);

    assert.equal(useViewerStore.getState().bcfProject?.topics.size, 0);
    assert.equal(useViewerStore.getState().activeTopicId, null);
  });

  describe('switching to another topic while one is open', () => {
    // A marker in the model, a search result or a review link switches topics without going back to the list.
    function openFirstOfTwo() {
      const project = createBCFProject({ name: 'Tower_Topics' });
      const [first, second] = ['First issue', 'Second issue'].map((title) => createBCFTopic({ title, author: 'alice@example.test' }));
      for (const topic of [first, second]) project.topics.set(topic.guid, topic);
      useViewerStore.setState({ bcfProject: project, activeTopicId: first.guid });
      const ui = render(<BCFPanel onClose={() => {}} />);
      return { ui, switchTopic: () => act(() => useViewerStore.getState().setActiveTopic(second.guid)) };
    }

    it('closes the delete question, so it cannot delete the other topic', () => {
      const { ui, switchTopic } = openFirstOfTwo();
      const question = resolve('bcf.topicDetail.deleteConfirmTitle');
      const trigger = ui.querySelector(`button[aria-label="${resolve('bcf.topicDetail.deleteTopicAria')}"]`);
      assert.ok(trigger, 'the first topic offers Delete');
      click(trigger);
      assert.equal(ui.textContent?.includes(question), true, 'the question is open for the first topic');

      switchTopic();
      assert.equal(ui.textContent?.includes('Second issue'), true, 'the second topic is shown');
      assert.equal(ui.textContent?.includes(question), false, 'no delete question for the second topic');
      assert.equal(useViewerStore.getState().bcfProject?.topics.size, 2);
    });

    it('does not offer the typed comment on the other topic', () => {
      const { ui, switchTopic } = openFirstOfTwo();
      const input = () => ui.querySelector<HTMLInputElement>(`input[aria-label="${resolve('bcf.topicDetail.commentInputLabel')}"]`);
      const typed = input();
      assert.ok(typed, 'the first topic has a comment field');
      type(typed, 'Meant for the first issue');
      assert.equal(input()?.value, 'Meant for the first issue');

      switchTopic();
      assert.equal(ui.textContent?.includes('Second issue'), true, 'the second topic is shown');
      assert.equal(input()?.value, '');
    });
  });

  it('de-duplicates overlapping scalar and multi-select entity IDs in capture summary', () => {
    const project = createBCFProject({ name: 'Tower_Topics' });
    const topic = createBCFTopic({ title: 'Selection check', author: 'alice@example.test' });
    project.topics.set(topic.guid, topic);

    useViewerStore.setState({
      ...fixtureModels(fixtureModel('Tower.ifc')),
      bcfProject: project,
      activeTopicId: topic.guid,
      bcfAuthor: 'alice@example.test',
      bcfError: null,
      bcfLoading: false,
      selectedEntityId: 42,
      selectedEntityIds: new Set([42]),
      hiddenEntities: new Set(),
      isolatedEntities: null,
    });

    const ui = render(<BCFPanel onClose={() => {}} />);
    const expected = resolve('bcf.topicDetail.selectedObjects', { count: 1 });
    const duplicateCount = resolve('bcf.topicDetail.selectedObjects', { count: 2 });
    assert.ok(ui.textContent?.includes(expected), `expected "${expected}" in capture summary`);
    assert.equal(
      ui.textContent?.includes(duplicateCount),
      false,
      `did not expect "${duplicateCount}" when scalar and set share entity 42`,
    );
  });
});
