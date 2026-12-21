"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { computeRotatedBounds, type PlacedItem } from "@/lib/plate-nesting";
import {
  buildRotatedPlacedPixels,
  checkPlateCollisions,
  type CollisionReport,
} from "@/lib/plate-nesting-engine";
import {
  Compass,
  ZoomIn,
  ZoomOut,
  Eye,
  Tag,
  Palette,
  Move,
  RotateCw,
} from "lucide-react";

const HALOT_RESIN_RGB: [number, number, number] = [0.08, 0.50, 0.76]; // Azul resina clássico do Halot Box
const SELECTED_RESIN_RGB: [number, number, number] = [0.14, 0.78, 0.96];
const ERROR_RESIN_RGB: [number, number, number] = [0.92, 0.22, 0.34];

const PATIENT_RESIN_PALETTE: Array<[number, number, number]> = [
  [0.09, 0.55, 0.80], // azul halot
  [0.14, 0.65, 0.76], // ciano dental
  [0.16, 0.66, 0.54], // verde menta
  [0.44, 0.48, 0.84], // índigo suave
  [0.78, 0.58, 0.22], // âmbar resina
  [0.74, 0.38, 0.62], // rosa gengiva
  [0.24, 0.56, 0.86], // azul royal
  [0.14, 0.64, 0.66], // turquesa
  [0.30, 0.68, 0.44], // esmeralda
  [0.80, 0.46, 0.26], // coral
  [0.58, 0.42, 0.82], // lilás
  [0.64, 0.66, 0.24], // oliva claro
];

/* ============================================================================
 * Matemática 3D enxuta (Column-Major Mat4 — compatível 1:1 com WebGL / GLSL)
 * ============================================================================ */

function mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function mat4Invert(a: Float32Array): Float32Array | null {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) return null;
  const invDet = 1.0 / det;

  const out = new Float32Array(16);
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * invDet;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * invDet;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * invDet;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * invDet;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * invDet;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * invDet;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * invDet;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * invDet;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * invDet;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * invDet;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * invDet;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * invDet;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * invDet;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * invDet;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * invDet;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * invDet;
  return out;
}

function mat4Perspective(fovRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1.0 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

function mat4LookAt(
  eye: [number, number, number],
  center: [number, number, number],
  up: [number, number, number]
): Float32Array {
  let fx = center[0] - eye[0];
  let fy = center[1] - eye[1];
  let fz = center[2] - eye[2];
  const fLen = Math.hypot(fx, fy, fz) || 1;
  fx /= fLen;
  fy /= fLen;
  fz /= fLen;

  let sx = fy * up[2] - fz * up[1];
  let sy = fz * up[0] - fx * up[2];
  let sz = fx * up[1] - fy * up[0];
  const sLen = Math.hypot(sx, sy, sz) || 1;
  sx /= sLen;
  sy /= sLen;
  sz /= sLen;

  const ux = sy * fz - sz * fy;
  const uy = sz * fx - sx * fz;
  const uz = sx * fy - sy * fx;

  const out = new Float32Array(16);
  out[0] = sx;
  out[1] = ux;
  out[2] = -fx;
  out[3] = 0;
  out[4] = sy;
  out[5] = uy;
  out[6] = -fy;
  out[7] = 0;
  out[8] = sz;
  out[9] = uz;
  out[10] = -fz;
  out[11] = 0;
  out[12] = -(sx * eye[0] + sy * eye[1] + sz * eye[2]);
  out[13] = -(ux * eye[0] + uy * eye[1] + uz * eye[2]);
  out[14] = fx * eye[0] + fy * eye[1] + fz * eye[2];
  out[15] = 1;
  return out;
}

/**
 * Matriz modelo exata 1:1 com `buildPositionedStl` / `rotPt(x, y, angleDeg)` + `(tx, ty, tz)`.
 */
function mat4Placement(angleDeg: number, tx: number, ty: number, tz: number): Float32Array {
  const norm = ((angleDeg % 360) + 360) % 360;
  let c: number;
  let s: number;
  if (norm === 0) {
    c = 1;
    s = 0;
  } else if (norm === 90) {
    c = 0;
    s = 1;
  } else if (norm === 180) {
    c = -1;
    s = 0;
  } else if (norm === 270) {
    c = 0;
    s = -1;
  } else {
    const rad = (angleDeg * Math.PI) / 180;
    c = Math.cos(rad);
    s = Math.sin(rad);
  }

  const m = new Float32Array(16);
  m[0] = c;
  m[1] = -s;
  m[2] = 0;
  m[3] = 0;
  m[4] = s;
  m[5] = c;
  m[6] = 0;
  m[7] = 0;
  m[8] = 0;
  m[9] = 0;
  m[10] = 1;
  m[11] = 0;
  m[12] = tx;
  m[13] = ty;
  m[14] = tz;
  m[15] = 1;
  return m;
}

/** Matriz de rotação horária em Z em torno do ponto `(cx, cy)` no plano da mesa (O(1) na GPU!). */
function mat4RotateAboutPointZ(cx: number, cy: number, deltaDeg: number): Float32Array {
  const rad = (deltaDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return mat4Placement(deltaDeg, cx - c * cx - s * cy, cy + s * cx - c * cy, 0);
}

const IDENTITY_MAT4 = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

function projectPoint3D(
  vp: Float32Array,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number
): { sx: number; sy: number; visible: boolean } {
  const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
  const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
  const cz = vp[2] * x + vp[6] * y + vp[10] * z + vp[14];
  const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  if (cw <= 0.001) return { sx: 0, sy: 0, visible: false };
  const ndcX = cx / cw;
  const ndcY = cy / cw;
  const ndcZ = cz / cw;
  return {
    sx: (ndcX * 0.5 + 0.5) * w,
    sy: (0.5 - ndcY * 0.5) * h,
    visible: ndcZ >= -1 && ndcZ <= 1 && ndcX >= -1.15 && ndcX <= 1.15 && ndcY >= -1.15 && ndcY <= 1.15,
  };
}

/** Interseção exata de raio de tela `(clientX, clientY)` com o plano horizontal `Z = zPlane`. */
function unprojectRayToPlaneZ(
  invVp: Float32Array,
  mx: number,
  my: number,
  cssW: number,
  cssH: number,
  zPlane: number
): { x: number; y: number } | null {
  const ndcX = (mx / cssW) * 2 - 1;
  const ndcY = 1 - (my / cssH) * 2;

  const transformClip = (zClip: number) => {
    const x = invVp[0] * ndcX + invVp[4] * ndcY + invVp[8] * zClip + invVp[12];
    const y = invVp[1] * ndcX + invVp[5] * ndcY + invVp[9] * zClip + invVp[13];
    const z = invVp[2] * ndcX + invVp[6] * ndcY + invVp[10] * zClip + invVp[14];
    const w = invVp[3] * ndcX + invVp[7] * ndcY + invVp[11] * zClip + invVp[15];
    if (Math.abs(w) < 1e-8) return null;
    return { x: x / w, y: y / w, z: z / w };
  };

  const nearPt = transformClip(-1);
  const farPt = transformClip(1);
  if (!nearPt || !farPt) return null;

  const dz = farPt.z - nearPt.z;
  if (Math.abs(dz) < 1e-5) return null;
  const t = (zPlane - nearPt.z) / dz;
  if (t <= 0) return null;

  return {
    x: nearPt.x + t * (farPt.x - nearPt.x),
    y: nearPt.y + t * (farPt.y - nearPt.y),
  };
}

/* ============================================================================
 * Shaders GLSL — Estúdio Odontológico Estilo Halot Box (WebGL2 + WebGL1 OES)
 * ============================================================================ */

function buildMeshShaders(isWebGL2: boolean, hasDerivatives: boolean) {
  if (isWebGL2) {
    return {
      vs: `#version 300 es
        precision highp float;
        layout(location = 0) in vec3 aPosition;
        uniform mat4 uModel;
        uniform mat4 uViewProj;
        out vec3 vWorldPos;
        void main() {
          vec4 wp = uModel * vec4(aPosition, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = uViewProj * wp;
        }`,
      fs: `#version 300 es
        precision highp float;
        in vec3 vWorldPos;
        uniform vec3 uColor;
        uniform vec3 uCameraPos;
        uniform float uSelected;
        uniform float uIsPlate;
        out vec4 fragColor;
        void main() {
          vec3 rawN = cross(dFdx(vWorldPos), dFdy(vWorldPos));
          float nLen = length(rawN);
          vec3 N = nLen > 1e-8 ? (rawN / nLen) : vec3(0.0, 0.0, 1.0);
          vec3 V = normalize(uCameraPos - vWorldPos);
          if (dot(N, V) < 0.0) N = -N;

          vec3 keyDir = normalize(V * 0.55 + vec3(-0.35, -0.35, 0.86));
          vec3 fillDir = normalize(vec3(0.70, 0.55, 0.45));
          vec3 backDir = normalize(vec3(-0.45, 0.75, 0.48));

          float diffKey = max(dot(N, keyDir), 0.0);
          float diffFill = max(dot(N, fillDir), 0.0);
          float diffBack = max(dot(N, backDir), 0.0);

          vec3 H = normalize(keyDir + V);
          float spec = pow(max(dot(N, H), 0.0), mix(44.0, 16.0, uIsPlate));
          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);

          float hemi = N.z * 0.5 + 0.5;
          float bedAO = mix(mix(0.76, 1.0, smoothstep(0.0, 2.4, vWorldPos.z)), 1.0, uIsPlate);

          vec3 ambient = uColor * mix(0.22, 0.42, hemi);
          vec3 diffuse = uColor * (diffKey * 0.74 + diffFill * 0.22 + diffBack * 0.14);
          vec3 specular = vec3(0.76, 0.92, 1.0) * (spec * mix(0.36, 0.06, uIsPlate));
          vec3 rimColor = mix(vec3(0.22, 0.76, 1.0), vec3(0.88, 0.98, 1.0), uSelected);
          vec3 rim = rimColor * (fresnel * mix(0.22 + uSelected * 0.24, 0.04, uIsPlate));

          vec3 col = (ambient + diffuse) * bedAO + specular + rim;
          col = col / (col + vec3(0.34)) * 1.26;
          fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
        }`,
      pickFs: `#version 300 es
        precision highp float;
        uniform vec3 uPickColor;
        out vec4 fragColor;
        void main() {
          fragColor = vec4(uPickColor, 1.0);
        }`,
      lineVs: `#version 300 es
        precision highp float;
        layout(location = 0) in vec3 aPosition;
        layout(location = 1) in vec4 aColor;
        uniform mat4 uViewProj;
        out vec4 vColor;
        void main() {
          vColor = aColor;
          gl_Position = uViewProj * vec4(aPosition, 1.0);
        }`,
      lineFs: `#version 300 es
        precision highp float;
        in vec4 vColor;
        out vec4 fragColor;
        void main() {
          fragColor = vColor;
        }`,
    };
  }

  return {
    vs: `
      precision highp float;
      attribute vec3 aPosition;
      uniform mat4 uModel;
      uniform mat4 uViewProj;
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = uModel * vec4(aPosition, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = uViewProj * wp;
      }`,
    fs: `
      ${hasDerivatives ? "#extension GL_OES_standard_derivatives : enable" : ""}
      precision highp float;
      varying vec3 vWorldPos;
      uniform vec3 uColor;
      uniform vec3 uCameraPos;
      uniform float uSelected;
      uniform float uIsPlate;
      void main() {
        vec3 N = vec3(0.0, 0.0, 1.0);
        ${
          hasDerivatives
            ? `vec3 rawN = cross(dFdx(vWorldPos), dFdy(vWorldPos));
               float nLen = length(rawN);
               if (nLen > 1e-8) N = rawN / nLen;`
            : ""
        }
        vec3 V = normalize(uCameraPos - vWorldPos);
        if (dot(N, V) < 0.0) N = -N;
        vec3 keyDir = normalize(V * 0.55 + vec3(-0.35, -0.35, 0.86));
        vec3 fillDir = normalize(vec3(0.70, 0.55, 0.45));
        float diffKey = max(dot(N, keyDir), 0.0);
        float diffFill = max(dot(N, fillDir), 0.0);
        vec3 H = normalize(keyDir + V);
        float spec = pow(max(dot(N, H), 0.0), mix(44.0, 16.0, uIsPlate));
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);
        float hemi = N.z * 0.5 + 0.5;
        float bedAO = mix(mix(0.76, 1.0, smoothstep(0.0, 2.4, vWorldPos.z)), 1.0, uIsPlate);
        vec3 col = (uColor * mix(0.22, 0.42, hemi) + uColor * (diffKey * 0.74 + diffFill * 0.26)) * bedAO
                 + vec3(0.76, 0.92, 1.0) * (spec * mix(0.36, 0.06, uIsPlate))
                 + mix(vec3(0.22, 0.76, 1.0), vec3(0.88, 0.98, 1.0), uSelected) * (fresnel * mix(0.22 + uSelected * 0.24, 0.04, uIsPlate));
        col = col / (col + vec3(0.34)) * 1.26;
        gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }`,
    pickFs: `
      precision highp float;
      uniform vec3 uPickColor;
      void main() {
        gl_FragColor = vec4(uPickColor, 1.0);
      }`,
    lineVs: `
      precision highp float;
      attribute vec3 aPosition;
      attribute vec4 aColor;
      uniform mat4 uViewProj;
      varying vec4 vColor;
      void main() {
        vColor = aColor;
        gl_Position = uViewProj * vec4(aPosition, 1.0);
      }`,
    lineFs: `
      precision highp float;
      varying vec4 vColor;
      void main() {
        gl_FragColor = vColor;
      }`,
  };
}

function compileProgram(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  vsSrc: string,
  fsSrc: string
): WebGLProgram | null {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  if (!vs || !fs) return null;
  gl.shaderSource(vs, vsSrc);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.shaderSource(fs, fsSrc);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function createBoxTriangles(w: number, d: number, z0: number, z1: number): Float32Array {
  const v = [
    [0, 0, z0], [w, 0, z0], [w, d, z0], [0, d, z0],
    [0, 0, z1], [w, 0, z1], [w, d, z1], [0, d, z1],
  ];
  const faces = [
    [0, 2, 1], [0, 3, 2],
    [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5],
    [2, 3, 7], [2, 7, 6],
    [3, 0, 4], [3, 4, 7],
  ];
  const out = new Float32Array(faces.length * 9);
  let o = 0;
  for (const [a, b, c] of faces) {
    out[o++] = v[a][0]; out[o++] = v[a][1]; out[o++] = v[a][2];
    out[o++] = v[b][0]; out[o++] = v[b][1]; out[o++] = v[b][2];
    out[o++] = v[c][0]; out[o++] = v[c][1]; out[o++] = v[c][2];
  }
  return out;
}

function fmtTriangleCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(".", ",")}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

/** Constrói geometria 3D dinâmica do gizmo (anel de rotação + marcações de grau + setas XY + guias de alinhamento). */
function buildSelectedGizmoLines(
  cx: number,
  cy: number,
  ringR: number,
  liveAngleDeg: number,
  plateW: number,
  plateD: number,
  hasError: boolean,
  activeMode: "idle" | "move" | "rotate"
): { positions: Float32Array; colors: Float32Array; handleX: number; handleY: number } {
  const pos: number[] = [];
  const col: number[] = [];
  const push = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    r: number,
    g: number,
    b: number,
    a: number
  ) => {
    pos.push(ax, ay, az, bx, by, bz);
    col.push(r, g, b, a, r, g, b, a);
  };

  const zRing = 0.45;
  const rMain = hasError ? 0.98 : activeMode === "rotate" ? 0.30 : 0.16;
  const gMain = hasError ? 0.36 : activeMode === "rotate" ? 0.92 : 0.84;
  const bMain = hasError ? 0.48 : 0.98;

  // Anel principal de rotação 360° (64 segmentos lisos) + anel externo de brilho sutil
  const segs = 64;
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    push(
      cx + Math.cos(a0) * ringR,
      cy + Math.sin(a0) * ringR,
      zRing,
      cx + Math.cos(a1) * ringR,
      cy + Math.sin(a1) * ringR,
      zRing,
      rMain,
      gMain,
      bMain,
      activeMode === "rotate" ? 0.98 : 0.86
    );
    const rOuter = ringR + 0.8;
    push(
      cx + Math.cos(a0) * rOuter,
      cy + Math.sin(a0) * rOuter,
      zRing - 0.03,
      cx + Math.cos(a1) * rOuter,
      cy + Math.sin(a1) * rOuter,
      zRing - 0.03,
      rMain,
      gMain,
      bMain,
      0.28
    );
  }

  // Marcações de grau (a cada 15°, maiores a cada 90° — giram junto com a peça!)
  const rotOffsetRad = -(liveAngleDeg * Math.PI) / 180;
  for (let k = 0; k < 24; k++) {
    const isCardinal = k % 6 === 0;
    const ang = rotOffsetRad + (k * Math.PI) / 12;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const inner = ringR - (isCardinal ? 3.2 : 1.5);
    const outer = ringR + (isCardinal ? 1.8 : 0.7);
    push(
      cx + ca * inner,
      cy + sa * inner,
      zRing + 0.02,
      cx + ca * outer,
      cy + sa * outer,
      zRing + 0.02,
      isCardinal ? 1.0 : rMain,
      isCardinal ? 1.0 : gMain,
      isCardinal ? 1.0 : bMain,
      isCardinal ? 0.92 : 0.45
    );
  }

  // Ponto da alça interativa ↻ sobre o anel (acompanha o giro em tempo real!)
  const handleRad = Math.PI * 0.5 + rotOffsetRad;
  const handleX = cx + Math.cos(handleRad) * ringR;
  const handleY = cy + Math.sin(handleRad) * ringR;

  // Raio visual do centro até a alça quando estiver girando
  if (activeMode === "rotate") {
    push(cx, cy, zRing + 0.05, handleX, handleY, zRing + 0.05, 1.0, 1.0, 1.0, 0.82);
  }

  // 4 setinhas XY ao redor do anel (indicando arraste livre na chapa)
  const arrowBase = ringR + 2.8;
  const arrowTip = ringR + 7.2;
  const wing = 2.0;
  const dirs: Array<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const arrowAlpha = activeMode === "move" ? 0.96 : 0.58;
  for (const [dx, dy] of dirs) {
    const px = -dy;
    const py = dx;
    const bx = cx + dx * arrowBase;
    const by = cy + dy * arrowBase;
    const tx = cx + dx * arrowTip;
    const ty = cy + dy * arrowTip;
    push(bx, by, zRing, tx, ty, zRing, rMain, gMain, bMain, arrowAlpha);
    push(
      tx,
      ty,
      zRing,
      tx - dx * wing + px * wing * 0.7,
      ty - dy * wing + py * wing * 0.7,
      zRing,
      rMain,
      gMain,
      bMain,
      arrowAlpha
    );
    push(
      tx,
      ty,
      zRing,
      tx - dx * wing - px * wing * 0.7,
      ty - dy * wing - py * wing * 0.7,
      zRing,
      rMain,
      gMain,
      bMain,
      arrowAlpha
    );
  }

  // Guias laser sutis de alinhamento durante arraste na mesa
  if (activeMode === "move") {
    push(0, cy, 0.28, plateW, cy, 0.28, rMain, gMain, bMain, 0.42);
    push(cx, 0, 0.28, cx, plateD, 0.28, rMain, gMain, bMain, 0.42);
  }

  return {
    positions: new Float32Array(pos),
    colors: new Float32Array(col),
    handleX,
    handleY,
  };
}

interface GpuMeshCache {
  sourceRef: Float32Array;
  vbo: WebGLBuffer;
  vertexCount: number;
}

interface BoundsCacheEntry {
  sourceRef: Float32Array;
  angle: number;
  bounds: ReturnType<typeof computeRotatedBounds>;
}

interface LabelDescriptor {
  id: string;
  text: string;
  color: string;
  selected: boolean;
  hasError: boolean;
  locked: boolean;
}

interface LiveTransform3D {
  mode: "move" | "rotate";
  id: string;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  moved: boolean;
  // Move
  grabZ: number;
  startWorldX: number;
  startWorldY: number;
  origX: number;
  origY: number;
  dxMm: number;
  dyMm: number;
  // Rotate
  centerX: number;
  centerY: number;
  lastPointerAngleRad: number;
  accumRad: number;
  origAngleDeg: number;
  deltaAngleDeg: number;
}

interface CameraAnim {
  startMs: number;
  durationMs: number;
  from: { azimuth: number; elevation: number; distance: number; panX: number; panY: number };
  to: { azimuth: number; elevation: number; distance: number; panX: number; panY: number };
}

export interface PlateWebGLViewProps {
  plateW: number;
  plateD: number;
  gap: number;
  margin: number;
  placed: PlacedItem[];
  trianglesById: Map<string, Float32Array>;
  displayLabelById: Map<string, string>;
  lockedIds: Set<string>;
  selectedId: string | null;
  collisions: CollisionReport;
  maxModelZ: number;
  onSelect: (id: string | null) => void;
  onMovePiece: (id: string, x: number, y: number) => void;
  onRotatePiece: (id: string, deltaDeg: number) => void;
  onSetPieceAngle: (id: string, angleDeg: number) => void;
}

export function PlateWebGLView({
  plateW,
  plateD,
  gap,
  margin,
  placed,
  trianglesById,
  displayLabelById,
  lockedIds,
  selectedId,
  collisions,
  maxModelZ,
  onSelect,
  onMovePiece,
  onRotatePiece,
  onSetPieceAngle,
}: PlateWebGLViewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frontElRef = useRef<HTMLDivElement>(null);
  const rotateKnobElRef = useRef<HTMLButtonElement>(null);
  const liveHudElRef = useRef<HTMLDivElement>(null);
  const labelElMapRef = useRef(new Map<string, HTMLButtonElement>());

  const glRef = useRef<WebGLRenderingContext | WebGL2RenderingContext | null>(null);
  const programsRef = useRef<{
    mesh: WebGLProgram;
    pick: WebGLProgram;
    line: WebGLProgram;
    meshPosLoc: number;
    pickPosLoc: number;
    linePosLoc: number;
    lineColLoc: number;
    uMeshViewProj: WebGLUniformLocation | null;
    uMeshModel: WebGLUniformLocation | null;
    uMeshCameraPos: WebGLUniformLocation | null;
    uMeshColor: WebGLUniformLocation | null;
    uMeshSelected: WebGLUniformLocation | null;
    uMeshIsPlate: WebGLUniformLocation | null;
    uPickViewProj: WebGLUniformLocation | null;
    uPickModel: WebGLUniformLocation | null;
    uPickColor: WebGLUniformLocation | null;
    uLineViewProj: WebGLUniformLocation | null;
  } | null>(null);

  const meshCacheRef = useRef(new Map<string, GpuMeshCache>());
  const fallbackBoxCacheRef = useRef(new Map<string, GpuMeshCache>());
  const boundsCacheRef = useRef(new Map<string, BoundsCacheEntry>());
  const plateGeomRef = useRef<{
    key: string;
    plateVbo: WebGLBuffer;
    plateVerts: number;
    linePosVbo: WebGLBuffer;
    lineColVbo: WebGLBuffer;
    lineVerts: number;
  } | null>(null);
  const gizmoVboRef = useRef<{ pos: WebGLBuffer; col: WebGLBuffer } | null>(null);
  const pickFboRef = useRef<{
    fbo: WebGLFramebuffer;
    tex: WebGLTexture;
    depth: WebGLRenderbuffer;
    w: number;
    h: number;
  } | null>(null);

  // Câmera em ref para 60–120 FPS sem re-renders React
  const cameraRef = useRef({
    azimuth: -0.32,
    elevation: 0.70,
    distance: 1.0,
    panX: 0,
    panY: 0,
  });
  const camAnimRef = useRef<CameraAnim | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastVpRef = useRef<Float32Array | null>(null);
  const lastInvVpRef = useRef<Float32Array | null>(null);

  // Estado interativo ao vivo de mover/girar modelos em 3D (ZERO re-render durante arraste!)
  const liveTransformRef = useRef<LiveTransform3D | null>(null);
  const liveCollisionRef = useRef<CollisionReport | null>(null);
  const lastCollisionCheckRef = useRef<number>(0);

  // Interação de câmera (órbita / pan)
  const camDragRef = useRef<{
    mode: "orbit" | "pan";
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null>(null);

  const [interactionMode, setInteractionMode] = useState<"edit" | "camera">("edit");
  const [colorMode, setColorMode] = useState<"halot" | "patient">("halot");
  const [showLabels, setShowLabels] = useState<boolean>(true);
  const [cursorKind, setCursorKind] = useState<"orbit" | "move" | "rotate" | "dragging">("orbit");
  const [webglError, setWebglError] = useState<string | null>(null);

  // Refs espelhados para callbacks nativos (wheel / pointer) sempre verem valores atuais
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const onRotatePieceRef = useRef(onRotatePiece);
  onRotatePieceRef.current = onRotatePiece;

  const labelDescriptors = useMemo<LabelDescriptor[]>(() => {
    return placed.map((p, idx) => {
      const hasError = collisions.collidingIds.has(p.id) || collisions.outOfBoundsIds.has(p.id);
      const isSelected = p.id === selectedId;
      const rgb = hasError
        ? ERROR_RESIN_RGB
        : isSelected
        ? SELECTED_RESIN_RGB
        : colorMode === "halot"
        ? HALOT_RESIN_RGB
        : PATIENT_RESIN_PALETTE[idx % PATIENT_RESIN_PALETTE.length];
      return {
        id: p.id,
        text: displayLabelById.get(p.id) || p.label || `M${idx + 1}`,
        color: `rgb(${Math.round(rgb[0] * 255)}, ${Math.round(rgb[1] * 255)}, ${Math.round(rgb[2] * 255)})`,
        selected: isSelected,
        hasError,
        locked: lockedIds.has(p.id),
      };
    });
  }, [placed, collisions, selectedId, colorMode, displayLabelById, lockedIds]);

  const totalTriangles = useMemo(() => {
    let sum = 0;
    for (const p of placed) {
      const tris = trianglesById.get(p.id);
      if (tris && tris.length >= 9) sum += Math.floor(tris.length / 9);
    }
    return sum;
  }, [placed, trianglesById]);

  // Inicializa contexto WebGL2 (com fallback WebGL1) uma única vez
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let isWebGL2 = true;
    let gl: WebGLRenderingContext | WebGL2RenderingContext | null = canvas.getContext("webgl2", {
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });

    if (!gl) {
      isWebGL2 = false;
      gl =
        canvas.getContext("webgl", { antialias: true, alpha: false }) ||
        (canvas.getContext("experimental-webgl") as WebGLRenderingContext | null);
    }

    if (!gl) {
      setWebglError("Seu navegador não ativou aceleração 3D (WebGL). Use o modo 2D.");
      return;
    }

    const hasDeriv = isWebGL2 || !!gl.getExtension("OES_standard_derivatives");
    const shaders = buildMeshShaders(isWebGL2, hasDeriv);
    const meshProg = compileProgram(gl, shaders.vs, shaders.fs);
    const pickProg = compileProgram(gl, shaders.vs, shaders.pickFs);
    const lineProg = compileProgram(gl, shaders.lineVs, shaders.lineFs);

    if (!meshProg || !pickProg || !lineProg) {
      setWebglError("Falha ao compilar shaders 3D.");
      return;
    }

    glRef.current = gl;
    gizmoVboRef.current = {
      pos: gl.createBuffer()!,
      col: gl.createBuffer()!,
    };
    programsRef.current = {
      mesh: meshProg,
      pick: pickProg,
      line: lineProg,
      meshPosLoc: gl.getAttribLocation(meshProg, "aPosition"),
      pickPosLoc: gl.getAttribLocation(pickProg, "aPosition"),
      linePosLoc: gl.getAttribLocation(lineProg, "aPosition"),
      lineColLoc: gl.getAttribLocation(lineProg, "aColor"),
      uMeshViewProj: gl.getUniformLocation(meshProg, "uViewProj"),
      uMeshModel: gl.getUniformLocation(meshProg, "uModel"),
      uMeshCameraPos: gl.getUniformLocation(meshProg, "uCameraPos"),
      uMeshColor: gl.getUniformLocation(meshProg, "uColor"),
      uMeshSelected: gl.getUniformLocation(meshProg, "uSelected"),
      uMeshIsPlate: gl.getUniformLocation(meshProg, "uIsPlate"),
      uPickViewProj: gl.getUniformLocation(pickProg, "uViewProj"),
      uPickModel: gl.getUniformLocation(pickProg, "uModel"),
      uPickColor: gl.getUniformLocation(pickProg, "uPickColor"),
      uLineViewProj: gl.getUniformLocation(lineProg, "uViewProj"),
    };

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setWebglError("Contexto 3D (WebGL) foi suspenso pelo navegador. Alterne para 2D e volte para 3D.");
    };
    canvas.addEventListener("webglcontextlost", handleContextLost);

    const currentMeshCache = meshCacheRef.current;
    const currentFallbackCache = fallbackBoxCacheRef.current;
    const currentBoundsCache = boundsCacheRef.current;

    return () => {
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      currentMeshCache.forEach((entry) => {
        gl!.deleteBuffer(entry.vbo);
      });
      currentMeshCache.clear();
      currentFallbackCache.forEach((entry) => {
        gl!.deleteBuffer(entry.vbo);
      });
      currentFallbackCache.clear();
      currentBoundsCache.clear();
      if (plateGeomRef.current) {
        gl!.deleteBuffer(plateGeomRef.current.plateVbo);
        gl!.deleteBuffer(plateGeomRef.current.linePosVbo);
        gl!.deleteBuffer(plateGeomRef.current.lineColVbo);
        plateGeomRef.current = null;
      }
      if (gizmoVboRef.current) {
        gl!.deleteBuffer(gizmoVboRef.current.pos);
        gl!.deleteBuffer(gizmoVboRef.current.col);
        gizmoVboRef.current = null;
      }
      if (pickFboRef.current) {
        gl!.deleteFramebuffer(pickFboRef.current.fbo);
        gl!.deleteTexture(pickFboRef.current.tex);
        gl!.deleteRenderbuffer(pickFboRef.current.depth);
        pickFboRef.current = null;
      }
      gl!.deleteProgram(meshProg);
      gl!.deleteProgram(pickProg);
      gl!.deleteProgram(lineProg);
      glRef.current = null;
      programsRef.current = null;
    };
  }, []);

  // Libera VBOs da GPU imediatamente quando modelos são removidos da mesa
  useEffect(() => {
    const gl = glRef.current;
    if (!gl) return;
    const activeIds = new Set(placed.map((p) => p.id));
    meshCacheRef.current.forEach((entry, id) => {
      if (!activeIds.has(id) && !trianglesById.has(id)) {
        gl.deleteBuffer(entry.vbo);
        meshCacheRef.current.delete(id);
        boundsCacheRef.current.delete(id);
      }
    });
    fallbackBoxCacheRef.current.forEach((entry, key) => {
      const id = key.split("|")[0];
      if (!activeIds.has(id)) {
        gl.deleteBuffer(entry.vbo);
        fallbackBoxCacheRef.current.delete(key);
      }
    });
  }, [placed, trianglesById]);

  const ensurePlateGeometry = useCallback(
    (gl: WebGLRenderingContext | WebGL2RenderingContext) => {
      const wallH = Math.max(45, Math.min(100, Math.round((maxModelZ || 22) * 1.8)));
      const key = `${plateW}|${plateD}|${margin}|${wallH}`;
      if (plateGeomRef.current && plateGeomRef.current.key === key) {
        return plateGeomRef.current;
      }
      if (plateGeomRef.current) {
        gl.deleteBuffer(plateGeomRef.current.plateVbo);
        gl.deleteBuffer(plateGeomRef.current.linePosVbo);
        gl.deleteBuffer(plateGeomRef.current.lineColVbo);
      }

      const plateTris = createBoxTriangles(plateW, plateD, -2.15, -0.15);
      const plateVbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, plateVbo);
      gl.bufferData(gl.ARRAY_BUFFER, plateTris, gl.STATIC_DRAW);

      const pos: number[] = [];
      const col: number[] = [];
      const pushLine = (
        ax: number,
        ay: number,
        az: number,
        bx: number,
        by: number,
        bz: number,
        r: number,
        g: number,
        b: number,
        a: number
      ) => {
        pos.push(ax, ay, az, bx, by, bz);
        col.push(r, g, b, a, r, g, b, a);
      };

      const zGrid = -0.04;
      for (let gx = 10; gx < plateW; gx += 10) {
        const major = gx % 50 === 0;
        pushLine(gx, 0, zGrid, gx, plateD, zGrid, 0.56, 0.66, 0.78, major ? 0.34 : 0.14);
      }
      for (let gy = 10; gy < plateD; gy += 10) {
        const major = gy % 50 === 0;
        pushLine(0, gy, zGrid, plateW, gy, zGrid, 0.56, 0.66, 0.78, major ? 0.34 : 0.14);
      }

      pushLine(0, 0, 0, plateW, 0, 0, 0.55, 0.65, 0.78, 0.80);
      pushLine(plateW, 0, 0, plateW, plateD, 0, 0.55, 0.65, 0.78, 0.80);
      pushLine(plateW, plateD, 0, 0, plateD, 0, 0.55, 0.65, 0.78, 0.80);
      pushLine(0, plateD, 0, 0, 0, 0, 0.55, 0.65, 0.78, 0.80);

      const x0 = margin;
      const y0 = margin;
      const x1 = plateW - margin;
      const y1 = plateD - margin;
      pushLine(x0, y0, 0.02, x1, y0, 0.02, 0.14, 0.78, 0.96, 0.62);
      pushLine(x1, y0, 0.02, x1, y1, 0.02, 0.14, 0.78, 0.96, 0.62);
      pushLine(x1, y1, 0.02, x0, y1, 0.02, 0.14, 0.78, 0.96, 0.62);
      pushLine(x0, y1, 0.02, x0, y0, 0.02, 0.14, 0.78, 0.96, 0.62);

      pushLine(0, 0, 0, 0, 0, wallH, 0.42, 0.52, 0.66, 0.22);
      pushLine(plateW, 0, 0, plateW, 0, wallH, 0.42, 0.52, 0.66, 0.22);
      pushLine(plateW, plateD, 0, plateW, plateD, wallH, 0.42, 0.52, 0.66, 0.22);
      pushLine(0, plateD, 0, 0, plateD, wallH, 0.42, 0.52, 0.66, 0.22);

      const axLen = 22;
      pushLine(0, 0, 0.25, axLen, 0, 0.25, 0.96, 0.20, 0.24, 1.0);
      pushLine(0, 0, 0.25, 0, axLen, 0.25, 0.18, 0.88, 0.36, 1.0);
      pushLine(0, 0, 0.25, 0, 0, axLen + 0.25, 0.20, 0.54, 1.0, 1.0);

      const linePosVbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, linePosVbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pos), gl.STATIC_DRAW);

      const lineColVbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, lineColVbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(col), gl.STATIC_DRAW);

      const built = {
        key,
        plateVbo,
        plateVerts: Math.floor(plateTris.length / 3),
        linePosVbo,
        lineColVbo,
        lineVerts: pos.length / 3,
      };
      plateGeomRef.current = built;
      return built;
    },
    [plateW, plateD, margin, maxModelZ]
  );

  const getMeshVbo = useCallback(
    (gl: WebGLRenderingContext | WebGL2RenderingContext, p: PlacedItem): GpuMeshCache => {
      const tris = trianglesById.get(p.id);
      if (tris && tris.length >= 9) {
        const cached = meshCacheRef.current.get(p.id);
        if (cached && cached.sourceRef === tris) return cached;
        if (cached) gl.deleteBuffer(cached.vbo);
        const vbo = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, tris, gl.STATIC_DRAW);
        const entry: GpuMeshCache = {
          sourceRef: tris,
          vbo,
          vertexCount: Math.floor(tris.length / 3),
        };
        meshCacheRef.current.set(p.id, entry);
        return entry;
      }

      const boxKey = `${p.id}|${p.placedW}|${p.placedD}`;
      const cachedBox = fallbackBoxCacheRef.current.get(boxKey);
      if (cachedBox) return cachedBox;
      const boxTris = createBoxTriangles(p.placedW, p.placedD, 0, 14);
      const vbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, boxTris, gl.STATIC_DRAW);
      const entry: GpuMeshCache = {
        sourceRef: boxTris,
        vbo,
        vertexCount: Math.floor(boxTris.length / 3),
      };
      fallbackBoxCacheRef.current.set(boxKey, entry);
      return entry;
    },
    [trianglesById]
  );

  // Calcula (com cache!) a matriz 3D base + aplica deslocamento/giro ao vivo em O(1) na GPU!
  const computePieceTransform = useCallback(
    (p: PlacedItem, live: LiveTransform3D | null) => {
      const tris = trianglesById.get(p.id);
      let baseMatrix: Float32Array;
      let topZ = 14;

      if (tris && tris.length >= 9) {
        let cached = boundsCacheRef.current.get(p.id);
        if (!cached || cached.sourceRef !== tris || cached.angle !== p.angle) {
          cached = {
            sourceRef: tris,
            angle: p.angle,
            bounds: computeRotatedBounds(tris, p.angle),
          };
          boundsCacheRef.current.set(p.id, cached);
        }
        const { bounds } = cached;
        const tx = p.x - bounds.minX;
        const ty = p.y - bounds.minY;
        const tz = -bounds.minZ;
        topZ = Math.max(10, bounds.maxZ - bounds.minZ);
        baseMatrix = mat4Placement(p.angle, tx, ty, tz);
      } else {
        baseMatrix = mat4Placement(0, p.x, p.y, 0);
      }

      const isLive = live !== null && live.id === p.id;
      if (!isLive) {
        return {
          matrix: baseMatrix,
          curX: p.x,
          curY: p.y,
          curCx: p.x + p.placedW * 0.5,
          curCy: p.y + p.placedD * 0.5,
          liveAngleDeg: p.angle,
          topZ,
        };
      }

      if (live.mode === "move") {
        const curX = live.origX + live.dxMm;
        const curY = live.origY + live.dyMm;
        const dxFromPlaced = curX - p.x;
        const dyFromPlaced = curY - p.y;
        const m = new Float32Array(baseMatrix);
        m[12] += dxFromPlaced;
        m[13] += dyFromPlaced;
        return {
          matrix: m,
          curX,
          curY,
          curCx: curX + p.placedW * 0.5,
          curCy: curY + p.placedD * 0.5,
          liveAngleDeg: p.angle,
          topZ,
        };
      }

      // Live 360° GPU rotation around the piece's exact world center!
      const rotM = mat4RotateAboutPointZ(live.centerX, live.centerY, live.deltaAngleDeg);
      const m = mat4Multiply(rotM, baseMatrix);
      return {
        matrix: m,
        curX: p.x,
        curY: p.y,
        curCx: live.centerX,
        curCy: live.centerY,
        liveAngleDeg: (((live.origAngleDeg + live.deltaAngleDeg) % 360) + 360) % 360,
        topZ,
      };
    },
    [trianglesById]
  );

  const computeSceneCamera = useCallback(
    (aspect: number) => {
      const cam = cameraRef.current;
      const baseRadius = Math.hypot(plateW, plateD) * 1.02;
      const r = Math.max(60, baseRadius * cam.distance);
      const targetX = plateW * 0.5 + cam.panX;
      const targetY = plateD * 0.5 + cam.panY;
      const targetZ = Math.max(6, (maxModelZ || 18) * 0.35);

      const cosE = Math.cos(cam.elevation);
      const sinE = Math.sin(cam.elevation);
      const eyeX = targetX + Math.sin(cam.azimuth) * cosE * r;
      const eyeY = targetY - Math.cos(cam.azimuth) * cosE * r;
      const eyeZ = targetZ + sinE * r;

      const proj = mat4Perspective((36 * Math.PI) / 180, aspect, 1.0, r * 8 + 500);
      const view = mat4LookAt([eyeX, eyeY, eyeZ], [targetX, targetY, targetZ], [0, 0, 1]);
      const vp = mat4Multiply(proj, view);
      return { vp, eye: [eyeX, eyeY, eyeZ] as [number, number, number] };
    },
    [plateW, plateD, maxModelZ]
  );

  // Render principal em GPU (WebGL — 100% dos triângulos sólidos + Gizmo 3D de mover/girar!)
  const renderScene = useCallback(() => {
    const canvas = canvasRef.current;
    const gl = glRef.current;
    const progs = programsRef.current;
    if (!canvas || !gl || !progs || !(plateW > 0 && plateD > 0)) return;

    // Avança animação suave de câmera (presets 3D/Topo/Frente/Lateral)
    const anim = camAnimRef.current;
    let needsMoreFrames = false;
    if (anim) {
      const elapsed = performance.now() - anim.startMs;
      const t = Math.min(1, elapsed / anim.durationMs);
      const ease = 1 - Math.pow(1 - t, 3);
      cameraRef.current.azimuth = anim.from.azimuth + (anim.to.azimuth - anim.from.azimuth) * ease;
      cameraRef.current.elevation = anim.from.elevation + (anim.to.elevation - anim.from.elevation) * ease;
      cameraRef.current.distance = anim.from.distance + (anim.to.distance - anim.from.distance) * ease;
      cameraRef.current.panX = anim.from.panX + (anim.to.panX - anim.from.panX) * ease;
      cameraRef.current.panY = anim.from.panY + (anim.to.panY - anim.from.panY) * ease;
      if (t >= 1) {
        camAnimRef.current = null;
      } else {
        needsMoreFrames = true;
      }
    }

    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(320, Math.round(rect.width || 900));
    const cssH = Math.max(320, Math.round(rect.height || 520));

    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, pxW, pxH);
    gl.clearColor(0.105, 0.122, 0.155, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);

    const { vp, eye } = computeSceneCamera(cssW / cssH);
    lastVpRef.current = vp;
    lastInvVpRef.current = mat4Invert(vp);

    const plateGeom = ensurePlateGeometry(gl);

    // 1. Chapa metálica sólida
    gl.useProgram(progs.mesh);
    gl.uniformMatrix4fv(progs.uMeshViewProj, false, vp);
    gl.uniformMatrix4fv(progs.uMeshModel, false, IDENTITY_MAT4);
    gl.uniform3f(progs.uMeshCameraPos, eye[0], eye[1], eye[2]);
    gl.uniform3f(progs.uMeshColor, 0.17, 0.20, 0.25);
    gl.uniform1f(progs.uMeshSelected, 0.0);
    gl.uniform1f(progs.uMeshIsPlate, 1.0);

    gl.bindBuffer(gl.ARRAY_BUFFER, plateGeom.plateVbo);
    gl.enableVertexAttribArray(progs.meshPosLoc);
    gl.vertexAttribPointer(progs.meshPosLoc, 3, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, plateGeom.plateVerts);

    // 2. Grade milimétrica, margem útil, postes de volume e eixos RGB
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(progs.line);
    gl.uniformMatrix4fv(progs.uLineViewProj, false, vp);

    gl.bindBuffer(gl.ARRAY_BUFFER, plateGeom.linePosVbo);
    gl.enableVertexAttribArray(progs.linePosLoc);
    gl.vertexAttribPointer(progs.linePosLoc, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, plateGeom.lineColVbo);
    gl.enableVertexAttribArray(progs.lineColLoc);
    gl.vertexAttribPointer(progs.lineColLoc, 4, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.LINES, 0, plateGeom.lineVerts);
    gl.disableVertexAttribArray(progs.lineColLoc);
    gl.disable(gl.BLEND);

    const live = liveTransformRef.current;
    const effCol = liveCollisionRef.current || collisions;
    const activePieceId = live?.id || selectedId;
    const activePiece = activePieceId ? placed.find((p) => p.id === activePieceId) || null : null;

    // 3. Modelos odontológicos 3D em resolução 100% completa (ZERO subsampling!)
    gl.useProgram(progs.mesh);
    gl.uniformMatrix4fv(progs.uMeshViewProj, false, vp);
    gl.uniform3f(progs.uMeshCameraPos, eye[0], eye[1], eye[2]);
    gl.uniform1f(progs.uMeshIsPlate, 0.0);

    placed.forEach((p, idx) => {
      const hasError = effCol.collidingIds.has(p.id) || effCol.outOfBoundsIds.has(p.id);
      const isSelected = p.id === activePieceId;
      const mesh = getMeshVbo(gl, p);
      const tr = computePieceTransform(p, live);

      const rgb = hasError
        ? ERROR_RESIN_RGB
        : isSelected
        ? SELECTED_RESIN_RGB
        : colorMode === "halot"
        ? HALOT_RESIN_RGB
        : PATIENT_RESIN_PALETTE[idx % PATIENT_RESIN_PALETTE.length];

      gl.uniformMatrix4fv(progs.uMeshModel, false, tr.matrix);
      gl.uniform3f(progs.uMeshColor, rgb[0], rgb[1], rgb[2]);
      gl.uniform1f(progs.uMeshSelected, isSelected ? 1.0 : 0.0);

      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vbo);
      gl.enableVertexAttribArray(progs.meshPosLoc);
      gl.vertexAttribPointer(progs.meshPosLoc, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.vertexCount);

      // Atualiza etiqueta do paciente diretamente no DOM (acompanha o arraste em 120 FPS!)
      const el = labelElMapRef.current.get(p.id);
      if (el) {
        const proj = projectPoint3D(vp, tr.curCx, tr.curCy, tr.topZ + 4, cssW, cssH);
        if (proj.visible) {
          el.style.visibility = "visible";
          el.style.transform = `translate3d(${proj.sx.toFixed(1)}px, ${proj.sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
        } else {
          el.style.visibility = "hidden";
        }
      }
    });

    // 4. Gizmo 3D de seleção + anel de giro 360° + setas XY + guias laser (com raio-X sutil atrás de peças vizinhas!)
    let knobScreen: { sx: number; sy: number; visible: boolean; hasError: boolean } | null = null;
    let hudInfo: { sx: number; sy: number; text: string; hasError: boolean } | null = null;

    if (activePiece && gizmoVboRef.current && interactionMode === "edit") {
      const tr = computePieceTransform(activePiece, live);
      const hasErr =
        effCol.collidingIds.has(activePiece.id) || effCol.outOfBoundsIds.has(activePiece.id);
      const ringR = Math.hypot(activePiece.placedW, activePiece.placedD) * 0.5 + 4.5;
      const gizmoMode: "idle" | "move" | "rotate" =
        live && live.id === activePiece.id ? live.mode : "idle";
      const gizmo = buildSelectedGizmoLines(
        tr.curCx,
        tr.curCy,
        ringR,
        tr.liveAngleDeg,
        plateW,
        plateD,
        hasErr,
        gizmoMode
      );

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(progs.line);
      gl.uniformMatrix4fv(progs.uLineViewProj, false, vp);

      gl.bindBuffer(gl.ARRAY_BUFFER, gizmoVboRef.current.pos);
      gl.bufferData(gl.ARRAY_BUFFER, gizmo.positions, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(progs.linePosLoc);
      gl.vertexAttribPointer(progs.linePosLoc, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, gizmoVboRef.current.col);
      gl.bufferData(gl.ARRAY_BUFFER, gizmo.colors, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(progs.lineColLoc);
      gl.vertexAttribPointer(progs.lineColLoc, 4, gl.FLOAT, false, 0, 0);

      // Passo 1: partes visíveis na frente dos modelos (nítido)
      gl.depthMask(false);
      gl.depthFunc(gl.LEQUAL);
      gl.drawArrays(gl.LINES, 0, gizmo.positions.length / 3);

      // Passo 2: partes ocultas atrás de modelos vizinhos (efeito raio-X CAD sutil para sempre enxergar o anel!)
      const xrayCol = new Float32Array(gizmo.colors.length);
      for (let i = 0; i < gizmo.colors.length; i += 4) {
        xrayCol[i] = gizmo.colors[i];
        xrayCol[i + 1] = gizmo.colors[i + 1];
        xrayCol[i + 2] = gizmo.colors[i + 2];
        xrayCol[i + 3] = gizmo.colors[i + 3] * 0.28;
      }
      gl.bufferData(gl.ARRAY_BUFFER, xrayCol, gl.DYNAMIC_DRAW);
      gl.depthFunc(gl.GREATER);
      gl.drawArrays(gl.LINES, 0, gizmo.positions.length / 3);

      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.disableVertexAttribArray(progs.lineColLoc);
      gl.disable(gl.BLEND);

      const projKnob = projectPoint3D(vp, gizmo.handleX, gizmo.handleY, 0.8, cssW, cssH);
      knobScreen = { ...projKnob, hasError: hasErr };

      if (live && live.id === activePiece.id && live.moved) {
        const projHud = projectPoint3D(vp, tr.curCx, tr.curCy, tr.topZ + 12, cssW, cssH);
        if (projHud.visible) {
          const warnPrefix = effCol.outOfBoundsIds.has(activePiece.id)
            ? "Fora da borda · "
            : effCol.collidingIds.has(activePiece.id)
            ? "Encostando · "
            : "";
          const text =
            live.mode === "rotate"
              ? `${warnPrefix}${Math.round(tr.liveAngleDeg)}° (Shift = 15°)`
              : `${warnPrefix}x=${(Math.round(tr.curX * 10) / 10).toFixed(1)} · y=${(Math.round(tr.curY * 10) / 10).toFixed(1)} mm`;
          hudInfo = { sx: projHud.sx, sy: projHud.sy, text, hasError: hasErr };
        }
      }
    }

    // Atualiza botão flutuante de giro 360° (↻) sobre o anel 3D
    const knobEl = rotateKnobElRef.current;
    if (knobEl) {
      if (knobScreen && knobScreen.visible) {
        knobEl.style.visibility = "visible";
        knobEl.style.transform = `translate3d(${knobScreen.sx.toFixed(1)}px, ${knobScreen.sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
        knobEl.style.borderColor = knobScreen.hasError ? "#fb7185" : "#22d3ee";
      } else {
        knobEl.style.visibility = "hidden";
      }
    }

    // Atualiza HUD ao vivo de coordenada / grau
    const hudEl = liveHudElRef.current;
    if (hudEl) {
      if (hudInfo) {
        hudEl.style.visibility = "visible";
        hudEl.style.transform = `translate3d(${hudInfo.sx.toFixed(1)}px, ${hudInfo.sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
        hudEl.textContent = hudInfo.text;
        hudEl.style.borderColor = hudInfo.hasError ? "#fb7185" : "#22d3ee";
        hudEl.style.backgroundColor = hudInfo.hasError
          ? "rgba(136, 19, 55, 0.95)"
          : "rgba(9, 15, 28, 0.94)";
      } else {
        hudEl.style.visibility = "hidden";
      }
    }

    // Atualiza etiqueta FRENTE
    const frontEl = frontElRef.current;
    if (frontEl) {
      const frontP = projectPoint3D(vp, plateW * 0.5, -10, 0, cssW, cssH);
      if (frontP.visible) {
        frontEl.style.visibility = "visible";
        frontEl.style.transform = `translate3d(${frontP.sx.toFixed(1)}px, ${frontP.sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
      } else {
        frontEl.style.visibility = "hidden";
      }
    }

    if (needsMoreFrames) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        renderScene();
      });
    }
  }, [
    plateW,
    plateD,
    placed,
    collisions,
    selectedId,
    colorMode,
    interactionMode,
    computeSceneCamera,
    ensurePlateGeometry,
    getMeshVbo,
    computePieceTransform,
  ]);

  const scheduleRender = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      renderScene();
    });
  }, [renderScene]);

  useEffect(() => {
    renderScene();
  }, [renderScene, showLabels]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => scheduleRender());
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [scheduleRender]);

  // Wheel não-passivo: zoom suave (ou Alt + Roda = girar modelo selecionado em ±5°!)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.altKey && selectedIdRef.current) {
        onRotatePieceRef.current(selectedIdRef.current, e.deltaY < 0 ? 5 : -5);
        return;
      }
      camAnimRef.current = null;
      const factor = e.deltaY < 0 ? 0.88 : 1.13;
      cameraRef.current.distance = Math.max(
        0.26,
        Math.min(2.6, +(cameraRef.current.distance * factor).toFixed(4))
      );
      scheduleRender();
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [scheduleRender]);

  // Helper: converte clientX/clientY para ponto no plano horizontal Z = zPlane
  const clientToPlaneZ = useCallback((clientX: number, clientY: number, zPlane: number) => {
    const canvas = canvasRef.current;
    const invVp = lastInvVpRef.current;
    if (!canvas || !invVp) return null;
    const rect = canvas.getBoundingClientRect();
    return unprojectRayToPlaneZ(
      invVp,
      clientX - rect.left,
      clientY - rect.top,
      rect.width,
      rect.height,
      zPlane
    );
  }, []);

  // GPU Color-ID Picking (1×1 scissor, < 0,2 ms — acerta exatamente cada dente!)
  const pickPieceAtClient = useCallback(
    (clientX: number, clientY: number): string | null => {
      const canvas = canvasRef.current;
      const gl = glRef.current;
      const progs = programsRef.current;
      const vp = lastVpRef.current;
      if (!canvas || !gl || !progs || !vp || placed.length === 0) return null;

      const rect = canvas.getBoundingClientRect();
      const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
      const w = canvas.width;
      const h = canvas.height;
      const px = Math.floor((clientX - rect.left) * dpr);
      const py = Math.floor((rect.height - (clientY - rect.top)) * dpr);
      if (px < 0 || py < 0 || px >= w || py >= h) return null;

      if (!pickFboRef.current || pickFboRef.current.w !== w || pickFboRef.current.h !== h) {
        if (pickFboRef.current) {
          gl.deleteFramebuffer(pickFboRef.current.fbo);
          gl.deleteTexture(pickFboRef.current.tex);
          gl.deleteRenderbuffer(pickFboRef.current.depth);
        }
        const fbo = gl.createFramebuffer()!;
        const tex = gl.createTexture()!;
        const depth = gl.createRenderbuffer()!;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
        pickFboRef.current = { fbo, tex, depth, w, h };
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, pickFboRef.current.fbo);
      gl.viewport(0, 0, w, h);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(px, py, 1, 1);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);

      gl.useProgram(progs.pick);
      gl.uniformMatrix4fv(progs.uPickViewProj, false, vp);
      const live = liveTransformRef.current;

      placed.forEach((p, idx) => {
        const idNum = idx + 1;
        const r = (idNum & 255) / 255;
        const g = ((idNum >> 8) & 255) / 255;
        const b = ((idNum >> 16) & 255) / 255;
        const mesh = getMeshVbo(gl, p);
        const tr = computePieceTransform(p, live);
        gl.uniformMatrix4fv(progs.uPickModel, false, tr.matrix);
        gl.uniform3f(progs.uPickColor, r, g, b);
        gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vbo);
        gl.enableVertexAttribArray(progs.pickPosLoc);
        gl.vertexAttribPointer(progs.pickPosLoc, 3, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.TRIANGLES, 0, mesh.vertexCount);
      });

      const pixel = new Uint8Array(4);
      gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      const hitNum = pixel[0] + (pixel[1] << 8) + (pixel[2] << 16);
      if (hitNum > 0 && hitNum <= placed.length) {
        return placed[hitNum - 1].id;
      }
      return null;
    },
    [placed, getMeshVbo, computePieceTransform]
  );

  // Inicia arraste de modelo na chapa 3D
  const beginPieceMove = useCallback(
    (piece: PlacedItem, pointerId: number, clientX: number, clientY: number) => {
      const tr = computePieceTransform(piece, null);
      const grabZ = Math.min(tr.topZ * 0.42, 10);
      const worldPt = clientToPlaneZ(clientX, clientY, grabZ) || clientToPlaneZ(clientX, clientY, 0);
      if (!worldPt) return false;

      onSelect(piece.id);
      liveTransformRef.current = {
        mode: "move",
        id: piece.id,
        pointerId,
        startClientX: clientX,
        startClientY: clientY,
        moved: false,
        grabZ,
        startWorldX: worldPt.x,
        startWorldY: worldPt.y,
        origX: piece.x,
        origY: piece.y,
        dxMm: 0,
        dyMm: 0,
        centerX: piece.x + piece.placedW * 0.5,
        centerY: piece.y + piece.placedD * 0.5,
        lastPointerAngleRad: 0,
        accumRad: 0,
        origAngleDeg: piece.angle,
        deltaAngleDeg: 0,
      };
      liveCollisionRef.current = null;
      setCursorKind("dragging");
      scheduleRender();
      return true;
    },
    [computePieceTransform, clientToPlaneZ, onSelect, scheduleRender]
  );

  // Inicia rotação 360° ao vivo no anel 3D
  const beginPieceRotate = useCallback(
    (piece: PlacedItem, pointerId: number, clientX: number, clientY: number) => {
      const worldPt = clientToPlaneZ(clientX, clientY, 0.45) || clientToPlaneZ(clientX, clientY, 0);
      if (!worldPt) return false;

      const cx = piece.x + piece.placedW * 0.5;
      const cy = piece.y + piece.placedD * 0.5;
      const startAng = Math.atan2(worldPt.y - cy, worldPt.x - cx);

      liveTransformRef.current = {
        mode: "rotate",
        id: piece.id,
        pointerId,
        startClientX: clientX,
        startClientY: clientY,
        moved: false,
        grabZ: 0.45,
        startWorldX: worldPt.x,
        startWorldY: worldPt.y,
        origX: piece.x,
        origY: piece.y,
        dxMm: 0,
        dyMm: 0,
        centerX: cx,
        centerY: cy,
        lastPointerAngleRad: startAng,
        accumRad: 0,
        origAngleDeg: piece.angle,
        deltaAngleDeg: 0,
      };
      liveCollisionRef.current = null;
      setCursorKind("dragging");
      scheduleRender();
      return true;
    },
    [clientToPlaneZ, scheduleRender]
  );

  // Atualiza arraste ou rotação ao vivo + colisão em tempo real (throttled)
  const updateLiveTransform = useCallback(
    (clientX: number, clientY: number, shiftKey: boolean) => {
      const live = liveTransformRef.current;
      if (!live) return;

      if (Math.hypot(clientX - live.startClientX, clientY - live.startClientY) >= 3) {
        live.moved = true;
      }

      if (live.mode === "move") {
        const curPt = clientToPlaneZ(clientX, clientY, live.grabZ);
        if (!curPt) return;

        const rawDx = curPt.x - live.startWorldX;
        const rawDy = curPt.y - live.startWorldY;
        const step = shiftKey ? 1.0 : 0.25;
        const maxRangeX = plateW * 1.25;
        const maxRangeY = plateD * 1.25;
        const clampedX = Math.max(-plateW * 0.25, Math.min(maxRangeX, live.origX + rawDx));
        const clampedY = Math.max(-plateD * 0.25, Math.min(maxRangeY, live.origY + rawDy));

        live.dxMm = Math.round((clampedX - live.origX) / step) * step;
        live.dyMm = Math.round((clampedY - live.origY) / step) * step;

        const now = performance.now();
        if (now - lastCollisionCheckRef.current > 45) {
          lastCollisionCheckRef.current = now;
          const previewPlaced = placed.map((p) =>
            p.id === live.id ? { ...p, x: live.origX + live.dxMm, y: live.origY + live.dyMm } : p
          );
          liveCollisionRef.current = checkPlateCollisions(previewPlaced, plateW, plateD, gap, margin);
        }
      } else {
        const curPt = clientToPlaneZ(clientX, clientY, 0.45);
        if (!curPt) return;

        const curAng = Math.atan2(curPt.y - live.centerY, curPt.x - live.centerX);
        let diff = curAng - live.lastPointerAngleRad;
        if (diff > Math.PI) diff -= Math.PI * 2;
        if (diff < -Math.PI) diff += Math.PI * 2;
        live.accumRad += diff;
        live.lastPointerAngleRad = curAng;

        const rawDeg = -(live.accumRad * 180) / Math.PI;
        const snap = shiftKey ? 15 : 1;
        live.deltaAngleDeg = Math.round(rawDeg / snap) * snap;

        const now = performance.now();
        if (now - lastCollisionCheckRef.current > 65) {
          lastCollisionCheckRef.current = now;
          const previewPlaced = placed.map((p) => {
            if (p.id !== live.id) return p;
            const baseGrid =
              p.pix && p.pix.w > 0 && p.pix.h > 0
                ? {
                    w: p.pix.w,
                    h: p.pix.h,
                    cell: p.pix.cell,
                    minX: 0,
                    minY: 0,
                    cells: new Uint8Array(p.pix.cells),
                  }
                : null;
            const rotData = buildRotatedPlacedPixels(
              baseGrid,
              p.placedW,
              p.placedD,
              live.deltaAngleDeg,
              p.pix?.cell || 0.5
            );
            return {
              ...p,
              x: Math.round((live.centerX - rotData.placedW / 2) * 10) / 10,
              y: Math.round((live.centerY - rotData.placedD / 2) * 10) / 10,
              placedW: rotData.placedW,
              placedD: rotData.placedD,
              pix: rotData.pix,
            };
          });
          liveCollisionRef.current = checkPlateCollisions(previewPlaced, plateW, plateD, gap, margin);
        }
      }

      scheduleRender();
    },
    [clientToPlaneZ, placed, plateW, plateD, gap, margin, scheduleRender]
  );

  // Finaliza arraste/rotação e grava no estado da mesa sem nenhum salto visual!
  const commitLiveTransform = useCallback(() => {
    const live = liveTransformRef.current;
    if (!live) return;

    liveTransformRef.current = null;
    liveCollisionRef.current = null;
    setCursorKind("orbit");

    if (live.mode === "move") {
      if (live.moved && (Math.abs(live.dxMm) >= 0.1 || Math.abs(live.dyMm) >= 0.1)) {
        const finalX = Math.round((live.origX + live.dxMm) * 10) / 10;
        const finalY = Math.round((live.origY + live.dyMm) * 10) / 10;
        onMovePiece(live.id, finalX, finalY);
      } else {
        scheduleRender();
      }
    } else {
      if (live.moved && Math.abs(live.deltaAngleDeg) >= 1) {
        const finalAngle = (((Math.round(live.origAngleDeg + live.deltaAngleDeg) % 360) + 360) % 360);
        onSetPieceAngle(live.id, finalAngle);
      } else {
        scheduleRender();
      }
    }
  }, [onMovePiece, onSetPieceAngle, scheduleRender]);

  // Handlers de ponteiro do Canvas 3D
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    camAnimRef.current = null;

    // Botão do meio ou Shift + qualquer botão = Pan da câmera
    if (e.button === 1 || e.shiftKey) {
      camDragRef.current = {
        mode: "pan",
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        moved: false,
      };
      canvas.setPointerCapture(e.pointerId);
      setCursorKind("dragging");
      return;
    }

    // Botão direito em qualquer lugar (mesmo em cima dos modelos!) = Órbita 360° (padrão Halot Box / Chitubox!)
    if (e.button === 2 || interactionMode === "camera" || e.altKey) {
      camDragRef.current = {
        mode: "orbit",
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        moved: false,
      };
      canvas.setPointerCapture(e.pointerId);
      setCursorKind("dragging");
      return;
    }

    // Modo Editar 3D + Botão esquerdo:
    // 1) Verifica se clicou diretamente sobre o anel ciano de rotação da peça selecionada
    if (selectedId) {
      const selPiece = placed.find((p) => p.id === selectedId);
      if (selPiece) {
        const wPt = clientToPlaneZ(e.clientX, e.clientY, 0.45);
        if (wPt) {
          const cx = selPiece.x + selPiece.placedW * 0.5;
          const cy = selPiece.y + selPiece.placedD * 0.5;
          const ringR = Math.hypot(selPiece.placedW, selPiece.placedD) * 0.5 + 4.5;
          const dist = Math.hypot(wPt.x - cx, wPt.y - cy);
          const ringTol = Math.max(4.0, 5.2 * cameraRef.current.distance);
          if (Math.abs(dist - ringR) <= ringTol) {
            if (beginPieceRotate(selPiece, e.pointerId, e.clientX, e.clientY)) {
              canvas.setPointerCapture(e.pointerId);
              return;
            }
          }
        }
      }
    }

    // 2) Picking exato por GPU em qualquer dente/modelo 3D -> Seleciona e arrasta na chapa!
    const hitId = pickPieceAtClient(e.clientX, e.clientY);
    if (hitId) {
      const piece = placed.find((p) => p.id === hitId);
      if (piece && beginPieceMove(piece, e.pointerId, e.clientX, e.clientY)) {
        canvas.setPointerCapture(e.pointerId);
        return;
      }
    }

    // 3) Espaço vazio -> Órbita 360° (e clique seco desseleciona)
    camDragRef.current = {
      mode: "orbit",
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      moved: false,
    };
    canvas.setPointerCapture(e.pointerId);
    setCursorKind("dragging");
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // 1. Arraste/rotação ativa de modelo 3D
    if (liveTransformRef.current) {
      updateLiveTransform(e.clientX, e.clientY, e.shiftKey);
      return;
    }

    // 2. Órbita / pan ativo da câmera
    const d = camDragRef.current;
    if (d) {
      const dx = e.clientX - d.lastX;
      const dy = e.clientY - d.lastY;
      d.lastX = e.clientX;
      d.lastY = e.clientY;
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > 4) {
        d.moved = true;
      }

      const cam = cameraRef.current;
      if (d.mode === "orbit") {
        cam.azimuth -= dx * 0.0085;
        cam.elevation = Math.max(0.06, Math.min(Math.PI / 2 - 0.02, cam.elevation + dy * 0.0085));
      } else {
        const panSpeed = 0.35 * cam.distance;
        const cosA = Math.cos(cam.azimuth);
        const sinA = Math.sin(cam.azimuth);
        cam.panX = Math.max(-plateW, Math.min(plateW, cam.panX + (-dx * cosA - dy * sinA) * panSpeed));
        cam.panY = Math.max(-plateD, Math.min(plateD, cam.panY + (-dx * sinA + dy * cosA) * panSpeed));
      }
      scheduleRender();
      return;
    }

    // 3. Feedback de cursor ao passar o mouse (zero stall de GPU!)
    if (interactionMode !== "edit") {
      if (cursorKind !== "orbit") setCursorKind("orbit");
      return;
    }

    const wPt = clientToPlaneZ(e.clientX, e.clientY, 0.45);
    if (!wPt) return;

    if (selectedId) {
      const sel = placed.find((p) => p.id === selectedId);
      if (sel) {
        const cx = sel.x + sel.placedW * 0.5;
        const cy = sel.y + sel.placedD * 0.5;
        const ringR = Math.hypot(sel.placedW, sel.placedD) * 0.5 + 4.5;
        const ringTol = Math.max(4.0, 5.2 * cameraRef.current.distance);
        if (Math.abs(Math.hypot(wPt.x - cx, wPt.y - cy) - ringR) <= ringTol) {
          if (cursorKind !== "rotate") setCursorKind("rotate");
          return;
        }
      }
    }

    const wMid = clientToPlaneZ(e.clientX, e.clientY, 8) || wPt;
    let overPiece = false;
    for (let i = placed.length - 1; i >= 0; i--) {
      const p = placed[i];
      if (
        (wPt.x >= p.x && wPt.x <= p.x + p.placedW && wPt.y >= p.y && wPt.y <= p.y + p.placedD) ||
        (wMid.x >= p.x && wMid.x <= p.x + p.placedW && wMid.y >= p.y && wMid.y <= p.y + p.placedD)
      ) {
        overPiece = true;
        break;
      }
    }
    const nextCursor = overPiece ? "move" : "orbit";
    if (cursorKind !== nextCursor) setCursorKind(nextCursor);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      //
    }

    if (liveTransformRef.current) {
      commitLiveTransform();
      return;
    }

    const d = camDragRef.current;
    camDragRef.current = null;
    setCursorKind("orbit");
    if (d && !d.moved && e.button === 0) {
      if (interactionMode === "camera") {
        const hitId = pickPieceAtClient(e.clientX, e.clientY);
        onSelect(hitId);
      } else {
        onSelect(null);
      }
    }
  };

  // Handlers dedicados da alça circular ↻ de rotação 360°
  const handleKnobPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!selectedId) return;
    const sel = placed.find((p) => p.id === selectedId);
    if (!sel) return;
    if (beginPieceRotate(sel, e.pointerId, e.clientX, e.clientY)) {
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  };

  const handleKnobPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!liveTransformRef.current) return;
    e.stopPropagation();
    updateLiveTransform(e.clientX, e.clientY, e.shiftKey);
  };

  const handleKnobPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      //
    }
    commitLiveTransform();
  };

  // Handlers de arraste direto pela pílula de nome do paciente em 3D!
  const handleLabelPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    pieceId: string
  ) => {
    e.stopPropagation();
    if (interactionMode !== "edit" || e.button !== 0) {
      onSelect(pieceId);
      return;
    }
    const piece = placed.find((p) => p.id === pieceId);
    if (!piece) return;
    if (beginPieceMove(piece, e.pointerId, e.clientX, e.clientY)) {
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  };

  const handleLabelPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!liveTransformRef.current) return;
    e.stopPropagation();
    updateLiveTransform(e.clientX, e.clientY, e.shiftKey);
  };

  const handleLabelPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      //
    }
    commitLiveTransform();
  };

  // Presets de câmera com animação suave (220 ms ease-out)
  const applyPreset = (preset: "iso" | "top" | "front" | "side") => {
    const cur = { ...cameraRef.current };
    const to = {
      azimuth: preset === "iso" ? -0.32 : preset === "side" ? Math.PI / 2 : 0,
      elevation:
        preset === "iso"
          ? 0.70
          : preset === "top"
          ? Math.PI / 2 - 0.02
          : preset === "front"
          ? 0.18
          : 0.32,
      distance: preset === "iso" ? 1.0 : preset === "side" ? 1.05 : 1.02,
      panX: 0,
      panY: 0,
    };
    camAnimRef.current = {
      startMs: performance.now(),
      durationMs: 220,
      from: cur,
      to,
    };
    scheduleRender();
  };

  const adjustZoom = (factor: number) => {
    camAnimRef.current = null;
    cameraRef.current.distance = Math.max(
      0.26,
      Math.min(2.6, +(cameraRef.current.distance * factor).toFixed(4))
    );
    scheduleRender();
  };

  if (webglError) {
    return (
      <div className="w-full min-h-[420px] flex items-center justify-center text-xs text-amber-300 bg-[#161b25] p-6 text-center">
        {webglError}
      </div>
    );
  }

  const canvasCursorClass =
    cursorKind === "dragging"
      ? "cursor-grabbing"
      : cursorKind === "move"
      ? "cursor-move"
      : cursorKind === "rotate"
      ? "cursor-crosshair"
      : "cursor-grab";

  return (
    <div className="relative w-full h-[460px] sm:h-[520px] overflow-hidden select-none bg-[#1b1f27]">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onContextMenu={(e) => e.preventDefault()}
        style={{ touchAction: "none" }}
        className={`w-full h-full block ${canvasCursorClass}`}
        role="img"
        aria-label="Editor e prévia 3D WebGL em resolução completa dos modelos odontológicos na mesa"
      />

      {/* Etiqueta FRENTE projetada na borda Y=0 da chapa 3D */}
      <div
        ref={frontElRef}
        style={{ left: 0, top: 0 }}
        className="invisible pointer-events-none absolute px-2.5 py-0.5 rounded bg-slate-900/85 border border-slate-700/80 text-[10px] font-bold tracking-wider text-slate-300"
      >
        FRENTE
      </div>

      {/* Alça interativa flutuante ↻ de rotação 360° no anel 3D da peça selecionada */}
      <button
        ref={rotateKnobElRef}
        type="button"
        onPointerDown={handleKnobPointerDown}
        onPointerMove={handleKnobPointerMove}
        onPointerUp={handleKnobPointerUp}
        onPointerCancel={handleKnobPointerUp}
        style={{ left: 0, top: 0, touchAction: "none" }}
        title="Arraste para girar 360° em tempo real (segure Shift para travar de 15° em 15°)"
        className="invisible absolute z-20 w-7 h-7 rounded-full bg-slate-950/95 border-2 border-cyan-400 text-cyan-200 hover:bg-cyan-500 hover:text-slate-950 shadow-[0_0_16px_rgba(34,211,238,0.55)] flex items-center justify-center cursor-grab active:cursor-grabbing transition-colors"
      >
        <RotateCw className="w-3.5 h-3.5" />
      </button>

      {/* HUD ao vivo (coordenada X/Y ou ângulo em graus enquanto move/gira em 3D!) */}
      <div
        ref={liveHudElRef}
        style={{ left: 0, top: 0 }}
        className="invisible pointer-events-none absolute z-20 px-2.5 py-1 rounded-lg border text-[11px] font-mono font-bold text-white shadow-xl whitespace-nowrap"
      />

      {/* Etiquetas flutuantes com NOME REAL DO PACIENTE (clicar seleciona · arrastar move!) */}
      {showLabels &&
        labelDescriptors.map((lb) => (
          <button
            key={lb.id}
            ref={(el) => {
              if (el) labelElMapRef.current.set(lb.id, el);
              else labelElMapRef.current.delete(lb.id);
            }}
            type="button"
            onPointerDown={(e) => handleLabelPointerDown(e, lb.id)}
            onPointerMove={handleLabelPointerMove}
            onPointerUp={handleLabelPointerUp}
            onPointerCancel={handleLabelPointerUp}
            style={{
              left: 0,
              top: 0,
              touchAction: "none",
              borderColor: lb.hasError ? "#fda4af" : lb.selected ? "#ffffff" : lb.color,
            }}
            className={`invisible absolute z-10 flex px-2 py-0.5 rounded-full text-[10px] font-bold text-white border shadow-lg whitespace-nowrap items-center gap-1 hover:brightness-110 ${
              interactionMode === "edit" ? "cursor-move" : "cursor-pointer"
            } ${
              lb.hasError
                ? "bg-rose-950/90"
                : lb.selected
                ? "bg-cyan-950/95 ring-2 ring-cyan-400/50"
                : "bg-slate-950/85"
            }`}
          >
            <span>{lb.text}</span>
            {lb.locked && <span className="w-1.5 h-1.5 rounded-full bg-amber-400 inline-block" />}
          </button>
        ))}

      {/* Dica dinâmica superior esquerda */}
      <div className="absolute top-3 left-3 bg-slate-950/85 backdrop-blur-md border border-slate-800/90 px-2.5 py-1 rounded-lg text-[10px] text-slate-300 pointer-events-none flex items-center gap-1.5 max-w-[52%] truncate">
        {interactionMode === "edit" ? (
          <>
            <Move className="w-3 h-3 text-cyan-400 shrink-0" />
            <span className="truncate">
              Arraste o modelo = mover · Anel/↻ = girar 360° · Botão direito ou fundo = girar câmera
            </span>
          </>
        ) : (
          <>
            <Compass className="w-3 h-3 text-cyan-400 shrink-0" />
            <span className="truncate">
              Modo Câmera: arraste = girar 360° · Shift = mover vista · Clique = selecionar
            </span>
          </>
        )}
      </div>

      {/* Selo de resolução real GPU no canto inferior esquerdo */}
      {totalTriangles > 0 && (
        <div className="absolute bottom-3 left-3 bg-slate-950/75 backdrop-blur-md border border-slate-800/80 px-2 py-0.5 rounded-md text-[10px] font-mono text-slate-400 pointer-events-none hidden lg:block">
          WebGL 3D · 100% malha real ({fmtTriangleCount(totalTriangles)} triângulos)
        </div>
      )}

      {/* Barra de controles 3D superior direita */}
      <div className="absolute top-3 right-3 flex items-center gap-1.5 z-10 flex-wrap justify-end">
        {/* Alternador Editar 3D vs Só Câmera */}
        <div className="flex items-center gap-0.5 bg-slate-950/90 backdrop-blur-md border border-slate-800 p-0.5 rounded-lg shadow-lg text-[10px]">
          <button
            type="button"
            onClick={() => setInteractionMode("edit")}
            className={`flex items-center gap-1 px-2 py-1 rounded font-bold transition ${
              interactionMode === "edit"
                ? "bg-cyan-500/25 text-cyan-200 border border-cyan-500/40"
                : "text-slate-400 hover:text-white"
            }`}
            title="Arraste qualquer modelo para mover na chapa e use o anel ↻ para girar 360°"
          >
            <Move className="w-3 h-3" />
            Mover / Girar
          </button>
          <button
            type="button"
            onClick={() => setInteractionMode("camera")}
            className={`flex items-center gap-1 px-2 py-1 rounded font-bold transition ${
              interactionMode === "camera"
                ? "bg-cyan-500/25 text-cyan-200 border border-cyan-500/40"
                : "text-slate-400 hover:text-white"
            }`}
            title="Trava os modelos para apenas girar a câmera 3D livremente"
          >
            <Compass className="w-3 h-3" />
            Só Câmera
          </button>
        </div>

        <div className="flex items-center gap-0.5 bg-slate-950/85 backdrop-blur-md border border-slate-800 p-1 rounded-lg shadow-lg text-[10px]">
          {[
            { id: "iso" as const, label: "3D" },
            { id: "top" as const, label: "Topo" },
            { id: "front" as const, label: "Frente" },
            { id: "side" as const, label: "Lateral" },
          ].map((pr) => (
            <button
              key={pr.id}
              type="button"
              onClick={() => applyPreset(pr.id)}
              className="px-2 py-1 rounded text-slate-300 hover:text-white hover:bg-slate-800 transition font-semibold"
            >
              {pr.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setColorMode((m) => (m === "halot" ? "patient" : "halot"))}
          className="flex items-center gap-1 bg-slate-950/85 backdrop-blur-md border border-slate-800 px-2.5 py-1.5 rounded-lg shadow-lg text-[10px] font-semibold text-slate-200 hover:bg-slate-800 transition"
          title="Alternar entre cor única estilo Halot Box e cores distintas por paciente"
        >
          <Palette className="w-3.5 h-3.5 text-cyan-400" />
          {colorMode === "halot" ? "Azul Halot" : "Por Paciente"}
        </button>

        <button
          type="button"
          onClick={() => setShowLabels((v) => !v)}
          className={`flex items-center gap-1 backdrop-blur-md border px-2.5 py-1.5 rounded-lg shadow-lg text-[10px] font-semibold transition ${
            showLabels
              ? "bg-cyan-500/20 border-cyan-500/40 text-cyan-200"
              : "bg-slate-950/85 border-slate-800 text-slate-400 hover:text-white"
          }`}
          title="Mostrar ou ocultar nomes dos pacientes sobre os modelos 3D"
        >
          <Tag className="w-3.5 h-3.5" />
          Nomes
        </button>

        <div className="flex items-center gap-0.5 bg-slate-950/85 backdrop-blur-md border border-slate-800 p-1 rounded-lg shadow-lg">
          <button
            type="button"
            onClick={() => adjustZoom(0.82)}
            title="Aproximar (Zoom In)"
            className="p-1 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => adjustZoom(1.22)}
            title="Afastar (Zoom Out)"
            className="p-1 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => applyPreset("iso")}
            title="Centralizar câmera"
            className="p-1 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition"
          >
            <Eye className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
