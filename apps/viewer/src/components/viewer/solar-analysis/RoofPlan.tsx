/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import { useTranslation } from '@/i18n';
import { PlainButton } from '@/components/ui/plain-button';
import { coversPoint } from './roof-coverage';
import { colour } from '@/lib/solar-analysis/metrics';
import { patch, useAnalysis } from '@/lib/solar-analysis/session';
import type { Metric, Study, Surface } from '@/lib/solar-analysis/types';

// Whole pixels round up, so the canvas can reach slightly past the face.
function planSize(face: Surface) {
  const scale=800/Math.max(face.width,face.height);
  return {scale, width:Math.max(1,Math.ceil(face.width*scale)), height:Math.max(1,Math.ceil(face.height*scale))};
}
function draw(canvas: HTMLCanvasElement, study: Study, face: Surface, metric: Metric, range: [number,number], panels: boolean, cell: number|null) {
  const ctx=canvas.getContext('2d');
  const values=face.values[metric];
  if (!ctx || !values) return;
  const {scale,width,height}=planSize(face);
  canvas.width=width;
  canvas.height=height;
  ctx.setTransform(scale,0,0,-scale,0,canvas.height);
  ctx.beginPath();
  const t=face.triangles;
  for(let i=0;i<t.length;i+=6) {
    ctx.moveTo(t[i],t[i+1]);ctx.lineTo(t[i+2],t[i+3]);ctx.lineTo(t[i+4],t[i+5]);ctx.closePath();
  }
  ctx.clip();
  const d=face.cellSize ?? study.options.step;
  values.forEach((value,i)=>{
    if (!(face.areas[i]>0)) return;
    ctx.fillStyle='rgb('+colour(value,range).join(',')+')';
    ctx.fillRect(i%face.nx*d,Math.floor(i/face.nx)*d,d+1/scale,d+1/scale);
  });
  ctx.lineWidth=2/scale;
  if(panels) for(const p of study.placements) {
    if(p.key!==face.key)continue;
    ctx.fillStyle='rgba(16,35,65,.7)';ctx.strokeStyle='#fff';
    ctx.fillRect(p.x,p.y,p.width,p.height);ctx.strokeRect(p.x,p.y,p.width,p.height);
  }
  if(cell!==null){
    ctx.strokeStyle='#111';ctx.lineWidth=4/scale;
    ctx.strokeRect(cell%face.nx*d,Math.floor(cell/face.nx)*d,d,d);
  }
}
export function RoofPlan({study,face,metric,range,caption}:{study:Study;face:Surface;metric:Metric;range:[number,number];caption:string}) {
  const {t}=useTranslation();
  const cell=useAnalysis(s=>s.cell);
  const panels=useAnalysis(s=>s.panels);
  const paint=useCallback((canvas:HTMLCanvasElement|null)=>{
    if(canvas)draw(canvas,study,face,metric,range,panels,cell);
  },[study,face,metric,range,panels,cell]);
  return <figure className="min-w-0 flex-1">
    <figcaption className="truncate py-1" title={caption}>{caption}</figcaption>
    <PlainButton className="flex w-full justify-center rounded bg-muted p-1" aria-label={t('solarAnalysis.cell')}
      onKeyDown={e=>{
        const offset=({ArrowLeft:-1,ArrowRight:1,ArrowUp:face.nx,ArrowDown:-face.nx} as Record<string,number>)[e.key];
        if(!offset)return;
        e.preventDefault();
        const start=cell??face.areas.findIndex(n=>n>0);
        const horizontal=e.key==='ArrowLeft'||e.key==='ArrowRight';
        for(let i=start+offset;i>=0 && i<face.areas.length;i+=offset){
          if(horizontal && Math.floor(i/face.nx)!==Math.floor(start/face.nx))break;
          if(face.areas[i]){patch({cell:i});break;}
        }
      }}
      onClick={e=>{
        const canvas=e.currentTarget.querySelector('canvas');
        if(!canvas)return;
        if (!e.detail) {
          if (cell === null || !face.areas[cell]) {
            const first = face.areas.findIndex(n => n > 0);
            if (first >= 0) patch({cell:first});
          }
          return;
        }
        const rect=canvas.getBoundingClientRect();
        if(rect.width<=0 || rect.height<=0 || e.clientX<rect.left || e.clientX>=rect.right ||
          e.clientY<rect.top || e.clientY>=rect.bottom)return;
        const plan=planSize(face);
        const u=(e.clientX-rect.left)/rect.width*plan.width/plan.scale;
        const v=(rect.bottom-e.clientY)/rect.height*plan.height/plan.scale;
        if (!coversPoint(face.triangles, u, v)) return;
        const step=face.cellSize ?? study.options.step;
        const x=Math.floor(u/step), y=Math.floor(v/step);
        const index=x+y*face.nx;
        if(x>=0 && x<face.nx && face.areas[index]) patch({cell:index, pick:{x:u,y:v}});
      }}>
      <canvas className="h-auto max-h-52 w-auto max-w-full cursor-crosshair" ref={paint}/>
    </PlainButton>
  </figure>;
}
