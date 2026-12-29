/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** CSV export worker: see `lib/export/csv-job.ts`. One job, then the page ends it, which frees its wasm memory. */

import { GeometryProcessor } from '@ifc-lite/geometry';
import { installCsvWorker } from '@/lib/export/csv-job';
import { dedicatedWorkerScope } from './dedicatedWorkerScope.js';

installCsvWorker(dedicatedWorkerScope(), () => new GeometryProcessor());
