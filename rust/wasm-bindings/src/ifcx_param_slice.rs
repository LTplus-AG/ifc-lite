// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_ifcx_kernel::IfcLiteKernel;
use ifcx_param::definition::{
    Bake, BakeError, BakedChild, Definition, Evaluation, Failure, LoadError, LoadErrors,
};
use ifcx_param::jcs::{self, Value};
use js_sys::{Array, Float64Array, Object, Reflect, Uint32Array};
use serde::Serialize;
use wasm_bindgen::prelude::*;

// Use the park/take ABI from js_catch.rs for this independent payload. A caught
// import returning a JsValue leaks an externref slot when the host throws.
#[wasm_bindgen(inline_js = r#"
let result;
export function parseRecordsInto(json) { result = JSON.parse(json); }
export function takeRecords() { const value = result; result = undefined; return value; }
"#)]
extern "C" {
    #[wasm_bindgen(catch, js_name = parseRecordsInto)]
    fn parse_records_into(json: &str) -> Result<(), JsValue>;
    #[wasm_bindgen(js_name = takeRecords)]
    fn take_records() -> JsValue;
}

#[wasm_bindgen(typescript_custom_section)]
const IFCX_PARAM_SLICE_TYPES: &str = r#"
export type IfcxParamSliceResult =
    | { status: 'ok'; sourceHash: string; records: Record<string, unknown>; children: IfcxParamBakedChild[] }
    | { status: 'load-error' | 'evaluation-error'; message: string; code?: string; path?: string; at?: string }
    | { status: 'pending'; message: string; path: string };

export interface IfcxParamBakedChild {
    name: string;
    path: string;
    outputDigest: string;
    /** An envelope: the bake marks it invisible. */
    invisible: boolean;
    mesh: { positions: Float64Array; indices: Uint32Array };
}
"#;

/// Evaluate an ifcx-param 0.4.0 slice definition and bake the requested representations.
/// `valuesJson` is an object of stored input values. Mesh buffers are owned by JS and
/// contain flat XYZ coordinates in the occurrence frame and flat triangle indices.
#[wasm_bindgen(js_name = evaluateIfcxParamSlice, unchecked_return_type = "IfcxParamSliceResult")]
pub fn evaluate_ifcx_param_slice(
    definition_json: &str,
    values_json: &str,
    profile: Vec<String>,
) -> Result<JsValue, JsValue> {
    match evaluate_slice(definition_json, values_json, &profile) {
        Ok((evaluation, bake)) => success(&evaluation, &bake),
        Err(diagnostic) => serde_wasm_bindgen::to_value(&diagnostic).map_err(Into::into),
    }
}

pub(crate) fn evaluate_slice(
    definition_json: &str,
    values_json: &str,
    profile: &[String],
) -> Result<(Evaluation, Bake), Diagnostic> {
    let definition = Definition::load(definition_json).map_err(Diagnostic::load)?;
    let values = jcs::parse(values_json).map_err(|error| {
        Diagnostic::new("evaluation-error", error.to_string())
            .located(Some(error.code()), "#/inputs".into())
    })?;
    let Value::Object(values) = values else {
        return Err(Diagnostic::new(
            "evaluation-error",
            "Expected a JSON object of stored input values".into(),
        )
        .located(Some("valueType"), "#/inputs".into()));
    };
    let evaluation = definition
        .evaluate(&values, profile)
        .map_err(Diagnostic::evaluation)?;
    let bake = evaluation
        .bake(&mut IfcLiteKernel)
        .map_err(Diagnostic::bake)?;
    Ok((evaluation, bake))
}

#[derive(Debug, Serialize)]
pub(crate) struct Diagnostic {
    status: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    at: Option<String>,
}

/// How many load errors a diagnostic message lists before it counts the rest.
const LISTED_LOAD_ERRORS: usize = 10;

/// How many load errors of one kind ifcx-param lists.
const LOAD_LIST_CAP: usize = 1_000;

impl Diagnostic {
    fn new(status: &'static str, message: String) -> Self {
        Self {
            status,
            message,
            code: None,
            path: None,
            at: None,
        }
    }

    fn located(mut self, code: Option<&'static str>, path: String) -> Self {
        self.code = code;
        self.path = Some(path);
        self
    }

    /// The first invalid member by field path locates the diagnostic and leads the message; an
    /// unsupported member does so only when nothing is invalid, since it is no error of the
    /// document. The message lists the first [`LISTED_LOAD_ERRORS`] errors and counts the rest.
    fn load(errors: LoadErrors) -> Self {
        // The total counts the invalid members, past the 1,000 the list holds too. Unsupported
        // ones are only known from the list, so a full list of them gives a lower bound.
        let unsupported = errors
            .iter()
            .filter(|e| !matches!(e, LoadError::Invalid { .. }))
            .count();
        let found = errors.total() + unsupported;
        let mut errors: Vec<_> = errors.into_iter().collect();
        let first = errors
            .iter()
            .position(|e| matches!(e, LoadError::Invalid { .. }))
            .unwrap_or(0);
        if first < errors.len() {
            errors[..=first].rotate_right(1);
        }
        let mut message = errors
            .iter()
            .take(LISTED_LOAD_ERRORS)
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join("; ");
        if found > LISTED_LOAD_ERRORS {
            let at_least = if unsupported < LOAD_LIST_CAP {
                ""
            } else {
                "at least "
            };
            message += &format!("; and {at_least}{} more", found - LISTED_LOAD_ERRORS);
        }
        let diagnostic = Self::new("load-error", message);
        match errors.into_iter().next() {
            Some(LoadError::Invalid { code, path, .. }) => {
                diagnostic.located(Some(code), format!("#{path}"))
            }
            Some(LoadError::Unsupported { path, .. }) => {
                diagnostic.located(Some("unsupported"), format!("#{path}"))
            }
            Some(LoadError::Pending { path }) => diagnostic.pending(format!("#{path}")),
            _ => diagnostic,
        }
    }

    /// A watchdog stopped the work: the instance is neither evaluated nor wrong.
    fn pending(self, path: String) -> Self {
        Self {
            status: "pending",
            ..self
        }
        .located(None, path)
    }

    /// A slot failure sits at the definition's own default when `default` names one, else at the
    /// instance input `key` whose value holds the candidate. The message names the slot.
    fn slot(self, code: &'static str, key: Option<String>, default: Option<String>) -> Self {
        Self {
            code: Some(code),
            path: default
                .map(|path| format!("#{path}"))
                .or_else(|| key.map(|key| field_path("inputs", &key))),
            ..self
        }
    }

    fn evaluation(error: Failure) -> Self {
        let mut diagnostic = Self::new("evaluation-error", error.to_string());
        match error {
            Failure::Evaluation { code, path, at, .. } => {
                diagnostic.at = at;
                diagnostic.located(Some(code), path)
            }
            Failure::Unsupported { path, at, .. } => {
                diagnostic.at = at;
                diagnostic.located(Some("unsupported"), path)
            }
            Failure::Validation(errors) => match errors.first() {
                Some(error) => {
                    diagnostic.located(Some(error.code), field_path("inputs", &error.input))
                }
                None => diagnostic,
            },
            Failure::Check(id) => diagnostic.located(None, field_path("checks", &id)),
            Failure::NestedCheck { site, id } => {
                diagnostic.located(None, site + &field_path("checks", &id))
            }
            Failure::Slot {
                code, key, path, ..
            } => Self {
                status: "load-error",
                ..diagnostic.slot(code, key, path)
            },
            Failure::SlotCycle { key, .. } => diagnostic.slot("slotCycle", key, None),
            Failure::SlotMember { code, path, .. } => diagnostic.located(Some(code), path),
            // Load errors only the values in effect reveal (spec/error-codes.md, Resolution).
            Failure::Load { code, path } => Self {
                status: "load-error",
                ..diagnostic
            }
            .located(Some(code), path),
            Failure::Charge { code, key } => diagnostic.slot(code, key, None),
            Failure::Limit { code } => Self {
                code: Some(code),
                ..diagnostic
            },
            Failure::Pending { path } => diagnostic.pending(path),
            _ => diagnostic,
        }
    }

    fn bake(error: BakeError) -> Self {
        let diagnostic = Self::new("evaluation-error", error.to_string());
        match error {
            BakeError::Evaluation { code, path } => diagnostic.located(Some(code), path),
            BakeError::LimitOutput => Self {
                code: Some("limitOutput"),
                ..diagnostic
            },
            BakeError::Rejected { path, .. } => diagnostic.located(None, path),
            BakeError::Pending { path } => diagnostic.pending(path),
            _ => diagnostic,
        }
    }
}

fn field_path(section: &str, name: &str) -> String {
    format!("#/{section}/{}", name.replace('~', "~0").replace('/', "~1"))
}

fn success(evaluation: &Evaluation, bake: &Bake) -> Result<JsValue, JsValue> {
    let records = jcs::canonical_string(evaluation.records()).map_err(|error| error.to_string())?;
    parse_records_into(&records)?;
    let records = take_records();
    let children = Array::new();
    for (name, child) in bake.children() {
        children.push(&baked_child(name, child)?);
    }
    object([
        ("status", "ok".into()),
        ("sourceHash", evaluation.source_hash().into()),
        ("records", records),
        ("children", children.into()),
    ])
}

fn baked_child(name: &str, child: &BakedChild) -> Result<JsValue, JsValue> {
    let invalid_mesh = || JsValue::from_str("Invalid mesh in ifcx-param bake output");
    let Some(Value::Object(mesh)) = child.attributes.get("usd::usdgeom::mesh") else {
        return Err(invalid_mesh());
    };
    let (Some(Value::Array(points)), Some(Value::Array(faces))) =
        (mesh.get("points"), mesh.get("faceVertexIndices"))
    else {
        return Err(invalid_mesh());
    };
    let mut positions = Vec::with_capacity(3 * points.len());
    for point in points {
        let Value::Array(coords) = point else {
            return Err(invalid_mesh());
        };
        let [Value::Number(x), Value::Number(y), Value::Number(z)] = coords.as_slice() else {
            return Err(invalid_mesh());
        };
        positions.extend([*x, *y, *z]);
    }
    let mut indices = Vec::with_capacity(faces.len());
    for index in faces {
        // The bake writer stores u32 indices as exact f64 values.
        let Value::Number(index) = index else {
            return Err(invalid_mesh());
        };
        indices.push(*index as u32);
    }
    let mesh = object([
        ("positions", Float64Array::from(positions.as_slice()).into()),
        ("indices", Uint32Array::from(indices.as_slice()).into()),
    ])?;
    let invisible = matches!(
        child.attributes.get("usd::usdgeom::visibility"),
        Some(Value::Object(visibility))
            if matches!(visibility.get("visibility"), Some(Value::String(value)) if value == "invisible")
    );
    object([
        ("name", name.into()),
        ("path", child.path.as_str().into()),
        ("outputDigest", child.output_digest.as_str().into()),
        ("invisible", invisible.into()),
        ("mesh", mesh),
    ])
}

fn object<const N: usize>(fields: [(&str, JsValue); N]) -> Result<JsValue, JsValue> {
    let object = Object::new();
    for (key, value) in fields {
        Reflect::set(&object, &key.into(), &value)?;
    }
    Ok(object.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(diagnostic: Diagnostic) -> serde_json::Value {
        serde_json::to_value(diagnostic).unwrap()
    }

    /// Work a watchdog stopped is pending in every step, not an error of the document.
    #[test]
    fn a_watchdog_leaves_the_instance_pending() {
        let path = || "#/derived/total".to_string();
        let pointer = "/derived/total".to_string();
        for diagnostic in [
            Diagnostic::load(LoadError::Pending { path: pointer }.into()),
            Diagnostic::evaluation(Failure::Pending { path: path() }),
            Diagnostic::bake(BakeError::Pending { path: path() }),
        ] {
            let json = json(diagnostic);
            assert_eq!(json["status"], "pending", "{json}");
            assert_eq!(json["path"], "#/derived/total", "{json}");
        }
    }

    /// A failed limit reports its registry code and, as the spec says, no path.
    #[test]
    fn a_limit_reports_its_code() {
        let json = json(Diagnostic::evaluation(Failure::Limit {
            code: "limitListBytes",
        }));
        assert_eq!(json["status"], "evaluation-error");
        assert_eq!(json["code"], "limitListBytes");
        assert!(json.get("path").is_none(), "{json}");
    }

    /// An unresolved slot is a load error, at the definition's default or at the given input.
    #[test]
    fn a_slot_failure_reports_its_code_and_place() {
        let slot = |key: Option<&str>, path: Option<&str>| {
            json(Diagnostic::evaluation(Failure::Slot {
                code: "unresolved",
                slot: "frame".into(),
                key: key.map(Into::into),
                pointer: None,
                path: path.map(Into::into),
            }))
        };
        let default = slot(None, Some("/inputs/frame/default"));
        assert_eq!(default["status"], "load-error", "{default}");
        assert_eq!(default["code"], "unresolved", "{default}");
        assert_eq!(default["path"], "#/inputs/frame/default", "{default}");
        let given = slot(Some("frame"), None);
        assert_eq!(given["code"], "unresolved", "{given}");
        assert_eq!(given["path"], "#/inputs/frame", "{given}");
    }

    /// A load error only the values in effect reveal is still a load error.
    #[test]
    fn a_load_failure_in_resolution_is_a_load_error() {
        let json = json(Diagnostic::evaluation(Failure::Load {
            code: "load",
            path: "#/derived/total".into(),
        }));
        assert_eq!(json["status"], "load-error", "{json}");
        assert_eq!(json["code"], "load", "{json}");
        assert_eq!(json["path"], "#/derived/total", "{json}");
    }

    /// A charge over a limit sits at the input that spent it, escaped as a JSON pointer.
    #[test]
    fn a_charge_names_its_input() {
        let charge = |key: Option<&str>| {
            json(Diagnostic::evaluation(Failure::Charge {
                code: "limitListBytes",
                key: key.map(Into::into),
            }))
        };
        let given = charge(Some("a/b~c"));
        assert_eq!(given["status"], "evaluation-error", "{given}");
        assert_eq!(given["code"], "limitListBytes", "{given}");
        assert_eq!(given["path"], "#/inputs/a~1b~0c", "{given}");
        assert!(charge(None).get("path").is_none());
    }
}
