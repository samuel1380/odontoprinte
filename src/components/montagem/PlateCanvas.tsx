"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  computeRotatedBounds,
  rotPt,
  type PlacedItem,
} from "@/lib/plate-nesting";
import type { CollisionReport } from "@/lib/plate-nesting-engine";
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

export interface PlateCanvasProps {
  viewMode: "2d" | "3d";
  plateW: number;
  plateD: number;
  margin: number;
  placed: PlacedItem[];
  trianglesById: Map<string, Float32Array>;
  labelById: Map<string, string>;
  lockedIds: Set<string>;
  selectedId: string | null;
  collisions: CollisionReport;
  maxModelZ: number;
  onSelect: (id: string | null) => void;
  onMovePiece: (id: string, x: number, y: number) => void;
  onRotatePiece: (id: string, deltaDeg: number) => void;
  onToggleLock: (id: string) => void;
}

export function PlateCanvas({
  viewMode,
  plateW,
  plateD,
  margin,
  placed,
  trianglesById,
  labelById,
  lockedIds,
  selectedId,
  collisions,
  maxModelZ,
  onSelect,
  onMovePiece,
  onRotatePiece,
  onToggleLock,
}: PlateCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Estado da câmera 3D
  const [yaw, setYaw] = useState<number>(-0.48);
  const [pitch, setPitch] = useState<number>(0.62);
  const [zoom, setZoom] = useState<number>(1.05);
  const isOrbitingRef = useRef(false);
  const lastMouseRef = useRef({ x: 0, y: 0 });

  // Estado de arraste 2D
  const dragging2DRef = useRef<{
    id: string;
    startMmX: number;
    startMmY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  // Transformação de coordenadas do canvas 2D (memorizada para hit-testing preciso)
  const layout2DRef = useRef({
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    canvasW: 860,
    canvasH: 520,
  });

  // Atalhos de teclado quando uma peça está selecionada no modo 2D
  useEffect(() => {
    if (viewMode !== "2d" || !selectedId) return;
    const target = placed.find((p) => p.id === selectedId);
    if (!target) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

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
      } else if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        onToggleLock(selectedId);
      } else if (e.key === "Escape") {
        onSelect(null);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewMode, selectedId, placed, onMovePiece, onRotatePiece, onToggleLock, onSelect]);

  // Converte ponto do mouse (clientX/clientY) para milímetros na mesa 2D
  const clientToPlateMm = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const { scale, offsetX, offsetY, canvasW, canvasH } = layout2DRef.current;
    const cx = ((clientX - rect.left) / rect.width) * canvasW;
    const cy = ((clientY - rect.top) / rect.height) * canvasH;
    return {
      x: (cx - offsetX) / scale,
      y: (cy - offsetY) / scale,
    };
  };

  // Hit-test exato por pixel da silhueta (permite clicar dentro do vão em U e pegar a peça de dentro!)
  const hitTestPiece = (mmX: number, mmY: number): PlacedItem | null => {
    // 1. Checagem exata nos pixels da silhueta (ordem reversa para priorizar topo)
    for (let i = placed.length - 1; i >= 0; i--) {
      const p = placed[i];
      if (mmX < p.x || mmX > p.x + p.placedW || mmY < p.y || mmY > p.y + p.placedD) continue;
      if (p.pix && p.pix.cells.length > 0) {
        const gi = Math.floor((mmX - p.x) / p.pix.cell);
        const gj = Math.floor((mmY - p.y) / p.pix.cell);
        if (gi >= 0 && gi < p.pix.w && gj >= 0 && gj < p.pix.h) {
          // Tolera 1 célula vizinha para facilitar clique em bordas finas
          for (let dj = -1; dj <= 1; dj++) {
            for (let di = -1; di <= 1; di++) {
              const ni = gi + di;
              const nj = gj + dj;
              if (ni >= 0 && ni < p.pix.w && nj >= 0 && nj < p.pix.h && p.pix.cells[nj * p.pix.w + ni]) {
                return p;
              }
            }
          }
        }
      } else {
        return p;
      }
    }
    return null;
  };

  // Handlers de mouse (2D drag/select & 3D orbit)
  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (viewMode === "3d") {
      isOrbitingRef.current = true;
      lastMouseRef.current = { x: e.clientX, y: e.clientY };
      return;
    }
    const mm = clientToPlateMm(e.clientX, e.clientY);
    if (!mm) return;
    const hit = hitTestPiece(mm.x, mm.y);
    if (hit) {
      onSelect(hit.id);
      dragging2DRef.current = {
        id: hit.id,
        startMmX: mm.x,
        startMmY: mm.y,
        origX: hit.x,
        origY: hit.y,
      };
    } else {
      onSelect(null);
      dragging2DRef.current = null;
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (viewMode === "3d") {
      if (!isOrbitingRef.current) return;
      const dx = e.clientX - lastMouseRef.current.x;
      const dy = e.clientY - lastMouseRef.current.y;
      lastMouseRef.current = { x: e.clientX, y: e.clientY };
      setYaw((prev) => prev + dx * 0.008);
      setPitch((prev) => Math.max(0.05, Math.min(Math.PI / 2 - 0.02, prev + dy * 0.008)));
      return;
    }

    const mm = clientToPlateMm(e.clientX, e.clientY);
    if (!mm) return;

    if (dragging2DRef.current) {
      const d = dragging2DRef.current;
      const nx = Math.round((d.origX + (mm.x - d.startMmX)) * 2) / 2;
      const ny = Math.round((d.origY + (mm.y - d.startMmY)) * 2) / 2;
      onMovePiece(d.id, nx, ny);
      return;
    }

    const hit = hitTestPiece(mm.x, mm.y);
    setHoveredId(hit ? hit.id : null);
  };

  const handleMouseUp = () => {
    isOrbitingRef.current = false;
    dragging2DRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (viewMode === "3d") {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      setZoom((prev) => Math.max(0.45, Math.min(3.5, +(prev * factor).toFixed(2))));
      return;
    }
    // No modo 2D com peça selecionada + Shift/Alt, roda do mouse gira a peça suavemente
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

  // Renderização principal do Canvas (2D Interativo de alta precisão + 3D Real)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !(plateW > 0 && plateD > 0)) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;

    if (viewMode === "2d") {
      const logicalW = 860;
      const logicalH = 520;
      canvas.width = Math.round(logicalW * dpr);
      canvas.height = Math.round(logicalH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Fundo escuro estilo bancada CAD/fatiador
      ctx.fillStyle = "#060a12";
      ctx.fillRect(0, 0, logicalW, logicalH);

      const padX = 48;
      const padTop = 30;
      const padBot = 46;
      const availW = logicalW - padX * 2;
      const availH = logicalH - padTop - padBot;
      const scale = Math.min(availW / plateW, availH / plateD);
      const drawW = plateW * scale;
      const drawH = plateD * scale;
      const ox = (logicalW - drawW) / 2;
      const oy = padTop + (availH - drawH) / 2;

      layout2DRef.current = { scale, offsetX: ox, offsetY: oy, canvasW: logicalW, canvasH: logicalH };

      // Sombra suave sob a chapa metálica
      ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
      ctx.fillRect(ox + 4, oy + 6, drawW, drawH);

      // Base metálica da chapa de impressão
      ctx.fillStyle = "#111827";
      ctx.fillRect(ox, oy, drawW, drawH);

      // Grade milimétrica (10 mm fina + 50 mm acentuada)
      for (let gx = 10; gx < plateW; gx += 10) {
        const px = ox + gx * scale;
        ctx.strokeStyle = gx % 50 === 0 ? "rgba(148, 163, 184, 0.16)" : "rgba(148, 163, 184, 0.07)";
        ctx.lineWidth = gx % 50 === 0 ? 1 : 0.7;
        ctx.beginPath();
        ctx.moveTo(px, oy);
        ctx.lineTo(px, oy + drawH);
        ctx.stroke();
      }
      for (let gy = 10; gy < plateD; gy += 10) {
        const py = oy + gy * scale;
        ctx.strokeStyle = gy % 50 === 0 ? "rgba(148, 163, 184, 0.16)" : "rgba(148, 163, 184, 0.07)";
        ctx.lineWidth = gy % 50 === 0 ? 1 : 0.7;
        ctx.beginPath();
        ctx.moveTo(ox, py);
        ctx.lineTo(ox + drawW, py);
        ctx.stroke();
      }

      // Borda externa da chapa
      ctx.strokeStyle = "#475569";
      ctx.lineWidth = 2;
      ctx.strokeRect(ox, oy, drawW, drawH);

      // Área útil dentro da margem
      ctx.strokeStyle = "rgba(56, 189, 248, 0.42)";
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(
        ox + margin * scale,
        oy + margin * scale,
        (plateW - margin * 2) * scale,
        (plateD - margin * 2) * scale
      );
      ctx.setLineDash([]);

      // Etiqueta "FRENTE" na borda inferior da chapa (referência visual do fatiador)
      const frontW = Math.min(110, drawW * 0.34);
      const frontH = 20;
      const frontX = ox + (drawW - frontW) / 2;
      const frontY = oy + drawH + 1;
      ctx.fillStyle = "#1e293b";
      ctx.strokeStyle = "#334155";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(frontX, frontY);
      ctx.lineTo(frontX + frontW, frontY);
      ctx.lineTo(frontX + frontW - 10, frontY + frontH);
      ctx.lineTo(frontX + 10, frontY + frontH);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#94a3b8";
      ctx.font = "bold 10px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("FRENTE", frontX + frontW / 2, frontY + frontH / 2 + 0.5);

      // Cotas da chapa
      ctx.fillStyle = "#64748b";
      ctx.font = "600 10px monospace";
      ctx.textAlign = "center";
      ctx.fillText(`${plateW} mm`, ox + drawW / 2, oy - 12);
      ctx.save();
      ctx.translate(ox - 16, oy + drawH / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(`${plateD} mm`, 0, 0);
      ctx.restore();

      // Desenho das silhuetas exatas de cada modelo
      placed.forEach((p, idx) => {
        const isSelected = p.id === selectedId;
        const isHovered = p.id === hoveredId;
        const isColliding = collisions.collidingIds.has(p.id);
        const isOob = collisions.outOfBoundsIds.has(p.id);
        const isLocked = lockedIds.has(p.id);
        const hasError = isColliding || isOob;

        const baseColor = hasError ? "#fb7185" : PLATE_COLORS[idx % PLATE_COLORS.length];
        const [cr, cg, cb] = hexToRgb(baseColor);

        const pix = p.pix;
        let sumX = 0;
        let sumY = 0;
        let cnt = 0;

        if (pix && pix.cells.length > 0) {
          const stepPx = pix.cell * scale;
          const fillAlpha = isSelected ? 0.88 : isHovered ? 0.8 : 0.7;

          // Preenche interior + destaca borda nítida da silhueta
          ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${fillAlpha})`;
          for (let j = 0; j < pix.h; j++) {
            const row = j * pix.w;
            const py = oy + (p.y + j * pix.cell) * scale;
            // Agrupa spans horizontais contíguos para desenhar super rápido e sem linhas entre pixels!
            let i = 0;
            while (i < pix.w) {
              if (!pix.cells[row + i]) {
                i++;
                continue;
              }
              const start = i;
              while (i < pix.w && pix.cells[row + i]) {
                sumX += ox + (p.x + (i + 0.5) * pix.cell) * scale;
                sumY += py + stepPx * 0.5;
                cnt++;
                i++;
              }
              const px = ox + (p.x + start * pix.cell) * scale;
              ctx.fillRect(px, py, (i - start) * stepPx + 0.35, stepPx + 0.35);
            }
          }

          // Contorno externo nítido (destaca ainda mais quando selecionado ou em colisão)
          ctx.fillStyle = hasError
            ? "#fda4af"
            : isSelected
            ? "#ffffff"
            : `rgba(${Math.min(255, cr + 55)}, ${Math.min(255, cg + 55)}, ${Math.min(255, cb + 55)}, 0.95)`;
          const borderPx = Math.max(1.2, stepPx * 0.9);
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
              ctx.fillRect(
                ox + (p.x + i * pix.cell) * scale,
                oy + (p.y + j * pix.cell) * scale,
                borderPx,
                borderPx
              );
            }
          }
        } else {
          const rx = ox + p.x * scale;
          const ry = oy + p.y * scale;
          const rw = p.placedW * scale;
          const rh = p.placedD * scale;
          ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, 0.65)`;
          ctx.fillRect(rx, ry, rw, rh);
          ctx.strokeStyle = hasError ? "#fda4af" : isSelected ? "#ffffff" : baseColor;
          ctx.lineWidth = isSelected ? 2 : 1.2;
          ctx.strokeRect(rx, ry, rw, rh);
          sumX = rx + rw / 2;
          sumY = ry + rh / 2;
          cnt = 1;
        }

        // Caixa tracejada sutil na peça selecionada
        if (isSelected) {
          ctx.strokeStyle = hasError ? "#fb7185" : "rgba(255, 255, 255, 0.7)";
          ctx.lineWidth = 1.2;
          ctx.setLineDash([4, 3]);
          ctx.strokeRect(
            ox + p.x * scale - 2,
            oy + p.y * scale - 2,
            p.placedW * scale + 4,
            p.placedD * scale + 4
          );
          ctx.setLineDash([]);
        }

        // Etiqueta numerada centralizada sobre a massa real do modelo
        if (cnt > 0) {
          const bx = sumX / cnt;
          const by = sumY / cnt;
          ctx.fillStyle = hasError ? "#9f1239" : "#0b1220";
          ctx.beginPath();
          ctx.arc(bx, by, isSelected ? 12 : 10, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = hasError ? "#fda4af" : isSelected ? "#ffffff" : baseColor;
          ctx.lineWidth = isSelected ? 2.2 : 1.8;
          ctx.stroke();

          ctx.fillStyle = "#ffffff";
          ctx.font = `bold ${isSelected ? 11 : 10}px sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(String(idx + 1), bx, by + 0.5);

          if (isLocked) {
            // Pequeno indicador de cadeado ao lado do número
            ctx.fillStyle = "#fbbf24";
            ctx.beginPath();
            ctx.arc(bx + 10, by - 9, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = "#0f172a";
            ctx.font = "bold 7px sans-serif";
            ctx.fillText("L", bx + 10, by - 8.5);
          }
        }
      });
    } else {
      // --- PRÉVIA 3D REAL DA MESA (alinhada 1:1 com computeRotatedBounds!) ---
      const logicalW = 860;
      const logicalH = 520;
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

      // 1. Chapa metálica 3D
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

      // Grade milimétrica 3D (a cada 20 mm)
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

      // Margem útil tracejada 3D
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

      // Indicador FRENTE em 3D
      const frontPt = project(plateW / 2, plateD + 8, 0);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "bold 10px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("FRENTE", frontPt.x, frontPt.y);

      // 2. Renderiza os modelos 3D com alinhamento exato pelo limite rotacionado
      const lx = 0.42;
      const ly = 0.52;
      const lz = 0.74;

      placed.forEach((p, idx) => {
        const triangles = trianglesById.get(p.id);
        const hasError = collisions.collidingIds.has(p.id) || collisions.outOfBoundsIds.has(p.id);
        const isSelected = p.id === selectedId;
        const colorHex = hasError ? "#fb7185" : PLATE_COLORS[idx % PLATE_COLORS.length];
        const [cr, cg, cb] = hexToRgb(colorHex);

        if (triangles && triangles.length >= 9) {
          const bounds = computeRotatedBounds(triangles, p.angle);
          const tx = p.x - bounds.minX;
          const ty = p.y - bounds.minY;
          const drop = bounds.minZ;
          const triCount = Math.floor(triangles.length / 9);
          const step = Math.max(1, Math.floor(triCount / 5500));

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
            // Mescla tom de resina grafite/azulada com a cor identificadora da peça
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

          const badgeZ = Math.max(12, bounds.maxZ - bounds.minZ) + 4;
          const badgePt = project(p.x + p.placedW / 2, p.y + p.placedD / 2, badgeZ);
          ctx.fillStyle = hasError ? "#9f1239" : "#0b1220";
          ctx.beginPath();
          ctx.arc(badgePt.x, badgePt.y, 10, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = colorHex;
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.fillStyle = "#ffffff";
          ctx.font = "bold 10px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(String(idx + 1), badgePt.x, badgePt.y + 0.5);
        } else {
          // Fallback retangular em 3D para peças sem STL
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
      });
    }
  }, [
    viewMode,
    plateW,
    plateD,
    margin,
    placed,
    trianglesById,
    lockedIds,
    selectedId,
    hoveredId,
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

  return (
    <div className="relative rounded-xl overflow-hidden border border-slate-800 bg-[#060a12] flex items-center justify-center min-h-[380px] sm:min-h-[480px]">
      <canvas
        ref={canvasRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onWheel={handleWheel}
        className={`w-full h-auto max-h-[520px] object-contain block select-none ${
          viewMode === "3d"
            ? "cursor-grab active:cursor-grabbing"
            : hoveredId || dragging2DRef.current
            ? "cursor-move"
            : "cursor-default"
        }`}
        role="img"
        aria-label="Mapa interativo da chapa com os modelos encaixados em quebra-cabeça"
      />

      {/* Dica superior esquerda */}
      <div className="absolute top-3 left-3 bg-slate-950/85 backdrop-blur-md border border-slate-800/90 px-2.5 py-1 rounded-lg text-[10px] text-slate-300 pointer-events-none flex items-center gap-1.5">
        {viewMode === "2d" ? (
          <>
            <Move className="w-3 h-3 text-cyan-400" />
            <span>Clique para selecionar · Arraste para ajustar · Q/E giram 5° · Setas movem</span>
          </>
        ) : (
          <>
            <Compass className="w-3 h-3 text-cyan-400" />
            <span>Arraste para girar 360° · Roda do mouse para zoom</span>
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

      {/* Barra flutuante da peça selecionada no modo 2D */}
      {viewMode === "2d" && selectedPiece && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1.5 flex-wrap justify-center bg-slate-950/95 backdrop-blur-md border border-slate-700 px-3 py-1.5 rounded-full shadow-2xl text-[11px] max-w-[95%]">
          <span className="font-mono font-bold text-cyan-300 truncate max-w-[160px]">
            {labelById.get(selectedPiece.id) || selectedPiece.label}
          </span>
          <span className="text-slate-500 font-mono text-[10px]">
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
