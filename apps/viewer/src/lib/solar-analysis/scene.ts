/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { SolarScene } from '@ifc-lite/wasm/solar';
import { civilDays } from './civil-days';
import type { Start } from './run';
import type { Building, ContextSettings, ContextView } from './surroundings-types';
import type { Face, CellValues } from './types';
import { compute } from './engine';
import { area } from './metrics';

function footprints(faces: Face[], lowest: Map<string, number>) {
  const bases: number[] = [];
  const polygons: number[][] = [];
  const tops: number[] = [];
  for (const {model, id, triangles, origin, u, v} of faces) {
    const base = lowest.get(`${model}:${id}`);
    if (base === undefined) throw new Error('Missing receiver elevations');
    for (let i=0; i<triangles.length; i+=6) {
      if (polygons.length >= 100_000) throw new Error('IFC footprint budget exceeded');
      const polygon: number[] = [];
      // Only suppress an OSM volume where the whole triangle reaches its top.
      let top = Infinity;
      for (let j=i; j<i+6; j+=2) {
        top = Math.min(top, origin[1]+u[1]*triangles[j]+v[1]*triangles[j+1]);
        for (const k of [0,2]) polygon.push(origin[k]+u[k]*triangles[j]+v[k]*triangles[j+1]);
      }
      polygons.push(polygon);
      // The fitted face plane can differ slightly from the input mesh.
      bases.push(Math.min(base, top));
      tops.push(top);
    }
  }
  return { polygons, tops, bases };
}

export class StudyScene {
  private readonly engine = new SolarScene();
  private readonly faces: Face[];
  private readonly roofs: ReturnType<typeof footprints>;
  private view?: ContextView;
  private mesh: number[] = [];

  constructor(private readonly job: Start) {
    try {
      const lowest = new Map<string, number>();
      for (const {triangles,...meta} of job.sources) {
        if (meta.receiver) {
          const key = `${meta.model}:${meta.id}`;
          let base = lowest.get(key) ?? Infinity;
          for (let i = 1; i < triangles.length; i += 3) base = Math.min(base, triangles[i]);
          lowest.set(key, base);
        }
        this.engine.add(JSON.stringify({...meta,triangles:[]}), triangles);
      }
      job.sources = [];
      this.faces = JSON.parse(this.engine.review(job.options.step));
      this.roofs = footprints(this.faces, lowest);
    } catch (error) {
      this.engine.free();
      throw error;
    }
  }

  free() { this.engine.free(); }
  get reviewed() { return this.view !== undefined; }

  review(settings: ContextSettings) {
    this.view = undefined;
    const { site } = this.job.options;
    const { terrain, osm, settings: acquired, latitude, longitude } = this.job.snapshot;
    if (latitude !== site.latitude || longitude !== site.longitude) {
      throw new Error('Site changed. Refresh surroundings first.');
    }
    for (const key of ['radius', 'terrainRadius', 'horizonRadius'] as const) {
      if (settings[key] !== acquired[key]) throw new Error('Coverage changed. Refresh surroundings first.');
    }
    const { origin } = settings;
    const observerHeight = this.faces.reduce((sum,f)=>sum+f.origin[1]+(f.u[1]*f.width+f.v[1]*f.height)/2,0)
      / Math.max(1,this.faces.length) - origin[1];
    const { triangles, horizon, distant } = compute<{triangles:number[];horizon:number[];distant:number[]}>('terrain',
      {...terrain, ...site, origin, observerHeight});

    const buildings = compute<Building[]>('buildings', {
      ...site, ...settings, osm: JSON.parse(osm), ground:terrain.near,
      footprints:this.roofs.polygons, footprintTops:this.roofs.tops, footprintBases:this.roofs.bases,
    });
    this.mesh = triangles.concat(distant);
    const view = this.view = {buildings,horizon,observerHeight,roofs:this.roofs.polygons};
    return {view, preview:this.faces.map(f=>({
      key:f.key,id:f.id,name:f.name,area:area(f),cells:f.areas.filter(a=>a>0).length,
    }))};
  }

  run(keys:string[], progress:(fraction:number)=>void) {
    if (!this.view) throw new Error('Review surroundings first');
    const add = (model:string, triangles:number[]) => {
      if (triangles.length) this.engine.add(JSON.stringify({id:0,model,guid:'',name:model,receiver:false,triangles:[]}),triangles);
    };
    for (const b of this.view.buildings) add('@osm',b.triangles);
    add('@terrain',this.mesh);
    const {options} = this.job;
    const result: CellValues[] = JSON.parse(this.engine.calculate(JSON.stringify(keys),
      JSON.stringify({...options,days:civilDays(options)}),progress));
    const selected = new Set(keys);
    return this.faces.filter(f=>selected.has(f.key)).map((f,i)=>({...f,values:result[i]}));
  }
}
