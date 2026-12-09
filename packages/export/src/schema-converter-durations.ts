/* SPDX-License-Identifier: MPL-2.0 */

import { toStepReal } from './step-serialization.js';
import { parseStepNumber } from './step-slot-grammar.js';

/** Expand the STEP decimal without rounding it. */
export function decimalSeconds(token: string): string | null {
  if (!Number.isFinite(parseStepNumber(token))) return null;
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(token);
  if (!m) return null;
  const [, sign, integer, fraction = '', power = '0'] = m;
  const exponent = Number(power);
  if (Math.abs(exponent) > 324) return null;
  const digits = integer + fraction;
  const point = integer.length + exponent;
  const whole = point <= 0 ? '0' : digits.slice(0, point).padEnd(point, '0');
  const tail = point <= 0 ? '0'.repeat(-point) + digits : digits.slice(point);
  const trimmed = tail.replace(/0+$/, '');
  const decimal = whole.replace(/^0+(?=\d)/, '') + (trimmed ? '.' + trimmed : '');
  return (sign === '-' && decimal !== '0' ? '-' : '') + decimal;
}

function decimalProduct(decimal: string, scale: number): string | null {
  if (!Number.isFinite(scale) || scale <= 0) return null;
  // Use the resolved TIMEUNIT's decimal representation before multiplying.
  const factor = decimalSeconds(toStepReal(scale));
  if (factor === null) return null;
  const negative = decimal.startsWith('-');
  const [whole, fraction = ''] = decimal.replace(/^-/, '').split('.');
  const [scaleWhole, scaleFraction = ''] = factor.split('.');
  const product = BigInt(whole + fraction) * BigInt(scaleWhole + scaleFraction);
  const precision = fraction.length + scaleFraction.length;
  const digits = product.toString().padStart(precision + 1, '0');
  const point = digits.length - precision;
  return decimalSeconds((negative ? '-' : '') + digits.slice(0, point) + '.' + digits.slice(point));
}

export function durationFromSeconds(token: string, scale = 1): string | null {
  const seconds = decimalSeconds(token);
  if (seconds === null) return null;
  const decimal = scale === 1 ? seconds : decimalProduct(seconds, scale);
  if (decimal === null) return null;
  return decimal.startsWith('-') ? "'-PT" + decimal.slice(1) + "S'" : "'PT" + decimal + "S'";
}

/** Weeks, days and clock units are fixed in seconds. Calendar years and months need a date. */
export function durationToSeconds(token: string): string | null {
  const m = /^'(-)?P(?:(\d+(?:\.\d+)?)W|(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?)'$/.exec(token);
  if (!m || m[0].endsWith("T'")) return null;
  const fields = m.slice(2);
  const supplied = fields.filter((part) => part !== undefined);
  if (!supplied.length || supplied.slice(0, -1).some((part) => part.includes('.'))) return null;
  const scales = [604800n, 86400n, 3600n, 60n, 1n];
  // Only the last supplied component can have a fractional part.
  const precision = supplied.at(-1)?.split('.')[1]?.length ?? 0;
  let total = 0n;
  for (const [index, part] of fields.entries()) {
    if (part === undefined) continue;
    const [whole, fractional = ''] = part.split('.');
    total += BigInt(whole + fractional) * scales[index] * 10n ** BigInt(precision - fractional.length);
  }
  const digits = total.toString().padStart(precision + 1, '0');
  const point = digits.length - precision;
  const seconds = (m[1] && total !== 0n ? '-' : '') + digits.slice(0, point) + '.' + digits.slice(point).replace(/0+$/, '');
  return Number.isFinite(parseStepNumber(seconds)) ? seconds : null;
}
