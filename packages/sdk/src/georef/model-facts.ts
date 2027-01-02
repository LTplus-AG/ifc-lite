/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a georeferencing write has to know about the model before it may
 * write anything: which coordinate operations and CRSs already exist (after
 * this session's deletions), whether there is a representation context to
 * anchor an `IfcMapConversion` to, and, for IFC2X3, where the
 * `ePSet_MapConversion` / `ePSet_ProjectedCRS` convention sets live.
 */

import { declaresMapConversionScaled } from '@ifc-lite/export';
import { contextOwnerProject, GEOREF_PSET_NAMES, georefPsetKey, hasFileLengthUnit, hasUnreadableLengthUnit, laterGeoreferenceProject, parseSourceHeader, resolveOwningIfcProjectId, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { createSessionProjectResolver } from '../headless/project-units-data.js';
import { effectiveEntities } from './effective-entities.js';
import { locateConventionSets, relevance, WRITTEN_PSET_KEYS } from './epset-locator.js';
import { storageForSchema } from './read-helpers.js';
import type { GeorefStorage, GeoreferencingState } from './types.js';

export { storageForSchema };

/** The two IFC2X3 convention property sets bim.georef writes, spelled as the guide spells them. */
export const EPSET_MAP_CONVERSION = GEOREF_PSET_NAMES.mapConversion;
export const EPSET_PROJECTED_CRS = GEOREF_PSET_NAMES.projectedCRS;

/** Whether a convention copy is one of the two sets bim.georef writes. */
export function isWrittenSet(set: Pick<EPSetLocation, 'name'>): boolean {
  const key = georefPsetKey(set.name);
  return key !== undefined && WRITTEN_PSET_KEYS.has(key);
}

/** The convention copies the reader can place the model by: the written pair, and the operation sets it uses. */
export function relevantSetsOf(facts: Pick<GeorefModelFacts, 'ePSets'>): EPSetLocation[] {
  const { covers } = relevance(facts.ePSets.map((set) => set.name));
  return facts.ePSets.filter((set) => covers(set.name));
}

/** The IFC4X3 operation sets the reader uses, which bim.georef neither writes nor reads back. */
export const operationSetsOf = (facts: Pick<GeorefModelFacts, 'ePSets'>): EPSetLocation[] =>
  relevantSetsOf(facts).filter((set) => !isWrittenSet(set));

/**
 * An entity reading governs (an IfcMapConversion, IfcRigidOperation or named IfcProjectedCRS / IfcGeographicCRS): the
 * reader never reaches the convention sets. A rigid operation is told apart by `source`, as its state type is
 * `IfcRigidOperation` whether an entity or an ePSet_RigidOperation carries it; a CRS a convention set carries is
 * typed `ePSet_ProjectedCRS` (`read.ts`).
 */
export const governedByEntity = (state: GeoreferencingState): boolean => !!(
  (state.MapConversion && state.MapConversion.type !== 'ePSet_MapConversion')
  || (state.RigidOperation && state.source !== 'ePSet_MapConversion')
  || (state.ProjectedCRS && state.ProjectedCRS.type !== 'ePSet_ProjectedCRS' && !!state.ProjectedCRS.Name?.trim()));

/** An IFC2X3 convention set as found on its host. */
export interface EPSetLocation {
  hostId: number;
  /** The set's own spelling in the file (`ePset_…` is common). */
  name: string;
  /** Nominal values in property order, including repeated names. */
  nominals: Array<readonly [string, unknown]>;
  /** The host is an IfcSite, IfcProject or IfcBuilding, where the convention puts the sets. */
  managed: boolean;
  /** The session edited or created this copy, so the exported file re-emits it. */
  edited: boolean;
  /** Set when no relationship attaches the set to anything: its own entity id (`hostId` is then 0). */
  orphan?: number;
}

export interface GeorefModelFacts {
  schema: string;
  /** The source FILE_SCHEMA identifier (`IFC4X3_ADD2`, `IFC4X3_RC4`, …), kept verbatim by the exporter. */
  fileSchema: string;
  storage: GeorefStorage | null;
  /**
   * The file's FILE_SCHEMA declares `IfcMapConversionScaled` (IFC4X3 /
   * IFC4X3_ADD2; not the IFC4X3 RCs, IFC4 or earlier). Shared with the
   * exporter's own gate (`declaresMapConversionScaled`).
   */
  supportsScaled: boolean;
  contexts: number[];
  /** ContextType of each context in `contexts` ('' when unset), for messages. */
  contextTypes: Map<number, string>;
  /**
   * The context a new IfcMapConversion is written for: the exporter's own
   * choice (`findPreferredGeometricRepresentationContextId`): the 3D 'Model'
   * context, else the first 3D one, else the first.
   */
  preferredContext: number | null;
  /**
   * Every context a new IfcMapConversion may convert from, in the planner's order of preference: the preferred one,
   * then the other 3D ones, then the rest. When the file's georeference belongs to a later IfcProject in another
   * length unit, only that project's contexts: its values are in that project's unit (#14634). Any other georeference
   * is in the unit of the first project, so only contexts of projects in that unit take it.
   */
  rankedContexts: number[];
  sites: number[];
  /** The sites the IFC2X3 sets may be written to: as `rankedContexts`, those of one project where that matters. */
  anchorSites: number[];
  /** The IfcProject whose length unit the values are in, when this session deleted it (#14634). */
  deletedUnitProject: number | null;
  /**
   * The live map conversion, record or property set, of a later project whose length unit cannot be read (#14634): an
   * edit of it would be in a unit nobody stated. `null` when there is none.
   */
  unreadableUnitConversion: string | null;
  /** `sourceCrs`: the conversion's SourceCRS reference (a representation context). */
  mapConversions: Array<{ id: number; scaled: boolean; sourceCrs: number | null }>;
  rigidOperations: number[];
  projectedCRS: number[];
  geographicCRS: number[];
  /** `IfcWellKnownText` records and the CRS each one defines. */
  wellKnownText: Array<{ id: number; crs: number | null }>;
  /** IfcSites with RefLatitude and RefLongitude set. */
  sitesWithLatLong: number[];
  /** IFC2X3 only: the convention sets, when present (the first copy of each). */
  ePSetMapConversion: EPSetLocation | null;
  ePSetProjectedCRS: EPSetLocation | null;
  /** IFC2X3 only: every copy of either set, on any host (the reader reads any of them). */
  ePSets: readonly EPSetLocation[];
  /**
   * What the effective view cannot answer reliably (an entity whose attributes the exporter will write but this
   * reader cannot interpret). A write planned from these facts refuses, naming each.
   */
  unknown: string[];
}

/**
 * Collect the facts from the session's effective view (`view` is null for a session that has never written):
 * source plus created minus deleted, edits applied where a fact depends on an attribute.
 */
export function collectGeorefModelFacts(store: IfcDataStore, view: MutablePropertyView | null): GeorefModelFacts {
  const schema = String(store.schemaVersion ?? '');
  const effective = effectiveEntities(store, view);
  const unknown: string[] = [];
  const live = (type: string): number[] => effective.idsOf(type);
  const attributes = (id: number): unknown[] => {
    const read = effective.attributesOf(id);
    if ('unknown' in read) { unknown.push(read.unknown); return []; }
    return read.attributes;
  };

  const sites = live('IFCSITE');
  const contexts = live('IFCGEOMETRICREPRESENTATIONCONTEXT');
  const contextTypes = new Map<number, string>();
  // The planner's preference, applied to every candidate: a 3D 'Model' context, then any other 3D one, then the rest
  // (in file order within each tier), so what is left after a later deletion is what a fresh plan would pick.
  const tier = new Map<number, number>();
  for (const id of contexts) {
    const attrs = attributes(id);
    const type = typeof attrs[1] === 'string' ? attrs[1] : '';
    contextTypes.set(id, type);
    if (attrs[2] === 3) {
      tier.set(id, type.trim().toUpperCase() === 'MODEL' ? 0 : 1);
    }
  }
  const owner = laterGeoreferenceProject(store);
  // Whose a context or a site is once the session is saved: it may have given them to another project (#14634).
  const projects = live('IFCPROJECT');
  // @raw-entity-enumeration-ok the values are in the unit of the opened file, whatever this session deleted since
  const unitProject = owner ?? store.entityIndex?.byType.get('IFCPROJECT')?.[0];
  const deletedUnitProject = unitProject === undefined || projects.includes(unitProject) ? null : unitProject;
  const subContexts = new Set(live('IFCGEOMETRICREPRESENTATIONSUBCONTEXT'));
  const contextProject = (id: number | undefined): number | undefined => contextOwnerProject(store, id, {
    projects, read: (record) => ({ type: subContexts.has(record) ? 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT' : '', attributes: attributes(record) }),
  });
  const ownerOf = createSessionProjectResolver(store, view, projects);
  const projectOf = (host: number): number | undefined => (projects.includes(host) ? host : ownerOf(host, host));
  // What is written for a project in another unit than the values are in, or in one that cannot be read, is no anchor.
  const takesValues = (project: number | undefined): boolean =>
    // An object of no project that is left is read in the unit of the first one that is.
    (owner === undefined ? hasFileLengthUnit(store, project ?? projects[0], deletedUnitProject !== null) : project === owner);
  const anchors = sites.filter((id) => takesValues(projectOf(id)));
  const ranked = contexts.filter((id) => takesValues(contextProject(id))).sort((a, b) => (tier.get(a) ?? 2) - (tier.get(b) ?? 2));
  const sourceCrsOf = (id: number): number | null => {
    const ref = attributes(id)[0];
    return typeof ref === 'number' ? ref : null;
  };
  const header = store.sourceHeader ?? (store.source?.length ? parseSourceHeader(store.source) : undefined);
  const fileSchema = header?.schemaIdentifiers?.[0] || schema;
  const facts: GeorefModelFacts = {
    schema,
    fileSchema,
    storage: storageForSchema(schema),
    supportsScaled: schema === 'IFC4X3' && declaresMapConversionScaled(fileSchema),
    contexts,
    contextTypes,
    preferredContext: ranked[0] ?? null,
    rankedContexts: ranked,
    sites,
    anchorSites: owner === undefined && anchors.length > 0 ? sites : anchors,
    deletedUnitProject,
    unreadableUnitConversion: null,
    mapConversions: [
      ...live('IFCMAPCONVERSION').map((id) => ({ id, scaled: false, sourceCrs: sourceCrsOf(id) })),
      ...live('IFCMAPCONVERSIONSCALED').map((id) => ({ id, scaled: true, sourceCrs: sourceCrsOf(id) })),
    ],
    rigidOperations: live('IFCRIGIDOPERATION'),
    projectedCRS: live('IFCPROJECTEDCRS'),
    geographicCRS: live('IFCGEOGRAPHICCRS'),
    wellKnownText: live('IFCWELLKNOWNTEXT').map((id) => {
      const crs = attributes(id)[1];
      return { id, crs: typeof crs === 'number' ? crs : null };
    }),
    // IfcSite: RefLatitude [9], RefLongitude [10] in IFC2X3, IFC4 and IFC4X3.
    sitesWithLatLong: sites.filter((id) => {
      const attrs = attributes(id);
      return Array.isArray(attrs[9]) && Array.isArray(attrs[10]);
    }),
    ePSetMapConversion: null,
    ePSetProjectedCRS: null,
    ePSets: [],
    unknown,
  };

  // Every schema: the reader falls back to the convention sets whatever the file's schema, so a writer must know
  // every copy of them, on any host or on none (see `locateConventionSets`).
  if (view) {
    const located = locateConventionSets(store, view, effective, new Set([...sites, ...live('IFCPROJECT'), ...live('IFCBUILDING')]));
    facts.ePSetMapConversion = located.mapConversion;
    facts.ePSetProjectedCRS = located.projectedCRS;
    facts.ePSets = located.copies;
  }
  const record = facts.mapConversions.find(({ sourceCrs }) => hasUnreadableLengthUnit(store, contextProject(sourceCrs ?? undefined)));
  const set = facts.ePSetMapConversion;
  if (record) facts.unreadableUnitConversion = `${record.scaled ? 'IfcMapConversionScaled' : 'IfcMapConversion'} #${record.id}`;
  // In the file, which its numbers were read from, or once saved.
  else if (facts.mapConversions.length === 0 && set && [resolveOwningIfcProjectId(store.entityIndex, store.relationships, set.hostId), projectOf(set.hostId)]
    .some((project) => hasUnreadableLengthUnit(store, project))) facts.unreadableUnitConversion = `${set.name} on #${set.hostId}`;
  return facts;
}

/** `#12, #40` for messages. */
export function idList(ids: readonly number[]): string {
  return ids.map((id) => `#${id}`).join(', ');
}
