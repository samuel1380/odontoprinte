/**
 * Gerador oficial de QR Code Model 2 (ISO/IEC 18004) com correção de erro Reed-Solomon (Nível M — 15%),
 * bits de formato BCH(15,5) e zona de silêncio (quiet zone) padrão de 4 módulos para leitura instantânea
 * em câmeras de celular e papel térmico 203 dpi (Bematech MP-4200 TH).
 */

import QRCode from "qrcode";

/**
 * Gera a matriz booleana oficial ISO/IEC 18004 do QR Code (true = módulo preto, false = módulo branco).
 */
export function generateQRCodeMatrix(text: string): boolean[][] {
  const payload = text && text.trim().length > 0 ? text.trim() : "https://odontoprint.app";
  const qr = QRCode.create(payload, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  const matrix: boolean[][] = Array.from({ length: size }, (_, r) =>
    Array.from({ length: size }, (_, c) => qr.modules.get(r, c) === 1)
  );
  return matrix;
}

/**
 * Renderiza um SVG P&B puro (ISO/IEC 18004) com zona de silêncio padrão de 4 módulos ao redor.
 */
export function generateQRCodeSvg(text: string, sizePx = 160): string {
  const matrix = generateQRCodeMatrix(text);
  const n = matrix.length;
  const quiet = 4; // Zona de silêncio ISO/IEC 18004 obrigatória para leitura rápida em câmera
  const total = n + quiet * 2;
  const cellSize = sizePx / total;

  let rects = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        const x = ((c + quiet) * cellSize).toFixed(2);
        const y = ((r + quiet) * cellSize).toFixed(2);
        const s = (cellSize + 0.08).toFixed(2);
        rects += `<rect x="${x}" y="${y}" width="${s}" height="${s}" fill="#000000" />`;
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sizePx} ${sizePx}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges">
    <rect width="${sizePx}" height="${sizePx}" fill="#ffffff" />
    ${rects}
  </svg>`;
}
