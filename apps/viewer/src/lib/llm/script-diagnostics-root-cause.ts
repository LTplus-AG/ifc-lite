/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RepairScope, ScriptDiagnosticSource } from './script-diagnostics.js';

export function summarizeRootCause(rootCauseKey: string, fallbackMessage: string): string {
  switch (rootCauseKey) {
    case 'api_contract_mismatch':
      return 'The failing code does not match the exact BIM API contract and should be repaired by correcting the payload shape or required keys.';
    case 'placement_context_mismatch':
      return 'The script is mixing placement or host-context assumptions, so related geometry calls should be repaired together instead of as isolated lines.';
    case 'detached_fragment_rewrite':
      return 'The proposed or current script fragment depends on missing surrounding declarations, so the repair should preserve and reconnect the broader script context.';
    case 'creator_lifecycle_violation':
      return 'The script uses a creator or project lifecycle in an invalid order, so the repair must fix the broader creation/finalization flow.';
    case 'structural_script_corruption':
      return 'The repair payload would corrupt, truncate, or replace too much of the script, so context-preserving structural repair is required.';
    case 'stale_patch_target':
      return 'The repair patch no longer matches the current script snapshot, so it must be regenerated against the latest revision and exact text.';
    case 'malformed_repair_reply':
      return 'The repair reply format is invalid or ambiguous, so the next repair turn should reissue a clean patch-only response.';
    case 'unknown_api_reference':
      return 'The script references an unknown BIM namespace or method and should be corrected to match the supported API surface.';
    case 'metadata_access_pattern':
      return 'The script is using a brittle metadata access pattern and should switch to dedicated IFC query helpers.';
    default:
      return fallbackMessage;
  }
}

export function defaultRootCauseKey(source: ScriptDiagnosticSource, code: string): string {
  switch (code) {
    case 'unknown_namespace':
    case 'unknown_method':
      return 'unknown_api_reference';
    case 'create_contract':
    case 'bare_identifier':
    case 'generic_placement_contract':
    case 'plate_contract_mismatch':
      return 'api_contract_mismatch';
    case 'wall_hosted_opening_pattern':
    case 'storey_elevation_double_applied':
    case 'wall_hosted_opening_alignment':
      return 'placement_context_mismatch';
    case 'detached_snippet_scope':
      return 'detached_fragment_rewrite';
    case 'metadata_query_pattern':
      return 'metadata_access_pattern';
    case 'patch_revision_conflict':
    case 'patch_range_error':
      return 'stale_patch_target';
    case 'patch_semantic_error':
      return source === 'patch' ? 'malformed_repair_reply' : 'api_contract_mismatch';
    case 'unsafe_full_replacement':
    case 'destructive_partial_rewrite':
      return 'structural_script_corruption';
    default:
      return code;
  }
}

export function defaultRepairScope(rootCauseKey: string, code: string): RepairScope {
  switch (rootCauseKey) {
    case 'stale_patch_target':
    case 'malformed_repair_reply':
    case 'structural_script_corruption':
    case 'detached_fragment_rewrite':
    case 'creator_lifecycle_violation':
      return 'structural';
    case 'placement_context_mismatch':
      return 'block';
    case 'api_contract_mismatch':
    case 'unknown_api_reference':
    case 'metadata_access_pattern':
      return code === 'bare_identifier' ? 'block' : 'local';
    default:
      return 'local';
  }
}

export function widenRepairScope(left: RepairScope, right: RepairScope): RepairScope {
  return compareRepairScope(left, right) >= 0 ? left : right;
}

export function compareRepairScope(left: RepairScope, right: RepairScope): number {
  return repairScopeRank(left) - repairScopeRank(right);
}

export function repairScopeRank(scope: RepairScope): number {
  switch (scope) {
    case 'local':
      return 0;
    case 'block':
      return 1;
    case 'structural':
      return 2;
    case 'full_rewrite':
      return 3;
  }
}
