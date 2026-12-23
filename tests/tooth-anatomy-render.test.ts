import { describe, it, expect } from "vitest";
import {
  applyAtkinsonDitherToForeground,
  renderToothAnatomyRgba,
  TOOTH_CAMERA_PRESETS,
} from "@/lib/tooth-anatomy-render";

/** Gera uma caixa/coroa sintética com topo em cúspide (pirâmide assimétrica sobre bloco) em mm. */
function makeSyntheticCrown(w = 8, d = 9, h = 7): Float32Array {
  const hw = w / 2;
  const hd = d / 2;
  const topZ = h * 0.65;
  const cuspZ = h;
  const tris: number[] = [];
  const pushTri = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number]
  ) => {
    tris.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };

  const b0: [number, number, number] = [-hw, -hd, 0];
  const b1: [number, number, number] = [hw, -hd, 0];
  const b2: [number, number, number] = [hw, hd, 0];
  const b3: [number, number, number] = [-hw, hd, 0];

  const t0: [number, number, number] = [-hw * 0.9, -hd * 0.9, topZ];
  const t1: [number, number, number] = [hw * 0.9, -hd * 0.9, topZ];
  const t2: [number, number, number] = [hw * 0.9, hd * 0.9, topZ];
  const t3: [number, number, number] = [-hw * 0.9, hd * 0.9, topZ];
  // Cúspide assimétrica deslocada + sulco central mais baixo
  const peak: [number, number, number] = [hw * 0.28, -hd * 0.15, cuspZ];
  const groove: [number, number, number] = [-hw * 0.25, hd * 0.2, topZ - 1.1];

  // Base
  pushTri(b0, b2, b1);
  pushTri(b0, b3, b2);
  // Paredes laterais
  pushTri(b0, b1, t1);
  pushTri(b0, t1, t0);
  pushTri(b1, b2, t2);
  pushTri(b1, t2, t1);
  pushTri(b2, b3, t3);
  pushTri(b2, t3, t2);
  pushTri(b3, b0, t0);
  pushTri(b3, t0, t3);
  // Anatomia oclusal (cúspide + sulco)
  pushTri(t0, t1, peak);
  pushTri(t1, t2, peak);
  pushTri(t2, groove, peak);
  pushTri(t0, peak, groove);
  pushTri(t2, t3, groove);
  pushTri(t3, t0, groove);

  return new Float32Array(tris);
}

describe("tooth-anatomy-render — Renderizador 3D da anatomia de dentes de resina", () => {
  it("renderiza anatomia 3D em tons de cinza com autoenquadramento, fundo branco e contraste real", () => {
    const smallCrown = makeSyntheticCrown(7.5, 8.4, 7.2);
    const img = renderToothAnatomyRgba(smallCrown, { size: 120, mode: "grayscale" });

    expect(img.width).toBe(120);
    expect(img.height).toBe(120);
    expect(img.rgba.length).toBe(120 * 120 * 4);

    // Cantos externos devem ser fundo branco puro (255,255,255,255)
    for (const [cx, cy] of [
      [0, 0],
      [119, 0],
      [0, 119],
      [119, 119],
    ]) {
      const i = (cy * img.width + cx) * 4;
      expect(img.rgba[i]).toBe(255);
      expect(img.rgba[i + 1]).toBe(255);
      expect(img.rgba[i + 2]).toBe(255);
      expect(img.rgba[i + 3]).toBe(255);
    }

    // Mede caixa ocupada pelos pixels não-brancos (autoenquadramento) e variação de sombreamento
    let minX = 120,
      maxX = -1,
      minY = 120,
      maxY = -1;
    let minLuma = 255,
      maxInnerLuma = 0;
    let nonWhite = 0;
    for (let y = 0; y < 120; y++) {
      for (let x = 0; x < 120; x++) {
        const luma = img.rgba[(y * 120 + x) * 4];
        if (luma < 252) {
          nonWhite++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          if (luma < minLuma) minLuma = luma;
          if (luma > maxInnerLuma) maxInnerLuma = luma;
        }
      }
    }

    const fillSpan = Math.max(maxX - minX + 1, maxY - minY + 1) / 120;
    expect(nonWhite).toBeGreaterThan(1500);
    expect(fillSpan).toBeGreaterThan(0.65);
    expect(fillSpan).toBeLessThanOrEqual(0.95);
    // Sombreamento 3D real: precisa ter variação clara entre luz nas cúspides e sombras/sulcos
    expect(maxInnerLuma - minLuma).toBeGreaterThan(80);
  });

  it("gera saída térmica 1-bit com dithering Atkinson (apenas 0 ou 255, fundo branco, interior legível)", () => {
    const crown = makeSyntheticCrown(8.5, 9.5, 7.5);
    const img = renderToothAnatomyRgba(crown, { size: 140, mode: "thermal" });

    let minX = 140,
      maxX = -1,
      minY = 140,
      maxY = -1;
    let blackPixels = 0;

    for (let y = 0; y < img.height; y++) {
      for (let x = 0; x < img.width; x++) {
        const idx = (y * img.width + x) * 4;
        const r = img.rgba[idx];
        const g = img.rgba[idx + 1];
        const b = img.rgba[idx + 2];
        const a = img.rgba[idx + 3];
        // Estritamente 1-bit P&B para bater 1:1 com a cabeça térmica 203 dpi
        expect(r === 0 || r === 255).toBe(true);
        expect(g).toBe(r);
        expect(b).toBe(r);
        expect(a).toBe(255);
        if (r === 0) {
          blackPixels++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    // Cantos devem permanecer 100% brancos
    expect(img.rgba[0]).toBe(255);
    expect(img.rgba[(139 * 140 + 139) * 4]).toBe(255);

    // Interior do bounding box do dente tem mistura real de pontos pretos e brancos (não vira mancha sólida!)
    const bboxArea = (maxX - minX + 1) * (maxY - minY + 1);
    const blackRatio = blackPixels / bboxArea;
    expect(blackRatio).toBeGreaterThan(0.12);
    expect(blackRatio).toBeLessThan(0.82);
  });

  it("applyAtkinsonDitherToForeground preserva fundo branco, contorno preto e varia densidade nos tons médios", () => {
    const w = 24;
    const h = 24;
    const luma = new Float32Array(w * h).fill(255);
    const mask = new Uint8Array(w * h);
    const outline = new Uint8Array(w * h);

    for (let y = 4; y < 20; y++) {
      for (let x = 4; x < 20; x++) {
        const i = y * w + x;
        mask[i] = 1;
        if (x === 4 || x === 19 || y === 4 || y === 19) {
          outline[i] = 1;
          luma[i] = 10;
        } else {
          // Metade esquerda clara (205), metade direita escura (75)
          luma[i] = x < 12 ? 205 : 75;
        }
      }
    }

    const rgba = applyAtkinsonDitherToForeground(luma, mask, outline, w, h);
    // Fundo permanece 255
    expect(rgba[0]).toBe(255);
    // Contorno permanece 0
    expect(rgba[(4 * w + 10) * 4]).toBe(0);

    let leftBlack = 0;
    let rightBlack = 0;
    for (let y = 5; y < 19; y++) {
      for (let x = 5; x < 19; x++) {
        if (rgba[(y * w + x) * 4] === 0) {
          if (x < 12) leftBlack++;
          else rightBlack++;
        }
      }
    }
    expect(rightBlack).toBeGreaterThan(leftBlack);
    expect(leftBlack).toBeGreaterThan(0);
  });

  it("presets de câmera (3/4 Oclusal, Topo, Invertido) giram a vista e produzem imagens distintas", () => {
    const crown = makeSyntheticCrown(8, 10, 7);
    const img34 = renderToothAnatomyRgba(crown, { size: 80, mode: "grayscale", preset: "occlusal34" });
    const imgTop = renderToothAnatomyRgba(crown, { size: 80, mode: "grayscale", preset: "top" });
    const imgFlip = renderToothAnatomyRgba(crown, { size: 80, mode: "grayscale", preset: "flipped34" });

    expect(Object.keys(TOOTH_CAMERA_PRESETS)).toEqual(["occlusal34", "top", "flipped34"]);

    let diff34Top = 0;
    let diff34Flip = 0;
    for (let i = 0; i < img34.rgba.length; i += 4) {
      if (Math.abs(img34.rgba[i] - imgTop.rgba[i]) > 15) diff34Top++;
      if (Math.abs(img34.rgba[i] - imgFlip.rgba[i]) > 15) diff34Flip++;
    }
    expect(diff34Top).toBeGreaterThan(200);
    expect(diff34Flip).toBeGreaterThan(200);
  });

  it("lida com segurança com malhas vazias, NaN, triângulos degenerados e malhas gigantes (>185k tris únicos sem pinholes)", () => {
    const empty = renderToothAnatomyRgba(new Float32Array(0), { size: 64, mode: "thermal" });
    expect(empty.width).toBe(64);
    expect(empty.hasContent).toBe(false);
    expect(empty.rgba[0]).toBe(255);

    const bad = new Float32Array([NaN, 0, 0, 1, Infinity, 0, 0, 1, 0, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
    const badRes = renderToothAnatomyRgba(bad, { size: 64, mode: "grayscale" });
    expect(badRes.width).toBe(64);
    expect(badRes.hasContent).toBe(false);
    expect(badRes.rgba[0]).toBe(255);

    // Malha densa única (>185.000 triângulos distintos em grade 305×305) deve decimar SEM deixar furos pretos no miolo
    const gridN = 306; // 305 * 305 * 2 = 186.050 triângulos únicos!
    const cells = gridN - 1;
    const huge = new Float32Array(cells * cells * 2 * 9);
    let o = 0;
    const step = 10 / cells;
    for (let gy = 0; gy < cells; gy++) {
      for (let gx = 0; gx < cells; gx++) {
        const x0 = gx * step;
        const y0 = gy * step;
        const x1 = x0 + step;
        const y1 = y0 + step;
        huge[o++] = x0; huge[o++] = y0; huge[o++] = 5;
        huge[o++] = x1; huge[o++] = y0; huge[o++] = 5;
        huge[o++] = x1; huge[o++] = y1; huge[o++] = 5;
        huge[o++] = x0; huge[o++] = y0; huge[o++] = 5;
        huge[o++] = x1; huge[o++] = y1; huge[o++] = 5;
        huge[o++] = x0; huge[o++] = y1; huge[o++] = 5;
      }
    }
    const t0 = performance.now();
    const hugeRes = renderToothAnatomyRgba(huge, { size: 96, mode: "grayscale", preset: "top" });
    const elapsed = performance.now() - t0;
    expect(hugeRes.width).toBe(96);
    expect(hugeRes.hasContent).toBe(true);
    expect(elapsed).toBeLessThan(2000);

    // No miolo da placa plana sólida, nenhum pixel pode virar pinhole de fundo branco (255) ou contorno falso (<=20)
    let badInterior = 0;
    for (let y = 32; y < 64; y++) {
      for (let x = 32; x < 64; x++) {
        const v = hugeRes.rgba[(y * 96 + x) * 4];
        if (v === 255 || v <= 20) badInterior++;
      }
    }
    expect(badInterior).toBe(0);
  });
});
