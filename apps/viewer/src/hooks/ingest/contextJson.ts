/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export type ContextJsonKind = 'cityjson' | 'context-source';

/** Shared complete-body admission: generic JSON/IFCX is not a CityJSON model. */
export function contextJsonKind(value: unknown): ContextJsonKind | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  if ('type' in value && value.type === 'IfcLiteContextSource') return 'context-source';
  return 'type' in value && value.type === 'CityJSON' && 'version' in value && typeof value.version === 'string'
    && 'CityObjects' in value && typeof value.CityObjects === 'object' && value.CityObjects !== null && !Array.isArray(value.CityObjects)
    && 'vertices' in value && Array.isArray(value.vertices) ? 'cityjson' : null;
}

/** A bounded prefix hint, never a second model parser. Read only root-level type
 * strings, ignoring nested properties and braces/quotes inside escaped strings.
 * The authoritative decoder still validates the complete source. */
function rootType(prefix: string): ContextJsonKind | null {
  let depth=0, start=-1, escaped=false, key:string|null=null, token:string|null=null, value=false;
  for(let i=0;i<prefix.length;i++) {
    const c=prefix[i];
    if(start>=0) {
      if(escaped)escaped=false;
      else if(c==='\\')escaped=true;
      else if(c==='"') {
        if(depth===1) {
          let decoded:unknown;
          try {decoded=JSON.parse(prefix.slice(start,i+1));}
          catch {return null;} // malformed string: authoritative decoder owns refusal
          token=typeof decoded==='string'?decoded:null;
          if(value&&key==='type')return token==='CityJSON'?'cityjson':token==='IfcLiteContextSource'?'context-source':null;
        }
        start=-1;
      }
      continue;
    }
    if(c==='"'){start=i;continue;}
    if(c==='{'||c==='[')depth++;
    else if(c==='}'||c===']')depth--;
    else if(depth===1&&c===':'){key=token;value=true;token=null;}
    else if(depth===1&&c===','){key=null;token=null;value=false;}
  }
  return null;
}

/** Route JSON by source content; .json names alone never select CityJSON. */
export async function contextModelFormat(file: File, head: ArrayBuffer): Promise<ContextJsonKind | 'citygml' | null> {
  if(/\.gml$/i.test(file.name))return 'citygml';
  const decode=(bytes:ArrayBuffer)=>new TextDecoder().decode(bytes);
  if(!decode(head).trimStart().startsWith('{'))return null;
  const prefix=file.size>head.byteLength?await file.slice(0,64*1024).arrayBuffer():head;
  if(file.size<=prefix.byteLength) {
    try {return contextJsonKind(JSON.parse(decode(prefix)));}
    catch {return rootType(decode(prefix));}
  }
  return rootType(decode(prefix)) ?? (/\.city\.json$/i.test(file.name) ? 'cityjson' : null);
}
