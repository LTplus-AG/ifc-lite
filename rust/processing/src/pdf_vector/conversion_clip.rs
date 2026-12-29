// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Registered conversion rectangles in PDF space and their shared request framing.
use super::{limits, scalar, PdfVectorPage};
use crate::fingerprint::Sha256Writer;

pub(super) fn validate(
    page: &PdfVectorPage,
    conversion_clip_pdf: Option<[f64; 4]>,
) -> Result<(), String> {
    if let Some(clip) = conversion_clip_pdf {
        for x in clip {
            scalar(x, -limits::PAGE_COORD_LIMIT, limits::PAGE_COORD_LIMIT)?;
        }
        if clip[0] >= clip[2]
            || clip[1] >= clip[3]
            || clip[0] < page.view_box[0]
            || clip[1] < page.view_box[1]
            || clip[2] > page.view_box[2]
            || clip[3] > page.view_box[3]
        {
            return Err("Invalid PDF conversion clip".into());
        }
    }
    Ok(())
}

/// Both page preparation and IFC annotation bind the same optional rectangle.
/// Unclipped requests retain their original byte sequence.
pub(crate) fn bind(
    writer: &mut Sha256Writer,
    conversion_clip_pdf: Option<[f64; 4]>,
) -> serde_json::Result<()> {
    if let Some(clip) = conversion_clip_pdf {
        writer.bytes(b"conversion-clip-pdf\0");
        writer.bytes(serde_json::to_vec(&clip)?);
    }
    Ok(())
}
