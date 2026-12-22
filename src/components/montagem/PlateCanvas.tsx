"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { PlacedItem } from "@/lib/plate-nesting";
import {
  checkPlateCollisions,
  isPointInExclusionZone,
  shouldAutoFillStroke,
  type CollisionReport,
  type PlateExclusionZone,
} from "@/lib/plate-nesting-engine";

export type ExclusionDrawTool = "freehand" | "circle" | "eraser";
import { PlateWebGLView } from "./PlateWebGLView";
import {
  Lock,
  Unlock,
  RotateCcw,
  RotateCw,
  AlertTriangle,
  X,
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
  pixRef: PlacedItem["pix"];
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
  moveIdSet: Set<string>;
  origById: Map<string, { x: number; y: number }>;
  wasAlreadySelectedMulti: boolean;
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
  selectedIds: Set<string>;
  collisions: CollisionReport;
  maxModelZ: number;
  exclusionZones: PlateExclusionZone[];
  drawMode: boolean;
  drawTool: ExclusionDrawTool;
  drawBrushMm: number;
  onExclusionZonesChange: (zones: PlateExclusionZone[]) => void;
  onSelectIds: (ids: string[]) => void;
  onMovePieces: (moves: Array<{ id: string; x: number; y: number }>) => void;
  onRotatePiece: (id: string, deltaDeg: number) => void;
  onRotatePiecesZ: (
    updates: Array<{ id: string; centerX: number; centerY: number; angle: number }>
  ) => void;
  onTiltPieces3D: (ids: string[], axis: "x" | "y", angleDeg: number) => void;
  onToggleLockIds: (ids: string[]) => void;
  onRemovePieces: (ids: string[]) => void;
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
  selectedIds,
  collisions,
  maxModelZ,
  exclusionZones,
  drawMode,
  drawTool,
  drawBrushMm,
  onExclusionZonesChange,
  onSelectIds,
  onMovePieces,
  onRotatePiece,
  onRotatePiecesZ,
  onTiltPieces3D,
  onToggleLockIds,
  onRemovePieces,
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

  // Desenho ao vivo de zonas sem luz UV no modo 2D
  const liveDrawRef = useRef<{
    tool: ExclusionDrawTool;
    pointerId: number;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
    points: Array<[number, number]>;
  } | null>(null);
  const hoverDrawMmRef = useRef<{ x: number; y: number } | null>(null);
  const exclusionZonesRef = useRef(exclusionZones);
  exclusionZonesRef.current = exclusionZones;

  // Estado visual leve para cursor e HUD
  const [cursorStyle, setCursorStyle] = useState<"default" | "grab" | "grabbing" | "rotate">("default");
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  // Transformação de coordenadas do canvas 2D
  const layout2DRef = useRef({
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    canvasW: 900,
    canvasH: 540,
  });

  // Gira 1 ou vários modelos selecionados juntos no eixo Z (plano da chapa)
  const rotateSelectedZ = useCallback(
    (deltaDeg: number) => {
      const sel = placed.filter((p) => selectedIds.has(p.id));
      if (sel.length === 0) return;
      if (sel.length === 1) {
        onRotatePiece(sel[0].id, deltaDeg);
        return;
      }
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of sel) {
        if (p.x < minX) minX = p.x;
        if (p.x + p.placedW > maxX) maxX = p.x + p.placedW;
        if (p.y < minY) minY = p.y;
        if (p.y + p.placedD > maxY) maxY = p.y + p.placedD;
      }
      const gCx = (minX + maxX) / 2;
      const gCy = (minY + maxY) / 2;
      const rad = (deltaDeg * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      const updates = sel.map((p) => {
        const cx = p.x + p.placedW / 2;
        const cy = p.y + p.placedD / 2;
        const vx = cx - gCx;
        const vy = cy - gCy;
        return {
          id: p.id,
          centerX: gCx + vx * c + vy * s,
          centerY: gCy - vx * s + vy * c,
          angle: (((Math.round(p.angle + deltaDeg) % 360) + 360) % 360),
        };
      });
      onRotatePiecesZ(updates);
    },
    [placed, selectedIds, onRotatePiece, onRotatePiecesZ]
  );

  // Atalhos de teclado: Ctrl+A seleciona todos; com seleção ativa: mover, girar, travar, apagar
  useEffect(() => {
    if (placed.length === 0) return;
    const selList = placed.filter((p) => selectedIds.has(p.id));
    const selIds = selList.map((p) => p.id);

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        onSelectIds(placed.map((p) => p.id));
        return;
      }

      if (selList.length === 0) return;

      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        onRemovePieces(selIds);
        return;
      }
      if (e.key === "Escape") {
        onSelectIds([]);
        return;
      }
      if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        onToggleLockIds(selIds);
        return;
      }

      const stepMm = e.shiftKey ? 2.0 : 0.5;
      const rotStep = e.shiftKey ? 15 : 5;

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        onMovePieces(
          selList.map((t) => ({ id: t.id, x: Math.round((t.x - stepMm) * 10) / 10, y: t.y }))
        );
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        onMovePieces(
          selList.map((t) => ({ id: t.id, x: Math.round((t.x + stepMm) * 10) / 10, y: t.y }))
        );
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        const dy = viewMode === "3d" ? stepMm : -stepMm;
        onMovePieces(
          selList.map((t) => ({ id: t.id, x: t.x, y: Math.round((t.y + dy) * 10) / 10 }))
        );
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        const dy = viewMode === "3d" ? -stepMm : stepMm;
        onMovePieces(
          selList.map((t) => ({ id: t.id, x: t.x, y: Math.round((t.y + dy) * 10) / 10 }))
        );
      } else if (e.key === "q" || e.key === "Q" || e.key === "[") {
        e.preventDefault();
        rotateSelectedZ(-rotStep);
      } else if (e.key === "e" || e.key === "E" || e.key === "]") {
        e.preventDefault();
        rotateSelectedZ(rotStep);
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        rotateSelectedZ(90);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    selectedIds,
    placed,
    viewMode,
    onMovePieces,
    rotateSelectedZ,
    onToggleLockIds,
    onRemovePieces,
    onSelectIds,
  ]);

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
      if (existing && existing.key === key && existing.pixRef === p.pix) return existing;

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
        pixRef: p.pix,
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

    // Helper para desenhar áreas bloqueadas (pontos sem luz UV) na chapa 2D
    const paintExclusionLayer = (pass: "fill" | "outline") => {
      const draft = liveDrawRef.current;
      const allZones: Array<{ zone: PlateExclusionZone; isDraft: boolean }> =
        exclusionZones.map((z) => ({ zone: z, isDraft: false }));

      if (draft && draft.tool === "circle") {
        const r = Math.hypot(draft.curX - draft.startX, draft.curY - draft.startY);
        allZones.push({
          zone: {
            id: "__draft__",
            kind: "circle",
            cx: draft.startX,
            cy: draft.startY,
            r: Math.max(1.5, r),
          },
          isDraft: true,
        });
      } else if (draft && draft.tool === "freehand" && draft.points.length > 0) {
        allZones.push({
          zone: {
            id: "__draft__",
            kind: "stroke",
            points: draft.points,
            radius: drawBrushMm,
            filled: shouldAutoFillStroke(draft.points, drawBrushMm),
          },
          isDraft: true,
        });
      }

      if (allZones.length === 0 && !(drawMode && pass === "outline" && hoverDrawMmRef.current)) {
        return;
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, oy, drawW, drawH);
      ctx.clip();

      for (const { zone, isDraft } of allZones) {
        if (zone.kind === "circle") {
          const cx = ox + zone.cx * scale;
          const cy = oy + zone.cy * scale;
          const rPx = zone.r * scale;
          if (pass === "fill") {
            ctx.save();
            ctx.beginPath();
            ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
            ctx.fillStyle = isDraft ? "rgba(244, 63, 94, 0.34)" : "rgba(244, 63, 94, 0.26)";
            ctx.fill();
            // Listras diagonais sutis indicando área sem UV
            ctx.clip();
            ctx.strokeStyle = "rgba(251, 113, 133, 0.28)";
            ctx.lineWidth = 1.2;
            const step = 9;
            for (let d = -rPx * 2; d <= rPx * 2; d += step) {
              ctx.beginPath();
              ctx.moveTo(cx + d - rPx, cy - rPx);
              ctx.lineTo(cx + d + rPx, cy + rPx);
              ctx.stroke();
            }
            ctx.restore();
          } else {
            ctx.save();
            ctx.beginPath();
            ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
            ctx.strokeStyle = isDraft ? "#fda4af" : "rgba(251, 113, 133, 0.92)";
            ctx.lineWidth = isDraft ? 2.2 : 1.8;
            ctx.setLineDash([5, 4]);
            ctx.stroke();
            ctx.setLineDash([]);
            if (rPx >= 18) {
              ctx.fillStyle = "rgba(255, 228, 230, 0.92)";
              ctx.font = "bold 9px ui-sans-serif, system-ui, sans-serif";
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.fillText(
                isDraft ? `Ø ${(zone.r * 2).toFixed(0)} mm` : "SEM UV",
                cx,
                cy
              );
            }
            ctx.restore();
          }
        } else if (zone.points.length > 0) {
          const pts = zone.points;
          const radPx = Math.max(2, zone.radius * scale);
          if (pass === "fill") {
            ctx.save();
            if (zone.filled && pts.length >= 3) {
              ctx.beginPath();
              ctx.moveTo(ox + pts[0][0] * scale, oy + pts[0][1] * scale);
              for (let i = 1; i < pts.length; i++) {
                ctx.lineTo(ox + pts[i][0] * scale, oy + pts[i][1] * scale);
              }
              ctx.closePath();
              ctx.fillStyle = isDraft ? "rgba(244, 63, 94, 0.34)" : "rgba(244, 63, 94, 0.26)";
              ctx.fill();
            }
            ctx.beginPath();
            ctx.moveTo(ox + pts[0][0] * scale, oy + pts[0][1] * scale);
            for (let i = 1; i < pts.length; i++) {
              ctx.lineTo(ox + pts[i][0] * scale, oy + pts[i][1] * scale);
            }
            if (zone.filled && pts.length >= 3) ctx.closePath();
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.lineWidth = radPx * 2;
            ctx.strokeStyle = isDraft ? "rgba(244, 63, 94, 0.36)" : "rgba(244, 63, 94, 0.30)";
            ctx.stroke();
            ctx.restore();
          } else {
            ctx.save();
            ctx.beginPath();
            ctx.moveTo(ox + pts[0][0] * scale, oy + pts[0][1] * scale);
            for (let i = 1; i < pts.length; i++) {
              ctx.lineTo(ox + pts[i][0] * scale, oy + pts[i][1] * scale);
            }
            if (zone.filled && pts.length >= 3) ctx.closePath();
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.strokeStyle = isDraft ? "#fda4af" : "rgba(251, 113, 133, 0.92)";
            ctx.lineWidth = isDraft ? 2.2 : 1.6;
            ctx.setLineDash([5, 4]);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
          }
        }
      }

      // Prévia do cursor do pincel ou borracha no modo Desenhar
      if (pass === "outline" && drawMode && hoverDrawMmRef.current && !draft) {
        const hp = hoverDrawMmRef.current;
        const hx = ox + hp.x * scale;
        const hy = oy + hp.y * scale;
        const rPx =
          drawTool === "eraser"
            ? Math.max(6, drawBrushMm * 0.85 * scale)
            : drawTool === "circle"
            ? Math.max(5, drawBrushMm * scale)
            : Math.max(4, drawBrushMm * scale);
        ctx.save();
        ctx.beginPath();
        ctx.arc(hx, hy, rPx, 0, Math.PI * 2);
        ctx.strokeStyle = drawTool === "eraser" ? "#fbbf24" : "rgba(253, 164, 175, 0.9)";
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.restore();
      }

      ctx.restore();
    };

    paintExclusionLayer("fill");

    // 2. Desenha sprites pré-renderizados (peças selecionadas/arrastadas desenhadas por último no topo!)
    const live = liveRef.current;
    const effCol = liveCollisionRef.current || collisions;
    const singleSelectedId = selectedIds.size === 1 ? Array.from(selectedIds)[0] : null;
    const renderOrder = placed
      .map((p, idx) => ({ p, idx }))
      .sort((a, b) => {
        const aTop = selectedIds.has(a.p.id) || live?.moveIdSet.has(a.p.id) ? 1 : 0;
        const bTop = selectedIds.has(b.p.id) || live?.moveIdSet.has(b.p.id) ? 1 : 0;
        return aTop - bTop || a.idx - b.idx;
      });

    const newBadgeBoxes: BadgeHitBox[] = [];
    rotateHandleRef.current = null;
    const padPx = 4;

    for (const { p, idx } of renderOrder) {
      const isSelected = selectedIds.has(p.id);
      const isHovered = p.id === hoveredId;
      const isColliding = effCol.collidingIds.has(p.id);
      const isOob = effCol.outOfBoundsIds.has(p.id);
      const isExcluded = effCol.excludedIds.has(p.id);
      const isLocked = lockedIds.has(p.id);
      const hasError = isColliding || isOob || isExcluded;
      const isLivePiece = Boolean(
        live && (live.mode === "move" ? live.moveIdSet.has(p.id) : live.id === p.id)
      );
      const isLivePrimary = Boolean(live && live.id === p.id);

      const curX = isLivePiece && live?.mode === "move" ? p.x + live.dxMm : p.x;
      const curY = isLivePiece && live?.mode === "move" ? p.y + live.dyMm : p.y;
      const liveDeltaRad =
        isLivePrimary && live?.mode === "rotate" ? (live.deltaAngleDeg * Math.PI) / 180 : 0;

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
        if (isLivePrimary && live?.mode === "move") {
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

        // Alça circular de rotação 360° (quando 1 peça está selecionada)
        if (singleSelectedId === p.id) {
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
        }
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
      if (isLivePrimary && live) {
        const hudText =
          live.mode === "rotate"
            ? `${(((Math.round(live.origAngleDeg + live.deltaAngleDeg) % 360) + 360) % 360)}°`
            : live.moveIdSet.size > 1
            ? `${live.moveIdSet.size} peças · Δ ${(Math.round(live.dxMm * 10) / 10).toFixed(1)}, ${(Math.round(live.dyMm * 10) / 10).toFixed(1)} mm`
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

    paintExclusionLayer("outline");
    badgeBoxesRef.current = newBadgeBoxes;
  }, [
    plateW,
    plateD,
    margin,
    placed,
    displayLabelById,
    lockedIds,
    selectedIds,
    hoveredId,
    collisions,
    exclusionZones,
    drawMode,
    drawTool,
    drawBrushMm,
    getOrBuildSprite,
  ]);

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
    const hitOrder = [...placed].sort(
      (a, b) => (selectedIds.has(a.id) ? 1 : 0) - (selectedIds.has(b.id) ? 1 : 0)
    );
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
    if (selectedIds.size > 0) {
      for (let i = placed.length - 1; i >= 0; i--) {
        const sel = placed[i];
        if (!selectedIds.has(sel.id)) continue;
        if (
          mmX >= sel.x &&
          mmX <= sel.x + sel.placedW &&
          mmY >= sel.y &&
          mmY <= sel.y + sel.placedD
        ) {
          return { kind: "piece", id: sel.id };
        }
      }
    }

    return null;
  };

  // Pointer Events unificados para o editor 2D (mouse, trackpad e touch com Pointer Capture!)
  const eraseZonesAtMm = useCallback(
    (mmX: number, mmY: number) => {
      const tol = Math.max(4, drawBrushMm * 0.65);
      const cur = exclusionZonesRef.current;
      const filtered = cur.filter((z) => !isPointInExclusionZone(mmX, mmY, z, tol));
      if (filtered.length !== cur.length) {
        onExclusionZonesChange(filtered);
      }
    },
    [drawBrushMm, onExclusionZonesChange]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const pt = clientTo2D(e.clientX, e.clientY);
    if (!pt) return;

    // Modo Desenhar área sem luz UV (prioridade total sobre mover/selecionar modelos!)
    if (drawMode && e.button === 0) {
      const cx = Math.max(0, Math.min(plateW, Math.round(pt.mmX * 10) / 10));
      const cy = Math.max(0, Math.min(plateD, Math.round(pt.mmY * 10) / 10));
      canvas.setPointerCapture(e.pointerId);
      if (drawTool === "eraser") {
        liveDrawRef.current = {
          tool: "eraser",
          pointerId: e.pointerId,
          startX: cx,
          startY: cy,
          curX: cx,
          curY: cy,
          points: [],
        };
        eraseZonesAtMm(cx, cy);
      } else {
        liveDrawRef.current = {
          tool: drawTool,
          pointerId: e.pointerId,
          startX: cx,
          startY: cy,
          curX: cx,
          curY: cy,
          points: [[cx, cy]],
        };
      }
      schedule2DRedraw();
      return;
    }

    const hit = hitTest2D(pt.lx, pt.ly, pt.mmX, pt.mmY);

    if (!hit) {
      onSelectIds([]);
      liveRef.current = null;
      liveCollisionRef.current = null;
      setCursorStyle("default");
      return;
    }

    const piece = placed.find((p) => p.id === hit.id);
    if (!piece) return;

    if (hit.kind === "rotate") {
      onSelectIds([piece.id]);
      canvas.setPointerCapture(e.pointerId);
      const centerMmX = piece.x + piece.placedW / 2;
      const centerMmY = piece.y + piece.placedD / 2;
      const startPointerAngleRad = Math.atan2(pt.mmY - centerMmY, pt.mmX - centerMmX);
      liveRef.current = {
        mode: "rotate",
        id: piece.id,
        moveIdSet: new Set([piece.id]),
        origById: new Map([[piece.id, { x: piece.x, y: piece.y }]]),
        wasAlreadySelectedMulti: false,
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
      if (e.shiftKey) {
        const next = new Set(selectedIds);
        if (next.has(piece.id)) {
          next.delete(piece.id);
          onSelectIds(Array.from(next));
          return;
        }
        next.add(piece.id);
        onSelectIds(Array.from(next));
        return;
      }

      const alreadyInMulti = selectedIds.has(piece.id) && selectedIds.size > 1;
      const activeIds = alreadyInMulti ? Array.from(selectedIds) : [piece.id];
      if (!alreadyInMulti) {
        onSelectIds([piece.id]);
      }

      const origById = new Map<string, { x: number; y: number }>();
      for (const id of activeIds) {
        const p = placed.find((it) => it.id === id);
        if (p) origById.set(id, { x: p.x, y: p.y });
      }

      canvas.setPointerCapture(e.pointerId);
      liveRef.current = {
        mode: "move",
        id: piece.id,
        moveIdSet: new Set(origById.keys()),
        origById,
        wasAlreadySelectedMulti: alreadyInMulti,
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
    const pt = clientTo2D(e.clientX, e.clientY);
    if (!pt) return;

    if (drawMode) {
      const cx = Math.max(0, Math.min(plateW, Math.round(pt.mmX * 10) / 10));
      const cy = Math.max(0, Math.min(plateD, Math.round(pt.mmY * 10) / 10));
      hoverDrawMmRef.current = { x: cx, y: cy };
      const draft = liveDrawRef.current;
      if (draft) {
        draft.curX = cx;
        draft.curY = cy;
        if (draft.tool === "eraser") {
          eraseZonesAtMm(cx, cy);
        } else if (draft.tool === "freehand") {
          const last = draft.points[draft.points.length - 1];
          if (!last || Math.hypot(cx - last[0], cy - last[1]) >= 1.5) {
            draft.points.push([cx, cy]);
          }
        }
      }
      schedule2DRedraw();
      return;
    }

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
          const previewPlaced = placed.map((p) => {
            const o = live.origById.get(p.id);
            return o ? { ...p, x: o.x + live.dxMm, y: o.y + live.dyMm } : p;
          });
          liveCollisionRef.current = checkPlateCollisions(
            previewPlaced,
            plateW,
            plateD,
            gap,
            margin,
            exclusionZonesRef.current
          );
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
    const draft = liveDrawRef.current;
    if (draft) {
      liveDrawRef.current = null;
      try {
        canvas?.releasePointerCapture(e.pointerId);
      } catch {
        //
      }
      if (draft.tool === "circle") {
        const dragR = Math.hypot(draft.curX - draft.startX, draft.curY - draft.startY);
        const finalR = Math.round((dragR >= 2.0 ? dragR : drawBrushMm) * 10) / 10;
        const nextZone: PlateExclusionZone = {
          id: crypto.randomUUID(),
          kind: "circle",
          cx: draft.startX,
          cy: draft.startY,
          r: finalR,
        };
        onExclusionZonesChange([...exclusionZonesRef.current, nextZone]);
      } else if (draft.tool === "freehand" && draft.points.length > 0) {
        const filled = shouldAutoFillStroke(draft.points, drawBrushMm);
        const nextZone: PlateExclusionZone = {
          id: crypto.randomUUID(),
          kind: "stroke",
          points: draft.points,
          radius: drawBrushMm,
          filled,
        };
        onExclusionZonesChange([...exclusionZonesRef.current, nextZone]);
      }
      schedule2DRedraw();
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
        const moves: Array<{ id: string; x: number; y: number }> = [];
        live.origById.forEach((orig, id) => {
          moves.push({
            id,
            x: Math.round((orig.x + live.dxMm) * 10) / 10,
            y: Math.round((orig.y + live.dyMm) * 10) / 10,
          });
        });
        onMovePieces(moves);
      } else if (live.wasAlreadySelectedMulti) {
        onSelectIds([live.id]);
      } else {
        schedule2DRedraw();
      }
    } else if (live.mode === "rotate") {
      if (Math.abs(live.deltaAngleDeg) >= 1) {
        const finalAngle = (((Math.round(live.origAngleDeg + live.deltaAngleDeg) % 360) + 360) % 360);
        onRotatePiecesZ([
          {
            id: live.id,
            centerX: live.centerMmX,
            centerY: live.centerMmY,
            angle: finalAngle,
          },
        ]);
      } else {
        schedule2DRedraw();
      }
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (selectedIds.size > 0 && (e.shiftKey || e.altKey)) {
      e.preventDefault();
      rotateSelectedZ(e.deltaY < 0 ? 5 : -5);
    }
  };

  // Dispara renderização 2D sempre que props mudam (o modo 3D usa WebGL dedicado em PlateWebGLView!)
  useEffect(() => {
    if (viewMode === "2d") {
      draw2DFrame();
    }
  }, [viewMode, draw2DFrame]);

  const selectedList = placed.filter((p) => selectedIds.has(p.id));
  const selectedIdArray = selectedList.map((p) => p.id);
  const allSelectedLocked =
    selectedList.length > 0 && selectedList.every((p) => lockedIds.has(p.id));
  const hasSelectedConflict = selectedList.some(
    (p) =>
      collisions.collidingIds.has(p.id) ||
      collisions.outOfBoundsIds.has(p.id) ||
      collisions.excludedIds.has(p.id)
  );
  const hasSelectedOob = selectedList.some((p) => collisions.outOfBoundsIds.has(p.id));
  const hasSelectedExcluded = selectedList.some((p) => collisions.excludedIds.has(p.id));
  const canTiltSelected = selectedList.some((p) => trianglesById.has(p.id));
  const selectedTitle =
    selectedList.length === 1
      ? fullLabelById.get(selectedList[0].id) ||
        displayLabelById.get(selectedList[0].id) ||
        selectedList[0].label
      : `${selectedList.length} selecionados`;

  const canvasCursorClass = drawMode
    ? "cursor-crosshair"
    : cursorStyle === "grabbing"
    ? "cursor-grabbing"
    : cursorStyle === "rotate"
    ? "cursor-crosshair"
    : cursorStyle === "grab"
    ? "cursor-grab"
    : "cursor-default";

  return (
    <div className="relative rounded-xl overflow-hidden border border-slate-800 bg-[#060a12] flex items-center justify-center min-h-[400px] sm:min-h-[500px]">
      {viewMode === "3d" ? (
        <PlateWebGLView
          plateW={plateW}
          plateD={plateD}
          gap={gap}
          margin={margin}
          placed={placed}
          trianglesById={trianglesById}
          displayLabelById={displayLabelById}
          lockedIds={lockedIds}
          selectedIds={selectedIds}
          collisions={collisions}
          maxModelZ={maxModelZ}
          exclusionZones={exclusionZones}
          drawMode={drawMode}
          drawTool={drawTool}
          drawBrushMm={drawBrushMm}
          onExclusionZonesChange={onExclusionZonesChange}
          onSelectIds={onSelectIds}
          onMovePieces={onMovePieces}
          onRotatePiece={onRotatePiece}
          onRotatePiecesZ={onRotatePiecesZ}
          onTiltPieces3D={onTiltPieces3D}
        />
      ) : (
        <>
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishInteraction}
            onPointerCancel={finishInteraction}
            onPointerLeave={() => {
              hoverDrawMmRef.current = null;
              if (drawMode) schedule2DRedraw();
            }}
            onWheel={handleWheel}
            style={{ touchAction: "none" }}
            className={`w-full h-auto max-h-[540px] object-contain block select-none ${canvasCursorClass}`}
            role="img"
            aria-label="Mapa interativo da chapa"
          />
        </>
      )}

      {/* Barra flutuante da seleção (1 ou vários modelos) */}
      {selectedList.length > 0 && !drawMode && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1.5 flex-wrap justify-center bg-slate-950/95 backdrop-blur-md border border-slate-700 px-3 py-1.5 rounded-2xl shadow-2xl text-[11px] max-w-[96%]">
          <span
            className="font-bold text-cyan-300 truncate max-w-[160px]"
            title={selectedTitle}
          >
            {selectedList.length === 1
              ? displayLabelById.get(selectedList[0].id) || selectedList[0].label
              : `${selectedList.length} selecionados`}
          </span>
          {hasSelectedConflict && (
            <span className="flex items-center gap-1 text-rose-300 font-bold text-[10px]">
              <AlertTriangle className="w-3 h-3" />
              {hasSelectedExcluded ? "Sem UV" : hasSelectedOob ? "Borda" : "Colisão"}
            </span>
          )}
          <div className="h-3.5 w-px bg-slate-700 mx-0.5" />
          <button
            type="button"
            onClick={() => rotateSelectedZ(-15)}
            className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-mono text-[10px] flex items-center gap-0.5"
            title="Girar -15° na chapa (Z)"
          >
            <RotateCcw className="w-3 h-3" />
            15°
          </button>
          <button
            type="button"
            onClick={() => rotateSelectedZ(15)}
            className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-mono text-[10px] flex items-center gap-0.5"
            title="Girar +15° na chapa (Z)"
          >
            15°
            <RotateCw className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => rotateSelectedZ(90)}
            className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 font-mono text-[10px] font-bold"
            title="Girar 90° na chapa (Z)"
          >
            90°
          </button>
          {canTiltSelected && (
            <>
              <div className="h-3.5 w-px bg-slate-700 mx-0.5" />
              <button
                type="button"
                onClick={() => onTiltPieces3D(selectedIdArray, "x", 90)}
                className="px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/35 border border-rose-500/40 text-rose-200 font-mono text-[10px] font-bold"
                title="Deitar de lado 90° (vertical X)"
              >
                90°↕
              </button>
              <button
                type="button"
                onClick={() => onTiltPieces3D(selectedIdArray, "x", 180)}
                className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-500/40 text-emerald-200 font-mono text-[10px] font-bold"
                title="Virar de cabeça para baixo 180°"
              >
                180°↕
              </button>
            </>
          )}
          <div className="h-3.5 w-px bg-slate-700 mx-0.5" />
          <button
            type="button"
            onClick={() => onToggleLockIds(selectedIdArray)}
            className={`px-2 py-0.5 rounded text-[10px] font-bold flex items-center gap-1 transition ${
              allSelectedLocked
                ? "bg-amber-500/25 text-amber-300 border border-amber-500/40"
                : "bg-slate-800 hover:bg-slate-700 text-slate-200"
            }`}
            title={allSelectedLocked ? "Destravar" : "Travar"}
          >
            {allSelectedLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
          </button>
          <button
            type="button"
            onClick={() => onRemovePieces(selectedIdArray)}
            className="px-2 py-0.5 rounded bg-rose-600/90 hover:bg-rose-500 text-white text-[10px] font-bold flex items-center gap-1 transition"
            title="Remover da mesa (Del)"
          >
            <Trash2 className="w-3 h-3" />
            Remover
          </button>
          <button
            type="button"
            onClick={() => onSelectIds([])}
            className="p-1 text-slate-400 hover:text-white rounded"
            title="Limpar seleção (Esc)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
