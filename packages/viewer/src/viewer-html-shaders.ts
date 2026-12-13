/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Inline client script sections 1–2 for the standalone CLI WebGL 2 viewer:
 * 4x4 matrix math, WebGL2 canvas/context setup, main/grid/pick GLSL shaders,
 * program linking, and unit-quad ground-grid VAO.
 */

export const VIEWER_HTML_SHADERS_SCRIPT = `// ═══════════════════════════════════════════════════════════════════
// 1. MATH UTILITIES
// ═══════════════════════════════════════════════════════════════════
const mat4 = {
  create() { const m = new Float32Array(16); m[0]=m[5]=m[10]=m[15]=1; return m; },
  perspective(fov, aspect, near, far) {
    const f = 1/Math.tan(fov/2), nf = 1/(near-far), m = new Float32Array(16);
    m[0]=f/aspect; m[5]=f; m[10]=(far+near)*nf; m[11]=-1; m[14]=2*far*near*nf;
    return m;
  },
  lookAt(eye, center, up) {
    const m = new Float32Array(16);
    let zx=eye[0]-center[0], zy=eye[1]-center[1], zz=eye[2]-center[2];
    let len = 1/Math.sqrt(zx*zx+zy*zy+zz*zz+1e-10); zx*=len; zy*=len; zz*=len;
    let xx=up[1]*zz-up[2]*zy, xy=up[2]*zx-up[0]*zz, xz=up[0]*zy-up[1]*zx;
    len = Math.sqrt(xx*xx+xy*xy+xz*xz);
    if(len>1e-10){len=1/len; xx*=len; xy*=len; xz*=len;}
    let yx=zy*xz-zz*xy, yy=zz*xx-zx*xz, yz=zx*xy-zy*xx;
    m[0]=xx;m[1]=yx;m[2]=zx;m[4]=xy;m[5]=yy;m[6]=zy;m[8]=xz;m[9]=yz;m[10]=zz;
    m[12]=-(xx*eye[0]+xy*eye[1]+xz*eye[2]);
    m[13]=-(yx*eye[0]+yy*eye[1]+yz*eye[2]);
    m[14]=-(zx*eye[0]+zy*eye[1]+zz*eye[2]);
    m[15]=1;
    return m;
  },
  multiply(a, b) {
    const m = new Float32Array(16);
    for(let i=0;i<4;i++) for(let j=0;j<4;j++){
      m[j*4+i]=a[i]*b[j*4]+a[4+i]*b[j*4+1]+a[8+i]*b[j*4+2]+a[12+i]*b[j*4+3];
    }
    return m;
  },
  invert(a) {
    const m = new Float32Array(16);
    const a00=a[0],a01=a[1],a02=a[2],a03=a[3],a10=a[4],a11=a[5],a12=a[6],a13=a[7];
    const a20=a[8],a21=a[9],a22=a[10],a23=a[11],a30=a[12],a31=a[13],a32=a[14],a33=a[15];
    const b00=a00*a11-a01*a10,b01=a00*a12-a02*a10,b02=a00*a13-a03*a10;
    const b03=a01*a12-a02*a11,b04=a01*a13-a03*a11,b05=a02*a13-a03*a12;
    const b06=a20*a31-a21*a30,b07=a20*a32-a22*a30,b08=a20*a33-a23*a30;
    const b09=a21*a32-a22*a31,b10=a21*a33-a23*a31,b11=a22*a33-a23*a32;
    let det=b00*b11-b01*b10+b02*b09+b03*b08-b04*b07+b05*b06;
    if(Math.abs(det)<1e-10) return m;
    det=1/det;
    m[0]=(a11*b11-a12*b10+a13*b09)*det; m[1]=(a02*b10-a01*b11-a03*b09)*det;
    m[2]=(a31*b05-a32*b04+a33*b03)*det; m[3]=(a22*b04-a21*b05-a23*b03)*det;
    m[4]=(a12*b08-a10*b11-a13*b07)*det; m[5]=(a00*b11-a02*b08+a03*b07)*det;
    m[6]=(a32*b02-a30*b05-a33*b01)*det; m[7]=(a20*b05-a22*b02+a23*b01)*det;
    m[8]=(a10*b10-a11*b08+a13*b06)*det; m[9]=(a01*b08-a00*b10-a03*b06)*det;
    m[10]=(a30*b04-a31*b02+a33*b00)*det; m[11]=(a21*b02-a20*b04-a23*b00)*det;
    m[12]=(a11*b07-a10*b09-a12*b06)*det; m[13]=(a00*b09-a01*b07+a02*b06)*det;
    m[14]=(a31*b01-a30*b03-a32*b00)*det; m[15]=(a20*b03-a21*b01+a22*b00)*det;
    return m;
  },
  transpose(a) {
    const m = new Float32Array(16);
    m[0]=a[0];m[1]=a[4];m[2]=a[8];m[3]=a[12];
    m[4]=a[1];m[5]=a[5];m[6]=a[9];m[7]=a[13];
    m[8]=a[2];m[9]=a[6];m[10]=a[10];m[11]=a[14];
    m[12]=a[3];m[13]=a[7];m[14]=a[11];m[15]=a[15];
    return m;
  },
};

// ═══════════════════════════════════════════════════════════════════
// 2. WEBGL SETUP
// ═══════════════════════════════════════════════════════════════════
const canvas = document.getElementById('c');
const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
if (!gl) { document.getElementById('loading-text').textContent = 'WebGL 2 not supported'; throw new Error('No WebGL2'); }

function resize() {
  const dpr = Math.min(window.devicePixelRatio, 2);
  const w = canvas.clientWidth * dpr, h = canvas.clientHeight * dpr;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w; canvas.height = h;
    gl.viewport(0, 0, w, h);
  }
}
window.addEventListener('resize', resize);
resize();

// ── Main shader with edge detection + section plane ──
const VS = \`#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec4 aCol;
uniform mat4 uMVP;
uniform mat4 uNormMat;
out vec3 vNorm;
out vec4 vCol;
out vec3 vWorldPos;
void main(){
  gl_Position = uMVP * vec4(aPos, 1.0);
  vNorm = mat3(uNormMat) * aNorm;
  vCol = aCol;
  vWorldPos = aPos;
}\`;

const FS = \`#version 300 es
precision highp float;
in vec3 vNorm;
in vec4 vCol;
in vec3 vWorldPos;
uniform vec4 uSectionPlane;
uniform int uSectionEnabled;
uniform float uEdgeStrength;
out vec4 fragColor;
void main(){
  // Section plane clipping
  if(uSectionEnabled == 1){
    if(dot(vWorldPos, uSectionPlane.xyz) > uSectionPlane.w) discard;
  }
  if(vCol.a < 0.01) discard;
  vec3 n = normalize(vNorm);

  // Three-point lighting for architectural quality
  vec3 keyDir = normalize(vec3(0.4, 0.9, 0.3));
  vec3 fillDir = normalize(vec3(-0.6, 0.3, -0.4));
  vec3 rimDir = normalize(vec3(0.0, -0.5, -0.8));
  float key = abs(dot(n, keyDir)) * 0.55;
  float fill = abs(dot(n, fillDir)) * 0.25;
  float rim = pow(max(0.0, 1.0 - abs(dot(n, rimDir))), 3.0) * 0.15;
  float ambient = 0.28;
  float light = ambient + key + fill + rim;

  // Edge detection via normal discontinuity (dFdx/dFdy)
  vec3 ndx = dFdx(vNorm);
  vec3 ndy = dFdy(vNorm);
  float edgeFactor = length(ndx) + length(ndy);
  float edge = smoothstep(0.1, 0.6, edgeFactor * uEdgeStrength);

  vec3 litColor = vCol.rgb * min(light, 1.0);
  // Darken edges for architectural line effect
  litColor = mix(litColor, litColor * 0.35, edge * 0.7);

  fragColor = vec4(litColor, vCol.a);
}\`;

// ── Grid shader ──
const GRID_VS = \`#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
uniform mat4 uMVP;
uniform float uGridY;
uniform float uGridExtent;
out vec3 vWorldPos;
void main(){
  vec3 wp = vec3(aPos.x * uGridExtent, uGridY, aPos.y * uGridExtent);
  gl_Position = uMVP * vec4(wp, 1.0);
  vWorldPos = wp;
}\`;

const GRID_FS = \`#version 300 es
precision highp float;
in vec3 vWorldPos;
uniform float uGridScale;
uniform float uGridExtent;
out vec4 fragColor;
void main(){
  vec2 coord = vWorldPos.xz / uGridScale;
  vec2 grid = abs(fract(coord - 0.5) - 0.5) / fwidth(coord);
  float line = min(grid.x, grid.y);
  float alpha = 1.0 - min(line, 1.0);
  // Major grid lines
  vec2 coordMajor = vWorldPos.xz / (uGridScale * 5.0);
  vec2 gridMajor = abs(fract(coordMajor - 0.5) - 0.5) / fwidth(coordMajor);
  float lineMajor = min(gridMajor.x, gridMajor.y);
  float alphaMajor = 1.0 - min(lineMajor, 1.0);
  alpha = max(alpha * 0.15, alphaMajor * 0.3);
  // Distance fade
  float dist = length(vWorldPos.xz);
  alpha *= smoothstep(uGridExtent, uGridExtent * 0.3, dist);
  if(alpha < 0.005) discard;
  fragColor = vec4(0.5, 0.5, 0.6, alpha);
}\`;

// ── Pick shader (encodes expressId per vertex, uploaded once) ──
const PICK_VS2 = \`#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 aPickCol;
uniform mat4 uMVP;
flat out vec4 vPickCol;
void main(){
  gl_Position = uMVP * vec4(aPos, 1.0);
  vPickCol = aPickCol;
}\`;

const PICK_FS2 = \`#version 300 es
precision highp float;
flat in vec4 vPickCol;
out vec4 fragColor;
void main(){
  fragColor = vPickCol;
}\`;

function compileShader(src, type) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    console.error('Shader error:', gl.getShaderInfoLog(s));
    return null;
  }
  return s;
}

function createProgram(vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compileShader(vs, gl.VERTEX_SHADER));
  gl.attachShader(p, compileShader(fs, gl.FRAGMENT_SHADER));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    console.error('Program error:', gl.getProgramInfoLog(p));
  }
  return p;
}

// Main program
const prog = createProgram(VS, FS);
const uMVP = gl.getUniformLocation(prog, 'uMVP');
const uNormMat = gl.getUniformLocation(prog, 'uNormMat');
const uSectionPlane = gl.getUniformLocation(prog, 'uSectionPlane');
const uSectionEnabled = gl.getUniformLocation(prog, 'uSectionEnabled');
const uEdgeStrength = gl.getUniformLocation(prog, 'uEdgeStrength');

// Grid program
const gridProg = createProgram(GRID_VS, GRID_FS);
const gMVP = gl.getUniformLocation(gridProg, 'uMVP');
const gGridY = gl.getUniformLocation(gridProg, 'uGridY');
const gGridScale = gl.getUniformLocation(gridProg, 'uGridScale');
const gGridExtent = gl.getUniformLocation(gridProg, 'uGridExtent');

// Pick program (uses per-vertex entity ID colors, uploaded once)
const pickProg = createProgram(PICK_VS2, PICK_FS2);
const pMVP = gl.getUniformLocation(pickProg, 'uMVP');

// Grid geometry (unit quad)
const gridVao = gl.createVertexArray();
gl.bindVertexArray(gridVao);
const gridBuf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, gridBuf);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, 1,1, -1,-1, 1,1, -1,1]), gl.STATIC_DRAW);
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
gl.bindVertexArray(null);

// Section plane state
let sectionEnabled = false;
let sectionPlane = [0, 1, 0, 0]; // normal xyz, distance w`;
