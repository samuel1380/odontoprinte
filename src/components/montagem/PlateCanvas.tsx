"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  computeRotatedBounds,
  rotPt,
  type PlacedItem,
} from "@/lib/plate-nesting";
import {
  checkPlateCollisions,
  type CollisionReport,
} from "@/lib/plate-nesting-engine";
import {
  Compass,
  Lock,
  Unlock,
  RotateCcw,
  RotateCw,
  ZoomIn,
  ZoomOut,
  Move,
  AlertTriangle,
  X,
  Eye,
  Trash2,
} from "lucide-react";

export const PLATE_COLORS = [
  "#22d3ee", // cyan
  "#38bdf8", // sky
  "#34d399", // emerald
  "#a78bfa", // violet
  "#fbbf24", // amber
  "#f472b6", // pink
  "#60a5fa", // blue
  "#2dd4bf", // teal
  "#4ade80", // green
  "#fb923c", // orange
  "#c084fc", // purple
  "#facc15", // yellow
];

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function drawRoundedPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.arcTo(x + w, y, x + w, y + rad, rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.arcTo(x + w, y + h, x + w - rad, y + h, rad);
  ctx.lineTo(x + rad, y + h);
  ctx.arcTo(x, y + h, x, y + h - rad, rad);
  ctx.lineTo(x, y + rad);
  ctx.arcTo(x, y, x + rad, y, rad);
  ctx.closePath();
}

interface PieceSpriteEntry {
  key: string;
  canvas: HTMLCanvasElement;
  /** Centro de massa da silhueta relativo ao canto (0,0) da peça em mm */
  relCenterXMm: number;
  relCenterYMm: number;
  widthPx: number;
  heightPx: number;
}

interface BadgeHitBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface LiveInteraction {
  mode: "move" | "rotate";
  id: string;
  pointerId: number;
  /** Offset atual de arraste em mm */
  dxMm: number;
  dyMm: number;
  startMmX: number;
  startMmY: number;
  origX: number;
  origY: number;
  /** Para rotação direta no canvas */
  centerMmX: number;
  centerMmY: number;
  startPointerAngleRad: number;
  origAngleDeg: number;
  deltaAngleDeg: number;
}

export interface PlateCanvasProps {
  viewMode: "2d" | "3d";
  plateW: number;
  plateD: number;
  gap: number;
  margin: number;
  placed: PlacedItem[];
  trianglesById: Map<string, Float32Array>;
  /** Rótulo curto para exibir em cima de cada peça na mesa (ex.: "TELMA · 16-26") */
  displayLabelById: Map<string, string>;
  /** Rótulo completo para a barra flutuante (ex.: "TELMA ALVES DE MORAES") */
  fullLabelById: Map<string, string>;
  lockedIds: Set<string>;
  selectedId: string | null;
  collisions: CollisionReport;
  maxModelZ: number;
  onSelect: (id: string | null) => void;
  onMovePiece: (id: string, x: number, y: number) => void;
  onRotatePiece: (id: string, deltaDeg: number) => void;
  onSetPieceAngle: (id: string, angleDeg: number) => void;
  onToggleLock: (id: string) => void;
  onRemovePiece: (id: string) => void;
}

export function PlateCanvas({
  viewMode,
  plateW,
  plateD,
  gap,
  margin,
  placed,
  trianglesById,
  displayLabelById,
  fullLabelById,
  lockedIds,
  selectedId,
  collisions,
  maxModelZ,
  onSelect,
  onMovePiece,
  onRotatePiece,
  onSetPieceAngle,
  onToggleLock,
  onRemovePiece,
}: PlateCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Caches offscreen para renderização 2D a 120fps durante arraste/rotação
  const bgCacheRef = useRef<{ key: string; canvas: HTMLCanvasElement } | null>(null);
  const spriteCacheRef = useRef(new Map<string, PieceSpriteEntry>());
  const badgeBoxesRef = useRef<BadgeHitBox[]>([]);
  const rotateHandleRef = useRef<{ x: number; y: number; r: number; id: string } | null>(null);

  // Interação ativa de alta frequência (sem re-render React durante movimento!)
  const liveRef = useRef<LiveInteraction | null>(null);
  const liveCollisionRef = useRef<CollisionReport | null>(null);
  const lastCollisionCheckRef = useRef(0);
  const rafIdRef = useRef<number | null>(null);

  // Estado visual leve para cursor e HUD
  const [cursorStyle, setCursorStyle] = useState<"default" | "grab" | "grabbing" | "rotate">("default");
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  // Estado da câmera 3D
  const [yaw, setYaw] = useState<number>(-0.48);
  const [pitch, setPitch] = useState<number>(0.62);
  const [zoom, setZoom] = useState<number>(1.05);
  const isOrbitingRef = useRef(false);
  const orbitMovedRef = useRef(false);
  const lastMouseRef = useRef({ x: 0, y: 0 });
  const badgeBoxes3DRef = useRef<BadgeHitBox[]>([]);

  // Transformação de coordenadas do canvas 2D
  const layout2DRef = useRef({
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    canvasW: 900,
    canvasH: 540,
  });

  // Atalhos de teclado quando uma peça está selecionada (mover, girar, travar, apagar!)
  useEffect(() => {
    if (!selectedId) return;
    const target = placed.find((p) => p.id === selectedId);
    if (!target) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        onRemovePiece(selectedId);
        return;
      }
      if (e.key === "Escape") {
        onSelect(null);
        return;
      }
      if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        onToggleLock(selectedId);
        return;
      }

      const stepMm = e.shiftKey ? 2.0 : 0.5;
      const rotStep = e.shiftKey ? 15 : 5;

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        onMovePiece(selectedId, Math.round((target.x - stepMm) * 10) / 10, target.y);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        onMovePiece(selectedId, Math.round((target.x + stepMm) * 10) / 10, target.y);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        onMovePiece(selectedId, target.x, Math.round((target.y - stepMm) * 10) / 10);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        onMovePiece(selectedId, target.x, Math.round((target.y + stepMm) * 10) / 10);
      } else if (e.key === "q" || e.key === "Q" || e.key === "[") {
        e.preventDefault();
        onRotatePiece(selectedId, -rotStep);
      } else if (e.key === "e" || e.key === "E" || e.key === "]") {
        e.preventDefault();
        onRotatePiece(selectedId, rotStep);
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        onRotatePiece(selectedId, 90);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedId, placed, onMovePiece, onRotatePiece, onToggleLock, onRemovePiece, onSelect]);

  // Constrói/recupera o sprite pré-renderizado de uma peça (zero loop de pixel durante arraste!)
  const getOrBuildSprite = useCallback(
    (
      p: PlacedItem,
      scale: number,
      dpr: number,
      colorHex: string,
      isSelected: boolean,
      isHovered: boolean,
      hasError: boolean
    ): PieceSpriteEntry => {
      const key = `${p.id}|${p.angle}|${p.placedW}|${p.placedD}|${scale.toFixed(3)}|${dpr}|${colorHex}|${isSelected ? 1 : 0}|${isHovered ? 1 : 0}|${hasError ? 1 : 0}`;
      const existing = spriteCacheRef.current.get(p.id);
      if (existing && existing.key === key) return existing;

      const padPx = 4;
      const widthPx = Math.max(4, Math.ceil(p.placedW * scale) + padPx * 2);
      const heightPx = Math.max(4, Math.ceil(p.placedD * scale) + padPx * 2);

      const off = document.createElement("canvas");
      off.width = Math.round(widthPx * dpr);
      off.height = Math.round(heightPx * dpr);
      const sctx = off.getContext("2d");

      let sumX = 0;
      let sumY = 0;
      let cnt = 0;

      if (sctx) {
        sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const [cr, cg, cb] = hexToRgb(colorHex);
        const pix = p.pix;

        if (pix && pix.cells.length > 0) {
          const stepPx = pix.cell * scale;
          const fillAlpha = isSelected ? 0.9 : isHovered ? 0.82 : 0.72;
          sctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${fillAlpha})`;

          for (let j = 0; j < pix.h; j++) {
            const row = j * pix.w;
            const py = padPx + j * stepPx;
            let i = 0;
            while (i < pix.w) {
              if (!pix.cells[row + i]) {
                i++;
                continue;
              }
              const start = i;
              while (i < pix.w && pix.cells[row + i]) {
                sumX += (i + 0.5) * pix.cell;
                sumY += (j + 0.5) * pix.cell;
                cnt++;
                i++;
              }
              sctx.fillRect(
                padPx + start * stepPx,
                py,
                (i - start) * stepPx + 0.35,
                stepPx + 0.35
              );
            }
          }

          // Contorno externo nítido
          sctx.fillStyle = hasError
            ? "#fda4af"
            : isSelected
            ? "#ffffff"
            : `rgba(${Math.min(255, cr + 60)}, ${Math.min(255, cg + 60)}, ${Math.min(255, cb + 60)}, 0.96)`;
          const borderPx = Math.max(1.3, stepPx * 0.92);
          for (let j = 0; j < pix.h; j++) {
            const row = j * pix.w;
            for (let i = 0; i < pix.w; i++) {
              if (!pix.cells[row + i]) continue;
              const isEdge =
                i === 0 ||
                j === 0 ||
                i === pix.w - 1 ||
                j === pix.h - 1 ||
                !pix.cells[row + i - 1] ||
                !pix.cells[row + i + 1] ||
                !pix.cells[row - pix.w + i] ||
                !pix.cells[row + pix.w + i];
              if (!isEdge) continue;
              sctx.fillRect(padPx + i * stepPx, padPx + j * stepPx, borderPx, borderPx);
            }
          }
        } else {
          sctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, 0.68)`;
          sctx.fillRect(padPx, padPx, p.placedW * scale, p.placedD * scale);
          sctx.strokeStyle = hasError ? "#fda4af" : isSelected ? "#ffffff" : colorHex;
          sctx.lineWidth = isSelected ? 2 : 1.2;
          sctx.strokeRect(padPx, padPx, p.placedW * scale, p.placedD * scale);
          sumX = p.placedW / 2;
          sumY = p.placedD / 2;
          cnt = 1;
        }
      }

      const entry: PieceSpriteEntry = {
        key,
        canvas: off,
        relCenterXMm: cnt > 0 ? sumX / cnt : p.placedW / 2,
        relCenterYMm: cnt > 0 ? sumY / cnt : p.placedD / 2,
        widthPx,
        heightPx,
      };
      spriteCacheRef.current.set(p.id, entry);
      return entry;
    },
    []
  );

  // Função de pintura 2D ultrarrápida (usada tanto no useEffect quanto no rAF durante drag!)
  const draw2DFrame = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !(plateW > 0 && plateD > 0)) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const logicalW = 900;
    const logicalH = 540;
    const targetW = Math.round(logicalW * dpr);
    const targetH = Math.round(logicalH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const padX = 50;
    const padTop = 34;
    const padBot = 50;
    const availW = logicalW - padX * 2;
    const availH = logicalH - padTop - padBot;
    const scale = Math.min(availW / plateW, availH / plateD);
    const drawW = plateW * scale;
    const drawH = plateD * scale;
    const ox = (logicalW - drawW) / 2;
    const oy = padTop + (availH - drawH) / 2;

    layout2DRef.current = { scale, offsetX: ox, offsetY: oy, canvasW: logicalW, canvasH: logicalH };

    // 1. Fundo estático em cache (chapa + grade milimétrica + margem + FRENTE)
    const bgKey = `${plateW}|${plateD}|${margin}|${dpr}`;
    if (!bgCacheRef.current || bgCacheRef.current.key !== bgKey) {
      const bg = document.createElement("canvas");
      bg.width = targetW;
      bg.height = targetH;
      const bctx = bg.getContext("2d");
      if (bctx) {
        bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        bctx.fillStyle = "#060a12";
        bctx.fillRect(0, 0, logicalW, logicalH);

        bctx.fillStyle = "rgba(0, 0, 0, 0.45)";
        bctx.fillRect(ox + 4, oy + 6, drawW, drawH);

        bctx.fillStyle = "#111827";
        bctx.fillRect(ox, oy, drawW, drawH);

        for (let gx = 10; gx < plateW; gx += 10) {
          const px = ox + gx * scale;
          bctx.strokeStyle =
            gx % 50 === 0 ? "rgba(148, 163, 184, 0.16)" : "rgba(148, 163, 184, 0.065)";
          bctx.lineWidth = gx % 50 === 0 ? 1 : 0.7;
          bctx.beginPath();
          bctx.moveTo(px, oy);
          bctx.lineTo(px, oy + drawH);
          bctx.stroke();
        }
        for (let gy = 10; gy < plateD; gy += 10) {
          const py = oy + gy * scale;
          bctx.strokeStyle =
            gy % 50 === 0 ? "rgba(148, 163, 184, 0.16)" : "rgba(148, 163, 184, 0.065)";
          bctx.lineWidth = gy % 50 === 0 ? 1 : 0.7;
          bctx.beginPath();
          bctx.moveTo(ox, py);
          bctx.lineTo(ox + drawW, py);
          bctx.stroke();
        }

        bctx.strokeStyle = "#475569";
        bctx.lineWidth = 2;
        bctx.strokeRect(ox, oy, drawW, drawH);

        bctx.strokeStyle = "rgba(56, 189, 248, 0.42)";
        bctx.lineWidth = 1;
        bctx.setLineDash([5, 4]);
        bctx.strokeRect(
          ox + margin * scale,
          oy + margin * scale,
          (plateW - margin * 2) * scale,
          (plateD - margin * 2) * scale
        );
        bctx.setLineDash([]);

        // Etiqueta FRENTE
        const frontW = Math.min(114, drawW * 0.34);
        const frontH = 20;
        const frontX = ox + (drawW - frontW) / 2;
        const frontY = oy + drawH + 1;
        bctx.fillStyle = "#1e293b";
        bctx.strokeStyle = "#334155";
        bctx.lineWidth = 1;
        bctx.beginPath();
        bctx.moveTo(frontX, frontY);
        bctx.lineTo(frontX + frontW, frontY);
        bctx.lineTo(frontX + frontW - 10, frontY + frontH);
        bctx.lineTo(frontX + 10, frontY + frontH);
        bctx.closePath();
        bctx.fill();
        bctx.stroke();
        bctx.fillStyle = "#94a3b8";
        bctx.font = "bold 10px sans-serif";
        bctx.textAlign = "center";
        bctx.textBaseline = "middle";
        bctx.fillText("FRENTE", frontX + frontW / 2, frontY + frontH / 2 + 0.5);

        // Cotas da chapa
        bctx.fillStyle = "#64748b";
        bctx.font = "600 10px monospace";
        bctx.textAlign = "center";
        bctx.fillText(`${plateW} mm`, ox + drawW / 2, oy - 13);
        bctx.save();
        bctx.translate(ox - 17, oy + drawH / 2);
        bctx.rotate(-Math.PI / 2);
        bctx.fillText(`${plateD} mm`, 0, 0);
        bctx.restore();
      }
      bgCacheRef.current = { key: bgKey, canvas: bg };
    }

    ctx.drawImage(bgCacheRef.current.canvas, 0, 0, logicalW, logicalH);

    // 2. Desenha sprites pré-renderizados (peça selecionada/arrastada desenhada por último no topo!)
    const live = liveRef.current;
    const effCol = liveCollisionRef.current || collisions;
    const renderOrder = placed
      .map((p, idx) => ({ p, idx }))
      .sort((a, b) => {
        const aTop = a.p.id === selectedId || a.p.id === live?.id ? 1 : 0;
        const bTop = b.p.id === selectedId || b.p.id === live?.id ? 1 : 0;
        return aTop - bTop || a.idx - b.idx;
      });

    const newBadgeBoxes: BadgeHitBox[] = [];
    rotateHandleRef.current = null;
    const padPx = 4;

    for (const { p, idx } of renderOrder) {
      const isSelected = p.id === selectedId;
      const isHovered = p.id === hoveredId;
      const isColliding = effCol.collidingIds.has(p.id);
      const isOob = effCol.outOfBoundsIds.has(p.id);
      const isLocked = lockedIds.has(p.id);
      const hasError = isColliding || isOob;
      const isLivePiece = live && live.id === p.id;

      const curX = isLivePiece && live.mode === "move" ? p.x + live.dxMm : p.x;
      const curY = isLivePiece && live.mode === "move" ? p.y + live.dyMm : p.y;
      const liveDeltaRad =
        isLivePiece && live.mode === "rotate" ? (live.deltaAngleDeg * Math.PI) / 180 : 0;

      const baseColor = hasError ? "#fb7185" : PLATE_COLORS[idx % PLATE_COLORS.length];
      const sprite = getOrBuildSprite(p, scale, dpr, baseColor, isSelected, isHovered, hasError);

      const drawX = ox + curX * scale;
      const drawY = oy + curY * scale;
      const centerPxX = drawX + (p.placedW * scale) / 2;
      const centerPxY = drawY + (p.placedD * scale) / 2;

      ctx.save();
      if (isLivePiece) {
        ctx.shadowColor = hasError ? "rgba(251, 113, 133, 0.55)" : "rgba(34, 211, 238, 0.45)";
        ctx.shadowBlur = 14;
      }
      if (liveDeltaRad !== 0) {
        ctx.translate(centerPxX, centerPxY);
        ctx.rotate(-liveDeltaRad); // rotPt usa giro horário no eixo Y p/ baixo -> ângulo visual
        ctx.drawImage(
          sprite.canvas,
          -(p.placedW * scale) / 2 - padPx,
          -(p.placedD * scale) / 2 - padPx,
          sprite.widthPx,
          sprite.heightPx
        );
      } else {
        ctx.drawImage(sprite.canvas, drawX - padPx, drawY - padPx, sprite.widthPx, sprite.heightPx);
      }
      ctx.restore();

      // Caixa de seleção + alça de rotação 360° direta no canvas!
      if (isSelected) {
        const boxX = drawX - 3;
        const boxY = drawY - 3;
        const boxW = p.placedW * scale + 6;
        const boxH = p.placedD * scale + 6;

        ctx.save();
        ctx.strokeStyle = hasError ? "#fb7185" : "rgba(255, 255, 255, 0.8)";
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 3]);
        ctx.strokeRect(boxX, boxY, boxW, boxH);
        ctx.setLineDash([]);

        // Guias sutis de alinhamento durante o arraste
        if (isLivePiece && live.mode === "move") {
          ctx.strokeStyle = "rgba(34, 211, 238, 0.25)";
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(centerPxX, oy);
          ctx.lineTo(centerPxX, oy + drawH);
          ctx.moveTo(ox, centerPxY);
          ctx.lineTo(ox + drawW, centerPxY);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Alça circular de rotação 360° acima (ou abaixo se estiver rente ao topo)
        const handleDist = 20;
        const aboveY = boxY - handleDist;
        const belowY = boxY + boxH + handleDist;
        const handleX = boxX + boxW / 2;
        const handleY = aboveY >= 16 ? aboveY : Math.min(logicalH - 16, belowY);
        const stemStartY = aboveY >= 16 ? boxY : boxY + boxH;

        ctx.strokeStyle = hasError ? "#fb7185" : "#22d3ee";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(handleX, stemStartY);
        ctx.lineTo(handleX, handleY);
        ctx.stroke();

        ctx.fillStyle = "#0b1220";
        ctx.beginPath();
        ctx.arc(handleX, handleY, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = hasError ? "#fda4af" : "#22d3ee";
        ctx.lineWidth = 2;
        ctx.stroke();

        // Ícone de seta circular dentro da alça
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(handleX, handleY, 4.2, -Math.PI * 0.75, Math.PI * 0.65);
        ctx.stroke();

        rotateHandleRef.current = { x: handleX, y: handleY, r: 13, id: p.id };
        ctx.restore();
      }

      // Etiqueta em pílula com o NOME REAL DO PACIENTE (ex.: "TELMA · 16-26")
      const labelText = displayLabelById.get(p.id) || p.label || `M${idx + 1}`;
      ctx.font = `bold ${isSelected ? 10.5 : 10}px ui-sans-serif, system-ui, sans-serif`;
      const textW = ctx.measureText(labelText).width;
      const lockPad = isLocked ? 12 : 0;
      const pillW = Math.max(38, textW + 14 + lockPad);
      const pillH = isSelected ? 21 : 19;

      const rawBx = ox + (curX + sprite.relCenterXMm) * scale;
      const rawBy = oy + (curY + sprite.relCenterYMm) * scale;
      const bx = Math.max(ox + pillW / 2 + 2, Math.min(ox + drawW - pillW / 2 - 2, rawBx));
      const by = Math.max(oy + pillH / 2 + 2, Math.min(oy + drawH - pillH / 2 - 2, rawBy));
      const pillX = bx - pillW / 2;
      const pillY = by - pillH / 2;

      ctx.save();
      ctx.fillStyle = hasError
        ? "rgba(136, 19, 55, 0.94)"
        : isSelected
        ? "rgba(8, 47, 73, 0.96)"
        : "rgba(9, 15, 28, 0.88)";
      drawRoundedPill(ctx, pillX, pillY, pillW, pillH, pillH / 2);
      ctx.fill();

      ctx.strokeStyle = hasError ? "#fda4af" : isSelected ? "#ffffff" : baseColor;
      ctx.lineWidth = isSelected ? 1.8 : 1.3;
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(labelText, bx - lockPad * 0.35, by + 0.5);

      if (isLocked) {
        ctx.fillStyle = "#fbbf24";
        ctx.beginPath();
        ctx.arc(pillX + pillW - 9, by, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      newBadgeBoxes.push({ id: p.id, x: pillX, y: pillY, w: pillW, h: pillH });

      // HUD ao vivo durante arraste ou giro (mostra coordenada ou grau em tempo real!)
      if (isLivePiece) {
        const hudText =
          live.mode === "rotate"
            ? `${(((Math.round(live.origAngleDeg + live.deltaAngleDeg) % 360) + 360) % 360)}°`
            : `x=${(Math.round(curX * 10) / 10).toFixed(1)} · y=${(Math.round(curY * 10) / 10).toFixed(1)} mm`;
        ctx.save();
        ctx.font = "bold 10px monospace";
        const hw = ctx.measureText(hudText).width + 14;
        const hh = 20;
        const hx = Math.max(8, Math.min(logicalW - hw - 8, bx - hw / 2));
        const hy = Math.max(8, pillY - hh - 6);
        ctx.fillStyle = hasError ? "rgba(159, 18, 57, 0.95)" : "rgba(15, 23, 42, 0.95)";
        drawRoundedPill(ctx, hx, hy, hw, hh, 6);
        ctx.fill();
        ctx.strokeStyle = hasError ? "#fda4af" : "#22d3ee";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = "#f8fafc";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(hudText, hx + hw / 2, hy + hh / 2 + 0.5);
        ctx.restore();
      }
    }

    badgeBoxesRef.current = newBadgeBoxes;
  }, [plateW, plateD, margin, placed, displayLabelById, lockedIds, selectedId, hoveredId, collisions, getOrBuildSprite]);

  const schedule2DRedraw = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      draw2DFrame();
    });
  }, [draw2DFrame]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
    };
  }, []);

  // Converte ponto do ponteiro para coordenadas lógicas (px) e milímetros (mm)
  const clientTo2D = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const { scale, offsetX, offsetY, canvasW, canvasH } = layout2DRef.current;
    const lx = ((clientX - rect.left) / rect.width) * canvasW;
    const ly = ((clientY - rect.top) / rect.height) * canvasH;
    return {
      lx,
      ly,
      mmX: (lx - offsetX) / scale,
      mmY: (ly - offsetY) / scale,
    };
  };

  // Hit-testing generoso 2D: 1) alça de giro -> 2) pílula de nome -> 3) silhueta (com margem de 3 células) -> 4) caixa da peça selecionada
  const hitTest2D = (
    lx: number,
    ly: number,
    mmX: number,
    mmY: number
  ): { kind: "rotate" | "piece"; id: string } | null => {
    // 1. Alça de rotação 360° da peça selecionada
    const rh = rotateHandleRef.current;
    if (rh && Math.hypot(lx - rh.x, ly - rh.y) <= rh.r) {
      return { kind: "rotate", id: rh.id };
    }

    // 2. Clique direto na pílula do nome do paciente (resolve o vão oco do U!)
    const boxes = badgeBoxesRef.current;
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      if (lx >= b.x - 3 && lx <= b.x + b.w + 3 && ly >= b.y - 3 && ly <= b.y + b.h + 3) {
        return { kind: "piece", id: b.id };
      }
    }

    // 3. Clique nos pixels da silhueta (tolerância generosa de ±3 células / ~1,5 mm para agarrar fácil!)
    const hitOrder = [...placed].sort((a, b) => (a.id === selectedId ? 1 : 0) - (b.id === selectedId ? 1 : 0));
    for (let i = hitOrder.length - 1; i >= 0; i--) {
      const p = hitOrder[i];
      if (mmX < p.x - 2 || mmX > p.x + p.placedW + 2 || mmY < p.y - 2 || mmY > p.y + p.placedD + 2) {
        continue;
      }
      if (p.pix && p.pix.cells.length > 0) {
        const gi = Math.floor((mmX - p.x) / p.pix.cell);
        const gj = Math.floor((mmY - p.y) / p.pix.cell);
        const rad = Math.max(2, Math.round(1.5 / p.pix.cell));
        for (let dj = -rad; dj <= rad; dj++) {
          const nj = gj + dj;
          if (nj < 0 || nj >= p.pix.h) continue;
          const row = nj * p.pix.w;
          for (let di = -rad; di <= rad; di++) {
            const ni = gi + di;
            if (ni >= 0 && ni < p.pix.w && p.pix.cells[row + ni]) {
              return { kind: "piece", id: p.id };
            }
          }
        }
      } else if (mmX >= p.x && mmX <= p.x + p.placedW && mmY >= p.y && mmY <= p.y + p.placedD) {
        return { kind: "piece", id: p.id };
      }
    }

    // 4. Se uma peça JÁ está selecionada e o usuário arrasta dentro da caixa tracejada dela, arrasta ela!
    if (selectedId) {
      const sel = placed.find((p) => p.id === selectedId);
      if (
        sel &&
        mmX >= sel.x &&
        mmX <= sel.x + sel.placedW &&
        mmY >= sel.y &&
        mmY <= sel.y + sel.placedD
      ) {
        return { kind: "piece", id: sel.id };
      }
    }

    return null;
  };

  // Pointer Events unificados (mouse, trackpad e touch com Pointer Capture!)
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (viewMode === "3d") {
      // Verifica clique numa pílula de nome em 3D antes de iniciar órbita
      const rect = canvas.getBoundingClientRect();
      const lx = ((e.clientX - rect.left) / rect.width) * 900;
      const ly = ((e.clientY - rect.top) / rect.height) * 540;
      for (let i = badgeBoxes3DRef.current.length - 1; i >= 0; i--) {
        const b = badgeBoxes3DRef.current[i];
        if (lx >= b.x && lx <= b.x + b.w && ly >= b.y && ly <= b.y + b.h) {
          onSelect(b.id);
          return;
        }
      }
      isOrbitingRef.current = true;
      orbitMovedRef.current = false;
      lastMouseRef.current = { x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
      return;
    }

    const pt = clientTo2D(e.clientX, e.clientY);
    if (!pt) return;
    const hit = hitTest2D(pt.lx, pt.ly, pt.mmX, pt.mmY);

    if (!hit) {
      onSelect(null);
      liveRef.current = null;
      liveCollisionRef.current = null;
      setCursorStyle("default");
      return;
    }

    const piece = placed.find((p) => p.id === hit.id);
    if (!piece) return;

    onSelect(piece.id);
    canvas.setPointerCapture(e.pointerId);

    if (hit.kind === "rotate") {
      const centerMmX = piece.x + piece.placedW / 2;
      const centerMmY = piece.y + piece.placedD / 2;
      const startPointerAngleRad = Math.atan2(pt.mmY - centerMmY, pt.mmX - centerMmX);
      liveRef.current = {
        mode: "rotate",
        id: piece.id,
        pointerId: e.pointerId,
        dxMm: 0,
        dyMm: 0,
        startMmX: pt.mmX,
        startMmY: pt.mmY,
        origX: piece.x,
        origY: piece.y,
        centerMmX,
        centerMmY,
        startPointerAngleRad,
        origAngleDeg: piece.angle,
        deltaAngleDeg: 0,
      };
      setCursorStyle("rotate");
    } else {
      liveRef.current = {
        mode: "move",
        id: piece.id,
        pointerId: e.pointerId,
        dxMm: 0,
        dyMm: 0,
        startMmX: pt.mmX,
        startMmY: pt.mmY,
        origX: piece.x,
        origY: piece.y,
        centerMmX: piece.x + piece.placedW / 2,
        centerMmY: piece.y + piece.placedD / 2,
        startPointerAngleRad: 0,
        origAngleDeg: piece.angle,
        deltaAngleDeg: 0,
      };
      setCursorStyle("grabbing");
    }
    schedule2DRedraw();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (viewMode === "3d") {
      if (!isOrbitingRef.current) return;
      const dx = e.clientX - lastMouseRef.current.x;
      const dy = e.clientY - lastMouseRef.current.y;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) orbitMovedRef.current = true;
      lastMouseRef.current = { x: e.clientX, y: e.clientY };
      setYaw((prev) => prev + dx * 0.008);
      setPitch((prev) => Math.max(0.05, Math.min(Math.PI / 2 - 0.02, prev + dy * 0.008)));
      return;
    }

    const pt = clientTo2D(e.clientX, e.clientY);
    if (!pt) return;

    const live = liveRef.current;
    if (live) {
      if (live.mode === "move") {
        // Movimento suave contínuo em passos de 0,25 mm sem qualquer travamento!
        const rawDx = pt.mmX - live.startMmX;
        const rawDy = pt.mmY - live.startMmY;
        live.dxMm = Math.round(rawDx * 4) / 4;
        live.dyMm = Math.round(rawDy * 4) / 4;

        // Colisão ao vivo com throttle de 45ms para feedback imediato sem pesar no arraste
        const now = performance.now();
        if (now - lastCollisionCheckRef.current > 45) {
          lastCollisionCheckRef.current = now;
          const previewPlaced = placed.map((p) =>
            p.id === live.id ? { ...p, x: live.origX + live.dxMm, y: live.origY + live.dyMm } : p
          );
          liveCollisionRef.current = checkPlateCollisions(previewPlaced, plateW, plateD, gap, margin);
        }
      } else {
        // Rotação 360° direta arrastando a alça circular (Shift trava de 15° em 15°)
        const curRad = Math.atan2(pt.mmY - live.centerMmY, pt.mmX - live.centerMmX);
        // Como o eixo Y aponta para baixo e rotPt gira horário, sinal invertido para seguir o cursor!
        const rawDeg = -((curRad - live.startPointerAngleRad) * 180) / Math.PI;
        const snap = e.shiftKey ? 15 : 1;
        live.deltaAngleDeg = Math.round(rawDeg / snap) * snap;
      }
      schedule2DRedraw();
      return;
    }

    // Hover feedback sem arraste
    const hit = hitTest2D(pt.lx, pt.ly, pt.mmX, pt.mmY);
    if (hit?.kind === "rotate") {
      setCursorStyle("rotate");
      setHoveredId(hit.id);
    } else if (hit?.kind === "piece") {
      setCursorStyle("grab");
      setHoveredId(hit.id);
    } else {
      setCursorStyle("default");
      setHoveredId(null);
    }
  };

  const finishInteraction = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (viewMode === "3d") {
      isOrbitingRef.current = false;
      try {
        canvas?.releasePointerCapture(e.pointerId);
      } catch {
        //
      }
      return;
    }

    const live = liveRef.current;
    if (!live) return;

    liveRef.current = null;
    liveCollisionRef.current = null;
    setCursorStyle("grab");
    try {
      canvas?.releasePointerCapture(e.pointerId);
    } catch {
      //
    }

    if (live.mode === "move") {
      if (Math.abs(live.dxMm) >= 0.1 || Math.abs(live.dyMm) >= 0.1) {
        const finalX = Math.round((live.origX + live.dxMm) * 10) / 10;
        const finalY = Math.round((live.origY + live.dyMm) * 10) / 10;
        onMovePiece(live.id, finalX, finalY);
      } else {
        schedule2DRedraw();
      }
    } else if (live.mode === "rotate") {
      if (Math.abs(live.deltaAngleDeg) >= 1) {
        const finalAngle = (((Math.round(live.origAngleDeg + live.deltaAngleDeg) % 360) + 360) % 360);
        onSetPieceAngle(live.id, finalAngle);
      } else {
        schedule2DRedraw();
      }
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (viewMode === "3d") {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      setZoom((prev) => Math.max(0.45, Math.min(3.5, +(prev * factor).toFixed(2))));
      return;
    }
    if (selectedId && (e.shiftKey || e.altKey)) {
      e.preventDefault();
      onRotatePiece(selectedId, e.deltaY < 0 ? 5 : -5);
    }
  };

  const apply3DPreset = (preset: "iso" | "top" | "front") => {
    if (preset === "iso") {
      setYaw(-0.48);
      setPitch(0.62);
      setZoom(1.05);
    } else if (preset === "top") {
      setYaw(0);
      setPitch(Math.PI / 2 - 0.02);
      setZoom(1.12);
    } else {
      setYaw(0);
      setPitch(0.18);
      setZoom(1.05);
    }
  };

  // Dispara renderização 2D ou 3D quando props mudam
  useEffect(() => {
    if (viewMode === "2d") {
      draw2DFrame();
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas || !(plateW > 0 && plateD > 0)) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const logicalW = 900;
    const logicalH = 540;
    canvas.width = Math.round(logicalW * dpr);
    canvas.height = Math.round(logicalH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = "#060a12";
    ctx.fillRect(0, 0, logicalW, logicalH);

    const cx = plateW / 2;
    const cy = plateD / 2;
    const cz = (maxModelZ || 18) / 2;
    const maxDim = Math.max(plateW, plateD, maxModelZ || 20, Math.hypot(plateW, plateD) * 0.72);
    const baseScale = Math.min((logicalW - 90) / maxDim, (logicalH - 90) / maxDim);
    const S = baseScale * zoom;

    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);

    const project = (x: number, y: number, z: number) => {
      const dx = x - cx;
      const dy = y - cy;
      const dz = z - cz;
      const rx = dx * cosY - dy * sinY;
      const ry = dx * sinY + dy * cosY;
      const px = rx;
      const py = ry * sinP - dz * cosP;
      return { x: logicalW / 2 + px * S, y: logicalH / 2 + py * S };
    };

    const p0 = project(0, 0, 0);
    const p1 = project(plateW, 0, 0);
    const p2 = project(plateW, plateD, 0);
    const p3 = project(0, plateD, 0);

    ctx.fillStyle = "rgba(17, 24, 39, 0.92)";
    ctx.strokeStyle = "#475569";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 0.8;
    for (let gx = 20; gx < plateW; gx += 20) {
      const a = project(gx, 0, 0);
      const b = project(gx, plateD, 0);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    for (let gy = 20; gy < plateD; gy += 20) {
      const a = project(0, gy, 0);
      const b = project(plateW, gy, 0);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    const m0 = project(margin, margin, 0);
    const m1 = project(plateW - margin, margin, 0);
    const m2 = project(plateW - margin, plateD - margin, 0);
    const m3 = project(margin, plateD - margin, 0);
    ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(m0.x, m0.y);
    ctx.lineTo(m1.x, m1.y);
    ctx.lineTo(m2.x, m2.y);
    ctx.lineTo(m3.x, m3.y);
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);

    const frontPt = project(plateW / 2, plateD + 8, 0);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "bold 10px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("FRENTE", frontPt.x, frontPt.y);

    const lx = 0.42;
    const ly = 0.52;
    const lz = 0.74;
    const boxes3D: BadgeHitBox[] = [];

    placed.forEach((p, idx) => {
      const triangles = trianglesById.get(p.id);
      const hasError = collisions.collidingIds.has(p.id) || collisions.outOfBoundsIds.has(p.id);
      const isSelected = p.id === selectedId;
      const colorHex = hasError ? "#fb7185" : PLATE_COLORS[idx % PLATE_COLORS.length];
      const [cr, cg, cb] = hexToRgb(colorHex);
      let badgeZ = 16;

      if (triangles && triangles.length >= 9) {
        const bounds = computeRotatedBounds(triangles, p.angle);
        const tx = p.x - bounds.minX;
        const ty = p.y - bounds.minY;
        const drop = bounds.minZ;
        badgeZ = Math.max(12, bounds.maxZ - bounds.minZ) + 4;
        const triCount = Math.floor(triangles.length / 9);
        const step = Math.max(1, Math.floor(triCount / 5000));

        for (let t = 0; t < triCount; t += step) {
          const off = t * 9;
          const aRot = rotPt(triangles[off], triangles[off + 1], p.angle);
          const bRot = rotPt(triangles[off + 3], triangles[off + 4], p.angle);
          const cRot = rotPt(triangles[off + 6], triangles[off + 7], p.angle);

          const ax = aRot.x + tx;
          const ay = aRot.y + ty;
          const az = triangles[off + 2] - drop;
          const bx = bRot.x + tx;
          const by = bRot.y + ty;
          const bz = triangles[off + 5] - drop;
          const cx3 = cRot.x + tx;
          const cy3 = cRot.y + ty;
          const cz3 = triangles[off + 8] - drop;

          const abx = bx - ax;
          const aby = by - ay;
          const abz = bz - az;
          const acx = cx3 - ax;
          const acy = cy3 - ay;
          const acz = cz3 - az;

          let nx = aby * acz - abz * acy;
          let ny = abz * acx - abx * acz;
          let nz = abx * acy - aby * acx;
          const nLen = Math.hypot(nx, ny, nz);
          if (nLen > 1e-5) {
            nx /= nLen;
            ny /= nLen;
            nz /= nLen;
          }

          const rotNy = nx * sinY + ny * cosY;
          const camNz = rotNy * sinP - nz * cosP;
          if (camNz < -0.05) continue;

          const diffuse = Math.max(0, nx * lx + ny * ly + nz * lz);
          const light = 0.28 + 0.72 * diffuse;
          const mix = isSelected ? 0.65 : hasError ? 0.72 : 0.36;
          const r = Math.round((130 * (1 - mix) + cr * mix) * light);
          const g = Math.round((145 * (1 - mix) + cg * mix) * light);
          const b = Math.round((165 * (1 - mix) + cb * mix) * light);
          ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.94)`;

          const ptA = project(ax, ay, az);
          const ptB = project(bx, by, bz);
          const ptC = project(cx3, cy3, cz3);

          ctx.beginPath();
          ctx.moveTo(ptA.x, ptA.y);
          ctx.lineTo(ptB.x, ptB.y);
          ctx.lineTo(ptC.x, ptC.y);
          ctx.closePath();
          ctx.fill();
        }
      } else {
        const b0 = project(p.x, p.y, 0);
        const b1 = project(p.x + p.placedW, p.y, 0);
        const b2 = project(p.x + p.placedW, p.y + p.placedD, 0);
        const b3 = project(p.x, p.y + p.placedD, 0);
        ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, 0.55)`;
        ctx.strokeStyle = colorHex;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(b0.x, b0.y);
        ctx.lineTo(b1.x, b1.y);
        ctx.lineTo(b2.x, b2.y);
        ctx.lineTo(b3.x, b3.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      // Etiqueta em pílula com NOME DO PACIENTE sobre o modelo 3D (clicável!)
      const labelText = displayLabelById.get(p.id) || p.label || `M${idx + 1}`;
      const badgePt = project(p.x + p.placedW / 2, p.y + p.placedD / 2, badgeZ);
      ctx.font = `bold ${isSelected ? 10.5 : 10}px ui-sans-serif, system-ui, sans-serif`;
      const tw = ctx.measureText(labelText).width;
      const pw = Math.max(38, tw + 14);
      const ph = 19;
      const px = badgePt.x - pw / 2;
      const py = badgePt.y - ph / 2;

      ctx.fillStyle = hasError
        ? "rgba(136, 19, 55, 0.94)"
        : isSelected
        ? "rgba(8, 47, 73, 0.96)"
        : "rgba(9, 15, 28, 0.88)";
      drawRoundedPill(ctx, px, py, pw, ph, ph / 2);
      ctx.fill();
      ctx.strokeStyle = hasError ? "#fda4af" : isSelected ? "#ffffff" : colorHex;
      ctx.lineWidth = isSelected ? 1.8 : 1.3;
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(labelText, badgePt.x, badgePt.y + 0.5);

      boxes3D.push({ id: p.id, x: px, y: py, w: pw, h: ph });
    });

    badgeBoxes3DRef.current = boxes3D;
  }, [
    viewMode,
    draw2DFrame,
    plateW,
    plateD,
    margin,
    placed,
    trianglesById,
    displayLabelById,
    selectedId,
    collisions,
    maxModelZ,
    yaw,
    pitch,
    zoom,
  ]);

  const selectedPiece = selectedId ? placed.find((p) => p.id === selectedId) || null : null;
  const selectedLocked = selectedId ? lockedIds.has(selectedId) : false;
  const selectedConflict = selectedId
    ? collisions.collidingIds.has(selectedId) || collisions.outOfBoundsIds.has(selectedId)
    : false;

  const canvasCursorClass =
    viewMode === "3d"
      ? "cursor-grab active:cursor-grabbing"
      : cursorStyle === "grabbing"
      ? "cursor-grabbing"
      : cursorStyle === "rotate"
      ? "cursor-crosshair"
      : cursorStyle === "grab"
      ? "cursor-grab"
      : "cursor-default";

  return (
    <div className="relative rounded-xl overflow-hidden border border-slate-800 bg-[#060a12] flex items-center justify-center min-h-[400px] sm:min-h-[500px]">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishInteraction}
        onPointerCancel={finishInteraction}
        onWheel={handleWheel}
        style={{ touchAction: "none" }}
        className={`w-full h-auto max-h-[540px] object-contain block select-none ${canvasCursorClass}`}
        role="img"
        aria-label="Mapa interativo da chapa com os modelos identificados pelo nome do paciente"
      />

      {/* Dica superior esquerda */}
      <div className="absolute top-3 left-3 bg-slate-950/85 backdrop-blur-md border border-slate-800/90 px-2.5 py-1 rounded-lg text-[10px] text-slate-300 pointer-events-none flex items-center gap-1.5">
        {viewMode === "2d" ? (
          <>
            <Move className="w-3 h-3 text-cyan-400" />
            <span>Arraste qualquer peça ou nome · Puxe a bolinha para girar 360° · Del apaga</span>
          </>
        ) : (
          <>
            <Compass className="w-3 h-3 text-cyan-400" />
            <span>Arraste para girar a câmera · Clique no nome para selecionar · Roda = zoom</span>
          </>
        )}
      </div>

      {/* Controles flutuantes de câmera no modo 3D */}
      {viewMode === "3d" && (
        <div className="absolute top-3 right-3 flex items-center gap-1.5 z-10">
          <div className="flex items-center gap-0.5 bg-slate-950/85 backdrop-blur-md border border-slate-800 p-1 rounded-lg shadow-lg text-[10px]">
            {[
              { id: "top" as const, label: "Topo" },
              { id: "iso" as const, label: "3D" },
              { id: "front" as const, label: "Frente" },
            ].map((pr) => (
              <button
                key={pr.id}
                type="button"
                onClick={() => apply3DPreset(pr.id)}
                className="px-2 py-1 rounded text-slate-300 hover:text-white hover:bg-slate-800 transition font-semibold"
              >
                {pr.label}
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-1 bg-slate-950/85 backdrop-blur-md border border-slate-800 p-1 rounded-lg shadow-lg">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3.5, +(z + 0.2).toFixed(2)))}
              title="Aproximar"
              className="p-1.5 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.45, +(z - 0.2).toFixed(2)))}
              title="Afastar"
              className="p-1.5 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => apply3DPreset("iso")}
              title="Resetar câmera"
              className="p-1.5 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition"
            >
              <Eye className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Barra flutuante da peça selecionada (funciona em 2D e 3D — com botão Remover da mesa!) */}
      {selectedPiece && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1.5 flex-wrap justify-center bg-slate-950/95 backdrop-blur-md border border-slate-700 px-3 py-1.5 rounded-2xl shadow-2xl text-[11px] max-w-[96%]">
          <span className="font-bold text-cyan-300 truncate max-w-[190px]">
            {fullLabelById.get(selectedPiece.id) || displayLabelById.get(selectedPiece.id) || selectedPiece.label}
          </span>
          <span className="text-slate-400 font-mono text-[10px]">
            x={selectedPiece.x} y={selectedPiece.y} · {selectedPiece.angle}°
          </span>
          {selectedConflict && (
            <span className="flex items-center gap-1 text-rose-300 font-bold text-[10px]">
              <AlertTriangle className="w-3 h-3" />
              {collisions.outOfBoundsIds.has(selectedPiece.id) ? "Fora da borda" : "Encostando"}
            </span>
          )}
          <div className="h-3.5 w-px bg-slate-700 mx-0.5" />
          <button
            type="button"
            onClick={() => onRotatePiece(selectedPiece.id, -15)}
            className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-mono text-[10px]"
            title="Girar -15°"
          >
            -15°
          </button>
          <button
            type="button"
            onClick={() => onRotatePiece(selectedPiece.id, -5)}
            className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-mono text-[10px] flex items-center gap-0.5"
            title="Girar -5° (tecla Q)"
          >
            <RotateCcw className="w-3 h-3" />
            5°
          </button>
          <button
            type="button"
            onClick={() => onRotatePiece(selectedPiece.id, 5)}
            className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-mono text-[10px] flex items-center gap-0.5"
            title="Girar +5° (tecla E)"
          >
            5°
            <RotateCw className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => onRotatePiece(selectedPiece.id, 15)}
            className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-mono text-[10px]"
            title="Girar +15°"
          >
            +15°
          </button>
          <button
            type="button"
            onClick={() => onRotatePiece(selectedPiece.id, 90)}
            className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 font-mono text-[10px] font-bold"
            title="Girar 90° (tecla R)"
          >
            90°
          </button>
          <button
            type="button"
            onClick={() => onToggleLock(selectedPiece.id)}
            className={`px-2 py-0.5 rounded text-[10px] font-bold flex items-center gap-1 transition ${
              selectedLocked
                ? "bg-amber-500/25 text-amber-300 border border-amber-500/40"
                : "bg-slate-800 hover:bg-slate-700 text-slate-200"
            }`}
            title={selectedLocked ? "Destravar posição (tecla L)" : "Travar posição na chapa (tecla L)"}
          >
            {selectedLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
            {selectedLocked ? "Travado" : "Travar"}
          </button>
          <button
            type="button"
            onClick={() => onRemovePiece(selectedPiece.id)}
            className="px-2 py-0.5 rounded bg-rose-600/90 hover:bg-rose-500 text-white text-[10px] font-bold flex items-center gap-1 transition shadow-sm"
            title="Apagar / tirar este modelo da mesa (tecla Delete)"
          >
            <Trash2 className="w-3 h-3" />
            Remover
          </button>
          <button
            type="button"
            onClick={() => onSelect(null)}
            className="p-1 text-slate-400 hover:text-white rounded"
            title="Fechar barra (Esc)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
