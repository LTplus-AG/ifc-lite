/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Translation service for IDS validation reports
 */

import type {
  IDSFacet,
  IDSConstraint,
  IDSRequirement,
  IDSRequirementResult,
  SupportedLocale,
  TranslationService,
  PartOfRelation,
  RequirementOptionality,
} from '../types.js';

import {
  describeConstraint as renderConstraint,
  interpolate as interpolateTemplate,
} from './describe-constraint.js';
import { describeFacet as renderFacet } from './describe-facet.js';
import { describeFailure as renderFailure } from './describe-failure.js';
import { en, de, fr, it, ru } from './locales/index.js';
import { selfQuotedCatalogue } from './self-quoted.js';

type Translations = typeof en;

const LOCALES: Record<SupportedLocale, Translations> = { en, de, fr, it, ru };

/**
 * Create a translation service for the specified locale
 */
export function createTranslationService(
  locale: SupportedLocale = 'en'
): TranslationService {
  return new IDSTranslationServiceImpl(locale);
}

class IDSTranslationServiceImpl implements TranslationService {
  readonly locale: SupportedLocale;
  /** The exported catalogue, which `t()` reads. */
  private catalogue: Translations;
  /** The catalogue the service's own descriptions render from (#8306). */
  private translations: Translations;

  constructor(locale: SupportedLocale) {
    this.locale = locale;
    this.catalogue = LOCALES[locale] || LOCALES.en;
    this.translations = selfQuotedCatalogue(this.catalogue);
  }

  /**
   * Translate a key with parameter interpolation
   */
  t(key: string, params?: Record<string, string | number>): string {
    // Navigate to the translation value
    const parts = key.split('.');
    let value: unknown = this.catalogue;

    for (const part of parts) {
      if (value && typeof value === 'object' && part in value) {
        value = (value as Record<string, unknown>)[part];
      } else {
        // Key not found, return the key itself
        return key;
      }
    }

    if (typeof value !== 'string') {
      return key;
    }

    // Interpolate parameters
    if (params) {
      return this.interpolate(value, params);
    }

    return value;
  }

  /**
   * Interpolate parameters into a string
   */
  private interpolate(
    template: string,
    params: Record<string, string | number>
  ): string {
    return interpolateTemplate(template, params);
  }

  /**
   * Describe a constraint value in human-readable form
   */
  describeConstraint(constraint: IDSConstraint): string {
    return renderConstraint(constraint, this.translations);
  }

  /** Describe a facet in human-readable form */
  describeFacet(
    facet: IDSFacet,
    context: 'applicability' | 'requirement'
  ): string {
    return renderFacet(
      facet,
      context,
      this.translations,
      (relation) => this.getRelationDescription(relation)
    );
  }

  /** Describe a failure in human-readable form */
  describeFailure(result: IDSRequirementResult): string {
    return renderFailure(
      result,
      this.translations,
      (relation) => this.getRelationDescription(relation)
    );
  }

  /**
   * Describe a requirement in human-readable form
   */
  describeRequirement(requirement: IDSRequirement): string {
    let description = this.describeFacet(requirement.facet, 'requirement');

    // Apply optionality modifiers
    if (requirement.optionality === 'prohibited') {
      description = this.applyProhibited(description);
    } else if (requirement.optionality === 'optional') {
      description = this.applyOptional(description);
    }

    return description;
  }

  private applyProhibited(description: string): string {
    // Replace "Must" with "Must NOT" etc.
    return description
      .replace(/^Must be/i, 'Must NOT be')
      .replace(/^Must have/i, 'Must NOT have')
      .replace(/^Muss/i, 'Darf nicht')
      .replace(/^Doit être/i, 'Ne doit pas être')
      .replace(/^Doit avoir/i, 'Ne doit pas avoir');
  }

  private applyOptional(description: string): string {
    // Replace "Must" with "Should" etc.
    return description
      .replace(/^Must/i, 'Should')
      .replace(/^Muss/i, 'Sollte')
      .replace(/^Doit/i, 'Devrait');
  }

  /** Get status text */
  getStatusText(status: 'pass' | 'fail' | 'not_applicable'): string {
    return this.translations.status[status];
  }

  /**
   * Get optionality text
   */
  getOptionalityText(optionality: RequirementOptionality): string {
    return this.translations.optionality[optionality];
  }

  /**
   * Get human-readable relationship description
   */
  getRelationDescription(relation: PartOfRelation): string {
    return (
      this.translations.relations[relation] ||
      relation.replace('IfcRel', '').toLowerCase()
    );
  }
}

export { IDSTranslationServiceImpl };
