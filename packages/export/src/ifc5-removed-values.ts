/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the session removed from an element, for a changes-only IFCX file (#15040). The file is laid over its source,
 * where a key it leaves out keeps the old value. `null` removes one: for IFCX composition that is an opinion like any other.
 */

import { StringTable } from '@ifc-lite/data';
import { extractProperties, isTypedPropertyValue, parseUserKey, parseV5aKey, type ComposedNode } from '@ifc-lite/ifcx';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { getEffectiveEntityIndex } from './effective-index.js';
import {
  createIfc5RootAttributeReader, IFCX_ROOT_ATTR_KEYS, isIfcxRootText, type Ifc5RootAttributeReader, type Ifc5RootAttributes,
} from './ifc5-effective-rows.js';
import { IFC5_KNOWN_PROP_NAMES, setMemberKey } from './ifc5-export-helpers.js';
import { projectsAsOpened } from './ifc5-project-units.js';
import { filterProjectedIfcxRootPsets, isStepTypeObject, readPsetsForIfc5, writePsetProperties } from './ifc5-pset-properties.js';
import { Ifc5PropertyUnits } from './ifc5-property-units.js';
import { Ifc5QuantityWriter } from './ifc5-quantities.js';
import { Ifc5QuantityReader } from './ifc5-quantity-read.js';
import { buildIfc5TreeScope } from './ifc5-tree-scope.js';

type Attributes = Record<string, unknown>;
const NAME = 'bsi::ifc::prop::Name', LEGACY_NAME = 'bsi::ifc::name';
const { description: DESCRIPTION, objectType: OBJECT_TYPE, elementType: ELEMENT_TYPE, tag: TAG, longName: LONG_NAME, predefinedType: PREDEFINED_TYPE } = IFCX_ROOT_ATTR_KEYS;
const ROOT_ATTR_KEYS: ReadonlySet<string> = new Set([NAME, LEGACY_NAME, DESCRIPTION, OBJECT_TYPE, ELEMENT_TYPE, TAG, LONG_NAME, PREDEFINED_TYPE]);
/** The set the IFCX reader gives a quantity whose key names none. */
const BASE_QUANTITIES = /^(Qto_.*)?BaseQuantities$/;

/** Members of the sets of an element: `set, name` with the value. */
class Members {
  private readonly values = new Map<string, string>();
  private readonly byName = new Map<string, Set<string>>();
  /** The properties with their type and unit: 3 ft is not 3 m. */
  private readonly properties = new Map<string, { name: string; text: string }>();
  add(set: string, name: string, value: unknown): void {
    const text = JSON.stringify(value) ?? 'null';
    this.values.set(JSON.stringify([set, name]), text);
    const known = this.byName.get(name);
    if (known) known.add(text); else this.byName.set(name, new Set([text]));
  }
  addProperty(set: string, { name, value, dataType, unit }: { name: string; value: unknown; dataType?: string; unit?: string }): void {
    this.add(set, name, value);
    this.properties.set(JSON.stringify([set, name]), { name, text: JSON.stringify([value, dataType?.toUpperCase(), unit]) });
  }
  /** The properties that `other` has too, with another value, type or unit. */
  editedIn(other: Members): { members: Set<string>; names: Set<string> } {
    const edited = [...this.properties].filter(([member, { text }]) => { const now = other.properties.get(member); return now !== undefined && now.text !== text; });
    return { members: new Set(edited.map(([member]) => member)), names: new Set(edited.map(([, { name }]) => name)) };
  }
  has(set: string, name: string): boolean { return this.values.has(JSON.stringify([set, name])); }
  hasValue(name: string, value: unknown): boolean { return this.byName.get(name)?.has(JSON.stringify(isTypedPropertyValue(value) ? value.value : value) ?? 'null') ?? false; }
  isSame(other: Members, set: string, name: string): boolean { return this.values.get(JSON.stringify([set, name])) === other.values.get(JSON.stringify([set, name])); }
  hasAll(other: Members): boolean { return [...other.values].every(([member, value]) => this.values.get(member) === value); }
}

interface Stated {
  /** The members an attribute of an IFCX file stands for, as the reader names them. */
  members: [set: string, name: string][];
  /** The name whose value it only repeats: the reader passes over such a key. */
  repeats?: string;
}

function statedBy(key: string, value: unknown, source: Members, baseQuantities: readonly string[]): Stated {
  const node: ComposedNode = { path: '', attributes: new Map([[key, value]]), children: new Map() };
  const properties = extractProperties(new Map([['', node]]), new Map([['', 1]]), new StringTable()).getForEntity(1);
  const qualified = parseV5aKey(key);
  const name = (qualified ?? parseUserKey(key))?.name ?? key.slice(key.lastIndexOf('::') + 2);
  // What gives no property is a quantity, or an attribute that is neither.
  const candidates = properties.length > 0 ? properties.flatMap((set) => set.properties.map((property): [string, string] => [set.name, property.name]))
    : (qualified ? [qualified.setName] : baseQuantities).map((set): [string, string] => [set, name]);
  const members = candidates.filter(([set, member]) => source.has(set, member));
  return members.length === 0 && !qualified && source.hasValue(name, value) ? { members, repeats: name } : { members };
}

/** Adds the removals of one element to its attributes. `now` holds the session's current root attributes. */
export type RemovedValues = (attributes: Attributes, entityId: number, now: { name: string } & Ifc5RootAttributes) => void;

/** For a changes-only export of `view`; without one there is nothing to remove. `parentOf` is the tree with its edits. */
export function removedValues(
  store: IfcDataStore, view: MutablePropertyView | null, onlyKnown: boolean, includeProperties = true, parentOf: ReadonlyMap<number, number> = new Map(),
  rootReader: Ifc5RootAttributeReader = createIfc5RootAttributeReader(store, null, false),
): RemovedValues {
  if (!view) return () => {};
  // What the source says is in the units of the project the element was in there. The tree decides only between several projects.
  const parentBefore = projectsAsOpened(store).length < 2 ? parentOf
    : buildIfc5TreeScope(store, getEffectiveEntityIndex(store, null, false), null).parentOf;
  const before = new Ifc5QuantityWriter(store, null, false, parentBefore), after = new Ifc5QuantityWriter(store, view, false, parentOf);
  const unitsBefore = new Ifc5PropertyUnits(store, null, parentBefore), unitsAfter = new Ifc5PropertyUnits(store, view, parentOf);
  const quantitiesBefore = new Ifc5QuantityReader(store, null), quantitiesAfter = new Ifc5QuantityReader(store, view);

  const cleared = (id: number, now: { name: string } & Ifc5RootAttributes): string[] => {
    const source = rootReader.source(id);
    return [
      ...(store.entities.getName(id) && !now.name ? [NAME] : []),
      ...(source.description !== undefined && now.description === undefined ? [DESCRIPTION] : []),
      ...(source.objectType !== undefined && now.objectType === undefined ? [OBJECT_TYPE] : []),
      ...(source.elementType !== undefined && now.elementType === undefined ? [ELEMENT_TYPE] : []),
      ...(source.tag !== undefined && now.tag === undefined ? [TAG] : []),
      ...(source.longName !== undefined && now.longName === undefined ? [LONG_NAME] : []),
      // Only a direct clear masks a source choice. Unedited rows also omit this key (#15380).
      ...(source.predefinedType != null && now.predefinedType === null ? [PREDEFINED_TYPE] : []),
    ];
  };

  /**
   * A view without a reader of its own knows only its edits, and what it does not know is not removed.
   * The view wants a `globalId` for each set. A set can lack one, and nothing here reads or writes it.
   */
  const propertySets = (id: number, own: MutablePropertyView | null): ReturnType<typeof readPsetsForIfc5> =>
    !own || isStepTypeObject(store, own, id) || own.getBasePropertiesForEntity(id).length > 0
      ? readPsetsForIfc5(store, own, id, own !== null, rootReader.ifcxNode)
      : filterProjectedIfcxRootPsets(
        store,
        own,
        id,
        own.getForEntity(id, (base) => store.onDemandPropertyMap?.has(base)
          ? extractPropertiesOnDemand(store, base, own).map((set) => ({ ...set, globalId: set.globalId ?? '' })) : store.properties?.getForEntity(base) ?? []),
        rootReader.ifcxNode,
      );

  /** The source is a file this exporter writes from the unedited model, with all properties or only the official ones. */
  const written = (id: number, own: MutablePropertyView | null, quantities: Ifc5QuantityWriter, units: Ifc5PropertyUnits): Attributes => {
    const attributes: Attributes = {};
    writePsetProperties(attributes, id, propertySets(id, own), false, units, { unrepresentedPropertySets: [], propertyCollisions: [], roundedIntegers: [], propertiesLeftOut: [] });
    quantities.write(attributes, id);
    return attributes;
  };

  const members = (id: number, own: MutablePropertyView | null, quantities: Ifc5QuantityReader): Members => {
    const result = new Members();
    for (const { name: set, properties } of propertySets(id, own)) for (const property of properties) result.addProperty(set, property);
    for (const { setName, quantity, missing } of quantities.read(id)) if (!missing) result.add(setName, quantity.name, quantity.value);
    return result;
  };

  return (attributes, id, now) => {
    if (view.hasNewEntity(id)) return;
    const gone = cleared(id, now);
    const node = rootReader.ifcxNode(id);
    // `nodeName()` reads legacy `bsi::ifc::name` before `bsi::ifc::prop::Name`, so any edit to Name must remove it.
    if (node?.attributes.has(LEGACY_NAME) && now.name !== store.entities.getName(id)) gone.push(LEGACY_NAME);
    if (includeProperties) {
      if (!node) {
        const current = written(id, view, after, unitsAfter);
        const source = written(id, null, before, unitsBefore);
        // A file with official names only does not hold the new value of a typed key.
        const outdated = (key: string): boolean => onlyKnown && IFC5_KNOWN_PROP_NAMES.has(parseV5aKey(key)?.name ?? '') && JSON.stringify(current[key]) !== JSON.stringify(source[key]);
        gone.push(...Object.keys(source).filter((key) => !Object.hasOwn(current, key) || outdated(key)));
      } else {
        const source = members(id, null, quantitiesBefore), current = members(id, view, quantitiesAfter);
        const baseQuantities = [...new Set(quantitiesBefore.read(id).map(({ setName }) => setName))].filter((name) => BASE_QUANTITIES.test(name));
        const edited = source.editedIn(current);
        if (edited.members.size > 0 || !current.hasAll(source)) for (const [key, value] of node.attributes) {
          if (ROOT_ATTR_KEYS.has(key) && isIfcxRootText(node, key === NAME || key === LEGACY_NAME ? 'Name' : key.slice('bsi::ifc::prop::'.length))) continue;
          const { members: stated, repeats } = statedBy(key, value, source, baseQuantities);
          // Where the file does not hold the new value under this key, the old one must not stay. Names it never holds are not its concern.
          const outdated = !Object.hasOwn(attributes, key) && (stated.some(([set, name]) => edited.members.has(JSON.stringify([set, name])) && (!onlyKnown || IFC5_KNOWN_PROP_NAMES.has(name)))
            || (repeats !== undefined && edited.names.has(repeats)));
          const lost = stated.filter(([set, name]) => !current.has(set, name));
          // The new value of an edited member is in the file under this exporter's own key.
          const replaced = stated.length > 0 && stated.every(([set, name]) => !current.isSame(source, set, name) && Object.hasOwn(attributes, setMemberKey(set, name)));
          if (outdated || replaced || (lost.length > 0 && (lost.length === stated.length || !onlyKnown)) || (repeats !== undefined && !current.hasValue(repeats, value))) gone.push(key);
        }
      }
    }
    // Without a Name a reader takes the key of the element in the tree, which is the old name. An empty one is a name.
    // A Name this export already wrote stays; '' is only for a Name that is actually empty.
    for (const key of gone) {
      if (key === NAME) {
        if (!attributes[NAME]) attributes[NAME] = '';
      } else if (!Object.hasOwn(attributes, key)) {
        attributes[key] = null;
      }
    }
  };
}
