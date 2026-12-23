/**
 * Impressão Direta USB via Web Serial API para Bematech MP-4200 TH (e térmicas 80 mm ESC/POS).
 *
 * Design resumido de economia máxima de papel + legibilidade extrema:
 * - Modo padrão "DEITADA" (paisagem 90° na bobina de 80 mm -> cartão horizontal de 72 mm × ~17 cm!):
 *     • Sem logo gigante — destaque principal em fonte enorme para o NOME DA IMPRESSORA.
 *     • Somente essencial: FIM (só horário), Data/Hora, Resina.
 *     • Desenho real da mesa em ~1:2 de escala com nomes em fonte GIGANTE para leitura fácil.
 *     • Lista enxuta de pacientes com fonte bem grande (24–26px bold).
 *     • Checklist curto (Retir., Lav., Cura, CQ) + QR Code ISO/IEC 18004 grande (190×190 dots).
 * - Engenharia anti-overflow exclusiva p/ Bematech MP-4200 TH:
 *     • Bandas seguras de 24 linhas (1.736 bytes < buffer RX de 4 KB).
 *     • Handshake síncrono `GS r 1` (`1D 72 01`) a cada banda + espera final antes de fechar porta.
 */

import {
  compactPatientDisplayName,
  drawMonochromePlateMapOnCtx,
  flattenReceiptPieces,
  formatReceiptToothBadge,
  THERMAL_TOOTH_PHOTO_PX,
  type FlatReceiptPiece,
  type ReceiptVisualMode,
  type ThermalReceiptData,
} from "./plate-receipt";
import { drawToothRgbaOnCanvas, type RenderedToothImage } from "./tooth-anatomy-render";
import { generateQRCodeMatrix } from "./qrcode";

/** Largura útil nativa da cabeça térmica 80 mm (Bematech MP-4200 TH: 72 mm × 8 dots/mm = 576 dots). */
export const THERMAL_DOTS_WIDTH = 576;
export const THERMAL_BYTES_PER_ROW = THERMAL_DOTS_WIDTH / 8; // 72 bytes
/** 24 linhas × 72 bytes + 8 header = 1.736 bytes (sempre abaixo do buffer RX de 4 KB da MP-4200 TH!). */
export const SAFE_BAND_HEIGHT = 24;

const THERMAL_USB_FILTERS: Array<{ usbVendorId: number }> = [
  { usbVendorId: 0x0b1b }, // Bematech (MP-4200 TH = VID 0x0B1B, PID 0x0003)
  { usbVendorId: 0x20d1 }, // Elgin (i7 / i8 / i9)
  { usbVendorId: 0x04b8 }, // Epson (TM-T20 / TM-T88)
  { usbVendorId: 0x1dd4 }, // Daruma
  { usbVendorId: 0x0fe6 }, // Impressoras térmicas genéricas ICS/Kontron
];

interface WebSerialPort {
  open(options: {
    baudRate: number;
    dataBits?: number;
    stopBits?: number;
    parity?: "none" | "even" | "odd";
    bufferSize?: number;
    flowControl?: "none" | "hardware";
  }): Promise<void>;
  close(): Promise<void>;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
}

interface WebSerialNavigator {
  serial?: {
    getPorts(): Promise<WebSerialPort[]>;
    requestPort(options?: {
      filters?: Array<{ usbVendorId?: number; usbProductId?: number }>;
    }): Promise<WebSerialPort>;
  };
}

export function isWebSerialSupported(): boolean {
  if (typeof navigator === "undefined") return false;
  return Boolean((navigator as unknown as WebSerialNavigator).serial);
}

/**
 * Empacota um buffer RGBA (largura múltipla de 8, padrão 576 dots) em bandas seguras `GS v 0`
 * (24 linhas = 1.736 bytes cada — jamais estoura o buffer RX de 4 KB da Bematech MP-4200 TH!).
 */
export function encodeEscPosRasterBands(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { bandHeight?: number; threshold?: number; cutPaper?: boolean }
): { init: Uint8Array; bands: Uint8Array[]; footer: Uint8Array } {
  if (width <= 0 || width % 8 !== 0) {
    throw new Error(`Largura térmica inválida (${width}): precisa ser múltipla de 8 dots.`);
  }
  if (height <= 0) {
    throw new Error("Altura da imagem térmica inválida.");
  }

  const bytesPerRow = width / 8;
  const bandHeight = Math.max(8, Math.min(48, options?.bandHeight ?? SAFE_BAND_HEIGHT));
  const threshold = options?.threshold ?? 168;

  const init = new Uint8Array([0x1b, 0x40]); // ESC @
  const bands: Uint8Array[] = [];

  const xL = bytesPerRow & 0xff;
  const xH = (bytesPerRow >> 8) & 0xff;

  for (let startY = 0; startY < height; startY += bandHeight) {
    const rows = Math.min(bandHeight, height - startY);
    const yL = rows & 0xff;
    const yH = (rows >> 8) & 0xff;
    const packet = new Uint8Array(8 + rows * bytesPerRow);
    packet[0] = 0x1d;
    packet[1] = 0x76;
    packet[2] = 0x30;
    packet[3] = 0x00;
    packet[4] = xL;
    packet[5] = xH;
    packet[6] = yL;
    packet[7] = yH;

    let dst = 8;
    for (let r = 0; r < rows; r++) {
      const py = startY + r;
      const rowPixelBase = py * width * 4;
      for (let bx = 0; bx < bytesPerRow; bx++) {
        let byteVal = 0;
        const pxBase = rowPixelBase + bx * 32;
        for (let bit = 0; bit < 8; bit++) {
          const idx = pxBase + bit * 4;
          const luma = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
          if (luma < threshold) {
            byteVal |= 1 << (7 - bit);
          }
        }
        packet[dst++] = byteVal;
      }
    }
    bands.push(packet);
  }

  // Avança 6 linhas (~22 mm) para passar a lâmina da guilhotina e corta limpo (GS V 66 0)
  const footer =
    options?.cutPaper !== false
      ? new Uint8Array([0x1b, 0x64, 0x06, 0x1d, 0x56, 0x42, 0x00])
      : new Uint8Array([0x1b, 0x64, 0x05]);

  return { init, bands, footer };
}

export function encodeEscPosRasterPayload(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { bandHeight?: number; threshold?: number; cutPaper?: boolean }
): Uint8Array[] {
  const { init, bands, footer } = encodeEscPosRasterBands(rgba, width, height, options);
  return [init, ...bands, footer];
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.arcTo(x + w, y, x + w, y + rad, rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.arcTo(x + w, y + h, x + w - rad, y + h, rad);
  ctx.lineTo(x + rad, y + h);
  ctx.arcTo(x, y + h, x, y + h - rad, rad);
  ctx.lineTo(x, y + rad);
  ctx.arcTo(x, y, x + rad, y, rad);
  ctx.closePath();
}

/**
 * Desenha QR Code ISO/IEC 18004 P&B puro direto da matriz com zona de silêncio oficial de 4 módulos.
 */
function drawCrispQrCode(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  targetSize: number
) {
  const matrix = generateQRCodeMatrix(text);
  const n = matrix.length;
  const quiet = 4;
  const totalMods = n + quiet * 2;
  const modPx = Math.max(3, Math.floor(targetSize / totalMods));
  const actualSize = modPx * totalMods;
  const offX = x + Math.floor((targetSize - actualSize) / 2);
  const offY = y + Math.floor((targetSize - actualSize) / 2);

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(x, y, targetSize, targetSize);
  ctx.fillStyle = "#000000";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        ctx.fillRect(offX + (c + quiet) * modPx, offY + (r + quiet) * modPx, modPx, modPx);
      }
    }
  }
}

/** Gira um canvas horizontal `(W × 576)` em 90° horário para a cabeça térmica `(576 × W)`. */
function rotateCanvas90CW(src: HTMLCanvasElement): HTMLCanvasElement {
  const dst = document.createElement("canvas");
  dst.width = src.height; // 576 dots exatos da cabeça térmica!
  dst.height = src.width;
  const ctx = dst.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, dst.width, dst.height);
  ctx.translate(dst.width, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(src, 0, 0);
  return dst;
}

export interface LandscapePhotosLayout {
  pad: number;
  headerH: number;
  bodyY: number;
  bodyH: number;
  notesStripH: number;
  gridStartY: number;
  cardRows: number;
  cardCols: number;
  cardW: number;
  cardH: number;
  cardGap: number;
  headH: number;
  footH: number;
  innerPad: number;
  photoAvailW: number;
  photoAvailH: number;
  photosAreaW: number;
  photosGridW: number;
  rightColW: number;
  gap: number;
  totalW: number;
}

/**
 * Calcula a geometria exata da comanda térmica 80 mm DEITADA no modo Fotos 3D / Os dois,
 * garantindo foto 1:1 (>= 160×160 dots) mesmo com observação preenchida e largura mínima
 * confortável (>= 800 dots) para o cabeçalho jamais encostar no selo FIM HH:MM.
 */
export function computeLandscapePhotosLayout(params: {
  pieceCount: number;
  hasNotes: boolean;
  includeQr: boolean;
  showMap: boolean;
  mapColW: number;
}): LandscapePhotosLayout {
  const H = THERMAL_DOTS_WIDTH; // 576 dots = 72 mm
  const pad = params.hasNotes ? 8 : 10;
  const headerH = params.hasNotes ? 68 : 74;
  const bodyY = pad + headerH + 6;
  const bodyH = H - bodyY - pad;
  const notesStripH = params.hasNotes ? 20 : 0;
  const gridAvailH = bodyH - notesStripH;

  const count = Math.max(1, params.pieceCount);
  const cardRows = count <= 2 ? 1 : 2;
  const cardCols = Math.max(1, Math.ceil(count / cardRows));
  const cardGap = cardRows === 2 && params.hasNotes ? 6 : 10;
  const headH = cardRows === 2 && params.hasNotes ? 26 : 28;
  const footH = cardRows === 2 && params.hasNotes ? 28 : 32;
  const innerPad = 6;

  const cardW = cardRows === 1 ? (count === 1 ? 300 : 256) : 214;
  const cardH =
    cardRows === 1
      ? Math.min(268, gridAvailH)
      : Math.floor((gridAvailH - cardGap) / 2);

  const photoAvailW = cardW - innerPad * 2;
  const photoAvailH = cardH - (headH + 4) - (footH + 2);

  const rightColW = params.includeQr ? 224 : 188;
  const gap = 14;
  const photosGridW = cardCols * cardW + (cardCols - 1) * cardGap;

  const fixedOutsideW =
    pad + (params.showMap ? params.mapColW + gap : 0) + gap + rightColW + pad;
  const minTotalW = 800;
  const totalW = Math.max(minTotalW, fixedOutsideW + photosGridW);
  const photosAreaW = totalW - fixedOutsideW;

  const totalGridH = cardRows * cardH + (cardRows - 1) * cardGap;
  const gridStartY =
    bodyY + notesStripH + Math.max(0, Math.floor((gridAvailH - totalGridH) / 2));

  return {
    pad,
    headerH,
    bodyY,
    bodyH,
    notesStripH,
    gridStartY,
    cardRows,
    cardCols,
    cardW,
    cardH,
    cardGap,
    headH,
    footH,
    innerPad,
    photoAvailW,
    photoAvailH,
    photosAreaW,
    photosGridW,
    rightColW,
    gap,
    totalW,
  };
}

/**
 * Desenha um cartão individual de dente de resina na comanda térmica 80 mm (203 dpi):
 * - Topo: checkbox ☐ + #N à esquerda, badge preto do dente FDI (ex.: D25 / 12-11-21) à direita.
 * - Centro: foto 3D da anatomia com dithering Atkinson 1:1 (sem borramento) ou fallback "SEM 3D".
 * - Base: nome do paciente em fonte grande negrito para leitura instantânea.
 */
function drawToothAnatomyCard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  piece: FlatReceiptPiece,
  thermalImg: RenderedToothImage | undefined,
  metrics?: { headH?: number; footH?: number; innerPad?: number }
) {
  ctx.fillStyle = "#ffffff";
  drawRoundedRect(ctx, x, y, w, h, 8);
  ctx.fill();
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 2.6;
  ctx.stroke();

  const innerPad = metrics?.innerPad ?? 6;
  const headH = metrics?.headH ?? 28;
  const footH = metrics?.footH ?? 32;

  // Cabeçalho do cartão: checkbox + #N + selo preto do dente FDI
  const chkSize = Math.min(18, headH - 8);
  const headMidY = y + 2 + headH / 2;
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 2.4;
  ctx.strokeRect(x + innerPad, Math.round(headMidY - chkSize / 2), chkSize, chkSize);

  ctx.fillStyle = "#000000";
  ctx.font = `900 ${headH <= 26 ? 18 : 19}px Consolas, monospace`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(`#${piece.mapNumber}`, x + innerPad + chkSize + 5, headMidY + 1);

  const badge = formatReceiptToothBadge(piece.teeth, piece.arch);
  if (badge) {
    ctx.font = `900 ${headH <= 26 ? 16 : 17}px Arial, Helvetica, sans-serif`;
    const badgeW = Math.min(w - 86, Math.max(46, Math.ceil(ctx.measureText(badge).width) + 14));
    const badgeH = Math.min(24, headH - 4);
    const badgeX = x + w - innerPad - badgeW;
    const badgeY = Math.round(headMidY - badgeH / 2);
    ctx.fillStyle = "#000000";
    drawRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 5);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(badge, badgeX + badgeW / 2, badgeY + badgeH / 2 + 1, badgeW - 6);
  }

  // Linha divisória fina abaixo do cabeçalho
  const photoTopY = y + headH + 4;
  ctx.fillStyle = "#000000";
  ctx.fillRect(x + 4, photoTopY - 2, w - 8, 1.5);

  // Área da foto 3D da anatomia (1:1 com THERMAL_TOOTH_PHOTO_PX quando couber)
  const photoBottomY = y + h - footH - 2;
  const availW = w - innerPad * 2;
  const availH = Math.max(40, photoBottomY - photoTopY);
  const maxSquare = Math.min(availW, availH);
  const drawSize =
    thermalImg && thermalImg.width <= maxSquare && thermalImg.height <= maxSquare
      ? thermalImg.width
      : maxSquare;
  const imgX = Math.round(x + (w - drawSize) / 2);
  const imgY = Math.round(photoTopY + (availH - drawSize) / 2);

  if (thermalImg && thermalImg.hasContent) {
    drawToothRgbaOnCanvas(ctx, thermalImg, imgX, imgY, drawSize, drawSize, false);
  } else {
    ctx.save();
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(imgX + 6, imgY + 6, drawSize - 12, drawSize - 12);
    ctx.restore();
    ctx.fillStyle = "#000000";
    ctx.font = "900 18px Arial, Helvetica, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("SEM 3D", x + w / 2, photoTopY + availH / 2);
  }

  // Linha pontilhada + Nome do paciente em negrito grande na base do cartão
  ctx.save();
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 1.4;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(x + 6, photoBottomY + 1);
  ctx.lineTo(x + w - 6, photoBottomY + 1);
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = "#000000";
  ctx.font = `900 ${footH <= 28 ? 19 : 20}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(
    compactPatientDisplayName(piece.patient),
    x + w / 2,
    photoBottomY + footH / 2 + 1,
    w - innerPad * 2
  );
}

/**
 * Renderiza o cartão horizontal ("DEITADA" — altura fixa 576 dots = 72 mm da bobina!)
 * com economia máxima de papel, fonte gigante e desenho da mesa (ou fotos 3D dos dentes de resina!).
 */
async function renderLandscapeCardCanvas(data: ThermalReceiptData): Promise<HTMLCanvasElement> {
  const H = THERMAL_DOTS_WIDTH; // 576 dots = 72 mm da bobina Bematech
  const visualMode: ReceiptVisualMode = data.visualMode ?? "map";
  const showPhotos = visualMode === "photos" || visualMode === "both";
  const showMap = visualMode === "map" || visualMode === "both";
  const flatPieces = showPhotos ? flattenReceiptPieces(data.patientGroups) : [];
  const hasNotes = Boolean(data.notes?.trim());

  // 1. Largura do Mapa Real da Mesa (quando ativo)
  const baseBodyH = H - (10 + 74 + 8) - 10;
  const ratio = data.plateW > 0 && data.plateD > 0 ? data.plateW / data.plateD : 1.6;
  const mapColW = showMap
    ? Math.max(
        showPhotos ? 360 : 430,
        Math.min(showPhotos ? 520 : 760, Math.round((baseBodyH - 36) * ratio) + 18)
      )
    : 0;

  // 2A. Modo Fotos 3D: layout calculado garantindo foto 1:1 (160×160) e cabeçalho sem colisão
  const photosLayout = showPhotos
    ? computeLandscapePhotosLayout({
        pieceCount: flatPieces.length,
        hasNotes,
        includeQr: data.includeQrCode !== false,
        showMap,
        mapColW,
      })
    : null;

  const pad = photosLayout ? photosLayout.pad : 10;
  const headerH = photosLayout ? photosLayout.headerH : 74;
  const bodyY = photosLayout ? photosLayout.bodyY : pad + headerH + 8;
  const bodyH = photosLayout ? photosLayout.bodyH : H - bodyY - pad;

  // 2B. Modo Sombra ("map"): colunas de lista de Pacientes em fonte gigante
  const fewPatients = data.patientGroups.length <= 7;
  const rowH = fewPatients ? 52 : 42;
  const patFontPx = fewPatients ? 29 : 26;
  const maxRowsPerCol = Math.max(1, Math.floor((bodyH - 36) / rowH));
  const patientCols = Math.max(1, Math.ceil(data.patientGroups.length / maxRowsPerCol));
  const patColW = 385;
  const patientsTotalW = !showPhotos ? patientCols * patColW + (patientCols - 1) * 14 : 0;

  // 3. Coluna direita: QR Code grande (212×212, >=4 dots/módulo) + Checklist compacto
  const rightColW = photosLayout ? photosLayout.rightColW : data.includeQrCode !== false ? 224 : 188;
  const gap = photosLayout ? photosLayout.gap : 14;
  const middleW = photosLayout ? photosLayout.photosAreaW : patientsTotalW;
  const totalW = photosLayout
    ? photosLayout.totalW
    : pad + (showMap ? mapColW + gap : 0) + middleW + gap + rightColW + pad;

  const canvas = document.createElement("canvas");
  canvas.width = totalW;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, totalW, H);

  // ============================================================================
  // CABEÇALHO COMPACTO (SEM LOGO GIGANTE — NOME DA IMPRESSORA + FIM + RESINA + DATA/HORA)
  // ============================================================================
  ctx.fillStyle = "#000000";
  drawRoundedRect(ctx, pad, pad, totalW - pad * 2, headerH, 10);
  ctx.fill();

  const plateBadge =
    data.totalPlates > 1
      ? `MESA ${data.plateIndex + 1}/${data.totalPlates}`
      : `MESA ${data.plateIndex + 1}`;
  const dateStr = data.printedAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  const timeStr = data.printedAt.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });

  // Direita primeiro: metadados essenciais (Resina · Data/Hora · Mesa) + selo branco "FIM HH:MM"
  let rightCursor = totalW - pad - 14;

  const metaRightParts: string[] = [];
  if (data.resin?.trim()) metaRightParts.push(data.resin.trim().toUpperCase());
  metaRightParts.push(`${dateStr} ${timeStr}`);
  metaRightParts.push(`${plateBadge} · ${data.totalPieces} PC`);
  const metaRightText = metaRightParts.join("  ·  ");

  ctx.fillStyle = "#ffffff";
  ctx.font = "900 23px Arial, Helvetica, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  const metaRightMaxW = Math.floor(totalW * 0.42);
  const metaMeasured = Math.min(metaRightMaxW, ctx.measureText(metaRightText).width);
  ctx.fillText(metaRightText, rightCursor, pad + Math.floor(headerH / 2) + 1, metaRightMaxW);
  rightCursor -= metaMeasured + 16;

  // Selo branco de alto contraste exclusivo para o HORÁRIO DE FIM (só o horário!)
  if (data.completionLabel) {
    const fimText = `FIM ${data.completionLabel}`;
    ctx.font = "900 26px Arial, Helvetica, sans-serif";
    const fimW = Math.min(196, Math.ceil(ctx.measureText(fimText).width) + 24);
    const fimH = 46;
    const fimX = rightCursor - fimW;
    const fimY = pad + Math.floor((headerH - fimH) / 2);
    ctx.fillStyle = "#ffffff";
    drawRoundedRect(ctx, fimX, fimY, fimW, fimH, 8);
    ctx.fill();
    ctx.fillStyle = "#000000";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(fimText, fimX + fimW / 2, fimY + fimH / 2 + 1, fimW - 10);
    rightCursor = fimX - 14;
  }

  // Esquerda: NOME DA IMPRESSORA EM DESTAQUE GIGANTE (nunca encosta no bloco direito!)
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = `900 ${headerH <= 68 ? 34 : 38}px Arial, Helvetica, sans-serif`;
  const printerTitle = data.printerName.toUpperCase();
  const printerMaxW = Math.max(40, rightCursor - (pad + 16));
  ctx.fillText(printerTitle, pad + 16, pad + Math.floor(headerH / 2) + 1, printerMaxW);

  let cursorX = pad;

  // ============================================================================
  // ZONA 1 (OPCIONAL): DESENHO REAL DA MESA DEITADO COM NOMES GIGANTES!
  // ============================================================================
  if (showMap) {
    if (data.placed && data.displayLabelById && data.mapNumberById) {
      drawMonochromePlateMapOnCtx(ctx, {
        x: cursorX,
        y: bodyY,
        width: mapColW,
        height: bodyH,
        plateW: data.plateW,
        plateD: data.plateD,
        margin: data.margin ?? 1.5,
        placed: data.placed,
        displayLabelById: data.displayLabelById,
        mapNumberById: data.mapNumberById,
        rotateVertical: false, // Sempre deitada (horizontal natural!) na comanda deitada!
      });
    } else if (data.mapImageDataUrl) {
      const mapImg = await loadImage(data.mapImageDataUrl);
      if (mapImg) {
        ctx.drawImage(mapImg, cursorX, bodyY, mapColW, bodyH);
      }
    }

    // Divisória vertical limpa
    const div1X = cursorX + mapColW + Math.floor(gap / 2);
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(div1X, bodyY);
    ctx.lineTo(div1X, H - pad);
    ctx.stroke();

    cursorX += mapColW + gap;
  }

  // ============================================================================
  // ZONA 2: CARTÕES COM FOTOS 3D DOS DENTES (modo photos/both) OU LISTA DE PACIENTES (modo map)
  // ============================================================================
  const midStartX = cursorX;
  if (showPhotos && photosLayout) {
    if (data.notes?.trim()) {
      ctx.fillStyle = "#000000";
      ctx.font = "900 17px Arial, Helvetica, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(`OBS: ${data.notes.trim()}`, midStartX, bodyY, photosLayout.photosAreaW);
    }

    const gridStartX =
      midStartX + Math.max(0, Math.floor((photosLayout.photosAreaW - photosLayout.photosGridW) / 2));

    flatPieces.forEach((piece, idx) => {
      const col = idx % photosLayout.cardCols;
      const row = Math.floor(idx / photosLayout.cardCols);
      const cx = gridStartX + col * (photosLayout.cardW + photosLayout.cardGap);
      const cy = photosLayout.gridStartY + row * (photosLayout.cardH + photosLayout.cardGap);
      drawToothAnatomyCard(
        ctx,
        cx,
        cy,
        photosLayout.cardW,
        photosLayout.cardH,
        piece,
        data.toothThermalById?.get(piece.id),
        {
          headH: photosLayout.headH,
          footH: photosLayout.footH,
          innerPad: photosLayout.innerPad,
        }
      );
    });
  } else {
    ctx.fillStyle = "#000000";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.font = "900 21px Arial, Helvetica, sans-serif";
    ctx.fillText(`PACIENTES (${data.patientGroups.length})`, midStartX, bodyY);
    if (data.notes?.trim()) {
      ctx.textAlign = "right";
      ctx.font = "900 18px Arial, Helvetica, sans-serif";
      ctx.fillText(`OBS: ${data.notes.trim().slice(0, 26)}`, midStartX + patientsTotalW, bodyY + 2);
    }
    ctx.fillRect(midStartX, bodyY + 26, patientsTotalW, 3);

    const listTopY = bodyY + 34;

    data.patientGroups.forEach((grp, idx) => {
      const colIdx = Math.floor(idx / maxRowsPerCol);
      const rowIdx = idx % maxRowsPerCol;
      const cx = midStartX + colIdx * (patColW + 14);
      const cy = listTopY + rowIdx * rowH;
      const midY = cy + Math.floor(rowH / 2);

      // Checkbox nítido 24×24
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 2.8;
      ctx.strokeRect(cx, midY - 12, 24, 24);

      // Números no mapa (#1,2)
      const nums = grp.pieces.map((p) => p.mapNumber).join(",");
      const numLabel = nums.length <= 5 ? `#${nums}` : `#${grp.pieces[0].mapNumber}+`;
      ctx.fillStyle = "#000000";
      ctx.font = "900 21px Consolas, monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(numLabel, cx + 32, midY, 64);

      // Selo preto compacto com quantidade (ex.: "×3" ou "1")
      const qtyText = grp.count > 1 ? `×${grp.count}` : "1";
      const qtyW = 46;
      const qtyH = 30;
      const qtyX = cx + patColW - qtyW;
      ctx.fillStyle = "#000000";
      drawRoundedRect(ctx, qtyX, midY - Math.floor(qtyH / 2), qtyW, qtyH, 6);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "900 21px Arial, Helvetica, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(qtyText, qtyX + qtyW / 2, midY + 1);

      // NOME DO PACIENTE EM FONTE GIGANTE (26–29px NEGRITO, resumido sem esmagar letras!)
      const nameX = cx + 102;
      const nameMaxW = qtyX - nameX - 8;
      ctx.fillStyle = "#000000";
      ctx.font = `900 ${patFontPx}px Arial, Helvetica, sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(compactPatientDisplayName(grp.patient), nameX, midY + 1, Math.max(100, nameMaxW));

      // Linha pontilhada sutil separando pacientes
      ctx.save();
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(cx, cy + rowH - 2);
      ctx.lineTo(cx + patColW, cy + rowH - 2);
      ctx.stroke();
      ctx.restore();
    });
  }

  // Divisória vertical para coluna direita
  const div2X = midStartX + middleW + Math.floor(gap / 2);
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(div2X, bodyY);
  ctx.lineTo(div2X, H - pad);
  ctx.stroke();

  // ============================================================================
  // ZONA 3 (DIREITA): QR CODE HONEYWELL GRANDE + CHECKLIST CURTO
  // ============================================================================
  const rightX = midStartX + middleW + gap;
  let ry = bodyY;

  if (data.includeQrCode !== false) {
    const qrSize = 212;
    const qrUrl = data.qrTargetUrl || "https://odontoprint.app/fila";
    drawCrispQrCode(ctx, qrUrl, rightX + Math.floor((rightColW - qrSize) / 2), ry, qrSize);
    ry += qrSize + 4;

    ctx.fillStyle = "#000000";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.font = "900 15px Arial, Helvetica, sans-serif";
    ctx.fillText(
      data.hasLinkedBatch ? "BIPE: FILA→RESINA→FIM" : "BIPE P/ ABRIR SISTEMA",
      rightX + rightColW / 2,
      ry,
      rightColW
    );
    ry += 22;

    ctx.save();
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(rightX, ry);
    ctx.lineTo(rightX + rightColW, ry);
    ctx.stroke();
    ctx.restore();
    ry += 10;
  }

  // Checklist curto e legível (4 itens grandes)
  const shortChecks = ["Retirado", "Lavagem", "Cura UV", "CQ OK"];
  ctx.font = "900 24px Arial, Helvetica, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (const label of shortChecks) {
    if (ry + 36 > H - pad) break;
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 2.6;
    ctx.strokeRect(rightX + 8, ry + 4, 24, 24);
    ctx.fillStyle = "#000000";
    ctx.fillText(label, rightX + 42, ry + 17);
    ry += 40;
  }

  // Operador discreto no cantinho se preenchido
  if (data.operator?.trim() && ry + 22 <= H - pad) {
    ctx.font = "700 16px Arial, Helvetica, sans-serif";
    ctx.fillText(`OP: ${data.operator.trim().slice(0, 16)}`, rightX + 8, ry + 10);
  }

  return canvas;
}

/**
 * Renderiza a comanda resumida no modo "EM PÉ" (portrait 576 dots de largura — opção secundária).
 */
async function renderPortraitCompactCanvas(data: ThermalReceiptData): Promise<HTMLCanvasElement> {
  const W = THERMAL_DOTS_WIDTH;
  const pad = 10;
  const innerW = W - pad * 2;

  const visualMode: ReceiptVisualMode = data.visualMode ?? "map";
  const showPhotos = visualMode === "photos" || visualMode === "both";
  const showMap = visualMode === "map" || visualMode === "both";
  const flatPieces = showPhotos ? flattenReceiptPieces(data.patientGroups) : [];

  const cardGap = 10;
  const cardW = Math.floor((innerW - cardGap) / 2); // 273 dots cada coluna!
  const cardH = THERMAL_TOOTH_PHOTO_PX + 78; // 238 dots (foto 160x160 1:1!)
  const photoRows = showPhotos ? Math.ceil(flatPieces.length / 2) : 0;
  const estPhotosH = photoRows > 0 ? photoRows * (cardH + cardGap) + 12 : 0;
  const estMapH = showMap ? Math.round((innerW * data.plateD) / Math.max(1, data.plateW)) + 52 : 0;
  const estListH = !showPhotos ? data.patientGroups.length * 44 : 0;
  const estH = Math.max(900, 500 + estListH + estPhotosH + estMapH);

  const temp = document.createElement("canvas");
  temp.width = W;
  temp.height = estH;
  const ctx = temp.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, estH);

  let y = 8;

  // Cabeçalho: NOME DA IMPRESSORA (sem logo gigante!)
  const plateBadge =
    data.totalPlates > 1
      ? `MESA ${data.plateIndex + 1}/${data.totalPlates}`
      : `MESA ${data.plateIndex + 1}`;
  ctx.fillStyle = "#000000";
  drawRoundedRect(ctx, pad, y, innerW, 66, 10);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = "900 32px Arial, Helvetica, sans-serif";
  ctx.fillText(data.printerName.toUpperCase(), pad + 14, y + 34, innerW - 140);
  ctx.textAlign = "right";
  ctx.font = "900 20px Arial, Helvetica, sans-serif";
  ctx.fillText(`${plateBadge} · ${data.totalPieces}pc`, W - pad - 14, y + 34);
  y += 76;

  // Linha compacta: FIM + Data/Hora + Resina
  const dateStr = data.printedAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  const timeStr = data.printedAt.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
  ctx.fillStyle = "#000000";
  ctx.font = "900 22px Arial, Helvetica, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(data.completionLabel ? `FIM: ${data.completionLabel}` : `${dateStr} ${timeStr}`, pad, y);
  ctx.textAlign = "right";
  ctx.fillText(data.completionLabel ? `${dateStr} ${timeStr}` : "", W - pad, y);
  y += 30;

  if (data.resin?.trim() || data.operator?.trim()) {
    ctx.font = "800 20px Arial, Helvetica, sans-serif";
    ctx.textAlign = "left";
    const line = [
      data.resin?.trim() ? `RESINA: ${data.resin.trim()}` : null,
      data.operator?.trim() ? `OP: ${data.operator.trim()}` : null,
    ]
      .filter(Boolean)
      .join("  ·  ");
    ctx.fillText(line, pad, y, innerW);
    y += 28;
  }

  if (data.notes?.trim()) {
    ctx.font = "900 19px Arial, Helvetica, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(`OBS: ${data.notes.trim()}`, pad, y, innerW);
    y += 28;
  }

  ctx.fillRect(pad, y, innerW, 3);
  y += 10;

  // Modo Sombra: lista resumida de pacientes em fonte grande (26px bold!)
  if (!showPhotos) {
    for (const grp of data.patientGroups) {
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 2.5;
      ctx.strokeRect(pad, y + 6, 22, 22);

      const nums = grp.pieces.map((p) => p.mapNumber).join(",");
      ctx.fillStyle = "#000000";
      ctx.font = "900 20px Consolas, monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(`#${nums}`, pad + 30, y + 18);

      const qtyW = 46;
      const qtyX = W - pad - qtyW;
      ctx.fillStyle = "#000000";
      drawRoundedRect(ctx, qtyX, y + 3, qtyW, 28, 6);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "900 20px Arial, Helvetica, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(grp.count > 1 ? `×${grp.count}` : "1", qtyX + qtyW / 2, y + 18);

      const nameX = pad + 104;
      ctx.fillStyle = "#000000";
      ctx.font = "900 26px Arial, Helvetica, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(
        compactPatientDisplayName(grp.patient),
        nameX,
        y + 18,
        Math.max(100, qtyX - nameX - 10)
      );
      y += 42;
    }
    y += 6;
  }

  // Grade de cartões 2 colunas com foto 3D da anatomia (modo photos / both)
  if (showPhotos && flatPieces.length > 0) {
    flatPieces.forEach((piece, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const cx = pad + col * (cardW + cardGap);
      const cy = y + row * (cardH + cardGap);
      drawToothAnatomyCard(ctx, cx, cy, cardW, cardH, piece, data.toothThermalById?.get(piece.id));
    });
    y += photoRows * (cardH + cardGap) + 4;
  }

  // Desenho da mesa horizontal (modo map / both)
  if (showMap && data.placed && data.displayLabelById && data.mapNumberById) {
    const mapH = Math.max(240, Math.round((innerW * data.plateD) / Math.max(1, data.plateW)) + 40);
    drawMonochromePlateMapOnCtx(ctx, {
      x: pad,
      y,
      width: innerW,
      height: mapH,
      plateW: data.plateW,
      plateD: data.plateD,
      margin: data.margin ?? 1.5,
      placed: data.placed,
      displayLabelById: data.displayLabelById,
      mapNumberById: data.mapNumberById,
      rotateVertical: false,
    });
    y += mapH + 10;
  }

  // Rodapé compacto: checklist à esquerda + QR Code grande à direita
  ctx.save();
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.moveTo(pad, y);
  ctx.lineTo(W - pad, y);
  ctx.stroke();
  ctx.restore();
  y += 12;

  const qrSize = data.includeQrCode !== false ? 188 : 0;
  if (qrSize > 0) {
    drawCrispQrCode(
      ctx,
      data.qrTargetUrl || "https://odontoprint.app/fila",
      W - pad - qrSize,
      y,
      qrSize
    );
  }

  const checks = ["Retirado", "Lavagem", "Cura UV", "CQ OK"];
  ctx.font = "900 22px Arial, Helvetica, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  checks.forEach((lbl, idx) => {
    const cy = y + 8 + idx * 36;
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 2.5;
    ctx.strokeRect(pad, cy + 2, 22, 22);
    ctx.fillStyle = "#000000";
    ctx.fillText(lbl, pad + 32, cy + 14);
  });

  if (qrSize > 0) {
    ctx.font = "800 15px Arial, Helvetica, sans-serif";
    ctx.fillText(
      data.hasLinkedBatch ? "Bipe: Fila→Resina→Fim" : "Bipe p/ abrir sistema",
      pad,
      y + 166
    );
  }

  y += Math.max(qrSize, 160) + 16;

  const finalH = Math.min(estH, Math.max(200, Math.ceil(y)));
  const out = document.createElement("canvas");
  out.width = W;
  out.height = finalH;
  const octx = out.getContext("2d")!;
  octx.fillStyle = "#ffffff";
  octx.fillRect(0, 0, W, finalH);
  octx.drawImage(temp, 0, 0, W, finalH, 0, 0, W, finalH);
  return out;
}

/**
 * Gera os dois canvases sincronizados da comanda:
 * - `previewCanvas`: exatamente na orientação de leitura (horizontal "deitada" na prévia!)
 * - `printCanvas`: sempre com `width === 576` (pronto para a cabeça térmica da Bematech MP-4200 TH;
 *   no modo deitada é girado 90° para sair deitado ao longo da bobina economizando papel!).
 */
export async function renderThermalReceiptCanvases(data: ThermalReceiptData): Promise<{
  previewCanvas: HTMLCanvasElement;
  printCanvas: HTMLCanvasElement;
}> {
  const isLandscape = (data.ticketOrientation ?? "landscape") === "landscape";
  if (isLandscape) {
    const previewCanvas = await renderLandscapeCardCanvas(data);
    const printCanvas = rotateCanvas90CW(previewCanvas);
    return { previewCanvas, printCanvas };
  }
  const canvas = await renderPortraitCompactCanvas(data);
  return { previewCanvas: canvas, printCanvas: canvas };
}

/** Compatibilidade: retorna diretamente o canvas pronto p/ impressão (width = 576 dots). */
export async function renderThermalReceiptCanvas(
  data: ThermalReceiptData
): Promise<HTMLCanvasElement> {
  const { printCanvas } = await renderThermalReceiptCanvases(data);
  return printCanvas;
}

class SerialReplyReader {
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private queue: number[] = [];
  private waiters: Array<(b: number) => void> = [];
  private closed = false;

  constructor(readable: ReadableStream<Uint8Array> | null) {
    if (!readable) return;
    this.reader = readable.getReader();
    void this.pump();
  }

  private async pump() {
    if (!this.reader) return;
    try {
      while (!this.closed) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) {
          for (let i = 0; i < value.length; i++) {
            const w = this.waiters.shift();
            if (w) w(value[i]);
            else this.queue.push(value[i]);
          }
        }
      }
    } catch {
      //
    }
  }

  clearPending() {
    this.queue.length = 0;
  }

  readByte(timeoutMs: number): Promise<number | null> {
    if (this.queue.length > 0) {
      return Promise.resolve(this.queue.shift()!);
    }
    if (!this.reader || this.closed) {
      return new Promise((r) => setTimeout(() => r(null), Math.min(timeoutMs, 80)));
    }
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const idx = this.waiters.indexOf(onByte);
        if (idx >= 0) this.waiters.splice(idx, 1);
        resolve(null);
      }, timeoutMs);
      const onByte = (b: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(b);
      };
      this.waiters.push(onByte);
    });
  }

  async dispose() {
    this.closed = true;
    this.waiters.length = 0;
    if (this.reader) {
      try {
        await this.reader.cancel();
      } catch {
        //
      }
      try {
        this.reader.releaseLock();
      } catch {
        //
      }
      this.reader = null;
    }
  }
}

async function sendCanvasToSerialPort(
  port: WebSerialPort,
  canvas: HTMLCanvasElement,
  onProgress?: (pct: number) => void
): Promise<void> {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Falha ao ler imagem térmica.");
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const { init, bands, footer } = encodeEscPosRasterBands(
    imgData.data,
    canvas.width,
    canvas.height,
    { bandHeight: SAFE_BAND_HEIGHT, cutPaper: true }
  );

  await port.open({
    baudRate: 115200,
    dataBits: 8,
    stopBits: 1,
    parity: "none",
    bufferSize: 16384,
  });

  const replyReader = new SerialReplyReader(port.readable);
  const GS_R_1 = new Uint8Array([0x1d, 0x72, 0x01]);

  try {
    const writable = port.writable;
    if (!writable) throw new Error("Porta USB aberta sem canal de escrita.");
    const writer = writable.getWriter();

    const writeAndSync = async (payload: Uint8Array, ackTimeoutMs = 900): Promise<boolean> => {
      replyReader.clearPending();
      for (let off = 0; off < payload.byteLength; off += 256) {
        await writer.write(payload.subarray(off, Math.min(payload.byteLength, off + 256)));
      }
      await writer.write(GS_R_1);
      const ack = await replyReader.readByte(ackTimeoutMs);
      return ack !== null;
    };

    try {
      const info = port.getInfo();
      if (info.usbVendorId === 0x0b1b || info.usbVendorId === undefined) {
        replyReader.clearPending();
        await writer.write(new Uint8Array([0x1d, 0xf9, 0x43, 0x00]));
        const modeByte = await replyReader.readByte(220);
        if (modeByte === 0x00) {
          await writer.write(new Uint8Array([0x1d, 0xf9, 0x35, 0x01]));
          await new Promise((r) => setTimeout(r, 180));
        }
      }

      const hasSyncAck = await writeAndSync(init, 400);
      if (!hasSyncAck) {
        await new Promise((r) => setTimeout(r, 60));
      }

      const totalBands = bands.length;
      for (let i = 0; i < totalBands; i++) {
        if (hasSyncAck) {
          const ok = await writeAndSync(bands[i], 1200);
          if (!ok) {
            await new Promise((r) => setTimeout(r, 90));
          }
        } else {
          const pkt = bands[i];
          for (let off = 0; off < pkt.byteLength; off += 256) {
            await writer.write(pkt.subarray(off, Math.min(pkt.byteLength, off + 256)));
          }
          await new Promise((r) => setTimeout(r, 110));
        }
        onProgress?.(Math.round(((i + 1) / totalBands) * 95));
      }

      if (hasSyncAck) {
        await writeAndSync(footer, 2000);
        await new Promise((r) => setTimeout(r, 250));
      } else {
        await writer.write(footer);
        await new Promise((r) => setTimeout(r, 1200));
      }
      onProgress?.(100);
    } finally {
      writer.releaseLock();
    }
  } finally {
    await replyReader.dispose();
    try {
      await port.close();
    } catch {
      //
    }
  }
}

export async function printDirectToBematechUsb(
  data: ThermalReceiptData,
  options?: { forceSelectPort?: boolean; onProgress?: (pct: number) => void }
): Promise<{ vendorId?: number; productId?: number }> {
  const nav =
    typeof navigator !== "undefined" ? (navigator as unknown as WebSerialNavigator) : null;
  if (!nav?.serial) {
    throw new Error(
      "Seu navegador não suporta USB direto (Web Serial). Use Google Chrome ou Microsoft Edge."
    );
  }

  let port: WebSerialPort | undefined;
  if (!options?.forceSelectPort) {
    const existing = await nav.serial.getPorts();
    port =
      existing.find((p) => p.getInfo().usbVendorId === 0x0b1b) ||
      existing.find((p) =>
        THERMAL_USB_FILTERS.some((f) => f.usbVendorId === p.getInfo().usbVendorId)
      ) ||
      existing[0];
  }

  if (!port) {
    try {
      port = await nav.serial.requestPort({ filters: THERMAL_USB_FILTERS });
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === "NotFoundError") {
        throw new Error(
          "Nenhuma porta Bematech selecionada. Clique em 'Trocar COM' se sua impressora usar outra porta."
        );
      }
      throw err;
    }
  }

  const { printCanvas } = await renderThermalReceiptCanvases(data);
  await sendCanvasToSerialPort(port, printCanvas, options?.onProgress);

  const info = port.getInfo();
  return { vendorId: info.usbVendorId, productId: info.usbProductId };
}

export async function pickAnySerialPortAndPrint(
  data: ThermalReceiptData,
  onProgress?: (pct: number) => void
): Promise<void> {
  const nav =
    typeof navigator !== "undefined" ? (navigator as unknown as WebSerialNavigator) : null;
  if (!nav?.serial) {
    throw new Error("Use Google Chrome ou Microsoft Edge para impressão USB direta.");
  }
  const port = await nav.serial.requestPort();
  const { printCanvas } = await renderThermalReceiptCanvases(data);
  await sendCanvasToSerialPort(port, printCanvas, onProgress);
}
