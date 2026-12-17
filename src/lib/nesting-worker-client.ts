/**
 * Cliente assíncrono do Web Worker de Montagem de Mesa.
 *
 * Mantém a interface 100% responsiva (60fps) durante a busca de quebra-cabeça
 * e cancela imediatamente cálculos anteriores quando o usuário altera a folga,
 * adiciona modelos ou troca de impressora. Cai automaticamente para execução
 * síncrona em ambientes sem Web Worker (ex.: testes ou browsers restritos).
 */

import {
  packMultiPlate,
  type JigsawItem,
  type JigsawPackOptions,
  type MultiPlateResult,
} from "./plate-nesting-engine";
import type { NestingWorkerMessage, NestingWorkerRequest } from "../workers/nesting.worker";

export interface NestingRunHandle {
  promise: Promise<MultiPlateResult>;
  cancel: () => void;
}

let activeWorker: Worker | null = null;
let nextRequestId = 1;

function disposeActiveWorker(): void {
  if (activeWorker) {
    try {
      activeWorker.terminate();
    } catch {
      // ignora
    }
    activeWorker = null;
  }
}

export function runNestingInWorker(
  items: JigsawItem[],
  plateW: number,
  plateD: number,
  options: JigsawPackOptions = {}
): NestingRunHandle {
  const { onProgress, ...workerOptions } = options;
  const requestId = nextRequestId++;
  let cancelled = false;

  // Fallback síncrono seguro fora do browser ou sem suporte a Worker
  if (typeof window === "undefined" || typeof Worker === "undefined") {
    const promise = Promise.resolve().then(() =>
      packMultiPlate(items, plateW, plateD, options)
    );
    return {
      promise,
      cancel: () => {
        cancelled = true;
      },
    };
  }

  // Cancela qualquer cálculo em andamento para nunca acumular jobs obsoletos
  disposeActiveWorker();

  let worker: Worker;
  try {
    worker = new Worker(new URL("../workers/nesting.worker.ts", import.meta.url), {
      type: "module",
    });
    activeWorker = worker;
  } catch {
    // Fallback se o bundler/ambiente bloquear worker module
    const promise = new Promise<MultiPlateResult>((resolve, reject) => {
      setTimeout(() => {
        if (cancelled) return;
        try {
          resolve(packMultiPlate(items, plateW, plateD, options));
        } catch (err) {
          reject(err);
        }
      }, 16);
    });
    return {
      promise,
      cancel: () => {
        cancelled = true;
      },
    };
  }

  const promise = new Promise<MultiPlateResult>((resolve, reject) => {
    worker.onmessage = (ev: MessageEvent<NestingWorkerMessage>) => {
      if (cancelled) return;
      const msg = ev.data;
      if (!msg || msg.requestId !== requestId) return;

      if (msg.type === "progress") {
        onProgress?.(msg.percent, msg.stage);
      } else if (msg.type === "result") {
        if (activeWorker === worker) activeWorker = null;
        worker.terminate();
        resolve(msg.result);
      } else if (msg.type === "error") {
        if (activeWorker === worker) activeWorker = null;
        worker.terminate();
        reject(new Error(msg.message));
      }
    };

    worker.onerror = () => {
      if (cancelled) return;
      if (activeWorker === worker) activeWorker = null;
      try {
        worker.terminate();
      } catch {
        //
      }
      // Fallback transparente caso o worker falhe ao carregar
      try {
        resolve(packMultiPlate(items, plateW, plateD, options));
      } catch (err) {
        reject(err);
      }
    };

    const req: NestingWorkerRequest = {
      requestId,
      items,
      plateW,
      plateD,
      options: workerOptions,
    };
    worker.postMessage(req);
  });

  return {
    promise,
    cancel: () => {
      cancelled = true;
      if (activeWorker === worker) activeWorker = null;
      try {
        worker.terminate();
      } catch {
        //
      }
    },
  };
}
