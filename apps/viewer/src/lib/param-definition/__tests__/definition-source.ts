/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A small definition in source form, for tests. */
export const DEFINITION = `{
  "form": "source",
  "kind": "definition",
  "id": "example.org/furniture/shelf",
  "version": "1.0.0",
  "language": "ifcx-param/1.0",
  "class": "IfcFurniture",
  "inputs": {
    "width": { "type": "length", "default": { "q": "900", "u": "mm" } }
  },
  "derived": {
    "half": { "type": "length", "expr": "= width / 2" }
  },
  "representations": [
    {
      "identifier": "Body",
      "ops": [
        { "op": "block", "id": "board", "x": "= [0 m, width]", "y": "= [0 m, half]", "z": "= [0 m, 20 mm]" }
      ]
    }
  ]
}
`;
