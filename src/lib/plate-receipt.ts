/**
 * Gerador de Comanda / Ficha de Mesa otimizada para impressora térmica 80 mm
 * (Bematech MP-4200 TH — 203 dpi, largura útil 72 mm, guilhotina automática)
 * e também para folha A4.
 *
 * Agrupa os modelos por paciente (ex.: "PACIENTE: JAMILE — 3 TRABALHOS"),
 * renderiza o desenho real da mesa em preto-e-branco de alto contraste
 * (com silhuetas exatas, numeração e nomes) e imprime via iframe isolado
 * sem popup blocker e sem interferir no tema escuro da aplicação.
 */

import type { PlacedItem } from "./plate-nesting";
import { getWorkTypeBadgeInfo } from "./parse-filename";
import { generateQRCodeSvg } from "./qrcode";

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
  mapImageDataUrl: string | null;
  mapRotatedVertical: boolean;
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
 * Renderiza o mapa real da mesa em P&B de altíssimo contraste otimizado para cabeça térmica 203 dpi
 * (Bematech MP-4200 TH): silhuetas reais dos STLs com hachura limpa, contorno preto grosso e
 * etiquetas brancas com borda preta `#1 NOME` 100% legíveis no papel térmico!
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
  const { plateW, plateD, margin, placed, displayLabelById, mapNumberById } = params;
  if (!(plateW > 0 && plateD > 0)) return null;

  // Em bobina 80 mm (largura fixa 72 mm, altura livre), girar a chapa horizontal em 90° deixa o desenho ~2,5x maior!
  const rotate90 = Boolean(params.rotateVertical && plateW > plateD);
  const effW = rotate90 ? plateD : plateW;
  const effD = rotate90 ? plateW : plateD;

  // 1152 px de largura = 2x supersampling dos 576 dots da Bematech MP-4200 TH (203 dpi) -> nitidez cirúrgica!
  const canvasW = 1152;
  const padLeft = 28;
  const padRight = 28;
  const padTop = 44;
  const padBottom = 56;
  const availW = canvasW - padLeft - padRight;
  const scale = availW / effW;
  const drawW = effW * scale;
  const drawH = effD * scale;
  const canvasH = Math.ceil(padTop + drawH + padBottom);

  const canvas = document.createElement("canvas");
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // Fundo branco puro (zero tinta térmica desperdiçada)
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvasW, canvasH);

  const ox = (canvasW - drawW) / 2;
  const oy = padTop;

  // Padrão de hachura diagonal P&B puro (evita cinza borrado na impressora térmica!)
  const hatchCanvas = document.createElement("canvas");
  hatchCanvas.width = 14;
  hatchCanvas.height = 14;
  const hctx = hatchCanvas.getContext("2d");
  if (hctx) {
    hctx.fillStyle = "#ffffff";
    hctx.fillRect(0, 0, 14, 14);
    hctx.strokeStyle = "#000000";
    hctx.lineWidth = 1.6;
    hctx.beginPath();
    hctx.moveTo(-2, 14);
    hctx.lineTo(14, -2);
    hctx.moveTo(0, 16);
    hctx.lineTo(16, 0);
    hctx.stroke();
  }
  const hatchPattern = ctx.createPattern(hatchCanvas, "repeat");

  // Converte coordenada da mesa original (mx, my) em pixels do canvas (respeitando rotação 90° se vertical)
  // Quando rotate90=true: giramos 90° anti-horário para que a borda FRENTE (my = plateD) fique à DIREITA,
  // ou 90° horário para FRENTE ficar à ESQUERDA — vamos manter padrão intuitivo:
  // mx (0..plateW) vai de CIMA para BAIXO; my (0..plateD) vai da ESQUERDA (fundo) para DIREITA (frente)!
  const toCanvasXY = (mx: number, my: number): { x: number; y: number } => {
    if (!rotate90) {
      return { x: ox + mx * scale, y: oy + my * scale };
    }
    return { x: ox + my * scale, y: oy + (plateW - mx) * scale };
  };

  // Grade sutil pontilhada a cada 25 mm (referência visual sem poluir)
  ctx.save();
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 8]);
  for (let gx = 25; gx < plateW; gx += 25) {
    const a = toCanvasXY(gx, 0);
    const b = toCanvasXY(gx, plateD);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  for (let gy = 25; gy < plateD; gy += 25) {
    const a = toCanvasXY(0, gy);
    const b = toCanvasXY(plateW, gy);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.restore();

  // Borda externa da chapa (preto sólido 4 px)
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 4;
  ctx.strokeRect(ox, oy, drawW, drawH);

  // Margem útil tracejada
  if (margin > 0) {
    ctx.save();
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(
      ox + margin * scale,
      oy + margin * scale,
      (effW - margin * 2) * scale,
      (effD - margin * 2) * scale
    );
    ctx.restore();
  }

  // Cota superior com dimensões da chapa
  ctx.fillStyle = "#000000";
  ctx.font = "bold 24px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(
    `CHAPA ${plateW} x ${plateD} mm${rotate90 ? " (VISTA VERTICAL)" : ""}`,
    canvasW / 2,
    22
  );

  // Indicador nítido de FRENTE da impressora
  if (!rotate90) {
    const barW = Math.min(340, drawW * 0.52);
    const barH = 34;
    const barX = ox + (drawW - barW) / 2;
    const barY = oy + drawH + 8;
    ctx.fillStyle = "#000000";
    ctx.fillRect(barX, barY, barW, barH);
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 22px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("▲ FRENTE DA IMPRESSORA ▲", barX + barW / 2, barY + barH / 2 + 1);
  } else {
    // Em vista vertical, a borda DIREITA é a FRENTE da impressora (my = plateD)
    const barW = Math.min(460, drawW * 0.92);
    const barH = 34;
    const barX = ox + (drawW - barW) / 2;
    const barY = oy + drawH + 10;
    ctx.fillStyle = "#000000";
    ctx.fillRect(barX, barY, barW, barH);
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 20px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("LADO DIREITO = FRENTE DA IMPRESSORA ▶", barX + barW / 2, barY + barH / 2 + 1);
  }

  // Primeiro passo: desenha TODAS as silhuetas reais dos modelos (hachura + contorno preto grosso)
  const labelPositions: Array<{ cx: number; cy: number; num: number; tag: string }> = [];

  for (const p of placed) {
    const num = mapNumberById.get(p.id) || 1;
    const rawTag = (displayLabelById.get(p.id) || p.label || `M${num}`).trim();
    const pix = p.pix;

    let sumX = 0;
    let sumY = 0;
    let cnt = 0;

    if (pix && pix.cells.length > 0) {
      const stepPx = pix.cell * scale;

      // Preenchimento em hachura P&B limpa (zero cinza borrado!)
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
              runLen * stepPx + 0.6,
              stepPx + 0.6
            );
          } else {
            const topY = oy + (plateW - (p.x + i * pix.cell)) * scale;
            ctx.fillRect(
              ox + (p.y + j * pix.cell) * scale,
              topY,
              stepPx + 0.6,
              runLen * stepPx + 0.6
            );
          }
        }
      }

      // Contorno externo preto grosso para separar nitidamente cada arcada encaixada
      ctx.fillStyle = "#000000";
      const borderPx = Math.max(3.6, stepPx * 1.15);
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
          ctx.fillRect(pt.x - borderPx / 2, pt.y - borderPx / 2, borderPx, borderPx);
        }
      }
    } else {
      const a = toCanvasXY(p.x, p.y);
      const b = toCanvasXY(p.x + p.placedW, p.y + p.placedD);
      const rx = Math.min(a.x, b.x);
      const ry = Math.min(a.y, b.y);
      const rw = Math.abs(b.x - a.x);
      const rh = Math.abs(b.y - a.y);
      ctx.fillStyle = hatchPattern || "#ffffff";
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 4;
      ctx.strokeRect(rx, ry, rw, rh);
      sumX = p.x + p.placedW * 0.5;
      sumY = p.y + p.placedD * 0.5;
      cnt = 1;
    }

    const massX = cnt > 0 ? sumX / cnt : p.x + p.placedW * 0.5;
    const massY = cnt > 0 ? sumY / cnt : p.y + p.placedD * 0.5;
    const cPt = toCanvasXY(massX, massY);
    labelPositions.push({ cx: cPt.x, cy: cPt.y, num, tag: rawTag });
  }

  // Segundo passo: desenha etiquetas P&B em alto contraste POR CIMA de todas as silhuetas
  const fontSize = placed.length >= 10 ? 23 : 26;
  ctx.font = `900 ${fontSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;

  for (const lb of labelPositions) {
    // Formato compacto ultra legível: "#1 RAYSSA" ou "#1 RAYSSA · 16"
    const shortText = `#${lb.num} ${lb.tag}`.slice(0, 18);
    const tw = ctx.measureText(shortText).width;
    const padX = 14;
    const pillW = Math.max(76, tw + padX * 2);
    const pillH = fontSize + 16;

    const clampedX = Math.max(ox + pillW / 2 + 6, Math.min(ox + drawW - pillW / 2 - 6, lb.cx));
    const clampedY = Math.max(oy + pillH / 2 + 6, Math.min(oy + drawH - pillH / 2 - 6, lb.cy));
    const px = clampedX - pillW / 2;
    const py = clampedY - pillH / 2;
    const r = pillH / 2;

    // Caixa branca pura com borda preta grossa (leitura perfeita em 203 dpi!)
    ctx.beginPath();
    ctx.moveTo(px + r, py);
    ctx.lineTo(px + pillW - r, py);
    ctx.arcTo(px + pillW, py, px + pillW, py + r, r);
    ctx.lineTo(px + pillW, py + pillH - r);
    ctx.arcTo(px + pillW, py + pillH, px + pillW - r, py + pillH, r);
    ctx.lineTo(px + r, py + pillH);
    ctx.arcTo(px, py + pillH, px, py + pillH - r, r);
    ctx.lineTo(px, py + r);
    ctx.arcTo(px, py, px + r, py, r);
    ctx.closePath();

    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 3.5;
    ctx.stroke();

    ctx.fillStyle = "#000000";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(shortText, clampedX, clampedY + 1);
  }

  return canvas.toDataURL("image/png");
}

/**
 * Monta o documento HTML autocontido pronto para envio direto à Bematech MP-4200 TH (80 mm)
 * ou folha A4, com design térmico P&B limpo, nítido e sem desperdício de papel.
 */
export function buildThermalReceiptHtml(data: ThermalReceiptData): string {
  const is80 = data.paperFormat === "80mm";
  const dateStr = data.printedAt.toLocaleDateString("pt-BR");
  const timeStr = data.printedAt.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const plateBadge =
    data.totalPlates > 1 ? `MESA ${data.plateIndex + 1} DE ${data.totalPlates}` : `MESA ${data.plateIndex + 1}`;

  const patientBlocksHtml = data.patientGroups
    .map((grp) => {
      const metaBits: string[] = [];
      if (grp.orderCodes.length > 0) metaBits.push(`OS ${grp.orderCodes.join(", ")}`);
      if (grp.clinics.length > 0) metaBits.push(grp.clinics.join(" / "));

      const piecesHtml = grp.pieces
        .map((pc) => {
          const detailParts: string[] = [];
          if (pc.teeth) detailParts.push(`Dentes ${pc.teeth}`);
          if (pc.arch) detailParts.push(pc.arch);
          detailParts.push(pc.workTypeLabel);
          const detailLine = detailParts.join(" · ");
          return `
            <div class="piece-row">
              <span class="chk">&#9744;</span>
              <span class="num">#${pc.mapNumber}</span>
              <span class="piece-info">
                <strong>${escapeHtml(detailLine)}</strong>
                <span class="dims">${pc.placedW}×${pc.placedD}mm</span>
              </span>
            </div>
          `;
        })
        .join("");

      return `
        <div class="patient-card">
          <div class="patient-head">
            <div class="patient-name">PACIENTE: ${escapeHtml(grp.patient)}</div>
            <div class="patient-count">${escapeHtml(grp.workCountLabel)}</div>
          </div>
          ${metaBits.length > 0 ? `<div class="patient-meta">${escapeHtml(metaBits.join(" · "))}</div>` : ""}
          <div class="piece-list">${piecesHtml}</div>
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
  <title>OdontoPrint — ${escapeHtml(plateBadge)} (${escapeHtml(data.printerName)})</title>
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
      font-family: "Segoe UI", Arial, Helvetica, sans-serif;
    }
    .ticket {
      width: ${is80 ? "72mm" : "100%"};
      max-width: ${is80 ? "72mm" : "190mm"};
      margin: 0 auto;
      padding: ${is80 ? "2.5mm 1.5mm 6mm 1.5mm" : "4mm 2mm"};
      background: #ffffff;
      color: #000000;
    }
    .brand-box {
      background: #000000;
      color: #ffffff;
      text-align: center;
      padding: ${is80 ? "2.6mm 2mm" : "4mm 3mm"};
      border-radius: 2mm;
    }
    .brand-title {
      font-size: ${is80 ? "18pt" : "22pt"};
      font-weight: 900;
      letter-spacing: 1.8px;
      line-height: 1.05;
      margin: 0;
    }
    .brand-sub {
      font-size: ${is80 ? "7.2pt" : "9.5pt"};
      font-weight: 700;
      letter-spacing: 0.9px;
      margin-top: 1mm;
      text-transform: uppercase;
    }
    .mesa-strip {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border: 1.5px solid #000000;
      border-radius: 1.5mm;
      padding: 1.4mm 2mm;
      margin-top: 2mm;
      font-size: ${is80 ? "8.5pt" : "10.5pt"};
      font-weight: 900;
    }
    .info-grid {
      margin-top: 2mm;
      border-top: 1px dashed #000000;
      border-bottom: 1px dashed #000000;
      padding: 1.8mm 0;
      font-size: ${is80 ? "8pt" : "10pt"};
      line-height: 1.42;
    }
    .info-row {
      display: flex;
      justify-content: space-between;
      gap: 2mm;
    }
    .info-label {
      font-weight: 700;
      text-transform: uppercase;
      white-space: nowrap;
    }
    .info-val {
      font-weight: 900;
      text-align: right;
      word-break: break-word;
    }
    .notes-box {
      margin-top: 1.8mm;
      border: 1.5px solid #000000;
      padding: 1.4mm 2mm;
      font-size: ${is80 ? "8pt" : "9.5pt"};
      font-weight: 700;
      border-radius: 1.2mm;
    }
    .section-title {
      margin-top: 2.6mm;
      margin-bottom: 1.5mm;
      font-size: ${is80 ? "8.5pt" : "10.5pt"};
      font-weight: 900;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      border-bottom: 2px solid #000000;
      padding-bottom: 0.8mm;
      display: flex;
      justify-content: space-between;
    }
    .patient-card {
      border: 1.4px solid #000000;
      border-radius: 1.5mm;
      padding: 1.5mm 1.8mm;
      margin-bottom: 1.8mm;
      page-break-inside: avoid;
    }
    .patient-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 1.5mm;
    }
    .patient-name {
      font-size: ${is80 ? "8.6pt" : "10.5pt"};
      font-weight: 900;
      line-height: 1.2;
      word-break: break-word;
    }
    .patient-count {
      background: #000000;
      color: #ffffff;
      font-size: ${is80 ? "7pt" : "8.5pt"};
      font-weight: 900;
      padding: 0.6mm 1.6mm;
      border-radius: 1mm;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .patient-meta {
      font-size: ${is80 ? "7pt" : "8.5pt"};
      font-weight: 700;
      margin-top: 0.6mm;
      padding-bottom: 0.8mm;
      border-bottom: 1px dotted #000000;
    }
    .piece-list {
      margin-top: 1mm;
    }
    .piece-row {
      display: flex;
      align-items: baseline;
      gap: 1.2mm;
      font-size: ${is80 ? "7.8pt" : "9.5pt"};
      line-height: 1.35;
      padding: 0.3mm 0;
    }
    .chk {
      font-size: ${is80 ? "9.5pt" : "11pt"};
      line-height: 1;
      flex-shrink: 0;
    }
    .num {
      font-family: Consolas, "Courier New", monospace;
      font-weight: 900;
      flex-shrink: 0;
    }
    .piece-info {
      display: flex;
      justify-content: space-between;
      flex: 1;
      gap: 1.5mm;
      flex-wrap: wrap;
    }
    .dims {
      font-family: Consolas, "Courier New", monospace;
      font-size: ${is80 ? "6.8pt" : "8.2pt"};
      font-weight: 700;
    }
    .map-wrap {
      margin-top: 1.5mm;
      border: 1.4px solid #000000;
      border-radius: 1.5mm;
      padding: 1.2mm;
      text-align: center;
      page-break-inside: avoid;
    }
    .map-img {
      width: 100%;
      height: auto;
      display: block;
      image-rendering: crisp-edges;
    }
    .checklist-box {
      margin-top: 2.4mm;
      border-top: 1.5px dashed #000000;
      padding-top: 2mm;
      font-size: ${is80 ? "7.6pt" : "9.2pt"};
      font-weight: 800;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 1.2mm 2mm;
    }
    .sig-area {
      margin-top: 3mm;
      font-size: ${is80 ? "7.6pt" : "9.2pt"};
      font-weight: 700;
      line-height: 1.9;
    }
    .sig-line {
      border-bottom: 1px solid #000000;
      display: inline-block;
      width: ${is80 ? "44mm" : "85mm"};
    }
    .footer-qr {
      margin-top: 2.5mm;
      padding-top: 2mm;
      border-top: 1px dashed #000000;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 2mm;
    }
    .footer-note {
      font-size: ${is80 ? "6.8pt" : "8.2pt"};
      font-weight: 700;
      line-height: 1.35;
    }
    .cut-line {
      margin-top: 3.5mm;
      text-align: center;
      font-size: 6.8pt;
      font-weight: 700;
      letter-spacing: 1px;
      border-top: 1px dashed #000000;
      padding-top: 1.2mm;
    }
  </style>
</head>
<body>
  <div class="ticket">
    <div class="brand-box">
      <div class="brand-title">ODONTOPRINT</div>
      <div class="brand-sub">Comanda de Mesa · Controle de Setor</div>
    </div>

    <div class="mesa-strip">
      <span>${escapeHtml(plateBadge)}</span>
      <span>${data.totalPieces} ${data.totalPieces === 1 ? "MODELO" : "MODELOS"} · ${data.patientGroups.length} ${data.patientGroups.length === 1 ? "PAC." : "PACS."}</span>
    </div>

    <div class="info-grid">
      <div class="info-row">
        <span class="info-label">Data / Hora:</span>
        <span class="info-val">${escapeHtml(dateStr)} às ${escapeHtml(timeStr)}</span>
      </div>
      <div class="info-row">
        <span class="info-label">Impressora:</span>
        <span class="info-val">${escapeHtml(data.printerName)}</span>
      </div>
      <div class="info-row">
        <span class="info-label">Chapa / Uso:</span>
        <span class="info-val">${data.plateW}×${data.plateD}mm · ${data.utilizationPct}%</span>
      </div>
      ${
        data.durationLabel
          ? `<div class="info-row">
        <span class="info-label">Previsao:</span>
        <span class="info-val">${escapeHtml(data.durationLabel)}${data.completionLabel ? ` (Fim ${escapeHtml(data.completionLabel)})` : ""}</span>
      </div>`
          : ""
      }
      ${
        data.sector?.trim()
          ? `<div class="info-row">
        <span class="info-label">Setor Destino:</span>
        <span class="info-val">${escapeHtml(data.sector.trim().toUpperCase())}</span>
      </div>`
          : ""
      }
      ${
        data.resin?.trim()
          ? `<div class="info-row">
        <span class="info-label">Resina:</span>
        <span class="info-val">${escapeHtml(data.resin.trim())}</span>
      </div>`
          : ""
      }
      ${
        data.operator?.trim()
          ? `<div class="info-row">
        <span class="info-label">Operador:</span>
        <span class="info-val">${escapeHtml(data.operator.trim())}</span>
      </div>`
          : ""
      }
    </div>

    ${data.notes?.trim() ? `<div class="notes-box">OBS: ${escapeHtml(data.notes.trim())}</div>` : ""}

    <div class="section-title">
      <span>Pacientes e Trabalhos</span>
      <span>${data.totalPieces} pc</span>
    </div>

    ${patientBlocksHtml}

    ${
      data.mapImageDataUrl
        ? `
      <div class="section-title">
        <span>Desenho Real da Mesa</span>
        <span>${data.mapRotatedVertical ? "Vertical" : "Horizontal"}</span>
      </div>
      <div class="map-wrap">
        <img class="map-img" src="${data.mapImageDataUrl}" alt="Desenho da mesa com todos os modelos" />
      </div>
    `
        : ""
    }

    <div class="checklist-box">
      <span>&#9744; Retirado da chapa</span>
      <span>&#9744; Lavagem IPA</span>
      <span>&#9744; Pos-cura UV</span>
      <span>&#9744; Conferido CQ</span>
    </div>

    <div class="sig-area">
      <div>Recebido por: <span class="sig-line"></span></div>
      <div>Hora entrega: <span class="sig-line"></span></div>
    </div>

    ${
      qrSvg
        ? `
      <div class="footer-qr">
        <div class="footer-note">
          <strong>ODONTOPRINT${data.batchNumber ? ` · MESA #${data.batchNumber}` : ""}</strong><br/>
          ${data.hasLinkedBatch ? "Bipe o QR p/ abrir, iniciar ou finalizar" : "Aponte a câmera para abrir o sistema"}<br/>
          ${escapeHtml(dateStr)} · ${escapeHtml(timeStr)}
        </div>
        <div>${qrSvg}</div>
      </div>
    `
        : ""
    }

    ${is80 ? `<div class="cut-line">✂ ODONTOPRINT · DESTAQUE AQUI ✂</div>` : ""}
  </div>
</body>
</html>`;
}

/**
 * Imprime o HTML da comanda em um iframe oculto isolado (sem popup blocker e sem
 * imprimir o resto da interface escura — perfeito para Bematech MP-4200 TH!).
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

      // Aguarda imagem do desenho da mesa decodificar completamente antes de abrir o spooler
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
