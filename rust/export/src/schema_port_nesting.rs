// SPDX-License-Identifier: MPL-2.0
//! IfcRelConnectsPortToElement on an IFC2X3 -> IFC4 / IFC4X3 upgrade (#12560).
//! Twin of `packages/export/src/schema-converter-port-nesting.ts`.
//!
//! IFC2X3 attaches a port to any `IfcElement` with `IfcRelConnectsPortToElement`.
//! IFC4 types `RelatedElement` as `IfcDistributionElement` and holds the same
//! link as an `IfcRelNests` (the element is the RelatingObject, the ports the
//! RelatedObjects). A connection whose element is not an
//! `IfcDistributionElement` (an `IfcBuildingElementProxy`, say) is invalid in
//! IFC4, so the upgrade writes it as nesting: per such element, the lowest-id
//! connection becomes one `IfcRelNests` listing every port connected to the
//! element (in ascending connection-id order), and its other connections are
//! left out. The nesting keeps that connection's OwnerHistory, Name and
//! Description and takes a GlobalId derived from the connection's; a later
//! connection whose OwnerHistory, Name or Description differ is reported as a
//! loss. A connection to an
//! `IfcDistributionElement` stays as it is.
//!
//! A port connected more than once keeps its first connection (lowest id),
//! whatever that connection's element is: its later connections are left out.
//! Reads the source, so only an unedited full export arms it.
use crate::schema_structural_links::slot_ref;
use crate::schema_structural_varying::record;
use std::collections::{BTreeMap, HashMap, HashSet};

/// Reported once per absorbed connection whose OwnerHistory, Name or Description the nesting does not carry. Twin of `PORT_NESTING_METADATA_LOST`.
pub(crate) const METADATA_LOST: &str = "IfcRelConnectsPortToElement OwnerHistory, Name or Description differing from the element's first connection is not carried by its IfcRelNests";

/// One element's lead connection id, its argument strings, its ports in
/// order, the ids of the connections it absorbs and how many of them differ in metadata.
struct ConnectionGroup {
    lead_id: u32,
    lead: Vec<String>,
    ports: Vec<u32>,
    ids: Vec<u32>,
    lost: usize,
}

#[derive(Default)]
pub(crate) struct PortNesting {
    /// Lead connection id -> the nesting body it is written as and how many absorbed connections lose metadata.
    nests: HashMap<u32, (String, usize)>,
    /// Connection ids the nesting of their element absorbs.
    consumed: HashSet<u32>,
}

impl PortNesting {
    /// IFC2X3 -> IFC4 / IFC4X3: the nestings, or nothing for any other pair.
    #[inline(never)]
    pub(crate) fn scan(
        content: &[u8],
        from: &str,
        to: &str,
        kept: &dyn Fn(u32, usize) -> bool,
    ) -> Self {
        let mut result = Self::default();
        if !(from == "IFC2X3" && (to == "IFC4" || to == "IFC4X3")) {
            return result;
        }
        let mut connections: Vec<(u32, Vec<String>, u32, u32)> = Vec::new();
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((id, ty, start, end)) = scanner.next_entity() {
            if !ty.eq_ignore_ascii_case("IFCRELCONNECTSPORTTOELEMENT") || !kept(id, start) {
                continue;
            }
            let Some(args) = record(content, start, end) else {
                continue;
            };
            if args.len() != 6 {
                continue;
            }
            if let (Some(port), Some(element)) = (slot_ref(&args[4]), slot_ref(&args[5])) {
                connections.push((id, args, port, element));
            }
        }
        if connections.is_empty() {
            return result;
        }
        connections.sort_by_key(|(id, ..)| *id);
        let wanted: HashSet<u32> = connections
            .iter()
            .flat_map(|(_, _, port, element)| [*port, *element])
            .collect();
        let mut types: HashMap<u32, String> = HashMap::new();
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((id, ty, start, _)) = scanner.next_entity() {
            if wanted.contains(&id) && kept(id, start) {
                types.insert(id, ty.to_ascii_uppercase());
            }
        }
        let is = |id: u32, parent: &str| {
            types
                .get(&id)
                .is_some_and(|t| ifc_lite_core::SchemaVersion::Ifc2x3.is_subtype_of(t, parent))
        };
        let mut taken: HashSet<u32> = HashSet::new();
        // Element id -> lead connection (id, args), ports in order, connection ids; ordered by element for a stable write.
        let mut groups: BTreeMap<u32, ConnectionGroup> = BTreeMap::new();
        for (id, args, port, element) in connections {
            // An element of unknown type or a non-port is left alone and claims nothing.
            if !is(element, "IfcElement") || !is(port, "IfcPort") {
                continue;
            }
            // A port has one host: a later connection of a claimed port is dropped, whatever its element is.
            if !taken.insert(port) {
                result.consumed.insert(id);
                continue;
            }
            // A distribution element's connection stays as it is, but it still claims its port.
            if is(element, "IfcDistributionElement") {
                continue;
            }
            match groups.get_mut(&element) {
                Some(group) => {
                    group.ports.push(port);
                    group.ids.push(id);
                    if (1..=3).any(|slot| args[slot].trim() != group.lead[slot].trim()) {
                        group.lost += 1;
                    }
                }
                None => {
                    let group = ConnectionGroup {
                        lead_id: id,
                        lead: args,
                        ports: vec![port],
                        ids: vec![id],
                        lost: 0,
                    };
                    groups.insert(element, group);
                }
            }
        }
        for (
            element,
            ConnectionGroup {
                lead_id,
                lead,
                ports,
                ids,
                lost,
            },
        ) in groups
        {
            let guid = crate::merged::deterministic_global_id(&format!(
                "ifc2x3-port-nest:{}",
                lead[0].trim()
            ));
            let listed: Vec<String> = ports.iter().map(|p| format!("#{p}")).collect();
            let body = format!(
                "IFCRELNESTS('{guid}',{},{},{},#{element},({}))",
                lead[1],
                lead[2],
                lead[3],
                listed.join(",")
            );
            result.nests.insert(lead_id, (body, lost));
            result.consumed.extend(ids.into_iter().skip(1));
        }
        result
    }

    /// The nesting a lead connection is written as, and how many absorbed connections it loses metadata of.
    pub(crate) fn rewrite(&self, id: u32, entity: &str) -> Option<(String, usize)> {
        if entity != "IFCRELCONNECTSPORTTOELEMENT" {
            return None;
        }
        self.nests.get(&id).cloned()
    }

    /// Whether the record is a connection a nesting absorbs.
    pub(crate) fn drops(&self, id: u32) -> bool {
        self.consumed.contains(&id)
    }
}
