/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Human-readable facet descriptions for IDS validation reports.
 */

import type { IDSFacet, PartOfRelation } from '../types.js';
import {
  describeConstraint,
  describePropertyPath,
  interpolate,
} from './describe-constraint.js';
import type { en } from './locales/index.js';
import { describeWithNestedFacets } from '../preview/partof-nested.js';

type Translations = typeof en;

/** Describe a facet in human-readable form */
export function describeFacet(
  facet: IDSFacet,
  context: 'applicability' | 'requirement',
  translations: Translations,
  getRelationDescription: (relation: PartOfRelation) => string
): string {
  switch (facet.type) {
    case 'entity':
      return describeEntityFacet(facet, context, translations);
    case 'attribute':
      return describeAttributeFacet(facet, context, translations);
    case 'property':
      return describePropertyFacet(facet, context, translations);
    case 'classification':
      return describeClassificationFacet(facet, context, translations);
    case 'material':
      return describeMaterialFacet(facet, context, translations);
    case 'partOf': // IDS 1.1 PREVIEW nested facets, if any, follow in brackets
      return describeWithNestedFacets(
        facet,
        describePartOfFacet(facet, context, translations, getRelationDescription),
        (n) => describeFacet(n, 'applicability', translations, getRelationDescription)
      );
    default:
      return 'Unknown facet';
  }
}

function describeEntityFacet(
  facet: IDSFacet & { type: 'entity' },
  context: 'applicability' | 'requirement',
  t: Translations
): string {
  const entityType = describeConstraint(facet.name, t);

  if (context === 'applicability') {
    if (facet.predefinedType) {
      return interpolate(t.applicability.entity.withPredefined, {
        entityType,
        predefinedType: describeConstraint(facet.predefinedType, t),
      });
    }
    return interpolate(t.applicability.entity.simple, { entityType });
  } else {
    if (facet.predefinedType) {
      return interpolate(t.requirements.entity.mustBeWithPredefined, {
        entityType,
        predefinedType: describeConstraint(facet.predefinedType, t),
      });
    }
    return interpolate(t.requirements.entity.mustBe, { entityType });
  }
}

function describeAttributeFacet(
  facet: IDSFacet & { type: 'attribute' },
  context: 'applicability' | 'requirement',
  t: Translations
): string {
  const name = describeConstraint(facet.name, t);

  if (context === 'applicability') {
    if (facet.value) {
      if (facet.value.type === 'pattern') {
        return interpolate(t.applicability.attribute.pattern, {
          name,
          pattern: describeConstraint(facet.value, t),
        });
      }
      return interpolate(t.applicability.attribute.equals, {
        name,
        value: describeConstraint(facet.value, t),
      });
    }
    return interpolate(t.applicability.attribute.exists, { name });
  } else {
    if (facet.value) {
      if (facet.value.type === 'pattern') {
        return interpolate(t.requirements.attribute.mustMatch, {
          name,
          pattern: describeConstraint(facet.value, t),
        });
      }
      return interpolate(t.requirements.attribute.mustEqual, {
        name,
        value: describeConstraint(facet.value, t),
      });
    }
    return interpolate(t.requirements.attribute.mustExist, { name });
  }
}

function describePropertyFacet(
  facet: IDSFacet & { type: 'property' },
  context: 'applicability' | 'requirement',
  t: Translations
): string {
  // `exists` names the set and property apart; every other template
  // names the joined `path`.
  const names = {
    pset: describeConstraint(facet.propertySet, t),
    property: describeConstraint(facet.baseName, t),
    path: describePropertyPath(facet.propertySet, facet.baseName, t),
  };

  if (context === 'applicability') {
    if (facet.value) {
      if (facet.value.type === 'pattern') {
        return interpolate(t.applicability.property.pattern, {
          ...names,
          pattern: describeConstraint(facet.value, t),
        });
      }
      if (facet.value.type === 'bounds') {
        return interpolate(t.applicability.property.bounded, {
          ...names,
          bounds: describeConstraint(facet.value, t),
        });
      }
      return interpolate(t.applicability.property.equals, {
        ...names,
        value: describeConstraint(facet.value, t),
      });
    }
    return interpolate(t.applicability.property.exists, names);
  } else {
    if (facet.value) {
      if (facet.value.type === 'pattern') {
        return interpolate(t.requirements.property.mustMatch, {
          ...names,
          pattern: describeConstraint(facet.value, t),
        });
      }
      if (facet.value.type === 'bounds') {
        return interpolate(t.requirements.property.mustBeBounded, {
          ...names,
          bounds: describeConstraint(facet.value, t),
        });
      }
      return interpolate(t.requirements.property.mustEqual, {
        ...names,
        value: describeConstraint(facet.value, t),
      });
    }
    return interpolate(t.requirements.property.mustExist, names);
  }
}

function describeClassificationFacet(
  facet: IDSFacet & { type: 'classification' },
  context: 'applicability' | 'requirement',
  t: Translations
): string {
  if (context === 'applicability') {
    if (facet.system && facet.value) {
      return interpolate(t.applicability.classification.systemAndValue, {
        system: describeConstraint(facet.system, t),
        value: describeConstraint(facet.value, t),
      });
    }
    if (facet.system) {
      return interpolate(t.applicability.classification.system, {
        system: describeConstraint(facet.system, t),
      });
    }
    if (facet.value) {
      return interpolate(t.applicability.classification.value, {
        value: describeConstraint(facet.value, t),
      });
    }
    return t.applicability.classification.any;
  } else {
    if (facet.system && facet.value) {
      return interpolate(
        t.requirements.classification.mustBeInSystemWithValue,
        {
          system: describeConstraint(facet.system, t),
          value: describeConstraint(facet.value, t),
        }
      );
    }
    if (facet.system) {
      return interpolate(t.requirements.classification.mustBeInSystem, {
        system: describeConstraint(facet.system, t),
      });
    }
    if (facet.value) {
      return interpolate(t.requirements.classification.mustHaveValue, {
        value: describeConstraint(facet.value, t),
      });
    }
    return t.requirements.classification.mustHave;
  }
}

function describeMaterialFacet(
  facet: IDSFacet & { type: 'material' },
  context: 'applicability' | 'requirement',
  t: Translations
): string {
  if (context === 'applicability') {
    if (facet.value) {
      if (facet.value.type === 'pattern') {
        return interpolate(t.applicability.material.pattern, {
          pattern: describeConstraint(facet.value, t),
        });
      }
      return interpolate(t.applicability.material.value, {
        value: describeConstraint(facet.value, t),
      });
    }
    return t.applicability.material.any;
  } else {
    if (facet.value) {
      if (facet.value.type === 'pattern') {
        return interpolate(t.requirements.material.mustMatch, {
          pattern: describeConstraint(facet.value, t),
        });
      }
      return interpolate(t.requirements.material.mustBe, {
        value: describeConstraint(facet.value, t),
      });
    }
    return t.requirements.material.mustHave;
  }
}

function describePartOfFacet(
  facet: IDSFacet & { type: 'partOf' },
  context: 'applicability' | 'requirement',
  t: Translations,
  getRelationDescription: (relation: PartOfRelation) => string
): string {
  const relation = facet.anyRelation ? t.anyRelation : getRelationDescription(facet.relation);

  if (context === 'applicability') {
    if (facet.entity) {
      if (facet.entity.predefinedType) {
        return interpolate(t.applicability.partOf.withEntityAndType, {
          relation,
          entity: describeConstraint(facet.entity.name, t),
          predefinedType: describeConstraint(facet.entity.predefinedType, t),
        });
      }
      return interpolate(t.applicability.partOf.withEntity, {
        relation,
        entity: describeConstraint(facet.entity.name, t),
      });
    }
    return interpolate(t.applicability.partOf.simple, { relation });
  } else {
    if (facet.entity) {
      return interpolate(t.requirements.partOf.mustBe, {
        relation,
        entity: describeConstraint(facet.entity.name, t),
      });
    }
    return interpolate(t.requirements.partOf.mustBeSimple, { relation });
  }
}
