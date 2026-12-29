// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Bounded graphics-state preparation for the pinned PDF.js adapter, producing
//! the convertible path subset and a page-level fidelity report. This does not
//! authorize geometry. The explicit annotation planner separately composes
//! qualified fills and bounded solid straight stroke outlines.
pub(crate) mod fills;
mod limits;
mod fill_paths;
pub(crate) mod conversion_clip;
mod curve_hulls;
mod dashes;
mod extent;
mod flatten;
mod interpret;
mod report;
mod strokes;
mod stroke_topology;
mod types;
use crate::fingerprint::Sha256Writer;
pub use report::{FidelityReport, Omission, OmissionSummary, FIDELITY_ALGORITHM, MAX_LISTED_OMISSIONS};
pub use types::*;

const ALGORITHM: &str = "ifclite-pdf-vector-state-v1";
const MAX_OPERATIONS: usize = 100_000;

/// Input identity is host-verified: native code receives decoded operations, not
/// raw PDF bytes. Invalid structure/budget refuses atomically. Content the planner
/// cannot convert is never dropped silently: it is reported with page extent and
/// visibility, and `fidelity.exact` is false whenever any of it is visible.
pub fn prepare_pdf_vector_page(page: &PdfVectorPage) -> Result<PreparedPdfVectorPage, String> {
    prepare_pdf_vector_page_with_clip(page, None)
}

/// Prepare a PDF page within an optional registered rectangle in native PDF
/// space. The separate argument keeps [`PdfVectorPage`] source-compatible for
/// Rust callers while the WASM wire format accepts `conversionClipPdf`.
pub fn prepare_pdf_vector_page_with_clip(
    page: &PdfVectorPage,
    conversion_clip_pdf: Option<[f64; 4]>,
) -> Result<PreparedPdfVectorPage, String> {
    validate_page(page)?;
    conversion_clip::validate(page, conversion_clip_pdf)?;
    let interpreted = interpret::run(page, conversion_clip_pdf)?;
    let mut hash = Sha256Writer::new();
    hash.bytes(ALGORITHM.as_bytes());
    serde_json::to_writer(&mut hash, page).map_err(|e| format!("Cannot bind PDF request: {e}"))?;
    conversion_clip::bind(&mut hash, conversion_clip_pdf)
        .map_err(|e| format!("Cannot bind PDF clip: {e}"))?;
    let request_sha256 = hash.finish_hex();
    let fidelity = interpreted.report.finish(&request_sha256, interpreted.paths.len());
    Ok(PreparedPdfVectorPage {
        request_sha256,
        algorithm: ALGORITHM.into(),
        pdf_sha256: page.pdf_sha256.clone(),
        page_number: page.page_number,
        calibration_key: page.calibration_key.clone(),
        tolerance_metres: page.tolerance_metres,
        page_clip_pdf: conversion_clip_pdf.unwrap_or(page.view_box),
        paths: interpreted.paths,
        fidelity,
    })
}

fn validate_page(page: &PdfVectorPage) -> Result<(), String> {
    if page.pdf_sha256.len() != 64
        || !page
            .pdf_sha256
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("PDF source identity must be a lowercase SHA-256".into());
    }
    if page.decoder_version != "6.3.289" {
        return Err("Unqualified PDF decoder version".into());
    }
    if page.pdf_format_version.as_ref().is_some_and(|version| {
        version.is_empty()
            || version.len() > 16
            || !version.is_ascii()
            || version.chars().any(char::is_control)
    }) {
        return Err("Invalid PDF format version".into());
    }
    if page.page_number == 0 || page.page_number > 2000 {
        return Err("Invalid PDF page number".into());
    }
    if page.operations.len() > MAX_OPERATIONS {
        return Err("PDF page exceeds 100000 operations".into());
    }
    if page.calibration_key.is_empty() || page.calibration_key.len() > 256 {
        return Err("PDF calibration identity is missing or too long".into());
    }
    for x in page.view_box {
        scalar(x, -limits::PAGE_COORD_LIMIT, limits::PAGE_COORD_LIMIT)?;
    }
    if page.view_box[0] >= page.view_box[2] || page.view_box[1] >= page.view_box[3] {
        return Err("Invalid PDF CropBox".into());
    }
    scalar(page.user_unit, f64::MIN_POSITIVE, limits::MAX_USER_UNIT)?;
    if ![0, 90, 180, 270].contains(&page.intrinsic_rotation) {
        return Err("Invalid PDF rotation".into());
    }
    scalar(page.tolerance_metres, limits::MIN_TOLERANCE_M, limits::MAX_TOLERANCE_M)?;
    validate_matrix(&page.model_metres_from_pdf)
}

pub(super) fn scalar(x: f64, min: f64, max: f64) -> Result<(), String> {
    if !x.is_finite() || x < min || x > max {
        Err("PDF numeric value is invalid or exceeds bounds".into())
    } else {
        Ok(())
    }
}
fn validate_rgb(rgb: &[f64; 3]) -> Result<(), String> {
    for x in rgb {
        scalar(*x, 0., 1.)?;
    }
    Ok(())
}
fn validate_matrix(m: &[f64; 6]) -> Result<(), String> {
    for x in m {
        scalar(*x, -limits::MATRIX_ENTRY_LIMIT, limits::MATRIX_ENTRY_LIMIT)?;
    }
    let determinant = m[0] * m[3] - m[1] * m[2];
    if !determinant.is_finite() || determinant == 0. {
        return Err("PDF transform is singular".into());
    }
    Ok(())
}
fn multiply(a: &[f64; 6], b: &[f64; 6]) -> [f64; 6] {
    [
        a[0] * b[0] + a[2] * b[1],
        a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3],
        a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4],
        a[1] * b[4] + a[3] * b[5] + a[5],
    ]
}
type DrawOp<'a> = (u8, &'a [[f64; 2]]);

/// Decode DrawOPS once per walk, borrowing complete coordinate pairs. Taking
/// the remaining input first makes an error terminal even for iterator users.
fn draw_ops(mut commands: &[f64]) -> impl Iterator<Item = Result<DrawOp<'_>, &'static str>> {
    let mut has_current = false;
    std::iter::from_fn(move || {
        let (&op, rest) = std::mem::take(&mut commands).split_first()?;
        let arity = match op {
            0. | 1. => 2,
            2. => 6,
            3. => 4,
            4. => 0,
            _ => return Some(Err("Unknown PDF DrawOPS command")),
        };
        if op != 0. && !has_current {
            return Some(Err("PDF path command has no current point"));
        }
        let Some((values, tail)) = rest.split_at_checked(arity) else {
            return Some(Err("Truncated PDF path command"));
        };
        commands = tail;
        has_current = true;
        Some(Ok((op as u8, values.as_chunks::<2>().0)))
    })
}

fn validate_path(commands: &[f64]) -> Result<(), String> {
    for command in draw_ops(commands) {
        let (_, points) = command?;
        for &x in points.iter().flatten() {
            scalar(x, -limits::PAGE_COORD_LIMIT, limits::PAGE_COORD_LIMIT)?;
        }
    }
    Ok(())
}

/// After close, the initial point starts another subpath only if a line
/// follows. Solid outlines and both dash passes must agree on these breaks.
fn walk_straight(
    commands: &[f64],
    close_last: bool,
    mut visit: impl FnMut(&[[f64; 2]], bool) -> Result<(), String>,
) -> Result<(), String> {
    let mut points = Vec::new();
    let mut just_closed = false;
    for command in draw_ops(commands) {
        match command? {
            (0, [p]) => {
                if !points.is_empty() && !just_closed {
                    visit(&points, false)?;
                }
                points.clear();
                points.push(*p);
                just_closed = false;
            }
            (1, [p]) => {
                points.push(*p);
                just_closed = false;
            }
            (4, []) => {
                if !just_closed {
                    visit(&points, true)?;
                }
                points.truncate(1);
                just_closed = true;
            }
            _ => return Err("Planner invariant: the interpreter must omit curved strokes".into()),
        }
    }
    if !points.is_empty() && !just_closed {
        visit(&points, close_last)?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
#[cfg(test)]
#[path = "report_tests.rs"]
mod report_tests;
