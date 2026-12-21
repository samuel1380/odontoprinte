"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/layout/shell";
import { PlateCanvas, PLATE_COLORS } from "@/components/montagem/PlateCanvas";
import { OdontoPrintService } from "@/services/odontoprint-service";
import type { PrinterWithStatus } from "@/types/domain";
import {
  parseStlDimensions,
  parseStlTriangles,
  rasterizeTriangles,
  buildPositionedStl,
  flipModel180,
  alignTroquelBaseToBed,
  computePositionsDimensions,
  detectPlate,
  fmtMm,
  type ModelSize,
  type ModelGrid,
  type PlacedItem,
} from "@/lib/plate-nesting";
import {
  buildMultiObject3mf,
  buildSeparateStlsZip,
} from "@/lib/plate-export";
import {
  JIGSAW_PRESETS,
  buildRotatedPlacedPixels,
  checkPlateCollisions,
  type JigsawAngleMode,
  type JigsawEffort,
  type JigsawItem,
  type JigsawResult,
  type LockedPlacement,
  type MultiPlateResult,
} from "@/lib/plate-nesting-engine";
import { runNestingInWorker, type NestingRunHandle } from "@/lib/nesting-worker-client";
import { savePendingMesh } from "@/lib/mesh-storage";
import {
  parseFileName,
  getWorkTypeBadgeInfo,
  buildPlateDisplayLabels,
} from "@/lib/parse-filename";
import { estimatePrintTime } from "@/lib/print-time";
import { generateQRCodeSvg } from "@/lib/qrcode";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog } from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  LayoutGrid,
  Upload,
  Copy,
  Check,
  Ruler,
  AlertTriangle,
  Printer,
  Download,
  Trash2,
  Anchor,
  RotateCw,
  Clock,
  Send,
  FileText,
  Sparkles,
  Layers,
  Compass,
  Lock,
  Unlock,
  RefreshCw,
  AlignCenter,
  Zap,
  ShieldAlert,
  CheckCircle2,
  Puzzle,
  Package,
  Boxes,
} from "lucide-react";

interface UploadModel {
  id: string;
  file: File;
  name: string;
  patient: string;
  clinic?: string | null;
  orderCode?: string | null;
  teeth?: string | null;
  arch?: "SUP" | "INF" | null;
  workType?: string | null;
  version?: string | null;
  size: ModelSize | null;
  error?: string;
  parsing: boolean;
  manualW: string;
  manualD: string;
}

const QUICK_PLATES = [
  { label: "Halot Sky 2022", w: 198, d: 123, h: 200 },
  { label: "Photon Mono 4", w: 153.4, d: 87, h: 165 },
  { label: "Photon Mono 4K", w: 132, d: 80, h: 165 },
  { label: "Halot Mage", w: 228, d: 128, h: 230 },
];

export default function MontagemPage() {
  const router = useRouter();
  const [printers, setPrinters] = useState<PrinterWithStatus[]>([]);
  const [loadingPrinters, setLoadingPrinters] = useState(true);
  const [printerId, setPrinterId] = useState("");
  const [plateW, setPlateW] = useState("");
  const [plateD, setPlateD] = useState("");
  const [plateH, setPlateH] = useState("");
  const [savingPlate, setSavingPlate] = useState(false);

  // Perfil de encaixe padrão: Quebra-Cabeça (Máximo rente à mesa — 1,5 mm folga · 1,0 mm borda · 360° livre)
  const [gap, setGap] = useState<number>(JIGSAW_PRESETS[0].gap);
  const [margin, setMargin] = useState<number>(JIGSAW_PRESETS[0].margin);
  const [angleMode, setAngleMode] = useState<JigsawAngleMode>("free");

  // Modelos importados e geometria 3D em memória local
  const [models, setModels] = useState<UploadModel[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const trianglesById = useRef(new Map<string, Float32Array>());
  const gridsById = useRef(new Map<string, ModelGrid>());

  // Estado do motor de montagem multi-mesa (Web Worker)
  const [multiResult, setMultiResult] = useState<MultiPlateResult | null>(null);
  const [activePlateIdx, setActivePlateIdx] = useState(0);
  const [packing, setPacking] = useState(false);
  const [packProgress, setPackProgress] = useState(0);
  const [packStage, setPackStage] = useState("");
  const [repackNonce, setRepackNonce] = useState(0);
  const activeJobRef = useRef<NestingRunHandle | null>(null);
  const skipNextAutoPackRef = useRef(false);

  // Estado de edição interativa (peça selecionada, peças travadas, ajustes manuais)
  const [viewMode, setViewMode] = useState<"2d" | "3d">("2d");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [lockedById, setLockedById] = useState<Record<string, LockedPlacement>>({});

  // Ações de exportação e fila
  const [copied, setCopied] = useState(false);
  const [building, setBuilding] = useState(false);
  const [buildingMode, setBuildingMode] = useState<"3mf" | "zip" | "stl" | "supports" | null>(null);
  const [sendingToQueue, setSendingToQueue] = useState(false);
  const [worksheetOpen, setWorksheetOpen] = useState(false);

  // Carrega impressoras cadastradas no Supabase
  useEffect(() => {
    OdontoPrintService.getPrinters()
      .then((list) => {
        setPrinters(list);
        if (list.length > 0) setPrinterId(list[0].id);
      })
      .catch(() => toast.error("Erro ao carregar impressoras."))
      .finally(() => setLoadingPrinters(false));
  }, []);

  const printer = printers.find((p) => p.id === printerId);
  const detected = printer ? detectPlate(printer.brand, printer.model) : null;

  const effW = Number(plateW) > 0 ? Number(plateW) : printer?.plate_width_mm || detected?.w || 198;
  const effD = Number(plateD) > 0 ? Number(plateD) : printer?.plate_depth_mm || detected?.d || 123;
  const effH = Number(plateH) > 0 ? Number(plateH) : printer?.plate_height_mm || detected?.h || 200;

  useEffect(() => {
    setPlateW(printer?.plate_width_mm ? String(printer.plate_width_mm) : "");
    setPlateD(printer?.plate_depth_mm ? String(printer.plate_depth_mm) : "");
    setPlateH(printer?.plate_height_mm ? String(printer.plate_height_mm) : "");
  }, [printerId, printer?.plate_width_mm, printer?.plate_depth_mm, printer?.plate_height_mm]);

  // Importação unificada (usada tanto no clique quanto no arrastar-e-soltar)
  const addFiles = useCallback((list: FileList | File[] | null) => {
    if (!list || list.length === 0) return;
    const arr = Array.from(list);
    const valid = arr.filter((f) => /\.(stl|obj|3mf|ply)$/i.test(f.name));
    if (valid.length < arr.length) {
      toast.warning("Somente arquivos 3D (.stl, .obj, .3mf, .ply).");
    }
    if (valid.length === 0) return;

    setModels((prev) => {
      const names = new Set(prev.map((m) => m.name.toLowerCase()));
      const fresh = valid
        .filter((f) => !names.has(f.name.toLowerCase()))
        .map((f) => {
          let patient = f.name.replace(/\.[^/.]+$/, "");
          let clinic: string | null = null;
          let orderCode: string | null = null;
          let teeth: string | null = null;
          let arch: "SUP" | "INF" | null = null;
          let workType: string | null = null;
          let version: string | null = null;
          try {
            const parsed = parseFileName(f.name, []);
            patient = parsed.patient || patient;
            clinic = parsed.clinic || null;
            orderCode = parsed.orderCode || null;
            teeth = parsed.teeth || null;
            arch = parsed.arch || null;
            workType = parsed.workType;
            version = parsed.version || null;
          } catch {
            // mantém nome do arquivo
          }
          return {
            id: crypto.randomUUID(),
            file: f,
            name: f.name,
            patient: patient.toUpperCase(),
            clinic,
            orderCode,
            teeth,
            arch,
            workType,
            version,
            size: null,
            parsing: true,
            manualW: "",
            manualD: "",
          } as UploadModel;
        });

      // Alerta apenas quando há versão revisada ou duplicidade da MESMA arcada/dente
      // (não dispara falso alarme para pares normais Superior + Inferior do mesmo paciente!)
      for (const freshModel of fresh) {
        const existing = prev.find((p) => p.patient === freshModel.patient);
        if (existing) {
          if (freshModel.version) {
            toast.warning(
              `Versão atualizada detectada para ${freshModel.patient} (${freshModel.version}).`,
              { duration: 6000 }
            );
          } else if (
            (!freshModel.teeth && !freshModel.arch) ||
            (freshModel.teeth && existing.teeth === freshModel.teeth)
          ) {
            toast.warning(
              `Atenção: ${freshModel.patient} já possui um modelo semelhante nesta montagem.`,
              { duration: 5000 }
            );
          }
        }
      }

      return [...prev, ...fresh];
    });
  }, []);

  // Lê geometria STL em segundo plano com rasterização submilimétrica (0,5 mm)
  const modelIdsKey = models.map((m) => m.id).join(",");
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const m of models) {
        if (m.size || m.error || !m.parsing) continue;
        try {
          const tris = /\.stl$/i.test(m.file.name)
            ? await parseStlTriangles(m.file)
            : null;
          const size = tris
            ? computePositionsDimensions(tris.positions)
            : await parseStlDimensions(m.file);
          if (cancelled) return;
          if (tris) {
            let positions = tris.positions;
            let currentSize = size;
            // Assenta a base reta no plano Z=0 (rente à mesa)
            const aligned = alignTroquelBaseToBed(positions);
            if (aligned !== positions) {
              positions = aligned;
              currentSize = computePositionsDimensions(positions);
            }
            trianglesById.current.set(m.id, positions);
            try {
              gridsById.current.set(m.id, rasterizeTriangles(positions, 0.5));
            } catch {
              // fallback: retângulo cheio
            }
            setModels((prev) =>
              prev.map((p) => (p.id === m.id ? { ...p, size: currentSize, parsing: false } : p))
            );
          } else {
            setModels((prev) =>
              prev.map((p) => (p.id === m.id ? { ...p, size, parsing: false } : p))
            );
          }
        } catch (err: unknown) {
          if (cancelled) return;
          const msg = err instanceof Error ? err.message : "Falha ao ler arquivo";
          setModels((prev) =>
            prev.map((p) => (p.id === m.id ? { ...p, parsing: false, error: msg } : p))
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelIdsKey]);

  const sized = useCallback((m: UploadModel): { w: number; d: number; z: number } | null => {
    if (m.size) return { w: m.size.x, d: m.size.y, z: m.size.z };
    const w = Number(m.manualW);
    const d = Number(m.manualD);
    if (w > 0 && d > 0) return { w, d, z: 0 };
    return null;
  }, []);

  // Constrói lista de JigsawItems prontos para o motor
  const buildJigsawItems = useCallback((): JigsawItem[] => {
    const out: JigsawItem[] = [];
    for (const m of models) {
      const s = sized(m);
      if (!s) continue;
      out.push({
        id: m.id,
        label: m.patient,
        w: s.w,
        d: s.d,
        grid: gridsById.current.get(m.id) || null,
        locked: lockedById[m.id] || null,
      });
    }
    return out;
  }, [models, sized, lockedById]);

  // Executa o motor de quebra-cabeça no Web Worker (sem travar a UI)
  const executePacking = useCallback(
    (effort: JigsawEffort, notify = false) => {
      activeJobRef.current?.cancel();
      if (!(effW > 0 && effD > 0)) {
        setMultiResult(null);
        setPacking(false);
        return;
      }
      const items = buildJigsawItems();
      if (items.length === 0) {
        setMultiResult(null);
        setPacking(false);
        return;
      }

      setPacking(true);
      setPackProgress(6);
      setPackStage(
        effort === "turbo"
          ? "Modo Turbo: buscando encaixe máximo (72 ângulos de 5°)..."
          : "Montando quebra-cabeça na chapa..."
      );

      const handle = runNestingInWorker(items, effW, effD, {
        gap: Math.max(1.0, gap),
        margin: Math.max(0.5, margin),
        angleMode,
        effort,
        centerResult: Object.keys(lockedById).length === 0,
        onProgress: (percent, stage) => {
          setPackProgress(percent);
          setPackStage(stage);
        },
      });
      activeJobRef.current = handle;

      handle.promise
        .then((res) => {
          setMultiResult(res);
          setActivePlateIdx((prev) => (prev < res.plates.length ? prev : 0));
          if (notify) {
            const firstCount = res.plates[0]?.placed.length || 0;
            toast.success(
              res.plates.length > 1
                ? `Otimização concluída: ${firstCount} na Mesa 1 (${res.plates.length} mesas no total, ${res.totalElapsedMs} ms).`
                : `Otimização concluída: todos os ${firstCount} modelos encaixados na Mesa 1 (${res.totalElapsedMs} ms)!`
            );
          }
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : "Erro ao organizar mesa.";
          toast.error(msg);
        })
        .finally(() => {
          setPacking(false);
        });
    },
    [effW, effD, gap, margin, angleMode, buildJigsawItems, lockedById]
  );

  // Dispara organização automática com debounce suave quando modelos ou medidas mudam
  const packSignature = JSON.stringify([
    models.map((m) => [m.id, m.size, m.manualW, m.manualD, m.error]),
    effW,
    effD,
    gap,
    margin,
    angleMode,
    repackNonce,
  ]);

  useEffect(() => {
    if (skipNextAutoPackRef.current) {
      skipNextAutoPackRef.current = false;
      return;
    }
    const t = setTimeout(() => {
      executePacking("standard", false);
    }, 220);
    return () => {
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packSignature]);

  // Cancela worker ao desmontar tela
  useEffect(() => {
    return () => {
      activeJobRef.current?.cancel();
    };
  }, []);

  const activePlate: JigsawResult | null =
    multiResult && multiResult.plates.length > 0
      ? multiResult.plates[Math.min(activePlateIdx, multiResult.plates.length - 1)]
      : null;

  // Mapa de qual mesa cada modelo está (para badge na lista de arquivos)
  const plateIndexByModelId = useMemo(() => {
    const map = new Map<string, number>();
    if (!multiResult) return map;
    multiResult.plates.forEach((pl, pIdx) => {
      pl.placed.forEach((p) => map.set(p.id, pIdx));
    });
    return map;
  }, [multiResult]);

  // Detecção de colisões e borda em tempo real na mesa ativa
  const collisions = useMemo(() => {
    if (!activePlate || activePlate.placed.length === 0) {
      return {
        collidingIds: new Set<string>(),
        outOfBoundsIds: new Set<string>(),
        minClearanceMm: Infinity,
      };
    }
    return checkPlateCollisions(activePlate.placed, effW, effD, gap, margin);
  }, [activePlate, effW, effD, gap, margin]);

  const lockedIdSet = useMemo(() => new Set(Object.keys(lockedById)), [lockedById]);

  // Etiquetas curtas com o NOME REAL do paciente para exibir direto na mesa (ex.: "TELMA · 16-26")
  const displayLabelById = useMemo(() => {
    return buildPlateDisplayLabels(
      models.map((m) => ({
        id: m.id,
        patient: m.patient,
        teeth: m.teeth,
        arch: m.arch,
      }))
    );
  }, [models]);

  // Rótulo completo amigável (ex.: "TELMA ALVES DE MORAES · 16-26")
  const fullLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of models) {
      const suffix = m.teeth ? ` · ${m.teeth}` : m.arch ? ` (${m.arch})` : "";
      map.set(m.id, `${m.patient}${suffix}`);
    }
    return map;
  }, [models]);

  const labelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of models) {
      const suffix = m.teeth ? ` [${m.teeth}]` : "";
      map.set(m.id, `${m.patient}${suffix} (${m.name})`);
    }
    return map;
  }, [models]);

  // Edição manual direta: mover peça arrastando ou pelas setas
  const handleMovePiece = useCallback(
    (id: string, nx: number, ny: number) => {
      setMultiResult((prev) => {
        if (!prev) return prev;
        const idx = Math.min(activePlateIdx, prev.plates.length - 1);
        const plate = prev.plates[idx];
        if (!plate) return prev;
        const nextPlaced = plate.placed.map((p) =>
          p.id === id ? { ...p, x: Math.round(nx * 10) / 10, y: Math.round(ny * 10) / 10 } : p
        );
        const nextPlates = [...prev.plates];
        nextPlates[idx] = { ...plate, placed: nextPlaced };
        return { ...prev, plates: nextPlates };
      });
      // Se já estiver travada, atualiza a posição travada também
      setLockedById((prev) =>
        prev[id] ? { ...prev, [id]: { ...prev[id], x: Math.round(nx * 10) / 10, y: Math.round(ny * 10) / 10 } } : prev
      );
    },
    [activePlateIdx]
  );

  // Edição manual direta: definir ângulo exato mantendo o centro estável (alça 360° e botões!)
  const handleSetPieceAngle = useCallback(
    (id: string, exactAngleDeg: number) => {
      setMultiResult((prev) => {
        if (!prev) return prev;
        const idx = Math.min(activePlateIdx, prev.plates.length - 1);
        const plate = prev.plates[idx];
        if (!plate) return prev;
        const target = plate.placed.find((p) => p.id === id);
        if (!target) return prev;

        const nextAngle = ((Math.round(exactAngleDeg) % 360) + 360) % 360;
        const baseGrid = gridsById.current.get(id) || null;
        const rotData = buildRotatedPlacedPixels(baseGrid, target.w, target.d, nextAngle, 0.5);

        const oldCx = target.x + target.placedW / 2;
        const oldCy = target.y + target.placedD / 2;
        const nx = Math.round((oldCx - rotData.placedW / 2) * 10) / 10;
        const ny = Math.round((oldCy - rotData.placedD / 2) * 10) / 10;

        const nextPlaced: PlacedItem[] = plate.placed.map((p) =>
          p.id === id
            ? {
                ...p,
                x: nx,
                y: ny,
                angle: nextAngle,
                rotated: nextAngle !== 0,
                placedW: rotData.placedW,
                placedD: rotData.placedD,
                pix: rotData.pix,
              }
            : p
        );

        const nextPlates = [...prev.plates];
        nextPlates[idx] = { ...plate, placed: nextPlaced };

        setLockedById((lk) =>
          lk[id] ? { ...lk, [id]: { x: nx, y: ny, angle: nextAngle } } : lk
        );
        return { ...prev, plates: nextPlates };
      });
    },
    [activePlateIdx]
  );

  // Edição manual direta: girar peça por incremento relativo
  const handleRotatePiece = useCallback(
    (id: string, deltaDeg: number) => {
      const target = activePlate?.placed.find((p) => p.id === id);
      if (!target) return;
      handleSetPieceAngle(id, target.angle + deltaDeg);
    },
    [activePlate, handleSetPieceAngle]
  );

  // Trava / destrava posição de uma peça na mesa
  const handleToggleLock = useCallback(
    (id: string) => {
      setLockedById((prev) => {
        if (prev[id]) {
          const next = { ...prev };
          delete next[id];
          toast.info("Peça destravada — voltará a se reorganizar automaticamente.");
          return next;
        }
        const piece = activePlate?.placed.find((p) => p.id === id);
        if (!piece) return prev;
        toast.success("Posição travada! Outras peças se encaixarão ao redor dela.");
        return { ...prev, [id]: { x: piece.x, y: piece.y, angle: piece.angle } };
      });
    },
    [activePlate]
  );

  // Centraliza manualmente o conjunto atual da mesa ativa
  const handleCenterActivePlate = useCallback(() => {
    setMultiResult((prev) => {
      if (!prev) return prev;
      const idx = Math.min(activePlateIdx, prev.plates.length - 1);
      const plate = prev.plates[idx];
      if (!plate || plate.placed.length === 0) return prev;

      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of plate.placed) {
        if (p.x < minX) minX = p.x;
        if (p.x + p.placedW > maxX) maxX = p.x + p.placedW;
        if (p.y < minY) minY = p.y;
        if (p.y + p.placedD > maxY) maxY = p.y + p.placedD;
      }
      const dx = Math.round(((effW - (maxX - minX)) / 2 - minX) * 10) / 10;
      const dy = Math.round(((effD - (maxY - minY)) / 2 - minY) * 10) / 10;

      const nextPlaced = plate.placed.map((p) => ({
        ...p,
        x: Math.round((p.x + dx) * 10) / 10,
        y: Math.round((p.y + dy) * 10) / 10,
      }));
      const nextPlates = [...prev.plates];
      nextPlates[idx] = { ...plate, placed: nextPlaced };
      return { ...prev, plates: nextPlates };
    });
    toast.success("Conjunto centralizado na chapa.");
  }, [activePlateIdx, effW, effD]);

  const applyPreset = (presetId: (typeof JIGSAW_PRESETS)[number]["id"]) => {
    const p = JIGSAW_PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    setGap(p.gap);
    setMargin(p.margin);
    setAngleMode(p.angleMode);
  };

  const activePresetId = useMemo(() => {
    const match = JIGSAW_PRESETS.find(
      (p) => Math.abs(p.gap - gap) < 0.01 && Math.abs(p.margin - margin) < 0.01 && p.angleMode === angleMode
    );
    return match ? match.id : null;
  }, [gap, margin, angleMode]);

  // Métricas da mesa ativa
  const activePlateModelIds = useMemo(
    () => new Set(activePlate?.placed.map((p) => p.id) || []),
    [activePlate]
  );
  const maxZ = useMemo(() => {
    const subset =
      activePlateModelIds.size > 0
        ? models.filter((m) => activePlateModelIds.has(m.id))
        : models;
    return Math.max(0, ...subset.map((m) => sized(m)?.z || 0));
  }, [models, activePlateModelIds, sized]);

  const heightWarn = effH > 0 && maxZ > effH;
  const parsingCount = models.filter((m) => m.parsing).length;
  const missingCount = models.filter((m) => !sized(m)).length;
  const estTris = activePlate
    ? activePlate.placed.reduce((s, p) => {
        const t = trianglesById.current.get(p.id);
        return s + (t ? t.length / 9 : 0);
      }, 0)
    : 0;
  const estMB = ((84 + estTris * 50) / (1024 * 1024)).toFixed(1);

  const printEstimate = useMemo(() => {
    return estimatePrintTime({ maxZMm: maxZ, layerHeightMm: 0.05 });
  }, [maxZ]);

  const hasAnyConflict =
    collisions.collidingIds.size > 0 || collisions.outOfBoundsIds.size > 0;

  // Ações de fila, suportes, download e impressora (100% compatíveis com Supabase e /suportes)
  const handleSendToQueue = async () => {
    if (!activePlate || activePlate.placed.length === 0) {
      toast.error("Nenhum modelo posicionado nesta mesa para enviar.");
      return;
    }
    setSendingToQueue(true);
    try {
      const placedModels = activePlate.placed.map((p) => {
        const m = models.find((mod) => mod.id === p.id);
        return {
          patient: m?.patient || "PACIENTE",
          clinic: m?.clinic || "Laboratório",
          fileName: m?.name || "modelo.stl",
          workType: m?.workType || "MODELO",
        };
      });

      const cardsRes = await OdontoPrintService.createPrintCards(
        placedModels.map((pm) => ({
          patient: pm.patient,
          clinic: pm.clinic,
          cadista: "Montagem de Mesa",
          work_type: pm.workType,
          file_name: pm.fileName,
        }))
      );

      if (!cardsRes.success || cardsRes.created_ids.length === 0) {
        throw new Error(cardsRes.error || "Falha ao registrar itens da mesa.");
      }

      const mesaSuffix =
        multiResult && multiResult.plates.length > 1 ? ` (Mesa ${activePlateIdx + 1})` : "";
      const batchName = `Mesa ${printer?.name || "Chapa"}${mesaSuffix} · ${placedModels.length} peças`;
      const batchRes = await OdontoPrintService.createOrderBatch({
        item_ids: cardsRes.created_ids,
        batch_name: batchName,
        printer_id: printer?.id || null,
        printer_name: printer?.name || null,
      });

      if (!batchRes.success) {
        throw new Error(batchRes.error || "Falha ao criar lote na fila.");
      }

      toast.success(
        `Mesa ${activePlateIdx + 1} enviada para a Fila com ${placedModels.length} modelo(s)!`
      );
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Erro ao enviar mesa para a fila.");
    } finally {
      setSendingToQueue(false);
    }
  };

  const copyMap = async () => {
    if (!activePlate) return;
    const mesaTitle =
      multiResult && multiResult.plates.length > 1 ? `MESA ${activePlateIdx + 1}` : "MESA";
    const lines = [
      `${mesaTitle} — chapa ${effW}×${effD}mm (${printer?.name || "Chapa"})`,
      `Ocupação sólida: ${Math.round(activePlate.utilization * 100)}% · ${activePlate.placed.length} peça(s) · folga ${gap}mm · borda ${margin}mm`,
      ...activePlate.placed.map(
        (p) =>
          `• ${displayLabelById.get(p.id) || p.label} (${labelById.get(p.id)}) → x=${p.x} y=${p.y} (${p.placedW}×${p.placedD}mm)${p.angle !== 0 ? ` · GIRAR ${p.angle}°` : ""}`
      ),
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Não foi possível copiar.");
    }
  };

  const getExportableParts = () => {
    if (!activePlate || activePlate.placed.length === 0) {
      toast.error("Nada posicionado para baixar.");
      return null;
    }
    const withGeo = activePlate.placed.filter((p) => trianglesById.current.get(p.id));
    const missing = activePlate.placed.filter((p) => !trianglesById.current.get(p.id));
    if (withGeo.length === 0) {
      toast.error(
        "Nenhum modelo com geometria STL lida (OBJ/3MF e medidas manuais aparecem só no mapa)."
      );
      return null;
    }
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
    const plateTag =
      multiResult && multiResult.plates.length > 1 ? `-mesa${activePlateIdx + 1}` : "";
    const printerSlug = (printer?.name || "chapa").replace(/\s+/g, "-").toLowerCase();
    return { withGeo, missing, stamp, plateTag, printerSlug };
  };

  const triggerDownload = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  /** Exportação principal: .3MF Multi-Objeto (1 único arquivo onde CADA paciente vem separado e móvel!) */
  const download3mf = async () => {
    const info = getExportableParts();
    if (!info) return;
    setBuilding(true);
    setBuildingMode("3mf");
    try {
      await new Promise((r) => setTimeout(r, 25));
      const bytes = await buildMultiObject3mf(
        info.withGeo.map((p) => ({
          positions: trianglesById.current.get(p.id)!,
          x: p.x,
          y: p.y,
          angle: p.angle,
          dropToBed: true,
          name: displayLabelById.get(p.id) || fullLabelById.get(p.id) || p.label,
        })),
        {
          plateW: effW,
          plateD: effD,
          plateLabel: `${printer?.name || "Mesa"} — Mesa ${activePlateIdx + 1}`,
        }
      );
      const blob = new Blob([bytes as BlobPart], { type: "model/3mf" });
      triggerDownload(blob, `mesa-${info.printerSlug}${info.plateTag}-separados-${info.stamp}.3mf`);
      if (info.missing.length > 0) {
        toast.warning(
          `3MF baixado com ${info.withGeo.length} modelo(s) separados. ${info.missing.length} sem STL ficaram de fora.`
        );
      } else {
        toast.success(
          `Mesa ${activePlateIdx + 1} (.3MF) baixada com ${info.withGeo.length} modelos SEPARADOS — você pode mover e editar cada um no fatiador!`
        );
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Falha ao gerar o arquivo 3MF.");
    } finally {
      setBuilding(false);
      setBuildingMode(null);
    }
  };

  /** Exportação universal: .ZIP com 1 arquivo .STL individual por paciente (já girado e posicionado!) */
  const downloadSeparateZip = async () => {
    const info = getExportableParts();
    if (!info) return;
    setBuilding(true);
    setBuildingMode("zip");
    try {
      await new Promise((r) => setTimeout(r, 25));
      const bytes = buildSeparateStlsZip(
        info.withGeo.map((p) => ({
          positions: trianglesById.current.get(p.id)!,
          x: p.x,
          y: p.y,
          angle: p.angle,
          dropToBed: true,
          name: displayLabelById.get(p.id) || fullLabelById.get(p.id) || p.label,
        })),
        {
          plateW: effW,
          plateD: effD,
          plateLabel: `${printer?.name || "Mesa"} — Mesa ${activePlateIdx + 1}`,
        }
      );
      const blob = new Blob([bytes as BlobPart], { type: "application/zip" });
      triggerDownload(blob, `mesa-${info.printerSlug}${info.plateTag}-stls-separados-${info.stamp}.zip`);
      toast.success(
        `ZIP baixado com ${info.withGeo.length} arquivos .STL separados (1 por paciente, já girados e em Z=0)!`
      );
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Falha ao gerar o ZIP de STLs.");
    } finally {
      setBuilding(false);
      setBuildingMode(null);
    }
  };

  /** Exportação clássica opcional: .STL único fundido */
  const downloadStl = async () => {
    const info = getExportableParts();
    if (!info) return;
    setBuilding(true);
    setBuildingMode("stl");
    try {
      await new Promise((r) => setTimeout(r, 25));
      const buffer = buildPositionedStl(
        info.withGeo.map((p) => ({
          positions: trianglesById.current.get(p.id)!,
          x: p.x,
          y: p.y,
          angle: p.angle,
          dropToBed: true,
        }))
      );
      const blob = new Blob([buffer], { type: "model/stl" });
      triggerDownload(blob, `mesa-${info.printerSlug}${info.plateTag}-unificado-${info.stamp}.stl`);
      if (info.missing.length > 0) {
        toast.warning(
          `STL unificado baixado com ${info.withGeo.length} modelo(s). ${info.missing.length} sem STL ficaram de fora.`
        );
      } else {
        toast.success(`STL unificado da Mesa ${activePlateIdx + 1} baixado (${info.withGeo.length} peças)!`);
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Falha ao gerar o arquivo.");
    } finally {
      setBuilding(false);
      setBuildingMode(null);
    }
  };

  const sendToSupports = async () => {
    if (!activePlate || activePlate.placed.length === 0) {
      router.push("/suportes");
      return;
    }
    const withGeo = activePlate.placed.filter((p) => trianglesById.current.get(p.id));
    if (withGeo.length === 0) {
      router.push("/suportes");
      return;
    }
    setBuilding(true);
    setBuildingMode("supports");
    try {
      await new Promise((r) => setTimeout(r, 20));
      const buffer = buildPositionedStl(
        withGeo.map((p) => ({
          positions: trianglesById.current.get(p.id)!,
          x: p.x,
          y: p.y,
          angle: p.angle,
          dropToBed: true,
        }))
      );
      const plateTag =
        multiResult && multiResult.plates.length > 1 ? `-mesa${activePlateIdx + 1}` : "";
      const fileName = `mesa-${(printer?.name || "chapa").replace(/\s+/g, "-").toLowerCase()}${plateTag}.stl`;
      await savePendingMesh(buffer, fileName, {
        plateW: Number(plateW) || effW,
        plateD: Number(plateD) || effD,
        plateH: Number(plateH) || effH,
        printerName: printer?.name,
      });
      router.push("/suportes");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Falha ao preparar mesa para suportes.");
      router.push("/suportes");
    } finally {
      setBuilding(false);
      setBuildingMode(null);
    }
  };

  const savePlate = async () => {
    if (!printer) {
      toast.error("Selecione uma impressora primeiro.");
      return;
    }
    const w = Number(plateW);
    const d = Number(plateD);
    const h = Number(plateH);
    if (!(w > 0) || !(d > 0)) {
      toast.error("Informe largura e profundidade da chapa em mm.");
      return;
    }
    setSavingPlate(true);
    try {
      const res = await OdontoPrintService.updatePrinterDimensions(printer.id, {
        width_mm: w,
        depth_mm: d,
        height_mm: h > 0 ? h : null,
      });
      if (!res.success) {
        toast.error(res.error || "Erro ao salvar medidas.");
        return;
      }
      toast.success(`Mesa da ${printer.name} salva: ${w}×${d}mm.`);
      const list = await OdontoPrintService.getPrinters();
      setPrinters(list);
    } catch {
      toast.error("Erro ao salvar medidas.");
    } finally {
      setSavingPlate(false);
    }
  };

  const removeModel = useCallback(
    (id: string) => {
      const removedModel = models.find((m) => m.id === id);
      const removedTris = trianglesById.current.get(id);
      const removedGrid = gridsById.current.get(id);
      const removedLock = lockedById[id];
      const prevMulti = multiResult;
      const prevIdx = activePlateIdx;
      const niceLabel = displayLabelById.get(id) || removedModel?.patient || "Modelo";

      // Remove imediatamente da mesa e da lista sem embaralhar os outros modelos já ajustados!
      skipNextAutoPackRef.current = true;
      trianglesById.current.delete(id);
      gridsById.current.delete(id);
      if (selectedId === id) setSelectedId(null);

      setLockedById((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });

      setModels((prev) => prev.filter((m) => m.id !== id));

      setMultiResult((prev) => {
        if (!prev) return prev;
        const nextPlates = prev.plates
          .map((pl) => ({
            ...pl,
            placed: pl.placed.filter((p) => p.id !== id),
            unplaced: pl.unplaced.filter((u) => u.id !== id),
          }))
          .filter((pl) => pl.placed.length > 0);
        const nextUnplaceable = prev.unplaceable.filter((u) => u.id !== id);
        if (nextPlates.length === 0 && nextUnplaceable.length === 0) return null;
        return {
          ...prev,
          plates: nextPlates,
          unplaceable: nextUnplaceable,
        };
      });

      setActivePlateIdx((prev) => {
        const remainingPlates = (prevMulti?.plates || [])
          .map((pl) => pl.placed.filter((p) => p.id !== id))
          .filter((arr) => arr.length > 0).length;
        return remainingPlates > 0 ? Math.min(prev, remainingPlates - 1) : 0;
      });

      if (removedModel) {
        toast.info(`"${niceLabel}" removido da mesa.`, {
          duration: 7000,
          action: {
            label: "Desfazer",
            onClick: () => {
              skipNextAutoPackRef.current = true;
              if (removedTris) trianglesById.current.set(id, removedTris);
              if (removedGrid) gridsById.current.set(id, removedGrid);
              if (removedLock) {
                setLockedById((prev) => ({ ...prev, [id]: removedLock }));
              }
              setModels((prev) => (prev.some((m) => m.id === id) ? prev : [...prev, removedModel]));
              if (prevMulti) {
                setMultiResult(prevMulti);
                setActivePlateIdx(prevIdx);
              }
              setSelectedId(id);
            },
          },
        });
      }
    },
    [models, lockedById, multiResult, activePlateIdx, selectedId, displayLabelById]
  );

  const clearAllModels = () => {
    activeJobRef.current?.cancel();
    trianglesById.current.clear();
    gridsById.current.clear();
    setSelectedId(null);
    setLockedById({});
    setModels([]);
    setMultiResult(null);
    setActivePlateIdx(0);
  };

  const flipModel = (id: string) => {
    const geo = trianglesById.current.get(id);
    if (!geo) return;
    const flipped = flipModel180(geo);
    trianglesById.current.set(id, flipped);
    const newSize = computePositionsDimensions(flipped);
    try {
      gridsById.current.set(id, rasterizeTriangles(flipped, 0.5));
    } catch {
      //
    }
    setModels((prev) => prev.map((m) => (m.id === id ? { ...m, size: newSize } : m)));
    toast.success("Modelo invertido 180° (base no Z=0)!");
  };

  const alignModelStraight = (id: string) => {
    const geo = trianglesById.current.get(id);
    if (!geo) return;
    const aligned = alignTroquelBaseToBed(geo);
    trianglesById.current.set(id, aligned);
    const newSize = computePositionsDimensions(aligned);
    try {
      gridsById.current.set(id, rasterizeTriangles(aligned, 0.5));
    } catch {
      //
    }
    setModels((prev) => prev.map((m) => (m.id === id ? { ...m, size: newSize } : m)));
    toast.success("Base nivelada rente à mesa (Z=0)!");
  };

  const downloadSingleModel = (id: string, name: string) => {
    const geo = trianglesById.current.get(id);
    if (!geo) return;
    const buffer = buildPositionedStl([
      { positions: geo, x: 0, y: 0, angle: 0, dropToBed: true },
    ]);
    const blob = new Blob([buffer], { type: "model/stl" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name.endsWith(".stl") ? name : `${name}.stl`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast.success(`Modelo "${name}" baixado 1:1.`);
  };

  return (
    <AppShell>
      <div className="space-y-4 max-w-6xl mx-auto">
        {/* Cabeçalho */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-slate-800 pb-4">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight flex items-center gap-2">
              <Puzzle className="w-5 h-5 text-cyan-400" />
              Montagem de Mesa
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                Quebra-Cabeça v2
              </span>
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Encaixe automático pelo contorno real em 360° (rente à mesa, sem desperdício de borda) com múltiplas mesas e ajuste manual.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setWorksheetOpen(true)}
              disabled={!activePlate || activePlate.placed.length === 0}
              className="gap-1.5 font-bold border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 rounded-full text-xs h-9 px-3.5 disabled:opacity-40"
            >
              <FileText className="w-4 h-4 text-cyan-400" />
              Ficha de Bancada
            </Button>
            <Button
              size="sm"
              onClick={handleSendToQueue}
              disabled={!activePlate || activePlate.placed.length === 0 || sendingToQueue}
              className="gap-1.5 font-bold bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded-full text-xs h-9 px-4 disabled:opacity-40 shadow-sm"
            >
              <Send className="w-4 h-4" />
              {sendingToQueue ? "Enviando..." : "Enviar p/ Fila"}
            </Button>
            <Button
              size="sm"
              onClick={sendToSupports}
              disabled={!activePlate || activePlate.placed.length === 0 || building}
              className="gap-1.5 font-bold bg-amber-400 hover:bg-amber-300 text-slate-950 rounded-full text-xs h-9 px-4 disabled:opacity-40"
            >
              <Anchor className="w-4 h-4" />
              Adicionar Suportes
            </Button>
            <Button
              size="sm"
              onClick={downloadStl}
              disabled={!activePlate || activePlate.placed.length === 0 || building}
              className="gap-1.5 font-bold bg-white hover:bg-slate-200 text-slate-950 rounded-full text-xs h-9 px-4 disabled:opacity-40"
            >
              <Download className="w-4 h-4" />
              {building ? "Gerando..." : "Baixar mesa (.stl)"}
            </Button>
          </div>
        </div>

        {/* Linha superior: 1. Chapa & Perfis | 2. Modelos */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* 1. Chapa & Modo de Encaixe */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4 space-y-3 h-fit">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-white flex items-center gap-1.5">
                <Printer className="w-4 h-4 text-cyan-400" /> 1. Chapa e Modo de Encaixe
              </p>
              <span className="text-[11px] font-mono text-cyan-300 font-semibold">
                {effW} × {effD} mm
              </span>
            </div>

            {loadingPrinters ? (
              <Skeleton className="h-10 w-full rounded-xl bg-slate-800" />
            ) : (
              <select
                value={printerId}
                onChange={(e) => setPrinterId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-cyan-400"
              >
                <option value="">Selecione uma impressora (ou use medida rápida)...</option>
                {printers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} — {p.brand} {p.model}
                  </option>
                ))}
              </select>
            )}

            {/* Atalhos rápidos de chapa quando o usuário quer testar outra mesa */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] text-slate-500">Chapas rápidas:</span>
              {QUICK_PLATES.map((qp) => (
                <button
                  key={qp.label}
                  type="button"
                  onClick={() => {
                    setPlateW(String(qp.w));
                    setPlateD(String(qp.d));
                    setPlateH(String(qp.h));
                  }}
                  className={`text-[10px] px-2 py-0.5 rounded-full border transition ${
                    Math.abs(effW - qp.w) < 0.2 && Math.abs(effD - qp.d) < 0.2
                      ? "bg-cyan-500/20 border-cyan-500/40 text-cyan-300 font-semibold"
                      : "bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700"
                  }`}
                >
                  {qp.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-2">
              {[
                { label: "Largura X (mm)", value: plateW, placeholder: String(effW), set: setPlateW },
                { label: "Profund. Y (mm)", value: plateD, placeholder: String(effD), set: setPlateD },
                { label: "Altura Z (mm)", value: plateH, placeholder: String(effH), set: setPlateH },
              ].map((f) => (
                <div key={f.label}>
                  <label className="text-[10px] text-slate-400 block mb-1">{f.label}</label>
                  <input
                    type="number"
                    min={0}
                    step="0.1"
                    placeholder={f.placeholder}
                    value={f.value}
                    onChange={(e) => f.set(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 text-white rounded-xl px-2.5 py-1.5 text-sm focus:outline-none focus:border-cyan-400"
                  />
                </div>
              ))}
            </div>

            {/* Perfis rápidos de densidade (Quebra-Cabeça vs Suportes vs Balsas Separadas) */}
            <div className="space-y-1.5 pt-1 border-t border-slate-800/80">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-300">Perfil de Folga</span>
                {printer && (
                  <button
                    type="button"
                    onClick={savePlate}
                    disabled={savingPlate}
                    className="text-[10px] text-cyan-400 hover:text-cyan-300 flex items-center gap-1 font-semibold"
                  >
                    <Ruler className="w-3 h-3" />
                    {savingPlate ? "Salvando..." : "Salvar medida na impressora"}
                  </button>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {JIGSAW_PRESETS.map((pr) => {
                  const active = activePresetId === pr.id;
                  return (
                    <button
                      key={pr.id}
                      type="button"
                      onClick={() => applyPreset(pr.id)}
                      title={pr.description}
                      className={`text-left px-2.5 py-2 rounded-xl border transition ${
                        active
                          ? "bg-cyan-500/15 border-cyan-500/50 text-white"
                          : "bg-slate-950/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                      }`}
                    >
                      <span className="block text-[11px] font-bold truncate">{pr.shortLabel}</span>
                      <span className="block text-[10px] text-slate-400 font-mono">
                        {String(pr.gap).replace(".", ",")} / {String(pr.margin).replace(".", ",")} mm
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Ajuste fino de folga, margem e rotação */}
            <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
              <div className="flex items-center gap-2.5 flex-wrap">
                <label className="text-[11px] text-slate-400 flex items-center gap-1.5">
                  Folga (mm)
                  <input
                    type="number"
                    min={1}
                    max={10}
                    step={0.5}
                    value={gap}
                    onChange={(e) => setGap(Math.max(1, Number(e.target.value) || 1))}
                    className="w-14 bg-slate-950 border border-slate-700 text-white rounded-lg px-1.5 py-1 text-xs font-mono"
                    title="Folga circular exata entre modelos (mínimo 1,0 mm anti-fusão)"
                  />
                </label>
                <label className="text-[11px] text-slate-400 flex items-center gap-1.5">
                  Borda (mm)
                  <input
                    type="number"
                    min={0.5}
                    max={10}
                    step={0.5}
                    value={margin}
                    onChange={(e) => setMargin(Math.max(0.5, Number(e.target.value) || 0.5))}
                    className="w-14 bg-slate-950 border border-slate-700 text-white rounded-lg px-1.5 py-1 text-xs font-mono"
                    title="Margem livre nas 4 bordas da chapa (sem perda dupla)"
                  />
                </label>
              </div>

              <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-lg p-0.5 text-[10px]">
                <button
                  type="button"
                  onClick={() => setAngleMode("free")}
                  className={`px-2 py-1 rounded-md font-semibold transition ${
                    angleMode === "free"
                      ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/30"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Livre 360°
                </button>
                <button
                  type="button"
                  onClick={() => setAngleMode("orthogonal")}
                  className={`px-2 py-1 rounded-md font-semibold transition ${
                    angleMode === "orthogonal"
                      ? "bg-slate-800 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Reto 90°
                </button>
              </div>
            </div>
          </div>

          {/* 2. Modelos com Drag & Drop real */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4 space-y-2.5 h-fit">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-white flex items-center gap-1.5">
                <Upload className="w-4 h-4 text-cyan-400" /> 2. Modelos ({models.length})
              </p>
              {models.length > 0 && (
                <button
                  type="button"
                  onClick={clearAllModels}
                  className="text-[11px] text-slate-400 hover:text-rose-400 flex items-center gap-1 transition"
                >
                  <Trash2 className="w-3 h-3" />
                  Limpar todos
                </button>
              )}
            </div>

            <div
              role="button"
              tabIndex={0}
              onClick={() => fileRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  fileRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragOver(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragOver(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragOver(false);
                addFiles(e.dataTransfer.files);
              }}
              className={`w-full border-2 border-dashed rounded-2xl p-4 text-center text-xs transition cursor-pointer ${
                isDragOver
                  ? "border-cyan-400 bg-cyan-500/10 text-cyan-200"
                  : "border-slate-700 hover:border-cyan-500 text-slate-300 bg-slate-950/30"
              }`}
            >
              <p className="font-semibold">
                {isDragOver
                  ? "Solte os arquivos aqui para encaixar na mesa!"
                  : "Arraste e solte os STLs aqui ou clique para selecionar"}
              </p>
              <span className="block text-[10px] text-slate-500 mt-1">
                100% local no navegador — lê o contorno exato em 0,5 mm e assenta a base rente à chapa
              </span>
            </div>

            <input
              ref={fileRef}
              type="file"
              multiple
              accept=".stl,.obj,.3mf,.ply"
              className="hidden"
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = "";
              }}
            />

            {parsingCount > 0 && (
              <p className="text-[11px] text-cyan-300 flex items-center gap-1.5">
                <RefreshCw className="w-3 h-3 animate-spin" />
                Lendo geometria 3D em alta resolução... ({parsingCount})
              </p>
            )}

            <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
              {models.length === 0 && (
                <p className="text-[11px] text-slate-500 text-center py-4">
                  Jogue 9, 12 ou mais modelos de uma vez — o sistema monta o quebra-cabeça sozinho e cria Mesa 2 se precisar.
                </p>
              )}
              {models.map((m) => {
                const s = sized(m);
                const plateIdx = plateIndexByModelId.get(m.id);
                const isSelected = selectedId === m.id;
                const isLocked = lockedIdSet.has(m.id);
                return (
                  <div
                    key={m.id}
                    onClick={() => {
                      if (plateIdx !== undefined) {
                        setActivePlateIdx(plateIdx);
                        setSelectedId(m.id);
                      }
                    }}
                    className={`flex items-center gap-2 text-xs border rounded-xl px-2.5 py-1.5 transition cursor-pointer ${
                      isSelected
                        ? "bg-cyan-500/10 border-cyan-500/40"
                        : "bg-slate-950/60 border-slate-800 hover:border-slate-700"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <p className="font-bold text-white truncate">{m.patient}</p>
                        {m.teeth && (
                          <span
                            className={`text-[9px] px-1.5 py-0.2 rounded font-mono font-bold border ${
                              m.arch === "INF"
                                ? "bg-violet-500/15 text-violet-300 border-violet-500/30"
                                : "bg-sky-500/15 text-sky-300 border-sky-500/30"
                            }`}
                          >
                            {m.arch ? `${m.arch} · ` : ""}{m.teeth}
                          </span>
                        )}
                        {m.orderCode && (
                          <span className="text-[9px] px-1.5 py-0.2 rounded font-mono bg-slate-800/90 text-slate-300 border border-slate-700">
                            OS {m.orderCode}
                          </span>
                        )}
                        {(() => {
                          const b = getWorkTypeBadgeInfo(m.workType);
                          return (
                            <span className={`text-[9px] px-1.5 py-0.2 rounded font-semibold border ${b.badgeClass}`}>
                              {b.label}
                            </span>
                          );
                        })()}
                        {m.version && (
                          <span className="text-[9px] px-1.5 py-0.2 rounded font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                            {m.version.toUpperCase()}
                          </span>
                        )}
                        {plateIdx !== undefined && multiResult && multiResult.plates.length > 1 && (
                          <span className="text-[9px] px-1.5 py-0.2 rounded font-bold bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                            Mesa {plateIdx + 1}
                          </span>
                        )}
                        {isLocked && (
                          <span className="text-[9px] px-1 py-0.2 rounded font-bold bg-amber-500/20 text-amber-300 flex items-center gap-0.5">
                            <Lock className="w-2.5 h-2.5" />
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-slate-500 truncate">
                        {m.clinic ? `${m.clinic} · ` : ""}{m.name}
                      </p>
                    </div>
                    {s ? (
                      <span className="text-slate-300 shrink-0 text-[11px] font-mono">
                        {fmtMm(s.w)} × {fmtMm(s.d)}
                      </span>
                    ) : m.error ? (
                      <span className="text-rose-300 text-[10px] shrink-0">erro</span>
                    ) : m.parsing ? (
                      <span className="text-slate-500 text-[10px] shrink-0">lendo...</span>
                    ) : (
                      <span className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="number"
                          min={0}
                          placeholder="L"
                          value={m.manualW}
                          onChange={(e) =>
                            setModels((prev) =>
                              prev.map((p) => (p.id === m.id ? { ...p, manualW: e.target.value } : p))
                            )
                          }
                          className="w-12 bg-slate-900 border border-slate-700 text-white rounded-lg px-1.5 py-0.5 text-[11px]"
                        />
                        <span className="text-slate-500">×</span>
                        <input
                          type="number"
                          min={0}
                          placeholder="P"
                          value={m.manualD}
                          onChange={(e) =>
                            setModels((prev) =>
                              prev.map((p) => (p.id === m.id ? { ...p, manualD: e.target.value } : p))
                            )
                          }
                          className="w-12 bg-slate-900 border border-slate-700 text-white rounded-lg px-1.5 py-0.5 text-[11px]"
                        />
                      </span>
                    )}

                    {trianglesById.current.has(m.id) && (
                      <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => alignModelStraight(m.id)}
                          className="text-slate-400 hover:text-emerald-400 p-1 rounded hover:bg-slate-800 transition"
                          title="Assentar base reta rente à mesa (Z=0)"
                        >
                          <Compass className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => flipModel(m.id)}
                          className="text-slate-400 hover:text-amber-400 p-1 rounded hover:bg-slate-800 transition"
                          title="Virar 180° (cima/baixo)"
                        >
                          <RotateCw className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadSingleModel(m.id, m.name)}
                          className="text-slate-400 hover:text-cyan-400 p-1 rounded hover:bg-slate-800 transition"
                          title="Baixar este modelo individual (.stl)"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeModel(m.id);
                      }}
                      className="text-slate-500 hover:text-rose-400 p-1 shrink-0"
                      title="Remover arquivo"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
            {missingCount > 0 && (
              <p className="text-[11px] text-amber-300">
                {missingCount} sem medida — adicione o STL ou digite L×P.
              </p>
            )}
          </div>
        </div>

        {/* 3. Bancada Interativa da Mesa (Múltiplas Mesas + Editor 2D + Prévia 3D) */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
          {/* Topo do card: título + abas de mesas + botões de otimização */}
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2 flex-wrap">
              <p className="text-xs font-bold text-white flex items-center gap-1.5">
                <LayoutGrid className="w-4 h-4 text-cyan-400" /> 3. Mapa da Chapa
              </p>
              {multiResult && multiResult.plates.length > 0 && (
                <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-full p-0.5">
                  {multiResult.plates.map((pl, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setActivePlateIdx(idx);
                        setSelectedId(null);
                      }}
                      className={`px-3 py-1 rounded-full text-[11px] font-bold transition ${
                        idx === activePlateIdx
                          ? "bg-cyan-500 text-slate-950 shadow-sm"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      Mesa {idx + 1} ({pl.placed.length})
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <Button
                size="sm"
                variant="outline"
                onClick={() => executePacking("turbo", true)}
                disabled={packing || models.length === 0}
                className="rounded-full border-cyan-500/40 bg-cyan-500/10 text-cyan-300 hover:bg-cyan-500/20 text-[11px] h-8 px-3 gap-1 font-bold"
                title="Busca profunda com 72 ângulos de 5° e rearranjo intensivo para tentar caber ainda mais modelos"
              >
                <Zap className="w-3.5 h-3.5" />
                Otimizar Mais (Turbo)
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setRepackNonce((n) => n + 1)}
                disabled={packing || models.length === 0}
                className="rounded-full border-slate-700 text-slate-200 hover:bg-slate-800 text-[11px] h-8 px-3 gap-1"
                title="Reorganiza automaticamente todas as peças destravadas"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${packing ? "animate-spin" : ""}`} />
                Reorganizar
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={handleCenterActivePlate}
                disabled={!activePlate || activePlate.placed.length === 0}
                className="rounded-full border-slate-700 text-slate-200 hover:bg-slate-800 text-[11px] h-8 px-3 gap-1"
                title="Centraliza o conjunto atual na chapa"
              >
                <AlignCenter className="w-3.5 h-3.5" />
                Centralizar
              </Button>
            </div>
          </div>

          {/* Barra de progresso ao vivo do Web Worker */}
          {packing && (
            <div className="space-y-1 bg-slate-950/70 border border-cyan-500/30 rounded-xl px-3 py-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-cyan-300 font-semibold flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 animate-pulse" />
                  {packStage || "Calculando melhor encaixe quebra-cabeça..."}
                </span>
                <span className="font-mono text-slate-400">{packProgress}%</span>
              </div>
              <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-cyan-400 transition-all duration-150"
                  style={{ width: `${Math.max(8, packProgress)}%` }}
                />
              </div>
            </div>
          )}

          {!activePlate ? (
            <div className="text-center py-10 text-xs text-slate-400 border border-dashed border-slate-800 rounded-xl bg-slate-950/30">
              Adicione seus arquivos STL acima para visualizar o encaixe automático em quebra-cabeça.
            </div>
          ) : (
            <>
              {/* Faixa de métricas e alertas */}
              <div className="flex items-center gap-2 text-[11px] flex-wrap">
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-bold flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {activePlate.placed.length} modelo(s) na Mesa {activePlateIdx + 1}
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-bold">
                  {Math.round(activePlate.utilization * 100)}% área sólida
                </span>
                {Number.isFinite(collisions.minClearanceMm) && activePlate.placed.length >= 2 && (
                  <span
                    className={`px-2.5 py-0.5 rounded-full border font-mono font-semibold ${
                      hasAnyConflict
                        ? "bg-rose-500/20 border-rose-500/40 text-rose-300"
                        : "bg-slate-800 border-slate-700 text-slate-300"
                    }`}
                  >
                    Folga real mín.: {fmtMm(collisions.minClearanceMm)}
                  </span>
                )}
                {maxZ > 0 && (
                  <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-purple-500/15 border border-purple-500/30 text-purple-300 font-bold">
                    <Clock className="w-3.5 h-3.5 text-purple-400" />
                    {printEstimate.formattedDuration} · Término {printEstimate.formattedCompletion} ({printEstimate.totalLayers} cam.)
                  </span>
                )}
                <span className="text-slate-400 font-mono">
                  ~{estMB} MB · {activePlate.elapsedMs} ms
                </span>
              </div>

              {/* Alerta de colisão ou saída da borda em tempo real */}
              {hasAnyConflict && (
                <div className="flex items-center gap-2 text-xs text-rose-200 bg-rose-950/60 border border-rose-500/40 rounded-xl px-3 py-2">
                  <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>
                    {collisions.collidingIds.size > 0 &&
                      `${collisions.collidingIds.size} modelo(s) estão abaixo da folga mínima (${fmtMm(gap)}) ou se tocando. `}
                    {collisions.outOfBoundsIds.size > 0 &&
                      `${collisions.outOfBoundsIds.size} modelo(s) ultrapassam a margem de segurança da borda (${fmtMm(margin)}). `}
                    Arraste ou gire as peças destacadas em vermelho, ou clique em <strong>Reorganizar</strong>.
                  </span>
                </div>
              )}

              {multiResult && multiResult.unplaceable.length > 0 && (
                <div className="flex items-center gap-2 text-xs text-amber-200 bg-amber-950/40 border border-amber-500/40 rounded-xl px-3 py-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    {multiResult.unplaceable.length} modelo(s) excedem o tamanho físico da chapa ({effW}×{effD} mm) mesmo sozinhos:{" "}
                    {multiResult.unplaceable.map((u) => labelById.get(u.id) || u.label).join(", ")}.
                  </span>
                </div>
              )}

              {heightWarn && (
                <p className="text-[11px] text-rose-300 flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Modelo com {fmtMm(maxZ)} passa da altura útil ({fmtMm(effH)}).
                </p>
              )}

              {/* Alternador Editor Quebra-Cabeça 2D vs Prévia Real 3D */}
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
                <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-lg p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setViewMode("2d")}
                    className={`flex items-center gap-1.5 px-3 py-1 rounded-md font-medium transition ${
                      viewMode === "2d"
                        ? "bg-cyan-500/20 text-cyan-300 font-bold border border-cyan-500/30"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                    Editor Quebra-Cabeça (2D)
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("3d")}
                    className={`flex items-center gap-1.5 px-3 py-1 rounded-md font-medium transition ${
                      viewMode === "3d"
                        ? "bg-cyan-500/20 text-cyan-300 font-bold border border-cyan-500/30"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    Prévia Real da Mesa (3D)
                  </button>
                </div>
                <span className="text-[10px] text-slate-500 hidden sm:inline">
                  {viewMode === "2d"
                    ? "Clique numa peça para arrastar, girar ou travar posição"
                    : "Arraste e gire os modelos direto em 3D · visualização 1:1 com o STL"}
                </span>
              </div>

              {/* Canvas Interativo 2D / 3D */}
              <PlateCanvas
                viewMode={viewMode}
                plateW={effW}
                plateD={effD}
                gap={gap}
                margin={margin}
                placed={activePlate.placed}
                trianglesById={trianglesById.current}
                displayLabelById={displayLabelById}
                fullLabelById={fullLabelById}
                lockedIds={lockedIdSet}
                selectedId={selectedId}
                collisions={collisions}
                maxModelZ={maxZ}
                onSelect={setSelectedId}
                onMovePiece={handleMovePiece}
                onRotatePiece={handleRotatePiece}
                onSetPieceAngle={handleSetPieceAngle}
                onToggleLock={handleToggleLock}
                onRemovePiece={removeModel}
              />

              {/* Lista de peças posicionadas na mesa ativa + ações rápidas */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                <ol className="space-y-1 text-[11px] text-slate-300 max-h-48 overflow-y-auto pr-1">
                  {activePlate.placed.map((p, i) => {
                    const isSelected = p.id === selectedId;
                    const isLocked = lockedIdSet.has(p.id);
                    const hasErr =
                      collisions.collidingIds.has(p.id) || collisions.outOfBoundsIds.has(p.id);
                    const pillName = displayLabelById.get(p.id) || p.label;
                    const fullName = fullLabelById.get(p.id) || pillName;
                    return (
                      <li
                        key={p.id}
                        onClick={() => setSelectedId(p.id)}
                        className={`flex items-center gap-2 px-2 py-1 rounded-lg cursor-pointer transition ${
                          isSelected
                            ? "bg-cyan-500/15 border border-cyan-500/40"
                            : hasErr
                            ? "bg-rose-950/40 border border-rose-500/40"
                            : "hover:bg-slate-800/50 border border-transparent"
                        }`}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ background: hasErr ? "#fb7185" : PLATE_COLORS[i % PLATE_COLORS.length] }}
                        />
                        <span
                          className="font-bold text-cyan-300 shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800"
                          title={fullName}
                        >
                          {pillName}
                        </span>
                        <span className="font-medium text-slate-200 truncate flex-1" title={labelById.get(p.id)}>
                          {fullName}
                        </span>
                        <span className="font-mono text-[10px] text-slate-400 shrink-0">
                          x={p.x} y={p.y} · {p.angle}°
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleLock(p.id);
                          }}
                          className={`p-0.5 rounded transition ${
                            isLocked ? "text-amber-400" : "text-slate-500 hover:text-slate-200"
                          }`}
                          title={isLocked ? "Destravar" : "Travar posição"}
                        >
                          {isLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeModel(p.id);
                          }}
                          className="p-0.5 rounded text-slate-500 hover:text-rose-400 transition"
                          title="Remover este modelo da mesa"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </li>
                    );
                  })}
                </ol>

                <div className="flex flex-col gap-2 justify-start">
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      onClick={download3mf}
                      disabled={building || activePlate.placed.length === 0}
                      className="gap-1.5 font-bold bg-cyan-400 hover:bg-cyan-300 text-slate-950 rounded-full text-xs h-9 flex-1 disabled:opacity-40"
                      title="1 único arquivo .3MF onde cada paciente vem como objeto separado na posição exata (dá para mover e apagar um por um no fatiador!)"
                    >
                      <Boxes className="w-4 h-4" />
                      {buildingMode === "3mf"
                        ? "Gerando .3MF..."
                        : `Baixar Separados (.3MF)`}
                    </Button>
                    <Button
                      size="sm"
                      onClick={sendToSupports}
                      disabled={building || activePlate.placed.length === 0}
                      className="gap-1.5 font-bold bg-amber-400 hover:bg-amber-300 text-slate-950 rounded-full text-xs h-9 flex-1 disabled:opacity-40"
                    >
                      <Anchor className="w-4 h-4" />
                      {buildingMode === "supports" ? "Preparando..." : "Suportes 3D"}
                    </Button>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={downloadSeparateZip}
                      disabled={building || activePlate.placed.length === 0}
                      className="gap-1.5 font-bold rounded-full border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20 text-xs h-8 flex-1 disabled:opacity-40"
                      title="Baixa uma pasta .ZIP com 1 arquivo .STL independente por paciente, já girado, nivelado em Z=0 e posicionado"
                    >
                      <Package className="w-3.5 h-3.5" />
                      {buildingMode === "zip" ? "Gerando .ZIP..." : "STLs Individuais (.ZIP)"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={downloadStl}
                      disabled={building || activePlate.placed.length === 0}
                      className="gap-1.5 rounded-full border-slate-700 text-slate-300 hover:bg-slate-800 text-xs h-8 disabled:opacity-40"
                      title="Baixa todos os modelos fundidos em 1 único arquivo .STL (modo clássico)"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {buildingMode === "stl" ? "Gerando..." : "STL Unificado"}
                    </Button>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={copyMap}
                    className="rounded-full border-slate-700 text-slate-200 text-xs h-8 gap-1.5"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? "Copiado!" : "Copiar posições da mesa"}
                  </Button>
                  <p className="text-[10px] text-slate-400 leading-relaxed">
                    <strong className="text-cyan-300">.3MF Separados</strong> abre todos na posição exata como peças soltas (move/deleta 1 por 1). Se sua versão do Halot Box agrupar o .3MF, use{" "}
                    <strong className="text-slate-200">STLs Individuais (.ZIP)</strong> — cada paciente sai em um arquivo .stl próprio com o nome no arquivo, já girado e em Z=0.
                  </p>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Modal Ficha de Bancada com QR Code */}
      <Dialog
        open={worksheetOpen}
        onOpenChange={setWorksheetOpen}
        title={`Ficha de Bancada & Ordem de Produção${multiResult && multiResult.plates.length > 1 ? ` — Mesa ${activePlateIdx + 1}` : ""}`}
        description="Ficha física para controle de processo na bancada de pós-processamento, lavagem e cura."
      >
        <div className="space-y-4 pt-2 text-xs">
          <div className="bg-slate-950 p-3.5 rounded-xl border border-slate-800 flex items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-[10px] text-slate-400 font-mono uppercase">Ordem de Impressão</p>
              <p className="font-bold text-white text-sm">
                Mesa {activePlateIdx + 1} · {printer?.name || `${effW}×${effD} mm`}
              </p>
              <p className="text-[11px] text-slate-400">
                Emitida em: {new Date().toLocaleDateString("pt-BR")} às{" "}
                {new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
              </p>
              <div className="flex items-center gap-2 pt-1 text-[11px] flex-wrap">
                <span className="text-cyan-300 font-semibold">
                  {activePlate?.placed.length || 0} peças na chapa
                </span>
                <span className="text-slate-600">·</span>
                <span className="text-purple-300 font-semibold">
                  {printEstimate.formattedDuration} impressão
                </span>
                <span className="text-slate-600">·</span>
                <span className="text-emerald-300 font-semibold">
                  Término: {printEstimate.formattedCompletion}
                </span>
              </div>
            </div>

            <div className="shrink-0 bg-white p-2 rounded-xl shadow-md text-center">
              <div
                dangerouslySetInnerHTML={{
                  __html: generateQRCodeSvg(
                    typeof window !== "undefined"
                      ? `${window.location.origin}/fila`
                      : "https://odontoprint.app/fila",
                    90
                  ),
                }}
              />
              <span className="text-[9px] text-slate-700 font-bold block mt-1">Ler na Fila</span>
            </div>
          </div>

          <div className="border border-slate-800 rounded-xl overflow-hidden bg-slate-950 max-h-56 overflow-y-auto">
            <table className="w-full text-[11px] text-left">
              <thead className="bg-slate-900/80 text-slate-400 border-b border-slate-800 text-[10px] sticky top-0">
                <tr>
                  <th className="py-2 px-3">Na Mesa</th>
                  <th className="py-2 px-3">Paciente / Caso</th>
                  <th className="py-2 px-3">Tipo</th>
                  <th className="py-2 px-3 text-center">Lavado</th>
                  <th className="py-2 px-3 text-center">Cura UV</th>
                  <th className="py-2 px-3 text-center">CQ Visual</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {activePlate?.placed.map((p) => {
                  const m = models.find((mod) => mod.id === p.id);
                  const b = getWorkTypeBadgeInfo(m?.workType);
                  const tag = displayLabelById.get(p.id) || m?.patient || "MODELO";
                  return (
                    <tr key={p.id} className="hover:bg-slate-900/40">
                      <td className="py-2 px-3 font-bold text-cyan-400 whitespace-nowrap">{tag}</td>
                      <td className="py-2 px-3">
                        <span className="font-bold text-white block">
                          {m?.patient || "PACIENTE"}{m?.orderCode ? ` · OS ${m.orderCode}` : ""}
                        </span>
                        <span className="text-[10px] text-slate-500">{m?.name}</span>
                      </td>
                      <td className="py-2 px-3">
                        <span className={`text-[9px] px-1.5 py-0.5 rounded font-semibold border ${b.badgeClass}`}>
                          {b.label}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-center text-slate-500 font-mono">[  ]</td>
                      <td className="py-2 px-3 text-center text-slate-500 font-mono">[  ]</td>
                      <td className="py-2 px-3 text-center text-slate-500 font-mono">[  ]</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between pt-2">
            <span className="text-[10px] text-slate-500">
              Assinatura do Técnico: ___________________________
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setWorksheetOpen(false)}
                className="rounded-full text-xs"
              >
                Fechar
              </Button>
              <Button
                size="sm"
                onClick={() => window.print()}
                className="bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold rounded-full text-xs gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                Imprimir Ficha
              </Button>
            </div>
          </div>
        </div>
      </Dialog>
    </AppShell>
  );
}
