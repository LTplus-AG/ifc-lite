/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { CollapsibleContent } from '@/components/ui/collapsible';
import { useTranslation } from '@/i18n';
import { PersistentCollapsible } from './PersistentCollapsible';
import { PropertySearchHighlight } from './PropertySearchHighlight';
import { INSPECTOR_ROWS, INSPECTOR_SECTION, InspectorRow, InspectorSectionTrigger } from './inspector-ui';
import type { PostalAddressPart } from './postalAddress';

/** The address of the selected IfcSite or IfcBuilding, read-only (#14112). */
export function PostalAddressSection({ parts, findQuery }: { parts: readonly PostalAddressPart[]; findQuery: string }) {
  const { t } = useTranslation();
  if (parts.length === 0) return null;
  return (
    <PersistentCollapsible id="postal-address" forceOpen={!!findQuery} className={INSPECTOR_SECTION}>
      <InspectorSectionTrigger title={t('properties.address.heading')} count={parts.length} />
      <CollapsibleContent>
        <div className={INSPECTOR_ROWS} data-postal-address>
          {parts.map(({ name, labelKey, value }) => (
            <InspectorRow
              key={name}
              label={t(labelKey)}
              labelNode={<PropertySearchHighlight text={t(labelKey)} query={findQuery} />}
              value={value}
              valueClassName="overflow-visible whitespace-pre-line break-words"
            >
              <PropertySearchHighlight text={value} query={findQuery} />
            </InspectorRow>
          ))}
        </div>
      </CollapsibleContent>
    </PersistentCollapsible>
  );
}
