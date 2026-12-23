import { describe, it, expect } from "vitest";
import QRCode from "qrcode";
import {
  buildThermalReceiptHtml,
  compactPatientDisplayName,
  flattenReceiptPieces,
  formatReceiptToothBadge,
  groupPlateItemsByPatient,
  isResinToothModel,
  shortMapLabel,
  suggestReceiptVisualMode,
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

  it("identifica dentes de resina, formata badge FDI e sugere modo visual automático da comanda", () => {
    expect(
      isResinToothModel({
        fileName: "UNOVITTA_6261 - JESSICA GOMES--25-crown_cad.stl",
        workType: "COROA",
      })
    ).toBe(true);
    expect(
      isResinToothModel({
        fileName: "ODC -PLANALTINA_6248 - JHONATA DA SILVA GOMES--12-11-21-waxup_slm_cad.stl",
        workType: null,
      })
    ).toBe(true);
    expect(
      isResinToothModel({
        fileName: "PAC99_CARGA_25.stl",
        workType: "CERAMICA_DE_CARGA",
      })
    ).toBe(true);
    expect(
      isResinToothModel({
        fileName: "PECA_PEQUENA.stl",
        workType: null,
        w: 9.5,
        d: 8.4,
      })
    ).toBe(true);

    // Modelos/arcadas, placas, gengivas e troquéis continuam como sombra da mesa
    expect(
      isResinToothModel({
        fileName: "OMB BSB_6295-RAYSSA-MENDES-16-modelbase.stl",
        workType: null,
        w: 58,
        d: 48,
      })
    ).toBe(false);
    expect(
      isResinToothModel({
        fileName: "OMB_6295-RAYSSA-16-modelgingiva.stl",
        workType: "GENGIVA",
        w: 14,
        d: 12,
      })
    ).toBe(false);
    expect(
      isResinToothModel({
        fileName: "OdontoPrime_PAC45_Troquel.stl",
        workType: "MODELO_COM_TROQUEL",
        w: 15,
        d: 14,
      })
    ).toBe(false);
    // Mesmo se workType vier como COROA/CERAMICA_DE_CARGA, modelbase/troquel explícitos no nome vencem
    expect(
      isResinToothModel({
        fileName: "ODC_6300 - JOAO--46-coroa-modelbase.stl",
        workType: "COROA",
        w: 55,
        d: 48,
      })
    ).toBe(false);
    expect(
      isResinToothModel({
        fileName: "PAC10_46_coroa_troquel.stl",
        workType: "COROA",
        w: 16,
        d: 14,
      })
    ).toBe(false);

    // Badges de dente FDI
    expect(formatReceiptToothBadge("25", "SUP")).toBe("D25");
    expect(formatReceiptToothBadge("12-11-21", "SUP")).toBe("12-11-21");
    expect(formatReceiptToothBadge(null, "INF")).toBe("INF");
    expect(formatReceiptToothBadge(null, null)).toBeNull();

    // Sugestão de modo visual: só modelos -> "map"; só dentes -> "photos"; mista -> "both"
    const onlyModelsPlaced = [makePlaced("m1", "RAYSSA", 5, 5, 58, 48), makePlaced("m2", "TELMA", 70, 5, 55, 45)];
    const onlyModelsMeta = new Map<string, ReceiptModelMeta>([
      ["m1", { id: "m1", fileName: "RAYSSA-16-modelbase.stl", patient: "RAYSSA", workType: null }],
      ["m2", { id: "m2", fileName: "TELMA-26-modelbase.stl", patient: "TELMA", workType: null }],
    ]);
    expect(suggestReceiptVisualMode(onlyModelsPlaced, onlyModelsMeta)).toBe("map");

    const teethPlaced = [makePlaced("t1", "FELIPE", 5, 5, 9, 10), makePlaced("t2", "JESSICA", 20, 5, 8, 8)];
    const teethMeta = new Map<string, ReceiptModelMeta>([
      ["t1", { id: "t1", fileName: "FELIPE--46-crown_cad.stl", patient: "FELIPE", workType: "COROA" }],
      ["t2", { id: "t2", fileName: "JESSICA--25-crown_cad.stl", patient: "JESSICA", workType: "COROA" }],
    ]);
    expect(suggestReceiptVisualMode(teethPlaced, teethMeta)).toBe("photos");

    const mixedPlaced = [
      makePlaced("m1", "RAYSSA", 5, 5, 58, 48),
      makePlaced("m2", "TELMA", 70, 5, 55, 45),
      makePlaced("t1", "JESSICA", 130, 5, 8, 8),
    ];
    const mixedMeta = new Map<string, ReceiptModelMeta>([
      ["m1", { id: "m1", fileName: "RAYSSA-16-modelbase.stl", patient: "RAYSSA", workType: null }],
      ["m2", { id: "m2", fileName: "TELMA-26-modelbase.stl", patient: "TELMA", workType: null }],
      ["t1", { id: "t1", fileName: "JESSICA--25-crown_cad.stl", patient: "JESSICA", workType: "COROA" }],
    ]);
    expect(suggestReceiptVisualMode(mixedPlaced, mixedMeta)).toBe("both");

    // Mesa 50/50 (2 modelos + 2 coroas) também deve sugerir "both" para não esconder a sombra dos modelos
    const halfMixedPlaced = [
      makePlaced("m1", "RAYSSA", 5, 5, 58, 48),
      makePlaced("m2", "TELMA", 70, 5, 55, 45),
      makePlaced("t1", "JESSICA", 130, 5, 8, 8),
      makePlaced("t2", "FELIPE", 145, 5, 9, 10),
    ];
    const halfMixedMeta = new Map<string, ReceiptModelMeta>([
      ["m1", { id: "m1", fileName: "RAYSSA-16-modelbase.stl", patient: "RAYSSA", workType: null }],
      ["m2", { id: "m2", fileName: "TELMA-26-modelbase.stl", patient: "TELMA", workType: null }],
      ["t1", { id: "t1", fileName: "JESSICA--25-crown_cad.stl", patient: "JESSICA", workType: "COROA" }],
      ["t2", { id: "t2", fileName: "FELIPE--46-crown_cad.stl", patient: "FELIPE", workType: "COROA" }],
    ]);
    expect(suggestReceiptVisualMode(halfMixedPlaced, halfMixedMeta)).toBe("both");
  });

  it("gera comanda em modo 'photos' com cartões individuais de anatomia 3D (e fallback SEM 3D) e modo 'both' com mapa + fotos", () => {
    const placed = [
      makePlaced("t1", "FELIPE", 5, 5, 8.8, 10.0),
      makePlaced("t2", "MARIA CLARA", 20, 5, 8.4, 11.1),
      makePlaced("t3", "JHONATA", 35, 5, 13.5, 14.1),
    ];
    const metaById = new Map<string, ReceiptModelMeta>([
      [
        "t1",
        {
          id: "t1",
          fileName: "ODC - PORTAL SHOPPING_6264 - FELIPE SANTOS--46-crown_cad.stl",
          patient: "FELIPE SANTOS",
          orderCode: "6264",
          teeth: "46",
          arch: "INF",
          workType: "COROA",
        },
      ],
      [
        "t2",
        {
          id: "t2",
          fileName: "INSTITUTO MAIS SORRISO_6315 - MARIA CLARA--46-crown_cad.stl",
          patient: "MARIA CLARA",
          orderCode: "6315",
          teeth: "46",
          arch: "INF",
          workType: "COROA",
        },
      ],
      [
        "t3",
        {
          id: "t3",
          fileName: "ODC -PLANALTINA_6248 - JHONATA <VIP>--12-11-21-waxup_slm_cad.stl",
          patient: "JHONATA <VIP>",
          orderCode: "6248",
          teeth: "12-11-21",
          arch: "SUP",
          workType: "COROA",
        },
      ],
    ]);
    const displayLabelById = new Map<string, string>([
      ["t1", "FELIPE"],
      ["t2", "MARIA C."],
      ["t3", "JHONATA"],
    ]);
    const { groups } = groupPlateItemsByPatient(placed, metaById, displayLabelById);

    const flat = flattenReceiptPieces(groups);
    expect(flat.map((p) => [p.mapNumber, p.patient, p.teeth])).toEqual([
      [1, "FELIPE SANTOS", "46"],
      [2, "MARIA CLARA", "46"],
      [3, "JHONATA <VIP>", "12-11-21"],
    ]);

    const toothImageById = new Map<string, string>([
      ["t1", "data:image/png;base64,FELIPE46"],
      ["t3", "data:image/png;base64,JHONATA121121"],
      // t2 propositalmente ausente -> deve renderizar fallback "SEM 3D"
    ]);

    const htmlPhotos = buildThermalReceiptHtml({
      printedAt: new Date("2026-12-23T09:15:00-03:00"),
      printerName: "HALOT SKY 2022",
      plateW: 198,
      plateD: 123,
      plateIndex: 0,
      totalPlates: 1,
      utilizationPct: 8,
      completionLabel: "10:40",
      resin: "Carga Cerâmica",
      totalPieces: 3,
      patientGroups: groups,
      mapImageDataUrl: "data:image/png;base64,MAPA_SOMBRA",
      mapRotatedVertical: false,
      paperFormat: "a4",
      visualMode: "photos",
      toothImageById,
      includeQrCode: true,
    });

    expect(htmlPhotos).toContain("tooth-grid");
    expect(htmlPhotos).toContain("data:image/png;base64,FELIPE46");
    expect(htmlPhotos).toContain("data:image/png;base64,JHONATA121121");
    expect(htmlPhotos).toContain("SEM 3D");
    expect(htmlPhotos).toContain("D46");
    expect(htmlPhotos).toContain("12-11-21");
    expect(htmlPhotos).toContain("FELIPE SANTOS");
    expect(htmlPhotos).toContain("MARIA CLARA");
    expect(htmlPhotos).toContain("JHONATA &lt;VIP&gt;");
    // Em modo "photos", a sombra da mesa NÃO aparece
    expect(htmlPhotos).not.toContain("data:image/png;base64,MAPA_SOMBRA");

    const htmlBoth = buildThermalReceiptHtml({
      printedAt: new Date("2026-12-23T09:15:00-03:00"),
      printerName: "HALOT SKY 2022",
      plateW: 198,
      plateD: 123,
      plateIndex: 0,
      totalPlates: 1,
      utilizationPct: 8,
      totalPieces: 3,
      patientGroups: groups,
      mapImageDataUrl: "data:image/png;base64,MAPA_SOMBRA",
      mapRotatedVertical: false,
      paperFormat: "a4",
      visualMode: "both",
      toothImageById,
      includeQrCode: true,
    });

    expect(htmlBoth).toContain("tooth-grid");
    expect(htmlBoth).toContain("data:image/png;base64,MAPA_SOMBRA");
    expect(htmlBoth).toContain("data:image/png;base64,FELIPE46");
  });
});
