// SPDX-License-Identifier: MPL-2.0
//! Source prepasses shared by the plain and mutation-log STEP writers.

use crate::schema_enum::ConversionChecks;

impl ConversionChecks {
    /// Source-derived orientations, link types and varying actions are safe only
    /// for an unedited full export. `allocate` is the writer's express-id allocator.
    #[inline(never)]
    pub(crate) fn for_source(content: &[u8], from: &str, to: &str, opts: &crate::step_api::StepOptions, unchanged: bool, kept: &dyn Fn(u32, usize) -> bool, allocate: &mut dyn FnMut() -> Option<u32>) -> Self {
        let (from, to) = (crate::schema_convert::canon(from), crate::schema_convert::canon(to));
        // Read from the source's types alone, so it runs for every export (#10763).
        let mut checks = Self::new(crate::schema_material_referent::MaterialReferents::scan(content, from, to, !unchanged, kept));
        checks.relation_sets.divides = true;
        if !(unchanged && opts.included.is_none() && opts.attribute_mutations.is_empty() && opts.copy_on_write.is_empty()) {
            checks.structural.defer_varying = from == "IFC2X3" && to == "IFC4";
            return checks;
        }
        checks.documents = crate::schema_document_links::DocumentLinks::scan(content, from, to, kept);
        checks.structural.nesting = crate::schema_port_nesting::PortNesting::scan(content, from, to, kept);
        match (from, to) {
            ("IFC2X3", "IFC4") => {
                let data = ifc_lite_core::EntityScanner::new(content).position();
                checks.structural.varying = crate::schema_structural_varying::StructuralVarying::scan_ifc2x3(content, data, kept);
                checks.structural.carriers = crate::schema_structural_carriers::StructuralCarriers::scan_ifc2x3(content, data, kept);
                checks.structural.allocate(&mut *allocate);
                checks.structural.axes = crate::schema_structural_axes::StructuralAxes::scan(content, kept, false, allocate);
                checks.structural.values = crate::schema_structural_values::StructuralValues::scan(content, kept, false, allocate);
            }
            ("IFC4", "IFC2X3") => {
                checks.structural.links = crate::schema_structural_links::StructuralLinks::scan(content, kept);
                checks.structural.varying = crate::schema_structural_varying::StructuralVarying::scan_ifc4(content, kept);
                checks.structural.carriers = crate::schema_structural_carriers::StructuralCarriers::scan_ifc4(content, kept);
                checks.structural.ports = crate::schema_port_links::PortLinks::scan(content, kept, crate::schema_port_links::withheld_ref_ids(content, kept), allocate);
                checks.structural.axes = crate::schema_structural_axes::StructuralAxes::scan(content, kept, true, allocate);
                checks.structural.values = crate::schema_structural_values::StructuralValues::scan(content, kept, true, allocate);
            }
            _ => {}
        }
        checks.georef = crate::schema_georef_psets::GeorefPsets::scan(content, from, to, kept, &mut *allocate, opts.property_mutations.is_empty()); // #12564
        // #12611 before #12565, so shared 3D point lists omit once all consumers convert. Tessellation also waits for no property edit to write (#12565); one baked into `content` is no edit here.
        checks.indexed_curves = crate::schema_indexed_curves::IndexedCurves::scan(content, from, to, kept, &mut *allocate);
        checks.attribute_values_dropped += checks.indexed_curves.dropped_values();
        checks.tessellation = if opts.property_mutations.is_empty() {
            crate::schema_tessellation::Tessellation::scan(content, from, to, kept, allocate, checks.indexed_curves.list_claims())
        } else {
            Default::default()
        };
        checks.attribute_values_dropped += checks.tessellation.values_dropped();
        checks
    }
}
