/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerEnglish } from '../registry';
import { terrainImageryEn } from './terrain-imagery.en';
import { siteContextEn } from './site-context.en';
import { floodCheckEn } from './flood-check.en';

registerEnglish({ ...terrainImageryEn, ...siteContextEn, ...floodCheckEn });
