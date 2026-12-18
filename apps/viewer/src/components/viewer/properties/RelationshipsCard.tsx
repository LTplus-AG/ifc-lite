/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Relationships display component for IFC element structural relationships.
 */

import { IconButton } from '@/components/ui/icon-button';
import { PlainButton } from '@/components/ui/plain-button';
import { TEXT_LINK_CLASS } from '@/components/ui/text-link';
import { cn } from '@/lib/utils';
import { CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Link2, Focus, ChevronDown } from 'lucide-react';
import type { EntityRelationshipsData } from '@ifc-lite/sdk';
import { useState } from 'react';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { PersistentCollapsible } from './PersistentCollapsible';
import { INSPECTOR_SECTION, INSPECTOR_TRIGGER, INSPECTOR_TITLE, INSPECTOR_COUNT, INSPECTOR_CHEVRON, INSPECTOR_SUBHEADING } from './inspector-ui';

interface RelationshipsCardProps {
  relationships: EntityRelationshipsData;
  populationUnavailable?: boolean;
  onSelectEntity?: (entityId: number) => void;
  /** Isolate + select all member objects of a group/zone in 3D (#1075). */
  onIsolateGroupMembers?: (groupId: number) => void;
}

const EXACT_RELATION_PAGE_SIZE = 100;

function relationListKey(relations: NonNullable<EntityRelationshipsData['relations']>): string {
  const edgeKey = (index: number) => {
    const edge = relations[index];
    return edge ? `${edge.direction}:${edge.relationshipId}:${edge.entity.id}:${edge.relationshipType}` : '';
  };
  return `${relations.length}:${edgeKey(0)}:${edgeKey(relations.length - 1)}`;
}

export function RelationshipsCard({ relationships, populationUnavailable = false, onSelectEntity, onIsolateGroupMembers }: RelationshipsCardProps) {
  const { t, locale } = useTranslation();
  const { voids, fills, groups, connections } = relationships;
  // Keep the exact record rows even when a convenience section below also
  // names the endpoint. Those legacy arrays collapse repeated IfcRel records
  // and omit the relationship id/direction, while this view is the lossless
  // graph surface promised by #4205.
  const exactRelations = relationships.relations ?? [];
  const exactKey = relationListKey(exactRelations);
  const [exactPage, setExactPage] = useState({ key: exactKey, count: EXACT_RELATION_PAGE_SIZE });
  const visibleExactCount = exactPage.key === exactKey ? exactPage.count : EXACT_RELATION_PAGE_SIZE;
  const visibleExactRelations = exactRelations.slice(0, visibleExactCount);
  const totalCount = voids.length + fills.length + groups.length + connections.length + exactRelations.length;

  if (totalCount === 0 && !populationUnavailable) return null;

  return (
    <PersistentCollapsible id="relationships" className={INSPECTOR_SECTION}>
      <CollapsibleTrigger className={INSPECTOR_TRIGGER}>
        <Link2 className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        <span className={INSPECTOR_TITLE}>
          {t('properties.relationships.heading')}
        </span>
        <span className={INSPECTOR_COUNT}>
          {populationUnavailable ? '?' : formatLocaleNumber(locale, totalCount)}
        </span>
        <ChevronDown className={INSPECTOR_CHEVRON} aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        {populationUnavailable && <p className="px-3 py-2 text-xs text-foreground">{t('properties.relationships.unavailableMembership')}</p>}
        <div className="pb-1">
          {voids.length > 0 && (
            <div className="px-3 py-2">
              <div className={INSPECTOR_SUBHEADING}>
                {t('properties.relationships.openings', { count: voids.length, countDisplay: formatLocaleNumber(locale, voids.length) })}
              </div>
              {voids.map((item) => (
                <RelItem key={item.id} item={item} onSelect={onSelectEntity} />
              ))}
            </div>
          )}
          {fills.length > 0 && (
            <div className="px-3 py-2">
              <div className={INSPECTOR_SUBHEADING}>
                {t('properties.relationships.fills', { count: fills.length, countDisplay: formatLocaleNumber(locale, fills.length) })}
              </div>
              {fills.map((item) => (
                <RelItem key={item.id} item={item} onSelect={onSelectEntity} />
              ))}
            </div>
          )}
          {groups.length > 0 && (
            <div className="px-3 py-2">
              <div className={INSPECTOR_SUBHEADING}>
                {t('properties.relationships.groupsAndZones', { count: groups.length, countDisplay: formatLocaleNumber(locale, groups.length) })}
              </div>
              {groups.map((item) => (
                <GroupItem
                  key={item.id}
                  item={item}
                  onSelect={onSelectEntity}
                  onIsolateMembers={onIsolateGroupMembers}
                />
              ))}
            </div>
          )}
          {connections.length > 0 && (
            <div className="px-3 py-2">
              <div className={INSPECTOR_SUBHEADING}>
                {t('properties.relationships.connections', { count: connections.length, countDisplay: formatLocaleNumber(locale, connections.length) })}
              </div>
              {connections.map((item) => (
                <RelItem key={item.id} item={item} onSelect={onSelectEntity} />
              ))}
            </div>
          )}
          {exactRelations.length > 0 && (
            <div className="px-3 py-2">
              <div className={INSPECTOR_SUBHEADING}>
                {t('relationshipCard.exactRecords', { count: exactRelations.length })}
              </div>
              {visibleExactRelations.map((relation, index) => (
                <RelationshipEdgeItem
                  key={`${relation.direction}:${relation.relationshipId}:${relation.entity.id}:${relation.relationshipType}:${index}`}
                  relation={relation}
                  onSelect={onSelectEntity}
                />
              ))}
              {visibleExactRelations.length < exactRelations.length && (
                <PlainButton
                  className={cn(TEXT_LINK_CLASS, 'mt-1 text-xs')}
                  onClick={() => setExactPage({
                    key: exactKey,
                    count: Math.min(visibleExactCount + EXACT_RELATION_PAGE_SIZE, exactRelations.length),
                  })}
                >
                  {t('relationshipCard.showMore', {
                    count: Math.min(EXACT_RELATION_PAGE_SIZE, exactRelations.length - visibleExactCount),
                  })}
                </PlainButton>
              )}
            </div>
          )}
        </div>
      </CollapsibleContent>
    </PersistentCollapsible>
  );
}

function RelationshipEdgeItem({ relation, onSelect }: {
  relation: NonNullable<EntityRelationshipsData['relations']>[number];
  onSelect?: (id: number) => void;
}) {
  return (
    <PlainButton row
      className="flex items-center gap-2 text-xs py-0.5 hover:text-primary"
      onClick={() => onSelect?.(relation.entity.id)}
      title={`#${relation.relationshipId} ${relation.relationshipType}`}
    >
      <span className="font-mono text-muted-foreground text-2xs">
        {relation.direction === 'forward' ? '→' : '←'} #{relation.entity.id}
      </span>
      <span className="text-foreground truncate">
        {relation.entity.name || relation.entity.type}
      </span>
      <span className="text-2xs text-muted-foreground ml-auto shrink-0">{relation.relationshipType}</span>
    </PlainButton>
  );
}

export function RelItem({ item, onSelect }: {
  item: { id: number; name?: string; type: string };
  onSelect?: (id: number) => void;
}) {
  return (
    <PlainButton row
      className="flex items-center gap-2 text-xs py-0.5 hover:text-primary"
      onClick={() => onSelect?.(item.id)}
    >
      <span className="font-mono text-muted-foreground text-2xs">#{item.id}</span>
      <span className="text-foreground truncate">{item.name || item.type}</span>
      <span className="text-2xs text-muted-foreground ml-auto shrink-0">{item.type}</span>
    </PlainButton>
  );
}

/** A group/zone row (IfcZone / IfcGroup / IfcSystem): click the name to inspect
 *  the group's own attributes; click the focus button to isolate + select all of
 *  its member objects (e.g. every space in a dwelling) in the 3D view (#1075). */
function GroupItem({ item, onSelect, onIsolateMembers }: {
  item: EntityRelationshipsData['groups'][number];
  onSelect?: (id: number) => void;
  onIsolateMembers?: (id: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 py-0.5 group/rel">
      <PlainButton
        className="flex items-center gap-2 text-xs flex-1 min-w-0 text-left hover:text-primary"
        onClick={() => onSelect?.(item.id)}
        title={t('properties.relationships.showGroupAttributesTooltip')}
      >
        <span className="font-mono text-muted-foreground text-2xs">#{item.id}</span>
        <span className="text-foreground truncate">
          {item.name || t('properties.relationships.groupFallbackName', { id: item.id })}
        </span>
        {item.type && <span className="text-2xs text-muted-foreground ml-auto shrink-0">{item.type}</span>}
      </PlainButton>
      {onIsolateMembers && (
        <IconButton
          label={t('properties.relationships.isolateGroupMembersTooltip')}
          size="icon-2xs"
          className="shrink-0 text-muted-foreground"
          onClick={() => onIsolateMembers(item.id)}
        >
          <Focus />
        </IconButton>
      )}
    </div>
  );
}
