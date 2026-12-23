import { describe, it, expect } from "vitest";
import {
  computeLandscapePhotosLayout,
  encodeEscPosRasterBands,
  encodeEscPosRasterPayload,
  SAFE_BAND_HEIGHT,
  THERMAL_BYTES_PER_ROW,
  THERMAL_DOTS_WIDTH,
} from "@/lib/bematech-usb";
import { THERMAL_TOOTH_PHOTO_PX } from "@/lib/plate-receipt";

describe("bematech-usb — Impressão direta ESC/POS anti-overflow para Bematech MP-4200 TH", () => {
  it("empacota ESC @ limpo, bandas GS v 0 menores que 4 KB (24 linhas = 1.736 bytes) e avanço + guilhotina", () => {
    const width = THERMAL_DOTS_WIDTH; // 576 dots = 72 bytes/linha
    const height = 60; // 24 + 24 + 12 = 3 bandas
    const rgba = new Uint8ClampedArray(width * height * 4);
    rgba.fill(255); // papel todo branco

    // Pinta os 8 primeiros pixels da linha 0 como padrão 10101010 (0xAA)
    for (let x = 0; x < 8; x++) {
      if (x % 2 === 0) {
        const i = x * 4;
        rgba[i] = 0;
        rgba[i + 1] = 0;
        rgba[i + 2] = 0;
      }
    }
    // Pinta pixel 0 da linha 59 (última linha da 3ª banda) como preto (0x80)
    const lastIdx = 59 * width * 4;
    rgba[lastIdx] = 0;
    rgba[lastIdx + 1] = 0;
    rgba[lastIdx + 2] = 0;

    const { init, bands, footer } = encodeEscPosRasterBands(rgba, width, height, {
      bandHeight: SAFE_BAND_HEIGHT,
      cutPaper: true,
    });

    // Init limpo: apenas ESC @ (sem prefixo proprietário cego!)
    expect(Array.from(init)).toEqual([0x1b, 0x40]);

    // 3 bandas seguras (24 + 24 + 12), TODAS bem menores que o buffer RX de 4.096 bytes da MP-4200 TH!
    expect(bands).toHaveLength(3);
    for (const b of bands) {
      expect(b.byteLength).toBeLessThan(2048);
    }

    // Banda 1: 24 linhas × 72 bytes
    expect(Array.from(bands[0].subarray(0, 8))).toEqual([
      0x1d, 0x76, 0x30, 0x00, THERMAL_BYTES_PER_ROW, 0x00, 24, 0x00,
    ]);
    expect(bands[0].byteLength).toBe(8 + 24 * THERMAL_BYTES_PER_ROW);
    expect(bands[0][8]).toBe(0xaa);
    expect(bands[0][9]).toBe(0x00);

    // Banda 2: 24 linhas
    expect(bands[1][6]).toBe(24);

    // Banda 3: 12 linhas restantes; linha 11 (índice 59) tem bit 0x80
    expect(bands[2][6]).toBe(12);
    expect(bands[2][8 + 11 * THERMAL_BYTES_PER_ROW]).toBe(0x80);

    // Rodapé: avança 6 linhas (~22 mm > distância cabeça-guilhotina) + corte parcial (GS V 66 0)
    expect(Array.from(footer)).toEqual([0x1b, 0x64, 0x06, 0x1d, 0x56, 0x42, 0x00]);

    // Helper plano retorna [init, ...bands, footer]
    expect(encodeEscPosRasterPayload(rgba, width, height)).toHaveLength(5);
  });

  it("preserva foto 1:1 (160×160 dots) mesmo com observação preenchida e evita colisão no cabeçalho (1..6 dentes)", () => {
    for (const count of [1, 2, 3, 4, 6]) {
      for (const hasNotes of [false, true]) {
        const lay = computeLandscapePhotosLayout({
          pieceCount: count,
          hasNotes,
          includeQr: true,
          showMap: false,
          mapColW: 0,
        });

        // Foto dentro do cartão SEMPRE cabe 1:1 sem reamostrar o dithering Atkinson!
        expect(lay.photoAvailH, `count=${count} notes=${hasNotes}`).toBeGreaterThanOrEqual(
          THERMAL_TOOTH_PHOTO_PX
        );
        expect(lay.photoAvailW, `count=${count} notes=${hasNotes}`).toBeGreaterThanOrEqual(
          THERMAL_TOOTH_PHOTO_PX
        );

        // Cartões nunca vazam da altura da bobina (576 dots)
        const gridBottom = lay.gridStartY + lay.cardRows * lay.cardH + (lay.cardRows - 1) * lay.cardGap;
        expect(gridBottom).toBeLessThanOrEqual(THERMAL_DOTS_WIDTH - lay.pad);

        // Largura mínima evita colisão entre NOME DA IMPRESSORA, FIM HH:MM e metadados no cabeçalho
        expect(lay.totalW).toBeGreaterThanOrEqual(780);
      }
    }
  });
});
