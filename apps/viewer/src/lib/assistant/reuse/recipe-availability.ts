/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Host availability for recipe steps. Each step kind derives its
 * requirements; the host snapshot says which are met right now.
 *
 * Two classes of requirement:
 * - grants: things no recipe step can produce (a configured BCF server, a
 *   configured assistant model, a referenced saved graph). A recipe with a
 *   missing grant is refused before it starts, with the reasons.
 * - state: things earlier steps or ordinary use produce (loaded models, a
 *   finished check). A step whose state is missing is disabled with a reason
 *   but the walk-through may still start.
 */

import { loadBcfServerConfig } from '@/services/bcf-server-config';
import { UNCONFIGURED_MODEL_ID } from '@/lib/llm/models';
import { isPanelOffered } from '@/lib/panels/availability';
import type { WorkspacePanelId } from '@/lib/panels/registry';
import type { ViewerState } from '@/store';
import { sourceActionAvailability } from '../adapters/actions';
import { adapterFor, ADAPTERS } from '../adapters/registry';
import type { AssistantSource } from '../sources';
import type { AssistantRecipe, RecipeStep } from './recipe';

export type HostRequirement =
  | 'evidence' | 'models' | 'twoModels' | 'clashResult' | 'validationReport' | 'compareResult' | 'flowGraph'
  | 'assistantModel' | 'bcfServer' | 'savedFlow' | 'flowClean' | 'panelAvailable';
export const GRANT_REQUIREMENTS: ReadonlySet<HostRequirement> = new Set(['assistantModel', 'bcfServer', 'savedFlow', 'panelAvailable']);

export interface HostSnapshot {
  modelCount: number;
  readySources: ReadonlySet<AssistantSource>;
  clashResult: boolean;
  validationReport: boolean;
  compareResult: boolean;
  flowGraph: boolean;
  assistantModel: boolean;
  bcfServer: boolean;
  savedFlowIds: ReadonlySet<string>;
  flowClean: boolean;
}

function stepTargetPanels(step: RecipeStep): WorkspacePanelId[] {
  switch (step.kind) {
    case 'analysis': return [adapterFor(step.source).actions.open.panel];
    case 'ask': {
      const panel = adapterFor(step.source).actions.open.panel;
      return panel === 'assistant' ? ['assistant'] : ['assistant', panel];
    }
    case 'review':
      if (step.action === 'clash.groups' || step.action === 'bcf.drafts') return ['clash'];
      if (step.action === 'flow.patch') return ['flow'];
      return ['assistant'];
    case 'publish': return ['bcf'];
    case 'flow': return ['flow'];
  }
}

/** Reads what the host offers now. The BCF connection is read from its native storage. */
export function readHostSnapshot(state: ViewerState, bcfConfigured = loadBcfServerConfig() !== null): HostSnapshot {
  return {
    modelCount: state.models.size,
    readySources: new Set(ADAPTERS.filter(adapter => sourceActionAvailability(adapter, state).discuss).map(adapter => adapter.id)),
    clashResult: !!state.clashResult,
    validationReport: !!state.idsValidationReport,
    compareResult: !!state.compareResult,
    flowGraph: !!state.flowDoc,
    assistantModel: !!state.chatActiveModel && state.chatActiveModel !== UNCONFIGURED_MODEL_ID,
    bcfServer: bcfConfigured,
    savedFlowIds: new Set(state.savedFlows.map(flow => flow.doc.id)),
    flowClean: !state.flowDirty && !state.flowRunning,
  };
}

export function stepRequirements(step: RecipeStep): HostRequirement[] {
  switch (step.kind) {
    case 'analysis': return step.source === 'compare' ? ['twoModels', 'panelAvailable']
      : ['flow', 'flowRun', 'script', 'document'].includes(step.source) ? ['panelAvailable'] : ['models', 'panelAvailable'];
    case 'ask': return ['assistantModel', 'evidence', 'panelAvailable'];
    case 'review':
      if (step.action === 'clash.groups' || step.action === 'bcf.drafts') return ['clashResult', 'panelAvailable'];
      if (step.action === 'flow.patch') return ['flowGraph', 'panelAvailable'];
      if (step.action === 'report.draft') return ['panelAvailable'];
      return ['models', 'panelAvailable'];
    case 'publish': return ['bcfServer', 'panelAvailable'];
    case 'flow': return ['savedFlow', 'flowClean', 'panelAvailable'];
  }
}

function met(requirement: HostRequirement, step: RecipeStep, host: HostSnapshot): boolean {
  switch (requirement) {
    case 'evidence': return (step.kind === 'analysis' || step.kind === 'ask') && host.readySources.has(step.source);
    case 'models': return host.modelCount > 0;
    case 'twoModels': return host.modelCount >= 2;
    case 'savedFlow': return step.kind === 'flow' && host.savedFlowIds.has(step.flowId);
    case 'panelAvailable': return stepTargetPanels(step).every(panel => isPanelOffered(panel));
    default: return host[requirement];
  }
}

export interface StepAvailability { available: boolean; missing: HostRequirement[] }
export function stepAvailability(step: RecipeStep, host: HostSnapshot): StepAvailability {
  const missing = stepRequirements(step).filter(requirement => !met(requirement, step, host));
  return { available: missing.length === 0, missing };
}

/** Whether an analysis or ask step's evidence now exists; other steps are confirmed by the user. */
export function stepProduced(step: RecipeStep, host: HostSnapshot): boolean {
  if (step.kind !== 'analysis') return false;
  return host.readySources.has(step.source);
}

export interface RecipeRefusal { stepIndex: number; requirement: HostRequirement }
/** Missing grants refuse the whole recipe before it starts; state requirements never do. */
export function recipeRefusals(recipe: AssistantRecipe, host: HostSnapshot): RecipeRefusal[] {
  return recipe.steps.flatMap((step, stepIndex) => stepAvailability(step, host).missing
    .filter(requirement => GRANT_REQUIREMENTS.has(requirement))
    .map(requirement => ({ stepIndex, requirement })));
}
