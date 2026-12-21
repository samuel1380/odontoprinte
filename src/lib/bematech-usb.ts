/**
 * Impressão Direta USB via Web Serial API para Bematech MP-4200 TH (e térmicas 80 mm ESC/POS).
 *
 * Funciona direto no Chrome / Edge sobre HTTPS SEM precisar instalar o Driver Spooler do Windows!
 * A Bematech MP-4200 TH aparece no Windows como "Dispositivo Serial USB (COMx)" (VID 0x0B1B / PID 0x0003).
 *
 * Fluxo técnico:
 * 1. Renderiza a comanda completa + desenho da mesa + QR Code em um Canvas P&B puro de 576 dots
 *    (largura nativa da cabeça térmica de 72 mm @ 203 dpi = 72 bytes/linha).
 * 2. Envia `1D F9 20 01` (comando oficial Bematech: ativa ESC/POS temporariamente — funciona tanto
 *    se a impressora estiver em ESC/BEMA de fábrica quanto em ESC/POS, sem alterar NVRAM!).
 * 3. Envia `1B 40` (ESC @) + faixas de 64 linhas em `1D 76 30 00` (GS v 0 Raster Bit Image).
 * 4. Avança papel (`1B 64 05`) e aciona a guilhotina automática (`1D 56 42 00`).
 */

import type { ThermalReceiptData } from "./plate-receipt";
import { generateQRCodeSvg } from "./qrcode";

/** Largura útil nativa da cabeça térmica 80 mm (Bematech MP-4200 TH: 72 mm × 8 dots/mm = 576 dots). */
export const THERMAL_DOTS_WIDTH = 576;
export const THERMAL_BYTES_PER_ROW = THERMAL_DOTS_WIDTH / 8; // 72 bytes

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
  }): Promise<void>;
  close(): Promise<void>;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
  readonly writable: WritableStream<Uint8Array> | null;
}

interface WebSerialNavigator {
  serial?: {
    getPorts(): Promise<WebSerialPort[]>;
    requestPort(options?: { filters?: Array<{ usbVendorId?: number; usbProductId?: number }> }): Promise<WebSerialPort>;
  };
}

export function isWebSerialSupported(): boolean {
  if (typeof navigator === "undefined") return false;
  return Boolean((navigator as unknown as WebSerialNavigator).serial);
}

/**
 * Empacota um buffer RGBA (largura múltipla de 8, padrão 576 dots) em comandos binários
 * Bematech/ESC-POS completos: switch temporário ESC/POS + ESC @ + bandas GS v 0 + avanço + guilhotina.
 */
export function encodeEscPosRasterPayload(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { bandHeight?: number; threshold?: number; cutPaper?: boolean }
): Uint8Array[] {
  if (width <= 0 || width % 8 !== 0) {
    throw new Error(`Largura térmica inválida (${width}): precisa ser múltipla de 8 dots.`);
  }
  if (height <= 0) {
    throw new Error("Altura da imagem térmica inválida.");
  }

  const bytesPerRow = width / 8;
  const bandHeight = Math.max(8, Math.min(255, options?.bandHeight ?? 64));
  const threshold = options?.threshold ?? 165;
  const packets: Uint8Array[] = [];

  // 1. Cabeçalho Bematech + ESC/POS:
  //    1D F9 20 01 -> comando oficial Bematech MP-4200 TH: ativa modo ESC/POS temporário (sem gravar NVRAM)
  //    1B 40       -> ESC @ (inicializa/limpa buffer da impressora)
  packets.push(new Uint8Array([0x1d, 0xf9, 0x20, 0x01, 0x1b, 0x40]));

  // 2. Envia imagem em faixas de `bandHeight` linhas via GS v 0 (1D 76 30 00 xL xH yL yH [bytes])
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
    packet[3] = 0x00; // m = 0 (modo normal 1:1 203 dpi)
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
            byteVal |= 1 << (7 - bit); // MSB-first = ponto preto queimado
          }
        }
        packet[dst++] = byteVal;
      }
    }
    packets.push(packet);
  }

  // 3. Avança papel para limpar a lâmina + aciona guilhotina automática Bematech!
  if (options?.cutPaper !== false) {
    // 1B 64 05 -> avança 5 linhas; 1D 56 42 00 -> GS V 66 0 (corte parcial limpo ESC/POS)
    packets.push(new Uint8Array([0x1b, 0x64, 0x05, 0x1d, 0x56, 0x42, 0x00]));
  } else {
    packets.push(new Uint8Array([0x1b, 0x64, 0x04]));
  }

  return packets;
}

/** Carrega uma dataURL (PNG/SVG) em HTMLImageElement para pintar no canvas térmico. */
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
 * Renderiza toda a comanda da mesa (ODONTOPRINT, data/hora, impressora, pacientes agrupados,
 * desenho real da mesa, checklist, assinatura e QR Code) em um Canvas P&B exato de 576 dots
 * pronto para a cabeça térmica da Bematech MP-4200 TH!
 */
export async function renderThermalReceiptCanvas(data: ThermalReceiptData): Promise<HTMLCanvasElement> {
  const W = THERMAL_DOTS_WIDTH;
  const pad = 12;
  const innerW = W - pad * 2;

  const mapImg = data.mapImageDataUrl ? await loadImage(data.mapImageDataUrl) : null;
  let qrImg: HTMLImageElement | null = null;
  if (data.includeQrCode !== false) {
    const svgStr = generateQRCodeSvg(data.qrTargetUrl || "https://odontoprint.app/fila", 136);
    const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgStr)}`;
    qrImg = await loadImage(svgDataUrl);
  }

  // Canvas de rascunho generoso (altura ajustada exatamente ao final!)
  const maxTempH = 5200;
  const temp = document.createElement("canvas");
  temp.width = W;
  temp.height = maxTempH;
  const ctx = temp.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, maxTempH);

  let y = 10;

  // 1. Banner preto ODONTOPRINT
  const bannerH = 92;
  ctx.fillStyle = "#000000";
  drawRoundedRect(ctx, pad, y, innerW, bannerH, 12);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "900 44px Arial, Helvetica, sans-serif";
  ctx.fillText("ODONTOPRINT", W / 2, y + 36);
  ctx.font = "700 18px Arial, Helvetica, sans-serif";
  ctx.fillText("COMANDA DE MESA · CONTROLE DE SETOR", W / 2, y + 72);
  y += bannerH + 14;

  // 2. Faixa Mesa + Totais
  const plateBadge =
    data.totalPlates > 1 ? `MESA ${data.plateIndex + 1} DE ${data.totalPlates}` : `MESA ${data.plateIndex + 1}`;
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

  // 3. Bloco de Metadados (Data/Hora, Impressora, Chapa, Previsão, Setor, Resina, Operador)
  const dateStr = data.printedAt.toLocaleDateString("pt-BR");
  const timeStr = data.printedAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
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

  // 4. Título seção Pacientes e Trabalhos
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

  // Cartões por paciente (PACIENTE: JAMILE  [3 TRABALHOS])
  for (const grp of data.patientGroups) {
    const cardPad = 12;
    const badgeFont = "900 17px Arial, Helvetica, sans-serif";
    ctx.font = badgeFont;
    const badgeText = grp.workCountLabel;
    const badgeW = Math.max(122, ctx.measureText(badgeText).width + 20);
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

    // Nome do paciente
    ctx.fillStyle = "#000000";
    ctx.font = "900 22px Arial, Helvetica, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    nameLines.forEach((ln, idx) => ctx.fillText(ln, pad + cardPad, y + cardPad + idx * 26));

    // Selo preto "3 TRABALHOS"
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
      // Quadradinho checkbox desenhado à mão (sempre nítido!)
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
      const numStr = `#${pc.mapNumber}`;
      ctx.fillText(numStr, pad + cardPad + 26, cy + 2);

      ctx.font = "700 19px Arial, Helvetica, sans-serif";
      ctx.fillText(detail.slice(0, 26), pad + cardPad + 66, cy + 2);

      ctx.font = "700 16px Consolas, monospace";
      ctx.textAlign = "right";
      ctx.fillText(`${pc.placedW}×${pc.placedD}`, W - pad - cardPad, cy + 4);
      cy += 30;
    }

    y += cardH + 12;
  }

  // 5. Desenho Real da Mesa em P&B de 203 dpi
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
  y += 42;

  // 8. Rodapé com QR Code
  if (qrImg) {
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

    const qrSize = 112;
    ctx.drawImage(qrImg, W - pad - qrSize, y, qrSize, qrSize);
    ctx.fillStyle = "#000000";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.font = "900 20px Arial, Helvetica, sans-serif";
    ctx.fillText("ODONTOPRINT LAB", pad, y + 12);
    ctx.font = "700 17px Arial, Helvetica, sans-serif";
    ctx.fillText("Acompanhe o lote na Fila Digital", pad, y + 42);
    ctx.fillText(`${dateStr} · ${timeStr}`, pad, y + 68);
    y += qrSize + 18;
  }

  // 9. Linha final de corte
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
  y += 36;

  // Recorta exatamente na altura final utilizada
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
 * Conecta direto na Bematech MP-4200 TH via Web Serial USB (ex.: COM3 — VID 0x0B1B),
 * envia a comanda gráfica em 203 dpi e aciona a guilhotina automática — SEM driver do Windows!
 */
export async function printDirectToBematechUsb(
  data: ThermalReceiptData,
  options?: { forceSelectPort?: boolean; baudRate?: number }
): Promise<{ vendorId?: number; productId?: number }> {
  const nav = typeof navigator !== "undefined" ? (navigator as unknown as WebSerialNavigator) : null;
  if (!nav?.serial) {
    throw new Error(
      "Seu navegador não suporta USB direto (Web Serial). Use Google Chrome ou Microsoft Edge."
    );
  }

  let port: WebSerialPort | undefined;
  if (!options?.forceSelectPort) {
    const existing = await nav.serial.getPorts();
    // Prioriza Bematech (0x0B1B) caso já exista porta autorizada anteriormente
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
      // Se usuário cancelou, propaga erro limpo; se nenhum filtro bateu, permite tentar sem filtro
      if (err instanceof DOMException && err.name === "NotFoundError") {
        throw new Error(
          "Nenhuma porta Bematech selecionada. Se a impressora não apareceu na lista, clique em 'Trocar porta USB' ou verifique o cabo."
        );
      }
      throw err;
    }
  }

  const canvas = await renderThermalReceiptCanvas(data);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Falha ao gerar imagem térmica.");
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const packets = encodeEscPosRasterPayload(imgData.data, canvas.width, canvas.height, {
    bandHeight: 64,
    cutPaper: true,
  });

  const baudRate = options?.baudRate ?? 115200;
  await port.open({
    baudRate,
    dataBits: 8,
    stopBits: 1,
    parity: "none",
    bufferSize: 16384,
  });

  try {
    const writable = port.writable;
    if (!writable) throw new Error("Porta USB aberta sem canal de escrita.");
    const writer = writable.getWriter();
    try {
      for (let i = 0; i < packets.length; i++) {
        const pkt = packets[i];
        // Envia em blocos de 512 bytes com micro-pausa para não estourar buffer da cabeça térmica
        for (let off = 0; off < pkt.byteLength; off += 512) {
          await writer.write(pkt.subarray(off, Math.min(pkt.byteLength, off + 512)));
        }
        await new Promise((r) => setTimeout(r, i === 0 ? 50 : 14));
      }
      await new Promise((r) => setTimeout(r, 120));
    } finally {
      writer.releaseLock();
    }
  } finally {
    try {
      await port.close();
    } catch {
      //
    }
  }

  const info = port.getInfo();
  return { vendorId: info.usbVendorId, productId: info.usbProductId };
}

/** Permite escolher manualmente qualquer porta COM caso a impressora use conversor USB genérico. */
export async function pickAnySerialPortAndPrint(data: ThermalReceiptData): Promise<void> {
  const nav = typeof navigator !== "undefined" ? (navigator as unknown as WebSerialNavigator) : null;
  if (!nav?.serial) {
    throw new Error("Use Google Chrome ou Microsoft Edge para impressão USB direta.");
  }
  const port = await nav.serial.requestPort();
  const canvas = await renderThermalReceiptCanvas(data);
  const ctx = canvas.getContext("2d")!;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const packets = encodeEscPosRasterPayload(imgData.data, canvas.width, canvas.height, {
    bandHeight: 64,
    cutPaper: true,
  });

  await port.open({ baudRate: 115200, dataBits: 8, stopBits: 1, parity: "none", bufferSize: 16384 });
  try {
    const writer = port.writable?.getWriter();
    if (!writer) throw new Error("Porta serial sem escrita.");
    try {
      for (let i = 0; i < packets.length; i++) {
        const pkt = packets[i];
        for (let off = 0; off < pkt.byteLength; off += 512) {
          await writer.write(pkt.subarray(off, Math.min(pkt.byteLength, off + 512)));
        }
        await new Promise((r) => setTimeout(r, i === 0 ? 50 : 14));
      }
      await new Promise((r) => setTimeout(r, 120));
    } finally {
      writer.releaseLock();
    }
  } finally {
    try {
      await port.close();
    } catch {
      //
    }
  }
}
