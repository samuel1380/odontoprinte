/**
 * Exportador Multi-Objeto para Montagem de Mesa (100% local no navegador, zero dependências externas).
 *
 * Resolve a limitação estrutural do formato STL único (que funde todos os modelos em um único bloco):
 * 1. `buildMultiObject3mf` — gera um arquivo `.3mf` padrão (3MF Core Spec 1.2.3) contendo
 *    CADA modelo como um `<object id="k" name="PACIENTE" type="model">` independente com seu
 *    próprio `<item transform="..."/>` já posicionado no encaixe quebra-cabeça em torno do centro
 *    da chapa (padrão Halot Box / Chitubox / Lychee / Anycubic / Creality Print) e rente a Z=0.
 * 2. `buildSeparateStlsZip` — gera um arquivo `.zip` com 1 `.stl` binário separado por paciente
 *    (ex.: `01_RAYSSA_16.stl`, `02_TELMA_16-26.stl`), cada um já rotacionado no ângulo ótimo,
 *    nivelado em Z=0 e posicionado em relação ao centro da chapa, + `POSICOES_HALOT_BOX.txt`.
 */

import {
  buildPositionedStl,
  computeRotatedBounds,
  rotPt,
  type PlacementSpec,
} from "./plate-nesting";

export interface NamedPlacementSpec extends PlacementSpec {
  /** Nome legível do modelo/paciente (ex.: "TELMA · 16-26") */
  name: string;
}

export interface PlateExportOptions {
  /** Largura da chapa em mm (para centralizar origem em (0,0) estilo Halot Box / Chitubox) */
  plateW: number;
  /** Profundidade da chapa em mm */
  plateD: number;
  /** Nome da impressora / mesa para metadados */
  plateLabel?: string;
}

/* ============================================================================
 * 1. CRC-32 IEEE 802.3 + Escritor PKZIP 2.0 (DEFLATE nativo via CompressionStream)
 * ============================================================================ */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32Update(crc: number, bytes: Uint8Array): number {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function crc32(bytes: Uint8Array): number {
  return crc32Update(0, bytes);
}

const textEncoder = new TextEncoder();

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (let i = 0; i < chunks.length; i++) total += chunks[i].byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], off);
    off += chunks[i].byteLength;
  }
  return out;
}

/** Comprime chunks em DEFLATE raw usando CompressionStream nativo (fallback seguro para STORE). */
async function compressDeflateRaw(
  chunks: Uint8Array[]
): Promise<{ method: 0 | 8; data: Uint8Array; crc: number; uncompressedSize: number }> {
  let crcVal = 0;
  let uncompressedSize = 0;
  for (let i = 0; i < chunks.length; i++) {
    crcVal = crc32Update(crcVal, chunks[i]);
    uncompressedSize += chunks[i].byteLength;
  }

  if (typeof CompressionStream !== "undefined") {
    try {
      const cs = new CompressionStream("deflate-raw");
      const writer = cs.writable.getWriter();
      const reader = cs.readable.getReader();

      const outChunks: Uint8Array[] = [];
      const readPromise = (async () => {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) outChunks.push(value);
        }
      })();

      for (let i = 0; i < chunks.length; i++) {
        // Copia defensiva apenas se o view for sub-range de um buffer maior
        const c = chunks[i];
        await writer.write(c as BufferSource);
      }
      await writer.close();
      await readPromise;

      return {
        method: 8,
        data: concatUint8Arrays(outChunks),
        crc: crcVal,
        uncompressedSize,
      };
    } catch {
      // Fallback transparente para STORE se deflate-raw não estiver disponível
    }
  }

  return {
    method: 0,
    data: concatUint8Arrays(chunks),
    crc: crcVal,
    uncompressedSize,
  };
}

export interface ZipPreparedEntry {
  name: string;
  method: 0 | 8;
  crc: number;
  uncompressedSize: number;
  compressedData: Uint8Array;
}

/** Monta um arquivo PKZIP 2.0 válido com suporte UTF-8 completo (flag 0x0800). */
export function assembleZipArchive(entries: ZipPreparedEntry[]): Uint8Array {
  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    ((Math.max(0, now.getFullYear() - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  const encodedNames = entries.map((e) => textEncoder.encode(e.name));
  let localSectionSize = 0;
  let centralDirSize = 0;

  for (let i = 0; i < entries.length; i++) {
    const nameLen = encodedNames[i].byteLength;
    localSectionSize += 30 + nameLen + entries[i].compressedData.byteLength;
    centralDirSize += 46 + nameLen;
  }

  const totalSize = localSectionSize + centralDirSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  const offsets: number[] = [];

  let offset = 0;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const nameBytes = encodedNames[i];
    offsets.push(offset);

    // Local File Header (30 bytes + filename + payload)
    view.setUint32(offset, 0x04034b50, true);
    view.setUint16(offset + 4, 20, true); // version needed: 2.0
    view.setUint16(offset + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(offset + 8, e.method, true);
    view.setUint16(offset + 10, dosTime, true);
    view.setUint16(offset + 12, dosDate, true);
    view.setUint32(offset + 14, e.crc >>> 0, true);
    view.setUint32(offset + 18, e.compressedData.byteLength >>> 0, true);
    view.setUint32(offset + 22, e.uncompressedSize >>> 0, true);
    view.setUint16(offset + 26, nameBytes.byteLength, true);
    view.setUint16(offset + 28, 0, true);
    out.set(nameBytes, offset + 30);
    offset += 30 + nameBytes.byteLength;
    out.set(e.compressedData, offset);
    offset += e.compressedData.byteLength;
  }

  const centralDirOffset = offset;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const nameBytes = encodedNames[i];

    // Central Directory File Header (46 bytes + filename)
    view.setUint32(offset, 0x02014b50, true);
    view.setUint16(offset + 4, 20, true); // version made by
    view.setUint16(offset + 6, 20, true); // version needed
    view.setUint16(offset + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(offset + 10, e.method, true);
    view.setUint16(offset + 12, dosTime, true);
    view.setUint16(offset + 14, dosDate, true);
    view.setUint32(offset + 16, e.crc >>> 0, true);
    view.setUint32(offset + 20, e.compressedData.byteLength >>> 0, true);
    view.setUint32(offset + 24, e.uncompressedSize >>> 0, true);
    view.setUint16(offset + 28, nameBytes.byteLength, true);
    view.setUint16(offset + 30, 0, true); // extra len
    view.setUint16(offset + 32, 0, true); // comment len
    view.setUint16(offset + 34, 0, true); // disk start
    view.setUint16(offset + 36, 0, true); // internal attrs
    view.setUint32(offset + 38, 0, true); // external attrs
    view.setUint32(offset + 42, offsets[i] >>> 0, true);
    out.set(nameBytes, offset + 46);
    offset += 46 + nameBytes.byteLength;
  }

  // End of Central Directory Record (22 bytes)
  view.setUint32(offset, 0x06054b50, true);
  view.setUint16(offset + 4, 0, true);
  view.setUint16(offset + 6, 0, true);
  view.setUint16(offset + 8, entries.length, true);
  view.setUint16(offset + 10, entries.length, true);
  view.setUint32(offset + 12, centralDirSize >>> 0, true);
  view.setUint32(offset + 16, centralDirOffset >>> 0, true);
  view.setUint16(offset + 20, 0, true);

  return out;
}

/* ============================================================================
 * 2. Helpers de Sanitização, Formatação e Deduplicação de Vértices (Zero-GC!)
 * ============================================================================ */

function escapeXmlAttr(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .trim();
}

/** Formata coordenada em mm com precisão de 1 mícron (0,001 mm), sem zeros sobrando. */
function fmtCoord(v: number): string {
  const rounded = Math.round(v * 1000) / 1000;
  if (Object.is(rounded, -0) || rounded === 0) return "0";
  return String(rounded);
}

/** Limpa nome do paciente para uso seguro em nomes de arquivo `.stl` no Windows/macOS/Linux. */
export function sanitizeExportFileName(raw: string, fallback = "modelo"): string {
  const clean = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // remove acentos para máxima compatibilidade com fatiadores antigos
    .replace(/[·•]+/g, "_")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
  return clean || fallback;
}

/**
 * Deduplica vértices de um STL usando tabela hash aberta 100% em TypedArrays (Int32Array).
 * Reduz o número de `<vertex>` no 3MF em ~6x sem alocar uma única string temporária!
 * Precisão da quantização: 0,001 mm (1 mícron — 25x mais fino que pixels de impressora 6K).
 */
function deduplicateMesh(
  positions: Float32Array,
  angleDeg: number,
  centerOffsetX: number,
  centerOffsetY: number,
  dropZ: number
): { vertices: Float32Array; indices: Uint32Array; vertexCount: number; triangleCount: number } {
  const triCount = Math.floor(positions.length / 9);
  // Estimativa: em malhas fechadas, ~0.55 vértices únicos por triângulo; tabela 2x maior para fator de carga < 0.5
  let cap = 16;
  const targetCap = Math.max(64, Math.ceil(triCount * 2.2));
  while (cap < targetCap) cap <<= 1;

  let slotIdx = new Int32Array(cap);
  slotIdx.fill(-1);
  let keyX = new Int32Array(cap);
  let keyY = new Int32Array(cap);
  let keyZ = new Int32Array(cap);

  let vertCap = Math.max(64, Math.ceil(triCount * 0.75));
  let vertCoords = new Float32Array(vertCap * 3);
  let vertexCount = 0;

  const indices = new Uint32Array(triCount * 3);
  let validTris = 0;

  const growTable = () => {
    const newCap = cap << 1;
    const newMask = newCap - 1;
    const nSlot = new Int32Array(newCap);
    nSlot.fill(-1);
    const nKx = new Int32Array(newCap);
    const nKy = new Int32Array(newCap);
    const nKz = new Int32Array(newCap);

    for (let s = 0; s < cap; s++) {
      const idx = slotIdx[s];
      if (idx === -1) continue;
      const qx = keyX[s];
      const qy = keyY[s];
      const qz = keyZ[s];
      let h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & newMask;
      while (nSlot[h] !== -1) h = (h + 1) & newMask;
      nSlot[h] = idx;
      nKx[h] = qx;
      nKy[h] = qy;
      nKz[h] = qz;
    }

    cap = newCap;
    slotIdx = nSlot;
    keyX = nKx;
    keyY = nKy;
    keyZ = nKz;
  };

  const getOrAddVertex = (lx: number, ly: number, lz: number): number => {
    if (vertexCount * 2 >= cap) growTable();
    const curMask = cap - 1;
    const qx = Math.round(lx * 1000);
    const qy = Math.round(ly * 1000);
    const qz = Math.round(lz * 1000);
    let h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & curMask;

    while (true) {
      const existing = slotIdx[h];
      if (existing === -1) {
        const id = vertexCount++;
        if (id >= vertCap) {
          vertCap = Math.ceil(vertCap * 1.5);
          const next = new Float32Array(vertCap * 3);
          next.set(vertCoords);
          vertCoords = next;
        }
        vertCoords[id * 3] = lx;
        vertCoords[id * 3 + 1] = ly;
        vertCoords[id * 3 + 2] = lz;
        slotIdx[h] = id;
        keyX[h] = qx;
        keyY[h] = qy;
        keyZ[h] = qz;
        return id;
      }
      if (keyX[h] === qx && keyY[h] === qy && keyZ[h] === qz) {
        return existing;
      }
      h = (h + 1) & curMask;
    }
  };

  // Precalcula cos/sin para rotação rápida fora do loop
  const normAngle = ((angleDeg % 360) + 360) % 360;
  const rad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  const rotateXY = (x: number, y: number): [number, number] => {
    if (normAngle === 0) return [x, y];
    if (normAngle === 90) return [y, -x];
    if (normAngle === 180) return [-x, -y];
    if (normAngle === 270) return [-y, x];
    return [x * cosA + y * sinA, -x * sinA + y * cosA];
  };

  for (let t = 0; t < triCount; t++) {
    const off = t * 9;
    const [ax, ay] = rotateXY(positions[off], positions[off + 1]);
    const az = positions[off + 2] - dropZ;
    const [bx, by] = rotateXY(positions[off + 3], positions[off + 4]);
    const bz = positions[off + 5] - dropZ;
    const [cx, cy] = rotateXY(positions[off + 6], positions[off + 7]);
    const cz = positions[off + 8] - dropZ;

    if (
      !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
      !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
      !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
    ) {
      continue;
    }

    const v1 = getOrAddVertex(ax - centerOffsetX, ay - centerOffsetY, az);
    const v2 = getOrAddVertex(bx - centerOffsetX, by - centerOffsetY, bz);
    const v3 = getOrAddVertex(cx - centerOffsetX, cy - centerOffsetY, cz);

    // Spec 3MF §4.1.2 exige v1, v2 e v3 estritamente distintos (remove triângulos degenerados)
    if (v1 === v2 || v2 === v3 || v3 === v1) continue;

    indices[validTris * 3] = v1;
    indices[validTris * 3 + 1] = v2;
    indices[validTris * 3 + 2] = v3;
    validTris++;
  }

  return {
    vertices: vertCoords.subarray(0, vertexCount * 3),
    indices: indices.subarray(0, validTris * 3),
    vertexCount,
    triangleCount: validTris,
  };
}

/* ============================================================================
 * 3. Exportador `.3MF` Multi-Objeto (Arquivo Único com Modelos Separados!)
 * ============================================================================ */

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>
`;

const RELS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2015/01/3dmodel"/>
</Relationships>
`;

/**
 * Gera um arquivo `.3mf` padrão (3MF Core Spec 1.2.3) com TODOS os modelos em objetos
 * separados (`<object id="k" name="..." type="model">`) e posicionados exatamente no encaixe
 * quebra-cabeça em relação ao centro da chapa (`X=0, Y=0` no Halot Box / Chitubox / Lychee).
 *
 * Assim, ao arrastar este único `.3mf` no fatiador, cada modelo pode ser clicado, movido,
 * rotacionado, suportado ou deletado separadamente — sem ficar fundido em um bloco só!
 */
export async function buildMultiObject3mf(
  parts: NamedPlacementSpec[],
  options: PlateExportOptions
): Promise<Uint8Array> {
  if (parts.length === 0) {
    throw new Error("Nenhum modelo posicionado para exportar em 3MF.");
  }

  const originX = options.plateW / 2;
  const originY = options.plateD / 2;

  const modelChunks: Uint8Array[] = [];
  const pushText = (s: string) => {
    modelChunks.push(textEncoder.encode(s));
  };

  pushText(
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n` +
      `  <metadata name="Application">OdontoPrint Montagem de Mesa</metadata>\n` +
      (options.plateLabel
        ? `  <metadata name="Title">${escapeXmlAttr(options.plateLabel)}</metadata>\n`
        : "") +
      `  <resources>\n`
  );

  const buildItems: Array<{ id: number; tx: number; ty: number }> = [];

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const bounds = computeRotatedBounds(p.positions, p.angle);
    if (!Number.isFinite(bounds.minX)) {
      throw new Error(`Geometria inválida no modelo "${p.name}".`);
    }

    const dropZ = p.dropToBed === false ? 0 : bounds.minZ;
    const localMidX = (bounds.minX + bounds.maxX) * 0.5;
    const localMidY = (bounds.minY + bounds.maxY) * 0.5;
    const spanX = bounds.maxX - bounds.minX;
    const spanY = bounds.maxY - bounds.minY;

    // Posição mundial do centro desta peça relativa ao centro da chapa (0,0 no Halot Box / Chitubox)
    const itemTx = p.x + spanX * 0.5 - originX;
    const itemTy = p.y + spanY * 0.5 - originY;

    const { vertices, indices, vertexCount, triangleCount } = deduplicateMesh(
      p.positions,
      p.angle,
      localMidX,
      localMidY,
      dropZ
    );

    const objectId = i + 1;
    const safeName = escapeXmlAttr(p.name || `Modelo ${objectId}`);
    buildItems.push({ id: objectId, tx: itemTx, ty: itemTy });

    pushText(`    <object id="${objectId}" name="${safeName}" type="model">\n      <mesh>\n        <vertices>\n`);

    // Grava vértices em blocos de ~4.000 linhas para baixo pico de memória
    const BATCH = 4000;
    for (let v = 0; v < vertexCount; v += BATCH) {
      const end = Math.min(vertexCount, v + BATCH);
      const lines: string[] = [];
      for (let k = v; k < end; k++) {
        lines.push(
          `          <vertex x="${fmtCoord(vertices[k * 3])}" y="${fmtCoord(vertices[k * 3 + 1])}" z="${fmtCoord(vertices[k * 3 + 2])}"/>`
        );
      }
      pushText(lines.join("\n") + "\n");
    }

    pushText(`        </vertices>\n        <triangles>\n`);

    for (let t = 0; t < triangleCount; t += BATCH) {
      const end = Math.min(triangleCount, t + BATCH);
      const lines: string[] = [];
      for (let k = t; k < end; k++) {
        lines.push(
          `          <triangle v1="${indices[k * 3]}" v2="${indices[k * 3 + 1]}" v3="${indices[k * 3 + 2]}"/>`
        );
      }
      pushText(lines.join("\n") + "\n");
    }

    pushText(`        </triangles>\n      </mesh>\n    </object>\n`);
  }

  pushText(`  </resources>\n  <build>\n`);
  for (const item of buildItems) {
    // Matriz 3MF 4x3 (row-major): rotação já aplicada no objeto local centrado; translação pura (tx, ty, 0)
    pushText(
      `    <item objectid="${item.id}" transform="1 0 0 0 1 0 0 0 1 ${fmtCoord(item.tx)} ${fmtCoord(item.ty)} 0"/>\n`
    );
  }
  pushText(`  </build>\n</model>\n`);

  const contentTypesBytes = textEncoder.encode(CONTENT_TYPES_XML);
  const relsBytes = textEncoder.encode(RELS_XML);

  const [ctEntry, relsEntry, modelEntry] = await Promise.all([
    compressDeflateRaw([contentTypesBytes]),
    compressDeflateRaw([relsBytes]),
    compressDeflateRaw(modelChunks),
  ]);

  return assembleZipArchive([
    {
      name: "[Content_Types].xml",
      method: ctEntry.method,
      crc: ctEntry.crc,
      uncompressedSize: ctEntry.uncompressedSize,
      compressedData: ctEntry.data,
    },
    {
      name: "_rels/.rels",
      method: relsEntry.method,
      crc: relsEntry.crc,
      uncompressedSize: relsEntry.uncompressedSize,
      compressedData: relsEntry.data,
    },
    {
      name: "3D/3dmodel.model",
      method: modelEntry.method,
      crc: modelEntry.crc,
      uncompressedSize: modelEntry.uncompressedSize,
      compressedData: modelEntry.data,
    },
  ]);
}

/* ============================================================================
 * 4. Exportador `.ZIP` com 1 STL Individual por Paciente (100% Universal!)
 * ============================================================================ */

/**
 * Gera um `.zip` contendo um arquivo `.stl` binário INDEPENDENTE para cada modelo
 * (ex.: `01_RAYSSA_16.stl`, `02_TELMA_16-26.stl`), já girado no ângulo ótimo, rente à chapa
 * (`Z=0`) e posicionado nas coordenadas exatas da mesa (centralizado no padrão Halot Box),
 * mais um guia `POSICOES_HALOT_BOX.txt` com as coordenadas X/Y de cada peça.
 */
export function buildSeparateStlsZip(
  parts: NamedPlacementSpec[],
  options: PlateExportOptions
): Uint8Array {
  if (parts.length === 0) {
    throw new Error("Nenhum modelo posicionado para exportar em ZIP.");
  }

  const originX = options.plateW / 2;
  const originY = options.plateD / 2;
  const usedNames = new Map<string, number>();
  const entries: ZipPreparedEntry[] = [];
  const summaryLines: string[] = [
    `ODONTOPRINT — MODELOS SEPARADOS DA MESA`,
    `Chapa: ${options.plateW} x ${options.plateD} mm${options.plateLabel ? ` (${options.plateLabel})` : ""}`,
    `Total: ${parts.length} modelo(s) independente(s) — todos ja girados no angulo ideal e rente a mesa (Z=0).`,
    ``,
    `COMO ABRIR NO HALOT BOX / CHITUBOX:`,
    `1. Extraia os arquivos .stl desta pasta ZIP.`,
    `2. Selecione todos os .stl e arraste juntos para o Halot Box (cada modelo aparece separado na lista!).`,
    `3. Caso o fatiador centralize automaticamente, use as coordenadas X/Y abaixo (centro da chapa = 0, 0):`,
    ``,
  ];

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const bounds = computeRotatedBounds(p.positions, p.angle);
    if (!Number.isFinite(bounds.minX)) {
      throw new Error(`Geometria inválida no modelo "${p.name}".`);
    }

    const spanX = bounds.maxX - bounds.minX;
    const spanY = bounds.maxY - bounds.minY;
    const centerHalotX = Math.round((p.x + spanX * 0.5 - originX) * 10) / 10;
    const centerHalotY = Math.round((p.y + spanY * 0.5 - originY) * 10) / 10;

    // STL individual posicionado em relação ao centro da chapa (Halot Box origin = 0,0)
    const stlBuffer = buildPositionedStl([
      {
        positions: p.positions,
        x: p.x - originX,
        y: p.y - originY,
        angle: p.angle,
        dropToBed: p.dropToBed !== false,
      },
    ]);

    const numPrefix = String(i + 1).padStart(2, "0");
    const baseClean = sanitizeExportFileName(p.name, `modelo_${numPrefix}`);
    const seen = (usedNames.get(baseClean) || 0) + 1;
    usedNames.set(baseClean, seen);
    const fileName = `${numPrefix}_${baseClean}${seen > 1 ? `_${seen}` : ""}.stl`;

    const stlBytes = new Uint8Array(stlBuffer);
    entries.push({
      name: fileName,
      method: 0, // STORE instantâneo (STLs binários abrem na hora sem esperar compressão pesada)
      crc: crc32(stlBytes),
      uncompressedSize: stlBytes.byteLength,
      compressedData: stlBytes,
    });

    summaryLines.push(
      `${fileName}  |  Centro Halot Box: X=${centerHalotX} mm, Y=${centerHalotY} mm, Z=0  |  Angulo ja aplicado: ${p.angle}°`
    );
  }

  const readmeBytes = textEncoder.encode(summaryLines.join("\r\n") + "\r\n");
  entries.push({
    name: "POSICOES_HALOT_BOX.txt",
    method: 0,
    crc: crc32(readmeBytes),
    uncompressedSize: readmeBytes.byteLength,
    compressedData: readmeBytes,
  });

  return assembleZipArchive(entries);
}

/** Utilitário auxiliar exportado para testes de paridade geométrica. */
export function computeCenteredPlateWorldBounds(
  positions: Float32Array,
  x: number,
  y: number,
  angleDeg: number,
  plateW: number,
  plateD: number
): { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number } {
  const b = computeRotatedBounds(positions, angleDeg);
  const tx = x - b.minX - plateW / 2;
  const ty = y - b.minY - plateD / 2;
  const drop = b.minZ;
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const r = rotPt(positions[i], positions[i + 1], angleDeg);
    const wx = r.x + tx;
    const wy = r.y + ty;
    const wz = positions[i + 2] - drop;
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
    if (wz < minZ) minZ = wz;
    if (wz > maxZ) maxZ = wz;
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}
