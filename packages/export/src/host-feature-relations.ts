/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The relations that attach something to a host element, once for every export
 * that has to keep the two together: the visible-only STEP and IFCX exports, the
 * subset extraction, its storey selection and the anonymized extract (#14567,
 * #14627). All of them have the host in attribute 5 and what it hosts in
 * attribute 6.
 */

import { RelationshipType } from '@ifc-lite/data';

/** A relation that attaches an `IfcFeatureElement` to the element it belongs to. */
export interface HostFeatureRelation {
  /** UPPERCASE STEP type. */
  readonly type: string;
  /** EXPRESS name, also the `RelatedEntityOptions` key that switches the relation off. */
  readonly name: 'IfcRelVoidsElement' | 'IfcRelProjectsElement' | 'IfcRelAdheresToElement';
  readonly edge: RelationshipType;
  /** What the hosted end is called in a `RelatedEntityGroup`. */
  readonly role: string;
  readonly hostAttr: string;
  readonly featureAttr: string;
  /** The schema declares `featureAttr` as a SET, not as one reference. */
  readonly featureIsSet: boolean;
}

export const HOST_FEATURE_RELATIONS: readonly HostFeatureRelation[] = [
  {
    type: 'IFCRELVOIDSELEMENT', name: 'IfcRelVoidsElement', edge: RelationshipType.VoidsElement, role: 'opening',
    hostAttr: 'RelatingBuildingElement', featureAttr: 'RelatedOpeningElement', featureIsSet: false,
  },
  {
    type: 'IFCRELPROJECTSELEMENT', name: 'IfcRelProjectsElement', edge: RelationshipType.ProjectsElement, role: 'projection',
    hostAttr: 'RelatingElement', featureAttr: 'RelatedFeatureElement', featureIsSet: false,
  },
  {
    type: 'IFCRELADHERESTOELEMENT', name: 'IfcRelAdheresToElement', edge: RelationshipType.AdheresToElement, role: 'surface feature',
    hostAttr: 'RelatingElement', featureAttr: 'RelatedSurfaceFeatures', featureIsSet: true,
  },
];

/**
 * The types above and `IfcRelFillsElement`. A door or window is an element with
 * a visibility of its own, so an opening does not decide it in a visible-only
 * export, but a subset with the opening has its filler too.
 */
export const HOSTING_RELATION_TYPES: ReadonlySet<string> =
  new Set([...HOST_FEATURE_RELATIONS.map((relation) => relation.type), 'IFCRELFILLSELEMENT']);
