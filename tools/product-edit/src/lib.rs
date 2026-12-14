// SPDX-License-Identifier: MPL-2.0
//! Development adapter for the paired silencer fixture. Only bundled definitions run.
use ifc_lite_ifcx_kernel::IfcLiteKernel;
use ifcx_param::{
    carrier::{Composition, Node},
    definition::Stamp,
    document::Document,
    hash,
    jcs::{self, Value},
};
use serde_json::{json, Value as Json};
use std::collections::BTreeMap;
use wasm_bindgen::prelude::*;

const SOURCE: &str = include_str!("../original.json");
const PREFIX: &str = "ifcxparam::value::org.example::hvac.splitter-silencer::";
type Result<T> = std::result::Result<T, String>;
fn js(v: &Value) -> Result<Json> {
    serde_json::from_str(&jcs::canonical_string(v).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}
fn object(j: &Json) -> Result<BTreeMap<String, Value>> {
    match jcs::parse(&j.to_string()).map_err(|e| e.to_string())? {
        Value::Object(m) => Ok(m),
        _ => Err("Expected attributes".into()),
    }
}
fn document(original: bool) -> Result<Document> {
    let mut src: Json = serde_json::from_str(SOURCE).map_err(|e| e.to_string())?;
    if !original {
        src["inputs"]["splitters"]["scope"] = json!("instance");
        src["version"] = json!("0.1.1-dev.1");
        src["uri"] = json!("https://example.org/ifcx-param/hvac/splitter-silencer/0.1.1-dev.1");
    }
    Document::load(&src.to_string()).map_err(|e| format!("{e:?}"))
}
fn run(req: Json) -> Result<Json> {
    let doc = document(req["original"] == true)?;
    let canonical = doc.canonical();
    let digest = hash::digest(canonical.as_bytes());
    let def: Json = serde_json::from_str(canonical).map_err(|e| e.to_string())?;
    let pin = json!({"definition":format!("{}@{}",def["id"].as_str().unwrap_or_default(),def["version"].as_str().unwrap_or_default()),"digest":digest});
    if req["describe"] == true {
        return Ok(
            json!({"canonical":canonical,"pin":pin,"path":hash::identity_uuid(&format!("definition/{digest}"))}),
        );
    }
    let ty = &req["type"];
    let occ = &req["occurrence"];
    let t = ty["path"].as_str().ok_or("Missing type")?;
    let a = occ["path"].as_str().ok_or("Missing occurrence")?;
    if a == t
        || occ["inherits"] != json!({"ductSilencerType":t})
        || ty.get("inherits").is_some()
        || ty["attributes"]["ifcxparam::ref"] != pin
    {
        return Err("Invalid type edge or pin".into());
    }
    let type_attrs = object(&ty["attributes"])?;
    let own = object(&occ["attributes"])?;
    let mut attrs = type_attrs.clone();
    attrs.extend(own.clone());
    let nodes = BTreeMap::from([
        (
            t.into(),
            Node {
                attributes: type_attrs,
                ..Node::default()
            },
        ),
        (
            a.into(),
            Node {
                attributes: own,
                inherits: BTreeMap::from([("ductSilencerType".into(), t.into())]),
            },
        ),
    ]);
    let composition = Composition::new(&nodes, a).map_err(|e| format!("{e:?}"))?;
    // Reject well-formed re-pins before dispatching to the bundled type definition.
    composition.pin().map_err(|errors| format!("{errors:?}"))?;
    if occ["attributes"].get("ifcxparam::ref").is_some_and(|r| r != &pin) {
        return Err("typeOverride on ifcxparam::ref".into());
    }
    let profile = ["Body".into()];
    let evaluation = doc
        .definition()
        .evaluate_node(&composition, &profile)
        .map_err(|e| e.to_string())?;
    // Only the validated, direct type/occurrence pair is supported here.
    // Flex supplies presentation data. Never use it to authorize an edit.
    let values = attrs
        .iter()
        .filter_map(|(k, v)| k.strip_prefix(PREFIX).map(|id| (id.to_owned(), v.clone())))
        .collect();
    let flex = doc.flex(&values, &profile);
    if flex.evaluation() != Some(&evaluation) {
        return Err("Presentation differs from carrier evaluation".into());
    }
    let baked = evaluation
        .bake(&mut IfcLiteKernel)
        .map_err(|e| e.to_string())?;
    let body = baked.children().get("Body").ok_or("Missing Body")?;
    if baked.children().len() != 1 || !body.inherits.is_empty() {
        return Err("Unsupported partition".into());
    }
    let inputs = hash::inputs_hash(
        &jcs::parse_document(canonical).map_err(|e| e.to_string())?,
        &attrs,
    )
    .map_err(|e| format!("{e:?}"))?;
    let derived = evaluation.derived(
        &baked,
        Stamp {
            inputs_hash: &inputs,
            evaluator: "ifc-lite-product@0.1.0",
        },
    );
    Ok(
        json!({"stamp":js(&derived)?,"body":{"path":body.path,"attributes":js(&Value::Object(body.attributes.clone()))?},"presentation":js(&flex.to_json())?}),
    )
}
#[wasm_bindgen]
pub fn evaluate(request: &str) -> String {
    let response = if request.len() > 65536 {
        Err("Request exceeds fixture limit".into())
    } else {
        serde_json::from_str(request)
            .map_err(|e| e.to_string())
            .and_then(run)
    };
    response
        .unwrap_or_else(|error| json!({"error":error}))
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    // #13342: run the bundled definition, including its actual gapOpen expression.
    #[test]
    fn blocked_duct_cannot_emit_a_body() {
        let description = run(json!({"describe": true})).unwrap();
        let evaluate_count = |count: u32| {
            let request = json!({
                "type": {
                    "path": "7123d101-382e-4867-9033-8291bf64d9a3",
                    "attributes": {"ifcxparam::ref": description["pin"]}
                },
                "occurrence": {
                    "path": "7123d101-382e-4867-9033-8291bf64d9a1",
                    "inherits": {"ductSilencerType": "7123d101-382e-4867-9033-8291bf64d9a3"},
                    "attributes": {(format!("{PREFIX}splitters")): count}
                }
            });
            serde_json::from_str::<Json>(&evaluate(&request.to_string())).unwrap()
        };
        let open = evaluate_count(5);
        assert!(open["body"]["path"].is_string(), "{open}");
        assert_eq!(evaluate_count(10), json!({"error": "check gapOpen failed"}));
    }
}
