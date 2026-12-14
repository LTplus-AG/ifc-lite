/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bridge schema — bim.create namespace methods.
 *
 * Auto-discovers public methods on IfcCreator.prototype and builds
 * the corresponding bridge method schemas. Adding a new public method
 * to IfcCreator automatically exposes it in the sandbox.
 */

import { IfcCreator } from '@ifc-lite/sdk';
import type { MethodSchema } from './bridge-schema.js';
import { creatorRegistry } from './creator-registry.js';
import { buildScheduleMethods, SCHEDULE_SPECIAL_METHOD_NAMES } from './bridge-create-schedule.js';
import { buildCostMethods, COST_SPECIAL_METHOD_NAMES } from './bridge-create-cost.js';
import { CREATE_METHOD_SEMANTICS } from './bridge-create-semantics.js';

// ============================================================================
// Auto-discovery for bim.create (IfcCreator methods)
// ============================================================================

/**
 * Classify IfcCreator methods by their signature pattern so we can
 * auto-generate the correct bridge wiring.
 *
 * Patterns (all prepend a `handle` arg for the creator registry):
 *   'storey-params'  — (storeyId: number, params: object) → number
 *   'element-params' — (elementId: number, params: object) → number | void
 *   'single-dump'    — (params: object) → number
 *   'no-args'        — () → value  (e.g. getWorldPlacementId)
 *   'special'        — handled individually (project, toIfc, setColor)
 */
type MethodPattern = 'storey-params' | 'element-params' | 'single-dump' | 'no-args' | 'special';

/** Methods with non-standard signatures that need hand-written wiring */
const SPECIAL_METHODS = new Set<string>([
  'constructor', 'toIfc', 'setColor',
  // Scheduling / cost live in their own bridge modules; the exported name lists keep them in sync.
  ...SCHEDULE_SPECIAL_METHOD_NAMES, ...COST_SPECIAL_METHOD_NAMES,
]);

/**
 * Explicit allow-list of IfcCreator methods exposed in the sandbox.
 * Only methods in this set (or in SPECIAL_METHODS/ELEMENT_METHODS/ZERO_ARG_METHODS)
 * are wired. This prevents accidental exposure of private/internal helpers.
 */
const ALLOWED_METHODS = new Set([
  // Spatial structure
  'addIfcBuildingStorey',
  // Building elements
  'addIfcWall', 'addIfcSlab', 'addIfcColumn', 'addIfcBeam',
  'addIfcStair', 'addIfcRoof', 'addIfcGableRoof', 'addIfcWallDoor', 'addIfcWallWindow', 'addIfcDoor', 'addIfcWindow',
  'addIfcRamp', 'addIfcRailing', 'addIfcPlate', 'addIfcMember',
  'addIfcFooting', 'addIfcPile', 'addIfcSpace', 'addIfcCurtainWall',
  'addIfcFurnishingElement', 'addIfcBuildingElementProxy',
  // Specialized profiles
  'addIfcCircularColumn', 'addIfcIShapeBeam',
  'addIfcLShapeMember', 'addIfcTShapeMember', 'addIfcUShapeMember',
  'addIfcHollowCircularColumn', 'addIfcRectangleHollowBeam',
  // Generic element creation
  'addElement', 'addAxisElement', 'createProfile',
  // Properties and materials
  'addIfcPropertySet', 'addIfcElementQuantity', 'addIfcMaterial',
  // Scheduling / 4D (IfcTask, IfcWorkSchedule, IfcRelSequence)
  'addIfcWorkSchedule', 'addIfcWorkPlan', 'addIfcTask', 'addIfcRelSequence',
  // Canonical IFC relationship names — preferred for schema compliance.
  'addIfcRelAssignsToControl', 'addIfcRelAssignsToProcess', 'addIfcRelNests',
  // Ergonomic aliases retained for script authors.
  'assignTasksToWorkSchedule', 'assignSchedulesToWorkPlan',
  'assignProductsToTask', 'nestTasks',
  // Low-level geometry
  'getWorldPlacementId',
]);

/** Methods that take (elementId, def) instead of (storeyId, params) */
const ELEMENT_METHODS = new Set([
  'addIfcWallDoor', 'addIfcWallWindow',
  'addIfcPropertySet', 'addIfcElementQuantity', 'addIfcMaterial',
]);

/** Methods that take a single params object after the handle */
const SINGLE_DUMP_METHODS = new Set([
  'createProfile',
]);

/** Methods with zero args (just need the handle) */
const ZERO_ARG_METHODS = new Set([
  'getWorldPlacementId',
]);

function classifyMethod(name: string): MethodPattern {
  if (SPECIAL_METHODS.has(name)) return 'special';
  if (ZERO_ARG_METHODS.has(name)) return 'no-args';
  if (SINGLE_DUMP_METHODS.has(name)) return 'single-dump';
  if (ELEMENT_METHODS.has(name)) return 'element-params';
  return 'storey-params';
}

/** Humanize a method name for the doc string */
function methodDoc(name: string): string {
  // addIfcWall → 'Add an IfcWall'
  // addElement → 'Add a generic element'
  // createProfile → 'Create a profile from a ProfileDef'
  if (name === 'addIfcMaterial') return 'Associate a material with an element via IfcRelAssociatesMaterial (deferred to toIfc). Returns nothing.';
  if (name === 'addIfcBuildingStorey') return 'Add a building storey. Returns storey expressId.';
  if (name === 'addIfcGableRoof') return 'Add a dual-pitch gable roof. `Slope` is in radians. Returns roof expressId.';
  if (name === 'addIfcWallDoor') return 'Add a door hosted in a wall opening. Position is wall-local [alongWall, 0, baseHeight]. Returns door expressId.';
  if (name === 'addIfcWallWindow') return 'Add a window hosted in a wall opening. Position is wall-local [alongWall, 0, sillHeight]. Returns window expressId.';
  if (name === 'addElement') return 'Create an IFC product a storey can hold (element, other product or IfcSpace; groups and other spatial elements throw) with a profile at a placement. Returns expressId.';
  if (name === 'addAxisElement') return 'Create an IFC product a storey can hold (element, other product or IfcSpace; groups and other spatial elements throw) extruded along a Start→End axis. Returns expressId.';
  if (name === 'createProfile') return 'Create a profile from a ProfileDef union. Returns profile ID.';
  if (name === 'getWorldPlacementId') return 'Get the world placement ID for use with addLocalPlacement.';
  if (name.startsWith('addIfc')) {
    const entity = name.slice(3); // remove 'add', keep 'IfcWall' etc.
    return `Add ${entity}. Returns expressId.`;
  }
  if (name.startsWith('add')) {
    const what = name.slice(3);
    return `Add ${what}. Returns ID.`;
  }
  return `Call ${name} on the creator.`;
}

/**
 * Build all bim.create method schemas by discovering public methods
 * on IfcCreator.prototype. New methods are automatically exposed.
 */
export function buildCreateMethods(): MethodSchema[] {
  const methods: MethodSchema[] = [];

  // ── Special: project (creates IfcCreator, returns handle) ──
  methods.push({
    name: 'project',
    doc: 'Create a new IFC project. Returns a creator handle (number).',
    args: ['dump'],
    paramNames: ['params'],
    tsParamTypes: ['{ Name?: string; Description?: string; Schema?: string; LengthUnit?: string; Currency?: string; Author?: string; Organization?: string }'],
    tsReturn: 'number',
    call: (_sdk, args, context) => {
      const params = (args[0] ?? {}) as ConstructorParameters<typeof IfcCreator>[0];
      const creator = new IfcCreator(params);
      return creatorRegistry.registerForSession(context.sandboxSessionId, creator);
    },
    returns: 'value',
    llmSemantics: CREATE_METHOD_SEMANTICS.project,
  });

  // ── Special: toIfc (finalizes + cleans up handle) ──
  methods.push({
    name: 'toIfc',
    doc: 'Generate the IFC STEP file content. Returns { content, entities, stats }.',
    args: ['number'],
    paramNames: ['handle'],
    tsReturn: '{ content: string; entities: Array<{ expressId: number; type: string; Name?: string }>; stats: { entityCount: number; fileSize: number } }',
    call: (_sdk, args, context) => {
      const handle = args[0] as number;
      try {
        const creator = creatorRegistry.getForSession(context.sandboxSessionId, handle);
        return creator.toIfc();
      } finally {
        creatorRegistry.removeForSession(context.sandboxSessionId, handle);
      }
    },
    returns: 'value',
    llmSemantics: CREATE_METHOD_SEMANTICS.toIfc,
  });

  // ── Special: setColor (unique signature: handle, elementId, name, rgb) ──
  methods.push({
    name: 'setColor',
    doc: 'Assign a named colour to an element. Call before toIfc().',
    args: ['number', 'number', 'string', 'dump'],
    paramNames: ['handle', 'elementId', 'name', 'rgb'],
    tsReturn: 'void',
    call: (_sdk, args, context) => {
      const creator = creatorRegistry.getForSession(context.sandboxSessionId, args[0] as number);
      creator.setColor(args[1] as number, args[2] as string, args[3] as [number, number, number]);
    },
    returns: 'void',
    llmSemantics: CREATE_METHOD_SEMANTICS.setColor,
  });

  // ── Scheduling / 4D and Cost / 5D ──────────────────────────
  // Both live in dedicated modules so this file stays inside its budget: adding
  // a method means touching only `bridge-create-schedule.ts` / `-cost.ts`.
  methods.push(...buildScheduleMethods(), ...buildCostMethods());

  // ── Auto-discover all other public methods from IfcCreator.prototype ──
  // Type-safe dynamic dispatch: methods are validated against ALLOWED_METHODS.
  const invokeCreator = (creator: IfcCreator, methodName: string, callArgs: unknown[]): unknown => {
    const fn: unknown = Reflect.get(creator, methodName);
    if (typeof fn !== 'function') throw new Error(`IfcCreator.${methodName} is not a function`);
    return Reflect.apply(fn, creator, callArgs);
  };
  const methodNames = Object.getOwnPropertyNames(IfcCreator.prototype)
    .filter(name => typeof Reflect.get(IfcCreator.prototype, name) === 'function' && ALLOWED_METHODS.has(name)).sort();

  for (const name of methodNames) {
    const pattern = classifyMethod(name);
    if (pattern === 'special') continue; // already handled above

    switch (pattern) {
      case 'storey-params':
        // addIfcBuildingStorey takes (params) — 1 arg after handle
        if (name === 'addIfcBuildingStorey') {
          methods.push({
            name,
            doc: methodDoc(name),
            args: ['number', 'dump'],
            paramNames: ['handle', 'params'],
            tsReturn: 'number',
            call: (_sdk, args, context) => {
              const creator = creatorRegistry.getForSession(context.sandboxSessionId, args[0] as number);
              return invokeCreator(creator, name, [args[1]]);
            },
            returns: 'value',
            llmSemantics: CREATE_METHOD_SEMANTICS[name],
          });
        } else {
          // Standard: (storeyId, params) — 2 args after handle
          methods.push({
            name,
            doc: methodDoc(name),
            args: ['number', 'number', 'dump'],
            paramNames: ['handle', 'storeyId', 'params'],
            tsReturn: 'number',
            call: (_sdk, args, context) => {
              const creator = creatorRegistry.getForSession(context.sandboxSessionId, args[0] as number);
              return invokeCreator(creator, name, [args[1], args[2]]);
            },
            returns: 'value',
            llmSemantics: CREATE_METHOD_SEMANTICS[name],
          });
        }
        break;

      case 'element-params':
        // (elementId, def) — 2 args after handle, may return number or void
        methods.push({
          name,
          doc: methodDoc(name),
          args: ['number', 'number', 'dump'],
          paramNames: ['handle', name === 'addIfcWallDoor' || name === 'addIfcWallWindow' ? 'wallId' : 'elementId', 'params'],
          tsReturn: name === 'addIfcMaterial' ? 'void' : 'number',
          call: (_sdk, args, context) => {
            const creator = creatorRegistry.getForSession(context.sandboxSessionId, args[0] as number);
            return invokeCreator(creator, name, [args[1], args[2]]);
          },
          returns: name === 'addIfcMaterial' ? 'void' : 'value',
          llmSemantics: CREATE_METHOD_SEMANTICS[name],
        });
        break;

      case 'single-dump':
        methods.push({
          name,
          doc: methodDoc(name),
          args: ['number', 'dump'],
          paramNames: ['handle', 'profile'],
          tsReturn: 'number',
          call: (_sdk, args, context) => {
            const creator = creatorRegistry.getForSession(context.sandboxSessionId, args[0] as number);
            return invokeCreator(creator, name, [args[1]]);
          },
          returns: 'value',
          llmSemantics: CREATE_METHOD_SEMANTICS[name],
        });
        break;

      case 'no-args':
        methods.push({
          name,
          doc: methodDoc(name),
          args: ['number'],
          paramNames: ['handle'],
          tsReturn: 'number',
          call: (_sdk, args, context) => {
            const creator = creatorRegistry.getForSession(context.sandboxSessionId, args[0] as number);
            return invokeCreator(creator, name, []);
          },
          returns: 'value',
          llmSemantics: CREATE_METHOD_SEMANTICS[name],
        });
        break;
    }
  }

  return methods;
}
