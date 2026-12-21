"use client";

import React, { useState, useEffect } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { Sidebar } from "./sidebar";
import { Topbar } from "./topbar";
import { AICopilotDrawer } from "@/components/ai/ai-copilot-drawer";
import { HoneywellScannerListener } from "./HoneywellScannerListener";
import { toast } from "sonner";

interface AppShellProps {
  children: React.ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { user, activeRole, isLoading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!isLoading && !user) {
      router.replace("/login");
      return;
    }

    if (!isLoading && user && activeRole !== "ADMIN") {
      // Rotas restritas exclusivamente para ADMIN (Histórico Completo, Configurações e Usuários)
      const isAdminRoute = 
        pathname.startsWith("/historico") || 
        pathname.startsWith("/admin/configuracoes") || 
        pathname.startsWith("/admin/usuarios");

      if (isAdminRoute) {
        toast.error("Acesso restrito ao perfil de Administrador.");
        router.replace("/dashboard");
      }
    }
  }, [user, activeRole, isLoading, router, pathname]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#0B0F19] flex flex-col items-center justify-center text-white p-4">
        <div className="relative mb-5">
          <img
            src="/logo.jpg"
            alt="OdontoPrint"
            className="h-16 w-16 rounded-2xl object-contain bg-white p-1.5 shadow-xl shadow-brand-500/20 animate-pulse"
          />
        </div>
        <div className="h-5 w-5 rounded-full border-2 border-brand-400 border-t-transparent animate-spin mb-3" />
        <p className="text-xs text-slate-400 font-medium tracking-wide">Validando sessão corporativa...</p>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  return (
    <div className="min-h-screen bg-[#0B0F19] text-slate-100 flex overflow-x-hidden">
      {/* Sidebar com gaveta responsiva para mobile/tablet e fixo em desktop */}
      <Sidebar
        isOpen={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
      />

      {/* Área de Conteúdo */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0 transition-all duration-300 overflow-x-hidden">
        <Topbar onOpenMobileMenu={() => setMobileMenuOpen(true)} />
        <main className="flex-1 px-3.5 py-4 sm:px-6 sm:py-6 lg:px-8 lg:py-8 pb-24 sm:pb-12 min-w-0 max-w-7xl w-full mx-auto overflow-x-hidden">
          {children}
        </main>
      </div>

      {/* Listener global do leitor QR/2D Honeywell (funciona em todas as telas!) */}
      <HoneywellScannerListener />

      {/* Assistente IA Copiloto OdontoPrint acessível em todo o sistema */}
      <AICopilotDrawer />
    </div>
  );
}
