/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Decimals of an xChange file as exact text. They never become a floating-point number. */

/** The numbers of xChange V2.0: up to 12 digits, and up to 4 after the point. */
export const ETIM_DECIMAL = /^-?[0-9]{1,12}(?:\.[0-9]{0,4})?$/;

/** The shortest text of the same value: `007.50` is `7.5`, `5.` is `5` and `-0.0` is `0`. */
export function exactDecimal(text: string): string {
  const [whole = '', fraction = ''] = text.replace('-', '').split('.');
  const digits = whole.replace(/^0+(?=\d)/, '');
  const rest = fraction.replace(/0+$/, '');
  const value = rest === '' ? digits : `${digits}.${rest}`;
  return text.startsWith('-') && value !== '0' ? `-${value}` : value;
}

/** The value times 1 or -1, of a text that {@link exactDecimal} gave. */
export function withSign(value: string, sign: 1 | -1): string {
  if (sign === 1 || value === '0') return value;
  return value.startsWith('-') ? value.slice(1) : `-${value}`;
}
