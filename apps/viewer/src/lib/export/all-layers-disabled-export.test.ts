/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { exportFailureMessage } from './step-records.js';
import * as stepRecordsReason from './step-records-reason.js';
import { noticesEn } from '@/i18n/catalogues/notices.en.js';
import { noticesDe } from '@/i18n/locales/de/notices.js';
import { noticesFr } from '@/i18n/locales/fr/notices.js';
import { noticesIt } from '@/i18n/locales/it/notices.js';
import { noticesRu } from '@/i18n/locales/ru/notices.js';

describe('viewer all-layers-disabled export refusal (#15115)', () => {
  it('detects only federated IFC5 stores with zero enabled layers', () => {
    const check = (stepRecordsReason as { hasAllFederatedLayersDisabled?: (store: { schemaVersion: 'IFC4' | 'IFC5' }) => boolean })
      .hasAllFederatedLayersDisabled;
    assert.equal(typeof check, 'function', 'hasAllFederatedLayersDisabled must be exported');
    assert.equal(check!(Object.assign({ schemaVersion: 'IFC5' as const }, { _federatedBuffers: [] })), true);
    assert.equal(check!({ schemaVersion: 'IFC5' as const }), false);
    assert.equal(
      check!(Object.assign({ schemaVersion: 'IFC5' as const }, { _federatedBuffers: [{ buffer: new ArrayBuffer(0), name: 'empty.ifcx' }] })),
      false,
    );
    assert.equal(check!(Object.assign({ schemaVersion: 'IFC4' as const }, { _federatedBuffers: [] })), false);
  });

  it('translates AllLayersDisabledError in every viewer language', () => {
    const refusal = Object.assign(
      new Error('All layers are switched off. Switch on at least one layer to export.'),
      { name: 'AllLayersDisabledError' },
    );

    const catalogues = [
      ['en', noticesEn],
      ['de', noticesDe],
      ['fr', noticesFr],
      ['it', noticesIt],
      ['ru', noticesRu],
    ] as const;

    for (const [locale, cat] of catalogues) {
      const translated = exportFailureMessage(
        refusal,
        (key) => {
          assert.equal(key, 'notices.export.allLayersDisabled', `expected allLayersDisabled key for ${locale}`);
          const value = (cat as Record<string, unknown>)[key];
          assert.equal(typeof value, 'string', `missing translation for ${locale}`);
          return value as string;
        },
        'model.ifcx',
      );
      assert.ok(translated.length > 0, `empty translation for ${locale}`);
      if (locale !== 'en') {
        assert.notEqual(
          translated,
          (noticesEn as Record<string, unknown>)['notices.export.allLayersDisabled'],
          `${locale} must be translated`,
        );
      }
    }
  });
});
