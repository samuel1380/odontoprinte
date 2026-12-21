"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { extractMesaBatchIdFromScan, MESA_SCAN_EVENT } from "@/lib/mesa-qr";

/**
 * Listener global para leitores QR/2D USB em modo teclado (ex.: Honeywell 1900/1470g).
 *
 * Funciona em QUALQUER tela do sistema (Montagem, Dashboard, Fila, Impressoras...):
 * - Detecta rajadas rápidas terminadas em Enter/Tab contendo um QR Code de Mesa do OdontoPrint.
 * - Mesmo que o cursor esteja focado em uma caixa de busca/input, limpa o texto bipado
 *   automaticamente para não sujar o campo.
 * - Se estiver fora de `/fila`, navega direto para `/fila?mesa=<batchId>&scan=1`.
 * - Se já estiver em `/fila`, dispara `odontoprint:mesa-scan` sem recarregar a página!
 */
export function HoneywellScannerListener() {
  const router = useRouter();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  useEffect(() => {
    let buffer = "";
    let lastKeyAt = 0;

    const clearScannedInputValue = (el: HTMLInputElement | HTMLTextAreaElement, scannedText: string) => {
      try {
        const cur = el.value || "";
        const nextVal = cur.endsWith(scannedText)
          ? cur.slice(0, cur.length - scannedText.length)
          : extractMesaBatchIdFromScan(cur)
          ? ""
          : cur;
        const proto =
          el instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (setter) {
          setter.call(el, nextVal);
          el.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          el.value = nextVal;
        }
      } catch {
        //
      }
    };

    const dispatchOrNavigate = (batchId: string) => {
      if (pathnameRef.current === "/fila") {
        window.dispatchEvent(
          new CustomEvent(MESA_SCAN_EVENT, { detail: { batchId, source: "honeywell" } })
        );
      } else {
        router.push(`/fila?mesa=${encodeURIComponent(batchId)}&scan=1`);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      const now = performance.now();
      const gap = now - lastKeyAt;

      if (e.key === "Enter" || e.key === "Tab") {
        const activeEl = document.activeElement;
        const isTextInput =
          activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement;

        const candidateFromBuf = buffer.length >= 32 ? extractMesaBatchIdFromScan(buffer) : null;
        const candidateFromInput =
          !candidateFromBuf && isTextInput ? extractMesaBatchIdFromScan(activeEl.value || "") : null;
        const batchId = candidateFromBuf || candidateFromInput;

        const rawBuf = buffer;
        buffer = "";
        lastKeyAt = 0;

        if (batchId) {
          e.preventDefault();
          e.stopPropagation();
          if (isTextInput) {
            clearScannedInputValue(activeEl, rawBuf);
            activeEl.blur();
          }
          dispatchOrNavigate(batchId);
        }
        return;
      }

      if (e.key.length === 1) {
        // Leitores USB Honeywell digitam rajadas muito rápidas (< 120ms/char); se passar de 260ms, zera o buffer
        if (gap > 260) {
          buffer = e.key;
        } else {
          buffer += e.key;
          if (buffer.length > 220) {
            buffer = buffer.slice(-220);
          }
        }
        lastKeyAt = now;
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [router]);

  return null;
}
