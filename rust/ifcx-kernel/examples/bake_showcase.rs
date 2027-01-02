// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Writes `param-showcase.ifcx`: a multi-material architectural washbasin station
//! (hollowed ceramic basin with chrome drain & bottle trap, chrome + brushed-brass
//! single-lever mixer faucet, and walnut floating vanity shelf with anthracite steel
//! brackets) evaluated by ifcx-param and baked through the ifc-lite exact boolean kernel.
//!
//! `cargo run -p ifc-lite-ifcx-kernel --example bake_showcase -- apps/viewer/public/samples/param-showcase.ifcx`

use std::collections::BTreeMap;

use ifc_lite_ifcx_kernel::IfcLiteKernel;
use ifcx_param::definition::{Definition, Stamp};
use ifcx_param::document::Document;
use ifcx_param::hash::{digest, identity_uuid, inputs_hash};
use ifcx_param::jcs::{canonical_string, parse, Value};

const EVALUATOR: &str = "ifcx-param@0.6.0";
const PROFILE: [&str; 2] = ["Body", "Clearance"];

struct MaterialSpec {
    id: &'static str,
    code: &'static str,
    rgb: [f64; 3],
}

const CERAMIC: MaterialSpec = MaterialSpec {
    id: "param-showcase/material/ceramic",
    code: "CERAMIC",
    rgb: [0.94, 0.93, 0.89],
};
const CHROME: MaterialSpec = MaterialSpec {
    id: "param-showcase/material/chrome",
    code: "CHROME",
    rgb: [0.78, 0.82, 0.86],
};
const BRASS: MaterialSpec = MaterialSpec {
    id: "param-showcase/material/brass",
    code: "BRASS",
    rgb: [0.82, 0.66, 0.36],
};
const WALNUT: MaterialSpec = MaterialSpec {
    id: "param-showcase/material/walnut",
    code: "WALNUT",
    rgb: [0.42, 0.27, 0.16],
};
const ANTHRACITE: MaterialSpec = MaterialSpec {
    id: "param-showcase/material/anthracite",
    code: "ANTHRACITE",
    rgb: [0.19, 0.20, 0.23],
};

const ALL_MATERIALS: [&MaterialSpec; 5] = [&CERAMIC, &CHROME, &BRASS, &WALNUT, &ANTHRACITE];

enum Stored {
    Si(f64),
    Bool(bool),
    Mat(&'static MaterialSpec),
}

struct InstanceSpec {
    name: &'static str,
    source_json: &'static str,
    key: &'static str,
    class: &'static str,
    origin: [f64; 3],
    values: &'static [(&'static str, Stored)],
}

const BASIN_SOURCE: &str = r#"{
  "form": "source",
  "kind": "definition",
  "language": "ifcx-param/1.0",
  "id": "example.org/sanitary/architectural-basin",
  "version": "1.0.0",
  "class": "IfcSanitaryTerminal",
  "manufacturer": "Example Architectural Sanitary",
  "licence": "Apache-2.0",
  "outputGrant": "ifcx-param-output-1.0",
  "label": { "en": "Architectural wall-hung washbasin" },
  "inputs": {
    "width": {
      "type": "length",
      "default": { "q": "680", "u": "mm" },
      "range": [{ "q": "460", "u": "mm" }, { "q": "1000", "u": "mm" }],
      "step": { "q": "20", "u": "mm" },
      "label": { "en": "Basin width" }
    },
    "depth": {
      "type": "length",
      "default": { "q": "460", "u": "mm" },
      "range": [{ "q": "380", "u": "mm" }, { "q": "540", "u": "mm" }],
      "step": { "q": "10", "u": "mm" },
      "label": { "en": "Basin depth" }
    },
    "basinHeight": {
      "type": "length",
      "default": { "q": "165", "u": "mm" },
      "range": [{ "q": "120", "u": "mm" }, { "q": "210", "u": "mm" }],
      "step": { "q": "5", "u": "mm" },
      "label": { "en": "Basin height" }
    },
    "rimThickness": {
      "type": "length",
      "default": { "q": "28", "u": "mm" },
      "range": [{ "q": "20", "u": "mm" }, { "q": "45", "u": "mm" }],
      "step": { "q": "2", "u": "mm" },
      "label": { "en": "Rim thickness" }
    },
    "withTrap": {
      "type": "boolean",
      "default": true,
      "label": { "en": "Chrome bottle trap" }
    },
    "ceramicMaterial": {
      "type": "material",
      "default": { "uri": "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/CERAMIC" },
      "label": { "en": "Ceramic" }
    },
    "metalMaterial": {
      "type": "material",
      "default": { "uri": "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/CHROME" },
      "label": { "en": "Trap & drain finish" }
    },
    "sealMaterial": {
      "type": "material",
      "default": { "uri": "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/ANTHRACITE" },
      "label": { "en": "Seal ring" }
    }
  },
  "derived": {
    "halfW": { "type": "length", "expr": "= width / 2" },
    "tapDeck": { "type": "length", "expr": "= 105 mm" },
    "outerChamfer": { "type": "length", "expr": "= 32 mm" },
    "innerChamfer": { "type": "length", "expr": "= 24 mm" },
    "bowlHalfW": { "type": "length", "expr": "= halfW - rimThickness" },
    "bowlFrontY": { "type": "length", "expr": "= -depth + rimThickness" },
    "bowlBackY": { "type": "length", "expr": "= -tapDeck" },
    "sumpHalfW": { "type": "length", "expr": "= bowlHalfW - 26 mm" },
    "sumpFrontY": { "type": "length", "expr": "= bowlFrontY + 26 mm" },
    "sumpBackY": { "type": "length", "expr": "= bowlBackY - 22 mm" },
    "sumpChamfer": { "type": "length", "expr": "= 18 mm" },
    "upperCutDepth": { "type": "length", "expr": "= basinHeight * 0.36" },
    "sumpFloorZ": { "type": "length", "expr": "= -basinHeight * 0.64" },
    "drainY": { "type": "length", "expr": "= (sumpFrontY + sumpBackY) / 2" },
    "trapBottomZ": { "type": "length", "expr": "= -basinHeight - 175 mm" },
    "wasteAxisZ": { "type": "length", "expr": "= -basinHeight - 95 mm" }
  },
  "representations": [
    {
      "identifier": "Body",
      "ops": [
        {
          "id": "outerBody",
          "op": "extrude",
          "material": "= ceramicMaterial",
          "depth": "= basinHeight * 0.78",
          "at": { "origin": [{ "q": "0", "u": "mm" }, { "q": "0", "u": "mm" }, "= -basinHeight * 0.78"] },
          "profile": {
            "op": "polygon",
            "points": [
              ["= -halfW", { "q": "0", "u": "mm" }],
              ["= -halfW", "= -depth + outerChamfer"],
              ["= -halfW + outerChamfer * 0.3", "= -depth + outerChamfer * 0.3"],
              ["= -halfW + outerChamfer", "= -depth"],
              ["= halfW - outerChamfer", "= -depth"],
              ["= halfW - outerChamfer * 0.3", "= -depth + outerChamfer * 0.3"],
              ["= halfW", "= -depth + outerChamfer"],
              ["= halfW", { "q": "0", "u": "mm" }]
            ]
          }
        },
        {
          "id": "upperCavity",
          "op": "extrude",
          "depth": "= upperCutDepth + 12 mm",
          "at": { "origin": [{ "q": "0", "u": "mm" }, { "q": "0", "u": "mm" }, "= -upperCutDepth"] },
          "profile": {
            "op": "polygon",
            "points": [
              ["= -bowlHalfW", "= bowlBackY - innerChamfer"],
              ["= -bowlHalfW", "= bowlFrontY + innerChamfer"],
              ["= -bowlHalfW + innerChamfer * 0.3", "= bowlFrontY + innerChamfer * 0.3"],
              ["= -bowlHalfW + innerChamfer", "= bowlFrontY"],
              ["= bowlHalfW - innerChamfer", "= bowlFrontY"],
              ["= bowlHalfW - innerChamfer * 0.3", "= bowlFrontY + innerChamfer * 0.3"],
              ["= bowlHalfW", "= bowlFrontY + innerChamfer"],
              ["= bowlHalfW", "= bowlBackY - innerChamfer"],
              ["= bowlHalfW - innerChamfer * 0.3", "= bowlBackY - innerChamfer * 0.3"],
              ["= bowlHalfW - innerChamfer", "= bowlBackY"],
              ["= -bowlHalfW + innerChamfer", "= bowlBackY"],
              ["= -bowlHalfW + innerChamfer * 0.3", "= bowlBackY - innerChamfer * 0.3"]
            ]
          }
        },
        {
          "id": "lowerCavity",
          "op": "extrude",
          "depth": "= -sumpFloorZ + 20 mm",
          "at": { "origin": [{ "q": "0", "u": "mm" }, { "q": "0", "u": "mm" }, "= sumpFloorZ"] },
          "profile": {
            "op": "polygon",
            "points": [
              ["= -sumpHalfW", "= sumpBackY - sumpChamfer"],
              ["= -sumpHalfW", "= sumpFrontY + sumpChamfer"],
              ["= -sumpHalfW + sumpChamfer * 0.3", "= sumpFrontY + sumpChamfer * 0.3"],
              ["= -sumpHalfW + sumpChamfer", "= sumpFrontY"],
              ["= sumpHalfW - sumpChamfer", "= sumpFrontY"],
              ["= sumpHalfW - sumpChamfer * 0.3", "= sumpFrontY + sumpChamfer * 0.3"],
              ["= sumpHalfW", "= sumpFrontY + sumpChamfer"],
              ["= sumpHalfW", "= sumpBackY - sumpChamfer"],
              ["= sumpHalfW - sumpChamfer * 0.3", "= sumpBackY - sumpChamfer * 0.3"],
              ["= sumpHalfW - sumpChamfer", "= sumpBackY"],
              ["= -sumpHalfW + sumpChamfer", "= sumpBackY"],
              ["= -sumpHalfW + sumpChamfer * 0.3", "= sumpBackY - sumpChamfer * 0.3"]
            ]
          }
        },
        {
          "id": "basinShell",
          "op": "difference",
          "material": "= ceramicMaterial",
          "of": ["outerBody", "upperCavity", "lowerCavity"]
        },
        {
          "id": "lowerApron",
          "op": "extrude",
          "material": "= ceramicMaterial",
          "depth": "= basinHeight * 0.22",
          "at": { "origin": [{ "q": "0", "u": "mm" }, { "q": "0", "u": "mm" }, "= -basinHeight"] },
          "profile": {
            "op": "polygon",
            "points": [
              ["= -halfW + 24 mm", { "q": "0", "u": "mm" }],
              ["= -halfW + 24 mm", "= -depth + 24 mm + outerChamfer"],
              ["= -halfW + 24 mm + outerChamfer * 0.3", "= -depth + 24 mm + outerChamfer * 0.3"],
              ["= -halfW + 24 mm + outerChamfer", "= -depth + 24 mm"],
              ["= halfW - 24 mm - outerChamfer", "= -depth + 24 mm"],
              ["= halfW - 24 mm - outerChamfer * 0.3", "= -depth + 24 mm + outerChamfer * 0.3"],
              ["= halfW - 24 mm", "= -depth + 24 mm + outerChamfer"],
              ["= halfW - 24 mm", { "q": "0", "u": "mm" }]
            ]
          }
        },
        {
          "id": "backsplash",
          "op": "block",
          "material": "= ceramicMaterial",
          "x": ["= -halfW", "= halfW"],
          "y": [{ "q": "-16", "u": "mm" }, { "q": "0", "u": "mm" }],
          "z": [{ "q": "0", "u": "mm" }, { "q": "22", "u": "mm" }]
        },
        {
          "id": "drainFlange",
          "op": "extrude",
          "material": "= metalMaterial",
          "depth": { "q": "6", "u": "mm" },
          "at": { "origin": [{ "q": "0", "u": "mm" }, "= drainY", "= sumpFloorZ - 2 mm"] },
          "profile": { "op": "circle", "radius": { "q": "31", "u": "mm" } }
        },
        {
          "id": "drainCap",
          "op": "extrude",
          "material": "= sealMaterial",
          "depth": { "q": "4", "u": "mm" },
          "at": { "origin": [{ "q": "0", "u": "mm" }, "= drainY", "= sumpFloorZ + 4 mm"] },
          "profile": { "op": "circle", "radius": { "q": "18", "u": "mm" } }
        },
        {
          "id": "overflowRing",
          "op": "extrude",
          "material": "= metalMaterial",
          "depth": { "q": "6", "u": "mm" },
          "at": {
            "origin": [{ "q": "0", "u": "mm" }, "= bowlBackY + 2 mm", "= -36 mm"],
            "axis": [0, -1, 0],
            "refDirection": [1, 0, 0]
          },
          "profile": { "op": "circle", "radius": { "q": "11", "u": "mm" } }
        },
        {
          "id": "bottleTrap",
          "op": "revolve",
          "when": "= withTrap",
          "material": "= metalMaterial",
          "angle": { "q": "360", "u": "deg" },
          "at": {
            "origin": [{ "q": "0", "u": "mm" }, "= drainY", { "q": "0", "u": "mm" }],
            "axis": [0, -1, 0],
            "refDirection": [1, 0, 0]
          },
          "profile": {
            "op": "polygon",
            "points": [
              [{ "q": "0", "u": "mm" }, "= trapBottomZ"],
              [{ "q": "26", "u": "mm" }, "= trapBottomZ"],
              [{ "q": "32", "u": "mm" }, "= trapBottomZ + 12 mm"],
              [{ "q": "32", "u": "mm" }, "= trapBottomZ + 96 mm"],
              [{ "q": "24", "u": "mm" }, "= trapBottomZ + 106 mm"],
              [{ "q": "24", "u": "mm" }, "= trapBottomZ + 116 mm"],
              [{ "q": "16", "u": "mm" }, "= trapBottomZ + 118 mm"],
              [{ "q": "16", "u": "mm" }, "= -basinHeight + 4 mm"],
              [{ "q": "0", "u": "mm" }, "= -basinHeight + 4 mm"]
            ]
          }
        },
        {
          "id": "wastePipe",
          "op": "extrude",
          "when": "= withTrap",
          "material": "= metalMaterial",
          "depth": "= -drainY",
          "at": {
            "origin": [{ "q": "0", "u": "mm" }, "= drainY", "= wasteAxisZ"],
            "axis": [0, 1, 0],
            "refDirection": [1, 0, 0]
          },
          "profile": { "op": "circle", "radius": { "q": "16", "u": "mm" } }
        },
        {
          "id": "wallRosette",
          "op": "extrude",
          "when": "= withTrap",
          "material": "= metalMaterial",
          "depth": { "q": "14", "u": "mm" },
          "at": {
            "origin": [{ "q": "0", "u": "mm" }, { "q": "-14", "u": "mm" }, "= wasteAxisZ"],
            "axis": [0, 1, 0],
            "refDirection": [1, 0, 0]
          },
          "profile": { "op": "circle", "radius": { "q": "36", "u": "mm" } }
        }
      ]
    }
  ]
}"#;

const MIXER_SOURCE: &str = r#"{
  "form": "source",
  "kind": "definition",
  "language": "ifcx-param/1.0",
  "id": "example.org/sanitary/basin-mixer",
  "version": "1.0.0",
  "class": "IfcValve",
  "manufacturer": "Example Architectural Fittings",
  "licence": "Apache-2.0",
  "outputGrant": "ifcx-param-output-1.0",
  "label": { "en": "Single-lever basin mixer" },
  "inputs": {
    "spoutReach": {
      "type": "length",
      "default": { "q": "135", "u": "mm" },
      "range": [{ "q": "95", "u": "mm" }, { "q": "185", "u": "mm" }],
      "step": { "q": "5", "u": "mm" },
      "label": { "en": "Spout reach" }
    },
    "bodyHeight": {
      "type": "length",
      "default": { "q": "185", "u": "mm" },
      "range": [{ "q": "140", "u": "mm" }, { "q": "260", "u": "mm" }],
      "step": { "q": "5", "u": "mm" },
      "label": {
        "de": "Armaturenhöhe",
        "en": "Mixer height",
        "fr": "Hauteur du mitigeur",
        "it": "Altezza del miscelatore",
        "ru": "Высота смесителя"
      }
    },
    "leverLength": {
      "type": "length",
      "default": { "q": "95", "u": "mm" },
      "range": [{ "q": "70", "u": "mm" }, { "q": "145", "u": "mm" }],
      "step": { "q": "5", "u": "mm" },
      "label": { "en": "Lever length" }
    },
    "bodyMaterial": {
      "type": "material",
      "default": { "uri": "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/CHROME" },
      "label": { "en": "Body finish" }
    },
    "accentMaterial": {
      "type": "material",
      "default": { "uri": "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/BRASS" },
      "label": { "en": "Lever finish" }
    }
  },
  "derived": {
    "spoutZ": { "type": "length", "expr": "= bodyHeight - 54 mm" },
    "collarZ": { "type": "length", "expr": "= bodyHeight - 28 mm" },
    "leverZ": { "type": "length", "expr": "= bodyHeight - 10 mm" }
  },
  "representations": [
    {
      "identifier": "Body",
      "ops": [
        {
          "id": "mixerBody",
          "op": "revolve",
          "material": "= bodyMaterial",
          "angle": { "q": "360", "u": "deg" },
          "at": { "axis": [0, -1, 0], "refDirection": [1, 0, 0] },
          "profile": {
            "op": "polygon",
            "points": [
              [{ "q": "0", "u": "mm" }, { "q": "0", "u": "mm" }],
              [{ "q": "28", "u": "mm" }, { "q": "0", "u": "mm" }],
              [{ "q": "28", "u": "mm" }, { "q": "6", "u": "mm" }],
              [{ "q": "23", "u": "mm" }, { "q": "12", "u": "mm" }],
              [{ "q": "21", "u": "mm" }, "= collarZ"],
              [{ "q": "19", "u": "mm" }, "= collarZ"],
              [{ "q": "19", "u": "mm" }, "= collarZ + 6 mm"],
              [{ "q": "0", "u": "mm" }, "= collarZ + 6 mm"]
            ]
          }
        },
        {
          "id": "spoutArm",
          "op": "extrude",
          "material": "= bodyMaterial",
          "depth": "= spoutReach",
          "at": {
            "origin": [{ "q": "0", "u": "mm" }, { "q": "0", "u": "mm" }, "= spoutZ"],
            "axis": [0, -1, 0],
            "refDirection": [1, 0, 0]
          },
          "profile": {
            "op": "polygon",
            "points": [
              [{ "q": "-13", "u": "mm" }, { "q": "-7", "u": "mm" }],
              [{ "q": "-10", "u": "mm" }, { "q": "-10", "u": "mm" }],
              [{ "q": "10", "u": "mm" }, { "q": "-10", "u": "mm" }],
              [{ "q": "13", "u": "mm" }, { "q": "-7", "u": "mm" }],
              [{ "q": "13", "u": "mm" }, { "q": "7", "u": "mm" }],
              [{ "q": "10", "u": "mm" }, { "q": "10", "u": "mm" }],
              [{ "q": "-10", "u": "mm" }, { "q": "10", "u": "mm" }],
              [{ "q": "-13", "u": "mm" }, { "q": "7", "u": "mm" }]
            ]
          }
        },
        {
          "id": "aeratorNozzle",
          "op": "extrude",
          "material": "= bodyMaterial",
          "depth": { "q": "22", "u": "mm" },
          "at": { "origin": [{ "q": "0", "u": "mm" }, "= -spoutReach + 12 mm", "= spoutZ - 20 mm"] },
          "profile": { "op": "circle", "radius": { "q": "11", "u": "mm" } }
        },
        {
          "id": "brassCollar",
          "op": "revolve",
          "material": "= accentMaterial",
          "angle": { "q": "360", "u": "deg" },
          "at": { "axis": [0, -1, 0], "refDirection": [1, 0, 0] },
          "profile": {
            "op": "polygon",
            "points": [
              [{ "q": "0", "u": "mm" }, "= collarZ"],
              [{ "q": "21.5", "u": "mm" }, "= collarZ"],
              [{ "q": "21.5", "u": "mm" }, "= bodyHeight - 4 mm"],
              [{ "q": "18", "u": "mm" }, "= bodyHeight"],
              [{ "q": "0", "u": "mm" }, "= bodyHeight"]
            ]
          }
        },
        {
          "id": "leverBlade",
          "op": "extrude",
          "material": "= accentMaterial",
          "depth": "= leverLength",
          "at": {
            "origin": [{ "q": "0", "u": "mm" }, { "q": "0", "u": "mm" }, "= leverZ"],
            "axis": [0, -1, 0],
            "refDirection": [1, 0, 0]
          },
          "profile": {
            "op": "polygon",
            "points": [
              [{ "q": "-9", "u": "mm" }, { "q": "-3", "u": "mm" }],
              [{ "q": "-6", "u": "mm" }, { "q": "-5", "u": "mm" }],
              [{ "q": "6", "u": "mm" }, { "q": "-5", "u": "mm" }],
              [{ "q": "9", "u": "mm" }, { "q": "-3", "u": "mm" }],
              [{ "q": "9", "u": "mm" }, { "q": "3", "u": "mm" }],
              [{ "q": "6", "u": "mm" }, { "q": "5", "u": "mm" }],
              [{ "q": "-6", "u": "mm" }, { "q": "5", "u": "mm" }],
              [{ "q": "-9", "u": "mm" }, { "q": "3", "u": "mm" }]
            ]
          }
        }
      ]
    }
  ]
}"#;

const SHELF_SOURCE: &str = r#"{
  "form": "source",
  "kind": "definition",
  "language": "ifcx-param/1.0",
  "id": "example.org/furniture/vanity-shelf",
  "version": "1.0.0",
  "class": "IfcFurniture",
  "manufacturer": "Example Architectural Joinery",
  "licence": "Apache-2.0",
  "outputGrant": "ifcx-param-output-1.0",
  "label": { "en": "Floating walnut vanity shelf" },
  "inputs": {
    "width": {
      "type": "length",
      "default": { "q": "860", "u": "mm" },
      "range": [{ "q": "560", "u": "mm" }, { "q": "1400", "u": "mm" }],
      "step": { "q": "20", "u": "mm" },
      "label": { "en": "Shelf width" }
    },
    "depth": {
      "type": "length",
      "default": { "q": "340", "u": "mm" },
      "range": [{ "q": "220", "u": "mm" }, { "q": "420", "u": "mm" }],
      "step": { "q": "10", "u": "mm" },
      "label": { "en": "Shelf depth" }
    },
    "thickness": {
      "type": "length",
      "default": { "q": "38", "u": "mm" },
      "range": [{ "q": "28", "u": "mm" }, { "q": "55", "u": "mm" }],
      "step": { "q": "2", "u": "mm" },
      "label": { "en": "Board thickness" }
    },
    "woodMaterial": {
      "type": "material",
      "default": { "uri": "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/WALNUT" },
      "label": { "en": "Timber" }
    },
    "bracketMaterial": {
      "type": "material",
      "default": { "uri": "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/ANTHRACITE" },
      "label": { "en": "Steel brackets" }
    }
  },
  "derived": {
    "halfW": { "type": "length", "expr": "= width / 2" },
    "chamfer": { "type": "length", "expr": "= 18 mm" },
    "bracketCount": { "type": "integer", "expr": "= if(width > 900 mm, 3, 2)" },
    "bracketSpan": { "type": "length", "expr": "= width - 200 mm" },
    "bracketPitch": { "type": "length", "expr": "= bracketSpan / (bracketCount - 1)" }
  },
  "representations": [
    {
      "identifier": "Body",
      "ops": [
        {
          "id": "board",
          "op": "extrude",
          "material": "= woodMaterial",
          "depth": "= thickness",
          "at": { "origin": [{ "q": "0", "u": "mm" }, { "q": "0", "u": "mm" }, "= -thickness"] },
          "profile": {
            "op": "polygon",
            "points": [
              ["= -halfW", { "q": "0", "u": "mm" }],
              ["= -halfW", "= -depth + chamfer"],
              ["= -halfW + chamfer * 0.35", "= -depth + chamfer * 0.35"],
              ["= -halfW + chamfer", "= -depth"],
              ["= halfW - chamfer", "= -depth"],
              ["= halfW - chamfer * 0.35", "= -depth + chamfer * 0.35"],
              ["= halfW", "= -depth + chamfer"],
              ["= halfW", { "q": "0", "u": "mm" }]
            ]
          }
        },
        {
          "id": "brackets",
          "op": "repeat",
          "count": "= bracketCount",
          "max": 3,
          "index": "i",
          "body": {
            "id": "bracket",
            "op": "group",
            "at": {
              "origin": ["= -bracketSpan / 2 + i * bracketPitch", { "q": "0", "u": "mm" }, "= -thickness"]
            },
            "ops": [
              {
                "id": "wallPlate",
                "op": "block",
                "material": "= bracketMaterial",
                "x": [{ "q": "-14", "u": "mm" }, { "q": "14", "u": "mm" }],
                "y": [{ "q": "-12", "u": "mm" }, { "q": "0", "u": "mm" }],
                "z": [{ "q": "-120", "u": "mm" }, { "q": "0", "u": "mm" }]
              },
              {
                "id": "arm",
                "op": "block",
                "material": "= bracketMaterial",
                "x": [{ "q": "-14", "u": "mm" }, { "q": "14", "u": "mm" }],
                "y": ["= -depth + 45 mm", { "q": "-12", "u": "mm" }],
                "z": [{ "q": "-14", "u": "mm" }, { "q": "0", "u": "mm" }]
              },
              {
                "id": "gusset",
                "op": "extrude",
                "material": "= bracketMaterial",
                "depth": { "q": "10", "u": "mm" },
                "at": {
                  "origin": [{ "q": "-5", "u": "mm" }, { "q": "0", "u": "mm" }, { "q": "0", "u": "mm" }],
                  "axis": [1, 0, 0],
                  "refDirection": [0, -1, 0]
                },
                "profile": {
                  "op": "polygon",
                  "points": [
                    [{ "q": "12", "u": "mm" }, { "q": "14", "u": "mm" }],
                    [{ "q": "140", "u": "mm" }, { "q": "14", "u": "mm" }],
                    [{ "q": "12", "u": "mm" }, { "q": "105", "u": "mm" }]
                  ]
                }
              }
            ]
          }
        }
      ]
    }
  ]
}"#;

const INSTANCES: [InstanceSpec; 3] = [
    InstanceSpec {
        name: "basin",
        source_json: BASIN_SOURCE,
        key: "org.example::sanitary.architectural-basin",
        class: "IfcSanitaryTerminal",
        origin: [0.0, 0.0, 0.0],
        values: &[
            ("width", Stored::Si(0.68)),
            ("depth", Stored::Si(0.46)),
            ("basinHeight", Stored::Si(0.165)),
            ("rimThickness", Stored::Si(0.028)),
            ("withTrap", Stored::Bool(true)),
            ("ceramicMaterial", Stored::Mat(&CERAMIC)),
            ("metalMaterial", Stored::Mat(&CHROME)),
            ("sealMaterial", Stored::Mat(&ANTHRACITE)),
        ],
    },
    InstanceSpec {
        name: "mixer",
        source_json: MIXER_SOURCE,
        key: "org.example::sanitary.basin-mixer",
        class: "IfcValve",
        origin: [0.0, -0.056, 0.0],
        values: &[
            ("spoutReach", Stored::Si(0.135)),
            ("bodyHeight", Stored::Si(0.185)),
            ("leverLength", Stored::Si(0.095)),
            ("bodyMaterial", Stored::Mat(&CHROME)),
            ("accentMaterial", Stored::Mat(&BRASS)),
        ],
    },
    InstanceSpec {
        name: "vanityShelf",
        source_json: SHELF_SOURCE,
        key: "org.example::furniture.vanity-shelf",
        class: "IfcFurniture",
        origin: [0.0, 0.0, -0.40],
        values: &[
            ("width", Stored::Si(0.86)),
            ("depth", Stored::Si(0.34)),
            ("thickness", Stored::Si(0.038)),
            ("woodMaterial", Stored::Mat(&WALNUT)),
            ("bracketMaterial", Stored::Mat(&ANTHRACITE)),
        ],
    },
];

fn canonical_def(source_json: &str) -> String {
    let doc = Document::load(source_json).unwrap_or_else(|e| panic!("definition load failed: {e:?}"));
    doc.canonical().to_string()
}

fn mat_path(spec: &MaterialSpec) -> String {
    identity_uuid(spec.id)
}

fn stored_map(values: &[(&str, Stored)]) -> BTreeMap<String, Value> {
    values
        .iter()
        .map(|(k, v)| {
            let val = match v {
                Stored::Si(x) => Value::Number(*x),
                Stored::Bool(b) => Value::Bool(*b),
                Stored::Mat(m) => {
                    Value::Object(BTreeMap::from([("ref".to_string(), Value::String(mat_path(m)))]))
                }
            };
            ((*k).to_string(), val)
        })
        .collect()
}

fn node(path: String, fields: Vec<(&str, Value)>) -> Value {
    let mut map = BTreeMap::from([("path".to_string(), Value::String(path))]);
    for (k, v) in fields {
        map.insert(k.to_string(), v);
    }
    Value::Object(map)
}

fn class_val(code: &str) -> Value {
    Value::Object(BTreeMap::from([
        ("code".to_string(), Value::String(code.into())),
        (
            "uri".to_string(),
            Value::String(format!(
                "https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/{code}"
            )),
        ),
    ]))
}

fn translation(origin: [f64; 3]) -> Value {
    let row = |r: [f64; 4]| Value::Array(r.into_iter().map(Value::Number).collect());
    let matrix = Value::Array(vec![
        row([1.0, 0.0, 0.0, 0.0]),
        row([0.0, 1.0, 0.0, 0.0]),
        row([0.0, 0.0, 1.0, 0.0]),
        row([origin[0], origin[1], origin[2], 1.0]),
    ]);
    Value::Object(BTreeMap::from([("transform".to_string(), matrix)]))
}

fn doc_field(v: &Value, k: &str) -> String {
    match v {
        Value::Object(m) => match m.get(k) {
            Some(Value::String(s)) => s.clone(),
            _ => panic!("missing string field {k}"),
        },
        _ => panic!("not an object"),
    }
}

fn write_showcase() -> String {
    let profile_vec: Vec<String> = PROFILE.iter().map(|p| (*p).to_string()).collect();

    let canonical_defs: Vec<(String, String)> = INSTANCES
        .iter()
        .map(|inst| {
            let canon = canonical_def(inst.source_json);
            let d = digest(canon.as_bytes());
            (canon, d)
        })
        .collect();

    let mut project_children = BTreeMap::new();
    for (inst, (_, d)) in INSTANCES.iter().zip(&canonical_defs) {
        let hex = d.strip_prefix("sha256-").unwrap_or(d);
        project_children.insert(
            format!("definition:{hex}"),
            Value::String(identity_uuid(&format!("param-showcase/{d}"))),
        );
        project_children.insert(
            inst.name.to_string(),
            Value::String(identity_uuid(&format!("param-showcase/{}", inst.name))),
        );
    }

    let project_attrs = BTreeMap::from([
        ("bsi::ifc::class".to_string(), class_val("IfcProject")),
        (
            "ifcxparam::bakeProfile".to_string(),
            Value::Object(BTreeMap::from([(
                "representations".to_string(),
                Value::Array(PROFILE.iter().map(|p| Value::String((*p).into())).collect()),
            )])),
        ),
    ]);

    let mut data = vec![node(
        identity_uuid("param-showcase/project"),
        vec![
            ("children", Value::Object(project_children)),
            ("attributes", Value::Object(project_attrs)),
        ],
    )];

    for (canon, d) in &canonical_defs {
        data.push(node(
            identity_uuid(&format!("param-showcase/{d}")),
            vec![(
                "attributes",
                Value::Object(BTreeMap::from([(
                    "ifcxparam::definition".to_string(),
                    Value::String(canon.clone()),
                )])),
            )],
        ));
    }

    for (inst, (canon, d)) in INSTANCES.iter().zip(&canonical_defs) {
        let stored = stored_map(inst.values);
        let eval = Definition::load(canon)
            .expect("canonical definition loads")
            .evaluate(&stored, &profile_vec)
            .unwrap_or_else(|e| panic!("{} evaluation failed: {e:?}", inst.name));
        let bake = eval
            .bake(&mut IfcLiteKernel)
            .unwrap_or_else(|e| panic!("{} bake failed: {e:?}", inst.name));

        let doc = parse(canon).expect("canonical parses");
        let reference = BTreeMap::from([
            (
                "definition".to_string(),
                Value::String(format!(
                    "{}@{}",
                    doc_field(&doc, "id"),
                    doc_field(&doc, "version")
                )),
            ),
            ("digest".to_string(), Value::String(d.clone())),
        ]);

        let mut composed = BTreeMap::from([("ifcxparam::ref".to_string(), Value::Object(reference))]);
        for (k, v) in &stored {
            composed.insert(format!("ifcxparam::value::{}::{k}", inst.key), v.clone());
        }

        let stamp = Stamp {
            inputs_hash: &inputs_hash(&doc, &composed).expect("inputsHash"),
            evaluator: EVALUATOR,
        };
        let mut attributes = composed;
        attributes.insert("bsi::ifc::class".into(), class_val(inst.class));
        attributes.insert("ifcxparam::derived".into(), eval.derived(&bake, stamp));
        attributes.insert("usd::xformop".into(), translation(inst.origin));

        let children = bake
            .children()
            .iter()
            .map(|(k, c)| (k.clone(), Value::String(c.path.clone())))
            .collect();
        data.push(node(
            identity_uuid(&format!("param-showcase/{}", inst.name)),
            vec![
                ("children", Value::Object(children)),
                ("attributes", Value::Object(attributes)),
            ],
        ));
        for child in bake.children().values() {
            let inherits = child
                .inherits
                .iter()
                .map(|(k, v)| (k.clone(), Value::String(v.clone())))
                .collect();
            data.push(node(
                child.path.clone(),
                vec![
                    ("attributes", Value::Object(child.to_attributes())),
                    ("inherits", Value::Object(inherits)),
                ],
            ));
        }
    }

    for mat in ALL_MATERIALS {
        let material = BTreeMap::from([
            ("code".to_string(), Value::String(mat.code.into())),
            (
                "uri".to_string(),
                Value::String(format!(
                    "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/{}",
                    mat.code
                )),
            ),
        ]);
        let diffuse = Value::Array(mat.rgb.into_iter().map(Value::Number).collect());
        let attributes = BTreeMap::from([
            ("bsi::ifc::material".to_string(), Value::Object(material)),
            ("bsi::ifc::presentation::diffuseColor".to_string(), diffuse),
        ]);
        data.push(node(
            mat_path(mat),
            vec![("attributes", Value::Object(attributes))],
        ));
    }

    let header = BTreeMap::from([
        ("id".to_string(), Value::String("param-showcase".into())),
        ("ifcxVersion".into(), Value::String("ifcx_alpha".into())),
        ("dataVersion".into(), Value::String("1.0.0".into())),
        ("author".into(), Value::String("ifc-lite bake writer".into())),
        ("timestamp".into(), Value::String("2026-12-31T00:00:00Z".into())),
    ]);
    let file = Value::Object(BTreeMap::from([
        ("header".to_string(), Value::Object(header)),
        ("imports".into(), Value::Array(Vec::new())),
        ("schemas".into(), Value::Object(BTreeMap::new())),
        ("data".into(), Value::Array(data)),
    ]));
    canonical_string(&file).expect("every baked value is finite")
}

fn main() -> std::io::Result<()> {
    let out = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "param-showcase.ifcx".into());
    let contents = write_showcase();
    std::fs::write(&out, &contents)?;
    println!("wrote {out} ({} bytes)", contents.len());
    Ok(())
}
