# Fotos 3D da Anatomia de Dentes de Resina na Comanda — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Renderizar automaticamente fotos 3D da anatomia de dentes de resina (`crown_cad`, `waxup`, `inlay`, `onlay`, facetas, coroas, provisórios) a partir dos STLs já carregados na Montagem e imprimi-las em cartões identificados na comanda térmica Bematech MP-4200 TH (80 mm deitada e em pé) e A4, com detecção automática e seletor manual (`Sombra` / `Fotos 3D` / `Os dois`).

**Architecture:** Um renderizador 3D Z-buffer em TypeScript puro (`src/lib/tooth-anatomy-render.ts`) projeta cada malha STL em vista ortográfica 3/4 oclusal autoenquadrada com iluminação de estúdio, realce de contorno/sulcos e dithering Atkinson seletivo para a cabeça térmica 1-bit de 203 dpi (576 dots). O parser de nomes (`src/lib/parse-filename.ts`) e o gerador de comanda (`src/lib/plate-receipt.ts`, `src/lib/bematech-usb.ts`) detectam automaticamente mesas de dentes de resina e compõem cartões com foto 3D + `#N` + dente FDI + nome do paciente, integrados ao `ThermalReceiptModal` e `/montagem`.

**Tech Stack:** Next.js 14 (App Router), React 18, TypeScript 5.6, HTML5 Canvas 2D, ESC/POS Web Serial (Bematech MP-4200 TH 80 mm / 576 dots), Vitest 2.1.

**Spec:** `docs/superpowers/specs/2026-12-23-resin-teeth-anatomy-receipt-design.md`

## Global Constraints

- Zero novas dependências externas (sem Three.js ou bibliotecas nativas de imagem).
- Toda renderização 3D ocorre 100% localmente no navegador a partir de `Float32Array` já carregado na Montagem (nenhum STL ou imagem é enviado ao servidor).
- Cabeça térmica Bematech MP-4200 TH: largura exata de `576` dots (`THERMAL_DOTS_WIDTH`), bandas `GS v 0` de `24` linhas; dithering aplicado **somente** nas fotos 3D (textos, bordas e QR Code continuam em P&B puro sem dithering).
- Comportamento padrão de mesas de modelos/arcadas (`modelbase`) permanece 100% inalterado (`visualMode = "map"`).
- Compatibilidade total com `npm test` (Vitest) e `npm run build` (Next.js 14).

## Review Focus

1. **STLs sem geometria carregada (ex.: `.obj`/`.3mf`/`.ply` ou entrada manual de dimensões):** o cartão de foto 3D deve exibir um fallback limpo (`"SEM 3D"`) com todos os dados do paciente/dente sem quebrar o canvas nem o HTML.
2. **Dentes de arcada superior vs. inferior com eixo Z invertido no CAD:** oferecer seletor rápido de ângulo (`3/4 Oclusal`, `Topo`, `Invertido`) na janela da Comanda para virar a vista com um clique se algum dente vier de ponta-cabeça do scanner.
3. **Malhas muito pesadas (>120k triângulos) ou degeneradas (0 triângulos, NaN, caixa plana):** o renderizador deve decimar triângulos com segurança e jamais travar, produzir `NaN` ou retornar imagem preta/quebrada.
4. **Dois pacientes diferentes com o mesmo dente (ex.: dois `46` ou dois `25`) ou múltiplos dentes no mesmo paciente (`12-11-21`):** cada peça física posicionada na mesa recebe seu próprio cartão numerado (`#1..#N`) com foto 3D individual, número do dente FDI e nome do paciente.
5. **Contraste 1-bit na térmica 80 mm:** o dithering Atkinson deve gerar exclusivamente pixels `0` ou `255` (compatível 1:1 com o threshold `168` de `encodeEscPosRasterBands`), fundo 100% branco (`255`), contorno escuro visível e interior com variação real de pontos (nem todo preto nem todo branco).

---

### Task 1: Detecção de dentes de resina e modo visual da comanda

**Files:**
- Modify: `src/lib/parse-filename.ts`
- Modify: `src/lib/plate-receipt.ts`
- Test: `tests/parse-filename.test.ts`
- Test: `tests/plate-receipt.test.ts`

**Interfaces:**
- Consumes: `PlacedItem` (`src/lib/plate-nesting.ts`), `ReceiptModelMeta` (`src/lib/plate-receipt.ts`)
- Produces:
  - `detectWorkType(normalized: string): string | null` em `src/lib/parse-filename.ts` reconhecendo `CROWN`, `WAXUP`, `INLAY`, `ONLAY`, `OVERLAY`, `VENEER`, `FACETA`, `COPING`, `PONTIC`, `PONTICO`, `PROVISORIO`, `PROVISORIA`, `BRIDGE` (exceto quando `MODELBASE` está presente)
  - `getWorkTypeBadgeInfo("CERAMICA_DE_CARGA")` retornando badge `"Carga Cerâmica"`
  - `export type ReceiptVisualMode = "map" | "photos" | "both"` em `src/lib/plate-receipt.ts`
  - `export function isResinToothModel(meta: Pick<ReceiptModelMeta, "fileName" | "workType"> & { w?: number; d?: number }): boolean`
  - `export function suggestReceiptVisualMode(placed: PlacedItem[], metaById: Map<string, ReceiptModelMeta>): ReceiptVisualMode`
  - `export function formatReceiptToothBadge(teeth: string | null | undefined, arch?: "SUP" | "INF" | null): string | null`

- [ ] **Step 1: Write failing tests for resin teeth filename parsing and receipt visual mode detection**

Adicionar casos reais de `CARGA CSI, CSD, FACETAS E PROTOCOLOS` em `tests/parse-filename.test.ts`:
- `"ODC - PORTAL SHOPPING_6264 - FELIPE SANTOS DA SILVA--46-crown_cad.stl"` -> `patient: "FELIPE SANTOS DA SILVA"`, `orderCode: "6264"`, `teeth: "46"`, `workType: "COROA"`
- `"UNOVITTA_6261 - JESSICA GOMES--25-crown_cad.stl"` -> `patient: "JESSICA GOMES"`, `teeth: "25"`, `workType: "COROA"`
- `"ODC -PLANALTINA_6248 - JHONATA DA SILVA GOMES--12-11-21-waxup_slm_cad.stl"` -> `patient: "JHONATA DA SILVA GOMES"`, `teeth: "12-11-21"`, `workType: "COROA"`
- `"INOVE ODONTOLOGIA FORMOSA_6144 - RITA SHIRLEY-41-inlay_cad.stl"` -> `teeth: "41"`, `workType: "COROA"`
- `"PAC10_21_modelbase.stl"` -> `workType: null` (não vira coroa)

Adicionar testes em `tests/plate-receipt.test.ts`:
- `isResinToothModel`: `true` para `crown_cad`, `waxup_slm_cad`, `inlay_cad`, `workType: "CERAMICA_DE_CARGA"`, e peça pequena sem sufixo de modelo (`10×9 mm`); `false` para `modelbase.stl`, `modelgingiva.stl`, `placa.stl`, `troquel.stl`.
- `suggestReceiptVisualMode`: `"map"` para mesa só de `modelbase`; `"photos"` para mesa de `crown_cad`/`waxup`; `"both"` para mesa mista (maioria modelos + 1 coroa).
- `formatReceiptToothBadge`: `"25"` -> `"D25"`, `"12-11-21"` -> `"12-11-21"`, `null` com `arch: "SUP"` -> `"SUP"`, ambos `null` -> `null`.

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `npx vitest run tests/parse-filename.test.ts tests/plate-receipt.test.ts`
Expected: FAIL (missing exports `isResinToothModel`, `suggestReceiptVisualMode`, `formatReceiptToothBadge`, and `workType` returning `null` for `crown_cad`/`waxup_slm_cad`).

- [ ] **Step 3: Implement filename detection and receipt visual mode helpers**

- Em `src/lib/parse-filename.ts`:
  - Adicionar `WAXUP`, `SLM`, `INLAY`, `ONLAY`, `OVERLAY`, `VENEER`, `FACETA`, `FACETAS`, `COPING`, `PONTIC`, `PONTICO`, `PROVISORIA`, `ABUTMENT` a `CAD_NOISE_WORDS`.
  - Em `detectWorkType`, reconhecer sufixos CAD de restaurações dentais (quando `!has("MODELBASE")`) retornando `"COROA"` (mantendo `"CERAMICA_DE_CARGA"` para `"CERAMICA"` / `"CARGA"` e `"COROA_SOBRE_IMPLANTE"` / `"COROA_SOBRE_DENTE"` antes).
  - Em `getWorkTypeBadgeInfo`, adicionar caso `"CERAMICA_DE_CARGA"`.
- Em `src/lib/plate-receipt.ts`:
  - Exportar `ReceiptVisualMode`, `isResinToothModel`, `suggestReceiptVisualMode` e `formatReceiptToothBadge`.

- [ ] **Step 4: Run targeted tests to verify they pass**

Run: `npx vitest run tests/parse-filename.test.ts tests/plate-receipt.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/lib/parse-filename.ts src/lib/plate-receipt.ts tests/parse-filename.test.ts tests/plate-receipt.test.ts
git commit -m "feat(comanda): detectar dentes de resina e sugerir modo visual da comanda"
```

---

### Task 2: Renderizador 3D da anatomia do dente (tons de cinza + dithering térmico Atkinson)

**Files:**
- Create: `src/lib/tooth-anatomy-render.ts`
- Create: `tests/tooth-anatomy-render.test.ts`

**Interfaces:**
- Consumes: `Float32Array` de posições STL (9 floats por triângulo, mesmo formato de `parseStlTriangles` / `trianglesById`)
- Produces em `src/lib/tooth-anatomy-render.ts`:
  - `export type ToothRenderMode = "grayscale" | "thermal";`
  - `export type ToothCameraPreset = "occlusal34" | "top" | "flipped34";`
  - `export interface ToothRenderOptions { size?: number; mode?: ToothRenderMode; preset?: ToothCameraPreset; azimuthDeg?: number; elevationDeg?: number; }`
  - `export interface RenderedToothImage { width: number; height: number; rgba: Uint8ClampedArray; }`
  - `export const TOOTH_CAMERA_PRESETS: Record<ToothCameraPreset, { label: string; azimuthDeg: number; elevationDeg: number }>`
  - `export function applyAtkinsonDitherToForeground(luma: Float32Array, mask: Uint8Array, outline: Uint8Array, width: number, height: number): Uint8ClampedArray`
  - `export function renderToothAnatomyRgba(positions: Float32Array, options?: ToothRenderOptions): RenderedToothImage`
  - `export function renderToothAnatomyDataUrl(positions: Float32Array, options?: ToothRenderOptions): string | null`
  - `export function drawToothRgbaOnCanvas(ctx: CanvasRenderingContext2D, img: RenderedToothImage, x: number, y: number, w: number, h: number): void`

- [ ] **Step 1: Write failing tests in `tests/tooth-anatomy-render.test.ts`**

Testes que provam o contrato completo (incluindo itens do Review Focus):
1. `renderToothAnatomyRgba` em modo `"grayscale"` com uma malha 3D convexa (cubo/prisma com cúspides sintéticas):
   - Retorna dimensões exatas `width === size`, `height === size`, `rgba.length === size * size * 4`.
   - Cantos externos são fundo branco puro `(255, 255, 255, 255)`.
   - Centro contém pixels de anatomia com variação real de luminância (existem tons claros e sombras distintas — pelo menos 30 níveis entre mínimo e máximo no interior, provando sombreamento 3D e não silhueta chapada).
   - Autoenquadramento: a peça ocupa entre 55% e 94% da largura/altura útil mesmo quando a malha tem apenas 6 mm ou 40 mm.
2. `renderToothAnatomyRgba` em modo `"thermal"`:
   - Todo pixel R=G=B é estritamente `0` ou `255` (1-bit pronto para `encodeEscPosRasterBands`).
   - Cantos continuam `255` (branco puro); interior possui mistura real de pixels pretos (`0`) e brancos (`255`) — proporção preta entre 12% e 85% dos pixels da peça (jamais vira mancha preta chapada nem some).
3. Robustez a entradas extremas (Review Focus #3):
   - `Float32Array(0)` (vazia), coordenadas `NaN`/`Infinity`, triângulo degenerado colinear e malha gigante (>130k triângulos) retornam imagem válida sem lançar exceção nem travar.
4. Presets de câmera (`"occlusal34"`, `"top"`, `"flipped34"`) produzem imagens distintas em uma malha assimétrica (prova que trocar o ângulo realmente gira a vista).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/tooth-anatomy-render.test.ts`
Expected: FAIL (module `@/lib/tooth-anatomy-render` not found).

- [ ] **Step 3: Implement `src/lib/tooth-anatomy-render.ts`**

Algoritmo:
- Presets de câmera:
  - `occlusal34`: `{ label: "3/4 Oclusal", azimuthDeg: 34, elevationDeg: 42 }`
  - `top`: `{ label: "Topo", azimuthDeg: 0, elevationDeg: 84 }`
  - `flipped34`: `{ label: "Invertido", azimuthDeg: 214, elevationDeg: -42 }`
- Downsampling seguro: se `triCount > 120_000`, usar passo inteiro `step = Math.ceil(triCount / 120_000)` para manter tempo <30 ms.
- Projetar todos os vértices no referencial ortográfico da câmera `(right, up, forward)` para calcular `minU/maxU, minV/maxV, minZ/maxZ` exatos; mapear para o quadrado `size × size` com margem de 7% (preenchimento ~86%).
- Rasterizar triângulos por coordenadas baricêntricas com `zBuf` (`Float32Array`), `nxBuf`/`nyBuf`/`nzBuf` (`Float32Array`), `mask` (`Uint8Array`) e `lumaBuf` (`Float32Array`):
  - Normal orientada para a câmera (`if (nz < 0)` inverte normal e aplica fator `0.78` indicando face interna/furo de parafuso/intaglio).
  - Iluminação estúdio odontológico: key light superior-esquerda-frontal `(-0.48, 0.56, 0.67)` + fill light `(+0.55, -0.25, 0.79)` + especular suave nas cúspides + leve sombreamento por profundidade Z.
- Pós-processamento de anatomia:
  - Contorno externo nítido (`outline[i] = 1` para pixels da peça vizinhos ao fundo; reduz luma para `18`).
  - Realce de sulcos/cristas (`crease`): para pixels internos com vizinhos na peça, computa diferença de normal `(1 - dot(N, N_neighbor))` e gradiente de Z; aprofunda sulcos oclusais e bordas de furo sem criar ruído no fundo.
  - Auto-contraste suave nos pixels internos (estica p5..p95 para `42..242`) garantindo máxima leitura tanto em cinza suave quanto após dithering.
- Se `mode === "thermal"`: executa `applyAtkinsonDitherToForeground` (difusão de erro Atkinson 1/8 nos 6 vizinhos, apenas onde `mask[i] === 1 && !outline[i]`, mantendo fundo `255` e contorno `0`).
- Helpers de browser: `renderToothAnatomyDataUrl` (cria canvas temporário e retorna `toDataURL("image/png")`) e `drawToothRgbaOnCanvas` (coloca `ImageData` em canvas temporário e desenha com `imageSmoothingEnabled = false` quando `thermal`).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/tooth-anatomy-render.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/lib/tooth-anatomy-render.ts tests/tooth-anatomy-render.test.ts
git commit -m "feat(comanda): adicionar renderizador 3D de anatomia dental com dithering termico"
```

---

### Task 3: Integrar cartões de fotos 3D na comanda térmica (80 mm deitada/em pé) e A4

**Files:**
- Modify: `src/lib/plate-receipt.ts`
- Modify: `src/lib/bematech-usb.ts`
- Test: `tests/plate-receipt.test.ts`
- Test: `tests/bematech-usb.test.ts`

**Interfaces:**
- Consumes: `RenderedToothImage`, `drawToothRgbaOnCanvas` (`src/lib/tooth-anatomy-render.ts`), `ReceiptVisualMode`, `formatReceiptToothBadge` (`src/lib/plate-receipt.ts`)
- Produces:
  - `ThermalReceiptData` em `src/lib/plate-receipt.ts` aceitando:
    - `visualMode?: ReceiptVisualMode` (default `"map"`)
    - `toothImageById?: Map<string, string>` (PNG cinza p/ A4 e prévia)
    - `toothThermalById?: Map<string, RenderedToothImage>` (bitmap 1-bit ditherizado p/ Bematech 80 mm)
  - `ReceiptPieceEntry` preservando `id`, `mapNumber`, `teeth`, `arch`, `orderCode`, `patient` (ou via `patientGroups` / `placed`) para renderizar 1 cartão por peça física
  - `buildThermalReceiptHtml` renderizando grade de cartões de foto 3D no modo `"photos"` (sem sombra da mesa) e mapa + cartões no modo `"both"`, mantendo `"map"` 100% igual ao atual
  - `renderThermalReceiptCanvases` em `src/lib/bematech-usb.ts` desenhando cartões de foto 3D com `imageSmoothingEnabled = false` nos modos `"photos"` e `"both"` (tanto `landscape` quanto `portrait`), mantendo `printCanvas.width === 576`

- [ ] **Step 1: Write failing tests for `"photos"` and `"both"` modes in `tests/plate-receipt.test.ts`**

Adicionar testes verificando:
1. `buildThermalReceiptHtml` com `visualMode: "photos"`, 2 peças com o mesmo dente (`46`) de pacientes diferentes (`FELIPE SANTOS` e `MARIA CLARA`) + `toothImageById` preenchido para uma e ausente para outra:
   - Inclui ambas as fotos / cartões individuais com `#1`, `#2`, `D46`, nomes escapados, `data:image/png;base64,...` para a peça com foto e fallback `"SEM 3D"` para a peça sem geometria.
   - Não renderiza a seção de mapa de sombra (`.map-wrap`) quando `visualMode === "photos"`.
2. `buildThermalReceiptHtml` com `visualMode: "both"`:
   - Renderiza TANTO `.map-wrap` (com `mapImageDataUrl`) QUANTO a grade de cartões 3D (`.tooth-grid`).
3. `buildThermalReceiptHtml` sem `visualMode` (ou `visualMode: "map"`):
   - Mantém comportamento legado idêntico (todos os testes anteriores passam intactos).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/plate-receipt.test.ts`
Expected: FAIL (HTML ainda não inclui `.tooth-grid`, `D46`, nem `toothImageById` no modo `"photos"`).

- [ ] **Step 3: Implement anatomy cards in `src/lib/plate-receipt.ts` and `src/lib/bematech-usb.ts`**

- Em `src/lib/plate-receipt.ts`:
  - Adicionar `visualMode?: ReceiptVisualMode`, `toothImageById?: Map<string, string>`, `toothThermalById?: Map<string, RenderedToothImage>` a `ThermalReceiptData`.
  - Criar helper `flattenReceiptPieces(data: ThermalReceiptData)` ordenado por `mapNumber` (retornando `{ mapNumber, id, patient, teeth, arch, orderCode }[]`) para garantir 1 cartão individual por dente físico na mesa.
  - Em `buildThermalReceiptHtml`:
    - Quando `visualMode === "photos"` ou `"both"`, renderizar `.tooth-grid` (3 colunas no A4, 2 colunas no 80 mm fallback HTML) com cada cartão contendo cabeçalho (`☐ #N` + badge preto `D25` / `12-11-21`), imagem `<img>` da anatomia 3D (ou caixa tracejada `"SEM 3D"`), nome do paciente em negrito e OS opcional.
    - No modo `"photos"`, ocultar `.map-wrap` e a lista redundante de pacientes (mantendo cabeçalho, barra de metadados, observação, grade de fotos 3D e rodapé com checklist + QR).
    - No modo `"both"`, exibir lista/mapa + grade de fotos 3D.
- Em `src/lib/bematech-usb.ts`:
  - Criar `drawToothAnatomyCard(ctx, box, piece, thermalImg)` desenhando:
    - Borda arredondada nítida (2.5 px preta), fundo branco puro.
    - Topo do cartão: checkbox `☐` + `#N` à esquerda + selo preto compacto com `D25` / `12-11-21` à direita.
    - Centro: `drawToothRgbaOnCanvas` centralizado preservando 1:1 a proporção quadrada e `imageSmoothingEnabled = false` (ou fallback `"SEM 3D"` se `thermalImg` não existir).
    - Base: `compactPatientDisplayName(piece.patient)` em Arial 900 bem grande (20–23 px).
  - Em `renderLandscapeCardCanvas`:
    - `visualMode === "photos"`: substitui mapa + lista de texto por grade de cartões (1 linha se `<= 2` peças com cartões maiores; 2 linhas se `>= 3` peças, cada cartão `~218 × 232` dots com foto `~156 × 148` dots = ~20 × 19 mm!) + divisória + coluna direita (QR + Checklist).
    - `visualMode === "both"`: mapa compacto + divisória + grade de cartões 3D + divisória + coluna direita (QR + Checklist).
    - `visualMode === "map"` (default): intacto!
  - Em `renderPortraitCompactCanvas`:
    - `visualMode === "photos"`: cabeçalho + meta + grade de 2 colunas de cartões (`~272 × 268` dots, foto `~184 × 174` dots = ~23 × 22 mm!) + checklist/QR no rodapé.
    - `visualMode === "both"`: cabeçalho + meta + mapa + grade de 2 colunas de cartões + checklist/QR.
    - `visualMode === "map"` (default): intacto!

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/plate-receipt.test.ts tests/bematech-usb.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/lib/plate-receipt.ts src/lib/bematech-usb.ts tests/plate-receipt.test.ts tests/bematech-usb.test.ts
git commit -m "feat(comanda): imprimir cartoes com foto 3D da anatomia na termica 80mm e A4"
```

---

### Task 4: Conectar `ThermalReceiptModal` e `/montagem` (detecção automática + seletor de modo e ângulo)

**Files:**
- Modify: `src/components/montagem/ThermalReceiptModal.tsx`
- Modify: `src/app/montagem/page.tsx`

**Interfaces:**
- Consumes:
  - `suggestReceiptVisualMode`, `formatReceiptToothBadge`, `ReceiptVisualMode` (`src/lib/plate-receipt.ts`)
  - `renderToothAnatomyRgba`, `renderToothAnatomyDataUrl`, `TOOTH_CAMERA_PRESETS`, `ToothCameraPreset`, `RenderedToothImage` (`src/lib/tooth-anatomy-render.ts`)
- Produces:
  - `ThermalReceiptModalProps` com prop opcional `trianglesById?: Map<string, Float32Array>`
  - Controles na barra lateral do modal:
    - Seletor `Sombra` | `Fotos 3D` | `Os dois` (inicializado automaticamente por `suggestReceiptVisualMode` ao abrir o modal, com selo discreto `"Auto: dentes"` quando detectado)
    - Quando `visualMode !== "map"`, seletor compacto de ângulo `3/4 Oclusal` | `Topo` | `Invertido`
  - Prévia ao vivo tanto em **80 mm** (canvas térmico 1:1 com dithering real) quanto em **A4** (cartões com fotos 3D em cinza suave)

- [ ] **Step 1: Update `ThermalReceiptModal.tsx` and `src/app/montagem/page.tsx`**

- Em `src/app/montagem/page.tsx`:
  - Passar `trianglesById={trianglesById.current}` para `<ThermalReceiptModal ... />`.
  - Verificar se `alignTroquelBaseToBed` deve ser pulado quando `isResinToothModel({ fileName: m.file.name, workType: m.workType })` é `true` (para não tombar coroas de carga cerâmica sobre uma face curva arbitrária ao importar).
- Em `src/components/montagem/ThermalReceiptModal.tsx`:
  - Adicionar prop `trianglesById?: Map<string, Float32Array>`.
  - Calcular `suggestedVisualMode` via `useMemo(() => suggestReceiptVisualMode(placed, metaById), [placed, metaById])`.
  - Ao abrir o modal (`open === true`), sincronizar `visualMode` com `suggestedVisualMode` e manter estado `cameraPreset` (`"occlusal34"` padrão).
  - Gerar via `useMemo` (somente quando `open && visualMode !== "map"`):
    - `toothThermalById`: `Map<string, RenderedToothImage>` (`size: 180, mode: "thermal", preset: cameraPreset`)
    - `toothImageById`: `Map<string, string>` (`size: 240, mode: "grayscale", preset: cameraPreset`)
  - Passar `visualMode`, `toothImageById` e `toothThermalById` em `buildReceiptPayload` e no efeito da prévia térmica (`renderThermalReceiptCanvases`).
  - Renderizar os controles `Sombra` / `Fotos 3D` / `Os dois` e `3/4 Oclusal` / `Topo` / `Invertido` no painel esquerdo, e a grade de cartões de fotos 3D na prévia A4 do painel direito.

- [ ] **Step 2: Run full test suite and Next.js production build**

Run: `npm test` and `npm run build`
Expected: 100% dos testes passando e `next build` concluído com exit code 0 sem erros de TypeScript ou lint.

- [ ] **Step 3: Commit**

```bash
git add src/components/montagem/ThermalReceiptModal.tsx src/app/montagem/page.tsx
git commit -m "feat(montagem): integrar fotos 3D de dentes de resina no modal da comanda"
```

---

### Task 5: Validação visual real com os 6 STLs de `CARGA CSI, CSD, FACETAS E PROTOCOLOS`

- [ ] **Step 1: Renderizar os 6 arquivos `.stl` reais da pasta do Drive em PNG (cinza A4 + dithered 1-bit térmico 80 mm)**

Executar script temporário no diretório de scratch da conversa usando `parseStlTriangles` + `renderToothAnatomyRgba` sobre os 6 STLs reais (`FELIPE 46`, `JESSICA 25`, `CRISTIANE 37`, `JHONATA 12-11-21`, `MARIA CLARA 46`, `IRENE 25`) e inspecionar visualmente as imagens geradas com `read_file` para confirmar que:
- Os dois dentes `46` (Felipe vs Maria Clara) e os dois dentes `25` (Jessica vs Irene) são visualmente distinguíveis pela anatomia.
- Tanto a versão cinza (A4) quanto a versão 1-bit ditherizada (Bematech 80 mm) têm cúspides, sulcos e contornos claros sem manchas pretas.
- Se algum ajuste fino de iluminação/contraste/orientação melhorar a nitidez, ajustar seguindo TDD e re-verificar!
