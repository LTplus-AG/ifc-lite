/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Editor for ifcx-param definitions (LTplus-AG/ifcx-param#34): open a JSON
 * file or a copy of a definition the loaded model embeds, edit the text, and
 * see the evaluator's load errors where they are. It only writes files a
 * person saves; placing a definition in a model is not part of it.
 */

import { useEffect, useRef, useState } from 'react';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { Braces } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { useTranslation } from '@/i18n';
import { downloadFile, sanitizeFilename } from '@/lib/export/download';
import { createDefinitionChecker } from '@/lib/param-definition/check-client';
import { DEFINITION_BYTE_LIMIT, exceedsDefinitionLimit, type DefinitionMessage } from '@/lib/param-definition/check';
import { isDefinitionDirty, markDefinitionSaved, openDefinition, requestDefinition, setDefinitionText, useDefinitionSession } from '@/lib/param-definition/session';
import { CodeEditor } from '../CodeEditor';
import { CodePanelBar } from '../code-panel-bar';
import { definitionLanguage } from './definition-language';
import { DefinitionMessages, messageText } from './DefinitionMessages';
import { EmbeddedDefinitionsMenu } from './EmbeddedDefinitionsMenu';

export function DefinitionPanel() {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();
  const openId = useDefinitionSession((s) => s.openId);
  const name = useDefinitionSession((s) => s.name);
  const dirty = useDefinitionSession(isDefinitionDirty);
  const input = useRef<HTMLInputElement>(null);
  const view = useRef<EditorView | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);

  // A closed panel opens nothing: the document outlives it, and so would a slow read.
  useEffect(() => () => { requestDefinition(); }, []);

  async function replaceWith(isNewest: () => boolean, nextName: string, text: string, documents: string[] = []) {
    if (exceedsDefinitionLimit(text)) return setRefusal(t('paramDefinition.fileTooLarge', { name: nextName }));
    const open = useDefinitionSession.getState();
    if (isDefinitionDirty(open)) {
      const description = t('paramDefinition.replace.description', { name: open.name ?? '' });
      if (!await confirmDialog({ description, confirmLabel: t('paramDefinition.replace.confirm'), destructive: true })) return;
      if (!isNewest()) return;
    }
    setRefusal(null);
    openDefinition(nextName, text, documents);
  }

  async function openFile(file: File) {
    const isNewest = requestDefinition();
    if (file.size > DEFINITION_BYTE_LIMIT) return setRefusal(t('paramDefinition.fileTooLarge', { name: file.name }));
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    } catch {
      // swallow-ok: the person is told; there is nothing else to do with bytes that are not text
      if (isNewest()) setRefusal(t('paramDefinition.unreadable', { name: file.name }));
      return;
    }
    // A file chosen later wins, whichever is read first.
    if (isNewest()) await replaceWith(isNewest, file.name, text);
  }

  function save() {
    const open = useDefinitionSession.getState();
    if (open.name === null) return;
    downloadFile(open.text, sanitizeFilename(open.name), 'application/json');
    markDefinitionSaved();
  }

  function goTo({ from, to }: DefinitionMessage) {
    const editor = view.current;
    if (!editor) return;
    const end = editor.state.doc.length;
    editor.dispatch({
      selection: EditorSelection.single(Math.min(from, end), Math.min(to, end)),
      effects: EditorView.scrollIntoView(Math.min(from, end), { y: 'center' }),
    });
    editor.focus();
  }

  const openButton = <Button size="sm" variant="outline" onClick={() => input.current?.click()}>{t('paramDefinition.open')}</Button>;
  const modelMenu = <EmbeddedDefinitionsMenu onOpen={(...next) => void replaceWith(requestDefinition(), ...next)} />;

  return (
    <div className="flex h-full flex-col">
      <HiddenFileInput ref={input} accept=".json,application/json" aria-label={t('paramDefinition.open')} onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void openFile(file);
      }} />
      {name !== null && (
        <CodePanelBar>
          {openButton}
          {modelMenu}
          <Button size="sm" variant="outline" onClick={save}>{t('paramDefinition.save')}</Button>
          <span className="min-w-0 max-w-60 truncate text-xs font-medium" title={name}>{name}</span>
          {dirty && <span className="text-xs text-muted-foreground">{t('paramDefinition.unsaved')}</span>}
        </CodePanelBar>
      )}
      {refusal && <CodePanelBar><p role="alert" className="order-last basis-full py-1 text-xs font-medium">{refusal}</p></CodePanelBar>}
      {name === null
        ? <EmptyState className="min-h-0 flex-1" icon={<Braces />} title={t('paramDefinition.empty.title')}
            description={t('paramDefinition.empty.description')} action={<>{openButton}{modelMenu}</>} />
        : <>
            <div className="min-h-34 flex-1 overflow-hidden">
              <DefinitionEditor key={openId} onSave={save} onView={(next) => { view.current = next; }} />
            </div>
            <DefinitionMessages onSelect={goTo} />
          </>}
    </div>
  );
}

/** One per opened document: it owns the check worker and the undo history. */
function DefinitionEditor({ onSave, onView }: { onSave: () => void; onView: (view: EditorView | null) => void }) {
  const { t } = useTranslation();
  const text = useDefinitionSession((s) => s.text);
  const words = useRef(t);
  words.current = t;
  const [checker] = useState(createDefinitionChecker);
  useEffect(() => () => checker.dispose(), [checker]);
  const [language] = useState(() => definitionLanguage({
    checker, onView, label: t('paramDefinition.editor'), wording: (message) => messageText(words.current, message),
  }));
  return <CodeEditor className="h-full" value={text} onChange={setDefinitionText} onSave={onSave} language={language} />;
}
