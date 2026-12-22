/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ExportIssue, ExportScene, ExportSpatialNode } from '@ifc-lite/ifcx';
import { frameOf, type Placements } from './frames.js';
import { nodeGuid, roleGuid, type Role } from './identity.js';
import { isTooLong } from './settable-attributes.js';
import { enumeration, list, real, str, type StepRecords, type StepToken } from './step-records.js';

type Report = (path: string, code: ExportIssue['code'], message: string) => void;

/** A project, spatial node or synthesized level that was written. */
interface Level {
  /** Node path, or `<anchor>/#<role>` of a synthesized level. Roles of what hangs below it start with this. */
  anchor: string;
  className: string;
  entity: StepToken;
  placement: StepToken | undefined;
  parent: Level | undefined;
  children: Level[];
  synthesized: boolean;
  /** Place in the file. A synthesized level comes after the written ones. */
  order: number;
  elements: StepToken[];
}

/** The levels an IFC file is expected to have between its project and an element, outermost first. */
const LEVELS = ['IfcSite', 'IfcBuilding', 'IfcBuildingStorey'] as const;
/** What each level may stand in, by rule SPS002 of the buildingSMART validation service. */
const PARENTS: Readonly<Record<string, readonly string[]>> = {
  IfcSite: ['IfcProject', 'IfcSite'],
  IfcBuilding: ['IfcProject', 'IfcSite', 'IfcBuilding'],
  IfcBuildingStorey: ['IfcProject', 'IfcSite', 'IfcBuilding', 'IfcBuildingStorey'],
  IfcSpace: ['IfcProject', 'IfcSite', 'IfcBuilding', 'IfcBuildingStorey', 'IfcSpace'],
};
const ROLES = {
  IfcSite: ['#site', '#site/aggregates'],
  IfcBuilding: ['#building', '#building/aggregates'],
  IfcBuildingStorey: ['#storey', '#storey/contains'],
} as const satisfies Record<string, readonly Role[]>;

/** The name of a node, or none when IFC cannot hold it. */
export function nameOf(name: string, path: string, report: Report): StepToken | undefined {
  if (!isTooLong(name)) return str(name);
  report(path, 'stringLength', 'The name has more than 255 characters, and is left out');
  return undefined;
}

/** Project, site, building and storey, with the levels a file lacks. */
export class SpatialStructure {
  private readonly project: Level;
  private readonly levels = new Map<ExportSpatialNode, Level>();
  private readonly all: Level[] = [];

  constructor(
    private readonly records: StepRecords,
    private readonly placements: Placements,
    project: StepToken,
    scene: ExportScene,
    report: Report,
  ) {
    this.project = {
      anchor: scene.projectPath, className: 'IfcProject', entity: project, placement: undefined,
      parent: undefined, children: [], synthesized: false, order: 0, elements: [],
    };
    for (const node of scene.spatial) this.write(node, report);
    // A building found later in the file does not change what an earlier one gets.
    for (const building of this.all.filter(({ className }) => className === 'IfcBuilding')) this.storeyOf(building);
  }

  placementOf(node: ExportSpatialNode | undefined): StepToken | undefined {
    return node && this.levels.get(node)?.placement;
  }

  /** Contain an element in the storey or space above it, or in the storey its place in the file leads to. */
  contain(element: StepToken, spatial: ExportSpatialNode | undefined): void {
    const above = spatial && this.levels.get(spatial);
    const level = above && ['IfcBuildingStorey', 'IfcSpace'].includes(above.className) ? above : this.defaultStorey(above);
    level.elements.push(element);
  }

  /** Write the relationships, once every element is contained. */
  finish(): void {
    for (const level of [this.project, ...this.all]) {
      if (level.children.length) {
        this.records.add('IfcRelAggregates', {
          GlobalId: this.relationGuid(level, 'aggregates'), RelatingObject: level.entity,
          RelatedObjects: list(level.children.map(({ entity }) => entity)),
        });
      }
      if (level.elements.length) {
        this.records.add('IfcRelContainedInSpatialStructure', {
          GlobalId: this.relationGuid(level, 'contains'), RelatedElements: list(level.elements), RelatingStructure: level.entity,
        });
      }
    }
  }

  private relationGuid(level: Level, relation: 'aggregates' | 'contains'): StepToken {
    if (!level.synthesized) return roleGuid(level.anchor, `#${relation}`);
    // The anchor of a synthesized level ends in its own role, and the closed list has its relationships under the level above.
    const at = level.anchor.lastIndexOf('/#');
    return roleGuid(level.anchor.slice(0, at), `${level.anchor.slice(at + 1)}/${relation}` as Role);
  }

  private add(level: Omit<Level, 'children' | 'elements'>): Level {
    const added: Level = { ...level, children: [], elements: [] };
    added.parent?.children.push(added);
    this.all.push(added);
    return added;
  }

  private write(node: ExportSpatialNode, report: Report): void {
    const frame = frameOf(node.matrix);
    if (!frame || frame.mirrored) {
      throw new Error(`${node.path}: the transform of a spatial node must be a rotation and a translation, and this one ${frame ? 'mirrors' : 'is none'}`);
    }
    const above = node.parent ? this.levels.get(node.parent)! : this.project;
    if (!PARENTS[node.className]?.includes(above.className)) {
      throw new Error(`${node.path}: IFC has no ${node.className} below ${above.className}`);
    }
    const parent = this.missingAbove(node, above);
    const placement = this.placements.local(parent.placement, frame.matrix);
    this.levels.set(node, this.add({
      anchor: node.path, className: node.className, parent, synthesized: false, order: node.order, placement,
      entity: this.records.add(node.className, {
        GlobalId: nodeGuid(node.path), Name: nameOf(node.name, node.path, report), ObjectPlacement: placement,
        CompositionType: enumeration('ELEMENT'),
        // IFC4.3 deprecates it.
        ...(node.className === 'IfcBuildingStorey' && node.elevation !== undefined && this.records.schema.name === 'IFC4'
          && { Elevation: real(node.elevation) }),
      }),
    }));
  }

  /** The level a node hangs under, with the levels between the two synthesized. */
  private missingAbove(node: ExportSpatialNode, above: Level): Level {
    const rank = (name: string): number => (LEVELS as readonly string[]).indexOf(name);
    let level = above;
    if (rank(node.className) < 0) return level;
    for (const name of LEVELS.slice(rank(above.className) + 1, rank(node.className))) level = this.synthesize(level, name);
    return level;
  }

  private synthesize(parent: Level, className: (typeof LEVELS)[number]): Level {
    const [role] = ROLES[className];
    const anchor = `${parent.anchor}/${role}`;
    const existing = parent.children.find(child => child.anchor === anchor);
    if (existing) return existing;
    const placement = this.placements.local(parent.placement);
    return this.add({
      anchor, className, parent, synthesized: true, order: Infinity, placement,
      entity: this.records.add(className, {
        GlobalId: roleGuid(parent.anchor, role), ObjectPlacement: placement, CompositionType: enumeration('ELEMENT'),
      }),
    });
  }

  /** The first level of a class in the order of the file, a synthesized one only without another. */
  private first(className: string, matches: (level: Level) => boolean = () => true): Level | undefined {
    let found: Level | undefined;
    for (const level of this.all) {
      if (level.className === className && matches(level) && (!found || level.order < found.order)) found = level;
    }
    return found;
  }

  private storeyOf(building: Level): Level {
    return this.first('IfcBuildingStorey', storey => {
      let at = storey.parent;
      while (at && at.className !== 'IfcBuilding') at = at.parent;
      return at === building;
    }) ?? this.synthesize(building, 'IfcBuildingStorey');
  }

  /** Where something without a storey goes: its building, else the first one, else one that is made for it. */
  private defaultStorey(above: Level | undefined): Level {
    for (let at = above; at; at = at.parent) {
      if (at.className === 'IfcBuildingStorey') return at;
      if (at.className === 'IfcBuilding') return this.storeyOf(at);
    }
    const building = this.first('IfcBuilding')
      ?? this.synthesize(this.first('IfcSite') ?? this.synthesize(this.project, 'IfcSite'), 'IfcBuilding');
    return this.storeyOf(building);
  }
}
