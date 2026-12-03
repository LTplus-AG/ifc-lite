// SPDX-License-Identifier: MPL-2.0
//! IfcDistributionPort -> its element on an IFC4 -> IFC2X3 downgrade. Twin of
//! `packages/export/src/schema-converter-port-links.ts`.
//!
//! IFC4 attaches a port to its element with `IfcRelNests` (the element is the
//! RelatingObject, the ports the RelatedObjects) and keeps
//! `IfcRelConnectsPortToElement` only as a deprecated alternative. IFC2X3 has
//! no nesting for ports: `IfcPort.ContainedIn` is an inverse of
//! `IfcRelConnectsPortToElement.RelatingPort` with cardinality `[1:1]`, so a
//! port reached only by an `IfcRelNests` is invalid there. The downgrade keeps
//! the `IfcRelNests` record and adds one `IfcRelConnectsPortToElement` per
//! nested port, with a GlobalId derived from the nesting and the port.
//!
//! A port is linked once: one the source already connects, or nests under
//! more than one element, keeps what it has (the first nesting, by record id,
//! wins). The element must be an `IfcElement`, the type IFC2X3
//! `RelatedElement` takes. Reads the source, so only an unedited full export
//! arms it. Unlike the TypeScript twin, it does not skip a nesting that names
//! an id the export withholds.
use std::collections::{BTreeMap, HashMap, HashSet};
use crate::schema_structural_axes::list_items;
use crate::schema_structural_links::slot_ref;
use crate::schema_structural_varying::record;

#[derive(Default)]
pub(crate) struct PortLinks {
    /// Nesting record id -> the connection records (id, body) it adds.
    plan: HashMap<u32, Vec<(u32, String)>>,
    pending: BTreeMap<u32, String>,
}

impl PortLinks {
    /// IFC4 -> IFC2X3: the connections for each nested port; ids from `allocate`.
    #[inline(never)]
    pub(crate) fn scan(content: &[u8], kept: &dyn Fn(u32, usize) -> bool, allocate: &mut dyn FnMut() -> Option<u32>) -> Self {
        let mut nests: Vec<(u32, Vec<String>)> = Vec::new();
        let mut taken: HashSet<u32> = HashSet::new();
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((id, ty, start, end)) = scanner.next_entity() {
            let nesting = ty.eq_ignore_ascii_case("IFCRELNESTS");
            if !(nesting || ty.eq_ignore_ascii_case("IFCRELCONNECTSPORTTOELEMENT")) || !kept(id, start) { continue; }
            let Some(args) = record(content, start, end) else { continue };
            if args.len() != 6 { continue; }
            if nesting { nests.push((id, args)); } else if let Some(port) = slot_ref(&args[4]) { taken.insert(port); }
        }
        let mut result = Self::default();
        if nests.is_empty() { return result; }
        nests.sort_by_key(|(id, _)| *id);
        let named: Vec<(u32, Option<u32>, Option<Vec<Option<u32>>>)> = nests.iter().map(|(id, args)| {
            let items = list_items(&args[5]).map(|items| items.iter().map(|i| slot_ref(i)).collect());
            (*id, slot_ref(&args[4]), items)
        }).collect();
        let wanted: HashSet<u32> = named.iter().flat_map(|(_, element, items)| element.iter().copied().chain(items.iter().flatten().flatten().copied())).collect();
        let mut types: HashMap<u32, String> = HashMap::new();
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((id, ty, start, _)) = scanner.next_entity() {
            if wanted.contains(&id) && kept(id, start) { types.insert(id, ty.to_ascii_uppercase()); }
        }
        let is = |id: u32, parent: &str| types.get(&id).is_some_and(|t| ifc_lite_core::SchemaVersion::Ifc4.is_subtype_of(t, parent));
        for ((id, args), (_, element, items)) in nests.iter().zip(&named) {
            let Some(element) = element.filter(|e| is(*e, "IfcElement")) else { continue };
            let Some(items) = items else { continue };
            for port in items.iter().flatten().copied() {
                if taken.contains(&port) || !is(port, "IfcPort") { continue; }
                let Some(new) = allocate() else { return result };
                taken.insert(port);
                let guid = crate::merged::deterministic_global_id(&format!("ifc4-port-nest:{}:#{port}", args[0].trim()));
                result.plan.entry(*id).or_default().push((new, format!("IFCRELCONNECTSPORTTOELEMENT('{guid}',{},$,$,#{port},#{element})", args[1])));
            }
        }
        result
    }

    /// Queue the connections of nesting `id`, as that record is written.
    pub(crate) fn write(&mut self, id: u32) {
        for (new, body) in self.plan.remove(&id).unwrap_or_default() { self.pending.insert(new, format!("#{new}={body};")); }
    }

    /// The connections written, to append after the source records.
    pub(crate) fn added(&mut self) -> Vec<String> { std::mem::take(&mut self.pending).into_values().collect() }
}

#[cfg(test)]
mod tests {
    use crate::step::{export_step_with_diagnostics, StepOptions};

    const IFC4: &str = "#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);
#2=IFCDUCTFITTING('1YvctVUKr0kugbFTf53O9L',$,'Fitting',$,$,$,$,$,.JUNCTION.);
#3=IFCDISTRIBUTIONPORT('2YvctVUKr0kugbFTf53O9L',$,'In',$,$,$,.SINK.,$,$);
#4=IFCDISTRIBUTIONPORT('3YvctVUKr0kugbFTf53O9L',$,'Out',$,$,$,.SOURCE.,$,$);
#5=IFCRELNESTS('0ZvctVUKr0kugbFTf53O9L',$,'NestedPorts',$,#2,(#3,#4));
#6=IFCDISTRIBUTIONPORT('4YvctVUKr0kugbFTf53O9L',$,'Other',$,$,$,.SINK.,$,$);
#7=IFCDUCTFITTINGTYPE('5YvctVUKr0kugbFTf53O9L',$,'T',$,$,$,$,$,$,.JUNCTION.);
#8=IFCRELNESTS('1ZvctVUKr0kugbFTf53O9L',$,'TypePorts',$,#7,(#6));";

    fn convert(data: &str, schema: &str) -> String {
        let source = format!("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n{data}\nENDSEC;END-ISO-10303-21;");
        export_step_with_diagnostics(source.as_bytes(), &StepOptions { schema: Some(schema.into()), ..StepOptions::default() }).unwrap().0
    }
    fn connections(out: &str) -> Vec<&str> { out.lines().filter(|l| l.contains("=IFCRELCONNECTSPORTTOELEMENT(")).collect() }

    #[test]
    fn connects_each_port_nested_under_an_element_on_a_downgrade() {
        let out = convert(IFC4, "IFC2X3");
        let rels = connections(&out);
        assert_eq!(rels.len(), 2, "{out}");
        assert!(rels[0].ends_with(",$,$,#3,#2);"), "{}", rels[0]);
        assert!(rels[1].ends_with(",$,$,#4,#2);"), "{}", rels[1]);
        assert!(out.contains("IFCRELNESTS("), "{out}");
    }

    #[test]
    fn skips_a_connected_port_and_other_target_schemas() {
        let connected = IFC4.replace("#8=", "#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',$,$,$,#3,#2);\n#8=");
        assert_eq!(connections(&convert(&connected, "IFC2X3")).len(), 2);
        assert_eq!(connections(&convert(&connected, "IFC4X3")).len(), 1);
    }
}
