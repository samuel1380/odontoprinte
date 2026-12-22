import { describe, it, expect } from "vitest";
import {
  parseStlTriangles,
  buildPositionedStl,
  rasterizeTriangles,
  rotPt,
  type ModelGrid,
} from "../src/lib/plate-nesting";
import {
  computeEuclideanDistanceSq,
  packJigsaw,
  packMultiPlate,
  checkPlateCollisions,
  shouldAutoFillStroke,
  JIGSAW_PRESETS,
  type JigsawItem,
  type JigsawResult,
  type PlateExclusionZone,
} from "../src/lib/plate-nesting-engine";

// Gera uma malha STL binária de arcada odontológica em ferradura (formato U curvo realista)
// com espessura de parede controlada, cavidade interna aberta e pinos articuladores opcionais.
function horseshoeArchStl(opts: {
  width: number;
  depth: number;
  wall: number;
  height?: number;
  segments?: number;
  withPins?: boolean;
}): ArrayBuffer {
  const { width, depth, wall, height = 16, segments = 24, withPins = false } = opts;
  const rxOut = width / 2;
  const ryOut = depth;
  const rxIn = Math.max(4, rxOut - wall);
  const ryIn = Math.max(4, ryOut - wall);
  const cx = rxOut;
  const tris: number[][][] = [];

  const pushQuad = (a: number[], b: number[], c: number[], d: number[]) => {
    tris.push([a, b, c], [a, c, d]);
  };

  // Curva da ferradura: theta de 0 (ramo direito posterior) a PI (ramo esquerdo posterior)
  // Parte anterior arredondada em y = ryOut, abertura traseira voltada para y = 0.
  const ptsOut: [number, number][] = [];
  const ptsIn: [number, number][] = [];
  for (let i = 0; i <= segments; i++) {
    const t = (i / segments) * Math.PI;
    const ox = cx + Math.cos(t) * rxOut;
    const oy = Math.sin(t) * ryOut;
    const ix = cx + Math.cos(t) * rxIn;
    const iy = Math.sin(t) * ryIn;
    ptsOut.push([ox, oy]);
    ptsIn.push([ix, iy]);
  }

  for (let i = 0; i < segments; i++) {
    const [ox0, oy0] = ptsOut[i];
    const [ox1, oy1] = ptsOut[i + 1];
    const [ix0, iy0] = ptsIn[i];
    const [ix1, iy1] = ptsIn[i + 1];
    // Base (Z=0) e topo (Z=height)
    pushQuad([ox0, oy0, 0], [ox1, oy1, 0], [ix1, iy1, 0], [ix0, iy0, 0]);
    pushQuad([ox0, oy0, height], [ix0, iy0, height], [ix1, iy1, height], [ox1, oy1, height]);
  }

  if (withPins) {
    // 2 pinos cilíndricos de articulação atrás dos ramos posteriores (como na foto do ChituBox Dental)
    const addDisk = (px: number, py: number, rad: number) => {
      const n = 10;
      for (let i = 0; i < n; i++) {
        const a0 = (i / n) * Math.PI * 2;
        const a1 = ((i + 1) / n) * Math.PI * 2;
        tris.push([
          [px, py, 0],
          [px + Math.cos(a0) * rad, py + Math.sin(a0) * rad, 0],
          [px + Math.cos(a1) * rad, py + Math.sin(a1) * rad, 0],
        ]);
      }
    };
    addDisk(wall * 0.5, 2.5, 2.2);
    addDisk(width - wall * 0.5, 2.5, 2.2);
  }

  const buf = new ArrayBuffer(84 + tris.length * 50);
  const view = new DataView(buf);
  view.setUint32(80, tris.length, true);
  let off = 84;
  for (const t of tris) {
    for (let v = 0; v < 3; v++) {
      view.setFloat32(off + 12 + v * 12, t[v][0], true);
      view.setFloat32(off + 16 + v * 12, t[v][1], true);
      view.setFloat32(off + 20 + v * 12, t[v][2], true);
    }
    off += 50;
  }
  return buf;
}

function measureMinGapAndBounds(
  res: JigsawResult,
  plateW: number,
  plateD: number,
  margin: number
): { minGapMm: number; outOfBounds: number } {
  const occupiedByPiece: Array<{ id: string; pts: Array<[number, number]> }> = [];
  let outOfBounds = 0;

  for (const p of res.placed) {
    const pix = p.pix!;
    const pts: Array<[number, number]> = [];
    for (let j = 0; j < pix.h; j++) {
      for (let i = 0; i < pix.w; i++) {
        if (!pix.cells[j * pix.w + i]) continue;
        const x0 = p.x + i * pix.cell;
        const y0 = p.y + j * pix.cell;
        const x1 = x0 + pix.cell;
        const y1 = y0 + pix.cell;
        if (x0 < margin - 0.6 || y0 < margin - 0.6 || x1 > plateW - margin + 0.6 || y1 > plateD - margin + 0.6) {
          outOfBounds++;
        }
        // Só precisamos de pixels de borda para distância mínima entre peças
        const isBorder =
          i === 0 ||
          j === 0 ||
          i === pix.w - 1 ||
          j === pix.h - 1 ||
          !pix.cells[j * pix.w + (i - 1)] ||
          !pix.cells[j * pix.w + (i + 1)] ||
          !pix.cells[(j - 1) * pix.w + i] ||
          !pix.cells[(j + 1) * pix.w + i];
        if (isBorder) {
          pts.push([x0 + pix.cell * 0.5, y0 + pix.cell * 0.5]);
        }
      }
    }
    occupiedByPiece.push({ id: p.id, pts });
  }

  let minGapSq = Infinity;
  for (let a = 0; a < occupiedByPiece.length; a++) {
    const pa = occupiedByPiece[a].pts;
    for (let b = a + 1; b < occupiedByPiece.length; b++) {
      const pb = occupiedByPiece[b].pts;
      for (let i = 0; i < pa.length; i++) {
        const [ax, ay] = pa[i];
        for (let j = 0; j < pb.length; j++) {
          const dx = ax - pb[j][0];
          const dy = ay - pb[j][1];
          const d2 = dx * dx + dy * dy;
          if (d2 < minGapSq) minGapSq = d2;
        }
      }
    }
  }

  return { minGapMm: Math.sqrt(minGapSq), outOfBounds };
}

describe("computeEuclideanDistanceSq (EDT linear exato)", () => {
  it("calcula distância euclidiana exata ao quadrado em grade 2D", () => {
    const w = 7;
    const h = 7;
    const occ = new Uint8Array(w * h);
    occ[3 * w + 3] = 1; // ponto central (3,3)

    const distSq = computeEuclideanDistanceSq(occ, w, h);
    expect(distSq[3 * w + 3]).toBe(0);
    expect(distSq[3 * w + 4]).toBe(1);
    expect(distSq[4 * w + 4]).toBe(2); // diagonal: 1² + 1² = 2
    expect(distSq[0 * w + 0]).toBe(18); // 3² + 3² = 18
    expect(distSq[3 * w + 6]).toBe(9); // 3² + 0² = 9
  });
});

describe("packJigsaw — motor de montagem quebra-cabeça", () => {
  it("não desperdiça folga entre modelos contra as bordas da chapa", async () => {
    // Arcada 60×48 em chapa 62×50 com margem 1mm e folga 6mm:
    // folga só existe ENTRE peças; 1 peça cabe rente à borda!
    const stl = horseshoeArchStl({ width: 60, depth: 48, wall: 11 });
    const parsed = await parseStlTriangles(stl);
    const grid = rasterizeTriangles(parsed.positions, 0.5);

    const res = packJigsaw(
      [{ id: "m1", label: "M1", w: 60, d: 48, grid }],
      62,
      50,
      { gap: 6, margin: 1, cell: 0.5 }
    );

    expect(res.placed).toHaveLength(1);
    expect(res.unplaced).toHaveLength(0);
  });

  it("FOTO REFERÊNCIA (Mono 4K 132×80 mm): encaixa 6/6 arcadas e hemiarcadas com pinos como quebra-cabeça", async () => {
    // Reproduz o cenário da foto do ChituBox Dental em Anycubic Photon Mono 4K (132×80 mm):
    // arcadas em ferradura + pinos articuladores + modelos menores entrelaçados rente à borda.
    const full = await parseStlTriangles(horseshoeArchStl({ width: 52, depth: 42, wall: 10, withPins: true }));
    const med = await parseStlTriangles(horseshoeArchStl({ width: 48, depth: 40, wall: 10, withPins: true }));
    const hemi = await parseStlTriangles(horseshoeArchStl({ width: 38, depth: 30, wall: 9, withPins: true }));

    const gFull = rasterizeTriangles(full.positions, 0.5);
    const gMed = rasterizeTriangles(med.positions, 0.5);
    const gHemi = rasterizeTriangles(hemi.positions, 0.5);

    const items: JigsawItem[] = [
      { id: "p1", label: "Paciente 1", w: 52, d: 42, grid: gFull },
      { id: "p2", label: "Paciente 2", w: 52, d: 42, grid: gFull },
      { id: "p3", label: "Paciente 3", w: 48, d: 40, grid: gMed },
      { id: "p4", label: "Paciente 4", w: 48, d: 40, grid: gMed },
      { id: "p5", label: "Paciente 5", w: 38, d: 30, grid: gHemi },
      { id: "p6", label: "Paciente 6", w: 38, d: 30, grid: gHemi },
    ];

    const res = packJigsaw(items, 132, 80, {
      gap: 1.5,
      margin: 1.0,
      angleMode: "free",
      effort: "standard",
    });

    expect(res.placed.length).toBe(6);
    expect(res.unplaced).toHaveLength(0);
    const { minGapMm, outOfBounds } = measureMinGapAndBounds(res, 132, 80, 1.0);
    expect(outOfBounds).toBe(0);
    expect(minGapMm).toBeGreaterThanOrEqual(1.3);
  });

  it("HALOT SKY 2022 (198×123 mm): supera Halot Box e encaixa 12/12 arcadas odontológicas sem colisão", async () => {
    // 12 arcadas odontológicas realistas em ferradura (52×42 mm, parede 10 mm) com folga 1,5 mm e margem 1,0 mm.
    // Por caixas retangulares caberiam só 8; o sistema antigo travava em <= 9.
    const stl = horseshoeArchStl({ width: 52, depth: 42, wall: 10 });
    const parsed = await parseStlTriangles(stl);
    const grid = rasterizeTriangles(parsed.positions, 0.5);

    const items: JigsawItem[] = Array.from({ length: 12 }, (_, i) => ({
      id: `arch_${i + 1}`,
      label: `Arcada ${i + 1}`,
      w: 52,
      d: 42,
      grid,
    }));

    const res = packJigsaw(items, 198, 123, {
      gap: 1.5,
      margin: 1.0,
      angleMode: "free",
      effort: "standard",
    });

    expect(res.placed.length).toBe(12);
    expect(res.unplaced).toHaveLength(0);

    const { minGapMm, outOfBounds } = measureMinGapAndBounds(res, 198, 123, 1.0);
    expect(outOfBounds).toBe(0);
    expect(minGapMm).toBeGreaterThanOrEqual(1.3);
  });

  it("PHOTON MONO 4 (153,4×87 mm): encaixa >= 10 modelos mistos (arcadas + hemiarcadas + troquéis) aproveitando os vãos em U", async () => {
    const bigArch = await parseStlTriangles(horseshoeArchStl({ width: 56, depth: 46, wall: 11 }));
    const medArch = await parseStlTriangles(horseshoeArchStl({ width: 48, depth: 40, wall: 10 }));
    const smallArch = await parseStlTriangles(horseshoeArchStl({ width: 38, depth: 30, wall: 9 }));

    const bigGrid = rasterizeTriangles(bigArch.positions, 0.5);
    const medGrid = rasterizeTriangles(medArch.positions, 0.5);
    const smallGrid = rasterizeTriangles(smallArch.positions, 0.5);
    const dieGrid: ModelGrid = {
      w: 36,
      h: 28,
      cells: new Uint8Array(36 * 28).fill(1),
      minX: 0,
      minY: 0,
      cell: 0.5,
    }; // troquel 18×14 mm

    const items: JigsawItem[] = [
      { id: "a1", label: "Arcada 1", w: 56, d: 46, grid: bigGrid },
      { id: "a2", label: "Arcada 2", w: 56, d: 46, grid: bigGrid },
      { id: "a3", label: "Arcada 3", w: 56, d: 46, grid: bigGrid },
      { id: "m1", label: "Média 1", w: 48, d: 40, grid: medGrid },
      { id: "m2", label: "Média 2", w: 48, d: 40, grid: medGrid },
      { id: "m3", label: "Média 3", w: 48, d: 40, grid: medGrid },
      { id: "s1", label: "Hemi 1", w: 38, d: 30, grid: smallGrid },
      { id: "s2", label: "Hemi 2", w: 38, d: 30, grid: smallGrid },
      { id: "t1", label: "Troquel 1", w: 18, d: 14, grid: dieGrid },
      { id: "t2", label: "Troquel 2", w: 18, d: 14, grid: dieGrid },
      { id: "t3", label: "Troquel 3", w: 18, d: 14, grid: dieGrid },
      { id: "t4", label: "Troquel 4", w: 18, d: 14, grid: dieGrid },
    ];

    const res = packJigsaw(items, 153.4, 87, {
      gap: 1.5,
      margin: 1.0,
      angleMode: "free",
      effort: "standard",
    });

    expect(res.placed.length).toBeGreaterThanOrEqual(10);
    const { minGapMm, outOfBounds } = measureMinGapAndBounds(res, 153.4, 87, 1.0);
    expect(outOfBounds).toBe(0);
    expect(minGapMm).toBeGreaterThanOrEqual(1.3);
  });

  it("centraliza e distribui o conjunto na mesa quando sobra espaço", async () => {
    const stl = horseshoeArchStl({ width: 54, depth: 44, wall: 10 });
    const parsed = await parseStlTriangles(stl);
    const grid = rasterizeTriangles(parsed.positions, 0.5);

    const items: JigsawItem[] = [
      { id: "a1", label: "A1", w: 54, d: 44, grid },
      { id: "a2", label: "A2", w: 54, d: 44, grid },
      { id: "a3", label: "A3", w: 54, d: 44, grid },
    ];

    const res = packJigsaw(items, 198, 123, { gap: 2, margin: 1.5, centerResult: true });
    expect(res.placed).toHaveLength(3);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of res.placed) {
      if (p.x < minX) minX = p.x;
      if (p.x + p.placedW > maxX) maxX = p.x + p.placedW;
      if (p.y < minY) minY = p.y;
      if (p.y + p.placedD > maxY) maxY = p.y + p.placedD;
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    expect(Math.abs(cx - 198 / 2)).toBeLessThanOrEqual(2.0);
    expect(Math.abs(cy - 123 / 2)).toBeLessThanOrEqual(2.0);
  });

  it("PLANEJADO == GRAVADO com rotação livre: STL exportado mantém todas as peças rente à mesa (Z=0) e dentro da margem", async () => {
    const stl = horseshoeArchStl({ width: 54, depth: 44, wall: 10 });
    const parsed = await parseStlTriangles(stl);
    const grid = rasterizeTriangles(parsed.positions, 0.5);

    const items: JigsawItem[] = Array.from({ length: 4 }, (_, i) => ({
      id: `a${i}`,
      label: `A${i}`,
      w: 54,
      d: 44,
      grid,
    }));

    const res = packJigsaw(items, 132, 80, { gap: 1.5, margin: 1.0, angleMode: "free" });
    expect(res.placed.length).toBeGreaterThanOrEqual(4);

    const outBuf = buildPositionedStl(
      res.placed.map((p) => ({
        positions: parsed.positions,
        x: p.x,
        y: p.y,
        angle: p.angle,
        dropToBed: true,
      }))
    );

    const reParsed = await parseStlTriangles(outBuf, { normalizeXY: false });
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
    for (let i = 0; i < reParsed.positions.length; i += 3) {
      const x = reParsed.positions[i];
      const y = reParsed.positions[i + 1];
      const z = reParsed.positions[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
    }

    // Rente à mesa (Z = 0) e dentro da chapa respeitando margem
    expect(minZ).toBeCloseTo(0, 3);
    expect(minX).toBeGreaterThanOrEqual(0.4);
    expect(minY).toBeGreaterThanOrEqual(0.4);
    expect(maxX).toBeLessThanOrEqual(132 - 0.4);
    expect(maxY).toBeLessThanOrEqual(80 - 0.4);

    // Confere também cada peça individualmente: vértices rotacionados conferem com p.x, p.y
    for (const p of res.placed) {
      let rx0 = Infinity, ry0 = Infinity;
      for (let i = 0; i < parsed.positions.length; i += 3) {
        const q = rotPt(parsed.positions[i], parsed.positions[i + 1], p.angle);
        if (q.x < rx0) rx0 = q.x;
        if (q.y < ry0) ry0 = q.y;
      }
      // O canto mínimo real dos vértices deslocados deve coincidir com (p.x, p.y)
      const single = buildPositionedStl([
        { positions: parsed.positions, x: p.x, y: p.y, angle: p.angle, dropToBed: true },
      ]);
      const singleTris = await parseStlTriangles(single, { normalizeXY: false });
      let sMinX = Infinity, sMinY = Infinity;
      for (let i = 0; i < singleTris.positions.length; i += 3) {
        if (singleTris.positions[i] < sMinX) sMinX = singleTris.positions[i];
        if (singleTris.positions[i + 1] < sMinY) sMinY = singleTris.positions[i + 1];
      }
      expect(Math.abs(sMinX - p.x)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(sMinY - p.y)).toBeLessThanOrEqual(0.5);
    }
  });

  it("respeita peças travadas (locked) e encaixa o restante ao redor sem mover a travada", async () => {
    const stl = horseshoeArchStl({ width: 54, depth: 44, wall: 10 });
    const parsed = await parseStlTriangles(stl);
    const grid = rasterizeTriangles(parsed.positions, 0.5);

    const items: JigsawItem[] = [
      { id: "lock1", label: "Travada", w: 54, d: 44, grid, locked: { x: 20, y: 15, angle: 35 } },
      { id: "f1", label: "Livre 1", w: 54, d: 44, grid },
      { id: "f2", label: "Livre 2", w: 54, d: 44, grid },
      { id: "f3", label: "Livre 3", w: 54, d: 44, grid },
    ];

    const res = packJigsaw(items, 198, 123, { gap: 1.5, margin: 1.0 });
    expect(res.placed).toHaveLength(4);
    const locked = res.placed.find((p) => p.id === "lock1")!;
    expect(locked.x).toBe(20);
    expect(locked.y).toBe(15);
    expect(locked.angle).toBe(35);

    const { minGapMm } = measureMinGapAndBounds(res, 198, 123, 1.0);
    expect(minGapMm).toBeGreaterThanOrEqual(1.3);
  });

  it("checkPlateCollisions detecta colisão entre peças e invasão de borda em tempo real", async () => {
    const stl = horseshoeArchStl({ width: 50, depth: 40, wall: 10 });
    const parsed = await parseStlTriangles(stl);
    const grid = rasterizeTriangles(parsed.positions, 0.5);

    const res = packJigsaw(
      [
        { id: "a", label: "A", w: 50, d: 40, grid },
        { id: "b", label: "B", w: 50, d: 40, grid },
      ],
      150,
      100,
      { gap: 2, margin: 1 }
    );
    expect(res.placed).toHaveLength(2);

    // Layout válido: zero colisões
    const ok = checkPlateCollisions(res.placed, 150, 100, 1.5, 1.0);
    expect(ok.collidingIds.size).toBe(0);
    expect(ok.outOfBoundsIds.size).toBe(0);

    // Move peça B para cima da peça A: deve acusar colisão em ambas
    const overlapping = res.placed.map((p) =>
      p.id === "b" ? { ...p, x: res.placed[0].x + 2, y: res.placed[0].y + 2 } : p
    );
    const bad = checkPlateCollisions(overlapping, 150, 100, 1.5, 1.0);
    expect(bad.collidingIds.has("a")).toBe(true);
    expect(bad.collidingIds.has("b")).toBe(true);

    // Move peça A para fora da borda: deve acusar outOfBounds
    const oob = res.placed.map((p) => (p.id === "a" ? { ...p, x: -3, y: 10 } : p));
    const badOob = checkPlateCollisions(oob, 150, 100, 1.5, 1.0);
    expect(badOob.outOfBoundsIds.has("a")).toBe(true);
  });

  it("packMultiPlate divide automaticamente excedentes em Mesa 1, Mesa 2, ...", async () => {
    const stl = horseshoeArchStl({ width: 52, depth: 42, wall: 10 });
    const parsed = await parseStlTriangles(stl);
    const grid = rasterizeTriangles(parsed.positions, 0.5);

    const items: JigsawItem[] = Array.from({ length: 16 }, (_, i) => ({
      id: `m${i + 1}`,
      label: `M${i + 1}`,
      w: 52,
      d: 42,
      grid,
    }));

    const multi = packMultiPlate(items, 198, 123, { gap: 1.5, margin: 1.0 });
    expect(multi.plates.length).toBeGreaterThanOrEqual(2);
    expect(multi.plates[0].placed.length).toBeGreaterThanOrEqual(12);
    const totalPlaced = multi.plates.reduce((s, pl) => s + pl.placed.length, 0);
    expect(totalPlaced).toBe(16);
    expect(multi.unplaceable).toHaveLength(0);
  });

  it("respeita angleMode orthogonal (0/90/180/270) e expõe perfis JIGSAW_PRESETS", async () => {
    expect(JIGSAW_PRESETS.length).toBeGreaterThanOrEqual(3);
    const stl = horseshoeArchStl({ width: 50, depth: 40, wall: 10 });
    const parsed = await parseStlTriangles(stl);
    const grid = rasterizeTriangles(parsed.positions, 0.5);

    const res = packJigsaw(
      [
        { id: "a", label: "A", w: 50, d: 40, grid },
        { id: "b", label: "B", w: 50, d: 40, grid },
      ],
      150,
      100,
      { gap: 2, margin: 1.5, angleMode: "orthogonal" }
    );
    expect(res.placed).toHaveLength(2);
    for (const p of res.placed) {
      expect([0, 90, 180, 270]).toContain(((p.angle % 360) + 360) % 360);
    }
  });

  it("é 100% determinístico", async () => {
    const stl = horseshoeArchStl({ width: 54, depth: 44, wall: 10 });
    const parsed = await parseStlTriangles(stl);
    const grid = rasterizeTriangles(parsed.positions, 0.5);
    const mk = (): JigsawItem[] =>
      Array.from({ length: 6 }, (_, i) => ({
        id: `d${i}`,
        label: `D${i}`,
        w: 54,
        d: 44,
        grid,
      }));
    const r1 = packJigsaw(mk(), 153.4, 87, { gap: 1.5, margin: 1.0 });
    const r2 = packJigsaw(mk(), 153.4, 87, { gap: 1.5, margin: 1.0 });
    expect(r1.placed.map((p) => [p.id, p.x, p.y, p.angle])).toEqual(
      r2.placed.map((p) => [p.id, p.x, p.y, p.angle])
    );
  });

  it("supera significativamente o motor antigo (packRaster) em densidade de arcadas curvas", async () => {
    const { packRaster } = await import("../src/lib/plate-nesting");
    const stl = horseshoeArchStl({ width: 52, depth: 42, wall: 10 });
    const parsed = await parseStlTriangles(stl);
    const grid1 = rasterizeTriangles(parsed.positions, 1);
    const grid05 = rasterizeTriangles(parsed.positions, 0.5);

    const oldItems = Array.from({ length: 12 }, (_, i) => ({
      id: `o${i}`,
      label: `O${i}`,
      w: 52,
      d: 42,
      grid: grid1,
    }));
    const newItems: JigsawItem[] = Array.from({ length: 12 }, (_, i) => ({
      id: `n${i}`,
      label: `N${i}`,
      w: 52,
      d: 42,
      grid: grid05,
    }));

    // Motor antigo com os defaults antigos da tela (gap 5, margin 3.5) vs mesmo gap/margin (1.5 / 1.0)
    const oldDefaults = packRaster(oldItems, 198, 123, 5, 3.5, 1);
    const oldSameGap = packRaster(oldItems, 198, 123, 1.5, 1.0, 1);
    const jigsaw = packJigsaw(newItems, 198, 123, { gap: 1.5, margin: 1.0, angleMode: "free" });

    expect(jigsaw.placed.length).toBe(12);
    expect(jigsaw.placed.length).toBeGreaterThan(oldDefaults.placed.length);
    expect(jigsaw.placed.length).toBeGreaterThan(oldSameGap.placed.length);
  });

  it("evita 100% áreas bloqueadas sem luz UV desenhadas como círculo (inclusive após centralização)", async () => {
    const stl = horseshoeArchStl({ width: 52, depth: 42, wall: 10 });
    const parsed = await parseStlTriangles(stl);
    const grid = rasterizeTriangles(parsed.positions, 0.5);

    const items: JigsawItem[] = Array.from({ length: 5 }, (_, i) => ({
      id: `uv${i + 1}`,
      label: `UV${i + 1}`,
      w: 52,
      d: 42,
      grid,
    }));

    // Ponto morto de LED/UV bem no centro da chapa Halot Sky (198×123 mm)
    const deadZones: PlateExclusionZone[] = [
      { id: "z1", kind: "circle", cx: 99, cy: 61.5, r: 22 },
    ];

    const res = packJigsaw(items, 198, 123, {
      gap: 1.5,
      margin: 1.0,
      angleMode: "free",
      centerResult: true,
      exclusionZones: deadZones,
    });

    expect(res.placed.length).toBe(5);
    const col = checkPlateCollisions(res.placed, 198, 123, 1.5, 1.0, deadZones);
    expect(col.collidingIds.size).toBe(0);
    expect(col.outOfBoundsIds.size).toBe(0);
    expect(col.excludedIds.size).toBe(0);

    // Se o usuário arrastar manualmente um modelo em cima do ponto morto, acusa excludedIds!
    const draggedOntoDeadSpot = res.placed.map((p, idx) =>
      idx === 0 ? { ...p, x: 99 - p.placedW / 2, y: 61.5 - p.placedD / 2 } : p
    );
    const badCol = checkPlateCollisions(
      draggedOntoDeadSpot,
      198,
      123,
      1.5,
      1.0,
      deadZones
    );
    expect(badCol.excludedIds.has(res.placed[0].id)).toBe(true);
  });

  it("preenche automaticamente círculo desenhado à mão livre e evita qualquer troquel cair dentro", () => {
    // Usuário desenha um círculo à mão livre ao redor de (80, 60) com raio 24 mm
    const loopPts: Array<[number, number]> = [];
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      loopPts.push([80 + Math.cos(a) * 24, 60 + Math.sin(a) * 24]);
    }
    expect(shouldAutoFillStroke(loopPts, 4)).toBe(true);

    // Traço reto aberto NÃO deve ser preenchido como polígono
    const straightLine: Array<[number, number]> = [
      [10, 20],
      [25, 20],
      [40, 20],
      [55, 20],
      [70, 20],
      [85, 20],
      [100, 20],
      [115, 20],
    ];
    expect(shouldAutoFillStroke(straightLine, 4)).toBe(false);

    const deadLoop: PlateExclusionZone[] = [
      {
        id: "loop1",
        kind: "stroke",
        points: loopPts,
        radius: 4,
        filled: true,
      },
    ];

    // Troquéis pequenos (16×16 mm) que caberiam dentro do círculo se o interior não fosse bloqueado!
    const smallDie: ModelGrid = {
      w: 32,
      h: 32,
      cells: new Uint8Array(32 * 32).fill(1),
      minX: 0,
      minY: 0,
      cell: 0.5,
    };
    const items: JigsawItem[] = Array.from({ length: 14 }, (_, i) => ({
      id: `d${i + 1}`,
      label: `D${i + 1}`,
      w: 16,
      d: 16,
      grid: smallDie,
    }));

    const multi = packMultiPlate(items, 198, 123, {
      gap: 1.5,
      margin: 1.0,
      exclusionZones: deadLoop,
    });
    expect(multi.plates.length).toBeGreaterThanOrEqual(1);
    for (const plate of multi.plates) {
      const col = checkPlateCollisions(plate.placed, 198, 123, 1.5, 1.0, deadLoop);
      expect(col.excludedIds.size).toBe(0);
      expect(col.collidingIds.size).toBe(0);
    }
  });
});
