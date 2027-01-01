/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ProjectUnits } from '@ifc-lite/parser';
import { CollapsibleContent } from '@/components/ui/collapsible';
import type { EntityRef } from '@/store/types';
import { useTranslation } from '@/i18n';
import { ZoneVolumeBreakdown } from '../ZoneVolumeBreakdown';
import { PersistentCollapsible } from './PersistentCollapsible';
import { PropertySearchHighlight } from './PropertySearchHighlight';
import { PostalAddressSection } from './PostalAddressSection';
import type { PostalAddressPart } from './postalAddress';
import { EditMarksButton } from './EditMarks';
import { AttributeEditorField } from './AttributeEditorField';
import { INSPECTOR_ROWS, INSPECTOR_SECTION, InspectorRow, InspectorSectionTrigger, isNumericDisplay } from './inspector-ui';
import type { useInheritedTypeQuantities } from './useInheritedTypeQuantities';
import type { useCurrentProjectUnits } from './useCurrentProjectUnits';
import type { SpatialContainmentStat, ZoneMembershipRow } from './useEntitySpatialAndCoords';

export { PropertiesEmptyOrModelView } from './PropertiesEmptyOrModelView';

/** Overview collapsible sections above the PropertiesPanel tabs: IFC Attributes, Address, Structure, and Location Zones. */
export function PropertiesOverviewSections({
  findQuery,
  editMode,
  selectedEntity,
  selectedEntityId,
  foundAttributes,
  foundAddress,
  foundStructure,
  foundZones,
  inheritedTypeQuantities,
  quantityUnitContext,
  projectUnits,
  unitDisplayOverrides,
}: {
  findQuery: string;
  editMode: boolean;
  selectedEntity: EntityRef | null;
  selectedEntityId: number | null;
  foundAttributes: ReadonlyArray<{ name: string; value: string | number | boolean }>;
  foundAddress: ReadonlyArray<PostalAddressPart>;
  foundStructure: ReadonlyArray<SpatialContainmentStat> | undefined;
  foundZones: ReadonlyArray<ZoneMembershipRow> | undefined;
  inheritedTypeQuantities: ReturnType<typeof useInheritedTypeQuantities>;
  quantityUnitContext: ReturnType<typeof useCurrentProjectUnits>;
  projectUnits: ProjectUnits;
  unitDisplayOverrides: Parameters<typeof ZoneVolumeBreakdown>[0]['unitDisplayOverrides'];
}) {
  const { t } = useTranslation();

  return (
    <>
      {foundAttributes.length > 0 && (
        <PersistentCollapsible id="attributes" forceOpen={!!findQuery} className={INSPECTOR_SECTION}>
          <div className="flex items-center pr-2">
            <InspectorSectionTrigger className="w-auto flex-1" title={t('properties.panel.attributesHeading')} count={foundAttributes.length} />
            {editMode && selectedEntity && !findQuery && <EditMarksButton />}
          </div>
          <CollapsibleContent>
            <div className={INSPECTOR_ROWS}>
              {foundAttributes.map((attr) => (
                <InspectorRow
                  key={attr.name}
                  label={attr.name}
                  labelNode={<PropertySearchHighlight text={attr.name} query={findQuery} />}
                  value={String(attr.value)}
                  mono={attr.name === 'Tag' || isNumericDisplay(String(attr.value))}
                  valueClassName={editMode && selectedEntity && !findQuery ? 'overflow-visible whitespace-normal' : undefined}
                >
                  {editMode && selectedEntity && !findQuery ? (
                    <AttributeEditorField modelId={selectedEntity.modelId} entityId={selectedEntity.expressId} attrName={attr.name} currentValue={String(attr.value)} />
                  ) : <PropertySearchHighlight text={String(attr.value)} query={findQuery} />}
                </InspectorRow>
              ))}
            </div>
          </CollapsibleContent>
        </PersistentCollapsible>
      )}
      <PostalAddressSection parts={foundAddress} findQuery={findQuery} />
      {foundStructure && foundStructure.length > 0 && (
        <PersistentCollapsible id="structure" forceOpen={!!findQuery} className={INSPECTOR_SECTION}>
          <InspectorSectionTrigger title={t('properties.panel.structureHeading')} count={foundStructure.length} />
          <CollapsibleContent>
            <div className={INSPECTOR_ROWS}>
              {foundStructure.map((item) => (
                <div key={item.label} className="inspector-kv inspector-kv-sub min-h-7 gap-x-2 px-3 text-xs">
                  <span className="text-muted-foreground truncate" title={item.label}><PropertySearchHighlight text={item.label} query={findQuery} /></span>
                  <span className="truncate font-mono tabular-nums"><PropertySearchHighlight text={String(item.value)} query={findQuery} /></span>
                </div>
              ))}
            </div>
          </CollapsibleContent>
        </PersistentCollapsible>
      )}
      {foundZones && foundZones.length > 0 && (
        <PersistentCollapsible id="zones" forceOpen={!!findQuery} className={INSPECTOR_SECTION}>
          <InspectorSectionTrigger title={t('properties.panel.zonesHeading')} count={foundZones.length} />
          <CollapsibleContent>
            <div className={INSPECTOR_ROWS}>
              {foundZones.map((item) => (
                <div key={item.setId}>
                  <div className="inspector-kv inspector-kv-sub min-h-7 gap-x-2 px-3 text-xs">
                    <span className="text-muted-foreground truncate" title={item.label}><PropertySearchHighlight text={item.label} query={findQuery} /></span>
                    <span className="truncate" title={item.value}><PropertySearchHighlight text={item.value} query={findQuery} /></span>
                  </div>
                  {item.straddles && selectedEntityId !== null && (
                    <ZoneVolumeBreakdown zoneSet={item.zoneSet} globalId={selectedEntityId} quantitySets={inheritedTypeQuantities.quantities} inheritedQuantityCoverage={inheritedTypeQuantities} quantityUnitCoverage={quantityUnitContext} projectUnits={projectUnits} unitDisplayOverrides={unitDisplayOverrides} />
                  )}
                </div>
              ))}
            </div>
          </CollapsibleContent>
        </PersistentCollapsible>
      )}
    </>
  );
}
