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
//! A port is linked once: one the source already connects with a surviving
//! `IfcRelConnectsPortToElement`, or nests under more than one eligible
//! element, keeps its first connection (the first eligible nesting, by record
//! id, wins) and is still pruned from element-hosted `IfcRelNests`. Source
//! connections and nestings that name an id the export withholds do not
//! reserve ports, so the first eligible surviving nesting
//! can still create the connection. The element must be an `IfcElement` in
//! IFC4 and keep an `IfcElement` type in IFC2X3, the type `RelatedElement`
//! takes there: a port nested under a type object (no eligible `IfcElement`
//! host) or a host the downgrade writes as an `IFCPROXY` (`IfcSurfaceFeature`)
//! gets no connection and its `IfcRelNests` stays unchanged. Reads the source,
//! so only an unedited full export arms it.
use crate::schema_structural_links::{becomes, slot_ref};
use crate::schema_structural_varying::record;
use ifc_lite_core::slot::{IfcRelConnectsPortToElement, IfcRelNests};
use std::collections::{BTreeMap, HashMap, HashSet};

const ENVELOPE: &str = "#0=IFCDIRECTION";
pub(crate) const METADATA_LOST: &str = "IfcRelNests OwnerHistory, Name or Description is omitted because no replacement IfcRelConnectsPortToElement is written";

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

fn is_port_relationship(ty: &str) -> bool {
    ty.eq_ignore_ascii_case("IFCRELNESTS")
        || ty.eq_ignore_ascii_case("IFCRELCONNECTSPORTTOELEMENT")
}

/// The IFC4-only resource families the TS exporter can withhold (#4206, #5115).
/// Rust can omit one here when every referrer is a port relationship we can
/// proxy. Other referrers keep their existing conversion and refusal rules.
pub(crate) fn withheld_ref_ids(content: &[u8], kept: &dyn Fn(u32, usize) -> bool) -> HashSet<u32> {
    const TYPES: [&str; 6] = [
        "IFCSTRUCTURALLOADCONFIGURATION",
        "IFCMATERIALPROFILE",
        "IFCMATERIALPROFILESET",
        "IFCMATERIALPROFILESETUSAGE",
        "IFCMATERIALPROFILESETUSAGETAPERING",
        "IFCMATERIALPROFILEWITHOFFSETS",
    ];
    let mut candidates = HashSet::new();
    let mut scanner = ifc_lite_core::EntityScanner::new(content);
    while let Some((id, ty, start, _)) = scanner.next_entity() {
        if TYPES.iter().any(|kind| ty.eq_ignore_ascii_case(kind)) && kept(id, start) {
            candidates.insert(id);
        }
    }
    let mut referenced_by_ports = HashSet::new();
    if !candidates.is_empty() {
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((id, ty, start, end)) = scanner.next_entity() {
            if !kept(id, start) { continue; }
            let can_proxy = is_port_relationship(ty) && record(content, start, end).is_some_and(|args| args.len() == 6);
            for referenced in crate::step_text::ref_spans(&content[start..end]).filter_map(|span| span.id) {
                if referenced == id { continue; }
                if can_proxy {
                    if candidates.contains(&referenced) { referenced_by_ports.insert(referenced); }
                } else {
                    candidates.remove(&referenced);
                }
            }
        }
    }
    referenced_by_ports.retain(|id| candidates.contains(id));
    referenced_by_ports
}

/// Whether any slot in `args` references an id in `withheld`.
fn has_withheld(withheld: &HashSet<u32>, args: &[String]) -> bool {
    !withheld.is_empty()
        && args.iter().any(|a| {
            crate::step_text::ref_spans(a.as_bytes())
                .any(|s| s.id.is_some_and(|i| withheld.contains(&i)))
        })
}

/// A nest record reduced to its id, relating slot and related-object slots.
type NamedNest = (u32, Option<u32>, Option<Vec<Option<u32>>>);

struct NestPlan {
    element: u32,
    ports: HashSet<u32>,
    /// Port and allocated id for each replacement connection.
    links: Vec<(u32, u32)>,
}

#[derive(Default)]
pub(crate) struct PortLinks {
    withheld: HashSet<u32>,
    plans: HashMap<u32, NestPlan>,
    pending: BTreeMap<u32, String>,
}

impl PortLinks {
    /// IFC4 -> IFC2X3: the connections for each nested port; ids from `allocate`.
    #[inline(never)]
    pub(crate) fn scan(
        content: &[u8],
        kept: &dyn Fn(u32, usize) -> bool,
        withheld: HashSet<u32>,
        allocate: &mut dyn FnMut() -> Option<u32>,
    ) -> Self {
        let mut nests: Vec<(u32, Vec<String>)> = Vec::new();
        let mut connections: Vec<Vec<String>> = Vec::new();
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((id, ty, start, end)) = scanner.next_entity() {
            let nesting = ty.eq_ignore_ascii_case("IFCRELNESTS");
            if !is_port_relationship(ty)
                || !kept(id, start)
            {
                continue;
            }
            let Some(args) = record(content, start, end) else {
                continue;
            };
            if args.len() != 6 || has_withheld(&withheld, &args) {
                continue;
            }
            if nesting {
                nests.push((id, args));
            } else {
                connections.push(args);
            }
        }
        let mut result = Self { withheld, ..Self::default() };
        if nests.is_empty() {
            return result;
        }
        nests.sort_by_key(|(id, _)| *id);
        let named: Vec<NamedNest> = nests
            .iter()
            .map(|(id, args)| {
                let items = split_related_list(&args[IfcRelNests::RELATED_OBJECTS.index()])
                    .map(|(_, items, _)| items.iter().map(|i| slot_ref(i)).collect());
                (*id, slot_ref(&args[IfcRelNests::RELATING_OBJECT.index()]), items)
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
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((id, ty, start, _)) = scanner.next_entity() {
            if wanted.contains(&id) && kept(id, start) {
                types.insert(id, ty.to_ascii_uppercase());
            }
        }
        let mut taken: HashSet<u32> = HashSet::new();
        for args in &connections {
            if let Some(port) = slot_ref(&args[IfcRelConnectsPortToElement::RELATING_PORT.index()]) {
                taken.insert(port);
            }
        }
        let is = |id: u32, parent: &str| {
            types
                .get(&id)
                .is_some_and(|t| ifc_lite_core::SchemaVersion::Ifc4.is_subtype_of(t, parent))
        };
        // The IFC2X3 type the host is written as must still be an `IfcElement`.
        let element_in_target = |id: u32| types.get(&id).is_some_and(|t| becomes(t, "IfcElement"));
        for (id, element, members) in &named {
            let Some(element) = element.filter(|e| is(*e, "IfcElement") && element_in_target(*e))
            else {
                continue;
            };
            let Some(members) = members else {
                continue;
            };
            let mut ports = HashSet::new();
            let mut linked = Vec::new();
            for port in members.iter().flatten().copied().filter(|p| is(*p, "IfcPort")) {
                if ports.insert(port) && !taken.contains(&port) {
                    linked.push(port);
                }
            }
            if ports.is_empty() {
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
            taken.extend(linked.iter().copied());
            let links = linked.into_iter().zip(new_ids).collect();
            result.plans.insert(*id, NestPlan { element, ports, links });
        }
        result
    }

    pub(crate) fn drops(&self, id: u32) -> bool { self.withheld.contains(&id) }

    pub(crate) fn proxies(&self, entity: &str, args: &[String]) -> bool {
        !self.withheld.is_empty() && is_port_relationship(entity) && has_withheld(&self.withheld, args)
    }

    /// Queue the connections of nesting `id`, returning its pruned body (or empty string to omit).
    pub(crate) fn rewrite(&mut self, id: u32, args: &[String]) -> Option<(String, bool)> {
        let [global_id, owner, name, description, host, members] = args else { return None };
        let NestPlan { element, ports, links } = self.plans.remove(&id)?;
        if slot_ref(host) != Some(element) {
            return None;
        }
        let (leading, mut kept, trailing) = split_related_list(members)?;
        // Honor the writer's filtered argument list when rebuilding the nesting and adding links.
        let mut surviving_ports = HashSet::new();
        kept.retain(|item| match slot_ref(item).filter(|member| ports.contains(member)) {
            Some(port) => { surviving_ports.insert(port); false }
            None => true,
        });
        if surviving_ports.is_empty() {
            return None;
        }
        let seed = crate::step_slot::without_comments(global_id);
        let mut linked = false;
        for (port, new) in links.into_iter().filter(|(port, _)| surviving_ports.contains(port)) {
            let guid = crate::merged::deterministic_global_id(&format!("ifc4-port-nest:{seed}:#{port}"));
            self.pending.insert(new, format!(
                "#{new}=IFCRELCONNECTSPORTTOELEMENT('{guid}',{owner},{name},{description},#{port},#{element});"
            ));
            linked = true;
        }
        let body = if kept.is_empty() { String::new() } else {
            format!("IFCRELNESTS({global_id},{owner},{name},{description},{host},{leading}({}){trailing})", kept.join(","))
        };
        let metadata_lost = body.is_empty() && !linked
            && [owner, name, description].iter().any(|value| crate::schema_convert::holds_value(value));
        Some((body, metadata_lost))
    }

    /// The connections written, to append after the source records.
    pub(crate) fn added(&mut self) -> Vec<String> {
        std::mem::take(&mut self.pending).into_values().collect()
    }
}

#[cfg(test)]
#[path = "schema_port_links_tests.rs"]
mod tests;
