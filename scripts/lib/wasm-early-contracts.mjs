/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { runContentInstallContracts, runContentReplacementContracts } from './wasm-content-install-contract.mjs';
import { runDisabledSiteContracts } from './wasm-disabled-site-contract.mjs';
import { runAppearanceContracts } from './wasm-appearance-contracts.mjs';
import { runLandXmlContracts } from './wasm-landxml-contracts.mjs';
import { runLandXmlCrsContracts } from './wasm-landxml-crs-contracts.mjs';
import { runLandXmlUnitContracts } from './wasm-landxml-unit-contracts.mjs';
import { runStepLogContracts } from './wasm-step-log-contracts.mjs';
import { runSweptDiskContracts } from './wasm-swept-disk-contracts.mjs';
import { runOpeningMissRepairContracts } from './wasm-opening-miss-repair-contract.mjs';
import { runMapNormalizationContracts } from './wasm-map-normalization-contracts.mjs';
import { runProgressHeartbeatContracts } from './wasm-progress-heartbeat-contract.mjs';
import { runReachablePanicContracts } from './wasm-reachable-panics-contract.mjs';
import { runSectionExportContracts } from './wasm-section-export-contracts.mjs';
import { runEmptyExportContracts } from './wasm-empty-export-contracts.mjs';
import { runPlacementRefusalContracts } from './wasm-placement-refusal-contracts.mjs';
import { runCompactEncodeContracts } from './wasm-compact-contracts.mjs';
import { runCompactSceneContracts } from './wasm-compact-scene-contracts.mjs';
import { runOutOfCoreContracts } from './wasm-out-of-core-contracts.mjs';
import { runIfcxParamSliceContracts } from './wasm-ifcx-param-slice-contracts.mjs';
import { runShardedTypeMaterialContracts } from './wasm-sharded-type-material-contract.mjs';

/** These suites have their own inputs and run even when the column fixture is absent. */
export function runEarlyContracts({ IfcAPI, api, test, skip, root }) {
  runContentInstallContracts(IfcAPI, test);
  runContentReplacementContracts(IfcAPI, test);
  runDisabledSiteContracts(IfcAPI, test);
  runAppearanceContracts(IfcAPI, test);
  runLandXmlContracts(api, test);
  runLandXmlCrsContracts(api, test);
  runLandXmlUnitContracts(api, test);
  runStepLogContracts(api, test);
  runMapNormalizationContracts(api, test);
  runSectionExportContracts(api, test);
  runSweptDiskContracts(api, test, root);
  runOpeningMissRepairContracts(IfcAPI, test, skip, root);
  runProgressHeartbeatContracts(IfcAPI, test, skip, root);
  runReachablePanicContracts(IfcAPI, test, skip, root);
  runEmptyExportContracts(api, test, root); // #7695
  runPlacementRefusalContracts(IfcAPI, test); // #7877/#7779
  runCompactEncodeContracts(IfcAPI, test, skip, root);
  runCompactSceneContracts(IfcAPI, test, skip, root);
  runOutOfCoreContracts(IfcAPI, test, skip, root);
  runIfcxParamSliceContracts(test, skip);
  runShardedTypeMaterialContracts(IfcAPI, test, skip); // #14048
}
