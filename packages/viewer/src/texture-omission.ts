/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Streaming STEP scanner that detects surface textures and UV coordinate maps
 * omitted by the lightweight WebGL 2 viewer (which renders flat per-vertex
 * colors only). Internal to `@ifc-lite/viewer-core`.
 */

export interface OmittedSurfaceTextureSummary {
  surfaceTextures: number;
  textureMaps: number;
  warning: string;
}

const HASH = 0x23; // '#'
const QUOTE = 0x27; // "'"
const LPAREN = 0x28; // '('
const STAR = 0x2a; // '*'
const SLASH = 0x2f; // '/'
const ZERO = 0x30; // '0'
const NINE = 0x39; // '9'
const EQ = 0x3d; // '='
const UPPER_A = 0x41; // 'A'
const UPPER_Z = 0x5a; // 'Z'
const UNDERSCORE = 0x5f; // '_'
const LOWER_A = 0x61; // 'a'
const LOWER_Z = 0x7a; // 'z'

const STATE_IDLE = 0;
const STATE_DIGITS = 1;
const STATE_WAIT_EQ = 2;
const STATE_WAIT_IDENT = 3;
const STATE_IDENT = 4;
const STATE_WAIT_LPAREN = 5;

const MAX_IDENT_LEN = 40;

const CONCRETE_SURFACE_TEXTURE_TYPES = new Set([
  'IFCPIXELTEXTURE',
  'IFCBLOBTEXTURE',
  'IFCIMAGETEXTURE',
]);
const STYLE_WITH_TEXTURES_TYPE = 'IFCSURFACESTYLEWITHTEXTURES';
const TEXTURE_MAP_TYPES = new Set([
  'IFCINDEXEDTRIANGLETEXTUREMAP',
  'IFCINDEXEDPOLYGONALTEXTUREMAP',
  'IFCTEXTUREMAP',
  'IFCTEXTURECOORDINATEGENERATOR',
]);
const UV_VERTEX_LIST_TYPE = 'IFCTEXTUREVERTEXLIST';

function isWhitespace(b: number): boolean {
  return b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x0c || b === 0x0b;
}

function isIdentStart(b: number): boolean {
  return (b >= UPPER_A && b <= UPPER_Z) || (b >= LOWER_A && b <= LOWER_Z) || b === UNDERSCORE;
}

function isIdentChar(b: number): boolean {
  return isIdentStart(b) || (b >= ZERO && b <= NINE);
}

function toUpperAsciiChar(b: number): string {
  return String.fromCharCode(b >= LOWER_A && b <= LOWER_Z ? b - 32 : b);
}

function formatOmittedTexturesWarning(surfaceTextures: number, textureMaps: number): string {
  const parts: string[] = [];
  if (surfaceTextures > 0) {
    parts.push(`${surfaceTextures} surface ${surfaceTextures === 1 ? 'texture' : 'textures'}`);
  }
  if (textureMaps > 0) {
    parts.push(`${textureMaps} texture ${textureMaps === 1 ? 'map' : 'maps'}`);
  }
  return `Lightweight viewer omits surface textures and UVs (${parts.join(', ')} detected); textured surfaces will render with flat vertex colors.`;
}

class StepTextureScanner {
  private inComment = false;
  private commentPrevStar = false;
  private inString = false;
  private prevSlash = false;
  private state = STATE_IDLE;
  private hasDigits = false;
  private ident = '';

  private concreteTextureCount = 0;
  private styleWithTexturesCount = 0;
  private textureMapCount = 0;
  private uvVertexListCount = 0;

  feed(chunk: Uint8Array): void {
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i];

      if (this.inComment) {
        if (this.commentPrevStar && b === SLASH) {
          this.inComment = false;
          this.commentPrevStar = false;
        } else {
          this.commentPrevStar = b === STAR;
        }
        continue;
      }

      if (this.inString) {
        if (b === QUOTE) {
          this.inString = false;
        }
        continue;
      }

      if (this.prevSlash) {
        this.prevSlash = false;
        if (b === STAR) {
          this.inComment = true;
          this.commentPrevStar = false;
          if (this.state === STATE_DIGITS) {
            this.state = this.hasDigits ? STATE_WAIT_EQ : STATE_IDLE;
          } else if (this.state === STATE_IDENT) {
            this.state = STATE_WAIT_LPAREN;
          }
          continue;
        }
        this.state = STATE_IDLE;
      }

      if (b === QUOTE) {
        this.inString = true;
        this.state = STATE_IDLE;
        continue;
      }

      if (b === SLASH) {
        this.prevSlash = true;
        continue;
      }

      this.stepToken(b);
    }
  }

  finish(): OmittedSurfaceTextureSummary | undefined {
    const surfaceTextures =
      this.concreteTextureCount > 0 ? this.concreteTextureCount : this.styleWithTexturesCount;
    const textureMaps =
      this.textureMapCount > 0 ? this.textureMapCount : this.uvVertexListCount;
    if (surfaceTextures === 0 && textureMaps === 0) {
      return undefined;
    }
    return {
      surfaceTextures,
      textureMaps,
      warning: formatOmittedTexturesWarning(surfaceTextures, textureMaps),
    };
  }

  private stepToken(b: number): void {
    switch (this.state) {
      case STATE_IDLE:
        if (b === HASH) {
          this.state = STATE_DIGITS;
          this.hasDigits = false;
        }
        return;

      case STATE_DIGITS:
        if (b >= ZERO && b <= NINE) {
          this.hasDigits = true;
        } else if (this.hasDigits && isWhitespace(b)) {
          this.state = STATE_WAIT_EQ;
        } else if (this.hasDigits && b === EQ) {
          this.state = STATE_WAIT_IDENT;
        } else {
          this.resetTo(b);
        }
        return;

      case STATE_WAIT_EQ:
        if (isWhitespace(b)) return;
        if (b === EQ) {
          this.state = STATE_WAIT_IDENT;
        } else {
          this.resetTo(b);
        }
        return;

      case STATE_WAIT_IDENT:
        if (isWhitespace(b)) return;
        if (isIdentStart(b)) {
          this.ident = toUpperAsciiChar(b);
          this.state = STATE_IDENT;
        } else {
          this.resetTo(b);
        }
        return;

      case STATE_IDENT:
        if (isIdentChar(b)) {
          if (this.ident.length < MAX_IDENT_LEN) {
            this.ident += toUpperAsciiChar(b);
          }
        } else if (isWhitespace(b)) {
          this.state = STATE_WAIT_LPAREN;
        } else if (b === LPAREN) {
          this.recordEntity(this.ident);
          this.state = STATE_IDLE;
        } else {
          this.resetTo(b);
        }
        return;

      case STATE_WAIT_LPAREN:
        if (isWhitespace(b)) return;
        if (b === LPAREN) {
          this.recordEntity(this.ident);
          this.state = STATE_IDLE;
        } else {
          this.resetTo(b);
        }
        return;
    }
  }

  private resetTo(b: number): void {
    if (b === HASH) {
      this.state = STATE_DIGITS;
      this.hasDigits = false;
    } else {
      this.state = STATE_IDLE;
    }
  }

  private recordEntity(ident: string): void {
    if (CONCRETE_SURFACE_TEXTURE_TYPES.has(ident)) {
      this.concreteTextureCount++;
    } else if (ident === STYLE_WITH_TEXTURES_TYPE) {
      this.styleWithTexturesCount++;
    } else if (TEXTURE_MAP_TYPES.has(ident)) {
      this.textureMapCount++;
    } else if (ident === UV_VERTEX_LIST_TYPE) {
      this.uvVertexListCount++;
    }
  }
}

export async function scanStepStreamForOmittedTextures(
  stream: AsyncIterable<Uint8Array | string>,
): Promise<OmittedSurfaceTextureSummary | undefined> {
  const scanner = new StepTextureScanner();
  for await (const chunk of stream) {
    scanner.feed(typeof chunk === 'string' ? Buffer.from(chunk, 'latin1') : chunk);
  }
  return scanner.finish();
}
