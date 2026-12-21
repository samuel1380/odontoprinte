import { describe, it, expect } from "vitest";
import { inflateRawSync } from "node:zlib";
import {
  buildMultiObject3mf,
  buildSeparateStlsZip,
  computeCenteredPlateWorldBounds,
  crc32,
  sanitizeExportFileName,
} from "@/lib/plate-export";
import { parseStlDimensions } from "@/lib/plate-nesting";

/** Gera malha 3D de um prisma retangular (12 triângulos, 8 vértices únicos). */
function makeBoxPositions(w: number, d: number, h: number, ox = 0, oy = 0, oz = 0): Float32Array {
  const v = [
    [ox, oy, oz], [ox + w, oy, oz], [ox + w, oy + d, oz], [ox, oy + d, oz],
    [ox, oy, oz + h], [ox + w, oy, oz + h], [ox + w, oy + d, oz + h], [ox, oy + d, oz + h],
  ];
  const faces = [
    [0, 2, 1], [0, 3, 2],
    [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5],
    [2, 3, 7], [2, 7, 6],
    [3, 0, 4], [3, 4, 7],
  ];
  const out = new Float32Array(faces.length * 9);
  let k = 0;
  for (const [a, b, c] of faces) {
    out[k++] = v[a][0]; out[k++] = v[a][1]; out[k++] = v[a][2];
    out[k++] = v[b][0]; out[k++] = v[b][1]; out[k++] = v[b][2];
    out[k++] = v[c][0]; out[k++] = v[c][1]; out[k++] = v[c][2];
  }
  return out;
}

/** Parser ZIP real para validar CRC-32, headers, descompressão DEFLATE e conteúdos! */
function readZipEntries(zipBytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder();
  const files = new Map<string, Uint8Array>();

  // Localiza End of Central Directory (0x06054b50)
  let eocd = -1;
  for (let i = zipBytes.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  expect(eocd).toBeGreaterThanOrEqual(0);

  const count = view.getUint16(eocd + 10, true);
  let cdOff = view.getUint32(eocd + 16, true);

  for (let i = 0; i < count; i++) {
    expect(view.getUint32(cdOff, true)).toBe(0x02014b50);
    const method = view.getUint16(cdOff + 10, true);
    const expectedCrc = view.getUint32(cdOff + 16, true);
    const compSize = view.getUint32(cdOff + 20, true);
    const uncompSize = view.getUint32(cdOff + 24, true);
    const nameLen = view.getUint16(cdOff + 28, true);
    const extraLen = view.getUint16(cdOff + 30, true);
    const commentLen = view.getUint16(cdOff + 32, true);
    const localOff = view.getUint32(cdOff + 42, true);

    const name = decoder.decode(zipBytes.subarray(cdOff + 46, cdOff + 46 + nameLen));
    cdOff += 46 + nameLen + extraLen + commentLen;

    // Valida Local File Header
    expect(view.getUint32(localOff, true)).toBe(0x04034b50);
    const lNameLen = view.getUint16(localOff + 26, true);
    const lExtraLen = view.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const rawComp = zipBytes.subarray(dataStart, dataStart + compSize);

    let data: Uint8Array;
    if (method === 0) {
      data = rawComp;
    } else if (method === 8) {
      data = new Uint8Array(inflateRawSync(rawComp));
    } else {
      throw new Error(`Método ZIP inesperado: ${method}`);
    }

    expect(data.byteLength).toBe(uncompSize);
    expect(crc32(data)).toBe(expectedCrc);
    files.set(name, data);
  }

  return files;
}

describe("plate-export — 3MF multi-objeto e ZIP de STLs separados", () => {
  it("gera arquivo .3mf válido (OPC/ZIP) com cada paciente em <object> independente + <item transform>", async () => {
    const boxA = makeBoxPositions(50, 40, 18, 12, -8, 5); // deslocado de propósito na origem!
    const boxB = makeBoxPositions(36, 52, 22, -4, 3, 2);

    const bytes = await buildMultiObject3mf(
      [
        { positions: boxA, x: 10, y: 15, angle: 0, dropToBed: true, name: "RAYSSA · 16" },
        { positions: boxB, x: 95, y: 40, angle: 90, dropToBed: true, name: "TELMA & SILVA <46>" },
      ],
      { plateW: 198, plateD: 123, plateLabel: "Halot Sky 2022" }
    );

    const files = readZipEntries(bytes);
    expect(files.has("[Content_Types].xml")).toBe(true);
    expect(files.has("_rels/.rels")).toBe(true);
    expect(files.has("3D/3dmodel.model")).toBe(true);

    const modelXml = new TextDecoder().decode(files.get("3D/3dmodel.model")!);
    expect(modelXml).toContain('unit="millimeter"');
    expect(modelXml).toContain('xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"');

    // Cada peça sai em seu próprio <object> separado (NÃO fundido!) com nome escapado
    expect(modelXml).toContain('<object id="1" name="RAYSSA · 16" type="model">');
    expect(modelXml).toContain('<object id="2" name="TELMA &amp; SILVA &lt;46&gt;" type="model">');

    // Deduplicação: cubo tem 12 triângulos mas apenas 8 vértices únicos (×2 peças = 16 vértices)
    const vertexMatches = modelXml.match(/<vertex /g) || [];
    const triMatches = modelXml.match(/<triangle /g) || [];
    expect(vertexMatches.length).toBe(16);
    expect(triMatches.length).toBe(24);

    // 2 itens separados no <build>, cada um com sua matriz transform exata!
    const itemRegex = /<item objectid="(\d+)" transform="([^"]+)"\/>/g;
    const items: Array<{ id: number; m: number[] }> = [];
    let m: RegExpExecArray | null;
    while ((m = itemRegex.exec(modelXml)) !== null) {
      items.push({ id: Number(m[1]), m: m[2].split(" ").map(Number) });
    }
    expect(items).toHaveLength(2);

    // Verifica paridade matemática 1:1 com a chapa centralizada (origin = 99, 61.5)
    // Peça A: x=10, w=50 -> centerX=35 -> tx = 35 - 99 = -64; y=15, d=40 -> centerY=35 -> ty = 35 - 61.5 = -26.5
    expect(items[0].id).toBe(1);
    expect(items[0].m.slice(0, 9)).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(items[0].m[9]).toBeCloseTo(-64, 3);
    expect(items[0].m[10]).toBeCloseTo(-26.5, 3);
    expect(items[0].m[11]).toBe(0);

    // Peça B (girada 90° -> 52×36): x=95, w=52 -> centerX=121 -> tx = 22; y=40, d=36 -> centerY=58 -> ty = -3.5
    expect(items[1].id).toBe(2);
    expect(items[1].m[9]).toBeCloseTo(22, 3);
    expect(items[1].m[10]).toBeCloseTo(-3.5, 3);
    expect(items[1].m[11]).toBe(0);

    // Valida que os limites reconstruídos (local + transform) batem com computeCenteredPlateWorldBounds
    const obj2Match = modelXml.match(/<object id="2"[\s\S]*?<\/object>/);
    expect(obj2Match).toBeTruthy();
    const vRegex = /<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    let vm: RegExpExecArray | null;
    while ((vm = vRegex.exec(obj2Match![0])) !== null) {
      const wx = Number(vm[1]) + items[1].m[9];
      const wy = Number(vm[2]) + items[1].m[10];
      const wz = Number(vm[3]) + items[1].m[11];
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
    }
    const expectedB = computeCenteredPlateWorldBounds(boxB, 95, 40, 90, 198, 123);
    expect(minX).toBeCloseTo(expectedB.minX, 2);
    expect(maxX).toBeCloseTo(expectedB.maxX, 2);
    expect(minY).toBeCloseTo(expectedB.minY, 2);
    expect(maxY).toBeCloseTo(expectedB.maxY, 2);
    expect(minZ).toBeCloseTo(0, 3);
    expect(maxZ).toBeCloseTo(22, 2);
  });

  it("gera ZIP com 1 STL binário independente por paciente (girado, rente a Z=0 e posicionado)", async () => {
    const boxA = makeBoxPositions(55, 48, 20);
    const boxB = makeBoxPositions(42, 30, 15);

    const zipBytes = buildSeparateStlsZip(
      [
        { positions: boxA, x: 5, y: 8, angle: 0, dropToBed: true, name: "TELMA · 16-26" },
        { positions: boxB, x: 80, y: 20, angle: 90, dropToBed: true, name: "MARIA LUCIENE · 31" },
      ],
      { plateW: 198, plateD: 123, plateLabel: "Halot Sky 2022" }
    );

    const files = readZipEntries(zipBytes);
    expect(files.has("01_TELMA_16-26.stl")).toBe(true);
    expect(files.has("02_MARIA_LUCIENE_31.stl")).toBe(true);
    expect(files.has("POSICOES_HALOT_BOX.txt")).toBe(true);

    // Cada STL é um arquivo binário individual válido com suas próprias dimensões rotacionadas!
    const stl1Bytes = files.get("01_TELMA_16-26.stl")!;
    const stl2Bytes = files.get("02_MARIA_LUCIENE_31.stl")!;
    const dim1 = await parseStlDimensions(
      stl1Bytes.buffer.slice(stl1Bytes.byteOffset, stl1Bytes.byteOffset + stl1Bytes.byteLength)
    );
    const dim2 = await parseStlDimensions(
      stl2Bytes.buffer.slice(stl2Bytes.byteOffset, stl2Bytes.byteOffset + stl2Bytes.byteLength)
    );

    expect(dim1.x).toBeCloseTo(55, 1);
    expect(dim1.y).toBeCloseTo(48, 1);
    expect(dim1.z).toBeCloseTo(20, 1);
    expect(dim1.triangles).toBe(12);

    // Modelo 2 girado 90°: 42×30 vira 30×42
    expect(dim2.x).toBeCloseTo(30, 1);
    expect(dim2.y).toBeCloseTo(42, 1);
    expect(dim2.z).toBeCloseTo(15, 1);
    expect(dim2.triangles).toBe(12);

    const txt = new TextDecoder().decode(files.get("POSICOES_HALOT_BOX.txt")!);
    expect(txt).toContain("01_TELMA_16-26.stl");
    expect(txt).toContain("02_MARIA_LUCIENE_31.stl");
  });

  it("preserva coordenadas exatas em ângulos diagonais (35° e 145°) e deduplica malha grande rapidamente", async () => {
    const diagA = makeBoxPositions(48, 32, 16, 5, -7, 3);
    const diagB = makeBoxPositions(40, 28, 19, -2, 4, 1);

    // Malha maior com ~10.000 triângulos (grade 70×70×2) para testar growTable + deflate
    const gridN = 70;
    const bigTris = new Float32Array(gridN * gridN * 2 * 9);
    let o = 0;
    for (let j = 0; j < gridN; j++) {
      for (let i = 0; i < gridN; i++) {
        const x0 = i * 0.5, x1 = (i + 1) * 0.5;
        const y0 = j * 0.5, y1 = (j + 1) * 0.5;
        const z0 = (i + j) * 0.05;
        bigTris[o++] = x0; bigTris[o++] = y0; bigTris[o++] = z0;
        bigTris[o++] = x1; bigTris[o++] = y0; bigTris[o++] = z0;
        bigTris[o++] = x1; bigTris[o++] = y1; bigTris[o++] = z0 + 1;

        bigTris[o++] = x0; bigTris[o++] = y0; bigTris[o++] = z0;
        bigTris[o++] = x1; bigTris[o++] = y1; bigTris[o++] = z0 + 1;
        bigTris[o++] = x0; bigTris[o++] = y1; bigTris[o++] = z0 + 1;
      }
    }

    const bytes = await buildMultiObject3mf(
      [
        { positions: diagA, x: 12.5, y: 18.2, angle: 35, dropToBed: true, name: "NEIDIMAR · 16" },
        { positions: diagB, x: 110.4, y: 44.8, angle: 145, dropToBed: true, name: "NEIDIMAR · 46" },
        { positions: bigTris, x: 60, y: 60, angle: 15, dropToBed: true, name: "MALHA DENSA" },
      ],
      { plateW: 198, plateD: 123 }
    );

    const files = readZipEntries(bytes);
    const modelXml = new TextDecoder().decode(files.get("3D/3dmodel.model")!);
    expect(modelXml).toContain('<object id="1" name="NEIDIMAR · 16" type="model">');
    expect(modelXml).toContain('<object id="2" name="NEIDIMAR · 46" type="model">');
    expect(modelXml).toContain('<object id="3" name="MALHA DENSA" type="model">');

    // Confirma que os bounds reconstruídos de diagA (35°) batem com computeCenteredPlateWorldBounds
    const item1 = modelXml.match(/<item objectid="1" transform="([^"]+)"\/>/);
    const obj1 = modelXml.match(/<object id="1"[\s\S]*?<\/object>/);
    expect(item1).toBeTruthy();
    expect(obj1).toBeTruthy();
    const m1 = item1![1].split(" ").map(Number);
    const vRegex = /<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    let vm: RegExpExecArray | null;
    while ((vm = vRegex.exec(obj1![0])) !== null) {
      const wx = Number(vm[1]) + m1[9];
      const wy = Number(vm[2]) + m1[10];
      const wz = Number(vm[3]) + m1[11];
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
    }
    const expA = computeCenteredPlateWorldBounds(diagA, 12.5, 18.2, 35, 198, 123);
    expect(minX).toBeCloseTo(expA.minX, 2);
    expect(maxX).toBeCloseTo(expA.maxX, 2);
    expect(minY).toBeCloseTo(expA.minY, 2);
    expect(maxY).toBeCloseTo(expA.maxY, 2);
    expect(minZ).toBeCloseTo(0, 3);
    expect(maxZ).toBeCloseTo(16, 2);
  });

  it("sanitiza nomes com acentos e símbolos para arquivos seguros em qualquer SO", () => {
    expect(sanitizeExportFileName("JOÃO CARLOS · 16-26")).toBe("JOAO_CARLOS_16-26");
    expect(sanitizeExportFileName("  /// ***  ")).toBe("modelo");
  });
});
