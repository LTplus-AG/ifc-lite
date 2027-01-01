// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The `HEADER` section the merged exporter writes, through `DATA;`.

use super::{MergedModel, MergedOptions};
use crate::schema_detect::detect_schema;
use crate::step_header::UNKNOWN_TIME_STAMP;
use crate::step_text::quoted;

/// The schema a merge writes: the requested one, else the first model's own,
/// else IFC4. One home for the emit loop and the drop plan.
pub(super) fn output_schema(models: &[MergedModel], opts: &MergedOptions) -> String {
    opts.schema
        .clone()
        .or_else(|| models.first().map(|m| detect_schema(m.content)))
        .unwrap_or_else(|| "IFC4".to_string())
}

/// Validate an explicit merge target schema before output; `None` keeps the
/// first model's exact `FILE_SCHEMA` token (or `IFC4` when no model is given).
pub(crate) fn resolve_output_schema(models: &[MergedModel], opts: &MergedOptions) -> std::io::Result<String> {
    if let Some(target) = crate::file_schema::validate_target_schema(opts.schema.as_deref())? {
        return Ok(target);
    }
    Ok(output_schema(models, opts))
}

/// `schema` is the resolved target label. An explicit target family declares
/// its file identifier (IFC4X3 is written as IFC4X3_ADD2, #5351); a label read
/// off the first model (`opts.schema` is `None`) is that file's own token and
/// is kept verbatim.
pub(super) fn merged_header(opts: &MergedOptions, schema: &str) -> String {
    let declared = if opts.schema.is_some() {
        crate::file_schema::file_schema_identifier(schema)
    } else {
        schema
    };
    let mut out = String::new();
    out.push_str("ISO-10303-21;\nHEADER;\n");
    out.push_str(&format!("FILE_DESCRIPTION(({}),'2;1');\n", quoted(&opts.description)));
    out.push_str(&format!(
        "FILE_NAME('','{UNKNOWN_TIME_STAMP}',(''),(''),{},'ifc-lite-export','');\n",
        quoted(&opts.application)
    ));
    out.push_str(&format!("FILE_SCHEMA(({}));\n", quoted(declared)));
    out.push_str("ENDSEC;\nDATA;\n");
    out
}
