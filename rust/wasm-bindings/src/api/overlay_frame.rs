// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What the 3D line overlays share: strict decoding of the browser mesh frame,
//! and the records and units an overlay is drawn from.

use ifc_lite_core::{keyword_eq, EntityDecoder, EntityScanner, ProjectUnitMap};
use ifc_lite_processing::MeshFrame;
use js_sys::Array;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(typescript_custom_section)]
const RTC_FRAME_TYPES: &'static str = r#"
/** Exact browser mesh RTC frame, in IFC Z-up metres. */
export interface RtcFrame {
  x: number;
  y: number;
  z: number;
  needsShift: boolean;
}
"#;

fn required_number(frame: &JsValue, name: &str) -> Result<f64, JsValue> {
    let value = crate::js_catch::reflect_get(frame, &JsValue::from_str(name))?;
    let number = value
        .as_f64()
        .filter(|value| value.is_finite())
        .ok_or_else(|| {
            JsValue::from_str(&format!(
                "overlay RTC frame.{name} must be a finite number"
            ))
        })?;
    Ok(number)
}

/// Decode the exact four-field TypeScript `RtcFrame` without JavaScript's
/// scalar coercions. `needsShift: false` is authoritative even when the
/// inactive coordinates are non-zero; `true` accepts a zero anchor because a
/// caller-supplied federation frame is authoritative too.
pub(crate) fn parse_overlay_frame(value: &JsValue) -> Result<MeshFrame, JsValue> {
    if !value.is_object() || value.is_null() || Array::is_array(value) {
        return Err(JsValue::from_str(
            "overlay RTC frame must be a non-array object",
        ));
    }
    let x = required_number(value, "x")?;
    let y = required_number(value, "y")?;
    let z = required_number(value, "z")?;
    let needs_shift = crate::js_catch::reflect_get(value, &JsValue::from_str("needsShift"))?
        .as_bool()
        .ok_or_else(|| JsValue::from_str("overlay RTC frame.needsShift must be a boolean"))?;
    Ok(if needs_shift {
        MeshFrame::ModelRtc { anchor: (x, y, z) }
    } else {
        MeshFrame::RawIfc
    })
}

/// The records of an overlay, and the units of a file whose projects differ in
/// them (#14634).
pub(crate) struct OverlayRecords {
    pub(crate) spans: Vec<(u32, usize, usize)>,
    pub(crate) units: Option<ProjectUnitMap>,
}

/// Find every `keyword` record in one scan. What the file leaves open about
/// their units is said in the console.
pub(crate) fn overlay_records(content: &str, keyword: &str, decoder: &mut EntityDecoder) -> OverlayRecords {
    let (mut spans, mut projects) = (Vec::new(), Vec::new());
    let mut scanner = EntityScanner::new(content);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        if keyword_eq(type_name, keyword) {
            spans.push((id, start, end));
        } else if keyword_eq(type_name, "IFCPROJECT") {
            projects.push(id);
        }
    }
    let units = if spans.is_empty() { None } else { ProjectUnitMap::resolve(content.as_bytes(), &projects, decoder) };
    if let Some(units) = &units {
        let ids: Vec<u32> = spans.iter().map(|span| span.0).collect();
        super::gpu_meshes::project_units::warn_notes(units, &ids, decoder);
    }
    OverlayRecords { spans, units }
}
