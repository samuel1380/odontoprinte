/**
 * Gerador de Comanda Resumida para Bematech MP-4200 TH (80 mm, 203 dpi) e A4.
 *
 * Foco total em economia de papel + legibilidade máxima à distância:
 * - Sem logo gigante — destaque principal para o NOME DA IMPRESSORA.
 * - Somente dados essenciais: Impressora, Fim previsto (só o horário), Data/Hora e Resina.
 * - Pacientes agrupados com fonte bem grande (ex.: "1,2 JAMILE (2)") — fácil de ler mesmo sem óculos.
 * - Desenho real da mesa em P&B de alto contraste com nomes grandes dentro das peças.
 * - Checklist resumido (Retir., Lav., Cura, CQ) + QR Code ISO/IEC 18004 para o leitor Honeywell.
 */

import type { PlacedItem } from "./plate-nesting";
import { getWorkTypeBadgeInfo } from "./parse-filename";
import { generateQRCodeSvg } from "./qrcode";
import type { RenderedToothImage } from "./tooth-anatomy-render";

/** Resolução nativa 1:1 (dots = px) da foto 3D nos cartões da comanda térmica 203 dpi (20 × 20 mm). */
export const THERMAL_TOOTH_PHOTO_PX = 160;

export type ReceiptVisualMode = "map" | "photos" | "both";

const RESIN_TOOTH_WORK_TYPES = new Set([
  "COROA",
  "COROA_SOBRE_DENTE",
  "COROA_SOBRE_IMPLANTE",
  "CERAMICA_DE_CARGA",
  "ELEMENTO_PROVA",
  "ELEMENTO_PROVISORIO",
]);

const EXPLICIT_NON_TOOTH_FILE_RE =
  /(MODELBASE|MODELGINGIVA|GINGIVA|GENGIVA|PLACA|SPLINT|MIORRELAXANTE|ANTAGONIST|OPOSITOR|TROQUEL|DIES?\b|GUIA|SURGICAL|ALINHADOR|ALIGNER)/i;

const RESIN_TOOTH_FILE_RE =
  /(CROWN|COROA|WAXUP|INLAY|ONLAY|OVERLAY|VENEER|FACETAS?|COPING|PONTIC|PONTICO|PROVISORI[OA]|CARGA|CERAMICA|BRIDGE)/i;

/**
 * Identifica se uma peça na montagem é dente de resina / carga cerâmica
 * (`crown_cad`, `waxup_slm_cad`, `inlay_cad`, facetas, provisórios, coroas ou peça unitária pequena),
 * para habilitar automaticamente fotos 3D da anatomia na comanda.
 */
export function isResinToothModel(
  meta: Pick<ReceiptModelMeta, "fileName" | "workType"> & { w?: number; d?: number }
): boolean {
  const normName = (meta.fileName || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();

  // Sufixos explícitos de modelo/gengiva/placa/troquel têm precedência mesmo se o nome citar "coroa" ou "carga"
  if (EXPLICIT_NON_TOOTH_FILE_RE.test(normName)) return false;

  const wt = (meta.workType || "").trim().toUpperCase();
  if (RESIN_TOOTH_WORK_TYPES.has(wt)) return true;
  if (RESIN_TOOTH_FILE_RE.test(normName)) return true;

  if (/\bMODELO\b/.test(normName)) return false;

  if (
    wt === "MODELO_COM_TROQUEL" ||
    wt === "MODELO_SEM_TROQUEL" ||
    wt === "ANTAGONISTA" ||
    wt === "GENGIVA" ||
    wt === "PLACA" ||
    wt === "GUIA_CIRURGICO" ||
    wt === "ALINHADOR"
  ) {
    return false;
  }

  // Fallback por dimensão: dentes unitários / pequenas pontes <= 24 mm sem rótulo de modelo/troquel
  if (
    typeof meta.w === "number" &&
    typeof meta.d === "number" &&
    meta.w > 0 &&
    meta.d > 0 &&
    meta.w <= 24 &&
    meta.d <= 24
  ) {
    return true;
  }

  return false;
}

/**
 * Sugere automaticamente o modo visual ideal da comanda com base nas peças da mesa:
 * - Apenas modelos/arcadas -> `"map"` (sombra tradicional)
 * - Maioria/totalidade dentes de resina -> `"photos"` (cartões com foto 3D da anatomia)
 * - Mesa mista (modelos + algum dente solto) -> `"both"` (sombra + fotos 3D)
 */
export function suggestReceiptVisualMode(
  placed: PlacedItem[],
  metaById: Map<string, ReceiptModelMeta>
): ReceiptVisualMode {
  if (placed.length === 0) return "map";
  let toothCount = 0;
  for (const p of placed) {
    const meta = metaById.get(p.id);
    if (
      isResinToothModel({
        fileName: meta?.fileName || p.label,
        workType: meta?.workType ?? null,
        w: p.w,
        d: p.d,
      })
    ) {
      toothCount++;
    }
  }
  if (toothCount === 0) return "map";
  if (toothCount === placed.length) return "photos";
  return "both";
}

/** Formata etiqueta curta de dente FDI/arcada para o cartão da comanda (ex.: `"25"` -> `"D25"`, `"12-11-21"` -> `"12-11-21"`). */
export function formatReceiptToothBadge(
  teeth: string | null | undefined,
  arch?: "SUP" | "INF" | null
): string | null {
  const cleanTeeth = (teeth || "").trim();
  if (cleanTeeth) {
    return /^\d{2}$/.test(cleanTeeth) ? `D${cleanTeeth}` : cleanTeeth;
  }
  if (arch) return arch;
  return null;
}

export interface ReceiptModelMeta {
  id: string;
  fileName: string;
  patient: string;
  clinic?: string | null;
  orderCode?: string | null;
  teeth?: string | null;
  arch?: "SUP" | "INF" | null;
  workType?: string | null;
}

export interface ReceiptPieceEntry {
  mapNumber: number;
  id: string;
  mapTag: string;
  fileName: string;
  teeth: string | null;
  arch: "SUP" | "INF" | null;
  workTypeLabel: string;
  orderCode: string | null;
  clinic: string | null;
  placedW: number;
  placedD: number;
  angle: number;
}

export interface ReceiptPatientGroup {
  patient: string;
  count: number;
  workCountLabel: string;
  clinics: string[];
  orderCodes: string[];
  pieces: ReceiptPieceEntry[];
}

export interface ThermalReceiptData {
  printedAt: Date;
  printerName: string;
  plateW: number;
  plateD: number;
  margin?: number;
  plateIndex: number;
  totalPlates: number;
  utilizationPct: number;
  durationLabel?: string;
  completionLabel?: string;
  totalLayers?: number;
  maxZMm?: number;
  sector?: string;
  operator?: string;
  resin?: string;
  notes?: string;
  totalPieces: number;
  patientGroups: ReceiptPatientGroup[];
  placed?: PlacedItem[];
  displayLabelById?: Map<string, string>;
  mapNumberById?: Map<string, number>;
  mapImageDataUrl: string | null;
  mapRotatedVertical: boolean;
  /** "map" = sombra da mesa (modelos); "photos" = cartões com foto 3D da anatomia (dentes de resina); "both" = ambos */
  visualMode?: ReceiptVisualMode;
  /** Fotos 3D em tons de cinza (PNG dataURL) por id da peça — usadas no A4 e prévia. */
  toothImageById?: Map<string, string>;
  /** Bitmaps 3D 1-bit ditherizados por id da peça — usados 1:1 na térmica 80 mm (Bematech). */
  toothThermalById?: Map<string, RenderedToothImage>;
  /** "landscape" = comanda deitada na bobina 80mm (padrão!); "portrait" = comanda em pé */
  ticketOrientation?: "landscape" | "portrait";
  paperFormat: "80mm" | "a4";
  includeQrCode?: boolean;
  qrTargetUrl?: string;
  batchNumber?: number | null;
  hasLinkedBatch?: boolean;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizePatientKey(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

/**
 * Extrai nome curto bem legível para caber em fonte GIGANTE dentro das arcadas no desenho da mesa.
 * Ex.: "TELMA · 16-26" -> "TELMA"; "MARIA LUCIENE · 21" -> "MARIA L."
 */
export function shortMapLabel(rawTag: string): string {
  const beforeDot = rawTag.split(/[·•]/)[0].trim();
  const clean = (beforeDot || rawTag).trim().toUpperCase();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2 && clean.length > 10) {
    const first = parts[0];
    const second = parts[1];
    if (first.length >= 7) return first.slice(0, 10);
    return `${first} ${second[0]}.`.slice(0, 10);
  }
  return clean.slice(0, 10);
}

const NAME_CONNECTORS = new Set(["DE", "DA", "DO", "DOS", "DAS", "E"]);

/**
 * Resume nomes muito compridos para a lista da comanda térmica (sem esmagar letras horizontalmente!),
 * mantendo 1º + 2º nome relevantes em fonte gigante fácil de ler à distância.
 * Ex.: "MARIA LUCIENE GOMES DE SOUSA SILVA" -> "MARIA LUCIENE"
 *      "NEIDIMAR DE ALMEIDA SILVA" -> "NEIDIMAR ALMEIDA"
 */
export function compactPatientDisplayName(raw: string): string {
  const clean = raw.replace(/\s+/g, " ").trim().toUpperCase();
  if (clean.length <= 16) return clean;
  const parts = clean.split(" ").filter(Boolean);
  if (parts.length <= 1) return clean.slice(0, 17);
  const first = parts[0];
  const rest = parts.slice(1).filter((p) => !NAME_CONNECTORS.has(p));
  const second = rest[0] || parts[1];
  const combined = `${first} ${second}`;
  if (combined.length <= 18) return combined;
  return `${first} ${second.slice(0, Math.max(1, 16 - first.length))}.`;
}

export interface FlatReceiptPiece extends ReceiptPieceEntry {
  patient: string;
}

/**
 * Achata os grupos de pacientes em uma lista ordenada `#1..#N` de peças individuais,
 * garantindo 1 cartão com foto 3D própria para cada dente físico impresso na mesa.
 */
export function flattenReceiptPieces(groups: ReceiptPatientGroup[]): FlatReceiptPiece[] {
  const flat: FlatReceiptPiece[] = [];
  for (const grp of groups) {
    for (const piece of grp.pieces) {
      flat.push({ ...piece, patient: grp.patient });
    }
  }
  flat.sort((a, b) => a.mapNumber - b.mapNumber);
  return flat;
}

/**
 * Agrupa as peças posicionadas na mesa por paciente, mantendo numeração `#1..#N`
 * consistente com o desenho da mesa.
 */
export function groupPlateItemsByPatient(
  placed: PlacedItem[],
  metaById: Map<string, ReceiptModelMeta>,
  displayLabelById: Map<string, string>
): { groups: ReceiptPatientGroup[]; mapNumberById: Map<string, number> } {
  const mapNumberById = new Map<string, number>();
  const groupByKey = new Map<string, ReceiptPatientGroup>();
  const orderedGroups: ReceiptPatientGroup[] = [];

  placed.forEach((p, idx) => {
    const mapNumber = idx + 1;
    mapNumberById.set(p.id, mapNumber);

    const meta = metaById.get(p.id);
    const rawPatient = (meta?.patient || p.label || `MODELO ${mapNumber}`).trim().toUpperCase();
    const key = normalizePatientKey(rawPatient) || `MODELO_${mapNumber}`;
    const wtInfo = getWorkTypeBadgeInfo(meta?.workType);
    const mapTag = displayLabelById.get(p.id) || rawPatient;

    const entry: ReceiptPieceEntry = {
      mapNumber,
      id: p.id,
      mapTag,
      fileName: meta?.fileName || p.label,
      teeth: meta?.teeth || null,
      arch: meta?.arch || null,
      workTypeLabel: wtInfo.label,
      orderCode: meta?.orderCode || null,
      clinic: meta?.clinic || null,
      placedW: Math.round(p.placedW * 10) / 10,
      placedD: Math.round(p.placedD * 10) / 10,
      angle: p.angle,
    };

    let grp = groupByKey.get(key);
    if (!grp) {
      grp = {
        patient: rawPatient,
        count: 0,
        workCountLabel: "",
        clinics: [],
        orderCodes: [],
        pieces: [],
      };
      groupByKey.set(key, grp);
      orderedGroups.push(grp);
    }

    grp.pieces.push(entry);
    grp.count = grp.pieces.length;
    grp.workCountLabel = grp.count === 1 ? "1 TRABALHO" : `${grp.count} TRABALHOS`;

    if (entry.clinic && !grp.clinics.includes(entry.clinic)) {
      grp.clinics.push(entry.clinic);
    }
    if (entry.orderCode && !grp.orderCodes.includes(entry.orderCode)) {
      grp.orderCodes.push(entry.orderCode);
    }
  });

  return { groups: orderedGroups, mapNumberById };
}

/**
 * Desenha o mapa real da mesa diretamente em um retângulo `(ox, oy, boxW, boxH)` de um Canvas P&B
 * em resolução nativa 203 dpi (sem reduzir depois!), garantindo nomes GIGANTES e super nítidos
 * mesmo para pessoas com visão reduzida!
 */
export function drawMonochromePlateMapOnCtx(
  ctx: CanvasRenderingContext2D,
  params: {
    x: number;
    y: number;
    width: number;
    height: number;
    plateW: number;
    plateD: number;
    margin: number;
    placed: PlacedItem[];
    displayLabelById: Map<string, string>;
    mapNumberById: Map<string, number>;
    rotateVertical?: boolean;
  }
) {
  const { x, y, width, height, plateW, plateD, margin, placed, displayLabelById, mapNumberById } =
    params;
  if (!(plateW > 0 && plateD > 0 && width > 20 && height > 20)) return;

  const rotate90 = Boolean(params.rotateVertical && plateW > plateD);
  const effW = rotate90 ? plateD : plateW;
  const effD = rotate90 ? plateW : plateD;

  const frontBarH = 26;
  const pad = 6;
  const availW = width - pad * 2;
  const availH = height - pad * 2 - frontBarH - 6;
  const scale = Math.min(availW / effW, availH / effD);
  const drawW = effW * scale;
  const drawH = effD * scale;
  const ox = x + (width - drawW) / 2;
  const oy = y + pad + (availH - drawH) / 2;

  // Fundo branco limpo
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(x, y, width, height);

  // Padrão de hachura leve P&B puro (contraste alto sem escurecer atrás do nome!)
  const hatchCanvas = document.createElement("canvas");
  hatchCanvas.width = 12;
  hatchCanvas.height = 12;
  const hctx = hatchCanvas.getContext("2d");
  if (hctx) {
    hctx.fillStyle = "#ffffff";
    hctx.fillRect(0, 0, 12, 12);
    hctx.strokeStyle = "#000000";
    hctx.lineWidth = 1.2;
    hctx.beginPath();
    hctx.moveTo(-2, 12);
    hctx.lineTo(12, -2);
    hctx.moveTo(0, 14);
    hctx.lineTo(14, 0);
    hctx.stroke();
  }
  const hatchPattern = ctx.createPattern(hatchCanvas, "repeat");

  const toCanvasXY = (mx: number, my: number): { cx: number; cy: number } => {
    if (!rotate90) {
      return { cx: ox + mx * scale, cy: oy + my * scale };
    }
    return { cx: ox + my * scale, cy: oy + (plateW - mx) * scale };
  };

  // Borda externa grossa da mesa
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 3.5;
  ctx.strokeRect(ox, oy, drawW, drawH);

  // Margem útil tracejada discreta
  if (margin > 0) {
    ctx.save();
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 1.2;
    ctx.setLineDash([5, 5]);
    ctx.strokeRect(
      ox + margin * scale,
      oy + margin * scale,
      (effW - margin * 2) * scale,
      (effD - margin * 2) * scale
    );
    ctx.restore();
  }

  // Passo 1: desenha TODAS as silhuetas reais dos STLs
  const labels: Array<{ cx: number; cy: number; num: number; shortName: string }> = [];

  for (const p of placed) {
    const num = mapNumberById.get(p.id) || 1;
    const rawTag = (displayLabelById.get(p.id) || p.label || `M${num}`).trim();
    const shortName = shortMapLabel(rawTag);
    const pix = p.pix;

    let sumX = 0;
    let sumY = 0;
    let cnt = 0;

    if (pix && pix.cells.length > 0) {
      const stepPx = pix.cell * scale;
      ctx.fillStyle = hatchPattern || "#ffffff";
      for (let j = 0; j < pix.h; j++) {
        const row = j * pix.w;
        let i = 0;
        while (i < pix.w) {
          if (!pix.cells[row + i]) {
            i++;
            continue;
          }
          const start = i;
          while (i < pix.w && pix.cells[row + i]) {
            sumX += p.x + (i + 0.5) * pix.cell;
            sumY += p.y + (j + 0.5) * pix.cell;
            cnt++;
            i++;
          }
          const runLen = i - start;
          if (!rotate90) {
            ctx.fillRect(
              ox + (p.x + start * pix.cell) * scale,
              oy + (p.y + j * pix.cell) * scale,
              runLen * stepPx + 0.5,
              stepPx + 0.5
            );
          } else {
            const topY = oy + (plateW - (p.x + i * pix.cell)) * scale;
            ctx.fillRect(
              ox + (p.y + j * pix.cell) * scale,
              topY,
              stepPx + 0.5,
              runLen * stepPx + 0.5
            );
          }
        }
      }

      // Contorno externo preto bem marcado
      ctx.fillStyle = "#000000";
      const borderPx = Math.max(2.8, stepPx * 1.15);
      for (let j = 0; j < pix.h; j++) {
        const row = j * pix.w;
        for (let i = 0; i < pix.w; i++) {
          if (!pix.cells[row + i]) continue;
          const isEdge =
            i === 0 ||
            j === 0 ||
            i === pix.w - 1 ||
            j === pix.h - 1 ||
            !pix.cells[row + i - 1] ||
            !pix.cells[row + i + 1] ||
            !pix.cells[row - pix.w + i] ||
            !pix.cells[row + pix.w + i];
          if (!isEdge) continue;
          const pt = toCanvasXY(p.x + (i + 0.5) * pix.cell, p.y + (j + 0.5) * pix.cell);
          ctx.fillRect(pt.cx - borderPx / 2, pt.cy - borderPx / 2, borderPx, borderPx);
        }
      }
    } else {
      const a = toCanvasXY(p.x, p.y);
      const b = toCanvasXY(p.x + p.placedW, p.y + p.placedD);
      const rx = Math.min(a.cx, b.cx);
      const ry = Math.min(a.cy, b.cy);
      const rw = Math.abs(b.cx - a.cx);
      const rh = Math.abs(b.cy - a.cy);
      ctx.fillStyle = hatchPattern || "#ffffff";
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 3;
      ctx.strokeRect(rx, ry, rw, rh);
      sumX = p.x + p.placedW * 0.5;
      sumY = p.y + p.placedD * 0.5;
      cnt = 1;
    }

    const massX = cnt > 0 ? sumX / cnt : p.x + p.placedW * 0.5;
    const massY = cnt > 0 ? sumY / cnt : p.y + p.placedD * 0.5;
    const cPt = toCanvasXY(massX, massY);
    labels.push({ cx: cPt.cx, cy: cPt.cy, num, shortName });
  }

  // Passo 2: etiquetas GRANDES P&B (fundo branco puro + borda preta grossa + fonte extragrande!)
  const fontSize = Math.max(22, Math.min(30, Math.round(drawW / (placed.length >= 10 ? 28 : 23))));
  ctx.font = `900 ${fontSize}px Arial, Helvetica, sans-serif`;

  const pills = labels.map((lb) => {
    const text = `${lb.num} ${lb.shortName}`;
    const tw = ctx.measureText(text).width;
    const pillPadX = 10;
    const pillW = Math.min(drawW - 10, Math.max(66, tw + pillPadX * 2));
    const pillH = fontSize + 12;
    const cx = Math.max(ox + pillW / 2 + 4, Math.min(ox + drawW - pillW / 2 - 4, lb.cx));
    const cy = Math.max(oy + pillH / 2 + 4, Math.min(oy + drawH - pillH / 2 - 4, lb.cy));
    return { text, pillW, pillH, cx, cy, origX: cx, origY: cy };
  });

  // Ajuste suave anti-sobreposição: se duas etiquetas ficarem encostadas, afasta alguns pixels
  // sem sair da chapa para que TODOS os nomes fiquem 100% legíveis!
  for (let iter = 0; iter < 6; iter++) {
    for (let a = 0; a < pills.length; a++) {
      for (let b = a + 1; b < pills.length; b++) {
        const pa = pills[a];
        const pb = pills[b];
        const overlapX = (pa.pillW + pb.pillW) / 2 + 4 - Math.abs(pa.cx - pb.cx);
        const overlapY = (pa.pillH + pb.pillH) / 2 + 4 - Math.abs(pa.cy - pb.cy);
        if (overlapX > 0 && overlapY > 0) {
          const push = Math.min(overlapY / 2 + 1, 10);
          if (pa.cy <= pb.cy) {
            pa.cy -= push;
            pb.cy += push;
          } else {
            pa.cy += push;
            pb.cy -= push;
          }
          // Mantém dentro da chapa e próximo à peça original
          pa.cy = Math.max(
            oy + pa.pillH / 2 + 4,
            Math.min(oy + drawH - pa.pillH / 2 - 4, Math.max(pa.origY - 26, Math.min(pa.origY + 26, pa.cy)))
          );
          pb.cy = Math.max(
            oy + pb.pillH / 2 + 4,
            Math.min(oy + drawH - pb.pillH / 2 - 4, Math.max(pb.origY - 26, Math.min(pb.origY + 26, pb.cy)))
          );
        }
      }
    }
  }

  for (const p of pills) {
    const px = p.cx - p.pillW / 2;
    const py = p.cy - p.pillH / 2;
    const r = 8;

    ctx.beginPath();
    ctx.moveTo(px + r, py);
    ctx.lineTo(px + p.pillW - r, py);
    ctx.arcTo(px + p.pillW, py, px + p.pillW, py + r, r);
    ctx.lineTo(px + p.pillW, py + p.pillH - r);
    ctx.arcTo(px + p.pillW, py + p.pillH, px + p.pillW - r, py + p.pillH, r);
    ctx.lineTo(px + r, py + p.pillH);
    ctx.arcTo(px, py + p.pillH, px, py + p.pillH - r, r);
    ctx.lineTo(px, py + r);
    ctx.arcTo(px, py, px + r, py, r);
    ctx.closePath();

    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = "#000000";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(p.text, p.cx, p.cy + 1, p.pillW - 10);
  }

  // Faixa FRENTE compacta e inequívoca logo abaixo da chapa
  const barW = Math.min(drawW, Math.max(220, drawW * 0.55));
  const barX = ox + (drawW - barW) / 2;
  const barY = oy + drawH + 5;
  ctx.fillStyle = "#000000";
  ctx.fillRect(barX, barY, barW, frontBarH);
  ctx.fillStyle = "#ffffff";
  ctx.font = "900 17px Arial, Helvetica, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(
    rotate90 ? "DIREITA = FRENTE DA IMPRESSORA ▶" : "▲ FRENTE DA IMPRESSORA ▲",
    barX + barW / 2,
    barY + frontBarH / 2 + 1
  );
}

/**
 * Renderiza o mapa real da mesa como PNG dataURL (usado na versão A4 e compatibilidade).
 */
export function renderMonochromePlateMapDataUrl(params: {
  plateW: number;
  plateD: number;
  margin: number;
  placed: PlacedItem[];
  displayLabelById: Map<string, string>;
  mapNumberById: Map<string, number>;
  rotateVertical?: boolean;
}): string | null {
  if (typeof document === "undefined") return null;
  const { plateW, plateD } = params;
  if (!(plateW > 0 && plateD > 0)) return null;

  const rotate90 = Boolean(params.rotateVertical && plateW > plateD);
  const effW = rotate90 ? plateD : plateW;
  const effD = rotate90 ? plateW : plateD;

  const canvasW = 1100;
  const canvasH = Math.ceil((canvasW * effD) / effW) + 46;
  const canvas = document.createElement("canvas");
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  drawMonochromePlateMapOnCtx(ctx, {
    x: 0,
    y: 0,
    width: canvasW,
    height: canvasH,
    ...params,
  });

  return canvas.toDataURL("image/png");
}

/**
 * Monta o documento HTML enxuto para impressão via Windows Spooler / PDF (80 mm ou A4).
 * Em 80 mm com `rotatedThermalDataUrl`, imprime o mesmíssimo bitmap deitado de 576 dots!
 */
export function buildThermalReceiptHtml(
  data: ThermalReceiptData,
  options?: { preRenderedThermalImageUrl?: string | null }
): string {
  const is80 = data.paperFormat === "80mm";

  // Em 80mm, se recebemos o bitmap exato (já deitado 90° em 576 dots), imprime direto 1:1 sem desperdiçar papel!
  if (is80 && options?.preRenderedThermalImageUrl) {
    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(data.printerName)} — Mesa ${data.plateIndex + 1}</title>
  <style>
    @page { size: 80mm auto; margin: 0mm; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #ffffff; }
    img { width: 72mm; height: auto; display: block; margin: 0 auto; image-rendering: crisp-edges; }
  </style>
</head>
<body>
  <img src="${options.preRenderedThermalImageUrl}" alt="Comanda da Mesa" />
</body>
</html>`;
  }

  const dateStr = data.printedAt.toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
  });
  const timeStr = data.printedAt.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const plateBadge =
    data.totalPlates > 1
      ? `MESA ${data.plateIndex + 1}/${data.totalPlates}`
      : `MESA ${data.plateIndex + 1}`;

  const visualMode: ReceiptVisualMode = data.visualMode ?? "map";
  const showPhotos = visualMode === "photos" || visualMode === "both";
  const showMap = visualMode === "map" || visualMode === "both";
  const flatPieces = showPhotos ? flattenReceiptPieces(data.patientGroups) : [];

  const toothCardsHtml = showPhotos
    ? flatPieces
        .map((piece) => {
          const imgUrl = data.toothImageById?.get(piece.id) || null;
          const badge = formatReceiptToothBadge(piece.teeth, piece.arch);
          const osStr = piece.orderCode ? `OS ${piece.orderCode}` : "";
          return `
            <div class="tooth-card">
              <div class="tooth-head">
                <span class="tooth-num">&#9744; #${piece.mapNumber}</span>
                ${badge ? `<span class="tooth-badge">${escapeHtml(badge)}</span>` : ""}
              </div>
              <div class="tooth-img-box">
                ${
                  imgUrl
                    ? `<img class="tooth-img" src="${imgUrl}" alt="Anatomia #${piece.mapNumber}" />`
                    : `<div class="tooth-empty">SEM 3D</div>`
                }
              </div>
              <div class="tooth-pat">${escapeHtml(compactPatientDisplayName(piece.patient))}</div>
              ${osStr ? `<div class="tooth-os">${escapeHtml(osStr)}</div>` : ""}
            </div>
          `;
        })
        .join("")
    : "";

  const patientRowsHtml = data.patientGroups
    .map((grp) => {
      const nums = grp.pieces.map((p) => p.mapNumber).join(",");
      return `
        <div class="pat-row">
          <span class="chk">&#9744;</span>
          <span class="nums">#${escapeHtml(nums)}</span>
          <span class="pat-name">${escapeHtml(grp.patient)}</span>
          <span class="pat-qty">${grp.count > 1 ? `×${grp.count}` : "1"}</span>
        </div>
      `;
    })
    .join("");

  const qrSvg =
    data.includeQrCode !== false
      ? generateQRCodeSvg(data.qrTargetUrl || "https://odontoprint.app/fila", is80 ? 112 : 128)
      : "";

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(data.printerName)} — ${escapeHtml(plateBadge)}</title>
  <style>
    @page {
      size: ${is80 ? "80mm auto" : "A4 portrait"};
      margin: ${is80 ? "0mm" : "10mm"};
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #000000;
      font-family: Arial, Helvetica, sans-serif;
    }
    .ticket {
      width: ${is80 ? "72mm" : "100%"};
      max-width: ${is80 ? "72mm" : "190mm"};
      margin: 0 auto;
      padding: ${is80 ? "2mm 1.5mm 4mm 1.5mm" : "4mm 2mm"};
    }
    .printer-head {
      background: #000000;
      color: #ffffff;
      padding: ${is80 ? "2.2mm 2mm" : "3.5mm 4mm"};
      border-radius: 1.8mm;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 2mm;
    }
    .printer-name {
      font-size: ${is80 ? "14pt" : "18pt"};
      font-weight: 900;
      text-transform: uppercase;
      line-height: 1.05;
    }
    .mesa-tag {
      font-size: ${is80 ? "8.5pt" : "11pt"};
      font-weight: 900;
      white-space: nowrap;
      border: 1.2px solid #ffffff;
      padding: 0.6mm 1.8mm;
      border-radius: 1mm;
    }
    .meta-bar {
      margin-top: 1.8mm;
      padding: 1.4mm 0;
      border-bottom: 2px solid #000000;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 1.5mm 4mm;
      font-size: ${is80 ? "9.5pt" : "11.5pt"};
      font-weight: 900;
    }
    .pat-list {
      margin-top: 1.8mm;
    }
    .pat-row {
      display: flex;
      align-items: center;
      gap: 1.8mm;
      padding: 1mm 0;
      border-bottom: 1px dotted #000000;
      font-size: ${is80 ? "11pt" : "13pt"};
      font-weight: 900;
    }
    .chk { font-size: ${is80 ? "12pt" : "14pt"}; line-height: 1; }
    .nums { font-family: Consolas, monospace; font-size: ${is80 ? "9.5pt" : "11pt"}; }
    .pat-name { flex: 1; word-break: break-word; }
    .pat-qty {
      background: #000000;
      color: #ffffff;
      padding: 0.4mm 1.8mm;
      border-radius: 1mm;
      font-size: ${is80 ? "9pt" : "10.5pt"};
    }
    .map-wrap {
      margin-top: 2mm;
      border: 1.5px solid #000000;
      border-radius: 1.5mm;
      padding: 1mm;
    }
    .map-img { width: 100%; height: auto; display: block; image-rendering: crisp-edges; }
    .tooth-grid {
      margin-top: 2.5mm;
      display: grid;
      grid-template-columns: ${is80 ? "repeat(2, minmax(0, 1fr))" : "repeat(3, minmax(0, 1fr))"};
      gap: ${is80 ? "1.6mm" : "3mm"};
    }
    .tooth-card {
      border: 1.8px solid #000000;
      border-radius: 1.6mm;
      padding: ${is80 ? "1.2mm" : "2.2mm"};
      background: #ffffff;
      display: flex;
      flex-direction: column;
      align-items: stretch;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .tooth-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1mm;
      border-bottom: 1px solid #000000;
      padding-bottom: ${is80 ? "0.8mm" : "1.2mm"};
      margin-bottom: ${is80 ? "1mm" : "1.4mm"};
    }
    .tooth-num {
      font-family: Consolas, monospace;
      font-size: ${is80 ? "8.5pt" : "10.5pt"};
      font-weight: 900;
    }
    .tooth-badge {
      background: #000000;
      color: #ffffff;
      padding: 0.3mm 1.5mm;
      border-radius: 0.8mm;
      font-size: ${is80 ? "8pt" : "10pt"};
      font-weight: 900;
      white-space: nowrap;
    }
    .tooth-img-box {
      width: 100%;
      aspect-ratio: 1 / 1;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #ffffff;
      overflow: hidden;
    }
    .tooth-img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
    }
    .tooth-empty {
      width: 100%;
      height: 100%;
      border: 1.2px dashed #000000;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: ${is80 ? "8pt" : "10pt"};
      font-weight: 900;
    }
    .tooth-pat {
      margin-top: ${is80 ? "1mm" : "1.4mm"};
      padding-top: ${is80 ? "0.6mm" : "1mm"};
      border-top: 1px dotted #000000;
      font-size: ${is80 ? "8.5pt" : "10.5pt"};
      font-weight: 900;
      text-align: center;
      line-height: 1.15;
      word-break: break-word;
    }
    .tooth-os {
      font-size: ${is80 ? "7pt" : "8.5pt"};
      font-weight: 700;
      text-align: center;
      margin-top: 0.4mm;
    }
    .bottom-row {
      margin-top: 2mm;
      padding-top: 1.8mm;
      border-top: 1.5px dashed #000000;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 3mm;
    }
    .checks {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 1.5mm 3mm;
      font-size: ${is80 ? "9.5pt" : "11pt"};
      font-weight: 900;
    }
    .qr-caption {
      font-size: ${is80 ? "7.5pt" : "9pt"};
      font-weight: 700;
      margin-top: 1.5mm;
    }
  </style>
</head>
<body>
  <div class="ticket">
    <div class="printer-head">
      <div class="printer-name">${escapeHtml(data.printerName)}</div>
      <div class="mesa-tag">${escapeHtml(plateBadge)} · ${data.totalPieces} pc</div>
    </div>

    <div class="meta-bar">
      ${data.completionLabel ? `<span>FIM: ${escapeHtml(data.completionLabel)}</span>` : ""}
      <span>${escapeHtml(dateStr)} ${escapeHtml(timeStr)}</span>
      ${data.resin?.trim() ? `<span>RESINA: ${escapeHtml(data.resin.trim())}</span>` : ""}
      ${data.operator?.trim() ? `<span>OP: ${escapeHtml(data.operator.trim())}</span>` : ""}
    </div>

    ${data.notes?.trim() ? `<div style="margin-top:1.5mm;border:1.5px solid #000;padding:1mm 1.8mm;font-weight:900;font-size:${is80 ? "9.5pt" : "11pt"};">OBS: ${escapeHtml(data.notes.trim())}</div>` : ""}

    ${!showPhotos ? `<div class="pat-list">${patientRowsHtml}</div>` : ""}

    ${
      showPhotos && flatPieces.length > 0
        ? `<div class="tooth-grid">${toothCardsHtml}</div>`
        : ""
    }

    ${
      showMap && data.mapImageDataUrl
        ? `<div class="map-wrap"><img class="map-img" src="${data.mapImageDataUrl}" alt="Desenho da mesa" /></div>`
        : ""
    }

    <div class="bottom-row">
      <div>
        <div class="checks">
          <span>&#9744; Retir.</span>
          <span>&#9744; Lav.</span>
          <span>&#9744; Cura</span>
          <span>&#9744; CQ</span>
        </div>
        <div class="qr-caption">
          ${data.hasLinkedBatch ? "Bipe QR: 1º Fila · 2º Resina · 3º Fim" : "Bipe QR p/ abrir o sistema"}
        </div>
      </div>
      ${qrSvg ? `<div>${qrSvg}</div>` : ""}
    </div>
  </div>
</body>
</html>`;
}

/**
 * Imprime o HTML da comanda em um iframe oculto isolado (sem popup blocker).
 */
export function printReceiptHtml(html: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof document === "undefined") {
      reject(new Error("Impressão disponível apenas no navegador."));
      return;
    }

    const iframe = document.createElement("iframe");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    iframe.style.visibility = "hidden";
    iframe.setAttribute("aria-hidden", "true");
    document.body.appendChild(iframe);

    const cleanup = () => {
      setTimeout(() => {
        try {
          iframe.remove();
        } catch {
          //
        }
      }, 1000);
    };

    try {
      const doc = iframe.contentWindow?.document;
      if (!doc || !iframe.contentWindow) {
        cleanup();
        reject(new Error("Não foi possível iniciar o documento de impressão."));
        return;
      }

      doc.open();
      doc.write(html);
      doc.close();

      const runPrint = () => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
          cleanup();
          resolve();
        } catch (err) {
          cleanup();
          reject(err);
        }
      };

      const imgs = Array.from(doc.images);
      if (imgs.length === 0) {
        setTimeout(runPrint, 120);
      } else {
        let pending = imgs.length;
        let done = false;
        const finishOne = () => {
          pending--;
          if (pending <= 0 && !done) {
            done = true;
            setTimeout(runPrint, 80);
          }
        };
        imgs.forEach((img) => {
          if (img.complete) finishOne();
          else {
            img.onload = finishOne;
            img.onerror = finishOne;
          }
        });
        setTimeout(() => {
          if (!done) {
            done = true;
            runPrint();
          }
        }, 1200);
      }
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}
