/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveMetadataRecord, type IfcDataStore } from '@ifc-lite/parser';
import type { TranslationKey } from '@/i18n';
import { asExpressIdRef } from '@/lib/placement-core';
import { matchesPropertySearch } from './propertySearch';

/** The attributes that point to an IfcPostalAddress, on IfcSite and IfcBuilding (#14112). */
const ADDRESS_ATTRIBUTES: readonly string[] = ['SiteAddress', 'BuildingAddress'];

/** Label of each IfcPostalAddress attribute, the same ones in every schema version. */
const PART_LABELS: Readonly<Record<string, TranslationKey>> = {
  Purpose: 'properties.address.purpose',
  Description: 'properties.address.description',
  UserDefinedPurpose: 'properties.address.userDefinedPurpose',
  InternalLocation: 'properties.address.internalLocation',
  AddressLines: 'properties.address.addressLines',
  PostalBox: 'properties.address.postalBox',
  Town: 'properties.address.town',
  Region: 'properties.address.region',
  PostalCode: 'properties.address.postalCode',
  Country: 'properties.address.country',
};

export interface PostalAddressPart {
  /** IFC attribute name, `PostalCode`. */
  name: string;
  labelKey: TranslationKey;
  /** As the file holds it; address lines are separated by line breaks. */
  value: string;
}

/**
 * An address attribute that still holds its reference. The attribute list
 * leaves it out: the record number is no value a reader can use.
 */
export function isAddressReference(attribute: { name: string; value: unknown }): boolean {
  return ADDRESS_ATTRIBUTES.includes(attribute.name) && asExpressIdRef(attribute.value) !== null;
}

/**
 * The filled-in parts of the postal address an IfcSite or IfcBuilding points
 * to, with this session's edits applied. Empty when there is none, or when the
 * store cannot read the records (a streamed model holds only a summary).
 *
 * `effectiveMetadataRecord` reads a `$` this session wrote as no value, and
 * keeps a dollar sign that is quoted text.
 */
export function readPostalAddress(
  store: IfcDataStore | null | undefined,
  entityId: number | undefined,
  view: MutablePropertyView | null | undefined,
): PostalAddressPart[] {
  const owner = store && entityId ? effectiveMetadataRecord(store, entityId, view ?? undefined) : null;
  if (!store || !owner) return [];
  const slot = owner.names.findIndex((name) => ADDRESS_ATTRIBUTES.includes(name));
  const addressId = slot < 0 ? null : asExpressIdRef(owner.attributes[slot]);
  const address = addressId === null ? null : effectiveMetadataRecord(store, addressId, view ?? undefined);
  if (address?.type.toUpperCase() !== 'IFCPOSTALADDRESS') return [];
  return address.names.flatMap((name, index) => {
    const raw = address.attributes[index];
    const texts = (Array.isArray(raw) ? raw : [raw])
      .filter((text): text is string => typeof text === 'string' && text.trim() !== '');
    if (texts.length === 0 || !PART_LABELS[name]) return [];
    // Purpose is the one enumeration, read as `.OFFICE.`.
    const value = name === 'Purpose' ? texts[0].replace(/^\.(.*)\.$/, '$1') : texts.join('\n');
    return [{ name, labelKey: PART_LABELS[name], value }];
  });
}

/** The parts the panel's search finds, by IFC name, shown label or value. */
export function filterPostalAddress(
  parts: readonly PostalAddressPart[], query: string, t: (key: TranslationKey) => string,
): PostalAddressPart[] {
  return parts.filter((part) => [part.name, t(part.labelKey), part.value].some((text) => matchesPropertySearch(text, query)));
}
