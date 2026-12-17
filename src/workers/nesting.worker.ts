/// <reference lib="webworker" />

import {
  packMultiPlate,
  type JigsawItem,
  type JigsawPackOptions,
  type MultiPlateResult,
} from "../lib/plate-nesting-engine";

export interface NestingWorkerRequest {
  requestId: number;
  items: JigsawItem[];
  plateW: number;
  plateD: number;
  options: Omit<JigsawPackOptions, "onProgress">;
}

export type NestingWorkerMessage =
  | { type: "progress"; requestId: number; percent: number; stage: string }
  | { type: "result"; requestId: number; result: MultiPlateResult }
  | { type: "error"; requestId: number; message: string };

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<NestingWorkerRequest>) => {
  const { requestId, items, plateW, plateD, options } = ev.data;
  try {
    const result = packMultiPlate(items, plateW, plateD, {
      ...options,
      onProgress: (percent, stage) => {
        const msg: NestingWorkerMessage = {
          type: "progress",
          requestId,
          percent,
          stage,
        };
        ctx.postMessage(msg);
      },
    });
    const doneMsg: NestingWorkerMessage = {
      type: "result",
      requestId,
      result,
    };
    ctx.postMessage(doneMsg);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Erro interno ao otimizar mesa.";
    const errMsg: NestingWorkerMessage = {
      type: "error",
      requestId,
      message,
    };
    ctx.postMessage(errMsg);
  }
};
