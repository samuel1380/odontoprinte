"use client";

import React, { useEffect, useMemo, useState } from "react";
import type { PlacedItem } from "@/lib/plate-nesting";
import {
  buildThermalReceiptHtml,
  compactPatientDisplayName,
  flattenReceiptPieces,
  formatReceiptToothBadge,
  groupPlateItemsByPatient,
  printReceiptHtml,
  renderMonochromePlateMapDataUrl,
  suggestReceiptVisualMode,
  THERMAL_TOOTH_PHOTO_PX,
  type ReceiptModelMeta,
  type ReceiptVisualMode,
  type ThermalReceiptData,
} from "@/lib/plate-receipt";
import {
  renderToothAnatomyDataUrl,
  renderToothAnatomyRgba,
  TOOTH_CAMERA_PRESETS,
  type RenderedToothImage,
  type ToothCameraPreset,
} from "@/lib/tooth-anatomy-render";
import {
  isWebSerialSupported,
  pickAnySerialPortAndPrint,
  printDirectToBematechUsb,
  renderThermalReceiptCanvases,
} from "@/lib/bematech-usb";
import { buildMesaQrUrl } from "@/lib/mesa-qr";
import { generateQRCodeSvg } from "@/lib/qrcode";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  Printer,
  FileText,
  Receipt,
  QrCode,
  RotateCw,
  Check,
  Usb,
  ScanLine,
  Send,
  Camera,
  LayoutGrid,
} from "lucide-react";

const LS_RESIN = "odontoprint:receipt_resin";
const LS_OPERATOR = "odontoprint:receipt_operator";

export interface LinkedQueueBatchInfo {
  batchId: string;
  batchNumber: number | null;
  batchName: string;
}

export interface ThermalReceiptModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  printerName: string;
  plateW: number;
  plateD: number;
  margin: number;
  plateIndex: number;
  totalPlates: number;
  utilizationPct: number;
  durationLabel?: string;
  completionLabel?: string;
  totalLayers?: number;
  maxZMm?: number;
  placed: PlacedItem[];
  modelsMeta: ReceiptModelMeta[];
  displayLabelById: Map<string, string>;
  trianglesById?: Map<string, Float32Array>;
  linkedBatch?: LinkedQueueBatchInfo | null;
  onEnsureSentToQueue?: () => Promise<LinkedQueueBatchInfo | null>;
}

export function ThermalReceiptModal({
  open,
  onOpenChange,
  printerName,
  plateW,
  plateD,
  margin,
  plateIndex,
  totalPlates,
  utilizationPct,
  durationLabel,
  completionLabel,
  totalLayers,
  maxZMm,
  placed,
  modelsMeta,
  displayLabelById,
  trianglesById,
  linkedBatch,
  onEnsureSentToQueue,
}: ThermalReceiptModalProps) {
  const [paperFormat, setPaperFormat] = useState<"80mm" | "a4">("80mm");
  const [ticketOrientation, setTicketOrientation] = useState<"landscape" | "portrait">("landscape");
  const [visualMode, setVisualMode] = useState<ReceiptVisualMode>("map");
  const [cameraPreset, setCameraPreset] = useState<ToothCameraPreset>("occlusal34");
  const [includeQr, setIncludeQr] = useState<boolean>(true);
  const [autoSendToQueue, setAutoSendToQueue] = useState<boolean>(true);
  const [sendingQueueNow, setSendingQueueNow] = useState<boolean>(false);
  const [resin, setResin] = useState<string>("");
  const [operator, setOperator] = useState<string>("");
  const [notes, setNotes] = useState<string>("");
  const [printing, setPrinting] = useState<boolean>(false);
  const [usbPrinting, setUsbPrinting] = useState<boolean>(false);
  const [usbProgress, setUsbProgress] = useState<number>(0);
  const [webSerialReady, setWebSerialReady] = useState<boolean>(false);
  const [printedAt, setPrintedAt] = useState<Date>(() => new Date());
  const [thermalPreviewUrl, setThermalPreviewUrl] = useState<string | null>(null);
  const [paperLengthCm, setPaperLengthCm] = useState<number | null>(null);

  // Carrega preferências salvas do técnico / laboratório
  useEffect(() => {
    if (typeof window === "undefined") return;
    setWebSerialReady(isWebSerialSupported());
    const savedResin = localStorage.getItem(LS_RESIN);
    const savedOp = localStorage.getItem(LS_OPERATOR);
    if (savedResin) setResin(savedResin);
    if (savedOp) setOperator(savedOp);
  }, []);

  // Atualiza data/hora toda vez que o modal abre
  useEffect(() => {
    if (open) setPrintedAt(new Date());
  }, [open]);

  const updateResin = (val: string) => {
    setResin(val);
    if (typeof window !== "undefined") localStorage.setItem(LS_RESIN, val);
  };

  const updateOperator = (val: string) => {
    setOperator(val);
    if (typeof window !== "undefined") localStorage.setItem(LS_OPERATOR, val);
  };

  const metaById = useMemo(() => {
    const m = new Map<string, ReceiptModelMeta>();
    for (const item of modelsMeta) m.set(item.id, item);
    return m;
  }, [modelsMeta]);

  const { groups: patientGroups, mapNumberById } = useMemo(
    () => groupPlateItemsByPatient(placed, metaById, displayLabelById),
    [placed, metaById, displayLabelById]
  );

  const flatPieces = useMemo(() => flattenReceiptPieces(patientGroups), [patientGroups]);

  const suggestedVisualMode = useMemo(
    () => suggestReceiptVisualMode(placed, metaById),
    [placed, metaById]
  );

  // Ao abrir o modal, seleciona automaticamente "Fotos 3D" para mesas de dentes de resina e "Sombra" para modelos
  useEffect(() => {
    if (open) {
      setVisualMode(suggestedVisualMode);
    }
  }, [open, suggestedVisualMode]);

  // Fotos 3D ditherizadas (160×160 1-bit) p/ impressora térmica Bematech 80 mm
  const toothThermalById = useMemo(() => {
    const out = new Map<string, RenderedToothImage>();
    if (!open || visualMode === "map" || !trianglesById) return out;
    for (const p of placed) {
      const tris = trianglesById.get(p.id);
      if (!tris || tris.length < 9) continue;
      const rendered = renderToothAnatomyRgba(tris, {
        size: THERMAL_TOOTH_PHOTO_PX,
        mode: "thermal",
        preset: cameraPreset,
      });
      if (rendered.hasContent) {
        out.set(p.id, rendered);
      }
    }
    return out;
  }, [open, visualMode, trianglesById, placed, cameraPreset]);

  // Fotos 3D em cinza suave (240×240 PNG) p/ versão A4 e prévia em tela
  const toothImageById = useMemo(() => {
    const out = new Map<string, string>();
    if (!open || visualMode === "map" || !trianglesById) return out;
    for (const p of placed) {
      const tris = trianglesById.get(p.id);
      if (!tris || tris.length < 9) continue;
      const url = renderToothAnatomyDataUrl(tris, {
        size: 240,
        mode: "grayscale",
        preset: cameraPreset,
      });
      if (url) out.set(p.id, url);
    }
    return out;
  }, [open, visualMode, trianglesById, placed, cameraPreset]);

  // Desenho da mesa em PNG p/ versão A4 e fallback
  const mapImageDataUrl = useMemo(() => {
    if (!open || placed.length === 0 || visualMode === "photos") return null;
    return renderMonochromePlateMapDataUrl({
      plateW,
      plateD,
      margin,
      placed,
      displayLabelById,
      mapNumberById,
      rotateVertical: false,
    });
  }, [open, visualMode, plateW, plateD, margin, placed, displayLabelById, mapNumberById]);

  const siteOrigin =
    typeof window !== "undefined" ? window.location.origin : "https://odontoprint.app";

  const qrTargetUrl = useMemo(
    () => buildMesaQrUrl(siteOrigin, linkedBatch?.batchId),
    [siteOrigin, linkedBatch?.batchId]
  );

  const previewQrSvg = useMemo(
    () => (includeQr ? generateQRCodeSvg(qrTargetUrl, 116) : ""),
    [includeQr, qrTargetUrl]
  );

  const buildReceiptPayload = (
    now: Date,
    batchOverride?: LinkedQueueBatchInfo | null
  ): ThermalReceiptData => {
    const effBatch = batchOverride !== undefined ? batchOverride : linkedBatch;
    return {
      printedAt: now,
      printerName,
      plateW,
      plateD,
      margin,
      plateIndex,
      totalPlates,
      utilizationPct,
      durationLabel,
      completionLabel,
      totalLayers,
      maxZMm,
      operator,
      resin,
      notes,
      totalPieces: placed.length,
      patientGroups,
      placed,
      displayLabelById,
      mapNumberById,
      mapImageDataUrl,
      mapRotatedVertical: false,
      visualMode,
      toothImageById,
      toothThermalById,
      ticketOrientation,
      paperFormat,
      includeQrCode: includeQr,
      qrTargetUrl: buildMesaQrUrl(siteOrigin, effBatch?.batchId),
      batchNumber: effBatch?.batchNumber ?? null,
      hasLinkedBatch: Boolean(effBatch?.batchId),
    };
  };

  // Gera prévia exata em 203 dpi (100% fiel ao bitmap enviado à Bematech MP-4200 TH!)
  useEffect(() => {
    if (!open || paperFormat !== "80mm" || placed.length === 0) {
      setThermalPreviewUrl(null);
      setPaperLengthCm(null);
      return;
    }
    let cancelled = false;
    const payload: ThermalReceiptData = {
      printedAt,
      printerName,
      plateW,
      plateD,
      margin,
      plateIndex,
      totalPlates,
      utilizationPct,
      durationLabel,
      completionLabel,
      totalLayers,
      maxZMm,
      operator,
      resin,
      notes,
      totalPieces: placed.length,
      patientGroups,
      placed,
      displayLabelById,
      mapNumberById,
      mapImageDataUrl,
      mapRotatedVertical: false,
      visualMode,
      toothImageById,
      toothThermalById,
      ticketOrientation,
      paperFormat: "80mm",
      includeQrCode: includeQr,
      qrTargetUrl,
      batchNumber: linkedBatch?.batchNumber ?? null,
      hasLinkedBatch: Boolean(linkedBatch?.batchId),
    };
    renderThermalReceiptCanvases(payload)
      .then(({ previewCanvas, printCanvas }) => {
        if (!cancelled) {
          setThermalPreviewUrl(previewCanvas.toDataURL("image/png"));
          // 8 dots = 1 mm na cabeça térmica 203 dpi -> comprimento real aproximado em cm
          setPaperLengthCm(Math.round(printCanvas.height / 8) / 10);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setThermalPreviewUrl(null);
          setPaperLengthCm(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    open,
    paperFormat,
    printedAt,
    printerName,
    plateW,
    plateD,
    margin,
    plateIndex,
    totalPlates,
    utilizationPct,
    durationLabel,
    completionLabel,
    totalLayers,
    maxZMm,
    operator,
    resin,
    notes,
    placed,
    patientGroups,
    displayLabelById,
    mapNumberById,
    mapImageDataUrl,
    visualMode,
    toothImageById,
    toothThermalById,
    ticketOrientation,
    includeQr,
    qrTargetUrl,
    linkedBatch,
  ]);

  const resolveBatchBeforePrint = async (): Promise<LinkedQueueBatchInfo | null> => {
    if (linkedBatch) return linkedBatch;
    if (includeQr && autoSendToQueue && onEnsureSentToQueue) {
      const created = await onEnsureSentToQueue();
      return created;
    }
    return null;
  };

  const handleManualSendToQueueNow = async () => {
    if (!onEnsureSentToQueue) return;
    setSendingQueueNow(true);
    try {
      await onEnsureSentToQueue();
    } finally {
      setSendingQueueNow(false);
    }
  };

  const handlePrintDirectUsb = async (anyPort = false) => {
    if (placed.length === 0) return;
    setUsbPrinting(true);
    setUsbProgress(2);
    try {
      const activeBatch = await resolveBatchBeforePrint();
      const now = new Date();
      setPrintedAt(now);
      const payload = buildReceiptPayload(now, activeBatch);
      if (anyPort) {
        await pickAnySerialPortAndPrint(payload, (pct) => setUsbProgress(pct));
      } else {
        await printDirectToBematechUsb(payload, { onProgress: (pct) => setUsbProgress(pct) });
      }
      toast.success(
        activeBatch
          ? "Comanda impressa com QR Honeywell vinculado à mesa na Fila!"
          : "Comanda impressa 100% na Bematech com corte automático!"
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Erro na impressão USB direta.";
      if (!/cancel|No port selected/i.test(msg)) {
        toast.error(msg);
      }
    } finally {
      setUsbPrinting(false);
      setUsbProgress(0);
    }
  };

  const handlePrint = async () => {
    if (placed.length === 0) return;
    setPrinting(true);
    try {
      const activeBatch = await resolveBatchBeforePrint();
      const now = new Date();
      setPrintedAt(now);
      const payload = buildReceiptPayload(now, activeBatch);
      let preRenderedThermalImageUrl: string | null = null;
      if (paperFormat === "80mm") {
        const { printCanvas } = await renderThermalReceiptCanvases(payload);
        preRenderedThermalImageUrl = printCanvas.toDataURL("image/png");
      }
      const html = buildThermalReceiptHtml(payload, { preRenderedThermalImageUrl });
      await printReceiptHtml(html);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Erro ao abrir a impressão.");
    } finally {
      setPrinting(false);
    }
  };

  const dateStr = printedAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  const timeStr = printedAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const plateBadge =
    totalPlates > 1 ? `MESA ${plateIndex + 1}/${totalPlates}` : `MESA ${plateIndex + 1}`;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-5xl"
      title={`Comanda — ${printerName}`}
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-1">
        {/* Coluna Esquerda: Configurações enxutas */}
        <div className="lg:col-span-4 space-y-3 text-xs">
          {/* Formato */}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setPaperFormat("80mm")}
              className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold transition ${
                paperFormat === "80mm"
                  ? "bg-cyan-500/20 border-cyan-400 text-cyan-200"
                  : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
              }`}
            >
              <Receipt className="w-3.5 h-3.5" />
              80 mm
            </button>
            <button
              type="button"
              onClick={() => setPaperFormat("a4")}
              className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold transition ${
                paperFormat === "a4"
                  ? "bg-cyan-500/20 border-cyan-400 text-cyan-200"
                  : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              A4
            </button>
          </div>

          {/* Orientação */}
          {paperFormat === "80mm" && (
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setTicketOrientation("landscape")}
                className={`flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-xl border text-[11px] font-bold transition ${
                  ticketOrientation === "landscape"
                    ? "bg-emerald-500/20 border-emerald-400 text-emerald-200"
                    : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
                }`}
              >
                <RotateCw className="w-3 h-3" />
                Deitada
              </button>
              <button
                type="button"
                onClick={() => setTicketOrientation("portrait")}
                className={`flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-xl border text-[11px] font-bold transition ${
                  ticketOrientation === "portrait"
                    ? "bg-cyan-500/20 border-cyan-400 text-cyan-200"
                    : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
                }`}
              >
                Em pé
              </button>
            </div>
          )}

          {/* Modo visual: Sombra da mesa vs. Fotos 3D da anatomia (dentes de resina) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400">
              <span>Visual das peças</span>
              {suggestedVisualMode !== "map" && (
                <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 border border-indigo-400/40 text-indigo-200 normal-case tracking-normal">
                  Auto: Dentes 3D
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1">
              <button
                type="button"
                onClick={() => setVisualMode("map")}
                className={`flex items-center justify-center gap-1 px-2 py-1.5 rounded-xl border text-[11px] font-bold transition ${
                  visualMode === "map"
                    ? "bg-cyan-500/20 border-cyan-400 text-cyan-200"
                    : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
                }`}
              >
                <LayoutGrid className="w-3 h-3 shrink-0" />
                Sombra
              </button>
              <button
                type="button"
                onClick={() => setVisualMode("photos")}
                className={`flex items-center justify-center gap-1 px-2 py-1.5 rounded-xl border text-[11px] font-bold transition ${
                  visualMode === "photos"
                    ? "bg-indigo-500/25 border-indigo-400 text-indigo-100"
                    : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
                }`}
              >
                <Camera className="w-3 h-3 shrink-0" />
                Fotos 3D
              </button>
              <button
                type="button"
                onClick={() => setVisualMode("both")}
                className={`flex items-center justify-center gap-1 px-2 py-1.5 rounded-xl border text-[11px] font-bold transition ${
                  visualMode === "both"
                    ? "bg-emerald-500/20 border-emerald-400 text-emerald-200"
                    : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
                }`}
              >
                Os dois
              </button>
            </div>

            {visualMode !== "map" && (
              <div className="grid grid-cols-3 gap-1 pt-0.5">
                {(Object.keys(TOOTH_CAMERA_PRESETS) as ToothCameraPreset[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setCameraPreset(key)}
                    className={`px-2 py-1 rounded-lg border text-[10px] font-bold transition ${
                      cameraPreset === key
                        ? "bg-slate-800 border-indigo-400/70 text-white"
                        : "bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {TOOTH_CAMERA_PRESETS[key].label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Resina + Operador */}
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={resin}
              onChange={(e) => updateResin(e.target.value)}
              placeholder="Resina (opcional)"
              className="w-full bg-slate-950 border border-slate-700 text-white rounded-xl px-2.5 py-2 text-xs focus:outline-none focus:border-cyan-400"
            />
            <input
              type="text"
              value={operator}
              onChange={(e) => updateOperator(e.target.value)}
              placeholder="Operador (opcional)"
              className="w-full bg-slate-950 border border-slate-700 text-white rounded-xl px-2.5 py-2 text-xs focus:outline-none focus:border-cyan-400"
            />
          </div>

          {/* Observação */}
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Observação (opcional)"
            className="w-full bg-slate-950 border border-slate-700 text-white rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-cyan-400"
          />

          {/* Vínculo QR + Fila */}
          {includeQr && (
            linkedBatch ? (
              <div className="rounded-xl bg-emerald-950/40 border border-emerald-500/40 px-3 py-2 text-[11px] font-bold text-emerald-300 flex items-center gap-1.5">
                <ScanLine className="w-3.5 h-3.5 shrink-0" />
                QR vinculado{linkedBatch.batchNumber ? ` · Mesa #${linkedBatch.batchNumber}` : " à Fila"}
              </div>
            ) : onEnsureSentToQueue ? (
              <div className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setAutoSendToQueue((v) => !v)}
                  className="flex items-center gap-2 text-[11px] font-semibold text-cyan-200 text-left"
                >
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                      autoSendToQueue ? "bg-cyan-400 border-cyan-400 text-slate-950" : "border-slate-600"
                    }`}
                  >
                    {autoSendToQueue && <Check className="w-3 h-3 stroke-[3]" />}
                  </span>
                  Enviar p/ Fila ao imprimir
                </button>
                <button
                  type="button"
                  onClick={handleManualSendToQueueNow}
                  disabled={sendingQueueNow}
                  className="shrink-0 flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 text-[10px] font-bold transition disabled:opacity-50"
                >
                  <Send className="w-3 h-3" />
                  {sendingQueueNow ? "..." : "Vincular"}
                </button>
              </div>
            ) : null
          )}

          {/* Toggle QR Code */}
          <button
            type="button"
            onClick={() => setIncludeQr((v) => !v)}
            className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 hover:border-slate-700 transition"
          >
            <span className="flex items-center gap-2 text-slate-200 font-semibold">
              <QrCode className="w-3.5 h-3.5 text-cyan-400" />
              QR Code
            </span>
            <span
              className={`w-4 h-4 rounded flex items-center justify-center border ${
                includeQr ? "bg-cyan-400 border-cyan-400 text-slate-950" : "border-slate-600"
              }`}
            >
              {includeQr && <Check className="w-3 h-3 stroke-[3]" />}
            </span>
          </button>

          {/* Botões de impressão */}
          <div className="space-y-2 pt-1">
            {paperFormat === "80mm" && webSerialReady && (
              <Button
                size="sm"
                onClick={() => handlePrintDirectUsb(false)}
                disabled={usbPrinting || printing || placed.length === 0}
                className="w-full bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black rounded-full h-10 text-xs gap-2 shadow-lg"
              >
                <Usb className="w-4 h-4" />
                {usbPrinting ? `Imprimindo... ${usbProgress}%` : "Imprimir Bematech (USB)"}
              </Button>
            )}

            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant={paperFormat === "80mm" && webSerialReady ? "outline" : "default"}
                onClick={handlePrint}
                disabled={printing || usbPrinting || placed.length === 0}
                className={
                  paperFormat === "80mm" && webSerialReady
                    ? "flex-1 rounded-full h-9 border-slate-700 text-slate-200 hover:bg-slate-800 font-bold text-xs gap-1.5"
                    : "flex-1 bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-black rounded-full h-10 text-xs gap-2 shadow-lg"
                }
              >
                <Printer className="w-4 h-4" />
                {printing
                  ? "Enviando..."
                  : paperFormat === "80mm"
                  ? webSerialReady
                    ? "Windows / PDF"
                    : "Imprimir 80mm"
                  : "Imprimir A4"}
              </Button>
              {paperFormat === "80mm" && webSerialReady && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => handlePrintDirectUsb(true)}
                  disabled={usbPrinting || printing || placed.length === 0}
                  title="Trocar porta COM USB"
                  className="rounded-full h-9 border-slate-700 text-slate-300 hover:bg-slate-800 text-[11px] px-3"
                >
                  COM
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => onOpenChange(false)}
                className="rounded-full h-9 border-slate-700 text-slate-300 text-xs px-3.5"
              >
                Fechar
              </Button>
            </div>
          </div>
        </div>

        {/* Coluna Direita: Prévia */}
        <div className="lg:col-span-8 flex flex-col items-center justify-start bg-slate-950/80 border border-slate-800 rounded-2xl p-4 max-h-[70vh] overflow-y-auto">
          <div className="w-full flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold flex items-center gap-1.5">
              <Receipt className="w-3.5 h-3.5 text-cyan-400" />
              Prévia ({paperFormat === "80mm" ? (ticketOrientation === "landscape" ? "Deitada" : "Em pé") : "A4"})
            </div>
            {paperFormat === "80mm" && paperLengthCm !== null && (
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-[10px] font-bold">
                ~{paperLengthCm.toFixed(1).replace(".", ",")} cm
              </span>
            )}
          </div>

          {paperFormat === "80mm" && thermalPreviewUrl ? (
            <div
              className={`bg-white shadow-2xl rounded-sm border border-slate-300 p-2 ${
                ticketOrientation === "landscape" ? "w-full max-w-[660px]" : "w-[308px]"
              }`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={thermalPreviewUrl}
                alt="Prévia da comanda térmica 80 mm"
                className="w-full h-auto block"
              />
            </div>
          ) : (
            <div
              className={`bg-white text-black shadow-2xl rounded-sm border border-slate-300 p-4 font-sans transition-all ${
                paperFormat === "80mm" ? "w-[300px]" : "w-full max-w-[520px]"
              }`}
            >
              {/* Cabeçalho enxuto: NOME DA IMPRESSORA em destaque (sem logo gigante!) */}
              <div className="bg-black text-white py-2 px-3 rounded-md flex items-center justify-between gap-2">
                <div className="text-lg font-black uppercase leading-none truncate">
                  {printerName}
                </div>
                <span className="text-[11px] font-black border border-white rounded px-2 py-0.5 shrink-0">
                  {plateBadge} · {placed.length} pc
                </span>
              </div>

              {/* Barra resumida: somente FIM (só horário), Data/Hora e Resina */}
              <div className="mt-2 pb-1.5 border-b-2 border-black flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs font-black">
                {completionLabel && <span>FIM: {completionLabel}</span>}
                <span>
                  {dateStr} {timeStr}
                </span>
                {resin.trim() && <span>RESINA: {resin.trim()}</span>}
                {operator.trim() && <span>OP: {operator.trim()}</span>}
              </div>

              {notes.trim() && (
                <div className="mt-2 border border-black rounded px-2 py-1 text-xs font-black">
                  OBS: {notes.trim()}
                </div>
              )}

              {/* Lista resumida de pacientes (apenas no modo Sombra) */}
              {visualMode === "map" && (
                <div className="mt-2 divide-y divide-dotted divide-black">
                  {patientGroups.map((grp) => {
                    const nums = grp.pieces.map((p) => p.mapNumber).join(",");
                    return (
                      <div
                        key={grp.patient}
                        className="py-1 flex items-center justify-between gap-2 text-sm font-black"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-base leading-none">&#9744;</span>
                          <span className="font-mono text-xs shrink-0">#{nums}</span>
                          <span className="truncate">{compactPatientDisplayName(grp.patient)}</span>
                        </div>
                        <span className="bg-black text-white text-xs font-black px-2 py-0.5 rounded shrink-0">
                          {grp.count > 1 ? `×${grp.count}` : "1"}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Grade de cartões com foto 3D da anatomia (modos Fotos 3D e Os dois) */}
              {visualMode !== "map" && flatPieces.length > 0 && (
                <div
                  className={`mt-2.5 grid gap-2 ${
                    paperFormat === "80mm" ? "grid-cols-2" : "grid-cols-3"
                  }`}
                >
                  {flatPieces.map((piece) => {
                    const imgUrl = toothImageById.get(piece.id) || null;
                    const badge = formatReceiptToothBadge(piece.teeth, piece.arch);
                    return (
                      <div
                        key={piece.id}
                        className="border-[1.5px] border-black rounded p-1.5 flex flex-col bg-white"
                      >
                        <div className="flex items-center justify-between gap-1 pb-1 border-b border-black">
                          <span className="font-mono text-[11px] font-black">
                            &#9744; #{piece.mapNumber}
                          </span>
                          {badge && (
                            <span className="bg-black text-white text-[10px] font-black px-1.5 py-0.5 rounded leading-none">
                              {badge}
                            </span>
                          )}
                        </div>
                        <div className="aspect-square w-full flex items-center justify-center my-1 bg-white overflow-hidden">
                          {imgUrl ? (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img
                              src={imgUrl}
                              alt={`Anatomia #${piece.mapNumber}`}
                              className="w-full h-full object-contain block"
                            />
                          ) : (
                            <div className="w-full h-full border border-dashed border-black flex items-center justify-center text-[10px] font-black">
                              SEM 3D
                            </div>
                          )}
                        </div>
                        <div className="pt-1 border-t border-dotted border-black text-center text-[11px] font-black leading-tight truncate">
                          {compactPatientDisplayName(piece.patient)}
                        </div>
                        {piece.orderCode && (
                          <div className="text-center text-[9px] font-bold">
                            OS {piece.orderCode}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Desenho real da mesa em P&B de alto contraste */}
              {visualMode !== "photos" && mapImageDataUrl && (
                <div className="mt-2.5 border-[1.5px] border-black rounded p-1">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={mapImageDataUrl}
                    alt="Desenho da mesa com todos os modelos"
                    className="w-full h-auto block"
                  />
                </div>
              )}

              {/* Checklist resumido + QR Code */}
              <div className="mt-2.5 pt-2 border-t border-dashed border-black flex items-center justify-between gap-3">
                <div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs font-black">
                    <span>&#9744; Retir.</span>
                    <span>&#9744; Lav.</span>
                    <span>&#9744; Cura</span>
                    <span>&#9744; CQ</span>
                  </div>
                  <div className="text-[10px] font-bold mt-1.5">
                    {linkedBatch ? "Bipe QR: 1º Fila · 2º Resina · 3º Fim" : "Bipe QR p/ abrir o sistema"}
                  </div>
                </div>
                {includeQr && previewQrSvg && (
                  <div className="shrink-0" dangerouslySetInnerHTML={{ __html: previewQrSvg }} />
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
