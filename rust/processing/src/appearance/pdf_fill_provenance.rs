// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Provenance for a PDF vector annotation: the source page identity,
//! calibration, declared tolerance and the accepted fidelity verdict, written
//! as an ordinary `IfcPropertySet` so any IFC reader can see what was and was
//! not converted after export and reopen. Type-qualified values name their
//! schema type in registry spelling (`IfcBoolean`), which the host resolves to
//! the EXPRESS base before writing `IFCBOOLEAN(.T.)`.
use super::{
    authored::{refs, typed, Author},
    pdf_fill_types::PdfFillAnnotationRequest,
};
use crate::pdf_vector::{FidelityReport, PreparedPdfVectorPage};
use ifc_lite_core::{AttributeValue as A, IfcType};
use serde::Serialize;

pub const PROPERTY_SET_NAME: &str = "IfcLite_PdfVectorConversion";
/// Bound for the `Omissions` text so a pathological page cannot grow one row.
const MAX_OMISSIONS_TEXT: usize = 4000;
/// Property names in authored order. Fixed literals, none a reserved wire
/// token (asserted by the module's tests, not re-checked per plan).
const PROPERTY_NAMES: [&str; 22] = [
    "SourcePdfSha256", "SourcePdfFormatVersion", "SourcePageNumber", "SourceCropBox",
    "ConversionClipPdf", "SourceUserUnit", "SourceRotation", "DecoderVersion",
    "CalibrationKey", "ModelMetresFromPdf", "ToleranceMetres", "GridSizeMetres",
    "Algorithm", "RequestSha256", "FidelityAlgorithm", "FidelitySha256",
    "ExactConversion", "AcceptedPartialConversion", "ConvertedPaths", "FillRegions",
    "OmittedPaints", "Omissions",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OmissionEntry<'a> {
    kind: &'a str,
    count: u32,
    visible: u32,
}

/// Compact JSON of the summary counts, truncated by whole entries with a final
/// `{"kind":"…","count":<rest>}` marker when the bound would be exceeded.
pub(super) fn omissions_text(fidelity: &FidelityReport) -> String {
    // Compact JSON of a list is `[` + the entries joined by `,` + `]`, so the
    // bound is checked on a running length instead of re-serializing the
    // growing list for every entry.
    let entry = |kind: &str, count: u32, visible: u32| {
        serde_json::to_string(&OmissionEntry { kind, count, visible }).unwrap_or_default()
    };
    let mut rendered: Vec<String> = Vec::new();
    let mut length = 2;
    for (index, summary) in fidelity.summary.iter().enumerate() {
        let next = entry(&summary.kind, summary.count, summary.visible_count);
        let candidate = length + next.len() + usize::from(!rendered.is_empty());
        if candidate > MAX_OMISSIONS_TEXT - 64 {
            let rest = &fidelity.summary[index..];
            rendered.push(entry("...", rest.iter().map(|s| s.count).sum(), rest.iter().map(|s| s.visible_count).sum()));
            break;
        }
        rendered.push(next);
        length = candidate;
    }
    format!("[{}]", rendered.join(","))
}

fn json_numbers(values: &[f64]) -> String {
    serde_json::to_string(values).unwrap_or_default()
}

pub(super) struct Provenance<'a> {
    pub request: &'a PdfFillAnnotationRequest,
    pub prepared: &'a PreparedPdfVectorPage,
    pub grid_size_metres: f64,
    pub fill_regions: usize,
}
impl Provenance<'_> {
    /// Values in [`PROPERTY_NAMES`] order.
    fn values(&self) -> [A; PROPERTY_NAMES.len()] {
        let page = &self.request.page;
        let fidelity = &self.prepared.fidelity;
        let text = |s: String| typed("IfcText", A::String(s));
        let label = |s: &str| typed("IfcLabel", A::String(s.into()));
        let identifier = |s: &str| typed("IfcIdentifier", A::String(s.into()));
        let integer = |n: i64| typed("IfcInteger", A::Integer(n));
        let real = |x: f64| typed("IfcReal", A::Float(x));
        let boolean = |b: bool| typed("IfcBoolean", A::Enum(if b { "T" } else { "F" }.into()));
        [
            identifier(&page.pdf_sha256),
            label(page.pdf_format_version.as_deref().unwrap_or("not reported")),
            integer(i64::from(page.page_number)),
            text(json_numbers(&page.view_box)),
            text(json_numbers(&self.prepared.page_clip_pdf)),
            real(page.user_unit),
            integer(i64::from(page.intrinsic_rotation)),
            label(&format!("PDF.js {}", page.decoder_version)),
            text(page.calibration_key.clone()),
            text(json_numbers(&page.model_metres_from_pdf)),
            real(page.tolerance_metres),
            real(self.grid_size_metres),
            label(super::pdf_fill::ALGORITHM),
            identifier(&self.prepared.request_sha256),
            label(fidelity.algorithm),
            identifier(&fidelity.sha256),
            boolean(fidelity.exact),
            boolean(!fidelity.exact),
            integer(i64::from(fidelity.convertible_paths)),
            integer(self.fill_regions as i64),
            integer(i64::from(fidelity.omitted_paints)),
            text(omissions_text(fidelity)),
        ]
    }
    /// Rows this provenance adds: one property set, one relationship and one
    /// single value per property.
    pub fn reserve(&self) -> usize {
        PROPERTY_NAMES.len() + 2
    }
    /// Author the rows after the annotation exists; returns the property set id.
    pub fn author(&self, author: &mut Author, owner: &A, annotation: u32) -> Result<u32, String> {
        let mut values = Vec::new();
        for (name, value) in PROPERTY_NAMES.into_iter().zip(self.values()) {
            values.push(author.add(
                IfcType::IfcPropertySingleValue,
                vec![A::String(name.into()), A::Null, value, A::Null],
            ));
        }
        let set = author.add(
            IfcType::IfcPropertySet,
            vec![
                A::String(self.request.property_set_global_id.clone()),
                owner.clone(),
                A::String(PROPERTY_SET_NAME.into()),
                A::String(format!("PDF vector conversion provenance ({})", self.prepared.fidelity.describe())),
                refs(&values),
            ],
        );
        author.add(
            IfcType::IfcRelDefinesByProperties,
            vec![
                A::String(self.request.property_relation_global_id.clone()),
                owner.clone(),
                A::Null,
                A::Null,
                refs(&[annotation]),
                A::EntityRef(set),
            ],
        );
        Ok(set)
    }
}

#[cfg(test)]
mod tests {
    use crate::pdf_vector::{FidelityReport, OmissionSummary, FIDELITY_ALGORITHM};

    /// The previous whole-list re-serialization, kept as the byte oracle.
    fn reference(fidelity: &FidelityReport) -> String {
        let mut entries = Vec::new();
        let mut rendered = String::from("[]");
        for (index, entry) in fidelity.summary.iter().enumerate() {
            entries.push(super::OmissionEntry { kind: &entry.kind, count: entry.count, visible: entry.visible_count });
            let candidate = serde_json::to_string(&entries).unwrap();
            if candidate.len() > super::MAX_OMISSIONS_TEXT - 64 {
                entries.pop();
                let rest = &fidelity.summary[index..];
                entries.push(super::OmissionEntry { kind: "...", count: rest.iter().map(|s| s.count).sum(),
                    visible: rest.iter().map(|s| s.visible_count).sum() });
                return serde_json::to_string(&entries).unwrap();
            }
            rendered = candidate;
        }
        rendered
    }

    #[test]
    fn issue_14048_running_length_omissions_text_matches_whole_list_serialization() {
        for kinds in [0, 1, 3, 60, 61, 62, 63, 64, 200] {
            let summary = (0..kinds).map(|i| OmissionSummary {
                kind: format!("kind-{i:03}-{}", "x".repeat(i % 37)), count: i as u32 * 7 + 1,
                visible_count: i as u32 * 3, bbox_pdf: None }).collect();
            let fidelity = FidelityReport { sha256: String::new(), algorithm: FIDELITY_ALGORITHM, exact: false,
                raster_only: false, convertible_paths: 0, omitted_paints: 0, summary,
                omissions: Vec::new(), omissions_truncated: false };
            let text = super::omissions_text(&fidelity);
            assert_eq!(text, reference(&fidelity), "{kinds} kinds");
            assert!(text.len() <= super::MAX_OMISSIONS_TEXT, "{kinds} kinds");
        }
    }

    #[test]
    fn issue_14048_static_property_names_are_literal_wire_text() {
        for name in super::PROPERTY_NAMES {
            super::super::wire_text::validate(name, "PDF provenance property name").unwrap();
        }
    }
}
