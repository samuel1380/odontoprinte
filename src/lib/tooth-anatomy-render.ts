/**
 * Renderizador 3D leve em TypeScript puro (Z-buffer + iluminação de estúdio + realce de sulcos
 * + dithering Atkinson 1-bit) para gerar fotos da anatomia de dentes de resina diretamente dos
 * triângulos STL já carregados na tela de Montagem — sem WebGL extra e sem enviar arquivos ao servidor.
 */

export type ToothRenderMode = "grayscale" | "thermal";
export type ToothCameraPreset = "occlusal34" | "top" | "flipped34";

export interface ToothRenderOptions {
  /** Largura e altura quadrada em pixels (padrão: 180). */
  size?: number;
  /** "grayscale" = cinza suave p/ A4 e prévia; "thermal" = 1-bit Atkinson p/ Bematech 203 dpi. */
  mode?: ToothRenderMode;
  /** Preset de câmera odontológica (padrão: "occlusal34"). */
  preset?: ToothCameraPreset;
  /** Ângulo azimutal manual em graus (sobrescreve o preset se informado). */
  azimuthDeg?: number;
  /** Ângulo de elevação manual em graus (sobrescreve o preset se informado). */
  elevationDeg?: number;
}

export interface RenderedToothImage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  /** `true` quando ao menos um pixel válido da malha foi rasterizado (`false` em malhas vazias/degeneradas). */
  hasContent: boolean;
}

export const TOOTH_CAMERA_PRESETS: Record<
  ToothCameraPreset,
  { label: string; azimuthDeg: number; elevationDeg: number }
> = {
  occlusal34: { label: "3/4 Oclusal", azimuthDeg: 34, elevationDeg: 42 },
  top: { label: "Topo", azimuthDeg: 0, elevationDeg: 84 },
  flipped34: { label: "Invertido", azimuthDeg: 214, elevationDeg: -42 },
};

const MAX_RENDER_TRIANGLES = 180_000;

function makeWhiteRgba(size: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(size * size * 4);
  rgba.fill(255);
  return rgba;
}

/**
 * Converte mapa de luminância (0..255) da peça para 1-bit P&B usando dithering Atkinson
 * restrito ao interior da peça: fundo permanece 100% branco (255) e contorno permanece 100% preto (0).
 */
export function applyAtkinsonDitherToForeground(
  luma: Float32Array,
  mask: Uint8Array,
  outline: Uint8Array,
  width: number,
  height: number
): Uint8ClampedArray {
  const work = new Float32Array(luma);
  const out = new Uint8ClampedArray(width * height * 4);
  out.fill(255);

  const offsets: ReadonlyArray<[number, number]> = [
    [1, 0],
    [2, 0],
    [-1, 1],
    [0, 1],
    [1, 1],
    [0, 2],
  ];

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      if (!mask[idx]) continue;

      let quantized: number;
      if (outline[idx]) {
        quantized = 0;
      } else {
        const oldVal = work[idx];
        quantized = oldVal < 128 ? 0 : 255;
        const errPart = (oldVal - quantized) * 0.125; // 1/8 por vizinho (6/8 total = Atkinson)
        for (let k = 0; k < offsets.length; k++) {
          const nx = x + offsets[k][0];
          const ny = y + offsets[k][1];
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const nIdx = ny * width + nx;
          if (mask[nIdx] && !outline[nIdx]) {
            work[nIdx] += errPart;
          }
        }
      }

      const p = idx * 4;
      out[p] = quantized;
      out[p + 1] = quantized;
      out[p + 2] = quantized;
      out[p + 3] = 255;
    }
  }

  return out;
}

function buildCameraBasis(azimuthDeg: number, elevationDeg: number) {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  const cosEl = Math.cos(el);
  const sinEl = Math.sin(el);

  // Vetor apontando da peça para a câmera (+Z da câmera)
  const fx = cosEl * Math.sin(az);
  const fy = -cosEl * Math.cos(az);
  const fz = sinEl;

  // Referência vertical do mundo
  const wux = 0;
  const wuy = Math.abs(sinEl) > 0.99 ? 1 : 0;
  const wuz = Math.abs(sinEl) > 0.99 ? 0 : 1;

  // right = normalize(cross(worldUp, forward))
  let rx = wuy * fz - wuz * fy;
  let ry = wuz * fx - wux * fz;
  let rz = wux * fy - wuy * fx;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  rx /= rLen;
  ry /= rLen;
  rz /= rLen;

  // up = cross(forward, right)
  const ux = fy * rz - fz * ry;
  const uy = fz * rx - fx * rz;
  const uz = fx * ry - fy * rx;

  return { rx, ry, rz, ux, uy, uz, fx, fy, fz };
}

/**
 * Renderiza a anatomia 3D de um dente/restauração a partir dos triângulos STL (9 floats/triângulo).
 */
export function renderToothAnatomyRgba(
  positions: Float32Array,
  options: ToothRenderOptions = {}
): RenderedToothImage {
  const size = Math.max(32, Math.min(512, Math.round(options.size ?? 180)));
  const mode: ToothRenderMode = options.mode ?? "grayscale";
  const presetInfo = TOOTH_CAMERA_PRESETS[options.preset ?? "occlusal34"];
  const azimuthDeg = options.azimuthDeg ?? presetInfo.azimuthDeg;
  const elevationDeg = options.elevationDeg ?? presetInfo.elevationDeg;

  const totalTris = Math.floor(positions.length / 9);
  if (totalTris === 0) {
    return { width: size, height: size, rgba: makeWhiteRgba(size), hasContent: false };
  }

  const triStep = totalTris > MAX_RENDER_TRIANGLES ? Math.ceil(totalTris / MAX_RENDER_TRIANGLES) : 1;
  const { rx, ry, rz, ux, uy, uz, fx, fy, fz } = buildCameraBasis(azimuthDeg, elevationDeg);

  // Passo 1: projeta vértices no espaço ortográfico da câmera e calcula tight bbox exato
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let minW = Infinity;
  let maxW = -Infinity;

  for (let t = 0; t < totalTris; t += triStep) {
    const base = t * 9;
    let triValid = true;
    for (let k = 0; k < 9; k++) {
      if (!Number.isFinite(positions[base + k])) {
        triValid = false;
        break;
      }
    }
    if (!triValid) continue;

    for (let v = 0; v < 3; v++) {
      const px = positions[base + v * 3];
      const py = positions[base + v * 3 + 1];
      const pz = positions[base + v * 3 + 2];
      const u = px * rx + py * ry + pz * rz;
      const vv = px * ux + py * uy + pz * uz;
      const w = px * fx + py * fy + pz * fz;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (vv < minV) minV = vv;
      if (vv > maxV) maxV = vv;
      if (w < minW) minW = w;
      if (w > maxW) maxW = w;
    }
  }

  const spanU = maxU - minU;
  const spanV = maxV - minV;
  const maxSpan = Math.max(spanU, spanV);
  if (!Number.isFinite(maxSpan) || maxSpan < 1e-5) {
    return { width: size, height: size, rgba: makeWhiteRgba(size), hasContent: false };
  }

  const spanW = Math.max(1e-4, maxW - minW);
  const pad = Math.max(4, Math.round(size * 0.07));
  const usable = size - pad * 2;
  const scale = usable / maxSpan;
  const offX = pad + (usable - spanU * scale) * 0.5;
  const offY = pad + (usable - spanV * scale) * 0.5;

  const pixelCount = size * size;
  const zBuf = new Float32Array(pixelCount).fill(-Infinity);
  const lumaBuf = new Float32Array(pixelCount).fill(255);
  const nxBuf = new Float32Array(pixelCount);
  const nyBuf = new Float32Array(pixelCount);
  const nzBuf = new Float32Array(pixelCount);
  const mask = new Uint8Array(pixelCount);

  // Luzes de estúdio odontológico no espaço da câmera (observador em +Z)
  const kLen = Math.hypot(-0.46, 0.54, 0.70);
  const lx1 = -0.46 / kLen;
  const ly1 = 0.54 / kLen;
  const lz1 = 0.70 / kLen;

  const fLen = Math.hypot(0.58, -0.24, 0.78);
  const lx2 = 0.58 / fLen;
  const ly2 = -0.24 / fLen;
  const lz2 = 0.78 / fLen;

  // Half-vector para especular suave nas cúspides
  const hLen = Math.hypot(lx1, ly1, lz1 + 1);
  const hx = lx1 / hLen;
  const hy = ly1 / hLen;
  const hz = (lz1 + 1) / hLen;

  // Passo 2: rasterização de triângulos com Z-buffer
  for (let t = 0; t < totalTris; t += triStep) {
    const base = t * 9;
    const ax = positions[base];
    const ay = positions[base + 1];
    const az = positions[base + 2];
    const bx = positions[base + 3];
    const by = positions[base + 4];
    const bz = positions[base + 5];
    const cx = positions[base + 6];
    const cy = positions[base + 7];
    const cz = positions[base + 8];

    if (
      !Number.isFinite(ax) ||
      !Number.isFinite(ay) ||
      !Number.isFinite(az) ||
      !Number.isFinite(bx) ||
      !Number.isFinite(by) ||
      !Number.isFinite(bz) ||
      !Number.isFinite(cx) ||
      !Number.isFinite(cy) ||
      !Number.isFinite(cz)
    ) {
      continue;
    }

    const u0 = ax * rx + ay * ry + az * rz;
    const v0 = ax * ux + ay * uy + az * uz;
    const w0 = ax * fx + ay * fy + az * fz;

    const u1 = bx * rx + by * ry + bz * rz;
    const v1 = bx * ux + by * uy + bz * uz;
    const w1 = bx * fx + by * fy + bz * fz;

    const u2 = cx * rx + cy * ry + cz * rz;
    const v2 = cx * ux + cy * uy + cz * uz;
    const w2 = cx * fx + cy * fy + cz * fz;

    // Normal do triângulo em espaço da câmera
    const e1u = u1 - u0;
    const e1v = v1 - v0;
    const e1w = w1 - w0;
    const e2u = u2 - u0;
    const e2v = v2 - v0;
    const e2w = w2 - w0;

    let nx = e1v * e2w - e1w * e2v;
    let ny = e1w * e2u - e1u * e2w;
    let nz = e1u * e2v - e1v * e2u;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-8) continue;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;

    // Faces voltadas para dentro (intaglio / furo de parafuso) ficam ligeiramente mais escuras
    let faceGain = 1.0;
    if (nz < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
      faceGain = 0.76;
    }

    const sx0 = offX + (u0 - minU) * scale;
    const sy0 = size - 1 - (offY + (v0 - minV) * scale);
    const sx1 = offX + (u1 - minU) * scale;
    const sy1 = size - 1 - (offY + (v1 - minV) * scale);
    const sx2 = offX + (u2 - minU) * scale;
    const sy2 = size - 1 - (offY + (v2 - minV) * scale);

    const area = (sx1 - sx0) * (sy2 - sy0) - (sy1 - sy0) * (sx2 - sx0);
    if (Math.abs(area) < 1e-5) continue;
    const invArea = 1 / area;

    const minPx = Math.max(0, Math.floor(Math.min(sx0, sx1, sx2)));
    const maxPx = Math.min(size - 1, Math.ceil(Math.max(sx0, sx1, sx2)));
    const minPy = Math.max(0, Math.floor(Math.min(sy0, sy1, sy2)));
    const maxPy = Math.min(size - 1, Math.ceil(Math.max(sy0, sy1, sy2)));

    // Sombreamento constante no triângulo (rápido e preserva nitidez dos sulcos)
    const diff1 = Math.max(0, nx * lx1 + ny * ly1 + nz * lz1);
    const diff2 = Math.max(0, nx * lx2 + ny * ly2 + nz * lz2);
    const ndh = Math.max(0, nx * hx + ny * hy + nz * hz);
    const spec = Math.pow(ndh, 22) * 0.28;
    const baseLit = (0.17 + 0.65 * diff1 + 0.20 * diff2 + spec) * faceGain;

    let hitAny = false;
    for (let py = minPy; py <= maxPy; py++) {
      const cyP = py + 0.5;
      const row = py * size;
      for (let px = minPx; px <= maxPx; px++) {
        const cxP = px + 0.5;
        const b0 = ((sx1 - cxP) * (sy2 - cyP) - (sy1 - cyP) * (sx2 - cxP)) * invArea;
        if (b0 < -1e-4) continue;
        const b1 = ((sx2 - cxP) * (sy0 - cyP) - (sy2 - cyP) * (sx0 - cxP)) * invArea;
        if (b1 < -1e-4) continue;
        const b2 = 1 - b0 - b1;
        if (b2 < -1e-4) continue;

        hitAny = true;
        const wz = b0 * w0 + b1 * w1 + b2 * w2;
        const idx = row + px;
        if (wz <= zBuf[idx]) continue;

        zBuf[idx] = wz;
        mask[idx] = 1;
        nxBuf[idx] = nx;
        nyBuf[idx] = ny;
        nzBuf[idx] = nz;

        const normDepth = (wz - minW) / spanW; // 0 = fundo, 1 = mais próximo da câmera
        const lit = Math.min(1, baseLit * (0.82 + 0.22 * normDepth));
        lumaBuf[idx] = lit * 255;
      }
    }

    // Em malhas decimadas densas (>180k tris), triângulos sub-pixel que caíram entre centros de pixel
    // fazem splatting no pixel do centroide para manter a superfície sólida sem micro-furos.
    if (!hitAny && triStep > 1) {
      const cpx = Math.floor((sx0 + sx1 + sx2) / 3);
      const cpy = Math.floor((sy0 + sy1 + sy2) / 3);
      if (cpx >= 0 && cpx < size && cpy >= 0 && cpy < size) {
        const wz = (w0 + w1 + w2) / 3;
        const idx = cpy * size + cpx;
        if (wz > zBuf[idx]) {
          zBuf[idx] = wz;
          mask[idx] = 1;
          nxBuf[idx] = nx;
          nyBuf[idx] = ny;
          nzBuf[idx] = nz;
          const normDepth = (wz - minW) / spanW;
          const lit = Math.min(1, baseLit * (0.82 + 0.22 * normDepth));
          lumaBuf[idx] = lit * 255;
        }
      }
    }
  }

  // Quando houve decimação (malha > 180k triângulos), fecha micro-furos (pinholes) internos de 1 px
  // antes de calcular o contorno para evitar pontilhado preto falso no miolo da peça.
  if (triStep > 1) {
    const fillMask = new Uint8Array(mask);
    for (let y = 1; y < size - 1; y++) {
      const row = y * size;
      for (let x = 1; x < size - 1; x++) {
        const idx = row + x;
        if (mask[idx]) continue;
        const nL = mask[idx - 1];
        const nR = mask[idx + 1];
        const nU = mask[idx - size];
        const nD = mask[idx + size];
        const nbCount = nL + nR + nU + nD;
        if (nbCount >= 3 || (nL && nR) || (nU && nD)) {
          let sumZ = 0;
          let sumL = 0;
          let sumNx = 0;
          let sumNy = 0;
          let sumNz = 0;
          const nbs = [idx - 1, idx + 1, idx - size, idx + size];
          for (let k = 0; k < 4; k++) {
            const nb = nbs[k];
            if (!mask[nb]) continue;
            sumZ += zBuf[nb];
            sumL += lumaBuf[nb];
            sumNx += nxBuf[nb];
            sumNy += nyBuf[nb];
            sumNz += nzBuf[nb];
          }
          fillMask[idx] = 1;
          zBuf[idx] = sumZ / nbCount;
          lumaBuf[idx] = sumL / nbCount;
          const len = Math.hypot(sumNx, sumNy, sumNz) || 1;
          nxBuf[idx] = sumNx / len;
          nyBuf[idx] = sumNy / len;
          nzBuf[idx] = sumNz / len;
        }
      }
    }
    mask.set(fillMask);
  }

  // Passo 3: contorno externo nítido + realce de sulcos/cristas + auto-contraste
  const outline = new Uint8Array(pixelCount);
  const innerSamples: number[] = [];
  let foregroundCount = 0;

  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const idx = row + x;
      if (!mask[idx]) continue;
      foregroundCount++;

      const isBorder =
        x === 0 ||
        y === 0 ||
        x === size - 1 ||
        y === size - 1 ||
        !mask[idx - 1] ||
        !mask[idx + 1] ||
        !mask[idx - size] ||
        !mask[idx + size];

      if (isBorder) {
        outline[idx] = 1;
        lumaBuf[idx] = 18;
        continue;
      }

      // Realce de sulcos oclusais e bordas de furo por variação local de normal e profundidade Z
      const nx = nxBuf[idx];
      const ny = nyBuf[idx];
      const nz = nzBuf[idx];
      const z0 = zBuf[idx];

      let maxCrease = 0;
      let maxDepthStep = 0;
      const nbs = [idx - 1, idx + 1, idx - size, idx + size];
      for (let k = 0; k < 4; k++) {
        const nb = nbs[k];
        if (!mask[nb]) continue;
        const dot = nx * nxBuf[nb] + ny * nyBuf[nb] + nz * nzBuf[nb];
        const crease = Math.max(0, 1 - dot);
        if (crease > maxCrease) maxCrease = crease;
        const dStep = Math.abs(z0 - zBuf[nb]) / spanW;
        if (dStep > maxDepthStep) maxDepthStep = dStep;
      }

      const shadePenalty = Math.min(0.45, maxCrease * 0.42 + Math.max(0, maxDepthStep - 0.04) * 1.4);
      const shaded = lumaBuf[idx] * (1 - shadePenalty);
      lumaBuf[idx] = shaded;
      innerSamples.push(shaded);
    }
  }

  // Auto-contraste suave baseado nos percentis p4..p96 para destacar cúspides e sulcos em qualquer dente
  if (innerSamples.length > 20) {
    innerSamples.sort((a, b) => a - b);
    const pLow = innerSamples[Math.floor(innerSamples.length * 0.04)];
    const pHigh = innerSamples[Math.floor(innerSamples.length * 0.96)];
    const range = pHigh - pLow;
    if (range > 8) {
      const targetMin = mode === "thermal" ? 48 : 42;
      const targetMax = mode === "thermal" ? 244 : 244;
      const scaleC = (targetMax - targetMin) / range;
      for (let i = 0; i < pixelCount; i++) {
        if (!mask[i] || outline[i]) continue;
        const stretched = targetMin + (lumaBuf[i] - pLow) * scaleC;
        lumaBuf[i] = Math.max(24, Math.min(248, stretched));
      }
    }
  }

  if (foregroundCount === 0) {
    return { width: size, height: size, rgba: makeWhiteRgba(size), hasContent: false };
  }

  if (mode === "thermal") {
    return {
      width: size,
      height: size,
      rgba: applyAtkinsonDitherToForeground(lumaBuf, mask, outline, size, size),
      hasContent: true,
    };
  }

  const rgba = makeWhiteRgba(size);
  for (let i = 0; i < pixelCount; i++) {
    if (!mask[i]) continue;
    const v = Math.max(0, Math.min(255, Math.round(lumaBuf[i])));
    const p = i * 4;
    rgba[p] = v;
    rgba[p + 1] = v;
    rgba[p + 2] = v;
    rgba[p + 3] = 255;
  }
  return { width: size, height: size, rgba, hasContent: true };
}

/**
 * Converte um `RenderedToothImage` para PNG dataURL no navegador (usado na versão A4 e prévia).
 */
export function renderedToothToDataUrl(img: RenderedToothImage): string | null {
  if (typeof document === "undefined" || !img.hasContent) return null;
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const imageData = ctx.createImageData(img.width, img.height);
  imageData.data.set(img.rgba);
  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL("image/png");
}

/** Atalho para renderizar diretamente um STL em PNG dataURL no navegador. */
export function renderToothAnatomyDataUrl(
  positions: Float32Array,
  options: ToothRenderOptions = {}
): string | null {
  if (typeof document === "undefined") return null;
  const rendered = renderToothAnatomyRgba(positions, options);
  return renderedToothToDataUrl(rendered);
}

/**
 * Desenha um `RenderedToothImage` diretamente em um Canvas 2D alvo.
 * Desliga `imageSmoothingEnabled` por padrão para preservar 1:1 os pontos do dithering na térmica 203 dpi.
 */
export function drawToothRgbaOnCanvas(
  ctx: CanvasRenderingContext2D,
  img: RenderedToothImage,
  x: number,
  y: number,
  w: number,
  h: number,
  smooth = false
): void {
  if (typeof document === "undefined") return;
  const tmp = document.createElement("canvas");
  tmp.width = img.width;
  tmp.height = img.height;
  const tctx = tmp.getContext("2d");
  if (!tctx) return;
  const imageData = tctx.createImageData(img.width, img.height);
  imageData.data.set(img.rgba);
  tctx.putImageData(imageData, 0, 0);

  ctx.save();
  ctx.imageSmoothingEnabled = smooth;
  ctx.drawImage(tmp, Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  ctx.restore();
}
