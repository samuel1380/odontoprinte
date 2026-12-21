"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { computeRotatedBounds, type PlacedItem } from "@/lib/plate-nesting";
import type { CollisionReport } from "@/lib/plate-nesting-engine";
import {
  Compass,
  ZoomIn,
  ZoomOut,
  Eye,
  Tag,
  Palette,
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
 * Garante paridade submilimétrica absoluta com o arquivo `.stl` aberto no Halot Box / Chitubox.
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
  // wx = c*x + s*y + tx
  // wy = -s*x + c*y + ty
  // wz = z + tz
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

          // Iluminação de estúdio com luz principal acompanhando suavemente a câmera (estilo Halot Box)
          // Mantém cúspides, sulcos oclusais e gravações de nome nítidos em qualquer ângulo 360°!
          vec3 keyDir = normalize(V * 0.55 + vec3(-0.35, -0.35, 0.86));
          vec3 fillDir = normalize(vec3(0.70, 0.55, 0.45));
          vec3 backDir = normalize(vec3(-0.45, 0.75, 0.48));

          float diffKey = max(dot(N, keyDir), 0.0);
          float diffFill = max(dot(N, fillDir), 0.0);
          float diffBack = max(dot(N, backDir), 0.0);

          // Brilho especular Blinn-Phong (aspecto resina sólida acetinada)
          vec3 H = normalize(keyDir + V);
          float spec = pow(max(dot(N, H), 0.0), mix(44.0, 16.0, uIsPlate));

          // Contorno Fresnel para destacar cúspides e bordas dos modelos
          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);

          // Luz hemisférica + oclusão suave rente à chapa (Z=0) nos modelos
          float hemi = N.z * 0.5 + 0.5;
          float bedAO = mix(mix(0.76, 1.0, smoothstep(0.0, 2.4, vWorldPos.z)), 1.0, uIsPlate);

          vec3 ambient = uColor * mix(0.22, 0.42, hemi);
          vec3 diffuse = uColor * (diffKey * 0.74 + diffFill * 0.22 + diffBack * 0.14);
          vec3 specular = vec3(0.76, 0.92, 1.0) * (spec * mix(0.36, 0.06, uIsPlate));
          vec3 rimColor = mix(vec3(0.22, 0.76, 1.0), vec3(0.88, 0.98, 1.0), uSelected);
          vec3 rim = rimColor * (fresnel * mix(0.22 + uSelected * 0.24, 0.04, uIsPlate));

          vec3 col = (ambient + diffuse) * bedAO + specular + rim;
          // Tone-mapping suave para preservar microdetalhes nos dentes sem estourar o branco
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

  // Fallback WebGL1 (com OES_standard_derivatives)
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

/** Constrói geometria de uma caixa sólida 3D entre z0 e z1. */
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

export interface PlateWebGLViewProps {
  plateW: number;
  plateD: number;
  margin: number;
  placed: PlacedItem[];
  trianglesById: Map<string, Float32Array>;
  displayLabelById: Map<string, string>;
  lockedIds: Set<string>;
  selectedId: string | null;
  collisions: CollisionReport;
  maxModelZ: number;
  onSelect: (id: string | null) => void;
}

export function PlateWebGLView({
  plateW,
  plateD,
  margin,
  placed,
  trianglesById,
  displayLabelById,
  lockedIds,
  selectedId,
  collisions,
  maxModelZ,
  onSelect,
}: PlateWebGLViewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frontElRef = useRef<HTMLDivElement>(null);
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
  const pickFboRef = useRef<{
    fbo: WebGLFramebuffer;
    tex: WebGLTexture;
    depth: WebGLRenderbuffer;
    w: number;
    h: number;
  } | null>(null);

  // Câmera em ref para órbita/pan/zoom a 60–120 FPS com ZERO re-render do React!
  const cameraRef = useRef({
    azimuth: -0.32,
    elevation: 0.70,
    distance: 1.0,
    panX: 0,
    panY: 0,
  });
  const rafRef = useRef<number | null>(null);
  const lastVpRef = useRef<Float32Array | null>(null);

  const [colorMode, setColorMode] = useState<"halot" | "patient">("halot");
  const [showLabels, setShowLabels] = useState<boolean>(true);
  const [webglError, setWebglError] = useState<string | null>(null);

  const dragRef = useRef<{
    mode: "orbit" | "pan";
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null>(null);

  // Descritores estáveis das etiquetas (posições de tela são atualizadas direto no DOM via translate3d!)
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

  // Reconstrói chapa metálica sólida + grade 10/50mm + margem útil + postes + eixos RGB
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

      // Chapa metálica sólida de 2 mm de espessura (Z = -2.15 até -0.15 -> zero z-fighting com a base dos STLs em Z=0!)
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

      // Contorno externo da chapa
      pushLine(0, 0, 0, plateW, 0, 0, 0.55, 0.65, 0.78, 0.80);
      pushLine(plateW, 0, 0, plateW, plateD, 0, 0.55, 0.65, 0.78, 0.80);
      pushLine(plateW, plateD, 0, 0, plateD, 0, 0.55, 0.65, 0.78, 0.80);
      pushLine(0, plateD, 0, 0, 0, 0, 0.55, 0.65, 0.78, 0.80);

      // Retângulo de margem útil em ciano
      const x0 = margin;
      const y0 = margin;
      const x1 = plateW - margin;
      const y1 = plateD - margin;
      pushLine(x0, y0, 0.02, x1, y0, 0.02, 0.14, 0.78, 0.96, 0.62);
      pushLine(x1, y0, 0.02, x1, y1, 0.02, 0.14, 0.78, 0.96, 0.62);
      pushLine(x1, y1, 0.02, x0, y1, 0.02, 0.14, 0.78, 0.96, 0.62);
      pushLine(x0, y1, 0.02, x0, y0, 0.02, 0.14, 0.78, 0.96, 0.62);

      // Postes verticais sutis nos 4 cantos (referência visual do volume de impressão)
      pushLine(0, 0, 0, 0, 0, wallH, 0.42, 0.52, 0.66, 0.22);
      pushLine(plateW, 0, 0, plateW, 0, wallH, 0.42, 0.52, 0.66, 0.22);
      pushLine(plateW, plateD, 0, plateW, plateD, wallH, 0.42, 0.52, 0.66, 0.22);
      pushLine(0, plateD, 0, 0, plateD, wallH, 0.42, 0.52, 0.66, 0.22);

      // Gizmo de eixos RGB no canto frontal esquerdo (X vermelho, Y verde, Z azul — idêntico ao Halot Box!)
      const axLen = 22;
      pushLine(0, 0, 0.25, axLen, 0, 0.25, 0.96, 0.20, 0.24, 1.0); // X vermelho
      pushLine(0, 0, 0.25, 0, axLen, 0.25, 0.18, 0.88, 0.36, 1.0); // Y verde
      pushLine(0, 0, 0.25, 0, 0, axLen + 0.25, 0.20, 0.54, 1.0, 1.0); // Z azul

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

  // Carrega/reutiliza VBO completo de 100% dos triângulos do STL na GPU (zero subsampling!)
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

      // Fallback sólido 3D caso modelo não tenha malha STL (ex.: medida manual)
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

  // Calcula (com cache!) a matriz 3D exata 1:1 com `buildPositionedStl` — ZERO loop de vértice durante órbita!
  const computePieceMatrix = useCallback(
    (p: PlacedItem) => {
      const tris = trianglesById.get(p.id);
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
        const topZ = Math.max(10, bounds.maxZ - bounds.minZ);
        return { matrix: mat4Placement(p.angle, tx, ty, tz), topZ };
      }
      return { matrix: mat4Placement(0, p.x, p.y, 0), topZ: 14 };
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
      // Azimuth 0 = olhando da frente (-Y -> +Y) com +X à direita e +Z para cima (igual ao Halot Box!)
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

  // Render principal em GPU (WebGL — 100% dos triângulos sólidos + Z-Buffer real!)
  const renderScene = useCallback(() => {
    const canvas = canvasRef.current;
    const gl = glRef.current;
    const progs = programsRef.current;
    if (!canvas || !gl || !progs || !(plateW > 0 && plateD > 0)) return;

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
    gl.clearColor(0.105, 0.122, 0.155, 1.0); // Fundo cinza-grafite estilo Halot Box
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE); // Dupla-face: garante 0 buracos mesmo em malhas CAD invertidas

    const { vp, eye } = computeSceneCamera(cssW / cssH);
    lastVpRef.current = vp;

    const plateGeom = ensurePlateGeometry(gl);

    // 1. Chapa metálica sólida (Z = -2.15..-0.15)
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

    // 3. Modelos odontológicos 3D em resolução 100% completa (ZERO subsampling!)
    gl.useProgram(progs.mesh);
    gl.uniformMatrix4fv(progs.uMeshViewProj, false, vp);
    gl.uniform3f(progs.uMeshCameraPos, eye[0], eye[1], eye[2]);
    gl.uniform1f(progs.uMeshIsPlate, 0.0);

    placed.forEach((p, idx) => {
      const hasError = collisions.collidingIds.has(p.id) || collisions.outOfBoundsIds.has(p.id);
      const isSelected = p.id === selectedId;
      const mesh = getMeshVbo(gl, p);
      const { matrix, topZ } = computePieceMatrix(p);

      const rgb = hasError
        ? ERROR_RESIN_RGB
        : isSelected
        ? SELECTED_RESIN_RGB
        : colorMode === "halot"
        ? HALOT_RESIN_RGB
        : PATIENT_RESIN_PALETTE[idx % PATIENT_RESIN_PALETTE.length];

      gl.uniformMatrix4fv(progs.uMeshModel, false, matrix);
      gl.uniform3f(progs.uMeshColor, rgb[0], rgb[1], rgb[2]);
      gl.uniform1f(progs.uMeshSelected, isSelected ? 1.0 : 0.0);

      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vbo);
      gl.enableVertexAttribArray(progs.meshPosLoc);
      gl.vertexAttribPointer(progs.meshPosLoc, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.vertexCount);

      // Atualiza posição da pílula de nome diretamente no DOM (GPU translate3d, 0 re-renders!)
      const el = labelElMapRef.current.get(p.id);
      if (el) {
        const proj = projectPoint3D(
          vp,
          p.x + p.placedW * 0.5,
          p.y + p.placedD * 0.5,
          topZ + 4,
          cssW,
          cssH
        );
        if (proj.visible) {
          el.style.visibility = "visible";
          el.style.transform = `translate3d(${proj.sx.toFixed(1)}px, ${proj.sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
        } else {
          el.style.visibility = "hidden";
        }
      }
    });

    // Atualiza etiqueta FRENTE na borda Y=0 da chapa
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
  }, [
    plateW,
    plateD,
    placed,
    collisions,
    selectedId,
    colorMode,
    computeSceneCamera,
    ensurePlateGeometry,
    getMeshVbo,
    computePieceMatrix,
  ]);

  const scheduleRender = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      renderScene();
    });
  }, [renderScene]);

  // Renderiza quando cena, modelos, seleção ou visibilidade dos nomes mudam
  useEffect(() => {
    renderScene();
  }, [renderScene, showLabels]);

  // Reage a redimensionamento do container
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => scheduleRender());
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [scheduleRender]);

  // Wheel não-passivo para dar zoom suave sem rolar a página
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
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

  // GPU Color-ID Picking: seleção exata clicando em qualquer dente do modelo 3D (< 0,2 ms)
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

      placed.forEach((p, idx) => {
        const idNum = idx + 1;
        const r = (idNum & 255) / 255;
        const g = ((idNum >> 8) & 255) / 255;
        const b = ((idNum >> 16) & 255) / 255;
        const mesh = getMeshVbo(gl, p);
        const { matrix } = computePieceMatrix(p);
        gl.uniformMatrix4fv(progs.uPickModel, false, matrix);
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
    [placed, getMeshVbo, computePieceMatrix]
  );

  // Handlers de câmera (órbita 360°, pan direito/Shift e clique seleciona modelo 3D)
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const isPan = e.button === 2 || e.button === 1 || e.shiftKey;
    dragRef.current = {
      mode: isPan ? "pan" : "orbit",
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      moved: false,
    };
    canvas.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d) return;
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
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    dragRef.current = null;
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      //
    }
    if (d && !d.moved && e.button === 0) {
      const hitId = pickPieceAtClient(e.clientX, e.clientY);
      onSelect(hitId);
    }
  };

  const applyPreset = (preset: "iso" | "top" | "front" | "side") => {
    const cam = cameraRef.current;
    cam.panX = 0;
    cam.panY = 0;
    if (preset === "iso") {
      cam.azimuth = -0.32;
      cam.elevation = 0.70;
      cam.distance = 1.0;
    } else if (preset === "top") {
      cam.azimuth = 0;
      cam.elevation = Math.PI / 2 - 0.02;
      cam.distance = 1.02;
    } else if (preset === "front") {
      cam.azimuth = 0;
      cam.elevation = 0.18;
      cam.distance = 1.02;
    } else {
      cam.azimuth = Math.PI / 2;
      cam.elevation = 0.32;
      cam.distance = 1.05;
    }
    scheduleRender();
  };

  const adjustZoom = (factor: number) => {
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
        className="w-full h-full block cursor-grab active:cursor-grabbing"
        role="img"
        aria-label="Prévia 3D WebGL em resolução completa dos modelos odontológicos na mesa"
      />

      {/* Etiqueta FRENTE projetada na borda Y=0 da chapa 3D */}
      <div
        ref={frontElRef}
        style={{ left: 0, top: 0 }}
        className="invisible pointer-events-none absolute px-2.5 py-0.5 rounded bg-slate-900/85 border border-slate-700/80 text-[10px] font-bold tracking-wider text-slate-300"
      >
        FRENTE
      </div>

      {/* Etiquetas flutuantes com o NOME REAL DO PACIENTE (clicáveis, ocultáveis) */}
      {showLabels &&
        labelDescriptors.map((lb) => (
          <button
            key={lb.id}
            ref={(el) => {
              if (el) labelElMapRef.current.set(lb.id, el);
              else labelElMapRef.current.delete(lb.id);
            }}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(lb.id);
            }}
            style={{
              left: 0,
              top: 0,
              borderColor: lb.hasError ? "#fda4af" : lb.selected ? "#ffffff" : lb.color,
            }}
            className={`invisible absolute flex px-2 py-0.5 rounded-full text-[10px] font-bold text-white border shadow-lg whitespace-nowrap items-center gap-1 hover:brightness-110 ${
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

      {/* Dica superior esquerda */}
      <div className="absolute top-3 left-3 bg-slate-950/85 backdrop-blur-md border border-slate-800/90 px-2.5 py-1 rounded-lg text-[10px] text-slate-300 pointer-events-none flex items-center gap-1.5">
        <Compass className="w-3 h-3 text-cyan-400 shrink-0" />
        <span>Arraste = girar 360° · Botão direito/Shift = mover vista · Roda = zoom · Clique no modelo = selecionar</span>
      </div>

      {/* Selo de resolução real GPU no canto inferior esquerdo */}
      {totalTriangles > 0 && (
        <div className="absolute bottom-3 left-3 bg-slate-950/75 backdrop-blur-md border border-slate-800/80 px-2 py-0.5 rounded-md text-[10px] font-mono text-slate-400 pointer-events-none hidden sm:block">
          WebGL 3D · 100% malha real ({fmtTriangleCount(totalTriangles)} triângulos)
        </div>
      )}

      {/* Barra de controles 3D superior direita (estilo Halot Box) */}
      <div className="absolute top-3 right-3 flex items-center gap-1.5 z-10 flex-wrap justify-end">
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
