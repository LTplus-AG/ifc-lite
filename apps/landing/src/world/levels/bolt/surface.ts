/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GLSL for the steel round the bolt. It sits on three's physical material and adds what a macro lens sees: rounded
 * edges worked out from the bolt's own planes, scratches, zinc, dust, mirror images of the plate next door, and the
 * way back from the smooth surface to the flat triangles underneath.
 *
 * Lengths are millimetres in the bolt's own frame (Z out of the plate, X towards the hexagon corner the camera falls
 * to, origin on the bearing face). world/blender/bolt_materials.py uses the same numbers for the path-traced still.
 */

/** How dark it is below the ground the next stop will lay, given the height over the hero vertex in mm and how far that has come. */
export const SUNKEN = `float sunken(float height, float sink) { return sink * (1.0 - smoothstep(mix(-0.6, -0.08, sink), mix(-0.05, 0.0, sink), height)); }`;

export const SURFACE_VERTEX_PARS = /* glsl */ `
varying vec3 vPlace;
varying vec2 vMm;
uniform vec4 toBolt;
`;

export const SURFACE_VERTEX = /* glsl */ `
vPlace = (modelMatrix * vec4(transformed, 1.0)).xyz * toBolt.w + toBolt.xyz;
#ifdef HAS_MM
  vMm = vec2(uv.x, 1.0 - uv.y);
#else
  vMm = vec2(0.0);
#endif
`;

export const SURFACE_PARS = /* glsl */ `
varying vec3 vPlace;          // cm about the bolt's anchor, Y up
varying vec2 vMm;
uniform vec4 toBolt;          // its w is centimetres per level unit
uniform sampler2D microMap, grainMap, wrenchMap, sealMap, finishMap, paintMap, reliefMap;
uniform samplerCube studioMap;
uniform float studio;         // 0 the room, 1 the dark studio
uniform float room;           // strength of the room's light
uniform float closeness;      // 0 at the bolt's rest pose, 1 where single scratches fill the frame
uniform float reach;          // mm from the hero vertex within which the surface has become triangles
uniform float dusk;           // 0..1, facets sink into the background
uniform float aside;          // 0..1, what is not the head sinks into it
uniform float sink;           // 0..1, what lies below the hero vertex goes dark first
uniform float open;           // 1 while the light falls past the posts on both sides
uniform vec3 sunlight;        // the glint's light, for its second bounce off the washer
uniform vec3 tint;            // the share of this light the connection stop shows as well, while that one gives way
uniform vec3 tintTop;         // the same for the top of a head, which that stop shows brighter
uniform vec3 lift;            // and what it has more of in the shade

const float SEAT = 0.625;     // cm, world X of the washer's face; the plate's is 0.925
const float PLATE = 0.925;
const vec3 PROBE = vec3(-0.9, 0.5, 0.8);
const vec3 TO_SUN = vec3(-0.41874, -0.13729, 0.89771);
const vec3 AXIS_X = vec3(0.0, 0.615661475, 0.788010754);
const vec3 AXIS_Y = vec3(0.0, 0.788010754, -0.615661475);
const vec3 AXIS_Z = vec3(-1.0, 0.0, 0.0);
const vec3 HERO = vec3(17.320508, 0.0, 10.727241);
#ifdef OTHER
uniform vec3 other;           // a bolt beside the hero: cm above it, cosine and sine of its turn
#else
const vec3 other = vec3(0.0, 1.0, 0.0);
#endif

#if defined(HEAD) && !defined(OTHER)
  #define gone dusk
#else
  #define gone max(dusk, aside)
#endif
float ramp(float a, float b, float x) { return smoothstep(a, b, x); }
${SUNKEN}
vec2 slopeAt(vec2 texel) { return (texel - 0.50196) * 2.0; }
vec3 toWorld(vec3 v) { return AXIS_X * (v.x * other.y - v.y * other.z) + AXIS_Y * (v.x * other.z + v.y * other.y) + AXIS_Z * v.z; }
vec3 toBoltFrame(vec3 v) {
  float x = dot(v, AXIS_X), y = dot(v, AXIS_Y);
  return vec3(x * other.y + y * other.z, y * other.y - x * other.z, dot(v, AXIS_Z));
}
vec3 boltPlace() {
  return toBoltFrame((vPlace - vec3(SEAT, other.x, 0.0)) * 10.0);
}

/** The light lies on the bolt as a band between two window posts, soft at both sides. */
float lightBand() {
  float a = -0.9064 * vPlace.x - 0.4226 * vPlace.z;
  float wider = 14.0 * open + 46.0 * pow(open, 6.0), soft = 0.79 + wider * 0.2;
  return ramp(-4.6 - wider - soft, -4.6 - wider + soft, a) * (1.0 - ramp(0.9 + wider - soft, 0.9 + wider + soft, a));
}

/** Zinc: colour in rgb, roughness in a. metal and the slopes come back through the other arguments. */
vec4 zinc(vec2 mm, float rub, out vec2 slope, out float metal, out float polish, out float bloom) {
  vec3 crystal = texture2D(finishMap, mm / 32.0).rgb;
  // Single scratches are only there for an eye that has come close; at rest the zinc is a fine dull grain.
  vec3 a = mix(texture2D(grainMap, mm / 8.0).rgb, texture2D(microMap, mm / 8.0).rgb, closeness);
  vec3 b = mix(texture2D(grainMap, mm / 21.0 + vec2(0.37, 0.61)).rgb, texture2D(microMap, mm / 21.0 + vec2(0.37, 0.61)).rgb, closeness);
  vec3 c = texture2D(microMap, mm.yx / 2.7 + vec2(0.11, 0.43)).rgb;
  slope = slopeAt(a.rg) * (0.55 + 0.35 * closeness) + slopeAt(b.rg) * 0.5 + slopeAt(c.rg).yx * closeness * 0.75;
  float bare = max(max(a.b * 0.75, b.b), c.b * closeness * 0.6);
  polish = crystal.g; bloom = crystal.b;
  float oxide = mix(0.10, 0.19, bloom);
  vec3 base = mix(vec3(0.52, 0.525, 0.53) * mix(0.88, 1.12, crystal.r), vec3(0.40, 0.405, 0.405), oxide);
  metal = 1.0 - 0.6 * oxide;
  float rough = mix(0.43, 0.27, polish) + 0.16 * oxide;
  float bright = clamp(max(bare * 0.8, rub * 0.7), 0.0, 1.0);
  return vec4(mix(base, vec3(0.63, 0.62, 0.60), bright), mix(rough, 0.20, bright));
}

/** How much of the steel the torque seal hides. bolt_textures.py draws the film along one line over head, washer and plate. */
float sealFilm(vec3 p) {
  #ifdef OTHER
    return 0.0;
  #else
  float d = dot(p.xy, vec2(0.8660254, 0.5)), u = dot(p.xy, vec2(-0.5, 0.8660254)) - 2.1;
  vec2 at = vec2(u / 8.0 + 0.5, (d + 12.5 - p.z - 8.0) / 34.0);
  vec2 inside = step(vec2(0.0), at) * step(at, vec2(1.0));
  return texture2D(sealMap, at).r * inside.x * inside.y;
  #endif
}
/** Paint over steel: where it is thin it is a red glaze on the metal, only a full film hides it. */
void coat(float film, inout vec3 base, inout float metal, inout float rough) {
  float hides = ramp(0.35, 1.1, film);
  base = mix(base * mix(vec3(1.0), vec3(0.62, 0.09, 0.08), ramp(0.05, 0.6, film)), vec3(0.13, 0.0011, 0.0021), hides);
  metal *= 1.0 - hides;
  rough = mix(rough, 0.50, film);
}
/** Shade and dirt where the washers lie on the plate, as a share of the light that is left. */
float seat() {
  if (vPlace.x < PLATE - 0.01) return 1.0;
  float r = min(length(vPlace.yz), min(length(vPlace.yz - vec2(10.0, 0.0)), length(vPlace.yz - vec2(-14.0, 0.0))));
  float away = max(r * 10.0 - 18.4, 0.0);
  return 1.0 - 0.62 * exp(-away / 0.35) - 0.20 * exp(-away / 2.2);
}

/** Leans a normal by a height's slope, for surfaces that only know their UVs. */
vec3 leanBySlope(vec3 n, vec3 view, vec2 mm, vec2 slope, float mmPerUnit) {
  vec3 px = dFdx(view) * mmPerUnit, py = dFdy(view) * mmPerUnit;
  vec3 rx = cross(py, n), ry = cross(n, px);
  float det = dot(px, rx);
  vec3 g = sign(det) * (dot(dFdx(mm), slope) * rx + dot(dFdy(mm), slope) * ry);
  return normalize(max(abs(det), 1e-12) * n - g);
}

struct Edge { vec3 normal; vec3 tangent; vec3 bitangent; vec2 mm; int face; float gap; };

/** Which of the head's eight surfaces a point is on, its rounded normal, and how far the next edge is. */
Edge headEdge(vec3 p) {
  const float ROUND = 0.15;
  float r = max(length(p.xy), 1e-4);
  vec3 out3 = vec3(p.xy / r, 0.0);
  Edge e;
  vec3 cone = vec3(out3.xy * 0.5, 0.8660254);
  float dTop = p.z - 12.5;
  float dCone = dTop * 0.8660254 + (r - 14.25) * 0.5;
  float best = dTop, second = -1e3;
  e.face = 0;
  // A sliver's pixel can land inside the metal, where no plane counts: then the top's normal stands in.
  vec3 sum = vec3(0.0, 0.0, 1.0) * max(dTop + ROUND, 1e-5) + cone * max(dCone + ROUND, 0.0);
  if (dCone > best) { second = best; best = dCone; e.face = 1; } else second = dCone;
  for (int k = 0; k < 6; k++) {
    float a = 0.5235988 + float(k) * 1.0471976;
    vec3 n = vec3(cos(a), sin(a), 0.0);
    float d = dot(p, n) - 15.0;
    sum += n * max(d + ROUND, 0.0);
    if (d > best) { second = best; best = d; e.face = 2 + k; } else second = max(second, d);
  }
  e.gap = best - second;
  e.normal = normalize(sum);
  if (e.face == 0) {
    e.mm = p.xy; e.tangent = vec3(1.0, 0.0, 0.0); e.bitangent = vec3(0.0, 1.0, 0.0);
  } else if (e.face == 1) {
    e.mm = vec2(atan(p.y, p.x) * 15.2788745, -(r - 14.25) * 1.1547005);
    e.tangent = vec3(-out3.y, out3.x, 0.0); e.bitangent = vec3(-out3.xy * 0.8660254, 0.5);
  } else {
    float a = 0.5235988 + float(e.face - 2) * 1.0471976;
    e.tangent = vec3(-sin(a), cos(a), 0.0); e.bitangent = vec3(0.0, 0.0, 1.0);
    e.mm = vec2(dot(p, e.tangent) + float(e.face - 2) * 13.7, p.z);
  }
  return e;
}
`;

/** Runs where three would read a normal map; may still change colour, metalness and roughness. */
export const SURFACE_NORMAL = /* glsl */ `
float faceted = 0.0;
#if defined(ZINC)
{
  vec2 slope; float metal, polish, bloom, film;
  #ifdef HEAD
    vec3 p = boltPlace();
    Edge e = headEdge(p);
    // The studio's facets are clean steel with the faintest grain, so their edges can speak.
    #ifndef OTHER
      faceted = 1.0 - ramp(reach - 2.2, reach, distance(p, HERO));
    #endif
    float wide = 1.0 - ramp(0.0, 0.9, e.gap);
    float rub = 1.0 - ramp(0.0, 0.12, e.gap);
    vec4 skin = zinc(e.mm, max(rub, wide * ramp(0.35, 0.7, texture2D(finishMap, e.mm / 32.0).g)), slope, metal, polish, bloom);
    float shade = 1.0;
    if (e.face == 0) {
      vec3 mark = texture2D(reliefMap, p.xy / 30.0 + 0.5).rgb;
      slope += slopeAt(mark.rg) * 2.5 * (1.0 - faceted);
      shade = mix(0.45, 1.0, ramp(0.2, 1.0, mark.b));
    } else if (e.face > 1) {
      vec3 slip = texture2D(wrenchMap, e.mm / vec2(41.1, 12.5)).rgb;
      slope += slopeAt(slip.rg);
      skin = mix(skin, vec4(0.63, 0.62, 0.60, 0.24), slip.b * 0.75);
    }
    film = sealFilm(p) * (1.0 - faceted);
    slope *= 1.0 - 0.7 * film;
    slope *= 1.0 - 0.98 * faceted;
    // The marks lie outside the facets, and their own normals are of no use there.
    vec3 n = e.normal;
    if (faceted > 0.0) n = normalize(mix(n, toBoltFrame(transformDirectionByInverseViewMatrix(normal, viewMatrix)), faceted));
    n = normalize(n - slope.x * e.tangent - slope.y * e.bitangent);
    normal = normalize((viewMatrix * vec4(toWorld(n), 0.0)).xyz);
    skin.rgb = mix(skin.rgb * shade, vec3(0.50, 0.515, 0.54), faceted);
    skin.a = mix(skin.a, 0.20, faceted);
    metal = mix(metal, 1.0, faceted);
  #else
    vec4 skin = zinc(vMm, 0.0, slope, metal, polish, bloom);
    film = sealFilm(boltPlace());
    normal = leanBySlope(normal, -vViewPosition, vMm, slope * (1.0 - 0.7 * film), toBolt.w * 10.0);
  #endif
  float up = transformDirectionByInverseViewMatrix(nonPerturbedNormal, viewMatrix).y;
  float dust = ramp(0.15, 1.0, up) * mix(0.05, 0.22, bloom) * (1.0 - faceted);
  diffuseColor.rgb = mix(skin.rgb, vec3(0.33, 0.31, 0.28), dust);
  metalnessFactor = metal * (1.0 - dust);
  roughnessFactor = mix(skin.a, 0.8, dust);
  coat(film, diffuseColor.rgb, metalnessFactor, roughnessFactor);
}
#elif defined(CHALK)
{
  // The fitter's paint marker, a little streaky.
  diffuseColor.rgb = vec3(0.70, 0.69, 0.645) * mix(0.86, 1.08, texture2D(finishMap, vMm / 11.0).g);
  metalnessFactor = 0.0;
  roughnessFactor = 0.55;
}
#elif defined(PAINT)
{
  vec3 mica = texture2D(paintMap, vMm / 24.0).rgb;
  float cloud = mix(1.02, 1.24, texture2D(finishMap, vMm / 310.0).g);
  float dust = ramp(0.2, 1.0, texture2D(finishMap, vMm / 74.0 + 0.2).b) * 0.045;
  vec3 base = mix(vec3(0.085, 0.088, 0.092) * cloud, vec3(0.30, 0.31, 0.315), mica.b * 0.55);
  diffuseColor.rgb = mix(base, vec3(0.30, 0.285, 0.26), dust) * seat();
  metalnessFactor = mica.b * 0.7;
  roughnessFactor = mix(0.40, 0.50, clamp(cloud - 0.12, 0.0, 1.0)) - mica.b * 0.12;
  normal = leanBySlope(normal, -vViewPosition, vMm, slopeAt(mica.rg) * 0.6, toBolt.w * 10.0);
  coat(sealFilm(boltPlace()), diffuseColor.rgb, metalnessFactor, roughnessFactor);
}
#endif
`;

/** The finished light: in the connection stop's colours at first, dark once the level has given way. */
export const SURFACE_LIGHT = /* glsl */ `
vec3 share = tint;
#ifdef HEAD
  share = mix(tint, tintTop, ramp(12.1, 12.45, boltPlace().z));
#endif
outgoingLight = mix(outgoingLight * share + lift, vec3(0.00244), max(gone, sunken((vPlace.y - 1.066359) * 10.0, sink)));
`;

/** Replaces three's environment lookups: the plate and washer are near, so their mirror image has to shift with the eye. */
export const SURFACE_ENVIRONMENT = /* glsl */ `
#ifdef USE_ENVMAP
/** Room light mirrored in the washer, and the sun coming back off it: the bright panel on the flat that faces the light. */
vec3 offWasher(vec3 ray, float rough, float z) {
  float alpha = pow2(0.35) + pow2(rough);
  float lean = max(-normalize(TO_SUN - ray).x, 0.0);
  float lobe = alpha * alpha / (PI * pow2(lean * lean * (alpha * alpha - 1.0) + 1.0));
  return textureLod(envMap, vec3(-ray.x, ray.yz), roughnessToMip(max(rough, 0.55))).rgb * room * 0.42
    + sunlight * (0.30 * lobe / max(ray.x, 0.25)) * ramp(-0.4, 0.5, z);
}
#ifdef BY_HEAD
/** The head's flats mirrored in the washer they stand on, in rgb, and in a how much of the mirror image they fill. */
vec4 offHead(vec3 ray, float rough) {
  vec3 p = boltPlace(), r = toBoltFrame(ray), n = vec3(0.0);
  float enter = 0.0, leave = 1e3;
  for (int k = 0; k < 6; k++) {
    float a = 0.5235988 + float(k) * 1.0471976;
    vec3 side = vec3(cos(a), sin(a), 0.0);
    float away = 15.0 - dot(p, side), along = dot(r, side);
    if (along > 1e-3) leave = min(leave, away / along);
    else if (along < -1e-3 && away / along > enter) { enter = away / along; n = side; }
  }
  // What lies further off is mirrored more softly.
  float spread = 0.4 + 1.6 * rough * rough * enter;
  float there = ramp(-spread, spread, leave - enter) * (1.0 - ramp(12.5 - spread, 12.5 + spread, p.z + r.z * enter)) * step(1e-4, enter);
  if (there <= 0.0) return vec4(0.0);
  vec3 flatSide = toWorld(n);
  float alpha = pow2(0.35) + pow2(rough);
  float lean = max(dot(normalize(TO_SUN - ray), flatSide), 0.0);
  float lobe = alpha * alpha / (PI * pow2(lean * lean * (alpha * alpha - 1.0) + 1.0));
  vec3 light = textureLod(envMap, reflect(ray, flatSide), roughnessToMip(max(rough, 0.55))).rgb * room * 0.42;
  return vec4(light + sunlight * (0.14 * lobe / max(-dot(ray, flatSide), 0.25)) * ramp(0.0, 0.2, dot(TO_SUN, flatSide)), there);
}
#endif
vec3 surroundings(vec3 ray, float rough) {
  vec3 look = ray;
  float gain = room, washer = 0.0;
  vec3 near = vec3(0.0);
  #ifdef NEAR_PLATE
    if (ray.x > 0.01) {
      vec3 hit = vPlace + ray * (max(PLATE - vPlace.x, 0.0) / ray.x);
      look = hit - PROBE;
      gain *= 1.0 - 0.6 * exp(-max(length(hit.yz - vec2(other.x, 0.0)) - 1.85, 0.0) * 1.4);
      if (vPlace.x < SEAT) {
        // A rough flat mirrors the washer's rim softly, the more so the further away it is.
        float away = (SEAT - vPlace.x) / ray.x;
        float spread = 0.06 + 1.2 * rough * rough * away;
        hit = vPlace + ray * away;
        washer = 1.0 - ramp(1.85 - spread, 1.85 + spread, length(hit.yz - vec2(other.x, 0.0)));
        if (washer > 0.0) near = offWasher(ray, rough, hit.z);
      }
    }
  #endif
  #ifdef BY_HEAD
    vec4 head = offHead(ray, rough);
    near = head.rgb;
    washer = head.a;
  #endif
  vec3 inRoom = mix(textureLod(envMap, look, roughnessToMip(rough)).rgb * gain, near, washer);
  return studio > 0.0 ? mix(inRoom, textureLod(studioMap, ray, roughnessToMip(rough)).rgb, studio) : inRoom;
}
vec3 getIBLIrradiance(const in vec3 normal) {
  #ifdef USE_LIGHTMAP
    return vec3(0.0);
  #else
    return PI * surroundings(transformNormalByInverseViewMatrix(normal, viewMatrix), 1.0);
  #endif
}
vec3 getIBLRadiance(const in vec3 viewDir, const in vec3 normal, const in float roughness) {
  vec3 ray = normalize(mix(reflect(-viewDir, normal), normal, pow4(roughness)));
  return surroundings(transformDirectionByInverseViewMatrix(ray, viewMatrix), roughness);
}
#endif
`;
