import { describe, it, expect } from "vitest";
import QRCode from "qrcode";
import {
  buildThermalReceiptHtml,
  compactPatientDisplayName,
  groupPlateItemsByPatient,
  shortMapLabel,
  type ReceiptModelMeta,
} from "@/lib/plate-receipt";
import { generateQRCodeMatrix } from "@/lib/qrcode";
import type { PlacedItem } from "@/lib/plate-nesting";

function makePlaced(id: string, label: string, x: number, y: number, w = 50, d = 45): PlacedItem {
  return {
    id,
    label,
    w,
    d,
    x,
    y,
    angle: 0,
    rotated: false,
    placedW: w,
    placedD: d,
  };
}

describe("plate-receipt — Comanda Térmica Bematech MP-4200 TH (80 mm)", () => {
  it("agrupa corretamente múltiplos modelos do mesmo paciente (ex.: JAMILE -> 3 TRABALHOS)", () => {
    const placed: PlacedItem[] = [
      makePlaced("1", "JAMILE · 16", 10, 10),
      makePlaced("2", "JAMILE · 46", 70, 10),
      makePlaced("3", "TELMA · 16-26", 10, 65),
      makePlaced("4", "JAMILE · 21", 130, 10),
    ];

    const metaById = new Map<string, ReceiptModelMeta>([
      [
        "1",
        {
          id: "1",
          fileName: "OMB BSB_6295-JAMILE-16-modelbase.stl",
          patient: "JAMILE",
          clinic: "OMB BSB",
          orderCode: "6295",
          teeth: "16",
          arch: "SUP",
          workType: "MODELO",
        },
      ],
      [
        "2",
        {
          id: "2",
          fileName: "OMB BSB_6295-JAMILE-46-modelbase.stl",
          patient: "Jamile ",
          clinic: "OMB BSB",
          orderCode: "6295",
          teeth: "46",
          arch: "INF",
          workType: "MODELO",
        },
      ],
      [
        "3",
        {
          id: "3",
          fileName: "OMB GOIANIA_6311 - TELMA ALVES--16-26-modelbase.stl",
          patient: "TELMA ALVES",
          clinic: "OMB GOIANIA",
          orderCode: "6311",
          teeth: "16-26",
          arch: "SUP",
          workType: "MODELO",
        },
      ],
      [
        "4",
        {
          id: "4",
          fileName: "OMB BSB_6295-JAMILE-21-troquel.stl",
          patient: "JAMILE",
          clinic: "OMB BSB",
          orderCode: "6295",
          teeth: "21",
          arch: "SUP",
          workType: "TROQUEL",
        },
      ],
    ]);

    const displayLabelById = new Map<string, string>([
      ["1", "JAMILE · 16"],
      ["2", "JAMILE · 46"],
      ["3", "TELMA · 16-26"],
      ["4", "JAMILE · 21"],
    ]);

    const { groups, mapNumberById } = groupPlateItemsByPatient(placed, metaById, displayLabelById);

    expect(groups).toHaveLength(2);
    expect(groups[0].patient).toBe("JAMILE");
    expect(groups[0].count).toBe(3);
    expect(groups[0].workCountLabel).toBe("3 TRABALHOS");
    expect(groups[0].orderCodes).toEqual(["6295"]);
    expect(groups[0].clinics).toEqual(["OMB BSB"]);
    expect(groups[0].pieces.map((p) => p.mapNumber)).toEqual([1, 2, 4]);

    expect(groups[1].patient).toBe("TELMA ALVES");
    expect(groups[1].count).toBe(1);
    expect(groups[1].workCountLabel).toBe("1 TRABALHO");
    expect(mapNumberById.get("3")).toBe(3);
  });

  it("gera HTML resumido (sem logo gigante, foco na impressora, FIM somente horário, resina, checklist curto e QR)", () => {
    const placed = [makePlaced("1", "JAMILE · 16", 10, 10), makePlaced("2", "JAMILE · 46", 70, 10)];
    const metaById = new Map<string, ReceiptModelMeta>([
      [
        "1",
        {
          id: "1",
          fileName: "a.stl",
          patient: "JAMILE <VIP>",
          clinic: "OMB BSB",
          orderCode: "6295",
          teeth: "16",
          arch: "SUP",
          workType: "MODELO",
        },
      ],
      [
        "2",
        {
          id: "2",
          fileName: "b.stl",
          patient: "JAMILE <VIP>",
          clinic: "OMB BSB",
          orderCode: "6295",
          teeth: "46",
          arch: "INF",
          workType: "MODELO",
        },
      ],
    ]);
    const displayLabelById = new Map<string, string>([
      ["1", "JAMILE · 16"],
      ["2", "JAMILE · 46"],
    ]);
    const { groups } = groupPlateItemsByPatient(placed, metaById, displayLabelById);

    const html80 = buildThermalReceiptHtml({
      printedAt: new Date("2026-12-21T15:54:00-03:00"),
      printerName: "HALOT SKY 2022",
      plateW: 198,
      plateD: 123,
      plateIndex: 0,
      totalPlates: 1,
      utilizationPct: 68,
      durationLabel: "1h 42m",
      completionLabel: "17:36",
      resin: "Dental Cinza",
      operator: "Samuel",
      notes: "Urgente entregar 18h",
      totalPieces: 2,
      patientGroups: groups,
      mapImageDataUrl: "data:image/png;base64,AAAA",
      mapRotatedVertical: false,
      paperFormat: "80mm",
      includeQrCode: true,
      hasLinkedBatch: true,
    });

    expect(html80).toContain("size: 80mm auto;");
    expect(html80).toContain("HALOT SKY 2022");
    expect(html80).toContain("FIM: 17:36");
    expect(html80).not.toContain("1h 42m");
    expect(html80).toContain("JAMILE &lt;VIP&gt;");
    expect(html80).toContain("×2");
    expect(html80).toContain("Dental Cinza");
    expect(html80).toContain("data:image/png;base64,AAAA");
    expect(html80).toContain("Retir.");
    expect(html80).toContain("CQ");
    expect(html80).toContain("<svg");
    expect(html80).not.toContain("DESTAQUE AQUI");
    expect(html80).not.toContain("Recebido por:");

    // Fast-path 80mm com bitmap já deitado de 576 dots (72mm)
    const html80Bitmap = buildThermalReceiptHtml(
      {
        printedAt: new Date("2026-12-21T15:54:00-03:00"),
        printerName: "HALOT SKY 2022",
        plateW: 198,
        plateD: 123,
        plateIndex: 0,
        totalPlates: 1,
        utilizationPct: 68,
        totalPieces: 2,
        patientGroups: groups,
        mapImageDataUrl: null,
        mapRotatedVertical: false,
        ticketOrientation: "landscape",
        paperFormat: "80mm",
      },
      { preRenderedThermalImageUrl: "data:image/png;base64,DEITADA576" }
    );
    expect(html80Bitmap).toContain("width: 72mm;");
    expect(html80Bitmap).toContain("data:image/png;base64,DEITADA576");

    const htmlA4 = buildThermalReceiptHtml({
      printedAt: new Date("2026-12-21T15:54:00-03:00"),
      printerName: "HALOT SKY 2022",
      plateW: 198,
      plateD: 123,
      plateIndex: 0,
      totalPlates: 2,
      utilizationPct: 68,
      totalPieces: 2,
      patientGroups: groups,
      mapImageDataUrl: null,
      mapRotatedVertical: false,
      paperFormat: "a4",
      includeQrCode: false,
    });
    expect(htmlA4).toContain("size: A4 portrait;");
    expect(htmlA4).toContain("MESA 1/2");
    expect(htmlA4).not.toContain("DESTAQUE AQUI");
  });

  it("encurta nomes compridos sem esmagar letras na comanda e nos rótulos do mapa", () => {
    expect(shortMapLabel("TELMA · 16-26")).toBe("TELMA");
    expect(shortMapLabel("MARIA LUCIENE · 21")).toBe("MARIA L.");
    expect(shortMapLabel("NEIDIMAR ALMEIDA · 16")).toBe("NEIDIMAR");

    expect(compactPatientDisplayName("RAYSSA MENDES")).toBe("RAYSSA MENDES");
    expect(compactPatientDisplayName("MARIA LUCIENE GOMES DE SOUSA SILVA")).toBe("MARIA LUCIENE");
    expect(compactPatientDisplayName("NEIDIMAR DE ALMEIDA SILVA")).toBe("NEIDIMAR ALMEIDA");
    expect(compactPatientDisplayName("TELMA ALVES DE MORAES")).toBe("TELMA ALVES");
  });

  it("gera QR Code ISO/IEC 18004 real (com Reed-Solomon e bits de formato) para abrir o sistema", () => {
    const url = "https://odontoprinte.onrender.com/fila";
    const mat = generateQRCodeMatrix(url);
    const ref = QRCode.create(url, { errorCorrectionLevel: "M" });

    expect(mat.length).toBe(ref.modules.size);
    for (let r = 0; r < mat.length; r++) {
      for (let c = 0; c < mat.length; c++) {
        expect(mat[r][c]).toBe(ref.modules.get(r, c) === 1);
      }
    }
    // Verifica o dark module obrigatório da especificação ISO/IEC 18004: (4*version + 9, 8) === true
    expect(mat[mat.length - 8][8]).toBe(true);
  });
});
