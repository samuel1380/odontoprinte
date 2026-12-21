import { describe, it, expect } from "vitest";
import { encodeEscPosRasterPayload, THERMAL_BYTES_PER_ROW, THERMAL_DOTS_WIDTH } from "@/lib/bematech-usb";

describe("bematech-usb — Impressão direta ESC/POS para Bematech MP-4200 TH", () => {
  it("empacota cabeçalho Bematech (1D F9 20 01 + ESC @), bandas GS v 0 de 64 linhas e guilhotina (1D 56 42 00)", () => {
    const width = THERMAL_DOTS_WIDTH; // 576 dots = 72 bytes/linha
    const height = 150; // 64 + 64 + 22 = 3 bandas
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
    // Pinta pixel 0 da linha 149 (última linha da 3ª banda) como preto (0x80)
    const lastIdx = 149 * width * 4;
    rgba[lastIdx] = 0;
    rgba[lastIdx + 1] = 0;
    rgba[lastIdx + 2] = 0;

    const packets = encodeEscPosRasterPayload(rgba, width, height, {
      bandHeight: 64,
      cutPaper: true,
    });

    // 1 cabeçalho + 3 bandas + 1 guilhotina = 5 pacotes
    expect(packets).toHaveLength(5);

    // Cabeçalho Bematech switch temporário ESC/POS + ESC @
    expect(Array.from(packets[0])).toEqual([0x1d, 0xf9, 0x20, 0x01, 0x1b, 0x40]);

    // Banda 1: 64 linhas × 72 bytes
    expect(Array.from(packets[1].subarray(0, 8))).toEqual([
      0x1d, 0x76, 0x30, 0x00, THERMAL_BYTES_PER_ROW, 0x00, 64, 0x00,
    ]);
    expect(packets[1].byteLength).toBe(8 + 64 * THERMAL_BYTES_PER_ROW);
    expect(packets[1][8]).toBe(0xaa); // bits 10101010 MSB-first!
    expect(packets[1][9]).toBe(0x00); // restante branco

    // Banda 2: 64 linhas
    expect(packets[2][6]).toBe(64);
    expect(packets[2].byteLength).toBe(8 + 64 * THERMAL_BYTES_PER_ROW);

    // Banda 3: 22 linhas restantes
    expect(packets[3][6]).toBe(22);
    expect(packets[3].byteLength).toBe(8 + 22 * THERMAL_BYTES_PER_ROW);
    // Última linha da banda 3 (índice 21) -> byte 0 = 0x80
    expect(packets[3][8 + 21 * THERMAL_BYTES_PER_ROW]).toBe(0x80);

    // Rodapé: avança 5 linhas (1B 64 05) + guilhotina (1D 56 42 00)
    expect(Array.from(packets[4])).toEqual([0x1b, 0x64, 0x05, 0x1d, 0x56, 0x42, 0x00]);
  });
});
