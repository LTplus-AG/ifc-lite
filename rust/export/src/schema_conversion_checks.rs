// SPDX-License-Identifier: MPL-2.0

use crate::schema_enum::EnumReconciliation;
use crate::schema_ifc4_slots::Ifc4SlotCheck;

/// The per-export checks `convert_step_line` reports into: the IFC4
/// required-slot count (#5307) and enum reconciliation (#5365); plus the
/// per-type conversion plans and the values a conversion had no target slot
/// for (#7683).
///
/// Built only by [`ConversionChecks::new`], which takes the export's material
/// referents (#10763), so no converter holds checks that cannot resolve them.
#[cfg_attr(test, derive(Default))]
pub(crate) struct ConversionChecks {
    pub(crate) structural: crate::schema_structural_diagnostics::StructuralDiagnostics,
    pub(crate) ifc4_slots: Ifc4SlotCheck,
    pub(crate) enums: EnumReconciliation,
    /// The IfcDocumentInformation <-> IfcDocumentReference link (#10846).
    pub(crate) documents: crate::schema_document_links::DocumentLinks,
    /// Values a target slot's type cannot hold (#10847).
    pub(crate) forms: crate::schema_value_forms::ValueForms,
    /// The IfcMaterial a downgraded IfcMaterialProperties names (#10763).
    pub(crate) materials: crate::schema_material_referent::MaterialReferents,
    /// Indexed poly curves written as polylines for IFC2X3 (#12611).
    pub(crate) indexed_curves: crate::schema_indexed_curves::IndexedCurves,
    /// The IfcRelSpaceBoundary records an IFC2X3 upgrade leaves out for want of their element.
    pub(crate) boundaries: crate::schema_space_boundary::SpaceBoundaryElements,
    /// Tessellated face sets written as faceted breps or surface models for IFC2X3 (#12565).
    pub(crate) tessellation: crate::schema_tessellation::Tessellation,
    pub(crate) typed_properties: crate::schema_typed_properties::TypedPropertyUpgrade,
    /// `convert_record`'s per-type decisions, resolved once per distinct type.
    pub(crate) plans: crate::schema_plan::PlanCache,
    pub(crate) merged: bool,
    /// Non-`$` source values the converted record has no slot for (#7683): a trimmed tail, an alignment proxy's attributes past IfcProduct's, by-name remap sources with no same-named target attribute, and tessellation's Normals and TagLists (#12565).
    pub(crate) attribute_values_dropped: usize,
    upgrade_omissions: Vec<String>,
}

// One implementation of the deferred conversion pass for plain and mutation-log writers.
type DeferredHeader<'a> = dyn FnMut(&mut dyn std::io::Write, usize, &std::collections::HashSet<u32>) -> std::io::Result<()> + 'a;

impl ConversionChecks {
    /// The checks for one export, with the material records it writes.
    pub(crate) fn new(materials: crate::schema_material_referent::MaterialReferents) -> Self {
        Self {
            structural: Default::default(),
            ifc4_slots: Default::default(),
            enums: Default::default(),
            documents: Default::default(),
            forms: Default::default(),
            materials,
            boundaries: Default::default(),
            tessellation: Default::default(),
            upgrade_omissions: Vec::new(),
            typed_properties: Default::default(),
            plans: Default::default(),
            indexed_curves: Default::default(),
            merged: false,
            attribute_values_dropped: 0,
        }
    }

    /// Source-derived orientations, link types and varying actions are safe only
    /// for an unedited full export. `allocate` is the writer's express-id allocator.
    #[inline(never)]
    pub(crate) fn for_source(content: &[u8], from: &str, to: &str, opts: &crate::step_api::StepOptions, unchanged: bool, kept: &dyn Fn(u32, usize) -> bool, allocate: &mut dyn FnMut() -> Option<u32>) -> Self {
        let (from, to) = (crate::schema_convert::canon(from), crate::schema_convert::canon(to));
        // Read from the source's types alone, so it runs for every export (#10763).
        let mut checks = Self::new(crate::schema_material_referent::MaterialReferents::scan(content, from, to, !unchanged, kept));
        if !(unchanged && opts.included.is_none() && opts.attribute_mutations.is_empty() && opts.copy_on_write.is_empty()) {
            checks.structural.defer_varying = from == "IFC2X3" && to == "IFC4";
            return checks;
        }
        // #12611 before #12565, so shared 3D point lists omit once all consumers convert. Tessellation also waits for no property edit to write (#12565); one baked into `content` is no edit here.
        checks.indexed_curves = crate::schema_indexed_curves::IndexedCurves::scan(content, from, to, kept, &mut *allocate);
        checks.attribute_values_dropped += checks.indexed_curves.dropped_values();
        checks.tessellation = if opts.property_mutations.is_empty() { crate::schema_tessellation::Tessellation::scan(content, from, to, kept, &mut *allocate, checks.indexed_curves.list_claims()) } else { Default::default() };
        checks.attribute_values_dropped += checks.tessellation.values_dropped();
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
                checks.structural.axes = crate::schema_structural_axes::StructuralAxes::scan(content, kept, true, allocate);
                checks.structural.values = crate::schema_structural_values::StructuralValues::scan(content, kept, true, allocate);
            }
            _ => {}
        }
        checks
    }

    /// Whether the writer leaves out this source record: a conversion consumed it.
    pub(crate) fn drops(&self, id: u32) -> bool {
        self.structural.varying.drops(id) || self.structural.axes.carriers.drops(id) || self.structural.nesting.drops(id) || self.structural.values.drops(id)
    }

    /// Append the records a conversion created, then finish `body`; the change in record count.
    pub(crate) fn finish(
        &mut self,
        body: crate::schema_ifc2x3_body::Body<'_>,
        slots: Option<&mut crate::schema_ifc2x3_slots::Ifc2x3SlotFill>,
        ids: crate::step_ids::IdAllocator,
    ) -> std::io::Result<isize> {
        self.finish_with_header(body, slots, ids, &mut |_, _, _| Ok(())).map(|(delta, _)| delta)
    }

    /// Return the DATA record delta and the number of records minted by the deferred passes.
    pub(crate) fn finish_with_header(
        &mut self,
        mut body: crate::schema_ifc2x3_body::Body<'_>,
        mut slots: Option<&mut crate::schema_ifc2x3_slots::Ifc2x3SlotFill>,
        ids: crate::step_ids::IdAllocator,
        header: &mut DeferredHeader<'_>,
    ) -> std::io::Result<(isize, usize)> {
        use std::io::Write as _;
        let mut added = self.structural.added();
        added.extend(self.tessellation.added());
        added.extend(self.structural.values.added());
        added.extend(self.indexed_curves.added());
        added.extend(self.structural.axes.added());
        let count = added.len() as isize;
        for record in added {
            let record = match slots.as_deref_mut() {
                Some(slots) => slots.apply(record),
                None => record,
            };
            writeln!(body, "{record}")?;
        }
        // Varying actions mint ids above the final DATA ids, including typed properties.
        let typed_added = if self.typed_properties.defers() { body.rewrite_held(|text| self.finish_typed_properties(text, || ids)) } else { 0 };
        // Nothing deferred leaves the held section in chunks (#9209 memory fix).
        // Names every pass the `deferred` closure below runs.
        let defers = self.structural.defers_varying() || self.forms.defers_temporal_values();
        let varying_ids = std::cell::RefCell::new(Vec::new());
        let surviving_deferred = std::cell::Cell::new(typed_added);
        let deferred: &mut crate::schema_ifc2x3_body::DeferredBody<'_> = &mut |text| {
            let varying = self.structural.finish_effective_varying(text, &mut self.attribute_values_dropped)?
                .map(|(text, ids)| { varying_ids.replace(ids); text });
            let added = varying_ids.borrow().len() as isize;
            let source = varying.as_deref().unwrap_or(text);
            Ok(match self.forms.finish_temporal_values(source, &mut self.attribute_values_dropped, &mut |ty| self.plans.forget_verbatim(ty)) {
                Some((body, delta)) => Some((body, added + delta)),
                None => varying.map(|body| (body, added)),
            })
        };
        let body_delta = body.finish_with_header(defers.then_some(deferred), &mut |out, omitted| {
            let varying = varying_ids.borrow().iter().filter(|id| !omitted.contains(id)).count();
            // Typed properties reserve a contiguous range starting at the supplied allocator.
            let typed_removed = ids.peek().map_or(0, |first| omitted.iter()
                .filter(|id| id.checked_sub(first).is_some_and(|offset| (offset as usize) < typed_added)).count());
            surviving_deferred.set(typed_added - typed_removed + varying);
            header(out, varying, omitted)
        }, &mut self.upgrade_omissions)?;
        Ok((count + typed_added as isize + body_delta, surviving_deferred.get()))
    }

    pub(crate) fn finish_typed_properties(&mut self, text: &[u8], ids: impl FnOnce() -> crate::step_ids::IdAllocator) -> Option<(Vec<u8>, usize)> {
        self.typed_properties.finish(text, ids, &mut self.ifc4_slots, &mut self.attribute_values_dropped, &mut self.structural)
    }

    /// Rewrite the DATA section of `text`, a whole file whose records start at `data`.
    pub(crate) fn finish_temporal_values(&mut self, text: &mut String, data: usize) -> isize {
        if let Some((rewritten, delta)) = self.forms.finish_temporal_values(&text[data..], &mut self.attribute_values_dropped, &mut |ty| self.plans.forget_verbatim(ty)) {
            crate::step_text::put_data_section(text, data, rewritten);
            delta
        } else {
            0
        }
    }

    /// Both checks' warnings, IFC4 slots first.
    pub(crate) fn warnings(&self) -> Vec<String> {
        let mut out = self.ifc4_slots.warnings();
        out.extend(self.enums.warnings());
        out.extend(self.tessellation.warnings());
        out.extend(self.documents.warnings());
        out.extend(self.forms.warnings());
        out.extend(self.materials.warnings());
        out.extend(self.boundaries.warnings());
        out.extend(self.structural.warnings());
        out.extend(self.indexed_curves.warnings());
        out.extend(self.plans.warnings());
        out.extend(self.upgrade_omissions.iter().cloned());
        out.extend(self.typed_properties.warning());
        out
    }
}
