// SPDX-License-Identifier: MPL-2.0
//! #7955: every corpus corner traverses the actual browser Worker boundary.
use wasm_bindgen::prelude::*;
use wasm_bindgen_test::*;
// The expectation is independently derived from source IFC by the native
// source walker, then applied afresh to every actual browser corner. It never
// uses native output normals as the source-normal oracle.
#[allow(dead_code)]
#[path = "../../../retained-native/src/oracle/math.rs"]
mod math;
#[allow(dead_code)]
#[path = "../../../retained-native/src/oracle/normals_check.rs"]
mod source_oracle;
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct OraclePart {
    positions: Vec<f64>, indices: Vec<u32>, world_from_object: [f64;16], normals: Vec<f64>,
}
#[wasm_bindgen(inline_js = "
export async function m11NormalsReference() {
  const response = await fetch('/smlib/m11-n-native.json');
  if (!response.ok) throw new Error('M11-N real native reference missing');
  return response.json();
}
export function m11OracleParts(actual) {
  return actual.parts.map(p=>({positions:Array.from(p.positions),indices:Array.from(p.indices),
    worldFromObject:Array.from(p.worldFromObject),normals:Array.from(p.normals)}));
}
const totals={identicalMeshes:0,differentMeshes:0,browserMatchedVertices:0,nativeMatchedVertices:0,
  browserUnmatchedVertices:0,nativeUnmatchedVertices:0,browserMatchedCorners:0,nativeMatchedCorners:0,
  browserUnmatchedCorners:0,nativeUnmatchedCorners:0};
const same=(a,b)=>a.length===b.length && a.every((v,i)=>Object.is(v,b[i]));
const digest=values=>{
  const data=new DataView(new ArrayBuffer(8));let hash=0xcbf29ce484222325n;
  for(const value of values){data.setFloat64(0,value,true);
    for(let i=0;i<8;i++)hash=BigInt.asUintN(64,(hash^BigInt(data.getUint8(i)))*0x100000001b3n);}
  return hash.toString(16);
};
const angle=(a,b)=>Math.atan2(Math.hypot(a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]),
  a.reduce((sum,v,i)=>sum+v*b[i],0));
const field=(part,kinds)=>{
  const vertices=Array.from({length:part.positions.length/3},(_,i)=>({p:Array.from(part.positions.slice(3*i,3*i+3)),corners:[]}));
  for(let i=0;i<part.indices.length;i++)vertices[part.indices[i]].corners.push({
    n:Array.from(part.normals.slice(3*i,3*i+3)),surface:kinds[Math.floor(i/3)]??null});
  return vertices.filter(v=>v.corners.length);
};
// #7955 ruling B: absolute 1e-9 metre mesh-local position matching, independent
// of enumeration and triangulation. Search neighbouring bins at their borders.
const covers=(a,b,source,label,counts,tolerances,fail)=>{
  const bins=new Map(),key=p=>p.map(v=>Math.round(v/1e-9));
  for(const v of b){const k=key(v.p).join(',');if(!bins.has(k))bins.set(k,[]);bins.get(k).push(v);}
  let matched=0;
  for(const v of a){
    const k=key(v.p),peers=[];
    for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++)
      for(const q of bins.get([k[0]+x,k[1]+y,k[2]+z].join(','))??[])
        if(Math.hypot(...q.p.map((p,i)=>p-v.p[i]))<=1e-9)peers.push(q);
    if(!peers.length){counts[label+'UnmatchedVertices']++;counts[label+'UnmatchedCorners']+=v.corners.length;continue;}
    matched++;counts[label+'MatchedVertices']++;counts[label+'MatchedCorners']+=v.corners.length;
    const candidates=peers.flatMap(q=>q.corners);
    for(const corner of v.corners){
      const curved=corner.surface!==null && !Object.hasOwn(source[corner.surface],'Plane');
      const limit=curved?tolerances.normalCurvedRadians:tolerances.normalPlanarRadians;
      if(!candidates.some(other=>other.surface===corner.surface && angle(corner.n,other.n)<=limit))
        fail(label+' matched-corner normal at '+JSON.stringify(v.p)+'; source surface '+corner.surface);
    }
  }
  if(!a.length || matched/a.length < 0.9)fail(label+' matched-vertex fraction '+matched+'/'+a.length+' < 0.9');
  return {matched,total:a.length,fraction:matched/a.length};
};
export function m11VerifyNormals(actual,expected,model,kinds,tolerances) {
  const fail=message=>{throw new Error(model+':'+expected.id+': '+message);};
  if(!actual || actual.expressId!==expected.id || actual.status!==expected.status)fail('outcome parity');
  if(actual.status==='refused'){if(actual.code!==expected.code)fail('refusal parity');return 0;}
  if(actual.obligationsUnmet.includes('SurfaceNormals'))fail('SurfaceNormals not discharged');
  if(actual.parts.length!==expected.parts.length)fail('part cardinality');
  const counts=Object.fromEntries(Object.keys(totals).map(k=>[k,0]));
  actual.parts.forEach((part,i)=>{
    const reference=expected.parts[i];
    if(!part.worldFromObject.every((v,j)=>Math.abs(v-reference.frame[j])<=1e-12*Math.max(1,Math.abs(reference.frame[j]))))fail('frame parity');
    if(same(part.positions,reference.positions)&&same(part.indices,reference.indices)&&same(part.worldFromObject,reference.frame)){
      counts.identicalMeshes++;
      if(digest(part.normals)!==digest(reference.normals)){
        const differences=[];
        for(let j=0;j<part.normals.length&&differences.length<8;j++)
          if(!Object.is(part.normals[j],reference.normals[j]))differences.push({index:j,browser:part.normals[j],native:reference.normals[j]});
        console.log('M11_N_DIGEST_DIFFERENCE '+JSON.stringify({model,id:expected.id,part:i,differences}));
        fail('normal digest on byte-identical mesh');
      }
    }else counts.differentMeshes++;
    const browser=field(part,kinds[i]),native=field(reference,reference.surfaceIndices);
    const browserMatch=covers(browser,native,expected.sourceSurfaces,'browser',counts,tolerances,fail);
    const nativeMatch=covers(native,browser,expected.sourceSurfaces,'native',counts,tolerances,fail);
    console.log('M11_N_MESH_MATCH '+JSON.stringify({model,id:expected.id,part:i,browser:browserMatch,native:nativeMatch}));
  });
  for(const k of Object.keys(totals))totals[k]+=counts[k];
  console.log('M11_N_PARITY '+JSON.stringify({model,id:expected.id,...counts}));
  return 1;
}
export function m11ParityTotals(){
  if(!totals.identicalMeshes || !totals.browserMatchedVertices || !totals.nativeMatchedVertices
    || !totals.browserMatchedCorners || !totals.nativeMatchedCorners)
    throw new Error('M11-N parity vacuous: digest path and nonzero vertex/corner totals required');
  console.log('M11_N_PARITY_TOTALS '+JSON.stringify(totals));
}
")]
extern "C" {
    #[wasm_bindgen(catch, js_name = m11NormalsReference)]
    async fn reference() -> Result<JsValue,JsValue>;
    #[wasm_bindgen(catch, js_name = m11VerifyNormals)]
    fn verify(actual: &JsValue, expected: &JsValue, model: &str, kinds: &JsValue, tolerances: &JsValue) -> Result<u32,JsValue>;
    #[wasm_bindgen(js_name = m11OracleParts)]
    fn oracle_parts(actual: &JsValue) -> JsValue;
    #[wasm_bindgen(catch, js_name = m11ParityTotals)]
    fn totals() -> Result<(),JsValue>;
}

fn source_gate(actual: &JsValue, row: &JsValue, name: &str, tolerances: &serde_json::Value)
    -> Result<JsValue,String> {
    if js_sys::Reflect::get(row,&"status".into()).unwrap().as_string().as_deref() != Some("published") {
        return Ok(JsValue::NULL);
    }
    let source: Vec<source_oracle::Surface> = serde_wasm_bindgen::from_value(
        js_sys::Reflect::get(row,&"sourceSurfaces".into()).unwrap()).map_err(|e|e.to_string())?;
    let parts: Vec<OraclePart> = serde_wasm_bindgen::from_value(oracle_parts(actual)).map_err(|e|e.to_string())?;
    let id = js_sys::Reflect::get(row,&"id".into()).unwrap().as_f64().unwrap();
    let mut kinds = Vec::new();
    for (i,part) in parts.iter().enumerate() {
        let check = source_oracle::check_mesh(&part.positions,&part.indices,&part.world_from_object,&part.normals,&source)?;
        if check.unattributed != 0 || check.planar_radians > tolerances["normalPlanarRadians"].as_f64().unwrap()
            || check.curved_radians > tolerances["normalCurvedRadians"].as_f64().unwrap()
            || check.unit_error > tolerances["normalUnitAbsolute"].as_f64().unwrap() {
            return Err(format!("browser source normal gate {name}:#{id} part {i}: {check:?}"));
        }
        println!("M11-N browser source gate {name}:#{id} part {i}: {} corners, planar {}, curved {}, unit {}",
            check.corners,check.planar_radians,check.curved_radians,check.unit_error);
        kinds.push(check.surface_indices);
    }
    serde_wasm_bindgen::to_value(&kinds).map_err(|e|e.to_string())
}

type Coverage = std::collections::BTreeMap<String, std::collections::BTreeMap<u32, String>>;
/// The committed universe the native corpus run executes: every coverage
/// manifest row plus the f-i subset (#425 publishes, #507's bend refuses).
/// A new manifest fragment must be listed here, or the comparison names it.
fn committed_coverage() -> Coverage {
    let mut models = Coverage::new();
    for text in [
        include_str!("../../../../tests/manifests/cli-retained-coverage.tsv"),
        include_str!("../../../../tests/manifests/cli-retained-coverage.d/cut-0.tsv"),
        include_str!("../../../../tests/manifests/cli-retained-coverage.d/m10.tsv"),
        include_str!("../../../../tests/manifests/cli-retained-coverage.d/m11-a.tsv"),
        include_str!("../../../../tests/manifests/cli-retained-coverage.d/m11-i.tsv"),
        include_str!("../../../../tests/manifests/cli-retained-coverage.d/m11-n.tsv"),
        include_str!("../../../../tests/manifests/cli-retained-coverage.d/m11-t.tsv"),
        include_str!("../../../../tests/manifests/cli-retained-coverage.d/m4.tsv"),
        include_str!("../../../../tests/manifests/cli-retained-coverage.d/m5.tsv"),
        include_str!("../../../../tests/manifests/cli-retained-coverage.d/m6.tsv"),
        include_str!("../../../../tests/manifests/cli-retained-coverage.d/m9.tsv"),
        include_str!("../../../../tests/manifests/cli-retained-coverage.d/real-fixtures.tsv"),
    ] {
        for line in text.lines().filter(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with("model\t")) {
            let fields: Vec<&str> = line.split('\t').collect();
            let status = if fields[2] == "refused" { format!("refused:{}", fields[3]) } else { fields[2].to_owned() };
            assert!(models.entry(fields[0].to_owned()).or_default().insert(fields[1].parse().unwrap(), status).is_none(), "{line}");
        }
    }
    let fi = [(425, "published".to_owned()), (507, "refused:operation_unsupported".to_owned())];
    assert!(models.insert("tests/fixtures/synthetic-retained/f-i-presentation.ifc".into(), fi.into_iter().collect()).is_none());
    models
}
fn staged_status(row: &JsValue) -> String {
    let field = |key: &str| js_sys::Reflect::get(row, &key.into()).unwrap().as_string().unwrap();
    match field("status").as_str() {
        "refused" => format!("refused:{}", field("code")),
        status => status.to_owned(),
    }
}

#[wasm_bindgen_test(async)]
async fn retained_browser_m11_n_normals_corpus_parity() {
    let tolerances: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../tests/fixtures/cli-retained/tolerances.d/m11-n.json")).unwrap();
    let js_tolerances = js_sys::JSON::parse(&tolerances.to_string()).unwrap();
    let models = js_sys::Array::from(&reference().await.unwrap());
    let expected = committed_coverage();
    let staged: Coverage = models.iter().map(|model| {
        let name = js_sys::Reflect::get(&model,&"model".into()).unwrap().as_string().unwrap();
        let rows = js_sys::Array::from(&js_sys::Reflect::get(&model,&"rows".into()).unwrap());
        (name, rows.iter().map(|row| (js_sys::Reflect::get(&row,&"id".into()).unwrap().as_f64().unwrap() as u32,
            staged_status(&row))).collect())
    }).collect();
    assert_eq!(staged, expected, "staged native M11-N rows must cover the committed universe");
    let expected_published = expected.values().flat_map(|rows| rows.values()).filter(|s| *s == "published").count();
    let mut published = 0;
    let mut compared = 0;
    let mut errors = Vec::new();
    for model in models.iter() {
        let name = js_sys::Reflect::get(&model,&"model".into()).unwrap().as_string().unwrap();
        let source = js_sys::Reflect::get(&model,&"source".into()).unwrap().as_string().unwrap();
        let rows = js_sys::Array::from(&js_sys::Reflect::get(&model,&"rows".into()).unwrap());
        assert!(rows.length() > 0);
        let ids = js_sys::Reflect::get(&model,&"ids".into()).unwrap();
        let ids = (!ids.is_null() && !ids.is_undefined()).then(||
            js_sys::Array::from(&ids).iter().map(|id| id.as_f64().unwrap() as u32).collect());
        let mut run = crate::api::IfcAPI::new().retained_model(source.as_bytes(),ids).await.unwrap();
        for row in rows.iter() {
            compared += 1;
            let actual = run.next_outcome();
            let kinds = match source_gate(&actual,&row,&name,&tolerances) {
                Ok(kinds) => kinds,
                Err(error) => {errors.push(error);continue;}
            };
            match verify(&actual,&row,&name,&kinds,&js_tolerances) {
                Ok(count) => published += count,
                Err(error) => errors.push(String::from(js_sys::Error::from(error).message())),
            }
        }
        assert!(run.next_outcome().is_undefined(),"unexpected product in {name}");
    }
    totals().unwrap();
    println!("M11-N browser compared {compared} outcomes; {published} published comparisons passed");
    assert!(errors.is_empty(), "{} browser parity violations:\n{}", errors.len(), errors.join("\n"));
    assert_eq!(published as usize, expected_published, "every committed published row must execute");
}
