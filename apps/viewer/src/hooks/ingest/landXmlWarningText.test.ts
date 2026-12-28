/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, it } from 'node:test';
import { registerLocale, setLocale } from '@/i18n/registry';
import de from '@/i18n/locales/de';
import { landXmlWarningText } from './landXmlWarningText.js';
import { surfaceWarnings, type LandXmlWarning } from './landXmlWarnings.js';

registerLocale('de', de);
after(() => setLocale('en'));

it('#14777 what a LandXML load left out is named in the language of the user, in the words of the parser where it has no text', () => {
  const warnings: LandXmlWarning[] = [
    ...surfaceWarnings('Bestand', 1, 2, true),
    { kind: 'outsideFrame', count: 3, km: 1000 },
    { kind: 'pipeLimit', limit: 10_000 },
    { kind: 'pipe', name: 'A1', id: 'pipe-1', problem: 'noDiameter' },
    { kind: 'pipe', name: 'A2', id: 'pipe-2', problem: { source: 'an authored endpoint Invert is invalid' } },
    { kind: 'pipeRefused', code: 'bad_invert', path: '/LandXML/Pipe', id: 'pipe-2', reason: 'an authored endpoint Invert is invalid' },
    'Unsupported Grid',
  ];
  assert.deepEqual(warnings.map(landXmlWarningText), [
    'Skipped 1 degenerate face in surface "Bestand"',
    'Skipped 2 faces in surface "Bestand" because their coordinate span exceeds render precision',
    'Skipped surface "Bestand" because it has no non-degenerate faces',
    'Skipped 3 LandXML surface components outside the 1000 km shared render-frame envelope',
    'Stopped LandXML pipe rendering after 10000 meshes; additional pipe meshes were omitted',
    'Skipped LandXML pipe A1 (pipe-1): Circular pipe is missing diameter',
    'Skipped LandXML pipe A2 (pipe-2): source semantic refusal: an authored endpoint Invert is invalid',
    'LandXML pipe refusal bad_invert at /LandXML/Pipe (pipe-2): an authored endpoint Invert is invalid',
    'Unsupported Grid',
  ]);
  setLocale('de');
  assert.deepEqual(warnings.map(landXmlWarningText), [
    'Oberfläche „Bestand“: 1 degenerierte Fläche ausgelassen',
    'Oberfläche „Bestand“: 2 Flächen ausgelassen, zu groß für eine genaue Darstellung',
    'Oberfläche „Bestand“ ausgelassen: Alle Flächen sind degeneriert',
    'LandXML: 3 Oberflächenteile ausgelassen, mehr als 1000 km vom gemeinsamen Nullpunkt entfernt',
    'LandXML: Nur die ersten 10000 Rohre werden dargestellt, weitere sind ausgelassen',
    'LandXML-Rohr A1 (pipe-1) ausgelassen: Dem runden Rohr fehlt der Durchmesser',
    'LandXML-Rohr A2 (pipe-2) ausgelassen: von der Prüfung der Datei abgelehnt: an authored endpoint Invert is invalid',
    'LandXML-Rohr abgelehnt, bad_invert bei /LandXML/Pipe (pipe-2): an authored endpoint Invert is invalid',
    'Unsupported Grid',
  ]);
});
