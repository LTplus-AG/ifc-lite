/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The hour, shared by the site and city levels so the sun never jumps between them.
 * The clock is 0 at the site's rest pose (first light), 1 at the city's (morning) and 2 at the building's.
 */
import { Color, Vector3 } from 'three';

interface Hour {
  clock: number;
  /** Degrees above the horizon, and compass bearing in the building's axes (0 is +y, 90 is +x). */
  elevation: number;
  compass: number;
  sun: [number, number, number];
  zenith: [number, number, number];
  horizon: [number, number, number];
  /** Light around the sun, low in the sky. */
  glow: [number, number, number];
  /** Skylight on a flat open surface. */
  ambient: [number, number, number];
  mist: number;
  lamps: number;
}

/**
 * Scene-linear. The last row is the light the building level is baked in, times its exposure: anchors.json, compass 205,
 * elevation 30.
 */
const HOURS: readonly Hour[] = [
  { clock: -1, elevation: -9, compass: 96, sun: [0, 0, 0], zenith: [0.0012, 0.0022, 0.007], horizon: [0.004, 0.006, 0.014], glow: [0, 0, 0], ambient: [0.0022, 0.0034, 0.0085], mist: 0.35, lamps: 1 },
  { clock: -0.45, elevation: -5, compass: 99, sun: [0, 0, 0], zenith: [0.004, 0.009, 0.03], horizon: [0.022, 0.028, 0.05], glow: [0.10, 0.035, 0.012], ambient: [0.011, 0.016, 0.034], mist: 0.8, lamps: 1 },
  { clock: 0, elevation: 2.4, compass: 104, sun: [3.6, 1.30, 0.42], zenith: [0.030, 0.062, 0.16], horizon: [0.145, 0.165, 0.25], glow: [0.95, 0.36, 0.10], ambient: [0.060, 0.082, 0.145], mist: 0.85, lamps: 0.8 },
  { clock: 0.35, elevation: 7.5, compass: 103, sun: [3.7, 2.25, 1.15], zenith: [0.07, 0.135, 0.30], horizon: [0.40, 0.42, 0.47], glow: [0.85, 0.52, 0.27], ambient: [0.15, 0.19, 0.27], mist: 0.1, lamps: 0 },
  { clock: 1, elevation: 16, compass: 100, sun: [4.0, 3.25, 2.35], zenith: [0.10, 0.20, 0.44], horizon: [0.52, 0.60, 0.69], glow: [0.45, 0.36, 0.26], ambient: [0.27, 0.33, 0.43], mist: 0, lamps: 0 },
  { clock: 2, elevation: 30, compass: 205, sun: [2.66, 2.48, 2.2], zenith: [0.11, 0.23, 0.50], horizon: [0.56, 0.66, 0.78], glow: [0.3, 0.27, 0.22], ambient: [0.20, 0.25, 0.31], mist: 0, lamps: 0 },
];

export class Daylight {
  readonly toSun = new Vector3();
  readonly sun = new Color();
  readonly zenith = new Color();
  readonly horizon = new Color();
  readonly glow = new Color();
  readonly ambient = new Color();
  elevation = 0;
  mist = 0;
  lamps = 0;

  constructor() {
    this.set(0);
  }

  set(clock: number): this {
    const c = Math.min(2, Math.max(-1, clock));
    const next = Math.max(1, HOURS.findIndex((hour) => hour.clock >= c));
    const [a, b] = [HOURS[next - 1], HOURS[next]];
    const k = (c - a.clock) / (b.clock - a.clock);
    const mix = (x: number, y: number): number => x + (y - x) * k;
    const blend = (into: Color, x: [number, number, number], y: [number, number, number]): void => {
      into.setRGB(mix(x[0], y[0]), mix(x[1], y[1]), mix(x[2], y[2]));
    };
    blend(this.sun, a.sun, b.sun);
    blend(this.zenith, a.zenith, b.zenith);
    blend(this.horizon, a.horizon, b.horizon);
    blend(this.glow, a.glow, b.glow);
    blend(this.ambient, a.ambient, b.ambient);
    this.elevation = mix(a.elevation, b.elevation);
    this.mist = mix(a.mist, b.mist);
    this.lamps = mix(a.lamps, b.lamps);
    const bearing = (mix(a.compass, b.compass) * Math.PI) / 180;
    const rise = (this.elevation * Math.PI) / 180;
    this.toSun.set(Math.sin(bearing) * Math.cos(rise), Math.sin(rise), -Math.cos(bearing) * Math.cos(rise));
    return this;
  }
}

export interface DaylightUniforms {
  [name: string]: { value: unknown };
}

/** Uniform objects to share between materials: they follow `day` without copying. */
export function daylightUniforms(day: Daylight, unit: number): DaylightUniforms {
  return {
    toSun: { value: day.toSun },
    sunLight: { value: day.sun },
    zenith: { value: day.zenith },
    horizon: { value: day.horizon },
    glow: { value: day.glow },
    ambient: { value: day.ambient },
    sunElevation: { value: 0 },
    mistAmount: { value: 0 },
    lampLight: { value: 0 },
    clockTime: { value: 0 },
    /** 0 to 1: how far the haze of the building level lies on everything already. */
    afternoon: { value: 0 },
    /** Kilometres per level unit. */
    toKm: { value: unit / 1000 },
  };
}

/** Sky, distance haze and valley mist. Everything in kilometres, Y up, heights above the parcel. */
export const DAYLIGHT_GLSL = /* glsl */ `
uniform vec3 toSun, sunLight, zenith, horizon, glow, ambient;
uniform float sunElevation, mistAmount, lampLight, clockTime, toKm, afternoon;
/** HAZE of levels/building/materials.ts times the exposure of that level. */
const vec3 AFTERNOON = vec3(0.933, 1.120, 1.381);

vec3 skyColour(vec3 ray) {
  float up = max(ray.y, 0.0);
  float side = dot(normalize(ray.xz + 1e-5), normalize(toSun.xz));
  float toward = 0.5 + 0.5 * side;
  float dawn = smoothstep(-7.5, -2.0, sunElevation) * (1.0 - smoothstep(4.0, 13.0, sunElevation));
  // Three layers: the bright line of the horizon, the band above it, and the deep sky.
  vec3 upper = mix(horizon * mix(vec3(0.62, 0.80, 1.12), vec3(0.60, 0.72, 0.92), dawn), zenith, 1.0 - exp(-up * mix(4.2, 11.0, dawn)));
  vec3 line = horizon * mix(0.85, 1.12, toward) * mix(vec3(1.0), vec3(1.0, 0.76, 0.50), dawn) + glow * (0.10 + 0.09 * dawn + 0.55 * toward * toward);
  vec3 colour = mix(line, upper, 1.0 - exp(-up * mix(22.0 + 16.0 * dawn, 13.0 + 9.0 * dawn, toward)));
  // The rose belt between the bright line and the deep blue, opposite a low sun.
  float belt = (up - 0.050) / 0.040;
  colour += vec3(0.040, 0.013, 0.014) * exp(-belt * belt) * (1.0 - toward) * dawn;
  float close = max(dot(ray, normalize(toSun + vec3(0.0, 0.015, 0.0))), 0.0);
  return colour + glow * (0.55 * pow(close, 9.0) + 1.3 * pow(close, 260.0)) * exp(-up * 6.0);
}

/** What deep lake water gives back of the light that enters it. */
vec3 deepWater() {
  return vec3(0.0065, 0.0190, 0.0240) * (ambient * 1.25 + sunLight * max(toSun.y, 0.0) * 0.8);
}

/**
 * The sun's path on a lake: how many waves too small to draw lean just so that they mirror it into the eye (Cox and
 * Munk's bell curve of slopes). wave is the slope that is drawn, spread the variance of the rest.
 */
float sunOnWater(vec3 ray, vec2 wave, float spread) {
  vec3 halfway = normalize(toSun - ray);
  float upright = max(halfway.y, 0.05);
  vec2 lean = halfway.xz / upright - wave;
  float mirrors = exp(-dot(lean, lean) / (2.0 * spread)) / (6.2832 * spread);
  float grazing = 0.02 + 0.98 * pow(1.0 - clamp(dot(halfway, toSun), 0.0, 1.0), 5.0);
  // Rolls off instead of clipping, so the path keeps its grain where it is brightest.
  float light = 0.785 * grazing * mirrors / (pow(upright, 4.0) * max(0.16, -ray.y));
  return 0.62 * light / (light + 0.9);
}

/** The colour distance ends in, for rays that meet neither land nor sky. */
vec3 farAir(vec3 ray, float height) {
  // At dawn the far air is lit by the blue above it, not by the orange line behind it.
  float early = 1.0 - smoothstep(4.0, 13.0, sunElevation);
  vec3 veil = skyColour(normalize(vec3(ray.x, 0.012 + 0.085 * early, ray.z)));
  // Air close to the ground lies in shade until the sun is up, so it is bluer and darker than the sky line.
  veil = mix(veil, ambient * vec3(1.25, 1.45, 1.75), 0.45 * (1.0 - smoothstep(0.5, 3.0, height)));
  // From space the night has no glow of its own.
  return veil * mix(1.0, 0.10, smoothstep(40.0, 220.0, cameraPosition.y * toKm));
}

/** Light lost and gained between the eye and a point: thin blue air above a layer of haze. */
vec3 clearAir(vec3 colour, vec3 eye, vec3 at) {
  vec3 path = at - eye;
  float far = length(path);
  vec3 ray = path / max(far, 1e-4);
  float h0 = eye.y + 0.44, h1 = at.y + 0.44, dh = h1 - h0;
  float hazeH = 1.15, airH = 7.6;
  float haze = abs(dh) < 1e-3 ? exp(-h0 / hazeH) : hazeH * (exp(-h0 / hazeH) - exp(-h1 / hazeH)) / dh;
  float air = abs(dh) < 1e-3 ? exp(-h0 / airH) : airH * (exp(-h0 / airH) - exp(-h1 / airH)) / dh;
  vec3 loss = far * (vec3(0.0042, 0.0098, 0.0225) * air + vec3(0.0215, 0.0225, 0.0235) * haze);
  vec3 keep = exp(-loss);
  return colour * keep + farAir(ray, at.y) * (1.0 - keep);
}

/** The same with the building's haze over it, as veil() in levels/building/materials.ts has it. */
vec3 aerial(vec3 colour, vec3 eye, vec3 at) {
  return mix(clearAir(colour, eye, at), AFTERNOON, afternoon * 0.85 * (1.0 - exp(-max(0.0, distance(eye, at) - 0.045) / 2.5)));
}
`;

/** For water only, and for fragment shaders only: it reads blurred copies of a picture. */
export const FLASHES_GLSL = /* glsl */ `
/**
 * Grain for the sun's path: single flashes a pixel or two wide at any distance. p in metres, pixel the metres one pixel
 * covers, ahead the way the camera looks over the water. Mean about 0.3, peaks above 1.
 */
float flashes(sampler2D noise, vec2 p, float pixel, vec2 ahead, float t) {
  float octave = log2(max(pixel, 0.02));
  float low = floor(octave);
  // Seen at a slant, water is squeezed along the view: cells as deep as they look wide.
  vec2 q = vec2(p.x * -ahead.y + p.y * ahead.x, dot(p, ahead) * 0.27);
  float sum = 0.0;
  for (int i = 0; i < 2; i++) {
    float size = 700.0 * exp2(low + float(i));
    vec2 a = q / size + vec2(t * 0.0009, t * 0.0005), b = q.yx / (size * 0.83) - vec2(t * 0.0007, t * 0.0011);
    float ripple = texture2D(noise, a).g - texture2D(noise, a, 2.5).g + texture2D(noise, b).r - texture2D(noise, b, 2.5).r;
    sum += (0.07 + 1.5 * smoothstep(0.015, 0.11, ripple)) * (i == 0 ? 1.0 - (octave - low) : octave - low);
  }
  return sum;
}
`;
