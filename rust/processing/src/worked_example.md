# Storeys, georeferencing and material layers from the pass; grids and annotations from one symbolic walk

[`process`] meshes the model and reads what it needs on the way: the
storeys and material associations ([`Features::model_structure`], on
[`ProcessingSink::on_model_structure`]), the georeferencing
([`ModelMetadata::georeferencing`]) and the frame the meshes are in. Grids
and annotations are a walk of their own,
[`extract_symbolic_data_with_provenance_in_frame`], handed that frame.
[`unwrap_ifczip`] turns an `.ifcZIP` into the bytes every one of these
calls takes and passes plain STEP through.

```
use ifc_lite_processing::{
    extract_symbolic_data_with_provenance_in_frame, process, unwrap_ifczip, Features,
    ModelStructure, ProcessingRequest, ProcessingSink, IFCZIP_MAX_MODEL_BYTES,
};

/// Keeps the storeys and materials the pass reports.
#[derive(Default)]
struct Structure(Option<ModelStructure>);

impl ProcessingSink for Structure {
    fn on_model_structure(&mut self, structure: ModelStructure) {
        self.0 = Some(structure);
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = "tests/fixtures/model_structure_mm.ifc"; // or an .ifcZIP
    let raw = std::fs::read(path)?;
    // `.ifc` passes through; an `.ifcZIP` yields its one model entry.
    let bytes = unwrap_ifczip(&raw, IFCZIP_MAX_MODEL_BYTES)?;

    let request = ProcessingRequest::full_pass()
        .features(Features::default().model_structure(true));
    let mut sink = Structure::default();
    let result = process(&bytes, &request, &mut sink);
    let structure = sink.0.expect("Features::model_structure is on");

    // Metres throughout. `elevation` is the authored attribute, `placement_z`
    // the resolved placement, in the frame of `result.site_transform`.
    for storey in &structure.storeys {
        println!("{:?}: elevation {:?}, placement Z {:?}", storey.name, storey.elevation, storey.placement_z);
    }
#     assert_eq!(structure.storeys[1].elevation, Some(3.0));
#     assert_eq!(structure.storeys[1].placement_z, Some(4.5));

    // One row per element per layer, the rows `data_model::DataModel::materials` holds.
    for layer in structure.materials.iter().filter(|row| row.kind == "IfcMaterialLayerSet") {
        println!(
            "#{} {:?} layer {}: {} {:?} m",
            layer.element_id, layer.set_name, layer.layer_index, layer.material_name, layer.thickness
        );
    }
#     assert_eq!(structure.materials[0].thickness, Some(0.24));

    if let Some(georef) = &result.metadata.georeferencing {
        println!("{:?}: E {} N {}", georef.crs_name, georef.eastings, georef.northings);
    }
#     assert_eq!(result.metadata.georeferencing.as_ref().and_then(|g| g.crs_name.as_deref()), Some("EPSG:2056"));

    let symbolic = extract_symbolic_data_with_provenance_in_frame(&bytes, result.frame)?;
    for axis in &symbolic.data().grid_axes {
        println!("grid {} {:?}", axis.tag, axis.endpoints);
    }
#     assert_eq!(symbolic.data().grid_axes.len(), 2);
    Ok(())
}
```
