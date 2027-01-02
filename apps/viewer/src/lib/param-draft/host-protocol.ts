/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ParamFailure, ParamValues, ParamValuesRequest } from '@ifc-lite/ifcx';

export type ValuesQuestion =
  | { ask: 'values'; request: ParamValuesRequest }
  | { ask: 'canonical'; definition: unknown; file: ParamValuesRequest['file'] };
export type HostWorkerRequest = { id: number } & ValuesQuestion;
export type HostWorkerResponse =
  | { id: number; ask: 'values'; answer: ParamValues; evaluator: string }
  | { id: number; ask: 'canonical'; answer: { status: 'ok'; json: string } | ParamFailure; evaluator: string }
  | { id: number; error: string };
