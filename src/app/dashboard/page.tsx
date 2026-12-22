"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/layout/shell";
import { OdontoPrintService } from "@/services/odontoprint-service";
import { DashboardMetrics } from "@/types/domain";
import { ActivityItem } from "@/lib/activity-feed";
import { useLabSync } from "@/lib/use-lab-sync";
import {
  Printer,
  ListOrdered,
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  Activity,
  ArrowUpRight,
  Layers,
  PlusCircle,
  RefreshCw,
  Info,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export default function DashboardPage() {
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [printing, setPrinting] = useState<Awaited<
    ReturnType<typeof OdontoPrintService.getPrintingOverview>
  > | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const [, setTick] = useState(0);

  useEffect(() => {
    async function load(silent = false) {
      if (!silent) setIsLoading(true);
      try {
        const [m, a, p] = await Promise.all([
          OdontoPrintService.getDashboardMetrics(),
          OdontoPrintService.getRecentActivities(15),
          OdontoPrintService.getPrintingOverview(),
        ]);
        setMetrics(m);
        setActivities(a);
        setPrinting(p);
      } finally {
        setIsLoading(false);
      }
    }
    load();
    const timer = setInterval(() => setTick((t) => t + 1), 30000);
    return () => clearInterval(timer);
  }, []);

  useLabSync(() => {
    (async () => {
      try {
        const [m, a, p] = await Promise.all([
          OdontoPrintService.getDashboardMetrics(),
          OdontoPrintService.getRecentActivities(15),
          OdontoPrintService.getPrintingOverview(),
        ]);
        setMetrics(m);
        setActivities(a);
        setPrinting(p);
      } catch {
        // silencioso no fundo
      }
    })();
  });

  const elapsed = (startedAt?: string | null): string => {
    if (!startedAt) return "";
    const mins = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 60000));
    if (mins < 1) return "começou agora";
    if (mins < 60) return `há ${mins} min imprimindo`;
    const h = Math.floor(mins / 60);
    return `há ${h} h${mins % 60 ? ` ${mins % 60} min` : ""} imprimindo`;
  };

  const visibleActivities = showAll ? activities : activities.slice(0, 6);

  const kindStyle: Record<ActivityItem["kind"], string> = {
    added: "bg-emerald-950/80 text-emerald-300 border border-emerald-800/50",
    printed: "bg-cyan-950/80 text-cyan-300 border border-cyan-800/50",
    failed: "bg-rose-950/80 text-rose-300 border border-rose-800/50",
    reprint: "bg-amber-950/80 text-amber-300 border border-amber-800/50",
    done: "bg-emerald-950/80 text-emerald-300 border border-emerald-800/50",
    info: "bg-slate-800/80 text-slate-300 border border-slate-700/60",
    warning: "bg-amber-950/80 text-amber-300 border border-amber-800/50",
  };

  const KindIcon = ({ kind }: { kind: ActivityItem["kind"] }) => {
    const cls = "h-3.5 w-3.5";
    switch (kind) {
      case "added":
        return <PlusCircle className={cls} />;
      case "printed":
        return <Printer className={cls} />;
      case "failed":
        return <AlertTriangle className={cls} />;
      case "reprint":
        return <RefreshCw className={cls} />;
      case "done":
        return <CheckCircle2 className={cls} />;
      case "warning":
        return <AlertTriangle className={cls} />;
      default:
        return <Info className={cls} />;
    }
  };

  return (
    <AppShell>
      <div className="space-y-5">
        {/* Header limpo */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            Início
          </h1>

          {/* 2 Ações Principais */}
          <div className="flex items-center gap-2">
            <Link href="/montagem">
              <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#0F172A] border border-slate-700 text-slate-200 text-xs font-semibold hover:bg-slate-800 hover:text-white transition">
                <Layers className="w-3.5 h-3.5 text-cyan-400" />
                <span>Montar Mesa</span>
              </div>
            </Link>

            <Link href="/fila">
              <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white text-slate-950 text-xs font-bold hover:bg-slate-200 transition shadow-sm">
                <ListOrdered className="w-3.5 h-3.5 text-slate-950" />
                <span>Fila</span>
                {metrics && metrics.items_in_queue > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-cyan-500 text-slate-950 text-[10px] font-bold">
                    {metrics.items_in_queue}
                  </span>
                )}
              </div>
            </Link>
          </div>
        </div>

        {/* 4 KPIs Limpos */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Link href="/impressoras">
            <Card className="p-4 flex flex-col justify-between hover:border-slate-700 transition">
              <div className="flex items-center justify-between text-xs text-slate-400 font-medium">
                <span>Impressoras</span>
                <Printer className="w-4 h-4 text-slate-400" />
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <div className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
                  {isLoading ? <Skeleton className="h-8 w-10 bg-slate-800" /> : metrics?.printers_available}
                </div>
                {!isLoading && (
                  <span className="text-[11px] text-slate-500">
                    / {(metrics?.printers_available || 0) + (metrics?.printers_blocked || 0)} livres
                  </span>
                )}
              </div>
            </Card>
          </Link>

          <Link href="/fila">
            <Card className="p-4 flex flex-col justify-between hover:border-slate-700 transition">
              <div className="flex items-center justify-between text-xs text-slate-400 font-medium">
                <span>Na Fila</span>
                <ListOrdered className="w-4 h-4 text-cyan-400" />
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <div className="text-2xl sm:text-3xl font-bold tracking-tight text-cyan-400">
                  {isLoading ? <Skeleton className="h-8 w-10 bg-slate-800" /> : metrics?.items_in_queue}
                </div>
                {!isLoading && (metrics?.reprints_pending || 0) > 0 && (
                  <span className="text-[11px] text-amber-400 font-semibold">
                    {metrics?.reprints_pending} reimp.
                  </span>
                )}
              </div>
            </Card>
          </Link>

          <Link href="/fila">
            <Card className="p-4 flex flex-col justify-between hover:border-slate-700 transition">
              <div className="flex items-center justify-between text-xs text-slate-400 font-medium">
                <span>Hoje</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <div className="text-2xl sm:text-3xl font-bold tracking-tight text-emerald-400">
                  {isLoading ? <Skeleton className="h-8 w-10 bg-slate-800" /> : metrics?.items_completed_today}
                </div>
                {!isLoading && (metrics?.items_printing || 0) > 0 && (
                  <span className="text-[11px] text-slate-400">
                    · {metrics?.items_printing} impr.
                  </span>
                )}
              </div>
            </Card>
          </Link>

          <Link href="/resinas">
            <Card className="p-4 flex flex-col justify-between hover:border-slate-700 transition">
              <div className="flex items-center justify-between text-xs text-slate-400 font-medium">
                <span>Resinas</span>
                <FlaskConical className="w-4 h-4 text-slate-400" />
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <div className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
                  {isLoading ? <Skeleton className="h-8 w-10 bg-slate-800" /> : metrics?.resins_calibrated}
                </div>
                {!isLoading && (
                  <span className="text-[11px] text-slate-500">calibradas</span>
                )}
              </div>
            </Card>
          </Link>
        </div>

        {/* O que está imprimindo */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2.5">
            <CardTitle className="text-sm font-bold flex items-center gap-2">
              <Printer className="w-4 h-4 text-cyan-400" />
              Imprimindo Agora
            </CardTitle>
            <Link href="/fila">
              <Button variant="ghost" size="sm" className="text-xs gap-1 text-slate-300 hover:text-white rounded-full h-7">
                Fila
                <ArrowUpRight className="w-3.5 h-3.5" />
              </Button>
            </Link>
          </CardHeader>
          <CardContent className="space-y-2">
            {isLoading ? (
              <Skeleton className="h-14 w-full rounded-xl bg-slate-800" />
            ) : printing && printing.printing.length > 0 ? (
              printing.printing.map((run) => (
                <Link
                  key={run.id}
                  href="/fila"
                  className="block bg-slate-950/60 border border-slate-800 hover:border-slate-600 rounded-xl p-3 transition"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="relative flex h-2 w-2 shrink-0">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400"></span>
                    </span>
                    <span className="font-mono text-sm font-bold text-white">
                      {run.printer_name}
                    </span>
                    <span className="text-xs text-slate-400 truncate">
                      · {run.group_titles.length > 0 ? run.group_titles.join(" + ") : `Mesa ${run.run_code}`} ({run.items_count})
                    </span>
                    <span className="ml-auto shrink-0 text-[11px] text-slate-400">
                      {elapsed(run.started_at)}
                    </span>
                  </div>
                </Link>
              ))
            ) : (
              <p className="text-xs text-slate-500 py-1.5">
                Nenhuma impressora em uso.
              </p>
            )}

            {!isLoading && printing && printing.failedCount > 0 && (
              <Link
                href="/fila"
                className="flex items-center justify-between rounded-xl px-3 py-2 transition border bg-amber-950/40 border-amber-800/70 hover:border-amber-600 text-xs text-amber-200 font-semibold"
              >
                <span className="flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                  {printing.failedCount} falha(s) aguardando reimpressão
                </span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </Link>
            )}
          </CardContent>
        </Card>

        {/* Atividades Recentes */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2.5">
            <CardTitle className="text-sm font-bold flex items-center gap-2">
              <Activity className="w-4 h-4 text-cyan-400" />
              Recentes
            </CardTitle>
            <Link href="/historico">
              <Button variant="ghost" size="sm" className="text-xs gap-1 text-slate-300 hover:text-white rounded-full h-7">
                Histórico
                <ArrowUpRight className="w-3.5 h-3.5" />
              </Button>
            </Link>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="space-y-2.5">
                {[1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-9 w-full rounded-xl bg-slate-800" />
                ))}
              </div>
            ) : activities.length === 0 ? (
              <div className="text-center py-6 text-xs text-slate-500">
                Sem atividades recentes.
              </div>
            ) : (
              <div>
                <div className="divide-y divide-slate-800/80">
                  {visibleActivities.map((act) => {
                    const row = (
                      <div className="py-2.5 flex items-center justify-between gap-3 text-xs">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${kindStyle[act.kind]}`}
                          >
                            <KindIcon kind={act.kind} />
                          </div>

                          <div className="min-w-0 truncate">
                            <span className="font-semibold text-white">{act.title}</span>
                            {act.detail && (
                              <span className="text-slate-400 ml-1.5 text-[11px]">· {act.detail}</span>
                            )}
                          </div>
                        </div>

                        <span className="shrink-0 text-[11px] text-slate-500 whitespace-nowrap">
                          {act.relative}
                        </span>
                      </div>
                    );
                    return act.href ? (
                      <Link key={act.id} href={act.href} className="block hover:bg-slate-800/30 rounded-lg transition px-1">
                        {row}
                      </Link>
                    ) : (
                      <div key={act.id} className="px-1">{row}</div>
                    );
                  })}
                </div>
                {activities.length > 6 && (
                  <button
                    type="button"
                    onClick={() => setShowAll(!showAll)}
                    className="mt-2 w-full py-1.5 text-xs font-medium text-slate-400 hover:text-white border border-slate-800 hover:border-slate-700 rounded-xl transition"
                  >
                    {showAll ? "Menos" : `Ver mais (${activities.length - 6})`}
                  </button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  );
}
