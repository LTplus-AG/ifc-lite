// SPDX-License-Identifier: MPL-2.0
//! Schema-to-schema entity type rename tables and alignment skip predicates.

fn map_2x3_to_4(t: &str) -> Option<&'static str> {
    Some(match t {
        "IFCELECTRICDISTRIBUTIONPOINT" => "IFCELECTRICDISTRIBUTIONBOARD",
        "IFCGASTERMINALTYPE" => "IFCBURNERTYPE",
        "IFCEQUIPMENTELEMENT" => "IFCBUILDINGELEMENTPROXY",
        "IFCRELCONNECTSSTRUCTURALELEMENT" => "IFCRELASSIGNSTOPRODUCT",
        _ => return None,
    })
}

fn map_4_to_2x3(t: &str) -> Option<&'static str> {
    Some(match t {
        "IFCBURNERTYPE" => "IFCGASTERMINALTYPE",
        "IFCCHIMNEY" | "IFCSHADINGDEVICE" | "IFCCIVILELEMENT" | "IFCGEOGRAPHICELEMENT"
        | "IFCBEARING" | "IFCCOURSE" | "IFCKERB" | "IFCBUILTELEMENT" => "IFCBUILDINGELEMENTPROXY",
        "IFCDEEPFOUNDATION" => "IFCFOOTING",
        "IFCPAVEMENT" => "IFCSLAB",
        "IFCFACILITY" | "IFCBRIDGE" | "IFCROAD" | "IFCRAILWAY" | "IFCMARINEFACILITY" => "IFCBUILDING",
        "IFCFACILITYPART" | "IFCFACILITYPARTCOMMON" | "IFCBRIDGEPART" | "IFCROADPART"
        | "IFCRAILWAYPART" | "IFCMARINEPART" => "IFCBUILDINGSTOREY",
        // IFC4 renamed the IFC2X3 door/window type objects. Left unmapped,
        // `should_skip_entity`-adjacent proxy fallback below treated them as
        // having no IFC2X3 representation and replaced every one with an
        // IFCPROXY carrying a freshly minted GlobalId (mirrors TS #3653).
        // `BY_NAME_ATTR_REMAP_TYPES` reconciles their attribute lists by
        // name since IFC4 inserted ElementType/PredefinedType mid-list.
        "IFCDOORTYPE" => "IFCDOORSTYLE",
        "IFCWINDOWTYPE" => "IFCWINDOWSTYLE",
        // #4206, door/window's bug class: unmapped, fell through to a proxy.
        "IFCSTRUCTURALLOADCASE" => "IFCSTRUCTURALLOADGROUP",
        "IFCSTRUCTURALCURVEACTION" => "IFCSTRUCTURALLINEARACTION",
        "IFCSTRUCTURALSURFACEACTION" => "IFCSTRUCTURALPLANARACTION",
        // #10763: IFC4 deleted these subtypes for the now-concrete supertype (`schema_attr_maps`).
        "IFCMATERIALPROPERTIES" => "IFCEXTENDEDMATERIALPROPERTIES",
        "IFCPROFILEPROPERTIES" => "IFCGENERALPROFILEPROPERTIES",
        _ => return None,
    })
}

fn map_4x3_to_4(t: &str) -> Option<&'static str> {
    Some(match t {
        "IFCFACILITY" | "IFCBRIDGE" | "IFCROAD" | "IFCRAILWAY" | "IFCMARINEFACILITY" => "IFCBUILDING",
        "IFCFACILITYPART" | "IFCFACILITYPARTCOMMON" | "IFCBRIDGEPART" | "IFCROADPART"
        | "IFCRAILWAYPART" | "IFCMARINEPART" => "IFCBUILDINGSTOREY",
        "IFCBUILTELEMENT" | "IFCEARTHWORKSCUT" | "IFCEARTHWORKSELEMENT" | "IFCEARTHWORKSFILL"
        | "IFCNAVIGATIONELEMENT" | "IFCMOORINGDEVICE" | "IFCRAIL" | "IFCREINFORCEDSOIL"
        | "IFCSIGN" | "IFCSIGNAL" | "IFCTRACKELEMENT" | "IFCKERB" | "IFCCOURSE" => {
            "IFCBUILDINGELEMENTPROXY"
        }
        "IFCCAISSONFOUNDATION" => "IFCFOOTING",
        "IFCPAVEMENT" => "IFCSLAB",
        "IFCCONVEYORSEGMENT" => "IFCFLOWSEGMENT",
        "IFCLIQUIDTERMINAL" => "IFCFLOWTERMINAL",
        "IFCMOBILETELECOMMUNICATIONSAPPLIANCE" => "IFCCOMMUNICATIONSAPPLIANCE",
        "IFCDISTRIBUTIONBOARD" => "IFCELECTRICDISTRIBUTIONBOARD",
        "IFCELECTRICFLOWTREATMENTDEVICE" => "IFCFLOWTREATMENTDEVICE",
        _ => return None,
    })
}

/// IFC4X3 alignment and positioning types replaced by [`crate::schema_unrepresented::product_proxy`]
/// in IFC2X3 or IFC4. A bare rename would keep the wrong slot count and put
/// the alignment enum in `ProxyType` (EXPORT-MERGE-8, #7683).
pub(crate) fn should_skip_entity(t: &str, to: &str) -> bool {
    if to == "IFC4X3" || to == "IFC5" {
        return false;
    }
    matches!(
        t,
        "IFCALIGNMENTCANT" | "IFCALIGNMENTHORIZONTAL" | "IFCALIGNMENTVERTICAL" | "IFCALIGNMENTSEGMENT"
            | "IFCALIGNMENT" | "IFCREFERENT" | "IFCLINEARELEMENT" | "IFCPOSITIONINGELEMENT"
            | "IFCLINEARPOSITIONINGELEMENT"
    )
}

/// The replacement for an uppercase type name when it changes between schemas.
pub(crate) fn rename_type(u: &str, from: &str, to: &str) -> Option<&'static str> {
    if to == "IFC2X3" {
        if let Some(target) = crate::schema_mep::ifc2x3_type(u) {
            return Some(target);
        }
    }
    match (from, to) {
        ("IFC2X3", "IFC4") => crate::schema_ifc4x3_upgrade::style_target(u)
            .or_else(|| map_2x3_to_4(u))
            .or_else(|| crate::schema_attr_maps::upgrade_type(u)),
        ("IFC2X3", "IFC4X3") => crate::schema_ifc4x3_upgrade::rename(u)
            .or_else(|| rename_type(u, "IFC2X3", "IFC4")),
        ("IFC4", "IFC4X3") => crate::schema_ifc4x3_upgrade::rename(u),
        ("IFC2X3", "IFC5") => map_2x3_to_4(u),
        ("IFC4", "IFC2X3") => map_4_to_2x3(u),
        ("IFC4X3", "IFC4") | ("IFC5", "IFC4") => map_4x3_to_4(u),
        ("IFC4X3", "IFC2X3") | ("IFC5", "IFC2X3") => match map_4x3_to_4(u) {
            Some(s1) => Some(map_4_to_2x3(s1).unwrap_or(s1)),
            None => map_4_to_2x3(u),
        },
        _ => None,
    }
}
