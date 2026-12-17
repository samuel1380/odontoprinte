# Design: Motor de Montagem de Mesa "Quebra-Cabeça" (v2)

## Objetivo
Reconstruir a **Montagem de Mesa** (`/montagem`) do OdontoPrint para atingir encaixe de densidade superior ao Halot Box / ChituBox Dental em impressoras de resina odontológicas (Photon Mono 4, Halot Sky 2022, Halot Sky, etc.):
- **Sempre rente à mesa (`Z = 0`)**: modelos deitados na horizontal, sem tombamento ou inclinação em X/Y, encostando rente às bordas da chapa (margem real configurável a partir de `0,5–1,0 mm`, sem perdas ocultas).
- **Encaixe real de quebra-cabeça**: rotação livre em 360° (passos de 10° na busca rápida e 5° no refino) usando a silhueta côncava exata do STL (preservando o vão em "U" das arcadas e pinos/troquéis soltos), encaixando arcadas umas dentro das outras.
- **Folga circular exata (Euclidiana)**: separação real uniforme entre modelos sem inflação quadrada (Chebyshev) e sem descontar folga dupla nas paredes da chapa.
- **Organizado e distribuído**: compactação final + centralização equilibrada na chapa, divisão automática em múltiplas mesas (`Mesa 1`, `Mesa 2`...) e edição manual interativa com trava e detecção de colisão em tempo real.

## Arquitetura

### 1. Motor de Nesting (`src/lib/plate-nesting-engine.ts` + `src/lib/plate-nesting.ts`)
- **Rasterização conservadora (0,5 mm / 1,0 mm)**: projeta triângulos, vértices e bordas para capturar pinos finos e paredes delgadas sem pular células, preservando cavidades côncavas abertas (formato "U").
- **Máscaras rotacionadas com recorte justo (tight crop)**: elimina bordas vazias da caixa rotacionada; `buildPositionedStl` e a prévia 2D/3D usam exatamente a mesma origem mínima dos vértices rotacionados (`1:1` planejado == gravado).
- **Transformada de Distância Euclidiana linear (EDT)**: calcula a distância exata ao quadrado de cada célula livre até os modelos já posicionados:
  - Gera o **bitboard proibido (`Uint32Array`)** com raio circular exato `gap` apenas entre modelos (zero margem desperdiçada nas bordas da chapa).
  - Gera o **campo de atração (`halo`)** que premia posições que abraçam o contorno interno das arcadas vizinhas e as bordas da chapa.
- **Checagem de colisão por Bitboard 32-bit**: testa 32 células por operação bitwise com ordem de sondagem estratificada (early-out em 1–3 palavras).
- **Portfólio Multi-Estratégia + Busca em Vizinhança Ampla (LNS) + Compactação**:
  1. `jigsaw-bbox`: minimiza área/perímetro da caixa envolvente + maximiza contato no `halo` (naturalmente encaixa arcada dentro do "U" de outra).
  2. `max-contact`: maximiza abraço de contorno e paredes.
  3. `wall-anchor`: ancora arcadas grandes rente às paredes opostas e preenche o miolo.
  4. `center-out`: preenchimento radial compacto.
  5. `strip-compact`: faixas horizontais/verticais com pares invertidos.
  - Múltiplas ordenações (área ocupada, concavidade do "U", diâmetro, intercalação grande/pequeno, embaralhamentos determinísticos).
  - **Refino fino (72 ângulos / 5°)** para qualquer modelo que ficou de fora.
  - **Compactação ("chacoalhar")**: desliza e micro-rotaciona peças para fechar folgas perdidas e abrir bolsões contíguos.
  - **Ruin-and-Recreate (LNS)**: remove clusters de 2–4 peças, recoloca sobras primeiro e aceita qualquer aumento de peças ou compactação.
  - **Centralização e distribuição final**: centraliza o conjunto desbloqueado na chapa mantendo todas as peças dentro da margem.
  - **Multi-Mesa (`packMultiPlate`)**: organiza automaticamente excedentes em `Mesa 2`, `Mesa 3`, etc.
  - **Suporte a peças travadas (`locked`)** e **verificação de colisão em tempo real (`checkPlateCollisions`)** para edição manual.

### 2. Web Worker (`src/workers/nesting.worker.ts` + `src/lib/nesting-worker-client.ts`)
- Executa o motor fora da thread principal da UI com reporte de progresso em tempo real e cancelamento imediato ao alterar parâmetros/modelos.
- Fallback síncrono automático caso `Worker` não esteja disponível (ex.: testes Vitest em Node).

### 3. Interface `/montagem` (`src/app/montagem/page.tsx` + `src/components/montagem/PlateCanvas.tsx`)
- **Perfis rápidos**: `Quebra-Cabeça (1,5 mm / 1,0 mm)` (padrão), `Com Suportes (2,0 mm / 1,5 mm)` e `Balsas Separadas (4,0 mm / 2,5 mm)`, além de modo `Livre 360°` vs `Reto 90°`.
- **Abas de Múltiplas Mesas**: alterna entre `Mesa 1`, `Mesa 2`..., cada uma com seu próprio download `.stl`, envio para `/suportes`, envio para `/fila` e Ficha de Bancada.
- **Editor 2D Interativo + Prévia 3D Real**:
  - Grade milimétrica, marcador `FRENTE`, seleção por clique, arraste livre na chapa, barra flutuante de rotação (`-15°`, `-5°`, `+5°`, `+15°`, `90°`), trava (`locked`), inversão 180° Z, alinhamento de base, e contorno vermelho imediato em caso de colisão ou saída da margem.
- **Botões "Otimizar Mais (Turbo)"**, **"Reorganizar"** e **"Centralizar"**, além de drag-and-drop real na área de upload conectado ao parser de tipo de trabalho/versão/duplicidade.
