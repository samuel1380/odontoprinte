"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/layout/shell";
import {
  PlateCanvas,
  PLATE_COLORS,
  type ExclusionDrawTool,
} from "@/components/montagem/PlateCanvas";
import {
  ThermalReceiptModal,
  type LinkedQueueBatchInfo,
} from "@/components/montagem/ThermalReceiptModal";
import { isResinToothModel } from "@/lib/plate-receipt";
import { OdontoPrintService } from "@/services/odontoprint-service";
import type { PrinterWithStatus } from "@/types/domain";
import {
  parseStlDimensions,
  parseStlTriangles,
  rasterizeTriangles,
  buildPositionedStl,
  rotateModelTriangles3D,
  alignTroquelBaseToBed,
  computePositionsDimensions,
  detectPlate,
  fmtMm,
  type ModelSize,
  type ModelGrid,
  type PlacedItem,
} from "@/lib/plate-nesting";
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
  type PlateExclusionZone,
} from "@/lib/plate-nesting-engine";
import { runNestingInWorker, type NestingRunHandle } from "@/lib/nesting-worker-client";
import { savePendingMesh } from "@/lib/mesh-storage";
import {
  parseFileNamesBatch,
  getWorkTypeBadgeInfo,
  buildPlateDisplayLabels,
} from "@/lib/parse-filename";
import { estimatePrintTime } from "@/lib/print-time";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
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
  Receipt,
  SlidersHorizontal,
  Pencil,
  Circle,
  Eraser,
  Undo2,
} from "lucide-react";

const UV_EXCLUSIONS_STORAGE_KEY = "odontoprint_uv_exclusions_v1";

function loadSavedExclusionZones(storageKey: string): PlateExclusionZone[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(UV_EXCLUSIONS_STORAGE_KEY);
    if (!raw) return [];
    const map = JSON.parse(raw) as Record<string, unknown>;
    const list = map?.[storageKey];
    if (!Array.isArray(list)) return [];
    return list.filter(
      (z): z is PlateExclusionZone =>
        Boolean(z) &&
        typeof z === "object" &&
        (((z as PlateExclusionZone).kind === "circle" &&
          typeof (z as { r?: unknown }).r === "number") ||
          ((z as PlateExclusionZone).kind === "stroke" &&
            Array.isArray((z as { points?: unknown }).points)))
    );
  } catch {
    return [];
  }
}

function saveExclusionZones(storageKey: string, zones: PlateExclusionZone[]): void {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(UV_EXCLUSIONS_STORAGE_KEY);
    const map: Record<string, PlateExclusionZone[]> = raw ? JSON.parse(raw) : {};
    if (zones.length === 0) {
      delete map[storageKey];
    } else {
      map[storageKey] = zones;
    }
    window.localStorage.setItem(UV_EXCLUSIONS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignora erro de quota/storage privado
  }
}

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

  // Estado de edição interativa (peças selecionadas, peças travadas, ajustes manuais)
  const [viewMode, setViewMode] = useState<"2d" | "3d">("2d");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [lockedById, setLockedById] = useState<Record<string, LockedPlacement>>({});
  const [showPlateSettings, setShowPlateSettings] = useState(false);

  // Áreas bloqueadas sem luz UV desenhadas na chapa (salvas automaticamente por impressora!)
  const [drawMode, setDrawMode] = useState(false);
  const [drawTool, setDrawTool] = useState<ExclusionDrawTool>("freehand");
  const [drawBrushMm, setDrawBrushMm] = useState<number>(8);
  const [exclusionZones, setExclusionZones] = useState<PlateExclusionZone[]>([]);

  // Ações de exportação e fila
  const [knownClinics, setKnownClinics] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const [building, setBuilding] = useState(false);
  const [buildingMode, setBuildingMode] = useState<"stl" | "supports" | null>(null);
  const [sendingToQueue, setSendingToQueue] = useState(false);
  const [worksheetOpen, setWorksheetOpen] = useState(false);
  const [sentBatchesByKey, setSentBatchesByKey] = useState<Record<string, LinkedQueueBatchInfo>>({});

  // Carrega impressoras e clínicas já conhecidas no Supabase (para nunca vazar clínica no nome do paciente)
  useEffect(() => {
    OdontoPrintService.getPrinters()
      .then((list) => {
        setPrinters(list);
        if (list.length > 0) setPrinterId(list[0].id);
      })
      .catch(() => toast.error("Erro ao carregar impressoras."))
      .finally(() => setLoadingPrinters(false));

    OdontoPrintService.getKnownClinicNames()
      .then((clinics) => setKnownClinics(clinics))
      .catch(() => {});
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

  const exclusionStorageKey = printerId ? `printer:${printerId}` : `size:${effW}x${effD}`;

  // Carrega automaticamente as áreas sem luz UV já desenhadas para a impressora ativa
  useEffect(() => {
    setExclusionZones(loadSavedExclusionZones(exclusionStorageKey));
  }, [exclusionStorageKey]);

  const handleExclusionZonesChange = useCallback(
    (nextZones: PlateExclusionZone[]) => {
      setExclusionZones(nextZones);
      saveExclusionZones(exclusionStorageKey, nextZones);
    },
    [exclusionStorageKey]
  );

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
      const newFiles = valid.filter((f) => !names.has(f.name.toLowerCase()));
      if (newFiles.length === 0) return prev;

      const parsedList = parseFileNamesBatch(
        newFiles.map((f) => f.name),
        knownClinics
      );

      const fresh = newFiles.map((f, idx) => {
        const parsed = parsedList[idx];
        const patient = parsed?.patient || f.name.replace(/\.[^/.]+$/, "");
        return {
          id: crypto.randomUUID(),
          file: f,
          name: f.name,
          patient: patient.toUpperCase(),
          clinic: parsed?.clinic || null,
          orderCode: parsed?.orderCode || null,
          teeth: parsed?.teeth || null,
          arch: parsed?.arch || null,
          workType: parsed?.workType ?? null,
          version: parsed?.version || null,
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
  }, [knownClinics]);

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
            // Dentes de resina (coroas/facetas/waxup) não têm base plana de modelo:
            // preservamos a orientação oclusal original do CAD (apenas encostando em Z=0).
            const isTooth = isResinToothModel({
              fileName: m.file.name,
              workType: m.workType ?? null,
              w: size.x,
              d: size.y,
            });
            if (isTooth) {
              let minZ = Infinity;
              for (let i = 2; i < positions.length; i += 3) {
                if (positions[i] < minZ) minZ = positions[i];
              }
              if (Number.isFinite(minZ) && minZ !== 0) {
                const dropped = new Float32Array(positions);
                for (let i = 2; i < dropped.length; i += 3) dropped[i] -= minZ;
                positions = dropped;
              }
            } else {
              // Assenta a base reta de modelos/troquéis no plano Z=0 (rente à mesa)
              const aligned = alignTroquelBaseToBed(positions);
              if (aligned !== positions) {
                positions = aligned;
                currentSize = computePositionsDimensions(positions);
              }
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
        exclusionZones,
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
    [effW, effD, gap, margin, angleMode, buildJigsawItems, lockedById, exclusionZones]
  );

  // Dispara organização automática com debounce suave quando modelos, medidas ou áreas sem UV mudam
  const packSignature = JSON.stringify([
    models.map((m) => [m.id, m.size, m.manualW, m.manualD, m.error]),
    effW,
    effD,
    gap,
    margin,
    angleMode,
    exclusionZones,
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

  // Detecção de colisões, borda e áreas sem luz UV em tempo real na mesa ativa
  const collisions = useMemo(() => {
    if (!activePlate || activePlate.placed.length === 0) {
      return {
        collidingIds: new Set<string>(),
        outOfBoundsIds: new Set<string>(),
        excludedIds: new Set<string>(),
        minClearanceMm: Infinity,
      };
    }
    return checkPlateCollisions(activePlate.placed, effW, effD, gap, margin, exclusionZones);
  }, [activePlate, effW, effD, gap, margin, exclusionZones]);

  const lockedIdSet = useMemo(() => new Set(Object.keys(lockedById)), [lockedById]);
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);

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

  // Edição manual direta: mover 1 ou vários modelos arrastando ou pelas setas
  const handleMovePieces = useCallback(
    (moves: Array<{ id: string; x: number; y: number }>) => {
      if (moves.length === 0) return;
      const moveMap = new Map<string, { x: number; y: number }>();
      for (const m of moves) {
        moveMap.set(m.id, {
          x: Math.round(m.x * 10) / 10,
          y: Math.round(m.y * 10) / 10,
        });
      }
      setMultiResult((prev) => {
        if (!prev) return prev;
        const idx = Math.min(activePlateIdx, prev.plates.length - 1);
        const plate = prev.plates[idx];
        if (!plate) return prev;
        const nextPlaced = plate.placed.map((p) => {
          const mv = moveMap.get(p.id);
          return mv ? { ...p, x: mv.x, y: mv.y } : p;
        });
        const nextPlates = [...prev.plates];
        nextPlates[idx] = { ...plate, placed: nextPlaced };
        return { ...prev, plates: nextPlates };
      });
      setLockedById((prev) => {
        let changed = false;
        const next = { ...prev };
        moveMap.forEach((mv, id) => {
          if (next[id]) {
            next[id] = { ...next[id], x: mv.x, y: mv.y };
            changed = true;
          }
        });
        return changed ? next : prev;
      });
    },
    [activePlateIdx]
  );

  // Edição manual direta: girar 1 ou vários modelos no plano da mesa (eixo Z)
  const handleRotatePiecesZ = useCallback(
    (updates: Array<{ id: string; centerX: number; centerY: number; angle: number }>) => {
      if (updates.length === 0 || !activePlate) return;
      const computed = new Map<
        string,
        {
          x: number;
          y: number;
          angle: number;
          placedW: number;
          placedD: number;
          pix: PlacedItem["pix"];
        }
      >();

      for (const u of updates) {
        const target = activePlate.placed.find((p) => p.id === u.id);
        if (!target) continue;
        const nextAngle = ((Math.round(u.angle) % 360) + 360) % 360;
        const baseGrid = gridsById.current.get(u.id) || null;
        const rotData = buildRotatedPlacedPixels(baseGrid, target.w, target.d, nextAngle, 0.5);
        const nx = Math.round((u.centerX - rotData.placedW / 2) * 10) / 10;
        const ny = Math.round((u.centerY - rotData.placedD / 2) * 10) / 10;
        computed.set(u.id, {
          x: nx,
          y: ny,
          angle: nextAngle,
          placedW: rotData.placedW,
          placedD: rotData.placedD,
          pix: rotData.pix,
        });
      }

      if (computed.size === 0) return;

      setMultiResult((prev) => {
        if (!prev) return prev;
        const idx = Math.min(activePlateIdx, prev.plates.length - 1);
        const plate = prev.plates[idx];
        if (!plate) return prev;

        const nextPlaced: PlacedItem[] = plate.placed.map((p) => {
          const c = computed.get(p.id);
          if (!c) return p;
          return {
            ...p,
            x: c.x,
            y: c.y,
            angle: c.angle,
            rotated: c.angle !== 0,
            placedW: c.placedW,
            placedD: c.placedD,
            pix: c.pix,
          };
        });

        const nextPlates = [...prev.plates];
        nextPlates[idx] = { ...plate, placed: nextPlaced };
        return { ...prev, plates: nextPlates };
      });

      setLockedById((prev) => {
        let changed = false;
        const next = { ...prev };
        computed.forEach((c, id) => {
          if (next[id]) {
            next[id] = { x: c.x, y: c.y, angle: c.angle };
            changed = true;
          }
        });
        return changed ? next : prev;
      });
    },
    [activePlate, activePlateIdx]
  );

  // Edição manual direta: girar 1 peça por incremento relativo em Z
  const handleRotatePiece = useCallback(
    (id: string, deltaDeg: number) => {
      const target = activePlate?.placed.find((p) => p.id === id);
      if (!target) return;
      handleRotatePiecesZ([
        {
          id,
          centerX: target.x + target.placedW / 2,
          centerY: target.y + target.placedD / 2,
          angle: target.angle + deltaDeg,
        },
      ]);
    },
    [activePlate, handleRotatePiecesZ]
  );

  // Rotação 3D vertical real (círculos vermelho X e verde Y, ou 90°↕ / 180°↕):
  // gira a malha STL real, assenta no Z=0 e mantém cada modelo no lugar sem embaralhar a chapa!
  const handleTiltPieces3D = useCallback(
    (ids: string[], axis: "x" | "y", angleDeg: number) => {
      const normDeg = ((Math.round(angleDeg) % 360) + 360) % 360;
      if (ids.length === 0 || normDeg === 0) return;

      const baked = new Map<
        string,
        {
          newSize: ModelSize;
          rotData: ReturnType<typeof buildRotatedPlacedPixels>;
          nx: number;
          ny: number;
        }
      >();

      for (const id of ids) {
        const origTris = trianglesById.current.get(id);
        if (!origTris) continue;
        const target = activePlate?.placed.find((p) => p.id === id);
        const preZ = target?.angle ?? 0;
        const rotated = rotateModelTriangles3D(origTris, axis, normDeg, preZ);
        trianglesById.current.set(id, rotated);
        const newSize = computePositionsDimensions(rotated);

        let newGrid: ModelGrid | null = null;
        try {
          newGrid = rasterizeTriangles(rotated, 0.5);
          gridsById.current.set(id, newGrid);
        } catch {
          gridsById.current.delete(id);
        }
        const rotData = buildRotatedPlacedPixels(newGrid, newSize.x, newSize.y, 0, 0.5);
        const oldCx = target ? target.x + target.placedW / 2 : newSize.x / 2;
        const oldCy = target ? target.y + target.placedD / 2 : newSize.y / 2;
        const nx = Math.round((oldCx - rotData.placedW / 2) * 10) / 10;
        const ny = Math.round((oldCy - rotData.placedD / 2) * 10) / 10;
        baked.set(id, { newSize, rotData, nx, ny });
      }

      if (baked.size === 0) return;

      skipNextAutoPackRef.current = true;
      setModels((prev) =>
        prev.map((m) => {
          const entry = baked.get(m.id);
          return entry ? { ...m, size: entry.newSize } : m;
        })
      );

      setMultiResult((prev) => {
        if (!prev) return prev;
        const idx = Math.min(activePlateIdx, prev.plates.length - 1);
        const plate = prev.plates[idx];
        if (!plate) return prev;

        const nextPlaced: PlacedItem[] = plate.placed.map((p) => {
          const entry = baked.get(p.id);
          if (!entry) return p;
          return {
            ...p,
            x: entry.nx,
            y: entry.ny,
            w: entry.newSize.x,
            d: entry.newSize.y,
            placedW: entry.rotData.placedW,
            placedD: entry.rotData.placedD,
            angle: 0,
            rotated: false,
            pix: entry.rotData.pix,
          };
        });

        const nextPlates = [...prev.plates];
        nextPlates[idx] = { ...plate, placed: nextPlaced };
        return { ...prev, plates: nextPlates };
      });

      setLockedById((prev) => {
        let changed = false;
        const next = { ...prev };
        baked.forEach((entry, id) => {
          if (next[id]) {
            next[id] = { x: entry.nx, y: entry.ny, angle: 0 };
            changed = true;
          }
        });
        return changed ? next : prev;
      });
    },
    [activePlate, activePlateIdx]
  );

  // Trava / destrava posição de 1 ou vários modelos na mesa
  const handleToggleLockIds = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      setLockedById((prev) => {
        const allLocked = ids.every((id) => Boolean(prev[id]));
        const next = { ...prev };
        if (allLocked) {
          for (const id of ids) delete next[id];
          toast.info(
            ids.length === 1
              ? "Peça destravada."
              : `${ids.length} peças destravadas.`
          );
          return next;
        }
        let lockedCount = 0;
        for (const id of ids) {
          const piece = activePlate?.placed.find((p) => p.id === id);
          if (piece) {
            next[id] = { x: piece.x, y: piece.y, angle: piece.angle };
            lockedCount++;
          }
        }
        if (lockedCount > 0) {
          toast.success(
            lockedCount === 1
              ? "Posição travada."
              : `${lockedCount} posições travadas.`
          );
        }
        return next;
      });
    },
    [activePlate]
  );

  // Centraliza manualmente o conjunto atual da mesa ativa (respeitando áreas bloqueadas sem UV!)
  const handleCenterActivePlate = useCallback(() => {
    if (!activePlate || activePlate.placed.length === 0) return;

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of activePlate.placed) {
      if (p.x < minX) minX = p.x;
      if (p.x + p.placedW > maxX) maxX = p.x + p.placedW;
      if (p.y < minY) minY = p.y;
      if (p.y + p.placedD > maxY) maxY = p.y + p.placedD;
    }
    const dx = Math.round(((effW - (maxX - minX)) / 2 - minX) * 10) / 10;
    const dy = Math.round(((effD - (maxY - minY)) / 2 - minY) * 10) / 10;

    const shifted = activePlate.placed.map((p) => ({
      ...p,
      x: Math.round((p.x + dx) * 10) / 10,
      y: Math.round((p.y + dy) * 10) / 10,
    }));

    if (exclusionZones.length > 0) {
      const check = checkPlateCollisions(shifted, effW, effD, gap, margin, exclusionZones);
      if (check.excludedIds.size > 0) {
        toast.warning("Centralização evitada para não encostar na área sem luz UV.");
        return;
      }
    }

    setMultiResult((prev) => {
      if (!prev) return prev;
      const idx = Math.min(activePlateIdx, prev.plates.length - 1);
      const plate = prev.plates[idx];
      if (!plate) return prev;
      const nextPlates = [...prev.plates];
      nextPlates[idx] = { ...plate, placed: shifted };
      return { ...prev, plates: nextPlates };
    });
    toast.success("Conjunto centralizado na chapa.");
  }, [activePlate, activePlateIdx, effW, effD, gap, margin, exclusionZones]);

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
    collisions.collidingIds.size > 0 ||
    collisions.outOfBoundsIds.size > 0 ||
    collisions.excludedIds.size > 0;

  const activePlateKey = useMemo(() => {
    if (!activePlate || activePlate.placed.length === 0) return "";
    const ids = activePlate.placed
      .map((p) => p.id)
      .sort()
      .join("|");
    return `${activePlateIdx}::${printer?.id || "custom"}::${ids}`;
  }, [activePlate, activePlateIdx, printer?.id]);

  const activeLinkedBatch = activePlateKey ? sentBatchesByKey[activePlateKey] || null : null;

  // Envia a mesa ativa para a Fila (salvando a impressora selecionada!) e retorna o batchId real para o QR Code!
  const sendActivePlateToQueue = useCallback(
    async (opts?: { reuseExisting?: boolean }): Promise<LinkedQueueBatchInfo | null> => {
      if (!activePlate || activePlate.placed.length === 0) {
        toast.error("Nenhum modelo posicionado nesta mesa para enviar.");
        return null;
      }
      if (opts?.reuseExisting && activePlateKey && sentBatchesByKey[activePlateKey]) {
        return sentBatchesByKey[activePlateKey];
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

        if (!batchRes.success || !batchRes.batch) {
          throw new Error(batchRes.error || "Falha ao criar lote na fila.");
        }

        const linked: LinkedQueueBatchInfo = {
          batchId: batchRes.batch.id,
          batchNumber:
            typeof (batchRes.batch as { batch_number?: number | null }).batch_number === "number"
              ? (batchRes.batch as { batch_number?: number | null }).batch_number!
              : null,
          batchName: batchRes.batch.batch_name || batchName,
        };

        if (activePlateKey) {
          setSentBatchesByKey((prev) => ({ ...prev, [activePlateKey]: linked }));
        }

        toast.success(
          `Mesa ${activePlateIdx + 1} enviada para a Fila${printer?.name ? ` (${printer.name})` : ""} — QR Code vinculado!`
        );
        return linked;
      } catch (err: unknown) {
        toast.error(err instanceof Error ? err.message : "Erro ao enviar mesa para a fila.");
        return null;
      } finally {
        setSendingToQueue(false);
      }
    },
    [activePlate, activePlateIdx, activePlateKey, models, multiResult, printer, sentBatchesByKey]
  );

  const handleSendToQueue = async () => {
    await sendActivePlateToQueue({ reuseExisting: false });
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

  /** Exportação da mesa inteira em 1 único arquivo .STL */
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
      triggerDownload(blob, `mesa-${info.printerSlug}${info.plateTag}-${info.stamp}.stl`);
      if (info.missing.length > 0) {
        toast.warning(
          `Mesa baixada com ${info.withGeo.length} modelo(s). ${info.missing.length} sem STL ficaram de fora.`
        );
      } else {
        toast.success(`Mesa ${activePlateIdx + 1} baixada (${info.withGeo.length} modelos).`);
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

  const removeModels = useCallback(
    (ids: string[]) => {
      const idSet = new Set(ids);
      if (idSet.size === 0) return;

      const removedModels = models.filter((m) => idSet.has(m.id));
      const removedTris = new Map<string, Float32Array>();
      const removedGrids = new Map<string, ModelGrid>();
      const removedLocks: Record<string, LockedPlacement> = {};
      idSet.forEach((id) => {
        const t = trianglesById.current.get(id);
        if (t) removedTris.set(id, t);
        const g = gridsById.current.get(id);
        if (g) removedGrids.set(id, g);
        if (lockedById[id]) removedLocks[id] = lockedById[id];
      });
      const prevMulti = multiResult;
      const prevIdx = activePlateIdx;

      // Remove imediatamente da mesa e da lista sem embaralhar os outros modelos já ajustados!
      skipNextAutoPackRef.current = true;
      idSet.forEach((id) => {
        trianglesById.current.delete(id);
        gridsById.current.delete(id);
      });
      setSelectedIds((prev) => prev.filter((id) => !idSet.has(id)));

      setLockedById((prev) => {
        let changed = false;
        const next = { ...prev };
        idSet.forEach((id) => {
          if (next[id]) {
            delete next[id];
            changed = true;
          }
        });
        return changed ? next : prev;
      });

      setModels((prev) => prev.filter((m) => !idSet.has(m.id)));

      setMultiResult((prev) => {
        if (!prev) return prev;
        const nextPlates = prev.plates
          .map((pl) => ({
            ...pl,
            placed: pl.placed.filter((p) => !idSet.has(p.id)),
            unplaced: pl.unplaced.filter((u) => !idSet.has(u.id)),
          }))
          .filter((pl) => pl.placed.length > 0);
        const nextUnplaceable = prev.unplaceable.filter((u) => !idSet.has(u.id));
        if (nextPlates.length === 0 && nextUnplaceable.length === 0) return null;
        return {
          ...prev,
          plates: nextPlates,
          unplaceable: nextUnplaceable,
        };
      });

      setActivePlateIdx((prev) => {
        const remainingPlates = (prevMulti?.plates || [])
          .map((pl) => pl.placed.filter((p) => !idSet.has(p.id)))
          .filter((arr) => arr.length > 0).length;
        return remainingPlates > 0 ? Math.min(prev, remainingPlates - 1) : 0;
      });

      if (removedModels.length > 0) {
        const label =
          removedModels.length === 1
            ? `"${displayLabelById.get(removedModels[0].id) || removedModels[0].patient}" removido da mesa.`
            : `${removedModels.length} modelos removidos da mesa.`;
        toast.info(label, {
          duration: 7000,
          action: {
            label: "Desfazer",
            onClick: () => {
              skipNextAutoPackRef.current = true;
              removedTris.forEach((t, id) => trianglesById.current.set(id, t));
              removedGrids.forEach((g, id) => gridsById.current.set(id, g));
              if (Object.keys(removedLocks).length > 0) {
                setLockedById((prev) => ({ ...prev, ...removedLocks }));
              }
              setModels((prev) => {
                const existing = new Set(prev.map((m) => m.id));
                return [...prev, ...removedModels.filter((rm) => !existing.has(rm.id))];
              });
              if (prevMulti) {
                setMultiResult(prevMulti);
                setActivePlateIdx(prevIdx);
              }
              setSelectedIds(removedModels.map((rm) => rm.id));
            },
          },
        });
      }
    },
    [models, lockedById, multiResult, activePlateIdx, displayLabelById]
  );

  const removeModel = useCallback(
    (id: string) => removeModels([id]),
    [removeModels]
  );

  const clearAllModels = () => {
    activeJobRef.current?.cancel();
    trianglesById.current.clear();
    gridsById.current.clear();
    setSelectedIds([]);
    setLockedById({});
    setModels([]);
    setMultiResult(null);
    setActivePlateIdx(0);
  };

  const flipModel = (id: string) => {
    handleTiltPieces3D([id], "x", 180);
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
        {/* Cabeçalho limpo */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
          <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight flex items-center gap-2">
            <Puzzle className="w-5 h-5 text-cyan-400" />
            Montagem de Mesa
          </h1>
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setWorksheetOpen(true)}
              disabled={!activePlate || activePlate.placed.length === 0}
              className="gap-1.5 font-bold border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20 rounded-full text-xs h-9 px-3.5 disabled:opacity-40"
              title="Imprimir comanda na Bematech 80 mm ou A4"
            >
              <Receipt className="w-4 h-4 text-cyan-300" />
              Comanda
            </Button>
            <Button
              size="sm"
              onClick={handleSendToQueue}
              disabled={!activePlate || activePlate.placed.length === 0 || sendingToQueue}
              className="gap-1.5 font-bold bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded-full text-xs h-9 px-3.5 disabled:opacity-40 shadow-sm"
            >
              <Send className="w-4 h-4" />
              {sendingToQueue ? "Enviando..." : "Enviar p/ Fila"}
            </Button>
            <Button
              size="sm"
              onClick={sendToSupports}
              disabled={!activePlate || activePlate.placed.length === 0 || building}
              className="gap-1.5 font-bold bg-amber-400 hover:bg-amber-300 text-slate-950 rounded-full text-xs h-9 px-3.5 disabled:opacity-40"
            >
              <Anchor className="w-4 h-4" />
              {buildingMode === "supports" ? "Abrindo..." : "Suportes"}
            </Button>
            <Button
              size="sm"
              onClick={downloadStl}
              disabled={!activePlate || activePlate.placed.length === 0 || building}
              className="gap-1.5 font-bold bg-white hover:bg-slate-200 text-slate-950 rounded-full text-xs h-9 px-4 disabled:opacity-40 shadow-sm"
              title="Baixar a mesa inteira em 1 arquivo .STL pronto para o fatiador"
            >
              <Download className="w-4 h-4" />
              {buildingMode === "stl" ? "Gerando..." : "Baixar Mesa (.STL)"}
            </Button>
          </div>
        </div>

        {/* Linha superior: Impressora | Modelos */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* 1. Impressora & Encaixe */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4 space-y-3 h-fit">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-white flex items-center gap-1.5">
                <Printer className="w-4 h-4 text-cyan-400" /> Impressora
              </p>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-mono text-cyan-300 font-semibold">
                  {effW} × {effD} mm
                </span>
                <button
                  type="button"
                  onClick={() => setShowPlateSettings((v) => !v)}
                  className={`flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full border transition ${
                    showPlateSettings
                      ? "bg-cyan-500/20 border-cyan-500/40 text-cyan-200"
                      : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
                  }`}
                >
                  <SlidersHorizontal className="w-3 h-3" />
                  Ajustes
                </button>
              </div>
            </div>

            {loadingPrinters ? (
              <Skeleton className="h-10 w-full rounded-xl bg-slate-800" />
            ) : (
              <select
                value={printerId}
                onChange={(e) => setPrinterId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-cyan-400"
              >
                <option value="">Selecionar impressora...</option>
                {printers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} — {p.brand} {p.model}
                  </option>
                ))}
              </select>
            )}

            {/* 3 Perfis rápidos */}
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
                      {String(pr.gap).replace(".", ",")} mm
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Ajustes avançados (recolhidos por padrão p/ tela limpa!) */}
            {showPlateSettings && (
              <div className="space-y-2.5 pt-2 border-t border-slate-800">
                <div className="flex items-center gap-1.5 flex-wrap">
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
                          : "bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {qp.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {[
                    { label: "X (mm)", value: plateW, placeholder: String(effW), set: setPlateW },
                    { label: "Y (mm)", value: plateD, placeholder: String(effD), set: setPlateD },
                    { label: "Z (mm)", value: plateH, placeholder: String(effH), set: setPlateH },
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
                        className="w-full bg-slate-950 border border-slate-700 text-white rounded-xl px-2.5 py-1.5 text-xs font-mono focus:outline-none focus:border-cyan-400"
                      />
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2.5">
                    <label className="text-[11px] text-slate-400 flex items-center gap-1.5">
                      Folga
                      <input
                        type="number"
                        min={1}
                        max={10}
                        step={0.5}
                        value={gap}
                        onChange={(e) => setGap(Math.max(1, Number(e.target.value) || 1))}
                        className="w-14 bg-slate-950 border border-slate-700 text-white rounded-lg px-1.5 py-1 text-xs font-mono"
                      />
                    </label>
                    <label className="text-[11px] text-slate-400 flex items-center gap-1.5">
                      Borda
                      <input
                        type="number"
                        min={0.5}
                        max={10}
                        step={0.5}
                        value={margin}
                        onChange={(e) => setMargin(Math.max(0.5, Number(e.target.value) || 0.5))}
                        className="w-14 bg-slate-950 border border-slate-700 text-white rounded-lg px-1.5 py-1 text-xs font-mono"
                      />
                    </label>
                  </div>

                  <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-lg p-0.5 text-[10px]">
                    <button
                      type="button"
                      onClick={() => setAngleMode("free")}
                      className={`px-2 py-1 rounded-md font-semibold transition ${
                        angleMode === "free"
                          ? "bg-cyan-500/20 text-cyan-300"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      360°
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
                      90°
                    </button>
                  </div>
                </div>

                {printer && (
                  <button
                    type="button"
                    onClick={savePlate}
                    disabled={savingPlate}
                    className="text-[11px] text-cyan-400 hover:text-cyan-300 flex items-center gap-1 font-semibold"
                  >
                    <Ruler className="w-3 h-3" />
                    {savingPlate ? "Salvando..." : "Salvar medida na impressora"}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* 2. Modelos */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4 space-y-2.5 h-fit">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-white flex items-center gap-1.5">
                <Upload className="w-4 h-4 text-cyan-400" /> Modelos ({models.length})
              </p>
              {models.length > 0 && (
                <button
                  type="button"
                  onClick={clearAllModels}
                  className="text-[11px] text-slate-400 hover:text-rose-400 flex items-center gap-1 transition"
                >
                  <Trash2 className="w-3 h-3" />
                  Limpar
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
              className={`w-full border-2 border-dashed rounded-2xl p-3.5 text-center text-xs transition cursor-pointer ${
                isDragOver
                  ? "border-cyan-400 bg-cyan-500/10 text-cyan-200"
                  : "border-slate-700 hover:border-cyan-500 text-slate-300 bg-slate-950/30"
              }`}
            >
              <p className="font-semibold">
                {isDragOver ? "Solte os arquivos aqui" : "Arraste STLs aqui ou clique"}
              </p>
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
                Lendo modelos... ({parsingCount})
              </p>
            )}

            {models.length > 0 && (
              <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
                {models.map((m) => {
                  const s = sized(m);
                  const plateIdx = plateIndexByModelId.get(m.id);
                  const isSelected = selectedIdSet.has(m.id);
                  const isLocked = lockedIdSet.has(m.id);
                  return (
                    <div
                      key={m.id}
                      onClick={(e) => {
                        if (plateIdx !== undefined) {
                          setActivePlateIdx(plateIdx);
                          if (e.shiftKey) {
                            setSelectedIds((prev) =>
                              prev.includes(m.id) ? prev.filter((x) => x !== m.id) : [...prev, m.id]
                            );
                          } else {
                            setSelectedIds([m.id]);
                          }
                        }
                      }}
                      title={m.name}
                      className={`flex items-center gap-2 text-xs border rounded-xl px-2.5 py-1.5 transition cursor-pointer ${
                        isSelected
                          ? "bg-cyan-500/10 border-cyan-500/40"
                          : "bg-slate-950/60 border-slate-800 hover:border-slate-700"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="font-bold text-white truncate">{m.patient}</p>
                          {(m.teeth || m.arch) && (
                            <span
                              className={`text-[9px] px-1.5 py-0.2 rounded font-mono font-bold border ${
                                m.arch === "INF"
                                  ? "bg-violet-500/15 text-violet-300 border-violet-500/30"
                                  : "bg-sky-500/15 text-sky-300 border-sky-500/30"
                              }`}
                            >
                              {m.arch && m.teeth ? `${m.arch} · ${m.teeth}` : m.teeth || m.arch}
                            </span>
                          )}
                          {m.workType && (() => {
                            const b = getWorkTypeBadgeInfo(m.workType);
                            return (
                              <span className={`text-[9px] px-1.5 py-0.2 rounded font-semibold border ${b.badgeClass}`}>
                                {b.label}
                              </span>
                            );
                          })()}
                          {plateIdx !== undefined && multiResult && multiResult.plates.length > 1 && (
                            <span className="text-[9px] px-1.5 py-0.2 rounded font-bold bg-cyan-500/15 text-cyan-300">
                              M{plateIdx + 1}
                            </span>
                          )}
                          {isLocked && <Lock className="w-2.5 h-2.5 text-amber-400" />}
                        </div>
                      </div>
                      {s ? (
                        <span className="text-slate-400 shrink-0 text-[10px] font-mono">
                          {fmtMm(s.w)}×{fmtMm(s.d)}
                        </span>
                      ) : m.error ? (
                        <span className="text-rose-300 text-[10px] shrink-0">erro</span>
                      ) : m.parsing ? (
                        <span className="text-slate-500 text-[10px] shrink-0">...</span>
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
                            className="w-11 bg-slate-900 border border-slate-700 text-white rounded-lg px-1 py-0.5 text-[11px]"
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
                            className="w-11 bg-slate-900 border border-slate-700 text-white rounded-lg px-1 py-0.5 text-[11px]"
                          />
                        </span>
                      )}

                      {trianglesById.current.has(m.id) && (
                        <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => alignModelStraight(m.id)}
                            className="text-slate-400 hover:text-emerald-400 p-1 rounded hover:bg-slate-800 transition"
                            title="Nivelar base na chapa"
                          >
                            <Compass className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => flipModel(m.id)}
                            className="text-slate-400 hover:text-amber-400 p-1 rounded hover:bg-slate-800 transition"
                            title="Virar 180°"
                          >
                            <RotateCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => downloadSingleModel(m.id, m.name)}
                            className="text-slate-400 hover:text-cyan-400 p-1 rounded hover:bg-slate-800 transition"
                            title="Baixar STL individual"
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
                        title="Remover"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            {missingCount > 0 && (
              <p className="text-[11px] text-amber-300">{missingCount} sem medida.</p>
            )}
          </div>
        </div>

        {/* Bancada Interativa 2D / 3D */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
          {/* Topo único: Mesas + 2D/3D + Ferramentas */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-0.5 bg-slate-950 border border-slate-800 rounded-full p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setViewMode("2d")}
                  className={`flex items-center gap-1 px-3 py-1 rounded-full font-bold transition ${
                    viewMode === "2d"
                      ? "bg-cyan-500 text-slate-950"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  2D
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("3d")}
                  className={`flex items-center gap-1 px-3 py-1 rounded-full font-bold transition ${
                    viewMode === "3d"
                      ? "bg-cyan-500 text-slate-950"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  3D
                </button>
              </div>

              {multiResult && multiResult.plates.length > 0 && (
                <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-full p-0.5">
                  {multiResult.plates.map((pl, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setActivePlateIdx(idx);
                        setSelectedIds([]);
                      }}
                      className={`px-3 py-1 rounded-full text-[11px] font-bold transition ${
                        idx === activePlateIdx
                          ? "bg-white text-slate-950"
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
                onClick={() => {
                  setDrawMode((prev) => {
                    const next = !prev;
                    if (next) setSelectedIds([]);
                    return next;
                  });
                }}
                className={`rounded-full text-[11px] h-8 px-3 gap-1 font-bold transition ${
                  drawMode
                    ? "bg-rose-500 hover:bg-rose-400 border-rose-400 text-white shadow-sm"
                    : exclusionZones.length > 0
                    ? "border-rose-500/50 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                    : "border-rose-500/35 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
                }`}
                title="Desenhar áreas sem luz UV na chapa onde nenhum modelo deve ficar"
              >
                <Pencil className="w-3.5 h-3.5" />
                Desenhar{exclusionZones.length > 0 ? ` (${exclusionZones.length})` : ""}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => executePacking("turbo", true)}
                disabled={packing || models.length === 0}
                className="rounded-full border-cyan-500/40 bg-cyan-500/10 text-cyan-300 hover:bg-cyan-500/20 text-[11px] h-8 px-3 gap-1 font-bold"
                title="Otimizar ainda mais o encaixe"
              >
                <Zap className="w-3.5 h-3.5" />
                Turbo
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setRepackNonce((n) => n + 1)}
                disabled={packing || models.length === 0}
                className="rounded-full border-slate-700 text-slate-200 hover:bg-slate-800 text-[11px] h-8 px-3 gap-1"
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
              >
                <AlignCenter className="w-3.5 h-3.5" />
                Centralizar
              </Button>
            </div>
          </div>

          {/* Barra compacta do modo Desenhar (marcar pontos sem luz UV na chapa) */}
          {drawMode && (
            <div className="flex flex-wrap items-center justify-between gap-2 bg-rose-950/35 border border-rose-500/40 rounded-xl px-3 py-2 text-[11px]">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-bold text-rose-200 mr-1">Área sem UV:</span>
                <button
                  type="button"
                  onClick={() => setDrawTool("freehand")}
                  className={`flex items-center gap-1 px-2.5 py-1 rounded-full font-semibold transition border ${
                    drawTool === "freehand"
                      ? "bg-rose-500 text-white border-rose-400"
                      : "bg-slate-950/80 text-slate-300 border-slate-700 hover:text-white"
                  }`}
                  title="Desenhar livremente ou circular uma região"
                >
                  <Pencil className="w-3 h-3" />
                  Livre
                </button>
                <button
                  type="button"
                  onClick={() => setDrawTool("circle")}
                  className={`flex items-center gap-1 px-2.5 py-1 rounded-full font-semibold transition border ${
                    drawTool === "circle"
                      ? "bg-rose-500 text-white border-rose-400"
                      : "bg-slate-950/80 text-slate-300 border-slate-700 hover:text-white"
                  }`}
                  title="Clicar no centro e arrastar para marcar um círculo exato"
                >
                  <Circle className="w-3 h-3" />
                  Círculo
                </button>
                <button
                  type="button"
                  onClick={() => setDrawTool("eraser")}
                  className={`flex items-center gap-1 px-2.5 py-1 rounded-full font-semibold transition border ${
                    drawTool === "eraser"
                      ? "bg-amber-500 text-slate-950 border-amber-400"
                      : "bg-slate-950/80 text-slate-300 border-slate-700 hover:text-white"
                  }`}
                  title="Apagar áreas desenhadas"
                >
                  <Eraser className="w-3 h-3" />
                  Borracha
                </button>

                {drawTool !== "eraser" && (
                  <div className="flex items-center gap-0.5 bg-slate-950/80 border border-slate-800 rounded-full p-0.5 ml-1">
                    {[
                      { label: "P", mm: 4 },
                      { label: "M", mm: 8 },
                      { label: "G", mm: 14 },
                    ].map((sz) => (
                      <button
                        key={sz.label}
                        type="button"
                        onClick={() => setDrawBrushMm(sz.mm)}
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition ${
                          drawBrushMm === sz.mm
                            ? "bg-rose-500/30 text-rose-200"
                            : "text-slate-400 hover:text-white"
                        }`}
                        title={`Espessura ${sz.mm} mm`}
                      >
                        {sz.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (exclusionZones.length === 0) return;
                    handleExclusionZonesChange(exclusionZones.slice(0, -1));
                  }}
                  disabled={exclusionZones.length === 0}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-950/80 border border-slate-700 text-slate-300 hover:text-white disabled:opacity-40 font-semibold transition"
                  title="Desfazer último traço"
                >
                  <Undo2 className="w-3 h-3" />
                  Desfazer
                </button>
                <button
                  type="button"
                  onClick={() => handleExclusionZonesChange([])}
                  disabled={exclusionZones.length === 0}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-950/80 border border-slate-700 text-slate-300 hover:text-rose-300 disabled:opacity-40 font-semibold transition"
                  title="Limpar todas as áreas bloqueadas desta impressora"
                >
                  <Trash2 className="w-3 h-3" />
                  Limpar
                </button>
                <button
                  type="button"
                  onClick={() => setDrawMode(false)}
                  className="flex items-center gap-1 px-3 py-1 rounded-full bg-white text-slate-950 hover:bg-slate-200 font-bold transition"
                >
                  <Check className="w-3 h-3" />
                  Pronto
                </button>
              </div>
            </div>
          )}

          {/* Barra de progresso */}
          {packing && (
            <div className="space-y-1 bg-slate-950/70 border border-cyan-500/30 rounded-xl px-3 py-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-cyan-300 font-semibold flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 animate-pulse" />
                  {packStage || "Organizando mesa..."}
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

          {!activePlate && !drawMode && exclusionZones.length === 0 ? (
            <div className="text-center py-12 text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl bg-slate-950/30">
              Adicione STLs acima para montar a mesa ou clique em Desenhar para marcar pontos sem UV.
            </div>
          ) : (
            <>
              {/* Faixa compacta de resumo */}
              {activePlate && (
                <div className="flex items-center justify-between gap-2 text-[11px] flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-bold flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {activePlate.placed.length} modelos
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-200 font-semibold">
                      {Math.round(activePlate.utilization * 100)}% área
                    </span>
                    {exclusionZones.length > 0 && (
                      <span className="px-2.5 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-rose-300 font-bold">
                        {exclusionZones.length} {exclusionZones.length === 1 ? "área sem UV" : "áreas sem UV"}
                      </span>
                    )}
                    {maxZ > 0 && (
                      <span className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-purple-500/15 border border-purple-500/30 text-purple-300 font-bold">
                        <Clock className="w-3 h-3 text-purple-400" />
                        Fim {printEstimate.formattedCompletion} ({printEstimate.formattedDuration})
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={copyMap}
                    className="text-[11px] text-slate-400 hover:text-white flex items-center gap-1 transition"
                    title="Copiar lista da mesa"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? "Copiado" : "Copiar"}
                  </button>
                </div>
              )}

              {/* Alerta de colisão, saída da borda ou invasão de área sem UV */}
              {hasAnyConflict && (
                <div className="flex items-center gap-2 text-xs text-rose-200 bg-rose-950/60 border border-rose-500/40 rounded-xl px-3 py-2">
                  <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>
                    {collisions.excludedIds.size > 0 && `${collisions.excludedIds.size} em área sem UV. `}
                    {collisions.collidingIds.size > 0 && `${collisions.collidingIds.size} encostando. `}
                    {collisions.outOfBoundsIds.size > 0 && `${collisions.outOfBoundsIds.size} fora da borda. `}
                    Ajuste as peças em vermelho ou clique em Reorganizar.
                  </span>
                </div>
              )}

              {multiResult && multiResult.unplaceable.length > 0 && (
                <div className="flex items-center gap-2 text-xs text-amber-200 bg-amber-950/40 border border-amber-500/40 rounded-xl px-3 py-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    Sem espaço livre na chapa ({effW}×{effD} mm):{" "}
                    {multiResult.unplaceable.map((u) => labelById.get(u.id) || u.label).join(", ")}
                  </span>
                </div>
              )}

              {heightWarn && (
                <p className="text-[11px] text-rose-300 flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Altura {fmtMm(maxZ)} excede Z ({fmtMm(effH)}).
                </p>
              )}

              {/* Canvas Interativo 2D / 3D */}
              <PlateCanvas
                viewMode={viewMode}
                plateW={effW}
                plateD={effD}
                gap={gap}
                margin={margin}
                placed={activePlate?.placed || []}
                trianglesById={trianglesById.current}
                displayLabelById={displayLabelById}
                fullLabelById={fullLabelById}
                lockedIds={lockedIdSet}
                selectedIds={selectedIdSet}
                collisions={collisions}
                maxModelZ={maxZ}
                exclusionZones={exclusionZones}
                drawMode={drawMode}
                drawTool={drawTool}
                drawBrushMm={drawBrushMm}
                onExclusionZonesChange={handleExclusionZonesChange}
                onSelectIds={setSelectedIds}
                onMovePieces={handleMovePieces}
                onRotatePiece={handleRotatePiece}
                onRotatePiecesZ={handleRotatePiecesZ}
                onTiltPieces3D={handleTiltPieces3D}
                onToggleLockIds={handleToggleLockIds}
                onRemovePieces={removeModels}
              />

              {/* Lista limpa dos modelos na mesa */}
              {activePlate && activePlate.placed.length > 0 && (
              <ol className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 text-[11px] text-slate-300">
                {activePlate.placed.map((p, i) => {
                  const isSelected = selectedIdSet.has(p.id);
                  const isLocked = lockedIdSet.has(p.id);
                  const hasErr =
                    collisions.collidingIds.has(p.id) ||
                    collisions.outOfBoundsIds.has(p.id) ||
                    collisions.excludedIds.has(p.id);
                  const pillName = displayLabelById.get(p.id) || p.label;
                  const fullName = fullLabelById.get(p.id) || pillName;
                  return (
                    <li
                      key={p.id}
                      onClick={(e) => {
                        if (e.shiftKey) {
                          setSelectedIds((prev) =>
                            prev.includes(p.id) ? prev.filter((x) => x !== p.id) : [...prev, p.id]
                          );
                        } else {
                          setSelectedIds([p.id]);
                        }
                      }}
                      className={`flex items-center gap-2 px-2.5 py-1.5 rounded-xl cursor-pointer transition border ${
                        isSelected
                          ? "bg-cyan-500/15 border-cyan-500/40"
                          : hasErr
                          ? "bg-rose-950/40 border-rose-500/40"
                          : "bg-slate-950/50 border-slate-800/80 hover:border-slate-700"
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ background: hasErr ? "#fb7185" : PLATE_COLORS[i % PLATE_COLORS.length] }}
                      />
                      <span className="font-bold text-white truncate flex-1" title={fullName}>
                        {pillName}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleLockIds([p.id]);
                        }}
                        className={`p-0.5 rounded transition ${
                          isLocked ? "text-amber-400" : "text-slate-500 hover:text-slate-200"
                        }`}
                        title={isLocked ? "Destravar" : "Travar"}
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
                        title="Remover da mesa"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </li>
                  );
                })}
              </ol>
              )}
            </>
          )}
        </div>
      </div>

      {/* Modal Comanda Térmica Bematech MP-4200 TH (80 mm) & A4 com desenho real da mesa */}
      <ThermalReceiptModal
        open={worksheetOpen}
        onOpenChange={setWorksheetOpen}
        printerName={printer?.name || `${effW}×${effD} mm`}
        plateW={effW}
        plateD={effD}
        margin={margin}
        plateIndex={activePlateIdx}
        totalPlates={multiResult?.plates.length || 1}
        utilizationPct={Math.round((activePlate?.utilization || 0) * 100)}
        durationLabel={maxZ > 0 ? printEstimate.formattedDuration : undefined}
        completionLabel={maxZ > 0 ? printEstimate.formattedCompletion : undefined}
        totalLayers={maxZ > 0 ? printEstimate.totalLayers : undefined}
        maxZMm={maxZ > 0 ? maxZ : undefined}
        placed={activePlate?.placed || []}
        modelsMeta={models.map((m) => ({
          id: m.id,
          fileName: m.name,
          patient: m.patient,
          clinic: m.clinic,
          orderCode: m.orderCode,
          teeth: m.teeth,
          arch: m.arch,
          workType: m.workType,
        }))}
        displayLabelById={displayLabelById}
        trianglesById={trianglesById.current}
        linkedBatch={activeLinkedBatch}
        onEnsureSentToQueue={() => sendActivePlateToQueue({ reuseExisting: true })}
      />
    </AppShell>
  );
}
