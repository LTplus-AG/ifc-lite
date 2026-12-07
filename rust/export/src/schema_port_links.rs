// SPDX-License-Identifier: MPL-2.0
//! IfcDistributionPort -> its element on an IFC4 -> IFC2X3 downgrade. Twin of
//! `packages/export/src/schema-converter-port-links.ts`.
//!
//! IFC4 attaches a port to its element with `IfcRelNests` (the element is the
//! RelatingObject, the ports the RelatedObjects) and keeps
//! `IfcRelConnectsPortToElement` only as a deprecated alternative. IFC2X3 has
//! no nesting for ports: `IfcPort.ContainedIn` is an inverse of
//! `IfcRelConnectsPortToElement.RelatingPort` with cardinality `[1:1]`, and
//! IFC2X3 `IfcRelNests.WR1` requires every related object to share `TYPEOF`
//! with the relating object. The downgrade adds one `IfcRelConnectsPortToElement`
//! per nested port (GlobalId derived from the trivia-stripped nesting GlobalId
//! and port), removes all port members from that `IfcRelNests` (preserving any
//! remaining IFC2X3-valid members and STEP trivia), and omits the `IfcRelNests`
//! when no members remain.
//!
//! A port is linked once: one the source already connects, or nests under
//! more than one element, keeps its first connection (the first nesting, by
//! record id, wins) and is still pruned from element-hosted `IfcRelNests`. The
//! element must be an `IfcElement` in IFC4 and keep an `IfcElement` type in
//! IFC2X3, the type `RelatedElement` takes there: a port nested under a type
//! object (no eligible `IfcElement` host) or a host the downgrade writes as an
//! `IFCPROXY` (`IfcSurfaceFeature`) gets no connection and its `IfcRelNests`
//! stays unchanged. A nesting that names an id the export withholds (a
//! `WITHHELD` type below) gets no connection, is not pruned, and still claims
//! its ports, as in the TypeScript twin. Reads the source, so only an unedited
//! full export arms it.
use crate::schema_structural_links::{becomes, slot_ref};
use crate::schema_structural_varying::record;
use std::collections::{BTreeMap, HashMap, HashSet};

const ENVELOPE: &str = "#0=IFCDIRECTION";

/// Split a STEP list slot into `(leading_trivia, raw_items, trailing_trivia)`.
fn split_related_list(token: &str) -> Option<(&str, Vec<String>, &str)> {
    let start = ifc_lite_core::parser::skip_step_trivia(token.as_bytes(), 0)?;
    if token.as_bytes().get(start) != Some(&b'(') {
        return None;
    }
    let wrapped = format!("{ENVELOPE}{token};");
    let frame = crate::step_record_frame::record_frame(&wrapped)?;
    let items = crate::step_slot::split_top_level_args(frame.args(&wrapped))?;
    Some((
        &token[..frame.head.open - ENVELOPE.len()],
        items,
        &token[frame.close - ENVELOPE.len() + 1..],
    ))
}

/// A nest record reduced to its id, relating slot and related-object slots.
type NamedNest = (u32, Option<u32>, Option<Vec<Option<u32>>>);

/// The unrooted IFC4 types an IFC2X3 export leaves out, as `WITHHOLDABLE_UNROOTED_TYPES` in `schema-untranslatable.ts`.
const WITHHELD: [&str; 6] = [
    "IFCSTRUCTURALLOADCONFIGURATION",
    "IFCMATERIALPROFILE",
    "IFCMATERIALPROFILESET",
    "IFCMATERIALPROFILESETUSAGE",
    "IFCMATERIALPROFILESETUSAGETAPERING",
    "IFCMATERIALPROFILEWITHOFFSETS",
];

#[derive(Default)]
pub(crate) struct PortLinks {
    /// Nesting record id -> the connection records (id, body) it adds.
    plan: HashMap<u32, Vec<(u32, String)>>,
    /// Nesting record id -> pruned `IFCRELNESTS(...)` body, or empty string to omit.
    rewrites: HashMap<u32, String>,
    pending: BTreeMap<u32, String>,
}

impl PortLinks {
    /// IFC4 -> IFC2X3: the connections for each nested port; ids from `allocate`.
    #[inline(never)]
    pub(crate) fn scan(
        content: &[u8],
        kept: &dyn Fn(u32, usize) -> bool,
        allocate: &mut dyn FnMut() -> Option<u32>,
    ) -> Self {
        let mut nests: Vec<(u32, Vec<String>)> = Vec::new();
        let mut taken: HashSet<u32> = HashSet::new();
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((id, ty, start, end)) = scanner.next_entity() {
            let nesting = ty.eq_ignore_ascii_case("IFCRELNESTS");
            if !(nesting || ty.eq_ignore_ascii_case("IFCRELCONNECTSPORTTOELEMENT"))
                || !kept(id, start)
            {
                continue;
            }
            let Some(args) = record(content, start, end) else {
                continue;
            };
            if args.len() != 6 {
                continue;
            }
            if nesting {
                nests.push((id, args));
            } else if let Some(port) = slot_ref(&args[4]) {
                taken.insert(port);
            }
        }
        let mut result = Self::default();
        if nests.is_empty() {
            return result;
        }
        nests.sort_by_key(|(id, _)| *id);
        let named: Vec<NamedNest> = nests
            .iter()
            .map(|(id, args)| {
                let items = split_related_list(&args[5])
                    .map(|(_, items, _)| items.iter().map(|i| slot_ref(i)).collect());
                (*id, slot_ref(&args[4]), items)
            })
            .collect();
        let wanted: HashSet<u32> = named
            .iter()
            .flat_map(|(_, element, items)| {
                element
                    .iter()
                    .copied()
                    .chain(items.iter().flatten().flatten().copied())
            })
            .collect();
        let mut types: HashMap<u32, String> = HashMap::new();
        let mut withheld: HashSet<u32> = HashSet::new();
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((id, ty, start, _)) = scanner.next_entity() {
            // A discarded record (a duplicate id the writer overwrites) neither is withheld nor types its id.
            if !kept(id, start) {
                continue;
            }
            if WITHHELD.iter().any(|w| ty.eq_ignore_ascii_case(w)) {
                withheld.insert(id);
            }
            if wanted.contains(&id) {
                types.insert(id, ty.to_ascii_uppercase());
            }
        }
        let is = |id: u32, parent: &str| {
            types
                .get(&id)
                .is_some_and(|t| ifc_lite_core::SchemaVersion::Ifc4.is_subtype_of(t, parent))
        };
        // The IFC2X3 type the host is written as must still be an `IfcElement`.
        let element_in_target = |id: u32| types.get(&id).is_some_and(|t| becomes(t, "IfcElement"));
        for ((id, args), (_, element, _)) in nests.iter().zip(&named) {
            let Some(element) = element.filter(|e| is(*e, "IfcElement") && element_in_target(*e))
            else {
                continue;
            };
            let Some((leading, raw_items, trailing)) = split_related_list(&args[5]) else {
                continue;
            };
            let names_withheld = !withheld.is_empty()
                && args.iter().any(|a| {
                    crate::step_text::ref_spans(a.as_bytes())
                        .any(|s| s.id.is_some_and(|i| withheld.contains(&i)))
                });
            let mut linked: Vec<u32> = Vec::new();
            let mut kept_items: Vec<String> = Vec::new();
            let mut removed = false;
            for item in raw_items {
                if let Some(port) = slot_ref(&item).filter(|p| is(*p, "IfcPort")) {
                    removed = true;
                    if taken.insert(port) && !names_withheld {
                        linked.push(port);
                    }
                } else {
                    kept_items.push(item);
                }
            }
            if !removed || names_withheld {
                continue;
            }
            // All of a nesting's connections or none: an exhausted id space never leaves it half linked.
            let Some(new_ids) = linked
                .iter()
                .map(|_| allocate())
                .collect::<Option<Vec<u32>>>()
            else {
                return result;
            };
            let seed = crate::step_slot::without_comments(&args[0]);
            for (port, new) in linked.into_iter().zip(new_ids) {
                let guid =
                    crate::merged::deterministic_global_id(&format!("ifc4-port-nest:{seed}:#{port}"));
                result.plan.entry(*id).or_default().push((
                    new,
                    format!(
                        "IFCRELCONNECTSPORTTOELEMENT('{guid}',{},$,$,#{port},#{element})",
                        args[1]
                    ),
                ));
            }
            let body = if kept_items.is_empty() {
                String::new()
            } else {
                format!(
                    "IFCRELNESTS({},{},{},{},{},{leading}({}){trailing})",
                    args[0],
                    args[1],
                    args[2],
                    args[3],
                    args[4],
                    kept_items.join(",")
                )
            };
            result.rewrites.insert(*id, body);
        }
        result
    }

    /// Queue the connections of nesting `id`, returning its pruned body (or empty string to omit).
    pub(crate) fn rewrite(&mut self, id: u32) -> Option<String> {
        for (new, body) in self.plan.remove(&id).unwrap_or_default() {
            self.pending.insert(new, format!("#{new}={body};"));
        }
        self.rewrites.remove(&id)
    }

    /// The connections written, to append after the source records.
    pub(crate) fn added(&mut self) -> Vec<String> {
        std::mem::take(&mut self.pending).into_values().collect()
    }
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
        export_step_with_diagnostics(
            source.as_bytes(),
            &StepOptions {
                schema: Some(schema.into()),
                ..StepOptions::default()
            },
        )
        .unwrap()
        .0
    }
    fn connections(out: &str) -> Vec<&str> {
        out.lines()
            .filter(|l| l.contains("=IFCRELCONNECTSPORTTOELEMENT("))
            .collect()
    }

    fn nestings(out: &str) -> Vec<&str> {
        out.lines()
            .filter(|l| l.contains("=IFCRELNESTS("))
            .collect()
    }

    #[test]
    fn connects_each_port_nested_under_an_element_on_a_downgrade() {
        let out = convert(IFC4, "IFC2X3");
        let rels = connections(&out);
        assert_eq!(rels.len(), 2, "{out}");
        assert!(rels[0].ends_with(",$,$,#3,#2);"), "{}", rels[0]);
        assert!(rels[1].ends_with(",$,$,#4,#2);"), "{}", rels[1]);
        assert_eq!(
            nestings(&out),
            vec!["#8=IFCRELNESTS('1ZvctVUKr0kugbFTf53O9L',$,'TypePorts',$,#7,(#6));"],
            "{out}"
        );
    }

    #[test]
    fn skips_a_connected_port_and_other_target_schemas() {
        let connected = IFC4.replace(
            "#8=",
            "#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',$,$,$,#3,#2);\n#8=",
        );
        assert_eq!(connections(&convert(&connected, "IFC2X3")).len(), 2);
        assert_eq!(connections(&convert(&connected, "IFC4X3")).len(), 1);
    }

    /// `planned` where the first record spelled `#id=` before `marker` is discarded, as the writer does for a duplicate id.
    fn planned_discarding(data: &str, id: u32, marker: &str) -> usize {
        let source = format!("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n{data}\nENDSEC;END-ISO-10303-21;");
        let cut = source.find(marker).unwrap();
        let mut next = 100;
        let mut links = super::PortLinks::scan(
            source.as_bytes(),
            &|i, start| !(i == id && start < cut),
            &mut || {
                next += 1;
                Some(next)
            },
        );
        (1..=20).for_each(|i| { links.rewrite(i); });
        links.added().len()
    }

    /// The connections `scan` plans for `data`, written as each nesting is. Called on the scan itself: a
    /// withheld-type record cannot be converted whole, so no full export reaches this path with one.
    fn planned(data: &str) -> usize {
        let source = format!("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n{data}\nENDSEC;END-ISO-10303-21;");
        let mut next = 100;
        let mut links = super::PortLinks::scan(source.as_bytes(), &|_, _| true, &mut || {
            next += 1;
            Some(next)
        });
        (1..=20).for_each(|id| { links.rewrite(id); });
        links.added().len()
    }

    /// Twin of the TypeScript behaviour: a nesting naming a withheld id (an
    /// `IfcStructuralLoadConfiguration`) gets no connection, and still claims its ports.
    #[test]
    fn skips_a_nesting_that_names_a_withheld_id() {
        let config = "#20=IFCSTRUCTURALLOADCONFIGURATION($,(),$);\n";
        assert_eq!(planned(&format!("{config}{IFC4}")), 2);
        // Withheld among the related objects: the ports it also names get nothing.
        assert_eq!(
            planned(&format!(
                "{config}{}",
                IFC4.replace("(#3,#4));", "(#3,#4,#20));")
            )),
            0
        );
        // Withheld as the host: not an element, so nothing either way.
        assert_eq!(
            planned(&format!(
                "{config}{}",
                IFC4.replace("$,#2,(#3,#4));", "$,#20,(#3,#4));")
            )),
            0
        );
        // The skipped nesting still claims its port, so a later one does not take it over (#3), as in TypeScript.
        let claimed = format!(
            "{config}{}\n#9=IFCRELNESTS('7ZvctVUKr0kugbFTf53O9L',$,$,$,#2,(#3));",
            IFC4.replace("(#3,#4));", "(#3,#4,#20));")
        );
        assert_eq!(planned(&claimed), 0);
    }

    /// A withheld-type record the writer discards (an earlier duplicate of a retained port's id) must not
    /// suppress the nesting that names the port.
    #[test]
    fn a_discarded_withheld_duplicate_does_not_suppress_the_nesting() {
        let data = format!("#3=IFCMATERIALPROFILE($,$,$,$,$,$);\n{IFC4}");
        assert_eq!(planned_discarding(&data, 3, "#3=IFCDISTRIBUTIONPORT"), 2);
        // Retained, the same record does suppress it.
        assert_eq!(planned(&data), 0);
    }

    /// #12559: a host the IFC2X3 output writes as an `IFCPROXY` is not an `IfcElement` there: no connection.
    #[test]
    fn skips_a_host_that_becomes_a_proxy() {
        let feature = IFC4.replace(
            "#2=IFCDUCTFITTING('1YvctVUKr0kugbFTf53O9L',$,'Fitting',$,$,$,$,$,.JUNCTION.);",
            "#2=IFCSURFACEFEATURE('1YvctVUKr0kugbFTf53O9L',$,'Feature',$,$,$,$,$,$);",
        );
        assert_eq!(planned(&feature), 0);
        // Control: a renamed host that stays an element (IfcDuctFitting -> IfcFlowFitting) still links.
        assert_eq!(planned(IFC4), 2);
    }

    /// An id space with room for one more id cannot link a nesting of two ports: it gets neither.
    #[test]
    fn an_exhausted_id_space_leaves_no_nesting_half_linked() {
        let source = format!("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n{IFC4}\nENDSEC;END-ISO-10303-21;");
        let mut spent = 0u32;
        let mut links = super::PortLinks::scan(source.as_bytes(), &|_, _| true, &mut || {
            spent += 1;
            (spent <= 1).then_some(100 + spent)
        });
        (1..=20).for_each(|id| { links.rewrite(id); });
        assert!(links.added().is_empty());
    }
}
