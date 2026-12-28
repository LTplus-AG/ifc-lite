// SPDX-License-Identifier: MPL-2.0
use super::{export_merged_models, MergedModel, MergedOptions, MergedStats};

/// Merge whole models into a STEP file. A refused merge reports its diagnostic
/// to stderr and returns an empty string. Use [`try_export_merged`] to handle the error.
pub fn export_merged(models: &[&[u8]], opts: &MergedOptions) -> String {
    try_export_merged(models, opts).unwrap_or_else(|error| {
        eprintln!("{error}");
        String::new()
    })
}

fn whole_models<'a>(models: &[&'a [u8]]) -> Vec<MergedModel<'a>> {
    models
        .iter()
        .enumerate()
        .map(|(i, &content)| MergedModel { content, id: i.to_string(), included: None })
        .collect()
}

/// Like [`export_merged`] but also returns coverage stats.
pub fn export_merged_with_stats(models: &[&[u8]], opts: &MergedOptions) -> (String, MergedStats) {
    export_merged_models(&whole_models(models), opts)
}

/// Merge whole models into a STEP file, returning `InvalidInput` if an explicit
/// target schema is unsupported, or `InvalidData` with the record diagnostic if
/// conversion is refused.
pub fn try_export_merged(models: &[&[u8]], opts: &MergedOptions) -> std::io::Result<String> {
    super::emit_text(&whole_models(models), opts).map(|(out, ..)| out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallible_merge_returns_wr22_with_the_record_id_11117() {
        let source = b"ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#5=IFCPROPERTYBOUNDEDVALUE('Dates',$,IFCDATE('2026-12-01'),$,$,$);
ENDSEC;
END-ISO-10303-21;
";
        let opts = MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() };
        let error = try_export_merged(&[source], &opts).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
        let diagnostic = error.to_string();
        assert!(diagnostic.contains("#5") && diagnostic.contains("IfcPropertyBoundedValue") && diagnostic.contains("WR22"), "{diagnostic}");
    }
}
