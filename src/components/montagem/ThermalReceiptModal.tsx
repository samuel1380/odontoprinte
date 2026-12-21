"use client";

import React, { useEffect, useMemo, useState } from "react";
import type { PlacedItem } from "@/lib/plate-nesting";
import {
  buildThermalReceiptHtml,
  compactPatientDisplayName,
  groupPlateItemsByPatient,
  printReceiptHtml,
  renderMonochromePlateMapDataUrl,
  type ReceiptModelMeta,
  type ThermalReceiptData,
} from "@/lib/plate-receipt";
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
  linkedBatch,
  onEnsureSentToQueue,
}: ThermalReceiptModalProps) {
  const [paperFormat, setPaperFormat] = useState<"80mm" | "a4">("80mm");
  const [ticketOrientation, setTicketOrientation] = useState<"landscape" | "portrait">("landscape");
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

  // Desenho da mesa em PNG p/ versão A4 e fallback
  const mapImageDataUrl = useMemo(() => {
    if (!open || placed.length === 0) return null;
    return renderMonochromePlateMapDataUrl({
      plateW,
      plateD,
      margin,
      placed,
      displayLabelById,
      mapNumberById,
      rotateVertical: false,
    });
  }, [open, plateW, plateD, margin, placed, displayLabelById, mapNumberById]);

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
      title={`Imprimir Comanda — ${printerName}`}
      description="Comanda resumida deitada para Bematech MP-4200 TH (80 mm): economiza papel e deixa nomes e mesa gigantes."
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-1">
        {/* Coluna Esquerda: Configurações rápidas antes de imprimir */}
        <div className="lg:col-span-4 space-y-3.5 text-xs">
          {/* Formato: Térmica 80mm vs A4 */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Tipo de Impressora
            </label>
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
                Bematech 80mm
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
                Folha A4
              </button>
            </div>
          </div>

          {/* Orientação da Comanda (Deitada padrão p/ economizar papel + letras gigantes!) */}
          {paperFormat === "80mm" && (
            <div className="space-y-1.5">
              <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Orientação da Comanda
              </label>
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
                  Deitada (Padrão)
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
              <p className="text-[10px] text-slate-500">
                <strong>Deitada</strong> gasta metade do papel e deixa a mesa e os nomes bem maiores.
              </p>
            </div>
          )}

          {/* Resina + Operador */}
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Resina (opcional)
              </label>
              <input
                type="text"
                value={resin}
                onChange={(e) => updateResin(e.target.value)}
                placeholder="Ex.: Dental Cinza"
                className="w-full bg-slate-950 border border-slate-700 text-white rounded-xl px-2.5 py-1.5 text-xs focus:outline-none focus:border-cyan-400"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Operador (opcional)
              </label>
              <input
                type="text"
                value={operator}
                onChange={(e) => updateOperator(e.target.value)}
                placeholder="Seu nome"
                className="w-full bg-slate-950 border border-slate-700 text-white rounded-xl px-2.5 py-1.5 text-xs focus:outline-none focus:border-cyan-400"
              />
            </div>
          </div>

          {/* Observação */}
          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Observação para o Setor (opcional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ex.: Urgente entrega 17h / Conferir troquel"
              className="w-full bg-slate-950 border border-slate-700 text-white rounded-xl px-3 py-1.5 text-xs focus:outline-none focus:border-cyan-400"
            />
          </div>

          {/* Status do vínculo da Mesa na Fila (QR Code inteligente p/ leitor Honeywell!) */}
          {includeQr && (
            linkedBatch ? (
              <div className="rounded-xl bg-emerald-950/40 border border-emerald-500/40 p-2.5 text-[10.5px] text-emerald-200 space-y-1">
                <div className="font-bold flex items-center gap-1.5 text-emerald-300">
                  <ScanLine className="w-3.5 h-3.5" />
                  QR Honeywell vinculado à Fila{linkedBatch.batchNumber ? ` (Mesa #${linkedBatch.batchNumber})` : ""}
                </div>
                <p className="text-[10px] text-emerald-200/80 leading-snug">
                  1º bipe → abre esta mesa na Fila · 2º bipe → escolhe resina e inicia ({printerName}) · 3º bipe → finaliza a impressão!
                </p>
              </div>
            ) : onEnsureSentToQueue ? (
              <div className="rounded-xl bg-slate-950 border border-cyan-500/35 p-2.5 space-y-2">
                <button
                  type="button"
                  onClick={() => setAutoSendToQueue((v) => !v)}
                  className="w-full flex items-center justify-between gap-2 text-left"
                >
                  <span className="flex items-center gap-1.5 text-[11px] font-bold text-cyan-200">
                    <ScanLine className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    Enviar mesa p/ Fila ao imprimir (QR Honeywell)
                  </span>
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                      autoSendToQueue ? "bg-cyan-400 border-cyan-400 text-slate-950" : "border-slate-600"
                    }`}
                  >
                    {autoSendToQueue && <Check className="w-3 h-3 stroke-[3]" />}
                  </span>
                </button>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] text-slate-400 leading-snug">
                    Garante que o QR aponte direto para esta mesa ({printerName}) na Fila.
                  </span>
                  <button
                    type="button"
                    onClick={handleManualSendToQueueNow}
                    disabled={sendingQueueNow}
                    className="shrink-0 flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 text-[10px] font-bold transition disabled:opacity-50"
                  >
                    <Send className="w-3 h-3" />
                    {sendingQueueNow ? "Enviando..." : "Vincular agora"}
                  </button>
                </div>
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
              Incluir QR Code para abrir o sistema
            </span>
            <span
              className={`w-4 h-4 rounded flex items-center justify-center border ${
                includeQr ? "bg-cyan-400 border-cyan-400 text-slate-950" : "border-slate-600"
              }`}
            >
              {includeQr && <Check className="w-3 h-3 stroke-[3]" />}
            </span>
          </button>

          {/* Dica rápida Bematech */}
          <div className="rounded-xl bg-cyan-950/30 border border-cyan-500/30 p-2.5 text-[10px] text-cyan-200/90 leading-relaxed">
            {paperFormat === "80mm" && webSerialReady ? (
              <>
                <strong>Sem driver do Windows!</strong> Clique em{" "}
                <strong>Imprimir Direto USB (Bematech)</strong> e escolha a porta{" "}
                <strong>Dispositivo Serial USB (COM)</strong> uma única vez — imprime o mapa e aciona a guilhotina direto!
              </>
            ) : (
              <>
                <strong>Dica Bematech MP-4200 TH:</strong> na janela de impressão, selecione a{" "}
                <strong>Bematech MP-4200 TH</strong>, deixe <strong>Margens: Nenhuma</strong> e{" "}
                <strong>Escala: 100%</strong>.
              </>
            )}
          </div>

          {/* Botões de impressão (USB Direto + Spooler Windows) */}
          <div className="space-y-2 pt-1">
            {paperFormat === "80mm" && webSerialReady && (
              <Button
                size="sm"
                onClick={() => handlePrintDirectUsb(false)}
                disabled={usbPrinting || printing || placed.length === 0}
                className="w-full bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black rounded-full h-10 text-xs gap-2 shadow-lg"
              >
                <Usb className="w-4 h-4" />
                {usbPrinting
                  ? `Imprimindo na Bematech... ${usbProgress}%`
                  : "Imprimir Direto USB (Bematech — Sem Driver)"}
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
                    ? "Via Windows / PDF"
                    : "Imprimir na Bematech (80mm)"
                  : "Imprimir em A4"}
              </Button>
              {paperFormat === "80mm" && webSerialReady && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => handlePrintDirectUsb(true)}
                  disabled={usbPrinting || printing || placed.length === 0}
                  title="Escolher manualmente outra porta COM USB"
                  className="rounded-full h-9 border-slate-700 text-slate-300 hover:bg-slate-800 text-[11px] px-3"
                >
                  Trocar COM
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

        {/* Coluna Direita: Prévia fiel em papel térmico branco 80mm! */}
        <div className="lg:col-span-8 flex flex-col items-center justify-start bg-slate-950/80 border border-slate-800 rounded-2xl p-4 max-h-[70vh] overflow-y-auto">
          <div className="w-full flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold flex items-center gap-1.5">
              <Receipt className="w-3.5 h-3.5 text-cyan-400" />
              Prévia Real ({paperFormat === "80mm" ? (ticketOrientation === "landscape" ? "Bematech 80 mm · Deitada" : "Bematech 80 mm · Em pé") : "Folha A4"})
            </div>
            {paperFormat === "80mm" && paperLengthCm !== null && (
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-[10px] font-bold">
                ~{paperLengthCm.toFixed(1).replace(".", ",")} cm de papel
              </span>
            )}
          </div>

          {/* Tira de papel branco térmico fiel ao bitmap enviado à cabeça térmica! */}
          {paperFormat === "80mm" && thermalPreviewUrl ? (
            <div className="w-full flex flex-col items-center">
              <div
                className={`bg-white shadow-2xl rounded-sm border border-slate-300 p-2 ${
                  ticketOrientation === "landscape" ? "w-full max-w-[660px]" : "w-[308px]"
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={thermalPreviewUrl}
                  alt="Prévia exata da comanda térmica 80 mm"
                  className="w-full h-auto block"
                />
              </div>
              {ticketOrientation === "landscape" && (
                <p className="mt-2.5 text-[10.5px] text-slate-400 text-center">
                  Na Bematech 80 mm ela sai girada automaticamente ao longo da bobina (cartão horizontal de 72 mm de altura).
                </p>
              )}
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

              {/* Lista resumida de pacientes com fonte bem grande */}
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

              {/* Desenho real da mesa em P&B de alto contraste */}
              {mapImageDataUrl && (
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
