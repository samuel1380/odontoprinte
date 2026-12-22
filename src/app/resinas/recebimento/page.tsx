"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/layout/shell";
import { OdontoPrintService } from "@/services/odontoprint-service";
import { useAuth } from "@/lib/auth-context";
import {
  FlaskConical,
  ArrowLeft,
  ArrowRight,
  Info,
  Calendar,
  Layers,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";

export default function RecebimentoResinaPage() {
  const router = useRouter();
  const { user } = useAuth();

  const [brand, setBrand] = useState("");
  const [resinType, setResinType] = useState("");
  const [lot, setLot] = useState("");
  const [volume, setVolume] = useState<number>(1000);
  const [volumeUnit, setVolumeUnit] = useState("ml");
  const [notes, setNotes] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!brand.trim() || !resinType.trim() || !lot.trim() || !volume) {
      toast.error("Preencha todos os campos obrigatórios.");
      return;
    }

    setIsSubmitting(true);
    try {
      const batch = await OdontoPrintService.createResinBatch({
        brand,
        resin_type: resinType,
        lot,
        volume: Number(volume),
        volume_unit: volumeUnit,
        notes,
        created_by: user?.id || "",
      });

      toast.success(`Lote de resina ${lot.toUpperCase()} registrado com sucesso!`, {
        description: "Status definido como AGUARDANDO CALIBRAÇÃO.",
        action: {
          label: "Calibrar Agora",
          onClick: () => router.push(`/calibracoes/nova?batch=${batch.id}`),
        },
      });

      router.push("/resinas");
    } catch (err: any) {
      toast.error(err?.message || "Erro ao registrar recebimento de resina.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AppShell>
      <div className="max-w-3xl mx-auto space-y-6">
        {/* Header limpo */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => router.push("/resinas")}
              className="text-slate-400 hover:text-white gap-1 pl-0"
            >
              <ArrowLeft className="w-4 h-4" />
              Voltar
            </Button>
            <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              Nova Resina
            </h1>
          </div>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-5">
          <Card className="bg-[#0F172A] border-slate-800">
            <CardContent className="p-5 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Marca *
                  </label>
                  <input
                    type="text"
                    required
                    value={brand}
                    onChange={(e) => setBrand(e.target.value)}
                    placeholder="Ex: PriZma, Smart Print"
                    className="w-full px-3.5 py-2 text-sm rounded-full border border-slate-800 bg-[#0B0F19] text-white focus:outline-none focus:border-cyan-500 placeholder:text-slate-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Tipo *
                  </label>
                  <input
                    type="text"
                    required
                    value={resinType}
                    onChange={(e) => setResinType(e.target.value)}
                    placeholder="Ex: Modelo, Placa"
                    className="w-full px-3.5 py-2 text-sm rounded-full border border-slate-800 bg-[#0B0F19] text-white focus:outline-none focus:border-cyan-500 placeholder:text-slate-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Lote *
                  </label>
                  <input
                    type="text"
                    required
                    value={lot}
                    onChange={(e) => setLot(e.target.value)}
                    placeholder="Ex: BIO-2026-X1"
                    className="w-full px-3.5 py-2 text-sm rounded-full border border-slate-800 bg-[#0B0F19] text-white focus:outline-none focus:border-cyan-500 font-mono font-bold uppercase placeholder:text-slate-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Volume *
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      required
                      min={1}
                      value={volume}
                      onChange={(e) => setVolume(Number(e.target.value))}
                      className="w-full px-3 py-2 text-sm rounded-full border border-slate-800 bg-[#0B0F19] text-white focus:outline-none focus:border-cyan-500"
                    />
                    <select
                      value={volumeUnit}
                      onChange={(e) => setVolumeUnit(e.target.value)}
                      className="px-3 py-2 text-sm rounded-full border border-slate-800 bg-[#0B0F19] text-white font-bold focus:outline-none focus:border-cyan-500"
                    >
                      <option value="ml">ml</option>
                      <option value="g">g</option>
                      <option value="L">L</option>
                    </select>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Observações
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Opcional"
                  className="w-full px-3.5 py-2 text-sm rounded-2xl border border-slate-800 bg-[#0B0F19] text-white focus:outline-none focus:border-cyan-500 placeholder:text-slate-500"
                />
              </div>
            </CardContent>
          </Card>

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => router.push("/resinas")}
              className="text-slate-400 hover:text-white"
            >
              Cancelar
            </Button>

            <Button
              type="submit"
              size="sm"
              disabled={isSubmitting}
              className="font-bold px-6 h-9 rounded-full bg-white text-slate-950 hover:bg-slate-200"
            >
              {isSubmitting ? "Salvando..." : "Salvar"}
            </Button>
          </div>
        </form>
      </div>
    </AppShell>
  );
}
