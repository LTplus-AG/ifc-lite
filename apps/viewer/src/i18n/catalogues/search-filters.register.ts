/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerEnglish } from '../registry';
import { searchFiltersEn } from './search-filters.en';
import { filterGroupsEn } from './filter-groups.en';
import { customGroupingEn } from './custom-grouping.en';

registerEnglish({ ...searchFiltersEn, ...filterGroupsEn, ...customGroupingEn });
