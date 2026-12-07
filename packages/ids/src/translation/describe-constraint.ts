/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Human-readable rendering of an IDS constraint in the report locale,
 * plus the parameter interpolation the whole translation service uses.
 *
 * Split out of `service.ts`, which delegates to both, so the facet
 * wording and the constraint wording can grow independently.
 */

import type { IDSConstraint } from '../types.js';
import { exactConstraintValue } from '../constraints/index.js';
import type { en } from './locales/en.js';

type Translations = typeof en;

/** Interpolate `{name}` placeholders in a locale string. */
export function interpolate(
  template: string,
  params: Record<string, string | number>
): string {
  return template.replace(/\{(\w+)\}/g, (match, key) => {
    if (key in params) {
      return String(params[key]);
    }
    return match;
  });
}

/**
 * Describe a constraint value in human-readable form.
 */
export function describeConstraint(
  constraint: IDSConstraint,
  t: Translations
): string {
  const own = describeOneFamily(constraint, t);
  // Facets from the same `<xs:restriction>` are conjunctive and all of
  // them are enforced, so describing only the primary would state a
  // weaker requirement to the reader than the one being checked.
  const siblings =
    constraint.type === 'simpleValue' ? undefined : constraint.and;
  if (siblings === undefined) return own;
  return siblings.reduce(
    (acc, sibling) =>
      interpolate(t.constraints.conjunction, {
        first: acc,
        second: describeOneFamily(sibling, t),
      }),
    own
  );
}

/**
 * A property path in the report locale. Constraint descriptions carry
 * their own quotes, so two exact names share one pair (`"Pset.Prop"`)
 * and anything else joins the descriptions as they are (#8306).
 */
export function describePropertyPath(
  propertySet: IDSConstraint,
  baseName: IDSConstraint,
  t: Translations
): string {
  const pset = exactConstraintValue(propertySet);
  const prop = exactConstraintValue(baseName);
  if (pset !== undefined && prop !== undefined) {
    return interpolate(t.constraints.simpleValue, { value: `${pset}.${prop}` });
  }
  return `${describeConstraint(propertySet, t)}.${describeConstraint(baseName, t)}`;
}

function describeOneFamily(constraint: IDSConstraint, t: Translations): string {
  switch (constraint.type) {
    case 'simpleValue':
      return interpolate(t.constraints.simpleValue, {
        value: constraint.value,
      });

    case 'pattern':
      return interpolate(t.constraints.pattern, {
        pattern: constraint.pattern,
      });

    case 'enumeration':
      if (constraint.values.length === 1) {
        return interpolate(t.constraints.enumeration.single, {
          value: constraint.values[0]!,
        });
      }
      return interpolate(t.constraints.enumeration.multiple, {
        values: constraint.values.map((v) => `"${v}"`).join(', '),
      });

    case 'bounds':
      return describeBounds(constraint, t);

    default:
      return 'unknown constraint';
  }
}

function describeBounds(
  constraint: IDSConstraint & { type: 'bounds' },
  translations: Translations
): string {
  const t = translations.constraints.bounds;

  // Date, time and duration bounds are kept as lexemes (#7399).
  const tb = constraint.temporalBounds;
  const minInclusive = tb?.minInclusive ?? constraint.minInclusive;
  const maxInclusive = tb?.maxInclusive ?? constraint.maxInclusive;
  const minExclusive = tb?.minExclusive ?? constraint.minExclusive;
  const maxExclusive = tb?.maxExclusive ?? constraint.maxExclusive;

  // Every facet is enforced, so every facet is named, the lower bound
  // first; only the first one used to be (#13031).
  const parts: string[] = [];
  const pair = minInclusive !== undefined && maxInclusive !== undefined;
  if (pair) parts.push(interpolate(t.between, { min: minInclusive, max: maxInclusive }));
  else if (minInclusive !== undefined) parts.push(interpolate(t.atLeast, { min: minInclusive }));
  if (minExclusive !== undefined) parts.push(interpolate(t.greaterThan, { min: minExclusive }));
  if (!pair && maxInclusive !== undefined) parts.push(interpolate(t.atMost, { max: maxInclusive }));
  if (maxExclusive !== undefined) parts.push(interpolate(t.lessThan, { max: maxExclusive }));
  // A count of 1 takes its own words ("1 decimal place", not "places").
  const counts: Array<[keyof typeof t, keyof typeof t, number | undefined]> = [
    ['length', 'lengthOne', constraint.length],
    ['minLength', 'minLengthOne', constraint.minLength],
    ['maxLength', 'maxLengthOne', constraint.maxLength],
    ['totalDigits', 'totalDigitsOne', constraint.totalDigits],
    ['fractionDigits', 'fractionDigitsOne', constraint.fractionDigits],
  ];
  for (const [key, keyOne, count] of counts) {
    if (count !== undefined) parts.push(interpolate(t[count === 1 ? keyOne : key], { count }));
  }

  // A facet that could not be read makes the restriction reject every
  // value (#4231); "any value" said the opposite (#13031). The facets that
  // were read are still named, before it.
  const unreadable = constraint.unparseableFacets ?? [];
  if (unreadable.length > 0) {
    parts.push(interpolate(t.unreadable, {
      facets: unreadable.map((f) => `xs:${f.facet}="${f.rawValue}"`).join(', '),
    }));
  }

  if (parts.length === 0) return 'any value';
  return parts.reduce((first, second) =>
    interpolate(translations.constraints.conjunction, { first, second })
  );
}
