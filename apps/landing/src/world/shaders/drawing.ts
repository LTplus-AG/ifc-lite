/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The world as a drawing. Lines come from depth alone, so every level gets them whatever its materials do: a
 * step in depth is an outline, a fold between two flat sides is an edge. Weights follow drafting practice.
 */
import { DIRECTIONS, FINITE, SPACE, TONE } from './common.js';

/** View-space normal in rgb, brightness of the lit picture in alpha. */
export const SURFACE = /* glsl */ `
precision highp float;
${SPACE}
${TONE}
${FINITE}
${DIRECTIONS}
uniform sampler2D source, depth;
uniform vec2 texel;
uniform float exposure;
in vec2 vUv;
out vec4 surface;
vec3 at(vec2 o) { vec2 uv = vUv + o * texel; return viewAt(uv, texture(depth, uv).r); }
void main() {
  float d = texture(depth, vUv).r;
  if (isSky(d)) { surface = vec4(0.0, 0.0, 0.0, 1.0); return; }
  vec3 p = at(vec2(0.0));
  vec3 l = p - at(vec2(-1., 0.)), r = at(vec2(1., 0.)) - p, u = at(vec2(0., 1.)) - p, b = p - at(vec2(0., -1.));
  vec3 l2 = at(vec2(-1., 0.)) - at(vec2(-2., 0.)), r2 = at(vec2(2., 0.)) - at(vec2(1., 0.));
  vec3 u2 = at(vec2(0., 2.)) - at(vec2(0., 1.)), b2 = at(vec2(0., -1.)) - at(vec2(0., -2.));
  // Of the two sides take the one that runs on straight: the other crosses an edge.
  vec3 dx = abs(l.z - l2.z) < abs(r.z - r2.z) ? l : r;
  vec3 dy = abs(b.z - b2.z) < abs(u.z - u2.z) ? b : u;
  vec3 lit = agx(finite(texture(source, vUv).rgb) * exposure);
  surface = vec4(headed(cross(dx, dy), vec3(0.0, 0.0, 1.0)), dot(lit, vec3(0.2126, 0.7152, 0.0722)));
}`;

export const DRAWING = /* glsl */ `
uniform sampler2D surface;
uniform mat4 toLevel;       // view space (camera distance 1) to the units of the level on show
uniform float levelDistance;
uniform float pixelAngle;   // width of one pixel at distance 1
uniform float stroke;       // one CSS pixel in device pixels, at least 1
uniform float contours;     // height between contour lines in level units, 0 for none

const vec3 PAPER = vec3(0.988, 0.988, 0.980);
const vec3 NIGHT = vec3(0.055, 0.055, 0.047);
const vec3 INK = vec3(0.067, 0.067, 0.063);

struct Spot { vec3 p; vec3 n; bool sky; };
Spot spotAt(vec2 offset) {
  vec2 uv = vUv + offset * texel;
  float d = texture(depth, uv).r;
  return Spot(viewAt(uv, d), texture(surface, uv).xyz, isSky(d));
}

/** A step in depth: 0 none, 1 outline, 2 heavy outline against open space. Drawn on the nearer side only. */
float stepTo(Spot c, Spot q, float px) {
  if (q.sky) return 2.0;
  float behind = c.p.z - q.p.z;
  if (behind < px * 3.0 || abs(dot(c.n, q.p - c.p)) < px * 2.5) return 0.0;
  return behind > 0.06 * -c.p.z ? 2.0 : 1.0;
}

/** Whether the flat side round s, at offset at, goes on along the edge. A ripple does not. */
bool goesOn(Spot s, vec2 at, vec2 along) {
  Spot m = spotAt(at + along), n = spotAt(at + 2.0 * along);
  return !m.sky && !n.sky && dot(m.n, s.n) > 0.996 && dot(n.n, s.n) > 0.996;
}

/**
 * A fold between two flat sides, between this pixel and the next one along dir. Fits a plane to each side and
 * finds where they cross, which places the line to a fraction of a pixel: 1 on the line, 0 a pixel away. An edge
 * that is rounded over a few pixels has its flat sides farther out, so those are looked for in three widths.
 */
float fold(Spot c, Spot q, vec2 dir) {
  float px = -c.p.z * pixelAngle;
  for (float reach = 1.0; reach < 5.0; reach *= 2.0) {
    if (any(lessThan(min(vUv, 1.0 - vUv), texel * (2.0 * reach + 2.0)))) return 0.0;
    Spot a2 = spotAt(-2.0 * reach * dir), b2 = spotAt((2.0 * reach + 1.0) * dir);
    if (a2.sky || b2.sky) return 0.0;
    float bend = 1.0 - dot(a2.n, b2.n);
    // Two facets of a small round differ by up to 30 degrees: only a wider turn is one edge seen from afar.
    if (bend < (reach > 1.0 ? 0.25 : 0.03)) continue;
    // A bevel wide enough to be flat itself has two edges of its own.
    if (reach > 1.0 && dot(c.n, q.n) > 0.996 && dot(c.n, spotAt(-dir).n) > 0.996 && dot(q.n, spotAt(2.0 * dir).n) > 0.996) continue;
    Spot a = spotAt(-reach * dir), b = spotAt((reach + 1.0) * dir);
    if (a.sky || b.sky) return 0.0;
    if (dot(a.n, a2.n) < 0.996 || dot(b.n, b2.n) < 0.996) continue;
    float here = abs(dot(b2.n, c.p - b2.p)), over = abs(dot(a2.n, q.p - a2.p));
    float hereOwn = abs(dot(a2.n, c.p - a2.p)), overOwn = abs(dot(b2.n, q.p - b2.p));
    if (max(hereOwn, overOwn) > px * 0.6 * reach || hereOwn > here || overOwn > over) continue;
    // The edge lies in both planes; this is the way it runs on screen.
    vec3 edge = cross(a2.n, b2.n);
    vec2 run = edge.xy - c.p.xy * edge.z / c.p.z;
    vec2 along = round(run / max(length(run), 1e-9) * (bend < 0.25 ? 4.0 : 2.0) * stroke);
    vec2 off = -2.0 * reach * dir, far = (2.0 * reach + 1.0) * dir;
    // One side at least goes on along the edge. In the ripples of a weld neither does.
    bool aOn = goesOn(a2, off, along) || goesOn(a2, off, -along), bOn = goesOn(b2, far, along) || goesOn(b2, far, -along);
    if (reach > 1.0 ? !(aOn && bOn) : !(aOn || bOn)) continue;
    here -= hereOwn;
    over -= overOwn;
    return (1.0 - here / max(here + over, 1e-9)) * smoothstep(0.03, 0.08, bend);
  }
  return 0.0;
}

/** Where a flat side ends at something round or rough, such as a weld, or at a groove: the last pixel in its plane. */
float brink(Spot c, Spot q, vec2 dir) {
  if (any(lessThan(min(vUv, 1.0 - vUv), texel * 10.0))) return 0.0;
  Spot a = spotAt(-2.0 * dir), a2 = spotAt(-5.0 * dir);
  if (a.sky || a2.sky || q.sky || dot(a.n, a2.n) < 0.998) return 0.0;
  float px = -c.p.z * pixelAngle;
  if (abs(dot(a2.n, c.p - a2.p)) > px * 0.2 || abs(dot(a2.n, q.p - a2.p)) < px * 0.2) return 0.0;
  // How steeply it leaves the plane. The facets of a fillet turn away by less.
  float steep = 0.0;
  for (float i = 2.0; i < 5.0; i += 1.0) {
    Spot o = spotAt(round(i * stroke) * dir);
    vec3 way = o.p - c.p;
    if (!o.sky && abs(way.z) < px * 8.0 * stroke && abs(dot(a2.n, way)) > px) steep = max(steep, abs(dot(a2.n, way)) / length(way));
  }
  vec2 along = round(2.0 * stroke) * dir.yx;
  if (steep < 0.42 || !goesOn(a2, -5.0 * dir, along) || !goesOn(a2, -5.0 * dir, -along)) return 0.0;
  // Flat again farther out and turned: that is a fold, and drawn as one.
  Spot b = spotAt(5.0 * dir), b2 = spotAt(9.0 * dir);
  bool turned = !b.sky && !b2.sky && dot(b.n, b2.n) > 0.996 && dot(b2.n, a2.n) < 0.75;
  return turned && (goesOn(b2, 9.0 * dir, along) || goesOn(b2, 9.0 * dir, -along)) ? 0.0 : 0.8;
}

/** A joint too narrow to have sides of its own, in a surface that goes on beyond it: its deepest pixel. */
float joint(Spot c, vec2 dir) {
  if (any(lessThan(min(vUv, 1.0 - vUv), texel * 10.0))) return 0.0;
  Spot a = spotAt(-3.0 * dir), b = spotAt(3.0 * dir), a2 = spotAt(-6.0 * dir), b2 = spotAt(6.0 * dir);
  if (a.sky || b.sky || a2.sky || b2.sky) return 0.0;
  float px = -c.p.z * pixelAngle, deep = -dot(a2.n, c.p - a2.p);
  if (deep < px * 0.3 || max(max(abs(dot(a2.n, a.p - a2.p)), abs(dot(a2.n, b.p - a2.p))), abs(dot(a2.n, b2.p - a2.p))) > px * 0.15) return 0.0;
  if (-dot(a2.n, spotAt(-dir).p - a2.p) >= deep || -dot(a2.n, spotAt(dir).p - a2.p) > deep) return 0.0;
  vec2 along = round(2.0 * stroke) * dir.yx;
  return goesOn(a2, -6.0 * dir, along) || goesOn(a2, -6.0 * dir, -along) ? 0.8 : 0.0;
}

/** Lines at whole numbers of s, width in pixels; slope is how much s changes from one pixel to the next. */
float ruled(float s, float slope, float width) {
  float away = abs(fract(s - 0.5) - 0.5) / max(slope, 1e-6);
  return 1.0 - smoothstep(width * 0.5 - 0.5, width * 0.5 + 0.5, away);
}

/** Ruled lines fixed to the object at a near-constant spacing on screen: every second line fades as they crowd. */
float hatch(float along, float spacing) {
  float octave = log2(spacing);
  float whole = floor(octave);
  // The slope is taken before the octave steps, or the step itself would show as a line.
  float slope = fwidth(along) / exp2(whole);
  float s = along / exp2(whole);
  float all_ = ruled(s, slope, stroke);
  float half_ = ruled(s * 0.5, slope * 0.5, stroke);
  return mix(all_, half_, smoothstep(0.2, 0.9, octave - whole));
}

vec3 drawing() {
  Spot c = spotAt(vec2(0.0));
  if (c.sky) return PAPER;
  float away = -c.p.z;
  float px = away * pixelAngle;
  float tone = texture(surface, vUv).a;
  vec3 world = (toLevel * vec4(c.p, 1.0)).xyz;
  vec3 up = normalize(mat3(toLevel) * c.n);

  float outline = 0.0, hairline = 0.0;
  vec2 dirs[4] = vec2[4](vec2(1., 0.), vec2(-1., 0.), vec2(0., 1.), vec2(0., -1.));
  for (int i = 0; i < 4; i++) {
    Spot q = spotAt(dirs[i]);
    outline = max(outline, stepTo(c, q, px));
    if (contours <= 0.0 && !q.sky) hairline = max(hairline, max(fold(c, q, dirs[i]), brink(c, q, dirs[i])));
  }
  if (contours <= 0.0) hairline = max(hairline, max(joint(c, vec2(1., 0.)), joint(c, vec2(0., 1.))));
  // Open space behind an edge gives it the heavy pen; a dense screen needs every pen wider.
  float reach = outline > 0.0 ? 0.0 : stroke;
  for (int i = 0; i < 8 && reach > 0.0; i++) {
    float a = float(i) * 0.7853982;
    vec2 dir = vec2(cos(a), sin(a));
    if (stepTo(c, spotAt(dir * 1.6 * stroke), px * 1.6 * stroke) > 1.0) outline = 2.0;
    else if (stroke >= 1.5 && stepTo(c, spotAt(dir * stroke), px * stroke) > 0.0) outline = max(outline, 1.0);
  }

  // Shadow is hatched, not greyed. Along x + y + z the lines fall at 45 degrees on every wall and floor.
  float spacing = px * levelDistance * 9.0 * stroke;
  float shade = 1.0 - smoothstep(0.16, 0.42, tone);
  float deep = 1.0 - smoothstep(0.04, 0.16, tone);
  float lines = hatch(world.x + world.y + world.z, spacing) * shade * 0.34;
  lines = max(lines, hatch(world.x - world.y + world.z, spacing) * deep * 0.34);
  vec3 sheet = PAPER * (1.0 - 0.055 * shade - 0.05 * deep);

  if (contours > 0.0) {
    float level = world.y / contours;
    float crowd = fwidth(level);
    float thin = ruled(level, crowd, stroke) * (1.0 - smoothstep(0.12, 0.3, crowd));
    float index = ruled(level * 0.2, crowd * 0.2, stroke * 1.5) * (1.0 - smoothstep(0.6, 1.4, crowd));
    lines = max(lines * 0.7, max(thin * 0.45, index * 0.8));
  }
  // Far things are drawn lighter, as with a harder pencil.
  float air = mix(1.0, 0.45, smoothstep(1.5, 12.0, away));
  float ink = max(outline > 1.0 ? 1.0 : outline * 0.9, hairline * 0.72);
  ink = max(ink, lines) * air;
  return mix(sheet, INK, ink);
}

uniform sampler2D wires;
/** The triangles the picture is made of, on lightly shaded facets. */
vec3 triangles() {
  Spot c = spotAt(vec2(0.0));
  float line = min(texture(wires, vUv).a, 1.0);
  // Where triangles crowd into a solid patch they step back, so the ones that can be told apart carry the picture.
  float crowd = textureLod(wires, vUv, 3.0 + log2(stroke)).a;
  line *= mix(1.0, 0.38, smoothstep(0.2, 0.75, crowd));
  vec3 up = mat3(toLevel) * c.n / levelDistance;
  float side = dot(normalize(up + 1e-6), normalize(vec3(-0.35, 0.8, 0.48)));
  vec3 sheet = c.sky ? NIGHT : NIGHT + 0.075 * (0.55 + 0.45 * side);
  float away = c.sky ? 1.0 : -c.p.z;
  return mix(sheet, vec3(0.929, 0.929, 0.918), line * mix(0.72, 0.4, smoothstep(1.0, 12.0, away)));
}
`;
