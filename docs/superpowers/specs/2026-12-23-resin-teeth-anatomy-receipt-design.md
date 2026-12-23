# Fotos 3D da Anatomia de Dentes de Resina na Comanda

**Data:** 2026-12-23  
**Projeto:** OdontoPrint (`odontoprinte`)  
**Escopo:** Mudança pequena / focada na comanda térmica (Bematech MP-4200 TH 80 mm) e A4 da tela de Montagem (`/montagem`).

## Intenção e Motivo

Na comanda atual da Montagem, o sistema imprime a silhueta 2D ("sombra") da mesa. Isso funciona bem para modelos/arcadas grandes (~50–60 mm), mas falha para **dentes de resina / carga cerâmica** (`crown_cad`, `waxup_slm_cad`, `inlay_cad`, `onlay_cad`, facetas, coroas, provisórios), que medem apenas ~7–14 mm. Quando há dois dentes iguais na mesma mesa (ex.: dois `46` ou dois `25`), o operador não consegue distinguir qual dente impresso pertence a qual paciente só pela sombra.

Com a **foto 3D da anatomia de cada dente** impressa na comanda ao lado do número, dente FDI e nome do paciente, o operador identifica visualmente cada peça pelas cúspides, sulcos, perfil lateral e furo de acesso.

## Objetivos, Não-Objetivos e Anti-Objetivos

- **Objetivos:**
  - Detectar automaticamente arquivos de dentes de resina (`crown_cad`, `waxup`, `inlay`, `onlay`, `veneer`, `faceta`, `coping`, `bridge`, `pontic`, `provisorio`, `coroa`, `carga`, `ceramica`) no parser de nomes e abrir a comanda automaticamente no modo **Fotos 3D** quando a mesa for de dentes de resina.
  - Oferecer um seletor manual na janela da Comanda com 3 modos: **Sombra** (comportamento atual), **Fotos 3D** (cartões de anatomia substituindo a sombra) e **Os dois** (sombra + fotos 3D).
  - Renderizar a anatomia 3D de cada dente diretamente dos triângulos STL já carregados na Montagem (ângulo 3/4 oclusal com iluminação de alto contraste, realce de silhueta/relevo e autoenquadramento).
  - Aplicar **dithering fino (Atkinson/Floyd-Steinberg)** exclusivamente nas fotos 3D ao gerar o bitmap térmico 80 mm (203 dpi), preservando textos, bordas e QR Code em P&B puro nítido.
  - Suportar todos os formatos de saída existentes: **80 mm Deitada** (padrão), **80 mm Em pé**, **Impressão USB direta Bematech** e **A4 / Windows PDF** (em tons de cinza suaves no A4).
- **Não-Objetivos:**
  - Não enviar STLs ou imagens para o servidor/Supabase; toda a renderização ocorre localmente no navegador.
  - Não alterar a comanda padrão de mesas só de modelos/arcadas (`modelbase`).
- **Anti-Objetivos:**
  - Não transformar a foto 3D em mancha preta chapada na impressora térmica 1-bit.
  - Não degradar nitidez do QR Code Honeywell ou dos nomes dos pacientes.
  - Não estourar memória nem criar dezenas de contextos WebGL simultâneos (limite de 8–16 contextos por aba).

## Restrições

- Sem dependências externas pesadas (projeto não usa Three.js; renderização 3D nativa em JS/Canvas ou WebGL único reutilizável).
- Cabeça térmica Bematech MP-4200 TH: 576 dots de largura fixa (`THERMAL_DOTS_WIDTH = 576`), 203 dpi (8 dots/mm), envio em bandas `GS v 0` de 24 linhas.
- Compatibilidade total com a suíte Vitest existente e build Next.js 14.

## Abordagens Consideradas

1. **Renderizador 3D em software (Z-buffer + sombreamento difuso/especular + realce de bordas/sulcos em `ImageData` + dithering Atkinson na térmica)** *(escolhida)*:
   - Funciona em qualquer navegador, nunca falha por perda de contexto WebGL ou limite de contextos, 100% testável em Vitest (sem precisar de GPU/headless WebGL) e super rápido para malhas de dentes (15k–45k triângulos em 180×180 px = poucos milissegundos por peça).
2. **Contexto WebGL offscreen único reutilizado para gerar thumbnails**:
   - Mais rápido em malhas gigantes (>500k triângulos), porém exige contexto WebGL real (não roda em ambiente de teste Node/jsdom e pode falhar em máquinas com driver GPU restrito).
3. **Capturar print do `PlateWebGLView` existente**:
   - Não funciona quando a Montagem está na aba 2D (padrão), depende do ângulo de câmera atual do usuário e não isola cada dente individualmente em close-up.

**Escolha:** Abordagem 1 (rasterizador Z-buffer 3D puro em TypeScript, com downsampling automático se a malha for gigante). Entrega qualidade estilo 3Shape/estúdio, funciona na aba 2D e 3D, zero risco de perda de WebGL e testável ponta a ponta.

## Decisões de Design Aprovadas

- **Modo padrão automático:** mesas detectadas como dentes de resina abrem em `photos`; mesas de modelos/arcadas abrem em `map`. Operador pode alternar livremente entre `Sombra`, `Fotos 3D` e `Os dois` no modal da Comanda.
- **Cartão de cada dente:** checkbox `☐`, `#N`, código do dente FDI (ex.: `D25`, `12-11-21`, `D46`), foto 3D ampliada em ângulo 3/4 oclusal (~2×2 cm na térmica, maior no A4) e nome do paciente em negrito.
- **Layout 80 mm Deitada (`photos`):** grade de 2 linhas de cartões de foto 3D à esquerda/centro (substituindo mapa + lista redundante, mantendo a bobina compacta) + QR Code e checklist à direita. No modo `both`, exibe mapa compacto + cartões de foto 3D + QR/checklist.
- **Layout 80 mm Em pé (`photos` / `both`):** grade de 2 colunas de cartões de foto 3D (largura 576 dots -> ~272 dots por cartão) + checklist e QR Code no rodapé.
- **Layout A4:** cabeçalho + resumo + grade de cartões com fotos 3D em cinza suave de alta resolução (+ mapa da mesa se `both`) + checklist e QR Code.
- **Dithering seletivo na térmica:** fotos 3D já são convertidas para P&B com dithering Atkinson (alto contraste, fundo branco limpo, contorno bem definido) antes de desenhar no canvas térmico; assim o binarizador final (`luma < 168`) preserva 1:1 os pontos do dithering nas fotos sem afetar texto, bordas ou QR.

## O que fica a cargo da implementação

- Ajuste fino da direção de iluminação, contraste/gama e ângulo 3/4 oclusal validado visualmente sobre os 6 STLs reais da pasta `CARGA CSI, CSD, FACETAS E PROTOCOLOS`.
- Detecção heurística secundária de dente de resina (além das palavras-chave no nome do arquivo, considerar `workType` de coroa/carga/provisório/faceta/waxup/inlay).
