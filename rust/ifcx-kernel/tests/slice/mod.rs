// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The M0.5 slice through [`IfcLiteKernel`]: two ifcx-param example definitions evaluated and
//! baked, the pins every target must give, and the bake writer that turns them into
//! `param-slice.ifcx`. Shared by path with the `bake_writer` example, so the two cannot drift.
//!
//! The pinned digests and node paths are the ones the ifcx-param 0.2.1 examples carry
//! (`docs/examples/casement-in-wall.ifcx`, `catalog-products.ifcx`; unchanged since 0.2.0). The basin `Body` is pinned
//! from the crate's own test instead: the example's `Body` predates the mesh rules.

// tests/kernel.rs and examples/bake_writer.rs include this module by path and each uses part of it.
#![allow(dead_code)]

use std::collections::BTreeMap;

use ifc_lite_ifcx_kernel::IfcLiteKernel;
use ifcx_param::definition::{Bake, Definition, Evaluation, Stamp};
use ifcx_param::hash::{digest, identity_uuid, inputs_hash};
use ifcx_param::jcs::{canonical_string, parse, Value};

/// The evaluator name a derived record states (Annex C item 21). Moves with the `ifcx-param`
/// pin in the root Cargo.toml, by hand, so a bump is an edit beside [`PARAM_SLICE_DIGEST`].
pub const EVALUATOR: &str = "ifcx-param@0.2.1";

/// The digest of [`write_slice`]'s bytes. A change to the bake, the writer or [`EVALUATOR`]
/// moves it.
pub const PARAM_SLICE_DIGEST: &str =
    "sha256-445401727e39f68ea850e3a19085eda829020229f32880080497d7d842352200";

/// One example instance: its definition, stored values and bake profile.
pub struct Instance {
    pub name: &'static str,
    pub definition: &'static str,
    pub key: &'static str,
    pub class: &'static str,
    pub values: &'static [(&'static str, Stored)],
    pub material: (&'static str, &'static str),
    pub origin: [f64; 3],
    /// Child name, outputDigest, baked node path (None where the example carries none).
    pub pins: &'static [(&'static str, &'static str, Option<&'static str>)],
}

pub enum Stored {
    Si(f64),
    Ref(&'static str),
}

/// The lever handle at use site `handle:sash1` of `casement-in-wall.ifcx`.
pub const HANDLE: Instance = Instance {
    name: "handle",
    definition: include_str!("../fixtures/lever-handle.json"),
    key: "org.example::hardware.lever-handle",
    class: "IfcDiscreteAccessory",
    values: &[
        ("leverLength", Stored::Si(0.12)),
        (
            "material",
            Stored::Ref("0e9b6c4d-2f71-4a58-8d3e-6b1f0c7a9e25"),
        ),
        ("projection", Stored::Si(0.065)),
        ("roseDiameter", Stored::Si(0.052)),
    ],
    material: ("0e9b6c4d-2f71-4a58-8d3e-6b1f0c7a9e25", "STEEL"),
    origin: [0.0, 0.0, 0.0],
    pins: &[(
        "Body",
        "sha256-df219a9cf01de59581e65bfe7c85fac12bac6268ccffec1cec331fbc27b25c2f",
        Some("3f91d6d4-a366-5d11-819e-3cc3293fee87"),
    )],
};

/// The basin B600 of `catalog-products.ifcx`: a circle tail and two block envelopes.
pub const BASIN: Instance = Instance {
    name: "basin",
    definition: include_str!("../fixtures/wall-basin.json"),
    key: "org.example::sanitary.wall-basin",
    class: "IfcSanitaryTerminal",
    values: &[
        ("depth", Stored::Si(0.45)),
        (
            "material",
            Stored::Ref("a243b7a1-718b-572d-82be-88907b548174"),
        ),
        ("tapHoleOffset", Stored::Si(0.09)),
        ("width", Stored::Si(0.6)),
    ],
    material: ("a243b7a1-718b-572d-82be-88907b548174", "CERAMIC"),
    origin: [0.5, 0.0, 0.0],
    pins: &[
        (
            "Body",
            "sha256-0597f039ab1085541a8a2601fd3862e3482bc38966443604e0cc6ba1eac7bcbb",
            None,
        ),
        (
            "Clearance.functional",
            "sha256-f2d982aa8e20e4637e32777ed2960fec9df11e92f0d98549537c1de123894859",
            Some("a0b824ec-ec65-54ad-8aaf-7aacc178ff59"),
        ),
        (
            "Clearance.installation",
            "sha256-7849bea23a644f05dc8ae0e0f48f18c94011aae5ee05ae004582210399144cd5",
            Some("c171ed23-59e7-5d86-b334-f5a66ec38cfe"),
        ),
    ],
};

pub const INSTANCES: [&Instance; 2] = [&HANDLE, &BASIN];

/// The project's `ifcxparam::bakeProfile`. A reader re-evaluates under the profile of the
/// project an occurrence sits in, so both instances are baked under the one the file states.
pub const PROFILE: [&str; 2] = ["Body", "Clearance"];

impl Instance {
    pub fn document(&self) -> Value {
        parse(self.definition).expect("the fixture parses")
    }

    fn stored(&self) -> BTreeMap<String, Value> {
        self.values
            .iter()
            .map(|(k, v)| {
                let v = match v {
                    Stored::Si(x) => Value::Number(*x),
                    Stored::Ref(r) => Value::Object(BTreeMap::from([(
                        "ref".to_string(),
                        Value::String((*r).into()),
                    )])),
                };
                ((*k).to_string(), v)
            })
            .collect()
    }

    pub fn evaluate(&self) -> Evaluation {
        let profile: Vec<String> = PROFILE.iter().map(|p| (*p).to_string()).collect();
        Definition::load(self.definition)
            .expect("the fixture loads")
            .evaluate(&self.stored(), &profile)
            .expect("the fixture evaluates")
    }

    pub fn bake(&self) -> (Evaluation, Bake) {
        let eval = self.evaluate();
        let bake = eval
            .bake(&mut IfcLiteKernel)
            .expect("bakes through ifc-lite");
        (eval, bake)
    }

    /// The occurrence's composed attributes the `inputsHash` reads: its ref and values.
    fn composed(&self) -> BTreeMap<String, Value> {
        let doc = self.document();
        let field = |k: &str| match doc_member(&doc, k) {
            Some(Value::String(s)) => s.clone(),
            _ => panic!("the definition has a string {k}"),
        };
        let reference = BTreeMap::from([
            (
                "definition".to_string(),
                Value::String(format!("{}@{}", field("id"), field("version"))),
            ),
            (
                "digest".to_string(),
                Value::String(digest(self.definition.as_bytes())),
            ),
        ]);
        let mut out = BTreeMap::from([("ifcxparam::ref".to_string(), Value::Object(reference))]);
        for (k, v) in self.stored() {
            out.insert(format!("ifcxparam::value::{}::{k}", self.key), v);
        }
        out
    }
}

fn doc_member<'a>(v: &'a Value, k: &str) -> Option<&'a Value> {
    match v {
        Value::Object(m) => m.get(k),
        _ => None,
    }
}

/// Every target must give these: each child's outputDigest and baked node path.
pub fn assert_pins() {
    for instance in INSTANCES {
        let (_, bake) = instance.bake();
        let got: Vec<&String> = bake.children().keys().collect();
        let want: Vec<&str> = instance.pins.iter().map(|p| p.0).collect();
        assert_eq!(got, want, "{} children", instance.name);
        for (child, output, path) in instance.pins {
            let baked = &bake.children()[*child];
            assert_eq!(baked.output_digest, *output, "{} {child}", instance.name);
            if let Some(path) = path {
                assert_eq!(baked.path, *path, "{} {child}", instance.name);
            }
        }
    }
}

/// The bake writer's bytes are fixed by the bake: the same on every run and target.
pub fn assert_slice_pinned() {
    assert_eq!(digest(write_slice().as_bytes()), PARAM_SLICE_DIGEST);
}

/// `param-slice.ifcx`: an `IfcProject` stating the bake profile and embedding each definition
/// as a `definition:<hex>` child, where a reader resolves an occurrence's pin; then each
/// instance as an occurrence under it carrying its values, `ifcxparam::ref` and derived record,
/// its baked children, and its material node. Canonical JSON, so the same bake gives the same
/// bytes.
pub fn write_slice() -> String {
    let mut data = vec![project()];
    for instance in INSTANCES {
        let definition = digest(instance.definition.as_bytes());
        data.push(node(
            definition_path(&definition),
            vec![(
                "attributes",
                Value::Object(BTreeMap::from([(
                    "ifcxparam::definition".to_string(),
                    Value::String(instance.definition.into()),
                )])),
            )],
        ));
    }
    for instance in INSTANCES {
        let (eval, bake) = instance.bake();
        let composed = instance.composed();
        let stamp = Stamp {
            inputs_hash: &inputs_hash(&instance.document(), &composed).expect("inputsHash"),
            evaluator: EVALUATOR,
            tolerance: 0.000001,
        };
        let mut attributes = composed;
        attributes.insert("bsi::ifc::class".into(), class(instance.class));
        attributes.insert("ifcxparam::derived".into(), eval.derived(&bake, stamp));
        attributes.insert("usd::xformop".into(), translation(instance.origin));
        let children = bake
            .children()
            .iter()
            .map(|(k, c)| (k.clone(), Value::String(c.path.clone())))
            .collect();
        data.push(node(
            occurrence_path(instance),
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
                    ("attributes", Value::Object(child.attributes.clone())),
                    ("inherits", Value::Object(inherits)),
                ],
            ));
        }
        let (path, code) = instance.material;
        let material = BTreeMap::from([
            ("code".to_string(), Value::String(code.into())),
            (
                "uri".to_string(),
                Value::String(format!(
                    "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/{code}"
                )),
            ),
        ]);
        let attributes =
            BTreeMap::from([("bsi::ifc::material".to_string(), Value::Object(material))]);
        data.push(node(
            path.to_string(),
            vec![("attributes", Value::Object(attributes))],
        ));
    }
    let header = BTreeMap::from([
        ("id".to_string(), Value::String("param-slice".into())),
        ("ifcxVersion".into(), Value::String("ifcx_alpha".into())),
        ("dataVersion".into(), Value::String("1.0.0".into())),
        (
            "author".into(),
            Value::String("ifc-lite bake writer".into()),
        ),
        (
            "timestamp".into(),
            Value::String("2026-12-07T00:00:00Z".into()),
        ),
    ]);
    let file = Value::Object(BTreeMap::from([
        ("header".to_string(), Value::Object(header)),
        ("imports".into(), Value::Array(Vec::new())),
        ("schemas".into(), Value::Object(BTreeMap::new())),
        ("data".into(), Value::Array(data)),
    ]));
    canonical_string(&file).expect("every baked value is finite")
}

fn occurrence_path(instance: &Instance) -> String {
    identity_uuid(&format!("param-slice/{}", instance.name))
}

fn definition_path(definition: &str) -> String {
    identity_uuid(&format!("param-slice/{definition}"))
}

/// The project: its class, the bake profile, and children for the definitions and occurrences.
fn project() -> Value {
    let mut children = BTreeMap::new();
    for instance in INSTANCES {
        let definition = digest(instance.definition.as_bytes());
        let hex = definition.trim_start_matches("sha256-");
        children.insert(
            format!("definition:{hex}"),
            Value::String(definition_path(&definition)),
        );
        children.insert(
            instance.name.to_string(),
            Value::String(occurrence_path(instance)),
        );
    }
    let profile = Value::Array(PROFILE.iter().map(|p| Value::String((*p).into())).collect());
    let attributes = BTreeMap::from([
        ("bsi::ifc::class".to_string(), class("IfcProject")),
        (
            "ifcxparam::bakeProfile".to_string(),
            Value::Object(BTreeMap::from([("representations".to_string(), profile)])),
        ),
    ]);
    node(
        identity_uuid("param-slice/project"),
        vec![
            ("children", Value::Object(children)),
            ("attributes", Value::Object(attributes)),
        ],
    )
}

fn node(path: String, members: Vec<(&str, Value)>) -> Value {
    let mut m = BTreeMap::from([("path".to_string(), Value::String(path))]);
    m.extend(members.into_iter().map(|(k, v)| (k.to_string(), v)));
    Value::Object(m)
}

fn class(code: &str) -> Value {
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

/// A `usd::xformop` translation, row-vector convention as the examples write it.
fn translation([x, y, z]: [f64; 3]) -> Value {
    let row = |r: [f64; 4]| Value::Array(r.iter().map(|&v| Value::Number(v)).collect());
    let transform = Value::Array(vec![
        row([1.0, 0.0, 0.0, 0.0]),
        row([0.0, 1.0, 0.0, 0.0]),
        row([0.0, 0.0, 1.0, 0.0]),
        row([x, y, z, 1.0]),
    ]);
    Value::Object(BTreeMap::from([("transform".to_string(), transform)]))
}
