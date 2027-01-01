/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a new georeference is written to, or the reason there is nothing that can take it. */

import { idList, type GeorefModelFacts } from './model-facts.js';
import { GeoreferencingError, type GeorefStorage } from './types.js';

/** The anchor an IfcMapConversion (or the IFC2X3 sets) hangs off, or a refusal. */
export function requireAnchor(facts: GeorefModelFacts, storage: GeorefStorage): number {
  if (storage === 'entities') {
    if (facts.rankedContexts.length === 0) {
      if (facts.contexts.length > 0) throw otherProjectOnly('IfcGeometricRepresentationContext', facts.deletedUnitProject);
      throw new GeoreferencingError(
        'NO_ANCHOR',
        'The model has no IfcGeometricRepresentationContext, so an IfcMapConversion has no SourceCRS to convert from. Nothing was written.',
        ['IfcGeometricRepresentationContext'],
      );
    }
    return facts.rankedContexts[0];
  }
  if (facts.anchorSites.length === 0) {
    if (facts.sites.length > 0) throw otherProjectOnly('IfcSite', facts.deletedUnitProject);
    throw new GeoreferencingError(
      'NO_ANCHOR',
      'The model has no IfcSite to carry the IFC2X3 ePSet_MapConversion/ePSet_ProjectedCRS property sets. Nothing was written.',
      ['IfcSite'],
    );
  }
  if (facts.anchorSites.length > 1) {
    throw new GeoreferencingError(
      'AMBIGUOUS',
      `The model has ${facts.anchorSites.length} IfcSites (${idList(facts.anchorSites)}); the IFC2X3 property-set convention names one. Nothing was written.`,
    );
  }
  return facts.anchorSites[0];
}

/** The refusal when only an IfcProject that cannot take the georeference has a record of class `type` to write to (#14634). */
function otherProjectOnly(type: string, deletedUnitProject: number | null): GeoreferencingError {
  return new GeoreferencingError('NO_ANCHOR', deletedUnitProject !== null
    ? `The values of the georeference are in the length unit of IfcProject #${deletedUnitProject}, which this session deleted, and no ${type} that is left is known to be in that unit. Nothing was written. Save the model, open the saved file and set the georeference there.`
    : `The model's georeference belongs to an IfcProject in another length unit than the first one, or the length unit of a later IfcProject cannot be read or differs from the first one's, and the project it can be written to has no ${type} of its own. Nothing was written.`, [type]);
}
