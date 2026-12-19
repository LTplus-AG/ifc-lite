// SPDX-License-Identifier: MPL-2.0
//! M4 gates each capped band and its sum against independent IFC integrals.
use super::clips::tolerance;
pub(super) fn check(product: &super::ShapeOnlyProduct, sources: &super::SourceContext<'_>,
    tolerances: &serde_json::Value) -> Vec<super::OracleResult> {
    if !product.parts.iter().any(|p|p.layer.is_some()) {return Vec::new();}
    let expected=match ifc_lite_retained_native::oracle::layers::explain_in(sources.model.bundle,sources.clips,sources.analytic,product.product_id) {
        Ok(expected)=>expected,
        Err(reason)=>return vec![super::OracleResult{family:"layerSourceAvailable",value:1.,limit:0.,pass:false,gated:true,reason:Some(reason.into()),..Default::default()}],
    };
    let key=if expected.curved {"curved"} else {"linear"};
    let mut results=Vec::new(); let mut sum=0.;
    for part in &product.parts {
        let volume=part.capped_volume_m3.unwrap_or(f64::INFINITY);
        sum+=volume;
        let expected=part.layer.and_then(|l|expected.volumes.get(usize::from(l.index))).copied().unwrap_or(f64::NAN);
        let value=super::super::metrics::relative(volume,expected);
        let limit=tolerance(tolerances,"layerBandVolumeRelative",key);
        results.push(super::OracleResult{family:"layerBandVolumeRelative",value,limit,pass:value<=limit,gated:true,..Default::default()});
    }
    let value=super::super::metrics::relative(sum,expected.opened_volume);
    let limit=tolerance(tolerances,"layerBandSumRelative",key);
    results.push(super::OracleResult{family:"layerBandSumRelative",value,limit,pass:value<=limit,gated:true,..Default::default()});
    results.push(weld(product.max_snap_metres,tolerances,key));
    results
}
/// The cap weld gate. A snap is a distance: a negative or non-finite one is a broken
/// measurement, never one within the limit.
pub(crate) fn weld(snap:f64,tolerances:&serde_json::Value,key:&str)->super::OracleResult {
    let limit=tolerance(tolerances,"layerCapWeldMetres",key);
    super::OracleResult{family:"layerCapWeldMetres",value:snap,limit,pass:snap.is_finite()&&(0. ..=limit).contains(&snap),gated:true,..Default::default()}
}
