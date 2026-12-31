/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useId, useState, useSyncExternalStore } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import type { ParametricScene } from '@ifc-lite/ifcx';
import { Button } from '@/components/ui/button';
import { CollapsibleContent } from '@/components/ui/collapsible';
import { registerEnglish, useTranslation } from '@/i18n';
import { paramPanelEn } from '@/i18n/catalogues/param-panel.en';
import { isMutationDenialReason, mutationDenialKey } from '@/store/mutation-permission';
import { grouped } from '@/lib/param-panel/definition';
import { notesOf, type PanelText } from '@/lib/param-panel/panel-text';
import type { PanelSession, PanelStatus } from '@/lib/param-panel/session';
import { INSPECTOR_ROWS, INSPECTOR_SECTION, INSPECTOR_SUBHEADING, InspectorSectionTrigger } from '../properties/inspector-ui';
import { PersistentCollapsible } from '../properties/PersistentCollapsible';
import { NoteLine, ParamInputField } from './ParamInputField';
import { useParamPanelSession, type ParamPanelProps } from './useParamPanelSession';
import { RowChooser } from './RowChooser';

registerEnglish(paramPanelEn);

/** The inputs of the selected parametric occurrence. A change is a preview: another selection ends it, and so does closing the section. */
export function ParamPanel(props: ParamPanelProps) {
  const { t } = useTranslation();
  if (!props.scene.expressIds.has(props.expressId)) return null;
  return (
    <PersistentCollapsible id="param-panel" className={INSPECTOR_SECTION}>
      <InspectorSectionTrigger icon={<SlidersHorizontal aria-hidden className="size-3.5 shrink-0" />} title={t('paramPanel.title')} />
      {/* Unmounts what it holds when it closes. */}
      <CollapsibleContent className={INSPECTOR_ROWS}><OpenPanel {...props} /></CollapsibleContent>
    </PersistentCollapsible>
  );
}

function OpenPanel(props: ParamPanelProps) {
  const { t, locale } = useTranslation();
  const opened = useParamPanelSession(props);
  if (!opened) return null;
  const { modelId, expressId, scene } = props;
  const { occurrence, session, error } = opened;
  const { fault, pin } = occurrence;
  const text: PanelText = { t, locale, materialName: scene.materialName };
  return (
    <>
      {error !== undefined && <p className="px-3 py-1.5 text-xs">{t('paramPanel.unreadable', { reason: error })}</p>}
      {fault && error === undefined && (
        <p className="px-3 py-1.5 text-xs">
          {!occurrence.definitionJson ? t('paramPanel.fault.unresolved', { definition: pin.definition })
            : fault.code === 'sharedUse' ? t('paramPanel.fault.sharedUse')
            : fault.code === 'authoredChild' ? t('paramPanel.fault.authoredChild') : t('paramPanel.fault.other', { reason: fault.message })}
        </p>
      )}
      {session && <PanelInputs key={`${modelId}:${expressId}`} session={session} scene={scene} text={text} />}
    </>
  );
}

function PanelInputs({ session, scene, text }: { session: PanelSession; scene: ParametricScene; text: PanelText }) {
  const id = useId();
  const state = useSyncExternalStore(session.subscribe, session.getState);
  // Remount only fields the row replaces. Unrelated fields keep their typed text and validation state.
  const [replaced, setReplaced] = useState(() => new Map<string, number>());
  function replaceFields(ids: string[]) {
    setReplaced(previous => {
      const next = new Map(previous);
      for (const input of ids) next.set(input, (previous.get(input) ?? 0) + 1);
      return next;
    });
  }
  const { t } = text;
  const { definition, occurrence: { type } } = session;
  const { draft } = state;
  const dirty = draft?.dirty ?? state.changed;
  const refresh = () => replaceFields(definition.inputs.map(input => input.id));
  const button = 'h-auto min-h-8 max-w-full whitespace-normal break-words py-1 text-left';
  const { byInput, linked, invalid, rest } = notesOf(definition, state, text);
  const groups = grouped(definition.inputs.filter((input) => !state.report?.hidden.includes(input.id)));
  const typeLocked = definition.inputs.some((input) => session.lock(input) === 'type');
  const typeName = type && (type.name ?? type.row);
  const notesId = (input: string) => `${id}-${input}`;
  return (
    <>
      <p className="break-words px-3 py-1 text-2xs text-muted-foreground">
        {t('paramPanel.definition', { id: definition.id, version: definition.version })}
        {typeLocked && <span className="block">{typeName ? t('paramPanel.typeLock', { name: typeName }) : t('paramPanel.typeLockUnnamed')}</span>}
      </p>
      <fieldset className="m-0 min-w-0 border-0 p-0" disabled={draft?.busy}>
        {session.tables.map((table) => (
          <RowChooser
            key={table.name} table={table} session={session} state={state} types={scene.types} text={text}
            onChoose={(values) => { session.set(values); replaceFields(Object.keys(values)); }}
          />
        ))}
        {groups.map(({ group, inputs }) => (
          <fieldset key={group ?? ''} className="m-0 min-w-0 border-0 p-0" aria-label={group ?? (groups.length > 1 ? t('paramPanel.group.other') : t('paramPanel.title'))}>
            {groups.length > 1 && <p className={`${INSPECTOR_SUBHEADING} px-3 pt-1.5`}>{group ?? t('paramPanel.group.other')}</p>}
            {inputs.map((input) => (
              <ParamInputField
                key={`${input.id}:${replaced.get(input.id) ?? 0}`} input={input} values={state.values} lock={session.lock(input)} text={text}
                notes={byInput.get(input.id) ?? []} notesId={notesId(input.id)} linkedNotes={[...linked.get(input.id) ?? []].map(notesId)}
                unreadable={state.unreadable.get(input.id)} invalid={invalid.has(input.id)}
                onTyping={session.typing}
                onChange={(value) => session.set({ [input.id]: value })} onUnreadable={(typed) => session.setUnreadable(input.id, typed)}
              />
            ))}
          </fieldset>
        ))}
      </fieldset>
      <div className="px-3 py-1.5 text-xs">
        {rest.map((note) => <NoteLine key={note.key} note={note} />)}
        {!session.occurrence.fault && (
          <output className="block" data-param-status={state.status.is} data-param-view={state.view}>
            <span className="block text-muted-foreground">{
              draft?.busy ? t('paramPanel.applying')
                : draft?.saved && !dirty && state.status.is === 'shown' ? t('paramPanel.applied')
                : statusText(state.status, text)
            }</span>
            {(state.view === 'earlier' || (state.view === 'file' && state.changed)) && (
              <span className="block font-medium text-foreground">{t(state.view === 'file' ? 'paramPanel.view.file' : 'paramPanel.view.earlier')}</span>
            )}
          </output>
        )}
        {draft?.error && (
          <p className="mt-1 break-words font-medium" role="alert">{t('paramPanel.applyError', {
            reason: isMutationDenialReason(draft.error) ? t(mutationDenialKey(draft.error)) : draft.error,
          })}</p>
        )}
        {draft && (dirty || draft.saved) && <p className="mt-1 text-muted-foreground">{t('paramPanel.local')}</p>}
        {!session.occurrence.fault && (dirty || draft?.undo) && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {draft && dirty && (
              <Button type="button" size="sm" className={button} disabled={!draft.ready} onClick={() => void session.apply()}>
                {t('paramPanel.apply')}
              </Button>
            )}
            {dirty && (
              <Button type="button" variant="outline" size="sm" className={button} onClick={() => { session.reset(); refresh(); }}>
                {t(draft?.busy ? 'paramPanel.cancel' : draft?.saved ? 'paramPanel.restoreDraft' : 'paramPanel.reset')}
              </Button>
            )}
            {!dirty && draft?.undo && (
              <Button type="button" variant="outline" size="sm" className={button} disabled={draft.busy} onClick={() => void session.undo().then(refresh)}>
                {t('paramPanel.undo')}
              </Button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function statusText(status: PanelStatus, { t }: PanelText): string {
  if (status.is === 'stopped' || status.is === 'failed') return t(`paramPanel.status.${status.is}`, { reason: status.message });
  return t(`paramPanel.status.${status.is}`);
}
