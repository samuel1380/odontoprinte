"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { computeRotatedBounds, type PlacedItem } from "@/lib/plate-nesting";
import {
  buildRotatedPlacedPixels,
  checkPlateCollisions,
  isPointInExclusionZone,
  shouldAutoFillStroke,
  type CollisionReport,
  type PlateExclusionZone,
} from "@/lib/plate-nesting-engine";
import {
  ZoomIn,
  ZoomOut,
  Eye,
  Tag,
  Palette,
  CheckSquare,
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

/**
 * Matriz de rotação 3D em torno do ponto `(cx, cy, cz)` no eixo X, Y ou Z do mundo.
 * X e Y seguem exatamente a mesma convenção de `rotateModelTriangles3D` (mão direita);
 * Z segue a convenção horária de `mat4Placement` / `rotPt`.
 */
function mat4RotateAboutPointAxis(
  cx: number,
  cy: number,
  cz: number,
  axis: "x" | "y" | "z",
  angleDeg: number
): Float32Array {
  if (axis === "z") return mat4RotateAboutPointZ(cx, cy, angleDeg);
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const m = new Float32Array(16);
  m[15] = 1;
  if (axis === "x") {
    m[0] = 1;
    m[5] = c;
    m[6] = s;
    m[9] = -s;
    m[10] = c;
    m[12] = 0;
    m[13] = cy - (c * cy - s * cz);
    m[14] = cz - (s * cy + c * cz);
  } else {
    m[0] = c;
    m[2] = -s;
    m[5] = 1;
    m[8] = s;
    m[10] = c;
    m[12] = cx - (c * cx + s * cz);
    m[13] = 0;
    m[14] = cz - (-s * cx + c * cz);
  }
  return m;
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
): { sx: number; sy: number; ndcZ: number; visible: boolean } {
  const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
  const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
  const cz = vp[2] * x + vp[6] * y + vp[10] * z + vp[14];
  const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  if (cw <= 0.001) return { sx: 0, sy: 0, ndcZ: 2, visible: false };
  const ndcX = cx / cw;
  const ndcY = cy / cw;
  const ndcZ = cz / cw;
  return {
    sx: (ndcX * 0.5 + 0.5) * w,
    sy: (0.5 - ndcY * 0.5) * h,
    ndcZ,
    visible: ndcZ >= -1 && ndcZ <= 1 && ndcX >= -1.2 && ndcX <= 1.2 && ndcY >= -1.2 && ndcY <= 1.2,
  };
}

interface Ray3D {
  ox: number;
  oy: number;
  oz: number;
  dx: number;
  dy: number;
  dz: number;
}

function unprojectRay(
  invVp: Float32Array,
  mx: number,
  my: number,
  cssW: number,
  cssH: number
): Ray3D | null {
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
  const dx = farPt.x - nearPt.x;
  const dy = farPt.y - nearPt.y;
  const dz = farPt.z - nearPt.z;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return null;
  return {
    ox: nearPt.x,
    oy: nearPt.y,
    oz: nearPt.z,
    dx: dx / len,
    dy: dy / len,
    dz: dz / len,
  };
}

function intersectRayPlane(
  ray: Ray3D,
  px: number,
  py: number,
  pz: number,
  nx: number,
  ny: number,
  nz: number
): { x: number; y: number; z: number } | null {
  const denom = ray.dx * nx + ray.dy * ny + ray.dz * nz;
  if (Math.abs(denom) < 1e-4) return null;
  const t = ((px - ray.ox) * nx + (py - ray.oy) * ny + (pz - ray.oz) * nz) / denom;
  if (t <= 0) return null;
  return {
    x: ray.ox + ray.dx * t,
    y: ray.oy + ray.dy * t,
    z: ray.oz + ray.dz * t,
  };
}

/** Interseção exata de raio de tela `(mx, my)` com o plano horizontal `Z = zPlane`. */
function unprojectRayToPlaneZ(
  invVp: Float32Array,
  mx: number,
  my: number,
  cssW: number,
  cssH: number,
  zPlane: number
): { x: number; y: number } | null {
  const ray = unprojectRay(invVp, mx, my, cssW, cssH);
  if (!ray) return null;
  const hit = intersectRayPlane(ray, 0, 0, zPlane, 0, 0, 1);
  return hit ? { x: hit.x, y: hit.y } : null;
}

function distPointToSegment2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
}

function snapAngleHalot(rawDeg: number, shiftKey: boolean): number {
  if (shiftKey) return Math.round(rawDeg / 15) * 15;
  const rounded = Math.round(rawDeg);
  const mod90 = ((rounded % 90) + 90) % 90;
  // Imã suave a ±3° em 0°, 90°, 180° e 270° para deixar de lado ou de cabeça para baixo certinho!
  if (mod90 <= 3) return rounded - mod90;
  if (mod90 >= 87) return rounded + (90 - mod90);
  return rounded;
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

type GizmoAxis = "x" | "y" | "z";

interface GizmoCenterInfo {
  cx: number;
  cy: number;
  cz: number;
  ringR: number;
}

/**
 * Gizmo esférico 3D estilo Halot Box com os 3 círculos em linha:
 * - AZUL/CIANO (Z horizontal): gira deitado na chapa
 * - VERMELHO (X vertical): gira para frente/trás (de lado 90° ou de cabeça para baixo 180°)
 * - VERDE (Y vertical): gira para esquerda/direita (de lado 90° ou de cabeça para baixo 180°)
 */
function buildSelectedGizmoLines(
  cx: number,
  cy: number,
  cz: number,
  ringR: number,
  liveZDeg: number,
  plateW: number,
  plateD: number,
  hasError: boolean,
  activeMode: "idle" | "move" | "rotate",
  activeAxis: GizmoAxis | null,
  hoveredAxis: GizmoAxis | null,
  liveAxisDeltaDeg: number
): { positions: Float32Array; colors: Float32Array } {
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

  const ringPoint = (axis: GizmoAxis, r: number, rad: number): [number, number, number] => {
    const ca = Math.cos(rad);
    const sa = Math.sin(rad);
    if (axis === "z") return [cx + ca * r, cy + sa * r, cz];
    if (axis === "x") return [cx, cy + ca * r, cz + sa * r];
    // axis === "y": plano XZ
    return [cx + ca * r, cy, cz - sa * r];
  };

  const drawAxisCircle = (
    axis: GizmoAxis,
    baseRgb: [number, number, number],
    brightRgb: [number, number, number],
    tickOffsetRad: number
  ) => {
    const isActive = activeMode === "rotate" && activeAxis === axis;
    const isHovered = activeMode === "idle" && hoveredAxis === axis;
    const isDimmed = activeMode === "rotate" && activeAxis !== null && activeAxis !== axis;
    const rgb = isActive || isHovered ? brightRgb : baseRgb;
    const alpha = isActive ? 1.0 : isHovered ? 0.98 : isDimmed ? 0.22 : 0.84;

    const segs = 64;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const p0 = ringPoint(axis, ringR, a0);
      const p1 = ringPoint(axis, ringR, a1);
      push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], rgb[0], rgb[1], rgb[2], alpha);

      // Anel duplo para linha mais encorpada e fácil de enxergar (especialmente ao passar o mouse)
      const extraOffset = isActive || isHovered ? 0.9 : 0.55;
      const q0 = ringPoint(axis, ringR + extraOffset, a0);
      const q1 = ringPoint(axis, ringR + extraOffset, a1);
      push(
        q0[0],
        q0[1],
        q0[2],
        q1[0],
        q1[1],
        q1[2],
        rgb[0],
        rgb[1],
        rgb[2],
        isActive || isHovered ? 0.78 : alpha * 0.38
      );
    }

    // Marcações cardinais de 90° (0°, 90°, 180°, 270°)
    const ticks = isActive || isHovered ? 12 : 4;
    for (let k = 0; k < ticks; k++) {
      const isCard = ticks === 4 || k % 3 === 0;
      const ang = tickOffsetRad + (k * Math.PI * 2) / ticks;
      const pIn = ringPoint(axis, ringR - (isCard ? 2.6 : 1.3), ang);
      const pOut = ringPoint(axis, ringR + (isCard ? 1.6 : 0.7), ang);
      push(
        pIn[0],
        pIn[1],
        pIn[2],
        pOut[0],
        pOut[1],
        pOut[2],
        isCard ? 1.0 : rgb[0],
        isCard ? 1.0 : rgb[1],
        isCard ? 1.0 : rgb[2],
        isDimmed ? 0.15 : isCard ? 0.9 : 0.45
      );
    }

    // Ponteiro indicador de ângulo durante a rotação ativa
    if (isActive) {
      const zeroPt = ringPoint(axis, ringR, 0);
      const liveRad = axis === "z" ? -(liveAxisDeltaDeg * Math.PI) / 180 : (liveAxisDeltaDeg * Math.PI) / 180;
      const curPt = ringPoint(axis, ringR, liveRad);
      push(cx, cy, cz, zeroPt[0], zeroPt[1], zeroPt[2], rgb[0], rgb[1], rgb[2], 0.45);
      push(cx, cy, cz, curPt[0], curPt[1], curPt[2], 1.0, 1.0, 1.0, 0.95);
    }
  };

  // 1. Círculo AZUL/CIANO horizontal (gira deitado na chapa)
  drawAxisCircle(
    "z",
    hasError ? [0.98, 0.36, 0.48] : [0.16, 0.84, 0.98],
    [0.62, 0.97, 1.0],
    -(liveZDeg * Math.PI) / 180
  );

  // 2. Círculo VERMELHO vertical (eixo X — vira frente/trás, de lado ou de cabeça para baixo)
  drawAxisCircle("x", [0.96, 0.30, 0.36], [1.0, 0.66, 0.70], (liveAxisDeltaDeg * Math.PI) / 180);

  // 3. Círculo VERDE vertical (eixo Y — vira esquerda/direita, de lado ou de cabeça para baixo)
  drawAxisCircle("y", [0.20, 0.88, 0.50], [0.62, 1.0, 0.78], (liveAxisDeltaDeg * Math.PI) / 180);

  // Guias sutis na chapa durante arraste XY
  if (activeMode === "move") {
    const rM = hasError ? 0.98 : 0.18;
    const gM = hasError ? 0.36 : 0.86;
    const bM = hasError ? 0.48 : 0.98;
    push(0, cy, 0.28, plateW, cy, 0.28, rM, gM, bM, 0.45);
    push(cx, 0, 0.28, cx, plateD, 0.28, rM, gM, bM, 0.45);
  }

  return {
    positions: new Float32Array(pos),
    colors: new Float32Array(col),
  };
}

/** Constrói geometria 3D (triângulos translúcidos + bordas vivas) das zonas bloqueadas sem luz UV na chapa. */
function buildExclusionZonesGeometry3D(
  zones: PlateExclusionZone[],
  plateW: number,
  plateD: number
): {
  triPos: Float32Array;
  triCol: Float32Array;
  linePos: Float32Array;
  lineCol: Float32Array;
} {
  const triPos: number[] = [];
  const triCol: number[] = [];
  const linePos: number[] = [];
  const lineCol: number[] = [];

  const clampX = (x: number) => Math.max(0.1, Math.min(plateW - 0.1, x));
  const clampY = (y: number) => Math.max(0.1, Math.min(plateD - 0.1, y));

  const pushTri = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    z: number,
    r: number,
    g: number,
    b: number,
    a: number
  ) => {
    triPos.push(x0, y0, z, x1, y1, z, x2, y2, z);
    triCol.push(r, g, b, a, r, g, b, a, r, g, b, a);
  };

  const pushLine = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    z: number,
    r: number,
    g: number,
    b: number,
    a: number
  ) => {
    linePos.push(x0, y0, z, x1, y1, z);
    lineCol.push(r, g, b, a, r, g, b, a);
  };

  const pushDisc = (
    cx: number,
    cy: number,
    rad: number,
    segs: number,
    zFill: number,
    alpha: number
  ) => {
    const ccx = clampX(cx);
    const ccy = clampY(cy);
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      pushTri(
        ccx,
        ccy,
        clampX(cx + Math.cos(a0) * rad),
        clampY(cy + Math.sin(a0) * rad),
        clampX(cx + Math.cos(a1) * rad),
        clampY(cy + Math.sin(a1) * rad),
        zFill,
        0.96,
        0.18,
        0.34,
        alpha
      );
    }
  };

  const zFill = 0.22;
  const zLine = 0.32;

  for (const z of zones) {
    const isDraft = z.id === "__draft__";
    const fillAlpha = isDraft ? 0.42 : 0.32;
    const borderR = isDraft ? 1.0 : 0.99;
    const borderG = isDraft ? 0.62 : 0.36;
    const borderB = isDraft ? 0.68 : 0.46;

    if (z.kind === "circle") {
      if (!(z.r > 0)) continue;
      const segs = 36;
      pushDisc(z.cx, z.cy, z.r, segs, zFill, fillAlpha);
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        pushLine(
          clampX(z.cx + Math.cos(a0) * z.r),
          clampY(z.cy + Math.sin(a0) * z.r),
          clampX(z.cx + Math.cos(a1) * z.r),
          clampY(z.cy + Math.sin(a1) * z.r),
          zLine,
          borderR,
          borderG,
          borderB,
          0.98
        );
      }
      // Listras diagonais sutis dentro do círculo para leitura imediata em 3D
      const step = Math.max(4.5, z.r * 0.42);
      for (let d = -z.r + step * 0.5; d < z.r; d += step) {
        const half = Math.sqrt(Math.max(0, z.r * z.r - d * d));
        if (half < 1.5) continue;
        const k = 0.70710678;
        const x0 = z.cx + (d - half) * k;
        const y0 = z.cy + (d + half) * k;
        const x1 = z.cx + (d + half) * k;
        const y1 = z.cy + (d - half) * k;
        pushLine(clampX(x0), clampY(y0), clampX(x1), clampY(y1), zLine, 1.0, 0.40, 0.50, 0.45);
      }
    } else if (z.points.length > 0) {
      const pts = z.points;
      const rad = Math.max(1.0, z.radius);

      // Preenchimento interno por scanline para curvas/círculos desenhados à mão (funciona com qualquer forma côncava!)
      if (z.filled && pts.length >= 3) {
        let minY = Infinity;
        let maxY = -Infinity;
        for (let i = 0; i < pts.length; i++) {
          if (pts[i][1] < minY) minY = pts[i][1];
          if (pts[i][1] > maxY) maxY = pts[i][1];
        }
        const scanStep = 1.6;
        for (let y = minY; y < maxY; y += scanStep) {
          const ym = y + scanStep * 0.5;
          const xs: number[] = [];
          for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            const yi = pts[i][1];
            const yj = pts[j][1];
            if ((yi <= ym && yj > ym) || (yj <= ym && yi > ym)) {
              const xi = pts[i][0];
              const xj = pts[j][0];
              xs.push(xi + ((ym - yi) / (yj - yi)) * (xj - xi));
            }
          }
          xs.sort((a, b) => a - b);
          const y0 = clampY(y);
          const y1 = clampY(Math.min(maxY, y + scanStep));
          for (let k = 0; k + 1 < xs.length; k += 2) {
            const x0 = clampX(xs[k]);
            const x1 = clampX(xs[k + 1]);
            if (x1 - x0 < 0.2) continue;
            pushTri(x0, y0, x1, y0, x1, y1, zFill, 0.96, 0.18, 0.34, fillAlpha);
            pushTri(x0, y0, x1, y1, x0, y1, zFill, 0.96, 0.18, 0.34, fillAlpha);
          }
        }
      }

      // Cápsulas do pincel ao longo do traço
      if (pts.length === 1) {
        pushDisc(pts[0][0], pts[0][1], rad, 14, zFill, fillAlpha);
      } else {
        for (let i = 1; i < pts.length; i++) {
          const [ax, ay] = pts[i - 1];
          const [bx, by] = pts[i];
          const dx = bx - ax;
          const dy = by - ay;
          const len = Math.hypot(dx, dy) || 1;
          const nx = (-dy / len) * rad;
          const ny = (dx / len) * rad;
          const p0x = clampX(ax + nx), p0y = clampY(ay + ny);
          const p1x = clampX(ax - nx), p1y = clampY(ay - ny);
          const p2x = clampX(bx - nx), p2y = clampY(by - ny);
          const p3x = clampX(bx + nx), p3y = clampY(by + ny);
          pushTri(p0x, p0y, p1x, p1y, p2x, p2y, zFill, 0.96, 0.18, 0.34, fillAlpha);
          pushTri(p0x, p0y, p2x, p2y, p3x, p3y, zFill, 0.96, 0.18, 0.34, fillAlpha);
          pushLine(clampX(ax), clampY(ay), clampX(bx), clampY(by), zLine, borderR, borderG, borderB, 0.96);
        }
        if (z.filled && pts.length >= 3) {
          const last = pts[pts.length - 1];
          pushLine(clampX(last[0]), clampY(last[1]), clampX(pts[0][0]), clampY(pts[0][1]), zLine, borderR, borderG, borderB, 0.96);
        }
        pushDisc(pts[0][0], pts[0][1], rad, 10, zFill, fillAlpha);
        pushDisc(pts[pts.length - 1][0], pts[pts.length - 1][1], rad, 10, zFill, fillAlpha);
      }
    }
  }

  return {
    triPos: new Float32Array(triPos),
    triCol: new Float32Array(triCol),
    linePos: new Float32Array(linePos),
    lineCol: new Float32Array(lineCol),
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

interface OrigPieceSnapshot {
  id: string;
  x: number;
  y: number;
  angle: number;
  cx: number;
  cy: number;
  cz: number;
  topZ: number;
}

interface LiveTransform3D {
  mode: "move" | "rotate";
  axis: GizmoAxis;
  ids: string[];
  idSet: Set<string>;
  primaryId: string;
  wasAlreadySelectedMulti: boolean;
  origById: Map<string, OrigPieceSnapshot>;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  lastClientX: number;
  lastClientY: number;
  moved: boolean;
  // Move
  grabZ: number;
  startWorldX: number;
  startWorldY: number;
  dxMm: number;
  dyMm: number;
  // Rotate (X, Y ou Z)
  centerX: number;
  centerY: number;
  centerZ: number;
  lastPointerAngleRad: number | null;
  accumRad: number;
  origAngleDeg: number;
  deltaAngleDeg: number;
}

interface MarqueeState {
  pointerId: number;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  moved: boolean;
  additive: boolean;
  prevIds: string[];
  liveHitIds: Set<string>;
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
  selectedIds: Set<string>;
  collisions: CollisionReport;
  maxModelZ: number;
  exclusionZones: PlateExclusionZone[];
  drawMode: boolean;
  drawTool: "freehand" | "circle" | "eraser";
  drawBrushMm: number;
  onExclusionZonesChange: (zones: PlateExclusionZone[]) => void;
  onSelectIds: (ids: string[]) => void;
  onMovePieces: (moves: Array<{ id: string; x: number; y: number }>) => void;
  onRotatePiece: (id: string, deltaDeg: number) => void;
  onRotatePiecesZ: (updates: Array<{ id: string; centerX: number; centerY: number; angle: number }>) => void;
  onTiltPieces3D: (ids: string[], axis: "x" | "y", angleDeg: number) => void;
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
  selectedIds,
  collisions,
  maxModelZ,
  exclusionZones,
  drawMode,
  drawTool,
  drawBrushMm,
  onExclusionZonesChange,
  onSelectIds,
  onMovePieces,
  onRotatePiece,
  onRotatePiecesZ,
  onTiltPieces3D,
}: PlateWebGLViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frontElRef = useRef<HTMLDivElement>(null);
  const marqueeElRef = useRef<HTMLDivElement>(null);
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
  const hoveredAxisRef = useRef<GizmoAxis | null>(null);
  const lastGizmoCenterRef = useRef<GizmoCenterInfo | null>(null);
  const marqueeRef = useRef<MarqueeState | null>(null);
  const liveDraw3DRef = useRef<{
    tool: "freehand" | "circle" | "eraser";
    pointerId: number;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
    points: Array<[number, number]>;
  } | null>(null);
  const exclusionZonesRef = useRef(exclusionZones);
  exclusionZonesRef.current = exclusionZones;

  // Interação de câmera (botão direito = órbita 360°, botão do meio / Shift+direito = pan)
  const camDragRef = useRef<{
    mode: "orbit" | "pan";
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null>(null);

  const [colorMode, setColorMode] = useState<"halot" | "patient">("halot");
  const [showLabels, setShowLabels] = useState<boolean>(true);
  const [cursorKind, setCursorKind] = useState<"default" | "move" | "rotate" | "dragging">("default");
  const [webglError, setWebglError] = useState<string | null>(null);

  // Refs espelhados para callbacks nativos (wheel / pointer) sempre verem valores atuais
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const onRotatePieceRef = useRef(onRotatePiece);
  onRotatePieceRef.current = onRotatePiece;

  const labelDescriptors = useMemo<LabelDescriptor[]>(() => {
    return placed.map((p, idx) => {
      const hasError =
        collisions.collidingIds.has(p.id) ||
        collisions.outOfBoundsIds.has(p.id) ||
        collisions.excludedIds.has(p.id);
      const isSelected = selectedIds.has(p.id);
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
  }, [placed, collisions, selectedIds, colorMode, displayLabelById, lockedIds]);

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

  // Calcula (com cache!) a matriz 3D base + aplica deslocamento ou giro 3D (X/Y/Z) ao vivo em O(1) na GPU!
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

      const isLive = live !== null && live.idSet.has(p.id);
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

      const snap = live.origById.get(p.id);
      const origX = snap?.x ?? p.x;
      const origY = snap?.y ?? p.y;
      const origAngle = snap?.angle ?? p.angle;
      const pieceCx = snap?.cx ?? p.x + p.placedW * 0.5;
      const pieceCy = snap?.cy ?? p.y + p.placedD * 0.5;
      const pieceCz = snap?.cz ?? topZ * 0.5;

      if (live.mode === "move") {
        const curX = origX + live.dxMm;
        const curY = origY + live.dyMm;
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
          liveAngleDeg: origAngle,
          topZ,
        };
      }

      if (live.axis === "z") {
        // Giro horizontal (Z) em torno do centro da seleção (funciona p/ 1 ou vários modelos juntos!)
        const rotM = mat4RotateAboutPointZ(live.centerX, live.centerY, live.deltaAngleDeg);
        const m = mat4Multiply(rotM, baseMatrix);
        const rad = (live.deltaAngleDeg * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const vx = pieceCx - live.centerX;
        const vy = pieceCy - live.centerY;
        const curCx = live.centerX + vx * c + vy * s;
        const curCy = live.centerY - vx * s + vy * c;
        return {
          matrix: m,
          curX: p.x,
          curY: p.y,
          curCx,
          curCy,
          liveAngleDeg: (((origAngle + live.deltaAngleDeg) % 360) + 360) % 360,
          topZ,
        };
      }

      // Giro vertical 3D (X vermelho ou Y verde): gira cada modelo selecionado em torno do próprio centro 3D!
      const rotM = mat4RotateAboutPointAxis(pieceCx, pieceCy, pieceCz, live.axis, live.deltaAngleDeg);
      const m = mat4Multiply(rotM, baseMatrix);
      return {
        matrix: m,
        curX: p.x,
        curY: p.y,
        curCx: pieceCx,
        curCy: pieceCy,
        liveAngleDeg: origAngle,
        topZ: Math.max(topZ, Math.max(p.placedW, p.placedD) * 0.65),
      };
    },
    [trianglesById]
  );

  const computeSceneCamera = useCallback(
    (aspect: number) => {
      const cam = cameraRef.current;
      const baseRadius = Math.hypot(plateW, plateD) * 1.02;
      const r = Math.max(55, baseRadius * cam.distance);
      const targetX = plateW * 0.5 + cam.panX;
      const targetY = plateD * 0.5 + cam.panY;
      const targetZ = Math.max(6, (maxModelZ || 18) * 0.35);

      const cosE = Math.cos(cam.elevation);
      const sinE = Math.sin(cam.elevation);
      const eyeX = targetX + Math.sin(cam.azimuth) * cosE * r;
      const eyeY = targetY - Math.cos(cam.azimuth) * cosE * r;
      const eyeZ = targetZ + sinE * r;

      const proj = mat4Perspective((36 * Math.PI) / 180, aspect, 1.0, r * 8 + 600);
      const view = mat4LookAt([eyeX, eyeY, eyeZ], [targetX, targetY, targetZ], [0, 0, 1]);
      const vp = mat4Multiply(proj, view);
      return {
        vp,
        eye: [eyeX, eyeY, eyeZ] as [number, number, number],
        target: [targetX, targetY, targetZ] as [number, number, number],
      };
    },
    [plateW, plateD, maxModelZ]
  );

  // Render principal em GPU (WebGL — malha 100% + Gizmo 3D de 3 círculos + caixa de seleção)
  const renderScene = useCallback(() => {
    const canvas = canvasRef.current;
    const gl = glRef.current;
    const progs = programsRef.current;
    if (!canvas || !gl || !progs || !(plateW > 0 && plateD > 0)) return;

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
    const marquee = marqueeRef.current;
    const effCol = liveCollisionRef.current || collisions;

    // Conjunto efetivo de selecionados (inclui prévia ao vivo da caixa de seleção estilo Windows!)
    const effectiveSelected = new Set<string>();
    if (marquee && marquee.moved) {
      if (marquee.additive) marquee.prevIds.forEach((id) => effectiveSelected.add(id));
      marquee.liveHitIds.forEach((id) => effectiveSelected.add(id));
    } else if (live) {
      live.ids.forEach((id) => effectiveSelected.add(id));
    } else {
      selectedIds.forEach((id) => effectiveSelected.add(id));
    }

    // 3. Modelos odontológicos 3D em resolução 100% completa
    gl.useProgram(progs.mesh);
    gl.uniformMatrix4fv(progs.uMeshViewProj, false, vp);
    gl.uniform3f(progs.uMeshCameraPos, eye[0], eye[1], eye[2]);
    gl.uniform1f(progs.uMeshIsPlate, 0.0);

    let selMinX = Infinity;
    let selMaxX = -Infinity;
    let selMinY = Infinity;
    let selMaxY = -Infinity;
    let selMaxZ = 0;
    let selCount = 0;
    let selHasErr = false;
    let singleLiveZDeg = 0;

    placed.forEach((p, idx) => {
      const hasError =
        effCol.collidingIds.has(p.id) ||
        effCol.outOfBoundsIds.has(p.id) ||
        effCol.excludedIds.has(p.id);
      const isSelected = effectiveSelected.has(p.id);
      const mesh = getMeshVbo(gl, p);
      const tr = computePieceTransform(p, live);

      if (isSelected) {
        selCount++;
        if (hasError) selHasErr = true;
        const halfW = p.placedW * 0.5;
        const halfD = p.placedD * 0.5;
        if (tr.curCx - halfW < selMinX) selMinX = tr.curCx - halfW;
        if (tr.curCx + halfW > selMaxX) selMaxX = tr.curCx + halfW;
        if (tr.curCy - halfD < selMinY) selMinY = tr.curCy - halfD;
        if (tr.curCy + halfD > selMaxY) selMaxY = tr.curCy + halfD;
        if (tr.topZ > selMaxZ) selMaxZ = tr.topZ;
        singleLiveZDeg = tr.liveAngleDeg;
      }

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

      // Atualiza etiqueta do paciente diretamente no DOM (120 FPS)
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

    // 3.5 Áreas bloqueadas sem luz UV desenhadas sobre a chapa 3D
    let hudInfo: { sx: number; sy: number; text: string; borderColor: string; bgColor: string } | null = null;
    const liveDraft3D = liveDraw3DRef.current;
    const zonesToDraw: PlateExclusionZone[] = [...exclusionZones];
    if (liveDraft3D && liveDraft3D.tool === "circle") {
      const r = Math.hypot(liveDraft3D.curX - liveDraft3D.startX, liveDraft3D.curY - liveDraft3D.startY);
      zonesToDraw.push({
        id: "__draft__",
        kind: "circle",
        cx: liveDraft3D.startX,
        cy: liveDraft3D.startY,
        r: Math.max(1.5, r),
      });
      const phud = projectPoint3D(vp, liveDraft3D.startX, liveDraft3D.startY, 8, cssW, cssH);
      if (phud.visible) {
        hudInfo = {
          sx: phud.sx,
          sy: phud.sy,
          text: `Área sem UV · Ø ${(Math.max(1.5, r) * 2).toFixed(0)} mm`,
          borderColor: "#fda4af",
          bgColor: "rgba(136, 19, 55, 0.94)",
        };
      }
    } else if (liveDraft3D && liveDraft3D.tool === "freehand" && liveDraft3D.points.length > 0) {
      const filled = shouldAutoFillStroke(liveDraft3D.points, drawBrushMm);
      zonesToDraw.push({
        id: "__draft__",
        kind: "stroke",
        points: liveDraft3D.points,
        radius: drawBrushMm,
        filled,
      });
      if (filled) {
        const phud = projectPoint3D(vp, liveDraft3D.curX, liveDraft3D.curY, 8, cssW, cssH);
        if (phud.visible) {
          hudInfo = {
            sx: phud.sx,
            sy: phud.sy,
            text: "Área fechada (sem UV)",
            borderColor: "#fda4af",
            bgColor: "rgba(136, 19, 55, 0.94)",
          };
        }
      }
    }

    if (zonesToDraw.length > 0 && gizmoVboRef.current) {
      const exGeom = buildExclusionZonesGeometry3D(zonesToDraw, plateW, plateD);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(progs.line);
      gl.uniformMatrix4fv(progs.uLineViewProj, false, vp);
      gl.depthMask(false);

      if (exGeom.triPos.length > 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, gizmoVboRef.current.pos);
        gl.bufferData(gl.ARRAY_BUFFER, exGeom.triPos, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(progs.linePosLoc);
        gl.vertexAttribPointer(progs.linePosLoc, 3, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, gizmoVboRef.current.col);
        gl.bufferData(gl.ARRAY_BUFFER, exGeom.triCol, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(progs.lineColLoc);
        gl.vertexAttribPointer(progs.lineColLoc, 4, gl.FLOAT, false, 0, 0);

        gl.depthFunc(gl.LEQUAL);
        gl.drawArrays(gl.TRIANGLES, 0, exGeom.triPos.length / 3);
      }

      if (exGeom.linePos.length > 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, gizmoVboRef.current.pos);
        gl.bufferData(gl.ARRAY_BUFFER, exGeom.linePos, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(progs.linePosLoc);
        gl.vertexAttribPointer(progs.linePosLoc, 3, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, gizmoVboRef.current.col);
        gl.bufferData(gl.ARRAY_BUFFER, exGeom.lineCol, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(progs.lineColLoc);
        gl.vertexAttribPointer(progs.lineColLoc, 4, gl.FLOAT, false, 0, 0);

        gl.depthFunc(gl.LEQUAL);
        gl.drawArrays(gl.LINES, 0, exGeom.linePos.length / 3);

        // Contorno raio-X sutil por baixo dos modelos para nunca perder a referência da zona sem UV
        const xrayEx = new Float32Array(exGeom.lineCol.length);
        for (let i = 0; i < exGeom.lineCol.length; i += 4) {
          xrayEx[i] = exGeom.lineCol[i];
          xrayEx[i + 1] = exGeom.lineCol[i + 1];
          xrayEx[i + 2] = exGeom.lineCol[i + 2];
          xrayEx[i + 3] = exGeom.lineCol[i + 3] * 0.42;
        }
        gl.bufferData(gl.ARRAY_BUFFER, xrayEx, gl.DYNAMIC_DRAW);
        gl.depthFunc(gl.GREATER);
        gl.drawArrays(gl.LINES, 0, exGeom.linePos.length / 3);
      }

      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.disableVertexAttribArray(progs.lineColLoc);
      gl.disable(gl.BLEND);
    }

    // 4. Gizmo 3D Esférico estilo Halot Box (Círculo Azul Z + Vermelho X + Verde Y)
    if (!drawMode && selCount > 0 && gizmoVboRef.current && !(marquee && marquee.moved)) {
      const gCx =
        live && live.mode === "rotate" ? live.centerX : (selMinX + selMaxX) * 0.5;
      const gCy =
        live && live.mode === "rotate" ? live.centerY : (selMinY + selMaxY) * 0.5;
      const gCz =
        live && live.mode === "rotate" ? live.centerZ : Math.max(selMaxZ * 0.5, 10);
      const spanW = Math.max(12, selMaxX - selMinX);
      const spanD = Math.max(12, selMaxY - selMinY);
      const rawR = Math.max(Math.hypot(spanW, spanD) * 0.5 + 4.5, selMaxZ * 0.58 + 5);
      const ringR = Math.min(Math.max(plateW, plateD) * 0.48, rawR);

      lastGizmoCenterRef.current = { cx: gCx, cy: gCy, cz: gCz, ringR };

      const gizmoMode: "idle" | "move" | "rotate" = live ? live.mode : "idle";
      const activeAxis: GizmoAxis | null = live && live.mode === "rotate" ? live.axis : null;
      const gizmo = buildSelectedGizmoLines(
        gCx,
        gCy,
        gCz,
        ringR,
        selCount === 1 ? singleLiveZDeg : live?.deltaAngleDeg || 0,
        plateW,
        plateD,
        selHasErr,
        gizmoMode,
        activeAxis,
        hoveredAxisRef.current,
        live?.deltaAngleDeg || 0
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

      // Passo 1: partes na frente (nítidas)
      gl.depthMask(false);
      gl.depthFunc(gl.LEQUAL);
      gl.drawArrays(gl.LINES, 0, gizmo.positions.length / 3);

      // Passo 2: partes ocultas atrás dos modelos / chapa (efeito raio-X CAD!)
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

      if (live && live.moved) {
        const projHud = projectPoint3D(vp, gCx, gCy, selMaxZ + 14, cssW, cssH);
        if (projHud.visible) {
          if (live.mode === "rotate") {
            const normDeg = (((Math.round(live.deltaAngleDeg) % 360) + 360) % 360);
            const axisLabel = live.axis === "x" ? "X" : live.axis === "y" ? "Y" : "Z";
            const borderColor =
              live.axis === "x" ? "#f87171" : live.axis === "y" ? "#34d399" : "#22d3ee";
            hudInfo = {
              sx: projHud.sx,
              sy: projHud.sy,
              text: `${axisLabel}: ${normDeg}°`,
              borderColor,
              bgColor: "rgba(9, 15, 28, 0.94)",
            };
          } else {
            const dxStr = (Math.round(live.dxMm * 10) / 10).toFixed(1);
            const dyStr = (Math.round(live.dyMm * 10) / 10).toFixed(1);
            hudInfo = {
              sx: projHud.sx,
              sy: projHud.sy,
              text: selHasErr ? `Colisão · Δ ${dxStr}, ${dyStr} mm` : `Δ ${dxStr}, ${dyStr} mm`,
              borderColor: selHasErr ? "#fb7185" : "#22d3ee",
              bgColor: selHasErr ? "rgba(136, 19, 55, 0.95)" : "rgba(9, 15, 28, 0.94)",
            };
          }
        }
      }
    } else {
      lastGizmoCenterRef.current = null;
    }

    // Atualiza HUD ao vivo
    const hudEl = liveHudElRef.current;
    if (hudEl) {
      if (hudInfo) {
        hudEl.style.visibility = "visible";
        hudEl.style.transform = `translate3d(${hudInfo.sx.toFixed(1)}px, ${hudInfo.sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
        hudEl.textContent = hudInfo.text;
        hudEl.style.borderColor = hudInfo.borderColor;
        hudEl.style.backgroundColor = hudInfo.bgColor;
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
    selectedIds,
    exclusionZones,
    drawMode,
    drawBrushMm,
    colorMode,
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

  // Scroll estilo Halot Box: avança para onde você aponta/olha e recua no sentido oposto!
  // Ex.: olhando/apontando para a esquerda e rolando para trás, a câmera recua para a direita!
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.altKey && selectedIdsRef.current.size === 1) {
        const onlyId = Array.from(selectedIdsRef.current)[0];
        onRotatePieceRef.current(onlyId, e.deltaY < 0 ? 5 : -5);
        return;
      }

      camAnimRef.current = null;
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(320, rect.width || 900);
      const cssH = Math.max(320, rect.height || 520);
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const aspect = cssW / cssH;

      const beforeCam = computeSceneCamera(aspect);
      const invBefore = mat4Invert(beforeCam.vp);
      const cam = cameraRef.current;
      const oldDist = cam.distance;
      const factor = e.deltaY < 0 ? 0.87 : 1.15;
      const newDist = Math.max(0.22, Math.min(3.0, +(oldDist * factor).toFixed(4)));

      if (invBefore && newDist !== oldDist) {
        const rayBefore = unprojectRay(invBefore, mx, my, cssW, cssH);
        const maxReach = Math.hypot(plateW, plateD) * 2.4;

        // Tenta ancorar primeiro no plano da chapa Z=0; em ângulos bem rasos usa o plano perpendicular à câmera
        let planePt: [number, number, number] = [beforeCam.target[0], beforeCam.target[1], 0];
        let planeN: [number, number, number] = [0, 0, 1];
        let hitBefore = rayBefore
          ? intersectRayPlane(rayBefore, planePt[0], planePt[1], planePt[2], planeN[0], planeN[1], planeN[2])
          : null;

        if (
          !hitBefore ||
          Math.hypot(hitBefore.x - beforeCam.target[0], hitBefore.y - beforeCam.target[1]) > maxReach
        ) {
          const fx = beforeCam.target[0] - beforeCam.eye[0];
          const fy = beforeCam.target[1] - beforeCam.eye[1];
          const fz = beforeCam.target[2] - beforeCam.eye[2];
          const fLen = Math.hypot(fx, fy, fz) || 1;
          planePt = [beforeCam.target[0], beforeCam.target[1], beforeCam.target[2]];
          planeN = [fx / fLen, fy / fLen, fz / fLen];
          hitBefore = rayBefore
            ? intersectRayPlane(rayBefore, planePt[0], planePt[1], planePt[2], planeN[0], planeN[1], planeN[2])
            : null;
        }

        cam.distance = newDist;

        if (hitBefore) {
          const afterCam = computeSceneCamera(aspect);
          const invAfter = mat4Invert(afterCam.vp);
          const rayAfter = invAfter ? unprojectRay(invAfter, mx, my, cssW, cssH) : null;
          const hitAfter = rayAfter
            ? intersectRayPlane(rayAfter, planePt[0], planePt[1], planePt[2], planeN[0], planeN[1], planeN[2])
            : null;
          if (hitAfter) {
            const dx = hitBefore.x - hitAfter.x;
            const dy = hitBefore.y - hitAfter.y;
            const maxStep = Math.hypot(plateW, plateD) * 0.45;
            if (Math.hypot(dx, dy) <= maxStep) {
              cam.panX = Math.max(-plateW * 1.4, Math.min(plateW * 1.4, cam.panX + dx));
              cam.panY = Math.max(-plateD * 1.4, Math.min(plateD * 1.4, cam.panY + dy));
            }
          }
        }
      } else {
        cam.distance = newDist;
      }

      scheduleRender();
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [computeSceneCamera, plateW, plateD, scheduleRender]);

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

  // Hit-test exato em pixels de tela nos 3 círculos de rotação (Azul Z, Vermelho X, Verde Y)!
  const hitTestGizmoRings = useCallback(
    (clientX: number, clientY: number): GizmoAxis | null => {
      const canvas = canvasRef.current;
      const vp = lastVpRef.current;
      const gc = lastGizmoCenterRef.current;
      if (!canvas || !vp || !gc) return null;

      const rect = canvas.getBoundingClientRect();
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      const cssW = rect.width;
      const cssH = rect.height;

      const ringPt = (axis: GizmoAxis, rad: number): [number, number, number] => {
        const ca = Math.cos(rad);
        const sa = Math.sin(rad);
        if (axis === "z") return [gc.cx + ca * gc.ringR, gc.cy + sa * gc.ringR, gc.cz];
        if (axis === "x") return [gc.cx, gc.cy + ca * gc.ringR, gc.cz + sa * gc.ringR];
        return [gc.cx + ca * gc.ringR, gc.cy, gc.cz - sa * gc.ringR];
      };

      let bestAxis: GizmoAxis | null = null;
      let bestScore = Infinity;
      const grabTolPx = 14;
      const segs = 48;

      (["x", "y", "z"] as const).forEach((axis) => {
        let minDist = Infinity;
        let minNdcZ = 2;
        let prev = projectPoint3D(vp, ...ringPt(axis, 0), cssW, cssH);
        for (let i = 1; i <= segs; i++) {
          const cur = projectPoint3D(vp, ...ringPt(axis, (i / segs) * Math.PI * 2), cssW, cssH);
          if (prev.visible && cur.visible) {
            const d = distPointToSegment2D(mx, my, prev.sx, prev.sy, cur.sx, cur.sy);
            if (d < minDist) {
              minDist = d;
              minNdcZ = Math.min(prev.ndcZ, cur.ndcZ);
            }
          }
          prev = cur;
        }
        if (minDist <= grabTolPx) {
          // Desempate por proximidade + profundidade (anel da frente vence no cruzamento)
          const score = minDist + minNdcZ * 4;
          if (score < bestScore) {
            bestScore = score;
            bestAxis = axis;
          }
        }
      });

      return bestAxis;
    },
    []
  );

  // Calcula quais modelos estão dentro do retângulo de seleção (estilo área de trabalho Windows!)
  const computePiecesInMarquee = useCallback(
    (x0: number, y0: number, x1: number, y1: number): Set<string> => {
      const hits = new Set<string>();
      const canvas = canvasRef.current;
      const vp = lastVpRef.current;
      if (!canvas || !vp) return hits;

      const rect = canvas.getBoundingClientRect();
      const cssW = rect.width;
      const cssH = rect.height;
      const left = Math.min(x0, x1);
      const right = Math.max(x0, x1);
      const top = Math.min(y0, y1);
      const bottom = Math.max(y0, y1);

      for (const p of placed) {
        const tr = computePieceTransform(p, null);
        const corners: Array<[number, number, number]> = [
          [p.x, p.y, 0],
          [p.x + p.placedW, p.y, 0],
          [p.x + p.placedW, p.y + p.placedD, 0],
          [p.x, p.y + p.placedD, 0],
          [p.x, p.y, tr.topZ],
          [p.x + p.placedW, p.y, tr.topZ],
          [p.x + p.placedW, p.y + p.placedD, tr.topZ],
          [p.x, p.y + p.placedD, tr.topZ],
          [tr.curCx, tr.curCy, tr.topZ * 0.5],
        ];
        let pMinX = Infinity;
        let pMaxX = -Infinity;
        let pMinY = Infinity;
        let pMaxY = -Infinity;
        let anyVis = false;
        for (const [cx, cy, cz] of corners) {
          const pr = projectPoint3D(vp, cx, cy, cz, cssW, cssH);
          if (pr.visible) {
            anyVis = true;
            if (pr.sx < pMinX) pMinX = pr.sx;
            if (pr.sx > pMaxX) pMaxX = pr.sx;
            if (pr.sy < pMinY) pMinY = pr.sy;
            if (pr.sy > pMaxY) pMaxY = pr.sy;
          }
        }
        if (anyVis && pMaxX >= left && pMinX <= right && pMaxY >= top && pMinY <= bottom) {
          hits.add(p.id);
        }
      }
      return hits;
    },
    [placed, computePieceTransform]
  );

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

  // Monta snapshot de 1 ou vários modelos selecionados para mover/girar juntos
  const buildOrigSnapshots = useCallback(
    (ids: string[]) => {
      const map = new Map<string, OrigPieceSnapshot>();
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let maxZ = 0;
      for (const id of ids) {
        const p = placed.find((x) => x.id === id);
        if (!p) continue;
        const tr = computePieceTransform(p, null);
        const cx = p.x + p.placedW * 0.5;
        const cy = p.y + p.placedD * 0.5;
        map.set(id, {
          id,
          x: p.x,
          y: p.y,
          angle: p.angle,
          cx,
          cy,
          cz: tr.topZ * 0.5,
          topZ: tr.topZ,
        });
        if (p.x < minX) minX = p.x;
        if (p.x + p.placedW > maxX) maxX = p.x + p.placedW;
        if (p.y < minY) minY = p.y;
        if (p.y + p.placedD > maxY) maxY = p.y + p.placedD;
        if (tr.topZ > maxZ) maxZ = tr.topZ;
      }
      return {
        map,
        centerX: Number.isFinite(minX) ? (minX + maxX) * 0.5 : plateW * 0.5,
        centerY: Number.isFinite(minY) ? (minY + maxY) * 0.5 : plateD * 0.5,
        centerZ: Math.max(maxZ * 0.5, 10),
        maxZ,
      };
    },
    [placed, computePieceTransform, plateW, plateD]
  );

  // Inicia arraste de 1 ou todos os modelos selecionados na chapa 3D
  const beginPieceMove = useCallback(
    (
      clickedPiece: PlacedItem,
      pointerId: number,
      clientX: number,
      clientY: number,
      shiftKey: boolean
    ) => {
      if (shiftKey) {
        const next = new Set(selectedIds);
        if (next.has(clickedPiece.id)) next.delete(clickedPiece.id);
        else next.add(clickedPiece.id);
        onSelectIds(Array.from(next));
        return false;
      }

      const alreadyInMulti = selectedIds.has(clickedPiece.id) && selectedIds.size > 1;
      const moveIds = alreadyInMulti ? Array.from(selectedIds) : [clickedPiece.id];
      if (!alreadyInMulti) {
        onSelectIds([clickedPiece.id]);
      }

      const snaps = buildOrigSnapshots(moveIds);
      const primarySnap = snaps.map.get(clickedPiece.id);
      const grabZ = Math.min((primarySnap?.topZ || 14) * 0.42, 10);
      const worldPt = clientToPlaneZ(clientX, clientY, grabZ) || clientToPlaneZ(clientX, clientY, 0);
      if (!worldPt) return false;

      liveTransformRef.current = {
        mode: "move",
        axis: "z",
        ids: moveIds,
        idSet: new Set(moveIds),
        primaryId: clickedPiece.id,
        wasAlreadySelectedMulti: alreadyInMulti,
        origById: snaps.map,
        pointerId,
        startClientX: clientX,
        startClientY: clientY,
        lastClientX: clientX,
        lastClientY: clientY,
        moved: false,
        grabZ,
        startWorldX: worldPt.x,
        startWorldY: worldPt.y,
        dxMm: 0,
        dyMm: 0,
        centerX: snaps.centerX,
        centerY: snaps.centerY,
        centerZ: snaps.centerZ,
        lastPointerAngleRad: null,
        accumRad: 0,
        origAngleDeg: clickedPiece.angle,
        deltaAngleDeg: 0,
      };
      liveCollisionRef.current = null;
      setCursorKind("dragging");
      scheduleRender();
      return true;
    },
    [selectedIds, onSelectIds, buildOrigSnapshots, clientToPlaneZ, scheduleRender]
  );

  // Calcula ângulo do cursor no plano do anel escolhido (X, Y ou Z)
  const pointerAngleOnAxisPlane = useCallback(
    (clientX: number, clientY: number, axis: GizmoAxis, cx: number, cy: number, cz: number): number | null => {
      const canvas = canvasRef.current;
      const invVp = lastInvVpRef.current;
      if (!canvas || !invVp) return null;
      const rect = canvas.getBoundingClientRect();
      const ray = unprojectRay(invVp, clientX - rect.left, clientY - rect.top, rect.width, rect.height);
      if (!ray) return null;

      const nx = axis === "x" ? 1 : 0;
      const ny = axis === "y" ? 1 : 0;
      const nz = axis === "z" ? 1 : 0;
      // Se a câmera estiver olhando quase de quina (raso demais no plano), usa fallback suave em tela
      const grazing = Math.abs(ray.dx * nx + ray.dy * ny + ray.dz * nz);
      if (grazing < 0.14) return null;

      const hit = intersectRayPlane(ray, cx, cy, cz, nx, ny, nz);
      if (!hit) return null;

      if (axis === "z") return Math.atan2(hit.y - cy, hit.x - cx);
      if (axis === "x") return Math.atan2(hit.z - cz, hit.y - cy);
      // axis === "y": plano XZ
      return Math.atan2(-(hit.z - cz), hit.x - cx);
    },
    []
  );

  // Inicia rotação 3D ao vivo nos 3 círculos (Azul Z, Vermelho X ou Verde Y)
  const beginPieceRotateAxis = useCallback(
    (axis: GizmoAxis, pointerId: number, clientX: number, clientY: number) => {
      const ids = Array.from(selectedIds);
      if (ids.length === 0) return false;
      const snaps = buildOrigSnapshots(ids);
      const gc = lastGizmoCenterRef.current;
      const cx = gc?.cx ?? snaps.centerX;
      const cy = gc?.cy ?? snaps.centerY;
      const cz = gc?.cz ?? snaps.centerZ;
      const startAng = pointerAngleOnAxisPlane(clientX, clientY, axis, cx, cy, cz);

      liveTransformRef.current = {
        mode: "rotate",
        axis,
        ids,
        idSet: new Set(ids),
        primaryId: ids[0],
        wasAlreadySelectedMulti: false,
        origById: snaps.map,
        pointerId,
        startClientX: clientX,
        startClientY: clientY,
        lastClientX: clientX,
        lastClientY: clientY,
        moved: false,
        grabZ: cz,
        startWorldX: cx,
        startWorldY: cy,
        dxMm: 0,
        dyMm: 0,
        centerX: cx,
        centerY: cy,
        centerZ: cz,
        lastPointerAngleRad: startAng,
        accumRad: 0,
        origAngleDeg: ids.length === 1 ? snaps.map.get(ids[0])?.angle || 0 : 0,
        deltaAngleDeg: 0,
      };
      liveCollisionRef.current = null;
      setCursorKind("dragging");
      scheduleRender();
      return true;
    },
    [selectedIds, buildOrigSnapshots, pointerAngleOnAxisPlane, scheduleRender]
  );

  // Atualiza arraste em grupo ou rotação X/Y/Z ao vivo (60–120 FPS)
  const updateLiveTransform = useCallback(
    (clientX: number, clientY: number, shiftKey: boolean) => {
      const live = liveTransformRef.current;
      if (!live) return;

      const stepDx = clientX - live.lastClientX;
      const stepDy = clientY - live.lastClientY;
      live.lastClientX = clientX;
      live.lastClientY = clientY;

      if (Math.hypot(clientX - live.startClientX, clientY - live.startClientY) >= 3) {
        live.moved = true;
      }

      if (live.mode === "move") {
        const curPt = clientToPlaneZ(clientX, clientY, live.grabZ);
        if (!curPt) return;

        const rawDx = curPt.x - live.startWorldX;
        const rawDy = curPt.y - live.startWorldY;
        const step = shiftKey ? 1.0 : 0.25;
        live.dxMm = Math.round(rawDx / step) * step;
        live.dyMm = Math.round(rawDy / step) * step;

        const now = performance.now();
        if (now - lastCollisionCheckRef.current > 45) {
          lastCollisionCheckRef.current = now;
          const previewPlaced = placed.map((p) => {
            const orig = live.origById.get(p.id);
            if (!orig) return p;
            return { ...p, x: orig.x + live.dxMm, y: orig.y + live.dyMm };
          });
          liveCollisionRef.current = checkPlateCollisions(previewPlaced, plateW, plateD, gap, margin, exclusionZonesRef.current);
        }
      } else {
        const curAng = pointerAngleOnAxisPlane(
          clientX,
          clientY,
          live.axis,
          live.centerX,
          live.centerY,
          live.centerZ
        );
        if (curAng !== null && live.lastPointerAngleRad !== null) {
          let diff = curAng - live.lastPointerAngleRad;
          if (diff > Math.PI) diff -= Math.PI * 2;
          if (diff < -Math.PI) diff += Math.PI * 2;
          live.accumRad += diff;
          live.lastPointerAngleRad = curAng;
        } else {
          // Fallback suave quando olhando o anel vertical de quina
          live.accumRad += ((live.axis === "z" ? -stepDx : stepDy - stepDx * 0.4) * Math.PI) / 180;
          live.lastPointerAngleRad = curAng;
        }

        const rawDeg =
          live.axis === "z"
            ? -(live.accumRad * 180) / Math.PI
            : (live.accumRad * 180) / Math.PI;
        live.deltaAngleDeg = snapAngleHalot(rawDeg, shiftKey);

        if (live.axis === "z") {
          const now = performance.now();
          if (now - lastCollisionCheckRef.current > 65) {
            lastCollisionCheckRef.current = now;
            const rad = (live.deltaAngleDeg * Math.PI) / 180;
            const c = Math.cos(rad);
            const s = Math.sin(rad);
            const previewPlaced = placed.map((p) => {
              const orig = live.origById.get(p.id);
              if (!orig) return p;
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
              const vx = orig.cx - live.centerX;
              const vy = orig.cy - live.centerY;
              const newCx = live.centerX + vx * c + vy * s;
              const newCy = live.centerY - vx * s + vy * c;
              return {
                ...p,
                x: Math.round((newCx - rotData.placedW / 2) * 10) / 10,
                y: Math.round((newCy - rotData.placedD / 2) * 10) / 10,
                placedW: rotData.placedW,
                placedD: rotData.placedD,
                pix: rotData.pix,
              };
            });
            liveCollisionRef.current = checkPlateCollisions(previewPlaced, plateW, plateD, gap, margin, exclusionZonesRef.current);
          }
        }
      }

      scheduleRender();
    },
    [clientToPlaneZ, pointerAngleOnAxisPlane, placed, plateW, plateD, gap, margin, scheduleRender]
  );

  // Finaliza arraste / rotação 3D e grava no estado da mesa sem nenhum salto visual!
  const commitLiveTransform = useCallback(() => {
    const live = liveTransformRef.current;
    if (!live) return;

    liveTransformRef.current = null;
    liveCollisionRef.current = null;
    setCursorKind("default");

    if (live.mode === "move") {
      if (live.moved && (Math.abs(live.dxMm) >= 0.1 || Math.abs(live.dyMm) >= 0.1)) {
        const moves: Array<{ id: string; x: number; y: number }> = [];
        live.origById.forEach((orig, id) => {
          moves.push({
            id,
            x: Math.round((orig.x + live.dxMm) * 10) / 10,
            y: Math.round((orig.y + live.dyMm) * 10) / 10,
          });
        });
        onMovePieces(moves);
      } else {
        // Clique seco sem arrastar em 1 peça dentro de seleção múltipla -> foca só nela
        if (live.wasAlreadySelectedMulti) {
          onSelectIds([live.primaryId]);
        } else {
          scheduleRender();
        }
      }
      return;
    }

    // Modo rotação (Z horizontal ou X/Y vertical)
    if (live.moved && Math.abs(live.deltaAngleDeg) >= 1) {
      if (live.axis === "z") {
        const rad = (live.deltaAngleDeg * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const updates: Array<{ id: string; centerX: number; centerY: number; angle: number }> = [];
        live.origById.forEach((orig, id) => {
          const vx = orig.cx - live.centerX;
          const vy = orig.cy - live.centerY;
          const newCx = live.centerX + vx * c + vy * s;
          const newCy = live.centerY - vx * s + vy * c;
          const nextAngle = (((Math.round(orig.angle + live.deltaAngleDeg) % 360) + 360) % 360);
          updates.push({ id, centerX: newCx, centerY: newCy, angle: nextAngle });
        });
        onRotatePiecesZ(updates);
      } else {
        const normDeg = (((Math.round(live.deltaAngleDeg) % 360) + 360) % 360);
        if (normDeg !== 0) {
          onTiltPieces3D(live.ids, live.axis, normDeg);
        } else {
          scheduleRender();
        }
      }
    } else {
      scheduleRender();
    }
  }, [onMovePieces, onRotatePiecesZ, onTiltPieces3D, onSelectIds, scheduleRender]);

  // Atualiza caixa visual de seleção estilo área de trabalho Windows
  const updateMarqueeDom = (m: MarqueeState | null) => {
    const el = marqueeElRef.current;
    if (!el) return;
    if (!m || !m.moved) {
      el.style.visibility = "hidden";
      return;
    }
    const left = Math.min(m.startX, m.curX);
    const top = Math.min(m.startY, m.curY);
    const w = Math.abs(m.curX - m.startX);
    const h = Math.abs(m.curY - m.startY);
    el.style.visibility = "visible";
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
  };

  // Controles exatos do Halot Box:
  // - Botão DIREITO ("mirar"): gira a câmera 360° em qualquer lugar
  // - Botão DO MEIO ou Shift + Direito: arrasta a câmera (pan)
  // - Botão ESQUERDO ("atirar"): seleciona peça, move peça(s), gira nos 3 círculos (X/Y/Z) ou cria caixa de seleção no vazio!
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    camAnimRef.current = null;

    // Botão do meio ou Shift + Direito = Pan
    if (e.button === 1 || (e.button === 2 && e.shiftKey)) {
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

    // Botão DIREITO ("mirar") em qualquer lugar (mesmo em cima dos modelos!) = Girar câmera 360°
    if (e.button === 2 || e.altKey) {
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

    if (e.button !== 0) return;

    // Modo Desenhar área sem luz UV direto sobre a mesa 3D (botão direito continua orbitando a câmera!)
    if (drawMode) {
      const pt = clientToPlaneZ(e.clientX, e.clientY, 0);
      if (!pt) return;
      const cx = Math.max(0, Math.min(plateW, Math.round(pt.x * 10) / 10));
      const cy = Math.max(0, Math.min(plateD, Math.round(pt.y * 10) / 10));
      canvas.setPointerCapture(e.pointerId);
      if (drawTool === "eraser") {
        liveDraw3DRef.current = {
          tool: "eraser",
          pointerId: e.pointerId,
          startX: cx,
          startY: cy,
          curX: cx,
          curY: cy,
          points: [],
        };
        const tol = Math.max(4, drawBrushMm * 0.65);
        const cur = exclusionZonesRef.current;
        const filtered = cur.filter((z) => !isPointInExclusionZone(cx, cy, z, tol));
        if (filtered.length !== cur.length) onExclusionZonesChange(filtered);
      } else {
        liveDraw3DRef.current = {
          tool: drawTool,
          pointerId: e.pointerId,
          startX: cx,
          startY: cy,
          curX: cx,
          curY: cy,
          points: [[cx, cy]],
        };
      }
      scheduleRender();
      return;
    }

    // Botão ESQUERDO ("atirar"):
    // 1) Verifica os 3 círculos de rotação (Vermelho X, Verde Y, Azul Z) da seleção atual
    if (selectedIds.size > 0) {
      const hitAxis = hitTestGizmoRings(e.clientX, e.clientY);
      if (hitAxis) {
        if (beginPieceRotateAxis(hitAxis, e.pointerId, e.clientX, e.clientY)) {
          canvas.setPointerCapture(e.pointerId);
          return;
        }
      }
    }

    // 2) Picking exato por GPU em qualquer dente/modelo 3D -> Seleciona e arrasta!
    const hitId = pickPieceAtClient(e.clientX, e.clientY);
    if (hitId) {
      const piece = placed.find((p) => p.id === hitId);
      if (piece) {
        if (beginPieceMove(piece, e.pointerId, e.clientX, e.clientY, e.shiftKey)) {
          canvas.setPointerCapture(e.pointerId);
        }
        return;
      }
    }

    // 3) Espaço vazio + Botão ESQUERDO -> Caixa de seleção estilo área de trabalho Windows (Marquee)!
    const rect = canvas.getBoundingClientRect();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;
    marqueeRef.current = {
      pointerId: e.pointerId,
      startX: lx,
      startY: ly,
      curX: lx,
      curY: ly,
      moved: false,
      additive: e.shiftKey,
      prevIds: Array.from(selectedIds),
      liveHitIds: new Set<string>(),
    };
    canvas.setPointerCapture(e.pointerId);
    updateMarqueeDom(marqueeRef.current);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;

    // 0. Desenho de área sem UV ativo em 3D
    const draft3D = liveDraw3DRef.current;
    if (draft3D) {
      const pt = clientToPlaneZ(e.clientX, e.clientY, 0);
      if (pt) {
        const cx = Math.max(0, Math.min(plateW, Math.round(pt.x * 10) / 10));
        const cy = Math.max(0, Math.min(plateD, Math.round(pt.y * 10) / 10));
        draft3D.curX = cx;
        draft3D.curY = cy;
        if (draft3D.tool === "eraser") {
          const tol = Math.max(4, drawBrushMm * 0.65);
          const cur = exclusionZonesRef.current;
          const filtered = cur.filter((z) => !isPointInExclusionZone(cx, cy, z, tol));
          if (filtered.length !== cur.length) onExclusionZonesChange(filtered);
        } else if (draft3D.tool === "freehand") {
          const last = draft3D.points[draft3D.points.length - 1];
          if (!last || Math.hypot(cx - last[0], cy - last[1]) >= 1.5) {
            draft3D.points.push([cx, cy]);
          }
        }
        scheduleRender();
      }
      return;
    }

    // 1. Arraste ou giro 3D ativo
    if (liveTransformRef.current) {
      updateLiveTransform(e.clientX, e.clientY, e.shiftKey);
      return;
    }

    // 2. Caixa de seleção estilo Windows ativa
    const mq = marqueeRef.current;
    if (mq && canvas) {
      const rect = canvas.getBoundingClientRect();
      mq.curX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      mq.curY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
      if (Math.hypot(mq.curX - mq.startX, mq.curY - mq.startY) >= 5) {
        mq.moved = true;
        mq.liveHitIds = computePiecesInMarquee(mq.startX, mq.startY, mq.curX, mq.curY);
      }
      updateMarqueeDom(mq);
      scheduleRender();
      return;
    }

    // 3. Órbita / pan ativo da câmera (botão direito / meio)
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
        cam.elevation = Math.max(0.05, Math.min(Math.PI / 2 - 0.02, cam.elevation + dy * 0.0085));
      } else {
        const panSpeed = 0.35 * cam.distance;
        const cosA = Math.cos(cam.azimuth);
        const sinA = Math.sin(cam.azimuth);
        cam.panX = Math.max(-plateW * 1.4, Math.min(plateW * 1.4, cam.panX + (-dx * cosA - dy * sinA) * panSpeed));
        cam.panY = Math.max(-plateD * 1.4, Math.min(plateD * 1.4, cam.panY + (-dx * sinA + dy * cosA) * panSpeed));
      }
      scheduleRender();
      return;
    }

    // 4. Hover suave nos 3 círculos de rotação (desativado no modo Desenhar)
    if (drawMode) {
      if (cursorKind !== "default") setCursorKind("default");
      return;
    }
    if (selectedIds.size > 0) {
      const hitAxis = hitTestGizmoRings(e.clientX, e.clientY);
      if (hitAxis !== hoveredAxisRef.current) {
        hoveredAxisRef.current = hitAxis;
        scheduleRender();
      }
      if (hitAxis) {
        if (cursorKind !== "rotate") setCursorKind("rotate");
        return;
      }
    } else if (hoveredAxisRef.current !== null) {
      hoveredAxisRef.current = null;
    }

    const wPt = clientToPlaneZ(e.clientX, e.clientY, 0.45);
    if (!wPt) return;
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
    const nextCursor = overPiece ? "move" : "default";
    if (cursorKind !== nextCursor) setCursorKind(nextCursor);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      //
    }

    const draft3D = liveDraw3DRef.current;
    if (draft3D) {
      liveDraw3DRef.current = null;
      if (draft3D.tool === "circle") {
        const dragR = Math.hypot(draft3D.curX - draft3D.startX, draft3D.curY - draft3D.startY);
        const finalR = Math.round((dragR >= 2.0 ? dragR : drawBrushMm) * 10) / 10;
        onExclusionZonesChange([
          ...exclusionZonesRef.current,
          {
            id: crypto.randomUUID(),
            kind: "circle",
            cx: draft3D.startX,
            cy: draft3D.startY,
            r: finalR,
          },
        ]);
      } else if (draft3D.tool === "freehand" && draft3D.points.length > 0) {
        const filled = shouldAutoFillStroke(draft3D.points, drawBrushMm);
        onExclusionZonesChange([
          ...exclusionZonesRef.current,
          {
            id: crypto.randomUUID(),
            kind: "stroke",
            points: draft3D.points,
            radius: drawBrushMm,
            filled,
          },
        ]);
      }
      scheduleRender();
      return;
    }

    if (liveTransformRef.current) {
      commitLiveTransform();
      return;
    }

    const mq = marqueeRef.current;
    if (mq) {
      marqueeRef.current = null;
      updateMarqueeDom(null);
      if (mq.moved) {
        const finalSet = new Set<string>(mq.additive ? mq.prevIds : []);
        mq.liveHitIds.forEach((id) => finalSet.add(id));
        onSelectIds(Array.from(finalSet));
      } else if (!mq.additive) {
        onSelectIds([]);
      }
      scheduleRender();
      return;
    }

    if (camDragRef.current) {
      camDragRef.current = null;
      setCursorKind("default");
    }
  };

  // Handlers de arraste direto pela pílula de nome do paciente em 3D!
  const handleLabelPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    pieceId: string
  ) => {
    // Botão direito ("mirar") ou meio em cima do nome ainda gira/arrasta a câmera normalmente!
    if (e.button === 1 || e.button === 2 || e.altKey) {
      e.stopPropagation();
      camAnimRef.current = null;
      camDragRef.current = {
        mode: e.button === 1 || (e.button === 2 && e.shiftKey) ? "pan" : "orbit",
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        moved: false,
      };
      try {
        canvasRef.current?.setPointerCapture(e.pointerId);
      } catch {
        //
      }
      setCursorKind("dragging");
      return;
    }
    if (e.button !== 0) return;
    e.stopPropagation();
    const piece = placed.find((p) => p.id === pieceId);
    if (!piece) return;
    if (beginPieceMove(piece, e.pointerId, e.clientX, e.clientY, e.shiftKey)) {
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
      0.22,
      Math.min(3.0, +(cameraRef.current.distance * factor).toFixed(4))
    );
    scheduleRender();
  };

  const allSelected = placed.length > 0 && selectedIds.size === placed.length;

  if (webglError) {
    return (
      <div className="w-full min-h-[420px] flex items-center justify-center text-xs text-amber-300 bg-[#161b25] p-6 text-center">
        {webglError}
      </div>
    );
  }

  const canvasCursorClass = drawMode
    ? "cursor-crosshair"
    : cursorKind === "dragging"
    ? "cursor-grabbing"
    : cursorKind === "move"
    ? "cursor-move"
    : cursorKind === "rotate"
    ? "cursor-grab"
    : "cursor-default";

  return (
    <div
      ref={containerRef}
      className="relative w-full h-[460px] sm:h-[520px] overflow-hidden select-none bg-[#1b1f27]"
      onContextMenu={(e) => e.preventDefault()}
    >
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
        aria-label="Prévia 3D interativa estilo Halot Box"
      />

      {/* Caixa de seleção estilo área de trabalho Windows (arrastar botão esquerdo no vazio) */}
      <div
        ref={marqueeElRef}
        style={{ visibility: "hidden", left: 0, top: 0, width: 0, height: 0 }}
        className="pointer-events-none absolute z-30 border border-cyan-400 bg-cyan-400/15 rounded-[2px]"
      />

      {/* Etiqueta FRENTE projetada na borda Y=0 da chapa 3D */}
      <div
        ref={frontElRef}
        style={{ left: 0, top: 0 }}
        className="invisible pointer-events-none absolute px-2.5 py-0.5 rounded bg-slate-900/85 border border-slate-700/80 text-[10px] font-bold tracking-wider text-slate-300"
      >
        FRENTE
      </div>

      {/* HUD ao vivo (X/Y/Z em graus ou Δ mm enquanto move/gira em 3D) */}
      <div
        ref={liveHudElRef}
        style={{ left: 0, top: 0 }}
        className="invisible pointer-events-none absolute z-20 px-2.5 py-1 rounded-lg border text-[11px] font-mono font-bold text-white shadow-xl whitespace-nowrap"
      />

      {/* Etiquetas flutuantes com nome do paciente */}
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
              drawMode ? "pointer-events-none opacity-65" : "cursor-move"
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

      {/* Barra compacta de controles 3D */}
      <div className="absolute top-3 right-3 flex items-center gap-1.5 z-10 flex-wrap justify-end">
        {placed.length > 0 && (
          <button
            type="button"
            onClick={() => onSelectIds(allSelected ? [] : placed.map((p) => p.id))}
            className={`flex items-center gap-1 backdrop-blur-md border px-2.5 py-1.5 rounded-lg shadow-lg text-[10px] font-bold transition ${
              allSelected
                ? "bg-cyan-500/25 border-cyan-400 text-cyan-200"
                : "bg-slate-950/85 border-slate-800 text-slate-300 hover:text-white hover:bg-slate-800"
            }`}
            title="Selecionar todos os modelos da mesa (Ctrl+A)"
          >
            <CheckSquare className="w-3.5 h-3.5" />
            Tudo
          </button>
        )}

        <div className="flex items-center gap-0.5 bg-slate-950/85 backdrop-blur-md border border-slate-800 p-1 rounded-lg shadow-lg text-[10px]">
          {[
            { id: "iso" as const, label: "3D" },
            { id: "top" as const, label: "Topo" },
            { id: "front" as const, label: "Frente" },
            { id: "side" as const, label: "Lat." },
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
          className="flex items-center gap-1 bg-slate-950/85 backdrop-blur-md border border-slate-800 p-1.5 rounded-lg shadow-lg text-slate-200 hover:bg-slate-800 transition"
          title={colorMode === "halot" ? "Cores por paciente" : "Cor única azul"}
        >
          <Palette className="w-3.5 h-3.5 text-cyan-400" />
        </button>

        <button
          type="button"
          onClick={() => setShowLabels((v) => !v)}
          className={`flex items-center gap-1 backdrop-blur-md border p-1.5 rounded-lg shadow-lg transition ${
            showLabels
              ? "bg-cyan-500/20 border-cyan-500/40 text-cyan-200"
              : "bg-slate-950/85 border-slate-800 text-slate-400 hover:text-white"
          }`}
          title={showLabels ? "Ocultar nomes" : "Mostrar nomes"}
        >
          <Tag className="w-3.5 h-3.5" />
        </button>

        <div className="flex items-center gap-0.5 bg-slate-950/85 backdrop-blur-md border border-slate-800 p-1 rounded-lg shadow-lg">
          <button
            type="button"
            onClick={() => adjustZoom(0.82)}
            title="Aproximar"
            className="p-1 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => adjustZoom(1.22)}
            title="Afastar"
            className="p-1 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => applyPreset("iso")}
            title="Centralizar"
            className="p-1 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition"
          >
            <Eye className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
