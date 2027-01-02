/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType } from '@ifc-lite/data';
import { resolve } from '@/i18n/registry';
import type { TranslationKey } from '@/i18n';

/** A parse failure retains semantic inputs so mounted UI can retranslate it live. */
export type BulkParseResult =
  | { ok: true; value: string | number | boolean }
  | {
      ok: false;
      message: string;
      input: string;
      typeKey: 'bulkPropertyEditor.real' | 'bulkPropertyEditor.integer';
      reasonKey?: undefined;
    }
  | {
      ok: false;
      message: string;
      input: string;
      reasonKey: TranslationKey;
    };

/** Refuse a lone `$` in the viewer's Bulk Property Editor attribute field (#14996). */
export function parseBulkSetAttributeValue(
  targetValue: string,
  t: typeof resolve = resolve,
): { ok: true; value: string } | Extract<BulkParseResult, { ok: false; reasonKey: TranslationKey }> {
  if (targetValue.trim() === '$') {
    const reasonKey: TranslationKey = 'properties.panel.attributeEditor.reservedDollar';
    return { ok: false, message: t(reasonKey), input: targetValue, reasonKey };
  }
  return { ok: true, value: targetValue };
}

/** Parse a SET_PROPERTY value without fabricating numeric zero on invalid input. */
export function parseBulkSetPropertyValue(
  targetValue: string,
  valueType: PropertyValueType,
  t: typeof resolve = resolve,
): BulkParseResult {
  if (valueType === PropertyValueType.Real || valueType === PropertyValueType.Integer) {
    const typeKey = valueType === PropertyValueType.Real ? 'bulkPropertyEditor.real' : 'bulkPropertyEditor.integer';
    const text = targetValue.trim();
    const parsed = Number(text);
    const valid = valueType === PropertyValueType.Integer
      ? /^[+-]?\d+$/.test(text) && Number.isSafeInteger(parsed)
      : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) && Number.isFinite(parsed);
    if (!valid) {
      return {
        ok: false,
        message: t('bulkPropertyEditor.invalidValue', { value: targetValue, type: t(typeKey) }),
        input: targetValue,
        typeKey,
      };
    }
    return { ok: true, value: parsed };
  }
  if (valueType === PropertyValueType.Boolean) {
    return { ok: true, value: targetValue.toLowerCase() === 'true' || targetValue === '1' };
  }
  return { ok: true, value: targetValue };
}
