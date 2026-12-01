// SPDX-License-Identifier: MPL-2.0
//! Standalone GeoParquet: the BOS `Entities` table with its footprint
//! columns ([`super::export_bos_with_footprints`]'s `Entities.parquet`) as
//! one file a GIS tool opens directly, without the `.bos` ZIP around it.

use ifc_lite_processing::{process, ProcessingRequest};

use super::footprints::Footprints;
use super::{entities_table, ParquetBosOptions};
use crate::error::ExportError;
use crate::model::build_export_model;

/// A finished GeoParquet footprint export.
pub struct GeoParquetExport {
    /// The GeoParquet 1.1 file.
    pub parquet: Vec<u8>,
    /// `EPSG:<code>` when the footprints are in map coordinates, else `None`
    /// (IFC world metres, no CRS claimed).
    pub crs: Option<String>,
    /// Entities that carry a footprint.
    pub elements: usize,
    /// Footprints that are a convex hull because the mesh was too dense to outline.
    pub approximated: usize,
    /// What the export could not do (unresolved georeferencing, dropped footprints).
    pub warnings: Vec<String>,
}

/// Export `content`'s entities with their footprints as one GeoParquet file.
/// Only `opts.layer_slicing` applies; the geometry tables are not written.
pub fn export_geoparquet(content: &[u8], opts: &ParquetBosOptions) -> Result<GeoParquetExport, ExportError> {
    let model = build_export_model(content);
    let pass = process(content, &ProcessingRequest::full_pass().layer_slicing(opts.layer_slicing), &mut ());
    let footprints = Footprints::build(content, &pass.meshes, pass.frame, model.entities.iter().map(|e| e.express_id));
    drop(pass);
    let parquet = entities_table(&model, Some(&footprints))?;
    let summary = footprints.summary();
    let count = |key: &str| summary[key].as_u64().unwrap_or(0) as usize;
    Ok(GeoParquetExport {
        parquet,
        crs: summary["crs"].as_str().map(str::to_owned),
        elements: count("elements"),
        approximated: count("approximated"),
        warnings: summary["warnings"]
            .as_array()
            .map(|w| w.iter().filter_map(|s| s.as_str().map(str::to_owned)).collect())
            .unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use super::super::export_bos_with_footprints;
    use super::*;
    use crate::cityjson::tests::{model, MAP_IFC4};

    /// The standalone file is byte for byte the `.bos` `Entities.parquet`, and
    /// the summary is its `Metadata.json` `footprints` entry.
    #[test]
    fn matches_the_bos_entities_table_and_footprint_summary() {
        let ifc = model("IFC4", MAP_IFC4, None);
        let opts = ParquetBosOptions { include_geometry: false, ..Default::default() };
        let export = export_geoparquet(ifc.as_bytes(), &opts).expect("geoparquet export");
        let bos = export_bos_with_footprints(ifc.as_bytes(), &opts).expect("bos export");
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bos)).expect("zip");
        let mut entities = Vec::new();
        archive.by_name("Entities.parquet").unwrap().read_to_end(&mut entities).unwrap();
        assert_eq!(export.parquet, entities);
        let mut meta = String::new();
        archive.by_name("Metadata.json").unwrap().read_to_string(&mut meta).unwrap();
        let summary = &serde_json::from_str::<serde_json::Value>(&meta).unwrap()["footprints"];
        assert_eq!(export.crs.as_deref(), Some("EPSG:2056"));
        assert_eq!(summary["crs"].as_str(), export.crs.as_deref());
        assert_eq!(summary["elements"].as_u64(), Some(export.elements as u64));
        assert!(export.elements > 0);
        assert_eq!(summary["approximated"].as_u64(), Some(export.approximated as u64));
        assert_eq!(summary["warnings"].as_array().unwrap().len(), export.warnings.len());
    }
}
