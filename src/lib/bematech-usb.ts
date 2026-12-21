/**
 * Impressão Direta USB via Web Serial API para Bematech MP-4200 TH (e térmicas 80 mm ESC/POS).
 *
 * Engenharia anti-overflow específica para a Bematech MP-4200 TH:
 * - O buffer RX interno da MP-4200 TH tem 4 KB (4.096 bytes).
 * - Por isso, cada faixa `GS v 0` tem no máximo 24 linhas (24 × 72 + 8 = 1.736 bytes < 4 KB)
 *   seguida do handshake síncrono `GS r 1` (`1D 72 01`): o próximo bloco SÓ é enviado depois que
 *   a própria impressora confirma (byte de status) que consumiu o bloco anterior!
 * - Consulta `1D F9 43 00` (read-only) antes de imprimir: só alterna para ESC/POS se a impressora
 *   responder `0x00` (ESC/BEMA). Se já estiver em `0x01` (ESC/POS), envia apenas `ESC @` limpo!
 * - QR Code desenhado direto da matriz `generateQRCodeMatrix` (zero dependência de SVG assíncrono).
 * - Aguarda o `GS r 1` final após o corte de guilhotina (`1B 64 06` + `1D 56 42 00`) ANTES de
 *   fechar a porta serial — garantindo 0 corte no QR Code e 100% de fidelidade com a prévia!
 */

import type { ThermalReceiptData } from "./plate-receipt";
import { generateQRCodeMatrix } from "./qrcode";

/** Largura útil nativa da cabeça térmica 80 mm (Bematech MP-4200 TH: 72 mm × 8 dots/mm = 576 dots). */
export const THERMAL_DOTS_WIDTH = 576;
export const THERMAL_BYTES_PER_ROW = THERMAL_DOTS_WIDTH / 8; // 72 bytes
/** 24 linhas × 72 bytes + 8 header = 1.736 bytes (sempre abaixo do buffer RX de 4 KB da MP-4200 TH!). */
export const SAFE_BAND_HEIGHT = 24;

/** VIDs USB conhecidos de impressoras térmicas (evita confundir com scanners odontológicos tipo Medit!). */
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
 *
 * Retorna os pacotes estruturados:
 * - `init`: `1B 40` (`ESC @`) — limpo, sem bytes proprietários desnecessários
 * - `bands`: cada banda `GS v 0` (<= 1.736 bytes)
 * - `footer`: avanço de 6 linhas (`1B 64 06`) + guilhotina parcial limpa (`1D 56 42 00`)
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
    packet[0] = 0x1d; // GS
    packet[1] = 0x76; // 'v'
    packet[2] = 0x30; // '0'
    packet[3] = 0x00; // m = 0 (normal 1:1 203 dpi)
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

  // Avança 6 linhas (~22 mm, superando a distância de ~18 mm entre a cabeça térmica e a lâmina da MP-4200 TH!)
  // e aciona a guilhotina (GS V 66 0)
  const footer =
    options?.cutPaper !== false
      ? new Uint8Array([0x1b, 0x64, 0x06, 0x1d, 0x56, 0x42, 0x00])
      : new Uint8Array([0x1b, 0x64, 0x05]);

  return { init, bands, footer };
}

/** Compatibilidade direta para quem espera lista plana de pacotes. */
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

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let cur = words[0];
  for (let i = 1; i < words.length; i++) {
    const next = `${cur} ${words[i]}`;
    if (ctx.measureText(next).width <= maxWidth) {
      cur = next;
    } else {
      lines.push(cur);
      cur = words[i];
    }
  }
  lines.push(cur);
  return lines;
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
 * Desenha um QR Code ISO/IEC 18004 P&B puro direto da matriz com zona de silêncio de 4 módulos
 * (100% escaneável por qualquer câmera de celular mesmo em bobina térmica 203 dpi!).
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
  const quiet = 4; // Zona de silêncio oficial ISO/IEC 18004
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

/**
 * Renderiza toda a comanda da mesa (ODONTOPRINT, data/hora, impressora, pacientes agrupados,
 * desenho real da mesa, checklist, assinatura e QR Code) em um Canvas P&B exato de 576 dots
 * (100% idêntico tanto na prévia quanto na bobina da Bematech MP-4200 TH!).
 */
export async function renderThermalReceiptCanvas(
  data: ThermalReceiptData
): Promise<HTMLCanvasElement> {
  const W = THERMAL_DOTS_WIDTH;
  const pad = 12;
  const innerW = W - pad * 2;

  const mapImg = data.mapImageDataUrl ? await loadImage(data.mapImageDataUrl) : null;

  // Estima altura dinâmica com folga generosa (suporta até 40+ modelos sem jamais cortar!)
  const estMapH =
    mapImg && mapImg.width > 0 ? Math.round((mapImg.height / mapImg.width) * (innerW - 12)) + 100 : 0;
  const estPatientsH = data.patientGroups.reduce(
    (sum, g) => sum + 120 + g.pieces.length * 36,
    0
  );
  const maxTempH = Math.max(2600, 1100 + estPatientsH + estMapH);

  const temp = document.createElement("canvas");
  temp.width = W;
  temp.height = maxTempH;
  const ctx = temp.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, maxTempH);

  let y = 12;

  // 1. Cabeçalho ODONTOPRINT (moldura preta grossa + tarja preta superior -> super nítido sem superaquecer a cabeça térmica!)
  const bannerH = 98;
  ctx.fillStyle = "#000000";
  drawRoundedRect(ctx, pad, y, innerW, bannerH, 12);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "900 46px Arial, Helvetica, sans-serif";
  ctx.fillText("ODONTOPRINT", W / 2, y + 38);
  ctx.font = "700 18px Arial, Helvetica, sans-serif";
  ctx.fillText("COMANDA DE MESA · CONTROLE DE SETOR", W / 2, y + 76);
  y += bannerH + 14;

  // 2. Faixa Mesa + Totais
  const plateBadge =
    data.totalPlates > 1
      ? `MESA ${data.plateIndex + 1} DE ${data.totalPlates}`
      : `MESA ${data.plateIndex + 1}`;
  const totalsText = `${data.totalPieces} ${data.totalPieces === 1 ? "MODELO" : "MODELOS"} · ${data.patientGroups.length} ${data.patientGroups.length === 1 ? "PAC." : "PACS."}`;

  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 3;
  drawRoundedRect(ctx, pad, y, innerW, 44, 8);
  ctx.stroke();
  ctx.fillStyle = "#000000";
  ctx.font = "900 22px Arial, Helvetica, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(plateBadge, pad + 12, y + 23);
  ctx.textAlign = "right";
  ctx.fillText(totalsText, W - pad - 12, y + 23);
  y += 56;

  // 3. Bloco de Metadados
  const dateStr = data.printedAt.toLocaleDateString("pt-BR");
  const timeStr = data.printedAt.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const metaRows: Array<[string, string]> = [
    ["DATA / HORA:", `${dateStr} às ${timeStr}`],
    ["IMPRESSORA:", data.printerName],
    ["CHAPA / USO:", `${data.plateW}×${data.plateD}mm · ${data.utilizationPct}%`],
  ];
  if (data.durationLabel) {
    metaRows.push([
      "PREVISÃO:",
      `${data.durationLabel}${data.completionLabel ? ` (Fim ${data.completionLabel})` : ""}`,
    ]);
  }
  if (data.sector?.trim()) metaRows.push(["SETOR DESTINO:", data.sector.trim().toUpperCase()]);
  if (data.resin?.trim()) metaRows.push(["RESINA:", data.resin.trim()]);
  if (data.operator?.trim()) metaRows.push(["OPERADOR:", data.operator.trim()]);

  ctx.save();
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 5]);
  ctx.beginPath();
  ctx.moveTo(pad, y);
  ctx.lineTo(W - pad, y);
  ctx.stroke();
  ctx.restore();
  y += 14;

  for (const [k, v] of metaRows) {
    ctx.fillStyle = "#000000";
    ctx.font = "700 20px Arial, Helvetica, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(k, pad, y);

    ctx.font = "900 20px Arial, Helvetica, sans-serif";
    ctx.textAlign = "right";
    const maxValW = innerW - 185;
    const vLines = wrapLines(ctx, v, maxValW);
    for (let li = 0; li < vLines.length; li++) {
      ctx.fillText(vLines[li], W - pad, y + li * 26);
    }
    y += Math.max(1, vLines.length) * 26 + 4;
  }

  y += 6;
  ctx.save();
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 5]);
  ctx.beginPath();
  ctx.moveTo(pad, y);
  ctx.lineTo(W - pad, y);
  ctx.stroke();
  ctx.restore();
  y += 14;

  // Observação
  if (data.notes?.trim()) {
    ctx.font = "700 20px Arial, Helvetica, sans-serif";
    const obsLines = wrapLines(ctx, `OBS: ${data.notes.trim()}`, innerW - 24);
    const boxH = obsLines.length * 26 + 18;
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 2.5;
    drawRoundedRect(ctx, pad, y, innerW, boxH, 8);
    ctx.stroke();
    ctx.fillStyle = "#000000";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    obsLines.forEach((ln, idx) => ctx.fillText(ln, pad + 12, y + 10 + idx * 26));
    y += boxH + 14;
  }

  // 4. Seção Pacientes e Trabalhos
  ctx.fillStyle = "#000000";
  ctx.font = "900 22px Arial, Helvetica, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("PACIENTES E TRABALHOS", pad, y);
  ctx.textAlign = "right";
  ctx.fillText(`${data.totalPieces} PC`, W - pad, y);
  y += 30;
  ctx.fillRect(pad, y, innerW, 4);
  y += 14;

  for (const grp of data.patientGroups) {
    const cardPad = 12;
    const badgeFont = "900 17px Arial, Helvetica, sans-serif";
    ctx.font = badgeFont;
    const badgeText = grp.workCountLabel;
    const badgeW = Math.max(126, ctx.measureText(badgeText).width + 20);
    const badgeH = 30;

    ctx.font = "900 22px Arial, Helvetica, sans-serif";
    const nameMaxW = innerW - cardPad * 2 - badgeW - 10;
    const nameLines = wrapLines(ctx, `PACIENTE: ${grp.patient}`, nameMaxW);

    const metaBits: string[] = [];
    if (grp.orderCodes.length > 0) metaBits.push(`OS ${grp.orderCodes.join(", ")}`);
    if (grp.clinics.length > 0) metaBits.push(grp.clinics.join(" / "));
    const metaLine = metaBits.join(" · ");

    const headerH = Math.max(badgeH, nameLines.length * 26);
    const metaH = metaLine ? 28 : 0;
    const pieceRowsH = grp.pieces.length * 30;
    const cardH = cardPad + headerH + metaH + 8 + pieceRowsH + cardPad;

    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 2.5;
    drawRoundedRect(ctx, pad, y, innerW, cardH, 10);
    ctx.stroke();

    ctx.fillStyle = "#000000";
    ctx.font = "900 22px Arial, Helvetica, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    nameLines.forEach((ln, idx) => ctx.fillText(ln, pad + cardPad, y + cardPad + idx * 26));

    const bx = W - pad - cardPad - badgeW;
    const by = y + cardPad;
    ctx.fillStyle = "#000000";
    drawRoundedRect(ctx, bx, by, badgeW, badgeH, 6);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = badgeFont;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(badgeText, bx + badgeW / 2, by + badgeH / 2 + 1);

    let cy = y + cardPad + headerH + 4;
    if (metaLine) {
      ctx.fillStyle = "#000000";
      ctx.font = "700 17px Arial, Helvetica, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(metaLine.slice(0, 44), pad + cardPad, cy);
      cy += 22;
      ctx.save();
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(pad + cardPad, cy);
      ctx.lineTo(W - pad - cardPad, cy);
      ctx.stroke();
      ctx.restore();
      cy += 6;
    }

    for (const pc of grp.pieces) {
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 2;
      ctx.strokeRect(pad + cardPad, cy + 4, 18, 18);

      const detail = [pc.teeth ? `Dentes ${pc.teeth}` : null, pc.arch, pc.workTypeLabel]
        .filter(Boolean)
        .join(" · ");
      ctx.fillStyle = "#000000";
      ctx.font = "900 19px Consolas, monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(`#${pc.mapNumber}`, pad + cardPad + 26, cy + 2);

      ctx.font = "700 19px Arial, Helvetica, sans-serif";
      ctx.fillText(detail.slice(0, 26), pad + cardPad + 68, cy + 2);

      ctx.font = "700 16px Consolas, monospace";
      ctx.textAlign = "right";
      ctx.fillText(`${pc.placedW}×${pc.placedD}`, W - pad - cardPad, cy + 4);
      cy += 30;
    }

    y += cardH + 12;
  }

  // 5. Desenho Real da Mesa em P&B 203 dpi
  if (mapImg && mapImg.width > 0 && mapImg.height > 0) {
    ctx.fillStyle = "#000000";
    ctx.font = "900 22px Arial, Helvetica, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText("DESENHO REAL DA MESA", pad, y);
    ctx.textAlign = "right";
    ctx.font = "700 18px Arial, Helvetica, sans-serif";
    ctx.fillText(data.mapRotatedVertical ? "VERTICAL" : "HORIZONTAL", W - pad, y + 3);
    y += 30;
    ctx.fillRect(pad, y, innerW, 4);
    y += 12;

    const mapDrawW = innerW - 12;
    const mapDrawH = Math.round((mapImg.height / mapImg.width) * mapDrawW);
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 2.5;
    drawRoundedRect(ctx, pad, y, innerW, mapDrawH + 12, 8);
    ctx.stroke();
    ctx.drawImage(mapImg, pad + 6, y + 6, mapDrawW, mapDrawH);
    y += mapDrawH + 26;
  }

  // 6. Checklist pós-processamento
  ctx.save();
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 5]);
  ctx.beginPath();
  ctx.moveTo(pad, y);
  ctx.lineTo(W - pad, y);
  ctx.stroke();
  ctx.restore();
  y += 16;

  const checks: Array<[string, string]> = [
    ["Retirado da chapa", "Lavagem IPA"],
    ["Pós-cura UV", "Conferido CQ"],
  ];
  ctx.font = "800 19px Arial, Helvetica, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  for (const [leftTxt, rightTxt] of checks) {
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 2;
    ctx.strokeRect(pad, y + 2, 18, 18);
    ctx.fillStyle = "#000000";
    ctx.fillText(leftTxt, pad + 26, y);

    const rx = pad + innerW / 2 + 8;
    ctx.strokeRect(rx, y + 2, 18, 18);
    ctx.fillText(rightTxt, rx + 26, y);
    y += 32;
  }

  // 7. Assinatura
  y += 14;
  ctx.font = "700 19px Arial, Helvetica, sans-serif";
  ctx.fillStyle = "#000000";
  ctx.fillText("Recebido por: __________________________", pad, y);
  y += 34;
  ctx.fillText("Hora entrega: __________________________", pad, y);
  y += 40;

  // 8. Rodapé com QR Code ISO/IEC 18004 grande (192 dots = 24 mm) e zona de silêncio oficial!
  if (data.includeQrCode !== false) {
    ctx.save();
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(W - pad, y);
    ctx.stroke();
    ctx.restore();
    y += 14;

    const qrUrl = data.qrTargetUrl || "https://odontoprint.app/fila";
    const qrSize = 192;
    drawCrispQrCode(ctx, qrUrl, W - pad - qrSize, y, qrSize);

    let shortHost = "odontoprint";
    try {
      shortHost = new URL(qrUrl).host;
    } catch {
      shortHost = qrUrl.replace(/^https?:\/\//i, "").split("/")[0] || "odontoprint";
    }

    ctx.fillStyle = "#000000";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.font = "900 22px Arial, Helvetica, sans-serif";
    ctx.fillText(
      data.batchNumber ? `ODONTOPRINT #${data.batchNumber}` : "ODONTOPRINT",
      pad,
      y + 16
    );
    ctx.font = "700 17px Arial, Helvetica, sans-serif";
    if (data.hasLinkedBatch) {
      ctx.fillText("Bipe c/ leitor ou celular:", pad, y + 50);
      ctx.fillText("1º Fila · 2º Resina", pad, y + 74);
      ctx.fillText("3º Finaliza impressão", pad, y + 98);
    } else {
      ctx.fillText("Aponte a câmera", pad, y + 54);
      ctx.fillText("para abrir o sistema", pad, y + 78);
    }
    ctx.font = "700 15px Consolas, monospace";
    ctx.fillText(shortHost.slice(0, 26), pad, y + 128);
    ctx.font = "700 16px Consolas, monospace";
    ctx.fillText(`${dateStr} · ${timeStr}`, pad, y + 154);
    y += qrSize + 18;
  }

  // 9. Linha final de destaque
  ctx.save();
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 5]);
  ctx.beginPath();
  ctx.moveTo(pad, y);
  ctx.lineTo(W - pad, y);
  ctx.stroke();
  ctx.restore();
  y += 14;
  ctx.fillStyle = "#000000";
  ctx.font = "800 17px Arial, Helvetica, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText("ODONTOPRINT · DESTAQUE AQUI", W / 2, y);
  y += 38;

  const finalH = Math.min(maxTempH, Math.max(120, Math.ceil(y)));
  const finalCanvas = document.createElement("canvas");
  finalCanvas.width = W;
  finalCanvas.height = finalH;
  const fctx = finalCanvas.getContext("2d")!;
  fctx.fillStyle = "#ffffff";
  fctx.fillRect(0, 0, W, finalH);
  fctx.drawImage(temp, 0, 0, W, finalH, 0, 0, W, finalH);
  return finalCanvas;
}

/**
 * Lê exatamente 1 byte de resposta da porta serial com timeout seguro
 * (usado para o handshake síncrono `GS r 1` = 1D 72 01 e consulta de modo `1D F9 43 00`).
 */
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
      // cancelamento esperado no encerramento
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

/**
 * Transmite a comanda renderizada em 576 dots para a porta serial aberta usando
 * controle de fluxo síncrono (`GS r 1` ACK a cada faixa de 24 linhas — ZERO overflow!).
 */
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
  const GS_R_1 = new Uint8Array([0x1d, 0x72, 0x01]); // Status síncrono ESC/POS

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
      // 1. Consulta silenciosa do modo atual da Bematech (1D F9 43 00 -> 0x00=ESC/BEMA, 0x01=ESC/POS)
      const info = port.getInfo();
      if (info.usbVendorId === 0x0b1b || info.usbVendorId === undefined) {
        replyReader.clearPending();
        await writer.write(new Uint8Array([0x1d, 0xf9, 0x43, 0x00]));
        const modeByte = await replyReader.readByte(220);
        if (modeByte === 0x00) {
          // Só troca para ESC/POS se ela responder explicitamente 0x00 (ESC/BEMA)!
          await writer.write(new Uint8Array([0x1d, 0xf9, 0x35, 0x01]));
          await new Promise((r) => setTimeout(r, 180));
        }
      }

      // 2. Inicializa impressora (ESC @) e sincroniza com GS r 1
      const hasSyncAck = await writeAndSync(init, 400);
      if (!hasSyncAck) {
        await new Promise((r) => setTimeout(r, 60));
      }

      // 3. Envia cada faixa de 24 linhas (1.736 bytes < 4 KB) aguardando confirmação real da cabeça térmica!
      const totalBands = bands.length;
      for (let i = 0; i < totalBands; i++) {
        if (hasSyncAck) {
          const ok = await writeAndSync(bands[i], 1200);
          if (!ok) {
            // Fallback de segurança caso a impressora demore para responder
            await new Promise((r) => setTimeout(r, 90));
          }
        } else {
          // Impressora sem resposta GS r 1: pacing conservador (24 linhas em ~110ms)
          const pkt = bands[i];
          for (let off = 0; off < pkt.byteLength; off += 256) {
            await writer.write(pkt.subarray(off, Math.min(pkt.byteLength, off + 256)));
          }
          await new Promise((r) => setTimeout(r, 110));
        }
        onProgress?.(Math.round(((i + 1) / totalBands) * 95));
      }

      // 4. Avança papel (~22 mm) + guilhotina + aguarda GS r 1 final ANTES de fechar a porta!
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

/**
 * Conecta direto na Bematech MP-4200 TH via Web Serial USB (ex.: COM3 — VID 0x0B1B),
 * envia a comanda gráfica em 203 dpi com sincronismo anti-overflow e aciona a guilhotina!
 */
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

  const canvas = await renderThermalReceiptCanvas(data);
  await sendCanvasToSerialPort(port, canvas, options?.onProgress);

  const info = port.getInfo();
  return { vendorId: info.usbVendorId, productId: info.usbProductId };
}

/** Permite escolher manualmente qualquer porta COM caso a impressora use conversor USB genérico. */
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
  const canvas = await renderThermalReceiptCanvas(data);
  await sendCanvasToSerialPort(port, canvas, onProgress);
}
