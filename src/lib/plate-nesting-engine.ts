/**
 * OdontoPrint — Motor de Montagem de Mesa "Quebra-Cabeça" (v2)
 *
 * Algoritmo de nesting côncavo de alta densidade projetado especificamente para
 * arcadas odontológicas, hemiarcadas e troquéis em impressoras de resina SLA/LCD:
 *
 * 1. Silhueta exata em 0,5 mm com recorte justo (sem bordas fantasmas da caixa girada)
 * 2. Transformada de Distância Euclidiana linear exata (EDT):
 *    - Folga circular real apenas ENTRE modelos (zero desperdício nas bordas da chapa)
 *    - Campo de atração (halo) + detecção de cavidades em "U" (anti-trava contra parede)
 * 3. Checagem de colisão por Bitboard 32-bit com 3 sondas rápidas (early-out)
 * 4. Estratégia "Par Quebra-Cabeça" (Pair-Interlock Super-Tiles):
 *    - Descobre automaticamente o encaixe Yin-Yang de menor área entre pares de
 *      arcadas (ex.: 0° + 140° encaixando um ramo dentro do vão em "U" da vizinha),
 *      posiciona os pares entrelaçados e depois libera todas as peças individuais
 *      para compactação ("chacoalhar"), refino de 5° e Ruin-and-Recreate (LNS).
 * 5. Portfólio multi-estratégia complementar (deslizamento com abertura voltada para
 *    dentro, cavidade/halo, âncora de paredes e preenchimento radial) + centralização
 * 6. Suporte a peças travadas, múltiplas mesas e checagem de colisão em tempo real
 */

import {
  filledGrid,
  rotPt,
  type ModelGrid,
  type PackItem,
  type PackResult,
  type PlacedItem,
} from "./plate-nesting";

export type JigsawAngleMode = "free" | "orthogonal";
export type JigsawEffort = "fast" | "standard" | "turbo";

/**
 * Área bloqueada na chapa (ex.: LED/LCD sem luz UV ou região danificada).
 * O motor de montagem nunca posiciona modelos dentro dessas regiões.
 */
export type PlateExclusionZone =
  | {
      id: string;
      kind: "circle";
      /** Centro X em mm na chapa (0..plateW) */
      cx: number;
      /** Centro Y em mm na chapa (0..plateD) */
      cy: number;
      /** Raio em mm */
      r: number;
    }
  | {
      id: string;
      kind: "stroke";
      /** Pontos [xMm, yMm] ao longo do desenho livre na chapa */
      points: Array<[number, number]>;
      /** Raio do pincel em mm */
      radius: number;
      /** Quando true, preenche também todo o interior da forma fechada (ex.: círculo desenhado à mão) */
      filled?: boolean;
    };

export interface LockedPlacement {
  x: number;
  y: number;
  angle: number;
}

export interface JigsawItem extends PackItem {
  grid: ModelGrid | null;
  locked?: LockedPlacement | null;
}

export interface JigsawPackOptions {
  /** Folga circular mínima entre modelos em mm (mínimo 1.0 mm anti-fusão). Padrão: 1.5 mm */
  gap?: number;
  /** Margem livre nas 4 bordas da chapa em mm. Padrão: 1.0 mm */
  margin?: number;
  /** Resolução da grade interna em mm. Padrão: detectada da grade ou 0.5 mm */
  cell?: number;
  /** Rotação livre 360° (padrão) ou apenas ortogonal 0°/90°/180°/270° */
  angleMode?: JigsawAngleMode;
  /** Intensidade da busca: fast (prévia rápida), standard (padrão), turbo (otimizar mais) */
  effort?: JigsawEffort;
  /** Centraliza o conjunto final na chapa quando não houver peças travadas. Padrão: true */
  centerResult?: boolean;
  /** Áreas bloqueadas na chapa onde nenhum modelo pode encostar (ex.: pontos sem luz UV no LCD) */
  exclusionZones?: PlateExclusionZone[];
  /** Callback opcional de progresso (0..100) e etapa atual */
  onProgress?: (percent: number, stage: string) => void;
}

export interface JigsawResult extends PackResult {
  strategyUsed: string;
  elapsedMs: number;
  /** Limites reais ocupados pelo conjunto na chapa (mm) */
  groupBounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

export interface MultiPlateResult {
  plates: JigsawResult[];
  /** Peças impossíveis (grandes demais para a chapa mesmo sozinhas) */
  unplaceable: PackItem[];
  totalElapsedMs: number;
}

export interface PlatePresetConfig {
  id: "jigsaw" | "supports_merged" | "supports_separate";
  name: string;
  shortLabel: string;
  description: string;
  gap: number;
  margin: number;
  angleMode: JigsawAngleMode;
}

export const JIGSAW_PRESETS: PlatePresetConfig[] = [
  {
    id: "jigsaw",
    name: "Quebra-Cabeça (Máximo)",
    shortLabel: "Rente / Máximo",
    description:
      "Encaixe máximo rente à mesa (1,5 mm entre peças · 1,0 mm borda). Ideal para modelos direto na chapa ou balsa compacta.",
    gap: 1.5,
    margin: 1.0,
    angleMode: "free",
  },
  {
    id: "supports_merged",
    name: "Com Suportes (Balsa Unida)",
    shortLabel: "Suportes (Halot)",
    description:
      "Padrão Halot Box com suportes e balsas contínuas (2,0 mm entre modelos · 1,5 mm borda).",
    gap: 2.0,
    margin: 1.5,
    angleMode: "free",
  },
  {
    id: "supports_separate",
    name: "Folga Extra (Balsas Separadas)",
    shortLabel: "Balsas Separadas",
    description:
      "Espaçamento amplo para manter cada balsa separada (4,0 mm entre peças · 2,5 mm borda).",
    gap: 4.0,
    margin: 2.5,
    angleMode: "free",
  },
];

export interface CollisionReport {
  collidingIds: Set<string>;
  outOfBoundsIds: Set<string>;
  excludedIds: Set<string>;
  minClearanceMm: number;
}

/* ============================================================================
 * 0. Geometria das Áreas Bloqueadas (Pontos sem UV / Zonas de Exclusão)
 * ============================================================================ */

function distSqPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-10) {
    const dx = px - ax;
    const dy = py - ay;
    return dx * dx + dy * dy;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq));
  const cx = ax + t * vx;
  const cy = ay + t * vy;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

function isPointInPolygon2D(px: number, py: number, pts: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const yi = pts[i][1];
    const xj = pts[j][0];
    const yj = pts[j][1];
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Detecta se um traço desenhado à mão livre forma uma curva/círculo fechado
 * (para preencher automaticamente todo o interior e nunca cair um modelo lá dentro!).
 */
export function shouldAutoFillStroke(
  points: Array<[number, number]>,
  radius: number
): boolean {
  if (points.length < 8) return false;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let pathLen = 0;
  let signedArea2 = 0;

  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (i > 0) {
      pathLen += Math.hypot(x - points[i - 1][0], y - points[i - 1][1]);
    }
    const next = points[(i + 1) % points.length];
    signedArea2 += x * next[1] - next[0] * y;
  }

  const bw = maxX - minX;
  const bh = maxY - minY;
  if (bw < 6 || bh < 6) return false;

  const diag = Math.hypot(bw, bh);
  if (pathLen < Math.max(22, radius * 3.0)) return false;

  const first = points[0];
  const last = points[points.length - 1];
  const closeDist = Math.hypot(last[0] - first[0], last[1] - first[1]);
  const polyArea = Math.abs(signedArea2) * 0.5;
  const bboxArea = bw * bh;

  if (closeDist <= Math.max(radius * 2.4, 12, diag * 0.36)) {
    return polyArea >= Math.max(16, bboxArea * 0.14);
  }
  return closeDist <= diag * 0.55 && polyArea >= Math.max(28, bboxArea * 0.28);
}

export function getExclusionZoneBounds(
  zone: PlateExclusionZone,
  extraMarginMm = 0
): { minX: number; minY: number; maxX: number; maxY: number } {
  if (zone.kind === "circle") {
    const rad = Math.max(0, zone.r) + extraMarginMm;
    return {
      minX: zone.cx - rad,
      minY: zone.cy - rad,
      maxX: zone.cx + rad,
      maxY: zone.cy + rad,
    };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < zone.points.length; i++) {
    const [x, y] = zone.points[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const rad = Math.max(0.5, zone.radius) + extraMarginMm;
  return {
    minX: minX - rad,
    minY: minY - rad,
    maxX: maxX + rad,
    maxY: maxY + rad,
  };
}

export function isPointInExclusionZone(
  xMm: number,
  yMm: number,
  zone: PlateExclusionZone,
  extraMarginMm = 0
): boolean {
  if (zone.kind === "circle") {
    const rad = Math.max(0, zone.r) + extraMarginMm;
    const dx = xMm - zone.cx;
    const dy = yMm - zone.cy;
    return dx * dx + dy * dy <= rad * rad;
  }

  const pts = zone.points;
  if (pts.length === 0) return false;
  const rad = Math.max(0.5, zone.radius) + extraMarginMm;
  const radSq = rad * rad;

  if (zone.filled && pts.length >= 3 && isPointInPolygon2D(xMm, yMm, pts)) {
    return true;
  }

  if (pts.length === 1) {
    const dx = xMm - pts[0][0];
    const dy = yMm - pts[0][1];
    return dx * dx + dy * dy <= radSq;
  }

  for (let i = 1; i < pts.length; i++) {
    if (
      distSqPointToSegment(xMm, yMm, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <=
      radSq
    ) {
      return true;
    }
  }
  if (zone.filled && pts.length >= 3) {
    const last = pts[pts.length - 1];
    if (distSqPointToSegment(xMm, yMm, last[0], last[1], pts[0][0], pts[0][1]) <= radSq) {
      return true;
    }
  }
  return false;
}

export function rasterizeExclusionZones(
  zones: PlateExclusionZone[] | undefined,
  pw: number,
  ph: number,
  cell: number,
  margin: number,
  extraClearanceMm = 0
): { bits: Uint32Array; hasAny: boolean } {
  const wpr = (pw + 31) >>> 5;
  const bits = new Uint32Array(ph * wpr);
  if (!zones || zones.length === 0) {
    return { bits, hasAny: false };
  }

  let hasAny = false;
  for (const zone of zones) {
    if (zone.kind === "circle" && !(zone.r > 0)) continue;
    if (zone.kind === "stroke" && zone.points.length === 0) continue;

    const b = getExclusionZoneBounds(zone, extraClearanceMm);
    const gx0 = Math.max(0, Math.floor((b.minX - margin) / cell) - 1);
    const gx1 = Math.min(pw - 1, Math.ceil((b.maxX - margin) / cell) + 1);
    const gy0 = Math.max(0, Math.floor((b.minY - margin) / cell) - 1);
    const gy1 = Math.min(ph - 1, Math.ceil((b.maxY - margin) / cell) + 1);

    for (let y = gy0; y <= gy1; y++) {
      const yMm = margin + (y + 0.5) * cell;
      const bitRow = y * wpr;
      for (let x = gx0; x <= gx1; x++) {
        const xMm = margin + (x + 0.5) * cell;
        if (isPointInExclusionZone(xMm, yMm, zone, extraClearanceMm)) {
          bits[bitRow + (x >>> 5)] |= 1 << (x & 31);
          hasAny = true;
        }
      }
    }
  }

  return { bits, hasAny };
}

/* ============================================================================
 * 1. Transformada de Distância Euclidiana Exata Linear — O(W * H)
 *    (Felzenszwalb & Huttenlocher, 2012)
 * ============================================================================ */

export function computeEuclideanDistanceSq(
  occ: Uint8Array,
  w: number,
  h: number
): Float32Array {
  const INF = 1e12;
  const size = w * h;
  const g = new Float32Array(size);

  for (let x = 0; x < w; x++) {
    let d = INF;
    for (let y = 0; y < h; y++) {
      const idx = y * w + x;
      if (occ[idx]) {
        d = 0;
        g[idx] = 0;
      } else {
        if (d < INF) d += 1;
        g[idx] = d < INF ? d * d : INF;
      }
    }
    d = INF;
    for (let y = h - 1; y >= 0; y--) {
      const idx = y * w + x;
      if (occ[idx]) {
        d = 0;
      } else {
        if (d < INF) d += 1;
        const d2 = d < INF ? d * d : INF;
        if (d2 < g[idx]) g[idx] = d2;
      }
    }
  }

  const out = new Float32Array(size);
  const v = new Int32Array(w);
  const z = new Float64Array(w + 1);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    let k = 0;
    let hasFinite = false;

    for (let q = 0; q < w; q++) {
      const fq = g[row + q];
      if (fq >= INF * 0.5) continue;

      if (!hasFinite) {
        hasFinite = true;
        k = 0;
        v[0] = q;
        z[0] = -Infinity;
        z[1] = Infinity;
        continue;
      }

      while (true) {
        const vk = v[k];
        const s = (fq + q * q - (g[row + vk] + vk * vk)) / (2 * (q - vk));
        if (s <= z[k]) {
          k--;
          if (k < 0) {
            k = 0;
            v[0] = q;
            z[0] = -Infinity;
            z[1] = Infinity;
            break;
          }
        } else {
          k++;
          v[k] = q;
          z[k] = s;
          z[k + 1] = Infinity;
          break;
        }
      }
    }

    if (!hasFinite) {
      for (let q = 0; q < w; q++) out[row + q] = INF;
      continue;
    }

    k = 0;
    for (let q = 0; q < w; q++) {
      while (z[k + 1] < q) k++;
      const vk = v[k];
      const dx = q - vk;
      out[row + q] = dx * dx + g[row + vk];
    }
  }

  return out;
}

/* ============================================================================
 * 2. Máscaras Rotacionadas (Recorte Justo) + Bitboard 32-bit + Vetor de Cavidade
 * ============================================================================ */

interface PreparedMask {
  angle: number;
  w: number;
  h: number;
  cells: Uint8Array;
  cell: number;
  areaCells: number;
  entries: Int32Array;
  probes: Int32Array;
  contour: Int32Array;
  /** Pontos dentro da cavidade côncava ("U") [dx0, dy0, ...] para medir entrelaçamento real */
  cavityPts: Int32Array;
  /** Direção unitária para onde abre a boca do "U" (0,0 se peça convexa/cheia) */
  openDirX: number;
  openDirY: number;
  /** Fração de concavidade (0 = retângulo cheio, >0.3 = arcada vazada) */
  concavityRatio: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function normalizeAngle(deg: number): number {
  const a = ((Math.round(deg) % 360) + 360) % 360;
  return a === 360 ? 0 : a;
}

function resampleGrid(src: ModelGrid, targetCell: number): ModelGrid {
  if (Math.abs(src.cell - targetCell) < 1e-6) return src;
  const wMm = src.w * src.cell;
  const hMm = src.h * src.cell;
  const tw = Math.max(1, Math.round(wMm / targetCell));
  const th = Math.max(1, Math.round(hMm / targetCell));
  const cells = new Uint8Array(tw * th);
  let count = 0;

  for (let j = 0; j < th; j++) {
    const sj = Math.min(src.h - 1, Math.floor(((j + 0.5) * targetCell) / src.cell));
    const sRow = sj * src.w;
    const dRow = j * tw;
    for (let i = 0; i < tw; i++) {
      const si = Math.min(src.w - 1, Math.floor(((i + 0.5) * targetCell) / src.cell));
      if (src.cells[sRow + si]) {
        cells[dRow + i] = 1;
        count++;
      }
    }
  }
  if (count === 0) {
    for (let j = 0; j < src.h; j++) {
      const dj = Math.min(th - 1, Math.floor(((j + 0.5) * src.cell) / targetCell));
      for (let i = 0; i < src.w; i++) {
        if (!src.cells[j * src.w + i]) continue;
        const di = Math.min(tw - 1, Math.floor(((i + 0.5) * src.cell) / targetCell));
        cells[dj * tw + di] = 1;
      }
    }
  }
  return { w: tw, h: th, cells, minX: 0, minY: 0, cell: targetCell };
}

export function rotateGridTight(base: ModelGrid, angleDeg: number): ModelGrid {
  const a = normalizeAngle(angleDeg);
  const bw = base.w;
  const bh = base.h;
  const cell = base.cell;

  if (a === 0) return cropTightGrid(base);
  if (a === 90) {
    const cells = new Uint8Array(bw * bh);
    for (let j = 0; j < bh; j++) {
      const sRow = j * bw;
      for (let i = 0; i < bw; i++) {
        if (base.cells[sRow + i]) cells[(bw - 1 - i) * bh + j] = 1;
      }
    }
    return cropTightGrid({ w: bh, h: bw, cells, minX: 0, minY: 0, cell });
  }
  if (a === 180) {
    const cells = new Uint8Array(bw * bh);
    for (let j = 0; j < bh; j++) {
      const sRow = j * bw;
      const dRow = (bh - 1 - j) * bw;
      for (let i = 0; i < bw; i++) {
        if (base.cells[sRow + i]) cells[dRow + (bw - 1 - i)] = 1;
      }
    }
    return cropTightGrid({ w: bw, h: bh, cells, minX: 0, minY: 0, cell });
  }
  if (a === 270) {
    const cells = new Uint8Array(bw * bh);
    for (let j = 0; j < bh; j++) {
      const sRow = j * bw;
      const nx = bh - 1 - j;
      for (let i = 0; i < bw; i++) {
        if (base.cells[sRow + i]) cells[i * bh + nx] = 1;
      }
    }
    return cropTightGrid({ w: bh, h: bw, cells, minX: 0, minY: 0, cell });
  }

  const rad = (a * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  let rMinX = Infinity;
  let rMinY = Infinity;
  let rMaxX = -Infinity;
  let rMaxY = -Infinity;

  for (let j = 0; j < bh; j++) {
    const sRow = j * bw;
    const y0 = j * cell;
    const y1 = y0 + cell;
    for (let i = 0; i < bw; i++) {
      if (!base.cells[sRow + i]) continue;
      if (
        i > 0 &&
        i < bw - 1 &&
        j > 0 &&
        j < bh - 1 &&
        base.cells[sRow + i - 1] &&
        base.cells[sRow + i + 1] &&
        base.cells[sRow - bw + i] &&
        base.cells[sRow + bw + i]
      ) {
        continue;
      }
      const x0 = i * cell;
      const x1 = x0 + cell;
      const c0x = x0 * cos + y0 * sin;
      const c0y = -x0 * sin + y0 * cos;
      const c1x = x1 * cos + y0 * sin;
      const c1y = -x1 * sin + y0 * cos;
      const c2x = x0 * cos + y1 * sin;
      const c2y = -x0 * sin + y1 * cos;
      const c3x = x1 * cos + y1 * sin;
      const c3y = -x1 * sin + y1 * cos;

      if (c0x < rMinX) rMinX = c0x;
      if (c1x < rMinX) rMinX = c1x;
      if (c2x < rMinX) rMinX = c2x;
      if (c3x < rMinX) rMinX = c3x;

      if (c0x > rMaxX) rMaxX = c0x;
      if (c1x > rMaxX) rMaxX = c1x;
      if (c2x > rMaxX) rMaxX = c2x;
      if (c3x > rMaxX) rMaxX = c3x;

      if (c0y < rMinY) rMinY = c0y;
      if (c1y < rMinY) rMinY = c1y;
      if (c2y < rMinY) rMinY = c2y;
      if (c3y < rMinY) rMinY = c3y;

      if (c0y > rMaxY) rMaxY = c0y;
      if (c1y > rMaxY) rMaxY = c1y;
      if (c2y > rMaxY) rMaxY = c2y;
      if (c3y > rMaxY) rMaxY = c3y;
    }
  }

  if (!Number.isFinite(rMinX)) {
    return { w: 1, h: 1, cells: new Uint8Array(1), minX: 0, minY: 0, cell };
  }

  const invCell = 1 / cell;
  const tw = Math.max(1, Math.ceil((rMaxX - rMinX) * invCell));
  const th = Math.max(1, Math.ceil((rMaxY - rMinY) * invCell));
  const cells = new Uint8Array(tw * th);

  for (let j = 0; j < th; j++) {
    const qy = rMinY + (j + 0.5) * cell;
    const dRow = j * tw;
    const qySin = qy * sin;
    const qyCos = qy * cos;
    for (let i = 0; i < tw; i++) {
      const qx = rMinX + (i + 0.5) * cell;
      const px = qx * cos - qySin;
      const py = qx * sin + qyCos;
      const si = Math.floor(px * invCell);
      const sj = Math.floor(py * invCell);
      if (si >= 0 && si < bw && sj >= 0 && sj < bh && base.cells[sj * bw + si]) {
        cells[dRow + i] = 1;
      }
    }
  }

  return cropTightGrid({ w: tw, h: th, cells, minX: 0, minY: 0, cell });
}

function cropTightGrid(g: ModelGrid): ModelGrid {
  let x0 = g.w;
  let y0 = g.h;
  let x1 = -1;
  let y1 = -1;
  for (let j = 0; j < g.h; j++) {
    const row = j * g.w;
    for (let i = 0; i < g.w; i++) {
      if (g.cells[row + i]) {
        if (i < x0) x0 = i;
        if (i > x1) x1 = i;
        if (j < y0) y0 = j;
        if (j > y1) y1 = j;
      }
    }
  }
  if (x1 < x0) {
    return { w: 1, h: 1, cells: new Uint8Array(1), minX: 0, minY: 0, cell: g.cell };
  }
  if (x0 === 0 && y0 === 0 && x1 === g.w - 1 && y1 === g.h - 1) {
    return g;
  }
  const nw = x1 - x0 + 1;
  const nh = y1 - y0 + 1;
  const cells = new Uint8Array(nw * nh);
  for (let j = 0; j < nh; j++) {
    const sRow = (y0 + j) * g.w + x0;
    const dRow = j * nw;
    for (let i = 0; i < nw; i++) {
      cells[dRow + i] = g.cells[sRow + i];
    }
  }
  return { w: nw, h: nh, cells, minX: 0, minY: 0, cell: g.cell };
}

function compileMask(grid: ModelGrid, angle: number): PreparedMask {
  const { w, h, cells, cell } = grid;
  const mw = (w + 31) >>> 5;
  const rawEntries: Array<[number, number, number]> = [];
  const occPts: Array<[number, number]> = [];
  const borderPts: Array<[number, number]> = [];
  let areaCells = 0;
  let solidSumX = 0;
  let solidSumY = 0;

  // Limites ocupados por linha e coluna para detectar células da cavidade interna ("U")
  const rowMinX = new Int32Array(h).fill(w);
  const rowMaxX = new Int32Array(h).fill(-1);
  const colMinY = new Int32Array(w).fill(h);
  const colMaxY = new Int32Array(w).fill(-1);

  for (let j = 0; j < h; j++) {
    const row = j * w;
    for (let bw = 0; bw < mw; bw++) {
      let bits = 0;
      const xStart = bw << 5;
      const xEnd = Math.min(w, xStart + 32);
      for (let x = xStart; x < xEnd; x++) {
        if (cells[row + x]) {
          bits |= 1 << (x - xStart);
          areaCells++;
          solidSumX += x;
          solidSumY += j;
          if (x < rowMinX[j]) rowMinX[j] = x;
          if (x > rowMaxX[j]) rowMaxX[j] = x;
          if (j < colMinY[x]) colMinY[x] = j;
          if (j > colMaxY[x]) colMaxY[x] = j;

          const isBorder =
            x === 0 ||
            j === 0 ||
            x === w - 1 ||
            j === h - 1 ||
            !cells[row + x - 1] ||
            !cells[row + x + 1] ||
            !cells[row - w + x] ||
            !cells[row + w + x];
          if (isBorder) borderPts.push([x, j]);
          else if ((x & 3) === 0 && (j & 3) === 0) occPts.push([x, j]);
        }
      }
      if (bits !== 0) {
        rawEntries.push([j, bw, bits >>> 0]);
      }
    }
  }

  // Coleta pontos internos da cavidade côncava (vazios ladeados por sólido em X ou Y)
  const cavCandidates: Array<[number, number]> = [];
  let cavSumX = 0;
  let cavSumY = 0;
  const cavStep = Math.max(1, Math.round(2 / cell));
  for (let j = 0; j < h; j += cavStep) {
    const r0 = rowMinX[j];
    const r1 = rowMaxX[j];
    const row = j * w;
    for (let i = 0; i < w; i += cavStep) {
      if (cells[row + i]) continue;
      const inH = i > r0 && i < r1;
      const inV = j > colMinY[i] && j < colMaxY[i];
      if (inH || inV) {
        cavCandidates.push([i, j]);
        cavSumX += i;
        cavSumY += j;
      }
    }
  }

  let openDirX = 0;
  let openDirY = 0;
  if (areaCells > 0 && cavCandidates.length >= 4) {
    const scx = solidSumX / areaCells;
    const scy = solidSumY / areaCells;
    const ccx = cavSumX / cavCandidates.length;
    const ccy = cavSumY / cavCandidates.length;
    const dx = ccx - scx;
    const dy = ccy - scy;
    const len = Math.hypot(dx, dy);
    if (len > 1.0) {
      openDirX = dx / len;
      openDirY = dy / len;
    }
  }

  const targetCav = 18;
  const cavPickStep = Math.max(1, Math.floor(cavCandidates.length / targetCav));
  const cavFlat: number[] = [];
  for (let i = 0; i < cavCandidates.length; i += cavPickStep) {
    cavFlat.push(cavCandidates[i][0], cavCandidates[i][1]);
  }

  const ordered: Array<[number, number, number]> = [];
  const used = new Uint8Array(rawEntries.length);
  for (const st of [16, 8, 4, 2, 1]) {
    for (let i = Math.floor(st / 2); i < rawEntries.length; i += st) {
      if (!used[i]) {
        used[i] = 1;
        ordered.push(rawEntries[i]);
      }
    }
  }
  for (let i = 0; i < rawEntries.length; i++) {
    if (!used[i]) ordered.push(rawEntries[i]);
  }

  const entries = new Int32Array(ordered.length * 3);
  for (let i = 0; i < ordered.length; i++) {
    entries[i * 3] = ordered[i][0];
    entries[i * 3 + 1] = ordered[i][1];
    entries[i * 3 + 2] = ordered[i][2];
  }

  const srcPts =
    borderPts.length >= 3
      ? borderPts
      : occPts.length > 0
      ? occPts
      : ([[0, 0]] as [number, number][]);
  const p0 = srcPts[0];
  const p1 = srcPts[Math.floor(srcPts.length / 2)];
  const p2 = srcPts[srcPts.length - 1];
  const probes = new Int32Array([p0[0], p0[1], p1[0], p1[1], p2[0], p2[1]]);

  const targetContour = 32;
  const cStep = Math.max(1, Math.floor(borderPts.length / targetContour));
  const sampled: number[] = [];
  for (let i = 0; i < borderPts.length; i += cStep) {
    sampled.push(borderPts[i][0], borderPts[i][1]);
  }

  return {
    angle,
    w,
    h,
    cells,
    cell,
    areaCells,
    entries,
    probes,
    contour: new Int32Array(sampled),
    cavityPts: new Int32Array(cavFlat),
    openDirX,
    openDirY,
    concavityRatio: w * h > 0 ? Math.max(0, 1 - areaCells / (w * h)) : 0,
  };
}

/* ============================================================================
 * 3. Tabuleiro da Chapa (Bitboard Proibido + Campo Halo + Cavidades)
 * ============================================================================ */

class PlateBoard {
  readonly pw: number;
  readonly ph: number;
  readonly cell: number;
  readonly wordsPerRow: number;
  readonly gapCells: number;
  readonly forbiddenSq: number;
  readonly haloOuterSq: number;
  readonly occ: Uint8Array;
  readonly forbiddenBits: Uint32Array;
  readonly staticForbiddenBits: Uint32Array | null;
  readonly hasStaticForbidden: boolean;
  readonly halo: Float32Array;
  readonly wallBonus: Float32Array;
  hasAny = false;
  minX = Infinity;
  minY = Infinity;
  maxX = -1;
  maxY = -1;

  constructor(
    pw: number,
    ph: number,
    cell: number,
    gapMm: number,
    staticForbiddenBits: Uint32Array | null = null,
    hasStaticForbidden = false
  ) {
    this.pw = pw;
    this.ph = ph;
    this.cell = cell;
    this.wordsPerRow = (pw + 31) >>> 5;
    const effGap = Math.max(1.0, gapMm);
    this.gapCells = effGap / cell;
    this.forbiddenSq = this.gapCells * this.gapCells - 1e-6;
    const haloRadius = this.gapCells + 6.0 / cell;
    this.haloOuterSq = haloRadius * haloRadius;
    this.occ = new Uint8Array(pw * ph);
    this.forbiddenBits = new Uint32Array(ph * this.wordsPerRow);
    this.staticForbiddenBits = hasStaticForbidden ? staticForbiddenBits : null;
    this.hasStaticForbidden = Boolean(hasStaticForbidden && staticForbiddenBits);
    if (this.staticForbiddenBits) {
      this.forbiddenBits.set(this.staticForbiddenBits);
    }
    this.halo = new Float32Array(pw * ph);
    this.wallBonus = new Float32Array(pw * ph);

    for (let y = 0; y < ph; y++) {
      const dy = Math.min(y, ph - 1 - y) * cell;
      const row = y * pw;
      for (let x = 0; x < pw; x++) {
        const dx = Math.min(x, pw - 1 - x) * cell;
        const dWall = dx < dy ? dx : dy;
        if (dWall <= 4.0) {
          this.wallBonus[row + x] = 4.0 / (1.0 + dWall);
        }
      }
    }
  }

  reset(): void {
    this.occ.fill(0);
    if (this.staticForbiddenBits) {
      this.forbiddenBits.set(this.staticForbiddenBits);
    } else {
      this.forbiddenBits.fill(0);
    }
    this.halo.fill(0);
    this.hasAny = false;
    this.minX = Infinity;
    this.minY = Infinity;
    this.maxX = -1;
    this.maxY = -1;
  }

  stampPiece(mask: PreparedMask, cx: number, cy: number): void {
    const { w, h, cells } = mask;
    const pw = this.pw;
    const ph = this.ph;
    for (let j = 0; j < h; j++) {
      const py = cy + j;
      if (py < 0 || py >= ph) continue;
      const sRow = j * w;
      const dRow = py * pw;
      for (let i = 0; i < w; i++) {
        if (!cells[sRow + i]) continue;
        const px = cx + i;
        if (px < 0 || px >= pw) continue;
        this.occ[dRow + px] = 1;
        if (px < this.minX) this.minX = px;
        if (px > this.maxX) this.maxX = px;
        if (py < this.minY) this.minY = py;
        if (py > this.maxY) this.maxY = py;
      }
    }
    this.hasAny = true;
  }

  rebuildFields(): void {
    if (this.staticForbiddenBits) {
      this.forbiddenBits.set(this.staticForbiddenBits);
    } else {
      this.forbiddenBits.fill(0);
    }
    if (!this.hasAny) {
      this.halo.fill(0);
      return;
    }

    const distSq = computeEuclideanDistanceSq(this.occ, this.pw, this.ph);
    const pw = this.pw;
    const ph = this.ph;
    const wpr = this.wordsPerRow;
    const fSq = this.forbiddenSq;
    const hSq = this.haloOuterSq;
    const gapC = this.gapCells;
    const cell = this.cell;
    const fBits = this.forbiddenBits;
    const halo = this.halo;

    for (let y = 0; y < ph; y++) {
      const row = y * pw;
      const bitRow = y * wpr;
      for (let x = 0; x < pw; x++) {
        const d2 = distSq[row + x];
        if (d2 < fSq) {
          fBits[bitRow + (x >>> 5)] |= 1 << (x & 31);
          halo[row + x] = 0;
        } else if (d2 <= hSq) {
          const excessMm = (Math.sqrt(d2) - gapC) * cell;
          halo[row + x] = 10.0 / (1.0 + Math.max(0, excessMm));
        } else {
          halo[row + x] = 0;
        }
      }
    }
  }

  private fitsAgainstBits(
    fBits: Uint32Array,
    mask: PreparedMask,
    cx: number,
    cy: number
  ): boolean {
    const wpr = this.wordsPerRow;
    const probes = mask.probes;

    const px0 = cx + probes[0];
    const py0 = cy + probes[1];
    if ((fBits[py0 * wpr + (px0 >>> 5)] >>> (px0 & 31)) & 1) return false;

    const px1 = cx + probes[2];
    const py1 = cy + probes[3];
    if ((fBits[py1 * wpr + (px1 >>> 5)] >>> (px1 & 31)) & 1) return false;

    const px2 = cx + probes[4];
    const py2 = cy + probes[5];
    if ((fBits[py2 * wpr + (px2 >>> 5)] >>> (px2 & 31)) & 1) return false;

    const entries = mask.entries;
    const len = entries.length;
    const baseWord = cx >>> 5;
    const shift = cx & 31;

    if (shift === 0) {
      for (let k = 0; k < len; k += 3) {
        const row = cy + entries[k];
        const bw = baseWord + entries[k + 1];
        const bits = entries[k + 2];
        if ((fBits[row * wpr + bw] & bits) !== 0) return false;
      }
    } else {
      const invShift = 32 - shift;
      for (let k = 0; k < len; k += 3) {
        const row = cy + entries[k];
        const bw = baseWord + entries[k + 1];
        const bits = entries[k + 2] >>> 0;
        const idx = row * wpr + bw;
        if ((fBits[idx] & (bits << shift)) !== 0) return false;
        const hi = bits >>> invShift;
        if (hi !== 0 && (fBits[idx + 1] & hi) !== 0) return false;
      }
    }
    return true;
  }

  fitsAt(mask: PreparedMask, cx: number, cy: number): boolean {
    if (cx < 0 || cy < 0 || cx + mask.w > this.pw || cy + mask.h > this.ph) {
      return false;
    }
    if (!this.hasAny && !this.hasStaticForbidden) return true;
    return this.fitsAgainstBits(this.forbiddenBits, mask, cx, cy);
  }

  fitsStaticOnly(mask: PreparedMask, cx: number, cy: number): boolean {
    if (cx < 0 || cy < 0 || cx + mask.w > this.pw || cy + mask.h > this.ph) {
      return false;
    }
    if (!this.staticForbiddenBits) return true;
    return this.fitsAgainstBits(this.staticForbiddenBits, mask, cx, cy);
  }

  /**
   * Mede qualidade de quebra-cabeça em (cx, cy):
   * - haloAvg: quanto o contorno abraça peças vizinhas
   * - wallAvg: quanto a peça aproveita as bordas da chapa
   * - interlockRatio: fração da cavidade em "U" desta peça JÁ preenchida por um ramo vizinho!
   * - wallTrapPenalty: penaliza se a boca aberta do "U" ficar apontada contra uma parede morta!
   */
  evalJigsawFit(
    mask: PreparedMask,
    cx: number,
    cy: number
  ): { haloAvg: number; wallAvg: number; interlockRatio: number; wallTrapPenalty: number } {
    const pw = this.pw;
    const ph = this.ph;
    const cell = this.cell;
    const contour = mask.contour;
    const n = contour.length;
    let hSum = 0;
    let wSum = 0;
    if (n > 0) {
      const halo = this.halo;
      const wb = this.wallBonus;
      for (let k = 0; k < n; k += 2) {
        const idx = (cy + contour[k + 1]) * pw + (cx + contour[k]);
        hSum += halo[idx];
        wSum += wb[idx];
      }
      const pts = n >>> 1;
      hSum /= pts;
      wSum /= pts;
    }

    // Mede entrelaçamento real: pontos da cavidade "U" desta peça preenchidos por peças já colocadas
    let interlockRatio = 0;
    const cav = mask.cavityPts;
    if (cav.length > 0 && this.hasAny) {
      let hits = 0;
      const occ = this.occ;
      for (let k = 0; k < cav.length; k += 2) {
        if (occ[(cy + cav[k + 1]) * pw + (cx + cav[k])]) hits++;
      }
      interlockRatio = hits / (cav.length >>> 1);
    }

    // Penalidade anti-cavidade-presa: se a peça é côncava e encosta numa borda com a
    // boca do "U" virada para fora da mesa, aquele vão vira espaço morto!
    let wallTrapPenalty = 0;
    if (mask.concavityRatio > 0.25 && (mask.openDirX !== 0 || mask.openDirY !== 0)) {
      const nearMm = 8.0;
      const dLeft = cx * cell;
      const dRight = (pw - (cx + mask.w)) * cell;
      const dTop = cy * cell;
      const dBot = (ph - (cy + mask.h)) * cell;
      if (dLeft < nearMm && mask.openDirX < -0.35) wallTrapPenalty += -mask.openDirX * (1 - dLeft / nearMm);
      if (dRight < nearMm && mask.openDirX > 0.35) wallTrapPenalty += mask.openDirX * (1 - dRight / nearMm);
      if (dTop < nearMm && mask.openDirY < -0.35) wallTrapPenalty += -mask.openDirY * (1 - dTop / nearMm);
      if (dBot < nearMm && mask.openDirY > 0.35) wallTrapPenalty += mask.openDirY * (1 - dBot / nearMm);
    }

    return { haloAvg: hSum, wallAvg: wSum, interlockRatio, wallTrapPenalty };
  }
}

/* ============================================================================
 * 4. Descoberta de Pares Entrelaçados ("Super-Peça Quebra-Cabeça" Yin-Yang)
 * ============================================================================ */

interface PreparedPiece {
  id: string;
  shapeSig: string;
  item: JigsawItem;
  base: ModelGrid;
  areaCells: number;
  concavity: number;
  diameter: number;
  maskCache: Map<number, PreparedMask>;
}

interface InternalPlacement {
  piece: PreparedPiece;
  mask: PreparedMask;
  cx: number;
  cy: number;
  angle: number;
  locked: boolean;
  exactX?: number;
  exactY?: number;
}

interface InternalSolution {
  placements: InternalPlacement[];
  unplaced: PreparedPiece[];
  areaCells: number;
  bboxArea: number;
  strategy: string;
}

interface InterlockPairSpec {
  /** Ângulo de A dentro do tile (0°) e ângulo relativo de B (ex.: 140°) */
  angleA: number;
  angleB: number;
  /** Deslocamento em células (na resolução `cell`) da origem de A e B dentro do tile recortado */
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** Grade combinada do par (já em recorte justo) */
  combinedGrid: ModelGrid;
  bboxAreaMm2: number;
}

function getOrBuildMask(piece: PreparedPiece, angleDeg: number): PreparedMask {
  const a = normalizeAngle(angleDeg);
  let m = piece.maskCache.get(a);
  if (!m) {
    const rot = rotateGridTight(piece.base, a);
    m = compileMask(rot, a);
    piece.maskCache.set(a, m);
  }
  return m;
}

/**
 * Descobre o melhor encaixe Yin-Yang entre duas peças A e B (ex.: arcada B a 180°
 * ou 140° aninhada profundamente dentro do vão em "U" de A) e gira o par inteiro
 * para sua Caixa Orientada Mínima (OBB) — ex.: {20°, 200°} com 70×57 mm em vez
 * de {0°, 180°} com 74×62 mm!
 */
function findBestInterlockPair(
  pieceA: PreparedPiece,
  pieceB: PreparedPiece,
  gapMm: number,
  cell: number,
  angleMode: JigsawAngleMode,
  targetStripHeightMm?: number
): InterlockPairSpec | null {
  const maskA0 = getOrBuildMask(pieceA, 0);
  const pad = Math.max(maskBMaxDim(pieceB), maskA0.w, maskA0.h) + Math.ceil((gapMm + 4) / cell);
  const boardW = maskA0.w + pad * 2;
  const boardH = maskA0.h + pad * 2;
  const ox = pad;
  const oy = pad;

  const mini = new PlateBoard(boardW, boardH, cell, gapMm);
  mini.stampPiece(maskA0, ox, oy);
  mini.rebuildFields();

  // Testa ângulos relativos-chave para encaixe profundo (Yin-Yang 180°, 140°/220°, 150°/210°, etc.)
  const relAngles =
    angleMode === "free"
      ? [180, 140, 220, 150, 210, 160, 200, 130, 230, 120, 240, 90, 270, 0]
      : [180, 90, 270, 0];

  const stride = cell <= 0.55 ? 2 : 1;
  const acx0 = ox + maskA0.w * 0.5;
  const acy0 = oy + maskA0.h * 0.5;

  // Passo 1: para cada ângulo relativo, encontra o deslocamento de MAIOR entrelaçamento
  // (menor distância centro-a-centro + menor área de caixa). Guarda os top-3 candidatos.
  interface RawPair {
    relAng: number;
    cx: number;
    cy: number;
    maskB: PreparedMask;
    tightScore: number;
  }
  const topRaw: RawPair[] = [];

  for (const relAng of relAngles) {
    const mB = getOrBuildMask(pieceB, relAng);
    const x0 = Math.max(0, ox - mB.w - Math.ceil(gapMm / cell));
    const x1 = Math.min(boardW - mB.w, ox + maskA0.w + Math.ceil(gapMm / cell));
    const y0 = Math.max(0, oy - mB.h - Math.ceil(gapMm / cell));
    const y1 = Math.min(boardH - mB.h, oy + maskA0.h + Math.ceil(gapMm / cell));

    let localBest = Infinity;
    let lCx = 0;
    let lCy = 0;

    for (let cy = y0; cy <= y1; cy += stride) {
      for (let cx = x0; cx <= x1; cx += stride) {
        if (!mini.fitsAt(mB, cx, cy)) continue;
        const dc = Math.hypot(cx + mB.w * 0.5 - acx0, cy + mB.h * 0.5 - acy0) * cell;
        const bw = (Math.max(ox + maskA0.w, cx + mB.w) - Math.min(ox, cx)) * cell;
        const bh = (Math.max(oy + maskA0.h, cy + mB.h) - Math.min(oy, cy)) * cell;
        const sc = dc * 95 + bw * bh * 0.35;
        if (sc < localBest) {
          localBest = sc;
          lCx = cx;
          lCy = cy;
        }
      }
    }

    if (localBest < Infinity) {
      topRaw.push({ relAng, cx: lCx, cy: lCy, maskB: mB, tightScore: localBest });
    }
  }

  if (topRaw.length === 0) return null;
  topRaw.sort((a, b) => a.tightScore - b.tightScore);
  const candidates = topRaw.slice(0, angleMode === "free" ? 4 : 2);

  // Passo 2: para cada candidato top, descobre a melhor rotação global (OBB) do par
  // projetando apenas os pontos de borda (~0.02 ms em vez de rotacionar a grade 56 vezes!).
  let bestGlobalScore = Infinity;
  let bestSpec: InterlockPairSpec | null = null;

  const obbAngles =
    angleMode === "free"
      ? [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170]
      : [0];

  for (const cand of candidates.slice(0, angleMode === "free" ? 3 : 2)) {
    // Coleta pontos de contorno de A e B no espaço relativo do candidato
    const ptsX: number[] = [];
    const ptsY: number[] = [];
    for (let k = 0; k < maskA0.contour.length; k += 2) {
      ptsX.push((ox + maskA0.contour[k]) * cell);
      ptsY.push((oy + maskA0.contour[k + 1]) * cell);
    }
    for (let k = 0; k < cand.maskB.contour.length; k += 2) {
      ptsX.push((cand.cx + cand.maskB.contour[k]) * cell);
      ptsY.push((cand.cy + cand.maskB.contour[k + 1]) * cell);
    }

    let bestObbAng = 0;
    let bestObbScore = Infinity;
    for (const oa of obbAngles) {
      const rad = (oa * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      let rMinX = Infinity, rMaxX = -Infinity, rMinY = Infinity, rMaxY = -Infinity;
      for (let i = 0; i < ptsX.length; i++) {
        const rx = ptsX[i] * c + ptsY[i] * s;
        const ry = -ptsX[i] * s + ptsY[i] * c;
        if (rx < rMinX) rMinX = rx;
        if (rx > rMaxX) rMaxX = rx;
        if (ry < rMinY) rMinY = ry;
        if (ry > rMaxY) rMaxY = ry;
      }
      const rw = rMaxX - rMinX + cell;
      const rh = rMaxY - rMinY + cell;
      const shortSide = Math.min(rw, rh);
      let stripPen = 0;
      if (targetStripHeightMm && shortSide > targetStripHeightMm) {
        stripPen = (shortSide - targetStripHeightMm) * 950;
      }
      const sc = rw * rh + stripPen;
      if (sc < bestObbScore) {
        bestObbScore = sc;
        bestObbAng = oa;
      }
    }

    // Passo 3: reconstrói o par diretamente nos ângulos finais (angleA = bestObbAng, angleB = bestObbAng + relAng)
    // com refino exato passo 1 (0,5 mm) garantindo 100% zero-colisão e recorte exato!
    const finalAngA = normalizeAngle(bestObbAng);
    const finalAngB = normalizeAngle(bestObbAng + cand.relAng);
    const mA = getOrBuildMask(pieceA, finalAngA);
    const mB = getOrBuildMask(pieceB, finalAngB);

    const bPad = Math.max(mA.w, mA.h, mB.w, mB.h) + Math.ceil((gapMm + 4) / cell);
    const bW = mA.w + bPad * 2;
    const bH = mA.h + bPad * 2;
    const boxOx = bPad;
    const boxOy = bPad;
    const finalMini = new PlateBoard(bW, bH, cell, gapMm);
    finalMini.stampPiece(mA, boxOx, boxOy);
    finalMini.rebuildFields();

    // Estima o centro relativo girado para buscar localmente com passo 1 (ultra rápido e exato!)
    const relDx = cand.cx + cand.maskB.w * 0.5 - acx0;
    const relDy = cand.cy + cand.maskB.h * 0.5 - acy0;
    const rotRel = rotPt(relDx, relDy, finalAngA);
    const estBx = Math.round(boxOx + mA.w * 0.5 + rotRel.x - mB.w * 0.5);
    const estBy = Math.round(boxOy + mA.h * 0.5 + rotRel.y - mB.h * 0.5);

    const searchRad = Math.max(6, Math.round(6 / cell));
    const rx0 = Math.max(0, estBx - searchRad);
    const rx1 = Math.min(bW - mB.w, estBx + searchRad);
    const ry0 = Math.max(0, estBy - searchRad);
    const ry1 = Math.min(bH - mB.h, estBy + searchRad);

    let snapScore = Infinity;
    let snapBx = estBx;
    let snapBy = estBy;
    for (let cy = ry0; cy <= ry1; cy++) {
      for (let cx = rx0; cx <= rx1; cx++) {
        if (!finalMini.fitsAt(mB, cx, cy)) continue;
        const bw = (Math.max(boxOx + mA.w, cx + mB.w) - Math.min(boxOx, cx)) * cell;
        const bh = (Math.max(boxOy + mA.h, cy + mB.h) - Math.min(boxOy, cy)) * cell;
        const shortSide = Math.min(bw, bh);
        let stripPen = 0;
        if (targetStripHeightMm && shortSide > targetStripHeightMm) {
          stripPen = (shortSide - targetStripHeightMm) * 950;
        }
        const sc = bw * bh + stripPen;
        if (sc < snapScore) {
          snapScore = sc;
          snapBx = cx;
          snapBy = cy;
        }
      }
    }

    if (snapScore < bestGlobalScore) {
      bestGlobalScore = snapScore;
      const minX = Math.min(boxOx, snapBx);
      const minY = Math.min(boxOy, snapBy);
      const maxX = Math.max(boxOx + mA.w, snapBx + mB.w);
      const maxY = Math.max(boxOy + mA.h, snapBy + mB.h);
      const tw = maxX - minX;
      const th = maxY - minY;
      const ax = boxOx - minX;
      const ay = boxOy - minY;
      const bx = snapBx - minX;
      const by = snapBy - minY;
      const combined = new Uint8Array(tw * th);
      for (let j = 0; j < mA.h; j++) {
        for (let i = 0; i < mA.w; i++) {
          if (mA.cells[j * mA.w + i]) combined[(ay + j) * tw + (ax + i)] = 1;
        }
      }
      for (let j = 0; j < mB.h; j++) {
        for (let i = 0; i < mB.w; i++) {
          if (mB.cells[j * mB.w + i]) combined[(by + j) * tw + (bx + i)] = 1;
        }
      }
      bestSpec = {
        angleA: finalAngA,
        angleB: finalAngB,
        ax,
        ay,
        bx,
        by,
        combinedGrid: { w: tw, h: th, cells: combined, minX: 0, minY: 0, cell },
        bboxAreaMm2: tw * th * cell * cell,
      };
    }
  }

  return bestSpec;
}

function maskBMaxDim(piece: PreparedPiece): number {
  return Math.ceil(Math.hypot(piece.base.w, piece.base.h));
}

/**
 * Desempacota um Par Quebra-Cabeça posicionado no tabuleiro em ângulo ortogonal
 * (0°/90°/180°/270°) de volta em 2 `InternalPlacement`s exatos e verificados!
 */
function unpackPairAt(
  pair: InterlockPairSpec,
  pieceA: PreparedPiece,
  pieceB: PreparedPiece,
  tileX: number,
  tileY: number,
  tileAngle: 0 | 90 | 180 | 270
): [InternalPlacement, InternalPlacement] {
  const tw = pair.combinedGrid.w;
  const th = pair.combinedGrid.h;

  const mapBox = (
    lx: number,
    ly: number,
    lw: number,
    lh: number
  ): { cx: number; cy: number } => {
    if (tileAngle === 0) return { cx: tileX + lx, cy: tileY + ly };
    if (tileAngle === 90) return { cx: tileX + ly, cy: tileY + (tw - lx - lw) };
    if (tileAngle === 180) return { cx: tileX + (tw - lx - lw), cy: tileY + (th - ly - lh) };
    // 270
    return { cx: tileX + (th - ly - lh), cy: tileY + lx };
  };

  const mA0 = getOrBuildMask(pieceA, pair.angleA);
  const mB0 = getOrBuildMask(pieceB, pair.angleB);
  const posA = mapBox(pair.ax, pair.ay, mA0.w, mA0.h);
  const posB = mapBox(pair.bx, pair.by, mB0.w, mB0.h);

  const angA = normalizeAngle(pair.angleA + tileAngle);
  const angB = normalizeAngle(pair.angleB + tileAngle);
  const maskA = getOrBuildMask(pieceA, angA);
  const maskB = getOrBuildMask(pieceB, angB);

  return [
    { piece: pieceA, mask: maskA, cx: posA.cx, cy: posA.cy, angle: angA, locked: false },
    { piece: pieceB, mask: maskB, cx: posB.cx, cy: posB.cy, angle: angB, locked: false },
  ];
}

/* ============================================================================
 * 5. Políticas de Encaixe + Busca Rápida em 0,5 mm Exato
 * ============================================================================ */

type PlacementPolicy =
  | "left-slide"
  | "top-slide"
  | "jigsaw-cavity"
  | "wall-anchor"
  | "center-radial";

function mulberry32(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleDet<T>(arr: T[], seed: number): T[] {
  const out = [...arr];
  const rnd = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function buildAngleList(stepDeg: number): number[] {
  const out: number[] = [];
  for (let a = 0; a < 360; a += stepDeg) out.push(a);
  return out;
}

const ORTHOGONAL_ANGLES = [0, 90, 180, 270];
const ANGLES_18 = buildAngleList(20); // 18 ângulos (0, 20, ..., 340)
const ANGLES_24 = buildAngleList(15); // 24 ângulos (0, 15, ..., 345)
const ANGLES_36 = buildAngleList(10); // 36 ângulos (0, 10, ..., 350)
const ANGLES_72 = buildAngleList(5); // 72 ângulos (0, 5, ..., 355)

function findBestPlacement(
  board: PlateBoard,
  piece: PreparedPiece,
  angles: number[],
  policy: PlacementPolicy,
  placedIndex: number,
  stride: number,
  localFineRefine: boolean,
  isFreeAngles: boolean
): { cx: number; cy: number; mask: PreparedMask; score: number } | null {
  const pw = board.pw;
  const ph = board.ph;
  const cell = board.cell;
  let bestScore = Infinity;
  let bestCx = 0;
  let bestCy = 0;
  let bestMask: PreparedMask | null = null;

  const evalPos = (mask: PreparedMask, cx: number, cy: number): number => {
    const fit = board.evalJigsawFit(mask, cx, cy);
    const trap = fit.wallTrapPenalty * 320;
    const interlock = fit.interlockRatio * 480;

    if (policy === "left-slide") {
      return (
        cx * cell * 22 +
        (cx + mask.w) * cell * 8 -
        interlock -
        fit.haloAvg * 28 -
        fit.wallAvg * 14 +
        trap +
        cy * cell * 0.25
      );
    }
    if (policy === "top-slide") {
      return (
        cy * cell * 22 +
        (cy + mask.h) * cell * 8 -
        interlock -
        fit.haloAvg * 28 -
        fit.wallAvg * 14 +
        trap +
        cx * cell * 0.25
      );
    }

    const x1 = cx + mask.w - 1;
    const y1 = cy + mask.h - 1;
    const nMinX = board.hasAny ? Math.min(board.minX, cx) : cx;
    const nMaxX = board.hasAny ? Math.max(board.maxX, x1) : x1;
    const nMinY = board.hasAny ? Math.min(board.minY, cy) : cy;
    const nMaxY = board.hasAny ? Math.max(board.maxY, y1) : y1;
    const bwMm = (nMaxX - nMinX + 1) * cell;
    const bhMm = (nMaxY - nMinY + 1) * cell;
    const oldArea = board.hasAny
      ? (board.maxX - board.minX + 1) * (board.maxY - board.minY + 1) * cell * cell
      : 0;
    const addedArea = bwMm * bhMm - oldArea;

    if (policy === "jigsaw-cavity") {
      return (
        addedArea * 0.35 +
        (bwMm + bhMm) * 6 -
        interlock * 1.4 -
        fit.haloAvg * 220 -
        fit.wallAvg * 50 +
        trap * 1.5
      );
    }
    if (policy === "wall-anchor") {
      if (placedIndex < 3) {
        const dLeft = cx * cell;
        const dRight = (pw - 1 - x1) * cell;
        const dTop = cy * cell;
        const dBot = (ph - 1 - y1) * cell;
        if (placedIndex === 0) return dLeft * 40 + dTop * 10 - fit.wallAvg * 70 + trap * 2.5;
        if (placedIndex === 1) return dRight * 40 + dTop * 12 - fit.wallAvg * 70 - interlock + trap * 2.5;
        return Math.min(dLeft, dRight, dTop, dBot) * 35 + dBot * 10 - fit.wallAvg * 60 - interlock + trap * 2.0;
      }
      return addedArea * 0.35 + (bwMm + bhMm) * 5 - interlock * 1.5 - fit.haloAvg * 240 + trap;
    }
    // center-radial
    const pcx = (cx + mask.w * 0.5) * cell;
    const pcy = (cy + mask.h * 0.5) * cell;
    const dCenter = Math.hypot(pcx - pw * 0.5 * cell, pcy - ph * 0.5 * cell);
    return dCenter * 20 + addedArea * 0.2 - interlock * 1.3 - fit.haloAvg * 190 + trap;
  };

  if (policy === "left-slide") {
    let minFoundX = pw;
    const slackCells = Math.max(4, Math.round(14 / cell));
    for (let ai = 0; ai < angles.length; ai++) {
      const mask = getOrBuildMask(piece, angles[ai]);
      const maxX = Math.min(pw - mask.w, minFoundX + slackCells);
      const maxY = ph - mask.h;
      if (maxX < 0 || maxY < 0) continue;

      for (let cx = 0; cx <= maxX; cx += stride) {
        if (cx > minFoundX + slackCells) break;
        let hit = false;
        for (let cy = 0; cy <= maxY; cy += stride) {
          if (!board.fitsAt(mask, cx, cy)) continue;
          hit = true;
          const sc = evalPos(mask, cx, cy);
          if (sc < bestScore) {
            bestScore = sc;
            bestCx = cx;
            bestCy = cy;
            bestMask = mask;
          }
        }
        if (maxY % stride !== 0 && board.fitsAt(mask, cx, maxY)) {
          hit = true;
          const sc = evalPos(mask, cx, maxY);
          if (sc < bestScore) {
            bestScore = sc;
            bestCx = cx;
            bestCy = maxY;
            bestMask = mask;
          }
        }
        if (hit && cx < minFoundX) minFoundX = cx;
      }
    }
  } else if (policy === "top-slide") {
    let minFoundY = ph;
    const slackCells = Math.max(4, Math.round(14 / cell));
    for (let ai = 0; ai < angles.length; ai++) {
      const mask = getOrBuildMask(piece, angles[ai]);
      const maxX = pw - mask.w;
      const maxY = Math.min(ph - mask.h, minFoundY + slackCells);
      if (maxX < 0 || maxY < 0) continue;

      for (let cy = 0; cy <= maxY; cy += stride) {
        if (cy > minFoundY + slackCells) break;
        let hit = false;
        for (let cx = 0; cx <= maxX; cx += stride) {
          if (!board.fitsAt(mask, cx, cy)) continue;
          hit = true;
          const sc = evalPos(mask, cx, cy);
          if (sc < bestScore) {
            bestScore = sc;
            bestCx = cx;
            bestCy = cy;
            bestMask = mask;
          }
        }
        if (maxX % stride !== 0 && board.fitsAt(mask, maxX, cy)) {
          hit = true;
          const sc = evalPos(mask, maxX, cy);
          if (sc < bestScore) {
            bestScore = sc;
            bestCx = maxX;
            bestCy = cy;
            bestMask = mask;
          }
        }
        if (hit && cy < minFoundY) minFoundY = cy;
      }
    }
  } else {
    for (let ai = 0; ai < angles.length; ai++) {
      const mask = getOrBuildMask(piece, angles[ai]);
      const maxX = pw - mask.w;
      const maxY = ph - mask.h;
      if (maxX < 0 || maxY < 0) continue;

      for (let cy = 0; cy <= maxY; cy += stride) {
        for (let cx = 0; cx <= maxX; cx += stride) {
          if (!board.fitsAt(mask, cx, cy)) continue;
          const sc = evalPos(mask, cx, cy);
          if (sc < bestScore) {
            bestScore = sc;
            bestCx = cx;
            bestCy = cy;
            bestMask = mask;
          }
        }
        if (maxX % stride !== 0 && board.fitsAt(mask, maxX, cy)) {
          const sc = evalPos(mask, maxX, cy);
          if (sc < bestScore) {
            bestScore = sc;
            bestCx = maxX;
            bestCy = cy;
            bestMask = mask;
          }
        }
      }
      if (maxY % stride !== 0) {
        for (let cx = 0; cx <= maxX; cx += stride) {
          if (!board.fitsAt(mask, cx, maxY)) continue;
          const sc = evalPos(mask, cx, maxY);
          if (sc < bestScore) {
            bestScore = sc;
            bestCx = cx;
            bestCy = maxY;
            bestMask = mask;
          }
        }
      }
    }
  }

  if (!bestMask) return null;

  // Refino local exato (step = 1 = 0,5 mm e ±5°) ao redor do vencedor
  if (localFineRefine && (stride > 1 || isFreeAngles)) {
    const refineAngs = isFreeAngles
      ? [bestMask.angle, normalizeAngle(bestMask.angle - 5), normalizeAngle(bestMask.angle + 5)]
      : [bestMask.angle];
    const rad = Math.max(2, stride);
    const baseX = bestCx;
    const baseY = bestCy;
    for (const ang of refineAngs) {
      const m = getOrBuildMask(piece, ang);
      const maxX = pw - m.w;
      const maxY = ph - m.h;
      if (maxX < 0 || maxY < 0) continue;
      const x0 = Math.max(0, baseX - rad);
      const x1 = Math.min(maxX, baseX + rad);
      const y0 = Math.max(0, baseY - rad);
      const y1 = Math.min(maxY, baseY + rad);
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          if (!board.fitsAt(m, cx, cy)) continue;
          const sc = evalPos(m, cx, cy);
          if (sc < bestScore) {
            bestScore = sc;
            bestCx = cx;
            bestCy = cy;
            bestMask = m;
          }
        }
      }
    }
  }

  return { cx: bestCx, cy: bestCy, mask: bestMask, score: bestScore };
}

/**
 * Estratégia Campeã "Pair-Interlock": agrupa arcadas em pares Yin-Yang entrelaçados
 * (ex.: 0° + 140° com 72×59,5 mm) e encaixa os pares em fileiras compactas na chapa,
 * depois libera todas as peças individuais para encaixar sobras e troquéis nos vãos!
 */
function runPairInterlockStrategy(
  board: PlateBoard,
  baseLocked: InternalPlacement[],
  freePieces: PreparedPiece[],
  gapMm: number,
  cell: number,
  angleMode: JigsawAngleMode,
  pairOrder: "similar" | "big-small",
  tilePolicy: "left-slide" | "top-slide",
  tileOrientMode: "horiz" | "vert" | "all",
  pairCache: Map<string, InterlockPairSpec | null>
): InternalSolution {
  const pw = board.pw;
  const ph = board.ph;
  const usableD = ph * cell;
  const usableW = pw * cell;
  // Quando alinhamos horizontalmente (fileiras em Y), a altura-alvo da faixa é metade de usableD;
  // verticalmente (colunas em X), metade de usableW.
  const targetStrip =
    tileOrientMode === "horiz"
      ? usableD * 0.5 - gapMm * 0.5
      : tileOrientMode === "vert"
      ? usableW * 0.5 - gapMm * 0.5
      : Math.min(usableD, usableW) * 0.5 - gapMm * 0.5;
  const stride = cell <= 0.55 ? 2 : 1;

  const pool = [...freePieces].sort(
    (a, b) => b.concavity - a.concavity || b.areaCells - a.areaCells || (a.id < b.id ? -1 : 1)
  );
  const maxConcavity = pool.length > 0 ? pool[0].concavity : 0;

  interface PairGroup {
    pieceA: PreparedPiece;
    pieceB: PreparedPiece;
    spec: InterlockPairSpec;
    tileMasks: Array<{ tileAngle: 0 | 90 | 180 | 270; mask: PreparedMask }>;
  }

  const pairs: PairGroup[] = [];
  const singles: PreparedPiece[] = [];
  const used = new Uint8Array(pool.length);

  for (let i = 0; i < pool.length; i++) {
    if (used[i]) continue;
    const pA = pool[i];

    // No modo "similar", deixa peças pequenas/convexas (ex.: troquéis) como avulsas
    // para preencherem os vãos finais sem bloquear o encadeamento entre arcadas!
    if (pairOrder === "similar" && maxConcavity > 0 && pA.concavity < maxConcavity * 0.15) {
      used[i] = 1;
      singles.push(pA);
      continue;
    }

    let partnerIdx = -1;
    if (pairOrder === "similar") {
      for (let j = i + 1; j < pool.length; j++) {
        if (!used[j] && (maxConcavity === 0 || pool[j].concavity >= maxConcavity * 0.15)) {
          partnerIdx = j;
          break;
        }
      }
    } else {
      for (let j = pool.length - 1; j > i; j--) {
        if (!used[j]) {
          partnerIdx = j;
          break;
        }
      }
    }

    if (partnerIdx < 0) {
      used[i] = 1;
      singles.push(pA);
      continue;
    }

    const pB = pool[partnerIdx];
    const cacheKey = `${pA.shapeSig}__${pB.shapeSig}__${angleMode}__${Math.round(targetStrip)}`;
    let spec = pairCache.get(cacheKey);
    if (spec === undefined) {
      spec = findBestInterlockPair(pA, pB, gapMm, cell, angleMode, targetStrip);
      pairCache.set(cacheKey, spec);
    }

    const singleAreaSum = pA.base.w * pA.base.h * cell * cell + pB.base.w * pB.base.h * cell * cell;
    if (spec && spec.bboxAreaMm2 < singleAreaSum * 0.96) {
      used[i] = 1;
      used[partnerIdx] = 1;
      // Orientações do tile conforme o modo: manter fileiras consistentes evita quebrar
      // a simetria 2×3 = 12 modelos (como ocorria ao misturar vertical com horizontal!)
      const naturalW = spec.combinedGrid.w;
      const naturalH = spec.combinedGrid.h;
      let tileAngles: Array<0 | 90 | 180 | 270>;
      if (tileOrientMode === "horiz") {
        // Prefere o lado mais curto no eixo Y (para caber 2 fileiras completas!)
        tileAngles = naturalH <= naturalW ? [0, 180] : [90, 270];
      } else if (tileOrientMode === "vert") {
        tileAngles = naturalW <= naturalH ? [0, 180] : [90, 270];
      } else {
        tileAngles = [0, 180, 90, 270];
      }
      const tileMasks = tileAngles.map((ta) => ({
        tileAngle: ta,
        mask: compileMask(rotateGridTight(spec!.combinedGrid, ta), ta),
      }));
      pairs.push({ pieceA: pA, pieceB: pB, spec, tileMasks });
    } else {
      used[i] = 1;
      singles.push(pA);
    }
  }

  const placements: InternalPlacement[] = [...baseLocked];
  const unplacedSingles: PreparedPiece[] = [];
  buildBoardFromPlacements(board, placements);

  // Coloca os Pares Quebra-Cabeça usando deslizamento compacto (respeitando 100% os contornos!)
  for (const pg of pairs) {
    let bestScore = Infinity;
    let bestTile: { cx: number; cy: number; tileAngle: 0 | 90 | 180 | 270; mask: PreparedMask } | null = null;
    const isLeft = tilePolicy === "left-slide";
    let minAxis = isLeft ? pw : ph;
    const slack = Math.max(4, Math.round(12 / cell));

    for (const tm of pg.tileMasks) {
      const m = tm.mask;
      const maxX = isLeft ? Math.min(pw - m.w, minAxis + slack) : pw - m.w;
      const maxY = isLeft ? ph - m.h : Math.min(ph - m.h, minAxis + slack);
      if (maxX < 0 || maxY < 0) continue;

      if (isLeft) {
        for (let cx = 0; cx <= maxX; cx += stride) {
          if (cx > minAxis + slack) break;
          let hit = false;
          for (let cy = 0; cy <= maxY; cy += stride) {
            if (!board.fitsAt(m, cx, cy)) continue;
            hit = true;
            const fit = board.evalJigsawFit(m, cx, cy);
            const sc = cx * cell * 24 + (cx + m.w) * cell * 10 - fit.haloAvg * 20 - fit.wallAvg * 12 + cy * cell * 0.25;
            if (sc < bestScore) {
              bestScore = sc;
              bestTile = { cx, cy, tileAngle: tm.tileAngle, mask: m };
            }
          }
          if (maxY % stride !== 0 && board.fitsAt(m, cx, maxY)) {
            hit = true;
            const fit = board.evalJigsawFit(m, cx, maxY);
            const sc = cx * cell * 24 + (cx + m.w) * cell * 10 - fit.haloAvg * 20 - fit.wallAvg * 12 + maxY * cell * 0.25;
            if (sc < bestScore) {
              bestScore = sc;
              bestTile = { cx, cy: maxY, tileAngle: tm.tileAngle, mask: m };
            }
          }
          if (hit && cx < minAxis) minAxis = cx;
        }
      } else {
        for (let cy = 0; cy <= maxY; cy += stride) {
          if (cy > minAxis + slack) break;
          let hit = false;
          for (let cx = 0; cx <= maxX; cx += stride) {
            if (!board.fitsAt(m, cx, cy)) continue;
            hit = true;
            const fit = board.evalJigsawFit(m, cx, cy);
            const sc = cy * cell * 24 + (cy + m.h) * cell * 10 - fit.haloAvg * 20 - fit.wallAvg * 12 + cx * cell * 0.25;
            if (sc < bestScore) {
              bestScore = sc;
              bestTile = { cx, cy, tileAngle: tm.tileAngle, mask: m };
            }
          }
          if (maxX % stride !== 0 && board.fitsAt(m, maxX, cy)) {
            hit = true;
            const fit = board.evalJigsawFit(m, maxX, cy);
            const sc = cy * cell * 24 + (cy + m.h) * cell * 10 - fit.haloAvg * 20 - fit.wallAvg * 12 + maxX * cell * 0.25;
            if (sc < bestScore) {
              bestScore = sc;
              bestTile = { cx: maxX, cy, tileAngle: tm.tileAngle, mask: m };
            }
          }
          if (hit && cy < minAxis) minAxis = cy;
        }
      }
    }

    // Refino passo 1 (0,5 mm exato) para o tile encostar rente!
    if (bestTile && stride > 1) {
      const m = bestTile.mask;
      const x0 = Math.max(0, bestTile.cx - 2);
      const x1 = Math.min(pw - m.w, bestTile.cx + 2);
      const y0 = Math.max(0, bestTile.cy - 2);
      const y1 = Math.min(ph - m.h, bestTile.cy + 2);
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          if (!board.fitsAt(m, cx, cy)) continue;
          const fit = board.evalJigsawFit(m, cx, cy);
          const sc = isLeft
            ? cx * cell * 24 + (cx + m.w) * cell * 10 - fit.haloAvg * 20 - fit.wallAvg * 12 + cy * cell * 0.25
            : cy * cell * 24 + (cy + m.h) * cell * 10 - fit.haloAvg * 20 - fit.wallAvg * 12 + cx * cell * 0.25;
          if (sc < bestScore) {
            bestScore = sc;
            bestTile = { cx, cy, tileAngle: bestTile.tileAngle, mask: m };
          }
        }
      }
    }

    if (bestTile) {
      const [plA, plB] = unpackPairAt(
        pg.spec,
        pg.pieceA,
        pg.pieceB,
        bestTile.cx,
        bestTile.cy,
        bestTile.tileAngle
      );
      // Validação dupla: desempacota as 2 peças garantindo 0 colisão em 0,5 mm
      if (board.fitsAt(plA.mask, plA.cx, plA.cy)) {
        placements.push(plA);
        board.stampPiece(plA.mask, plA.cx, plA.cy);
        board.rebuildFields();
        if (board.fitsAt(plB.mask, plB.cx, plB.cy)) {
          placements.push(plB);
          board.stampPiece(plB.mask, plB.cx, plB.cy);
          board.rebuildFields();
        } else {
          unplacedSingles.push(pg.pieceB);
        }
      } else {
        unplacedSingles.push(pg.pieceA, pg.pieceB);
      }
    } else {
      // Se o par inteiro não coube, tenta encaixar cada peça individualmente nos espaços livres!
      unplacedSingles.push(pg.pieceA, pg.pieceB);
    }
  }

  // Encaixa todas as peças avulsas (e peças de pares que não couberam inteiros) nos bolsões restantes!
  const remainingQueue = [...singles, ...unplacedSingles];
  const finalUnplaced: PreparedPiece[] = [];
  const angles = angleMode === "free" ? ANGLES_36 : ORTHOGONAL_ANGLES;

  for (const piece of remainingQueue) {
    const pick = findBestPlacement(
      board,
      piece,
      angles,
      tilePolicy,
      placements.length,
      stride,
      true,
      angleMode === "free"
    );
    if (pick) {
      placements.push({
        piece,
        mask: pick.mask,
        cx: pick.cx,
        cy: pick.cy,
        angle: pick.mask.angle,
        locked: false,
      });
      board.stampPiece(pick.mask, pick.cx, pick.cy);
      board.rebuildFields();
    } else {
      finalUnplaced.push(piece);
    }
  }

  const m = computeSolutionMetrics(placements, cell);
  return {
    placements,
    unplaced: finalUnplaced,
    areaCells: m.areaCells,
    bboxArea: m.bboxArea,
    strategy: `pair-${pairOrder}-${tileOrientMode}-${tilePolicy}`,
  };
}

function computeSolutionMetrics(placements: InternalPlacement[], cell: number): {
  areaCells: number;
  bboxArea: number;
} {
  let areaCells = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of placements) {
    areaCells += p.piece.areaCells;
    if (p.cx < minX) minX = p.cx;
    if (p.cy < minY) minY = p.cy;
    if (p.cx + p.mask.w > maxX) maxX = p.cx + p.mask.w;
    if (p.cy + p.mask.h > maxY) maxY = p.cy + p.mask.h;
  }
  const bboxArea =
    placements.length > 0 ? (maxX - minX) * (maxY - minY) * cell * cell : Infinity;
  return { areaCells, bboxArea };
}

function isBetterSolution(a: InternalSolution, b: InternalSolution | null): boolean {
  if (!b) return true;
  if (a.placements.length !== b.placements.length) {
    return a.placements.length > b.placements.length;
  }
  if (a.areaCells !== b.areaCells) {
    return a.areaCells > b.areaCells;
  }
  return a.bboxArea < b.bboxArea - 1e-3;
}

function buildBoardFromPlacements(board: PlateBoard, placements: InternalPlacement[]): void {
  board.reset();
  for (const p of placements) {
    board.stampPiece(p.mask, p.cx, p.cy);
  }
  board.rebuildFields();
}

/**
 * Compactação ("chacoalhar o quebra-cabeça"): desliza cada peça desbloqueada em
 * direção ao alvo (esquerda/topo/canto/centro) com micro-giros para fechar folgas
 * e abrir um bolsão livre contíguo para encaixar sobras.
 */
function compactPlacements(
  board: PlateBoard,
  placements: InternalPlacement[],
  pullMode: "left" | "top" | "top-left" | "center",
  allowMicroAngle: boolean
): InternalPlacement[] {
  const cur = placements.map((p) => ({ ...p }));
  const cell = board.cell;
  const maxShift = Math.max(4, Math.round(14 / cell));
  const stepScan = cell <= 0.55 ? 2 : 1;

  const targetScore = (cx: number, cy: number, mask: PreparedMask): number => {
    if (pullMode === "left") return cx * 12 + (cx + mask.w) * 3 + cy * 0.3;
    if (pullMode === "top") return cy * 12 + (cy + mask.h) * 3 + cx * 0.3;
    if (pullMode === "top-left") return cx * 7 + cy * 7;
    const dx = cx + mask.w * 0.5 - board.pw * 0.5;
    const dy = cy + mask.h * 0.5 - board.ph * 0.5;
    return Math.hypot(dx, dy);
  };

  for (let pass = 0; pass < 2; pass++) {
    let movedAny = false;
    const order = cur
      .map((_, idx) => idx)
      .sort(
        (a, b) =>
          targetScore(cur[a].cx, cur[a].cy, cur[a].mask) -
          targetScore(cur[b].cx, cur[b].cy, cur[b].mask)
      );

    for (const idx of order) {
      const target = cur[idx];
      if (target.locked) continue;

      board.reset();
      for (let j = 0; j < cur.length; j++) {
        if (j === idx) continue;
        board.stampPiece(cur[j].mask, cur[j].cx, cur[j].cy);
      }
      board.rebuildFields();

      let bestScore = targetScore(target.cx, target.cy, target.mask);
      let bestCx = target.cx;
      let bestCy = target.cy;
      let bestMask = target.mask;

      const angs = allowMicroAngle
        ? [target.angle, normalizeAngle(target.angle - 5), normalizeAngle(target.angle + 5)]
        : [target.angle];

      for (const ang of angs) {
        const m = getOrBuildMask(target.piece, ang);
        const maxX = board.pw - m.w;
        const maxY = board.ph - m.h;
        if (maxX < 0 || maxY < 0) continue;

        const x0 = Math.max(0, target.cx - maxShift);
        const x1 = Math.min(maxX, target.cx + (pullMode === "left" ? 2 : maxShift));
        const y0 = Math.max(0, target.cy - maxShift);
        const y1 = Math.min(maxY, target.cy + (pullMode === "top" ? 2 : maxShift));

        for (let cy = y0; cy <= y1; cy += stepScan) {
          for (let cx = x0; cx <= x1; cx += stepScan) {
            const sc = targetScore(cx, cy, m);
            if (sc >= bestScore - 1e-4) continue;
            if (!board.fitsAt(m, cx, cy)) continue;
            bestScore = sc;
            bestCx = cx;
            bestCy = cy;
            bestMask = m;
          }
        }
      }

      // Refino passo 1 ao redor do novo ponto
      if (stepScan > 1 && (bestCx !== target.cx || bestCy !== target.cy)) {
        const m = bestMask;
        const rx0 = Math.max(0, bestCx - 1);
        const rx1 = Math.min(board.pw - m.w, bestCx + 1);
        const ry0 = Math.max(0, bestCy - 1);
        const ry1 = Math.min(board.ph - m.h, bestCy + 1);
        for (let cy = ry0; cy <= ry1; cy++) {
          for (let cx = rx0; cx <= rx1; cx++) {
            const sc = targetScore(cx, cy, m);
            if (sc >= bestScore - 1e-4) continue;
            if (!board.fitsAt(m, cx, cy)) continue;
            bestScore = sc;
            bestCx = cx;
            bestCy = cy;
          }
        }
      }

      if (bestCx !== target.cx || bestCy !== target.cy || bestMask.angle !== target.angle) {
        cur[idx] = {
          ...target,
          cx: bestCx,
          cy: bestCy,
          angle: bestMask.angle,
          mask: bestMask,
        };
        movedAny = true;
      }
    }
    if (!movedAny) break;
  }

  return cur;
}

function tryInsertFine(
  board: PlateBoard,
  placements: InternalPlacement[],
  unplaced: PreparedPiece[],
  angles: number[],
  policy: PlacementPolicy,
  stride: number,
  isFreeAngles: boolean
): { placements: InternalPlacement[]; unplaced: PreparedPiece[]; inserted: number } {
  if (unplaced.length === 0) return { placements, unplaced, inserted: 0 };
  const cur = [...placements];
  buildBoardFromPlacements(board, cur);
  const stillOut: PreparedPiece[] = [];
  let inserted = 0;

  for (const piece of unplaced) {
    const pick = findBestPlacement(board, piece, angles, policy, cur.length, stride, true, isFreeAngles);
    if (pick) {
      cur.push({
        piece,
        mask: pick.mask,
        cx: pick.cx,
        cy: pick.cy,
        angle: pick.mask.angle,
        locked: false,
      });
      board.stampPiece(pick.mask, pick.cx, pick.cy);
      board.rebuildFields();
      inserted++;
    } else {
      stillOut.push(piece);
    }
  }

  return { placements: cur, unplaced: stillOut, inserted };
}

function centerPlacements(
  placements: InternalPlacement[],
  pw: number,
  ph: number,
  board?: PlateBoard
): InternalPlacement[] {
  if (placements.length === 0) return placements;
  if (placements.some((p) => p.locked)) return placements;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const p of placements) {
    if (p.cx < minX) minX = p.cx;
    if (p.cy < minY) minY = p.cy;
    if (p.cx + p.mask.w > maxX) maxX = p.cx + p.mask.w;
    if (p.cy + p.mask.h > maxY) maxY = p.cy + p.mask.h;
  }

  const groupW = maxX - minX;
  const groupH = maxY - minY;
  const targetX0 = Math.floor((pw - groupW) / 2);
  const targetY0 = Math.floor((ph - groupH) / 2);
  const fullDx = targetX0 - minX;
  const fullDy = targetY0 - minY;

  if (fullDx === 0 && fullDy === 0) return placements;

  const tryShift = (dx: number, dy: number): InternalPlacement[] | null => {
    if (dx === 0 && dy === 0) return null;
    for (const p of placements) {
      const nx = p.cx + dx;
      const ny = p.cy + dy;
      if (nx < 0 || ny < 0 || nx + p.mask.w > pw || ny + p.mask.h > ph) {
        return null;
      }
      if (board?.hasStaticForbidden && !board.fitsStaticOnly(p.mask, nx, ny)) {
        return null;
      }
    }
    return placements.map((p) => ({ ...p, cx: p.cx + dx, cy: p.cy + dy }));
  };

  return (
    tryShift(fullDx, fullDy) ||
    tryShift(fullDx, 0) ||
    tryShift(0, fullDy) ||
    placements
  );
}

function computeShapeSignature(g: ModelGrid, areaCells: number): string {
  // Assinatura determinística rápida para reutilizar pares de modelos idênticos
  let hash = 2166136261;
  const step = Math.max(1, Math.floor(g.cells.length / 128));
  for (let i = 0; i < g.cells.length; i += step) {
    hash ^= g.cells[i];
    hash = Math.imul(hash, 16777619);
  }
  return `${g.w}x${g.h}_${areaCells}_${hash >>> 0}`;
}

/**
 * Empacota o máximo possível de modelos na chapa usando o motor "Quebra-Cabeça" v2.
 */
export function packJigsaw(
  models: JigsawItem[],
  plateW: number,
  plateD: number,
  options: JigsawPackOptions = {}
): JigsawResult {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const gap = Math.max(1.0, options.gap ?? 1.5);
  const margin = Math.max(0.5, options.margin ?? 1.0);
  const angleMode: JigsawAngleMode = options.angleMode ?? "free";
  const effort: JigsawEffort = options.effort ?? "standard";
  const centerResult = options.centerResult ?? true;
  const onProgress = options.onProgress;

  const valid = models.filter((m) => m.w > 0 && m.d > 0);
  const usableW = plateW - margin * 2;
  const usableD = plateD - margin * 2;

  if (usableW <= 0 || usableD <= 0 || valid.length === 0) {
    return {
      placed: [],
      unplaced: [...models],
      utilization: 0,
      strategyUsed: "empty",
      elapsedMs: 0,
      groupBounds: null,
    };
  }

  // Resolução exata (0,5 mm por padrão — nunca arredonda folga 1,5 mm para 2,0 mm!)
  const firstGridCell = valid.find((m) => m.grid && m.grid.cell > 0)?.grid?.cell;
  const cell = options.cell ?? (firstGridCell && firstGridCell >= 0.5 ? firstGridCell : 0.5);
  const pw = Math.max(1, Math.floor(usableW / cell + 1e-6));
  const ph = Math.max(1, Math.floor(usableD / cell + 1e-6));
  const stride = cell <= 0.55 ? 2 : 1;

  onProgress?.(5, "Analisando contornos 3D e cavidades dos modelos...");

  const prepared: PreparedPiece[] = valid.map((item) => {
    const raw: ModelGrid =
      item.grid && item.grid.w > 0 && item.grid.h > 0
        ? resampleGrid(item.grid, cell)
        : filledGrid(item.w, item.d, cell);
    const base = cropTightGrid(raw);
    let areaCells = 0;
    for (let i = 0; i < base.cells.length; i++) if (base.cells[i]) areaCells++;
    return {
      id: item.id,
      shapeSig: computeShapeSignature(base, areaCells),
      item,
      base,
      areaCells,
      concavity: Math.max(0, base.w * base.h - areaCells),
      diameter: Math.hypot(base.w * cell, base.h * cell),
      maskCache: new Map<number, PreparedMask>(),
    };
  });

  const lockedPieces: PreparedPiece[] = [];
  const freePieces: PreparedPiece[] = [];
  for (const p of prepared) {
    if (p.item.locked) lockedPieces.push(p);
    else freePieces.push(p);
  }

  const baseLocked: InternalPlacement[] = lockedPieces.map((p) => {
    const lk = p.item.locked!;
    const mask = getOrBuildMask(p, lk.angle);
    return {
      piece: p,
      mask,
      cx: Math.round((lk.x - margin) / cell),
      cy: Math.round((lk.y - margin) / cell),
      angle: normalizeAngle(lk.angle),
      locked: true,
      exactX: lk.x,
      exactY: lk.y,
    };
  });

  const excl = rasterizeExclusionZones(options.exclusionZones, pw, ph, cell, margin, 0.5);
  const board = new PlateBoard(pw, ph, cell, gap, excl.bits, excl.hasAny);
  const isFree = angleMode === "free";
  const mainAngles = isFree ? ANGLES_24 : ORTHOGONAL_ANGLES;
  const fastAngles = isFree ? ANGLES_18 : ORTHOGONAL_ANGLES;
  const fineAngles = isFree ? ANGLES_72 : ORTHOGONAL_ANGLES;
  const totalCount = prepared.length;
  const timeBudgetMs = effort === "fast" ? 500 : effort === "turbo" ? 5000 : 2200;
  const elapsed = () =>
    (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;

  let best: InternalSolution | null = null;
  const pairCache = new Map<string, InterlockPairSpec | null>();

  // ---- FASE 1: Estratégia Campeã "Pares Quebra-Cabeça" (Yin-Yang 0°+140° / U dentro de U) ----
  if (freePieces.length >= 2) {
    onProgress?.(12, "Montando pares entrelaçados (quebra-cabeça)...");
    const pairCombos: Array<["similar" | "big-small", "left-slide" | "top-slide", "horiz" | "vert" | "all"]> = [
      ["similar", "left-slide", "horiz"],
      ["similar", "top-slide", "vert"],
      ["similar", "left-slide", "all"],
      ["similar", "top-slide", "all"],
      ["big-small", "left-slide", "horiz"],
      ["big-small", "left-slide", "all"],
    ];
    for (let pi = 0; pi < pairCombos.length; pi++) {
      const [pOrder, tPol, tOrient] = pairCombos[pi];
      const cand = runPairInterlockStrategy(
        board,
        baseLocked,
        freePieces,
        gap,
        cell,
        angleMode,
        pOrder,
        tPol,
        tOrient,
        pairCache
      );
      if (isBetterSolution(cand, best)) best = cand;
      if (best && best.placements.length === totalCount && pi >= 1) break;
    }
  }

  // ---- FASE 2: Portfólio Multi-Estratégia Individual (com anti-cavidade-presa!) ----
  if (!best || best.placements.length < totalCount || freePieces.length <= 4) {
    const byAreaDesc = [...freePieces].sort(
      (a, b) => b.areaCells - a.areaCells || b.diameter - a.diameter || (a.id < b.id ? -1 : 1)
    );
    const byConcavityDesc = [...freePieces].sort(
      (a, b) => b.concavity - a.concavity || b.areaCells - a.areaCells || (a.id < b.id ? -1 : 1)
    );
    const byDiameterDesc = [...freePieces].sort(
      (a, b) => b.diameter - a.diameter || b.areaCells - a.areaCells || (a.id < b.id ? -1 : 1)
    );
    const byInterleaved: PreparedPiece[] = [];
    {
      let lo = 0;
      let hi = byAreaDesc.length - 1;
      while (lo <= hi) {
        byInterleaved.push(byAreaDesc[lo++]);
        if (lo <= hi) byInterleaved.push(byAreaDesc[hi--]);
      }
    }

    interface StrategyRun {
      name: string;
      policy: PlacementPolicy;
      queue: PreparedPiece[];
      seedAngle?: number;
      angles: number[];
    }

    const runs: StrategyRun[] = [
      { name: "left-slide-270", policy: "left-slide", queue: byConcavityDesc, seedAngle: 270, angles: mainAngles },
      { name: "left-slide-90", policy: "left-slide", queue: byConcavityDesc, seedAngle: 90, angles: mainAngles },
      { name: "top-slide-180", policy: "top-slide", queue: byConcavityDesc, seedAngle: 180, angles: mainAngles },
      { name: "jigsaw-cavity", policy: "jigsaw-cavity", queue: byConcavityDesc, angles: fastAngles },
      { name: "wall-anchor", policy: "wall-anchor", queue: byDiameterDesc, angles: fastAngles },
      { name: "left-slide-interleaved", policy: "left-slide", queue: byInterleaved, seedAngle: 270, angles: mainAngles },
      { name: "center-radial", policy: "center-radial", queue: byAreaDesc, angles: fastAngles },
    ];

    if (effort !== "fast") {
      runs.push(
        { name: "top-slide-0", policy: "top-slide", queue: byInterleaved, seedAngle: 0, angles: mainAngles },
        { name: "left-slide-shuf1", policy: "left-slide", queue: shuffleDet(freePieces, 42), angles: fastAngles },
        { name: "top-slide-shuf2", policy: "top-slide", queue: shuffleDet(freePieces, 137), angles: fastAngles }
      );
    }

    for (let ri = 0; ri < runs.length; ri++) {
      if (best && best.placements.length === totalCount && ri >= 2) break;
      // Somente modo turbo usa teto de relógio (standard/fast são 100% determinísticos por iteração!)
      if (effort === "turbo" && elapsed() > timeBudgetMs * 0.65 && best && ri >= 4) break;

      const run = runs[ri];
      onProgress?.(
        28 + Math.round((ri / runs.length) * 32),
        `Testando variação de encaixe (${ri + 1}/${runs.length})...`
      );

      const placements: InternalPlacement[] = [...baseLocked];
      const unplaced: PreparedPiece[] = [];
      buildBoardFromPlacements(board, placements);

      for (let qi = 0; qi < run.queue.length; qi++) {
        const piece = run.queue[qi];
        let angList = run.angles;
        if (
          qi === 0 &&
          placements.length === 0 &&
          !board.hasStaticForbidden &&
          run.seedAngle !== undefined
        ) {
          const sAng = isFree ? run.seedAngle : run.seedAngle % 90 === 0 ? run.seedAngle : 0;
          const m = getOrBuildMask(piece, sAng);
          if (m.w <= pw && m.h <= ph) angList = [sAng];
        }
        const pick = findBestPlacement(
          board,
          piece,
          angList,
          run.policy,
          placements.length,
          stride,
          effort !== "fast",
          isFree
        );
        if (pick) {
          placements.push({
            piece,
            mask: pick.mask,
            cx: pick.cx,
            cy: pick.cy,
            angle: pick.mask.angle,
            locked: false,
          });
          board.stampPiece(pick.mask, pick.cx, pick.cy);
          board.rebuildFields();
        } else {
          unplaced.push(piece);
        }
      }

      const metrics = computeSolutionMetrics(placements, cell);
      const cand: InternalSolution = {
        placements,
        unplaced,
        areaCells: metrics.areaCells,
        bboxArea: metrics.bboxArea,
        strategy: run.name,
      };
      if (isBetterSolution(cand, best)) best = cand;
    }
  }

  // ---- FASE 3: Compactação ("Chacoalhar") + Inserção Fina 5° (72 ângulos · 0,5 mm) ----
  if (best && best.unplaced.length > 0) {
    onProgress?.(65, "Compactando espaços e testando ângulos finos de 5°...");
    const direct = tryInsertFine(board, best.placements, best.unplaced, fineAngles, "left-slide", 1, isFree);
    if (direct.inserted > 0) {
      const m = computeSolutionMetrics(direct.placements, cell);
      best = {
        placements: direct.placements,
        unplaced: direct.unplaced,
        areaCells: m.areaCells,
        bboxArea: m.bboxArea,
        strategy: `${best.strategy}+fine5`,
      };
    }

    const pullModes: Array<"left" | "top" | "top-left" | "center"> = ["left", "top", "top-left", "center"];
    for (const pm of pullModes) {
      if (best.unplaced.length === 0) break;
      const compacted = compactPlacements(board, best.placements, pm, isFree);
      const after = tryInsertFine(board, compacted, best.unplaced, fineAngles, "left-slide", 1, isFree);
      const m = computeSolutionMetrics(after.placements, cell);
      const cand: InternalSolution = {
        placements: after.placements,
        unplaced: after.unplaced,
        areaCells: m.areaCells,
        bboxArea: m.bboxArea,
        strategy: `${best.strategy}+shake-${pm}`,
      };
      if (isBetterSolution(cand, best)) best = cand;
    }
  }

  // ---- FASE 4: Busca em Vizinhança Ampla (Ruin-and-Recreate / LNS) ----
  if (best && best.unplaced.length > 0 && best.placements.length >= 2 && effort !== "fast") {
    const maxRounds = effort === "turbo" ? 32 : 10;
    const rnd = mulberry32(9001);
    const lnsAngles = effort === "turbo" ? ANGLES_36 : mainAngles;
    const lnsPolicies: PlacementPolicy[] = ["left-slide", "top-slide", "jigsaw-cavity"];

    for (let round = 0; round < maxRounds; round++) {
      if (best.unplaced.length === 0) break;
      if (effort === "turbo" && elapsed() > timeBudgetMs) break;
      onProgress?.(
        76 + Math.round((round / maxRounds) * 18),
        `Rearranjando quebra-cabeça para sobras (${round + 1}/${maxRounds})...`
      );

      const unlockedIdx = best.placements
        .map((p, i) => (p.locked ? -1 : i))
        .filter((i) => i >= 0);
      if (unlockedIdx.length < 2) break;

      const ruinCount = Math.min(unlockedIdx.length, round % 3 === 0 ? 3 : 2);
      const victimSet = new Set<number>();

      if (round % 2 === 0) {
        const anchorIdx = unlockedIdx[Math.floor(rnd() * unlockedIdx.length)];
        const anchor = best.placements[anchorIdx];
        const acx = anchor.cx + anchor.mask.w * 0.5;
        const acy = anchor.cy + anchor.mask.h * 0.5;
        const nearest = [...unlockedIdx].sort((a, b) => {
          const pa = best!.placements[a];
          const pb = best!.placements[b];
          return (
            Math.hypot(pa.cx + pa.mask.w * 0.5 - acx, pa.cy + pa.mask.h * 0.5 - acy) -
            Math.hypot(pb.cx + pb.mask.w * 0.5 - acx, pb.cy + pb.mask.h * 0.5 - acy)
          );
        });
        for (let k = 0; k < ruinCount; k++) victimSet.add(nearest[k]);
      } else {
        const shuf = shuffleDet(unlockedIdx, 700 + round * 37);
        for (let k = 0; k < ruinCount; k++) victimSet.add(shuf[k]);
      }

      const kept: InternalPlacement[] = [];
      const victims: PreparedPiece[] = [];
      for (let i = 0; i < best.placements.length; i++) {
        if (victimSet.has(i)) victims.push(best.placements[i].piece);
        else kept.push(best.placements[i]);
      }

      // Alterna colocar sobras menores primeiro vs maiores primeiro para nunca desperdiçar um vão
      const orderedUnplaced =
        round % 2 === 0
          ? [...best.unplaced].sort((a, b) => a.areaCells - b.areaCells)
          : [...best.unplaced].sort((a, b) => b.areaCells - a.areaCells);
      const retryQueue = [...orderedUnplaced, ...victims];
      const pol = lnsPolicies[round % lnsPolicies.length];
      buildBoardFromPlacements(board, kept);
      const cur = [...kept];
      const left: PreparedPiece[] = [];

      for (const piece of retryQueue) {
        const pick = findBestPlacement(
          board,
          piece,
          lnsAngles,
          pol,
          cur.length,
          stride,
          effort === "turbo",
          isFree
        );
        if (pick) {
          cur.push({
            piece,
            mask: pick.mask,
            cx: pick.cx,
            cy: pick.cy,
            angle: pick.mask.angle,
            locked: false,
          });
          board.stampPiece(pick.mask, pick.cx, pick.cy);
          board.rebuildFields();
        } else {
          left.push(piece);
        }
      }

      const m = computeSolutionMetrics(cur, cell);
      const cand: InternalSolution = {
        placements: cur,
        unplaced: left,
        areaCells: m.areaCells,
        bboxArea: m.bboxArea,
        strategy: `${best.strategy}+lns`,
      };
      if (isBetterSolution(cand, best)) best = cand;
    }
  }

  onProgress?.(96, "Centralizando e equilibrando distribuição na chapa...");

  if (!best) {
    return {
      placed: [],
      unplaced: [...models],
      utilization: 0,
      strategyUsed: "none",
      elapsedMs: Math.round(elapsed()),
      groupBounds: null,
    };
  }

  const finalPlacements = centerResult
    ? centerPlacements(best.placements, pw, ph, board)
    : best.placements;

  const plateArea = plateW * plateD;
  let totalSolidAreaMm2 = 0;
  let gMinX = Infinity;
  let gMinY = Infinity;
  let gMaxX = -Infinity;
  let gMaxY = -Infinity;

  const placed: PlacedItem[] = finalPlacements.map((p) => {
    const x = p.locked && p.exactX !== undefined ? p.exactX : round2(margin + p.cx * cell);
    const y = p.locked && p.exactY !== undefined ? p.exactY : round2(margin + p.cy * cell);
    const placedW = round1(p.mask.w * cell);
    const placedD = round1(p.mask.h * cell);

    if (x < gMinX) gMinX = x;
    if (y < gMinY) gMinY = y;
    if (x + placedW > gMaxX) gMaxX = x + placedW;
    if (y + placedD > gMaxY) gMaxY = y + placedD;
    totalSolidAreaMm2 += p.piece.areaCells * cell * cell;

    return {
      ...p.piece.item,
      x,
      y,
      angle: p.angle,
      rotated: p.angle !== 0,
      placedW,
      placedD,
      pix: {
        w: p.mask.w,
        h: p.mask.h,
        cells: Array.from(p.mask.cells),
        cell,
        angle: p.angle,
      },
    };
  });

  const unplaced: PackItem[] = best.unplaced.map((p) => p.item);
  onProgress?.(100, "Mesa organizada!");

  return {
    placed,
    unplaced,
    utilization: plateArea > 0 ? Math.min(1, totalSolidAreaMm2 / plateArea) : 0,
    strategyUsed: best.strategy,
    elapsedMs: Math.round(elapsed()),
    groupBounds:
      placed.length > 0
        ? { minX: round1(gMinX), minY: round1(gMinY), maxX: round1(gMaxX), maxY: round1(gMaxY) }
        : null,
  };
}

/* ============================================================================
 * 6. Divisão Automática em Múltiplas Mesas (Mesa 1, Mesa 2, ...)
 * ============================================================================ */

export function packMultiPlate(
  models: JigsawItem[],
  plateW: number,
  plateD: number,
  options: JigsawPackOptions = {}
): MultiPlateResult {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const plates: JigsawResult[] = [];
  const byId = new Map<string, JigsawItem>();
  for (const m of models) byId.set(m.id, m);

  let remaining: JigsawItem[] = [...models];
  const maxPlates = 20;

  while (remaining.length > 0 && plates.length < maxPlates) {
    const isFirst = plates.length === 0;
    const plateItems = isFirst ? remaining : remaining.map((m) => ({ ...m, locked: null }));

    const res = packJigsaw(plateItems, plateW, plateD, {
      ...options,
      onProgress: isFirst ? options.onProgress : undefined,
    });

    if (res.placed.length === 0) {
      return {
        plates,
        unplaceable: remaining,
        totalElapsedMs: Math.round(
          (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0
        ),
      };
    }

    plates.push(res);
    const nextRemaining: JigsawItem[] = [];
    for (const u of res.unplaced) {
      const orig = byId.get(u.id);
      if (orig) nextRemaining.push(orig);
    }
    remaining = nextRemaining;
  }

  return {
    plates,
    unplaceable: remaining,
    totalElapsedMs: Math.round(
      (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0
    ),
  };
}

/* ============================================================================
 * 7. Detecção de Colisão e Borda em Tempo Real (Edição Manual na Mesa)
 * ============================================================================ */

export function checkPlateCollisions(
  placed: PlacedItem[],
  plateW: number,
  plateD: number,
  gapMm: number,
  marginMm: number,
  exclusionZones: PlateExclusionZone[] = []
): CollisionReport {
  const collidingIds = new Set<string>();
  const outOfBoundsIds = new Set<string>();
  const excludedIds = new Set<string>();
  const tol = 0.25;

  const zoneInfos = exclusionZones
    .filter((z) => (z.kind === "circle" ? z.r > 0 : z.points.length > 0))
    .map((zone) => ({ zone, bounds: getExclusionZoneBounds(zone, 0) }));

  const pieceBorders: Array<{
    id: string;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    pts: Array<[number, number]>;
  }> = [];

  for (const p of placed) {
    const pix = p.pix;
    let minX = p.x;
    let minY = p.y;
    let maxX = p.x + p.placedW;
    let maxY = p.y + p.placedD;

    if (
      minX < marginMm - tol ||
      minY < marginMm - tol ||
      maxX > plateW - marginMm + tol ||
      maxY > plateD - marginMm + tol
    ) {
      outOfBoundsIds.add(p.id);
    }

    const pts: Array<[number, number]> = [];
    if (pix && pix.cells.length > 0) {
      minX = Infinity;
      minY = Infinity;
      maxX = -Infinity;
      maxY = -Infinity;
      for (let j = 0; j < pix.h; j++) {
        const row = j * pix.w;
        for (let i = 0; i < pix.w; i++) {
          if (!pix.cells[row + i]) continue;
          const cx = p.x + (i + 0.5) * pix.cell;
          const cy = p.y + (j + 0.5) * pix.cell;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          const isBorder =
            i === 0 ||
            j === 0 ||
            i === pix.w - 1 ||
            j === pix.h - 1 ||
            !pix.cells[row + i - 1] ||
            !pix.cells[row + i + 1] ||
            !pix.cells[row - pix.w + i] ||
            !pix.cells[row + pix.w + i];
          if (isBorder) pts.push([cx, cy]);
        }
      }
    } else {
      const step = 1.0;
      for (let x = p.x; x <= p.x + p.placedW; x += step) {
        pts.push([x, p.y], [x, p.y + p.placedD]);
      }
      for (let y = p.y; y <= p.y + p.placedD; y += step) {
        pts.push([p.x, y], [p.x + p.placedW, y]);
      }
    }

    pieceBorders.push({ id: p.id, minX, minY, maxX, maxY, pts });
  }

  let minClearanceSq = Infinity;
  const reqGap = Math.max(0.5, gapMm - 0.15);
  const reqGapSq = reqGap * reqGap;

  for (let a = 0; a < pieceBorders.length; a++) {
    const pa = pieceBorders[a];
    for (let b = a + 1; b < pieceBorders.length; b++) {
      const pb = pieceBorders[b];
      if (
        pa.maxX + reqGap < pb.minX ||
        pb.maxX + reqGap < pa.minX ||
        pa.maxY + reqGap < pb.minY ||
        pb.maxY + reqGap < pa.minY
      ) {
        continue;
      }

      let pairMinSq = Infinity;
      for (let i = 0; i < pa.pts.length; i++) {
        const [ax, ay] = pa.pts[i];
        for (let j = 0; j < pb.pts.length; j++) {
          const dx = ax - pb.pts[j][0];
          const dy = ay - pb.pts[j][1];
          const d2 = dx * dx + dy * dy;
          if (d2 < pairMinSq) {
            pairMinSq = d2;
            if (d2 < reqGapSq) break;
          }
        }
        if (pairMinSq < reqGapSq) break;
      }

      if (pairMinSq < minClearanceSq) minClearanceSq = pairMinSq;
      if (pairMinSq < reqGapSq) {
        collidingIds.add(pa.id);
        collidingIds.add(pb.id);
      }
    }
  }

  for (let a = 0; a < placed.length; a++) {
    const pa = placed[a];
    if (!pa.pix) continue;
    for (let b = a + 1; b < placed.length; b++) {
      const pb = placed[b];
      if (!pb.pix || (collidingIds.has(pa.id) && collidingIds.has(pb.id))) continue;
      if (
        pa.x + pa.placedW < pb.x ||
        pb.x + pb.placedW < pa.x ||
        pa.y + pa.placedD < pb.y ||
        pb.y + pb.placedD < pa.y
      ) {
        continue;
      }
      const cell = pa.pix.cell;
      let hit = false;
      for (let j = 0; j < pa.pix.h && !hit; j++) {
        const wy = pa.y + (j + 0.5) * cell;
        const bj = Math.floor((wy - pb.y) / pb.pix.cell);
        if (bj < 0 || bj >= pb.pix.h) continue;
        for (let i = 0; i < pa.pix.w; i++) {
          if (!pa.pix.cells[j * pa.pix.w + i]) continue;
          const wx = pa.x + (i + 0.5) * cell;
          const bi = Math.floor((wx - pb.x) / pb.pix.cell);
          if (bi >= 0 && bi < pb.pix.w && pb.pix.cells[bj * pb.pix.w + bi]) {
            hit = true;
            break;
          }
        }
      }
      if (hit) {
        collidingIds.add(pa.id);
        collidingIds.add(pb.id);
        minClearanceSq = 0;
      }
    }
  }

  // Checagem contra áreas bloqueadas desenhadas (pontos sem luz UV na chapa)
  if (zoneInfos.length > 0) {
    for (const p of placed) {
      const pMinX = p.x;
      const pMinY = p.y;
      const pMaxX = p.x + p.placedW;
      const pMaxY = p.y + p.placedD;

      const overlappingZones = zoneInfos.filter(
        ({ bounds }) =>
          !(
            pMaxX < bounds.minX ||
            bounds.maxX < pMinX ||
            pMaxY < bounds.minY ||
            bounds.maxY < pMinY
          )
      );
      if (overlappingZones.length === 0) continue;

      let hitsExcluded = false;
      if (p.pix && p.pix.cells.length > 0) {
        const pix = p.pix;
        for (let j = 0; j < pix.h && !hitsExcluded; j++) {
          const wy = p.y + (j + 0.5) * pix.cell;
          const row = j * pix.w;
          for (let i = 0; i < pix.w; i++) {
            if (!pix.cells[row + i]) continue;
            const wx = p.x + (i + 0.5) * pix.cell;
            for (let z = 0; z < overlappingZones.length; z++) {
              if (isPointInExclusionZone(wx, wy, overlappingZones[z].zone, 0)) {
                hitsExcluded = true;
                break;
              }
            }
            if (hitsExcluded) break;
          }
        }
      } else {
        const step = 1.0;
        for (let wy = pMinY; wy <= pMaxY && !hitsExcluded; wy += step) {
          for (let wx = pMinX; wx <= pMaxX; wx += step) {
            for (let z = 0; z < overlappingZones.length; z++) {
              if (isPointInExclusionZone(wx, wy, overlappingZones[z].zone, 0)) {
                hitsExcluded = true;
                break;
              }
            }
            if (hitsExcluded) break;
          }
        }
      }

      if (hitsExcluded) {
        excludedIds.add(p.id);
      }
    }
  }

  return {
    collidingIds,
    outOfBoundsIds,
    excludedIds,
    minClearanceMm: Number.isFinite(minClearanceSq) ? round1(Math.sqrt(minClearanceSq)) : Infinity,
  };
}

export function buildRotatedPlacedPixels(
  baseGrid: ModelGrid | null,
  w: number,
  d: number,
  angleDeg: number,
  cell = 0.5
): { placedW: number; placedD: number; pix: NonNullable<PlacedItem["pix"]> } {
  const src =
    baseGrid && baseGrid.w > 0 && baseGrid.h > 0
      ? resampleGrid(baseGrid, cell)
      : filledGrid(w, d, cell);
  const rot = rotateGridTight(src, angleDeg);
  return {
    placedW: round1(rot.w * rot.cell),
    placedD: round1(rot.h * rot.cell),
    pix: {
      w: rot.w,
      h: rot.h,
      cells: Array.from(rot.cells),
      cell: rot.cell,
      angle: normalizeAngle(angleDeg),
    },
  };
}

export function isTooBigForPlate(
  item: JigsawItem,
  plateW: number,
  plateD: number,
  margin = 1.0
): boolean {
  const uw = plateW - margin * 2;
  const ud = plateD - margin * 2;
  if (uw <= 0 || ud <= 0) return true;
  if (item.grid && item.grid.w > 0 && item.grid.h > 0) {
    for (const a of ANGLES_24) {
      const r = rotateGridTight(item.grid, a);
      if (r.w * r.cell <= uw + 0.5 && r.h * r.cell <= ud + 0.5) return false;
    }
    return true;
  }
  for (const a of ANGLES_24) {
    const corners = [
      rotPt(0, 0, a),
      rotPt(item.w, 0, a),
      rotPt(0, item.d, a),
      rotPt(item.w, item.d, a),
    ];
    const bw = Math.max(...corners.map((c) => c.x)) - Math.min(...corners.map((c) => c.x));
    const bd = Math.max(...corners.map((c) => c.y)) - Math.min(...corners.map((c) => c.y));
    if (bw <= uw + 1e-6 && bd <= ud + 1e-6) return false;
  }
  return true;
}
