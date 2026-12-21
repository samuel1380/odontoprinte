/**
 * Protocolo de QR Code rastreável da Mesa + Máquina de Estados para Leitor Honeywell USB.
 *
 * - Gera URLs reais (`https://<origem>/fila?mesa=<batchId>`) que abrem direto no celular
 *   E são 100% resilientes a leitores USB keyboard-wedge (Honeywell) em teclados ABNT2/US.
 * - Controla o fluxo inteligente de 3 bipes:
 *   1º bipe -> vai para a mesa montada na Fila, expande e destaca.
 *   2º bipe -> abre o seletor de Resina já com a Impressora da mesa preenchida (ou inicia).
 *   3º bipe (quando IMPRIMINDO) -> finaliza a impressão e libera a impressora!
 */

export const MESA_SCAN_EVENT = "odontoprint:mesa-scan";

export type MesaScanBatchStage = "NA_FILA" | "IMPRIMINDO" | "CONCLUIDO" | "NOT_FOUND";

export type MesaScanAction =
  | "NOT_FOUND"
  | "COOLDOWN_IGNORE"
  | "FOCUS_IN_QUEUE"
  | "OPEN_RESIN_MODAL"
  | "CONFIRM_START_PRINT"
  | "FOCUS_PRINTING"
  | "FINISH_PRINT"
  | "FOCUS_COMPLETED";

export interface MesaScanStateInput {
  stage: MesaScanBatchStage;
  isAlreadyFocusedOnFila: boolean;
  isResinModalOpenForBatch: boolean;
  msSinceLastTransition: number;
  cooldownMs?: number;
}

/** Constrói a URL oficial do QR Code da comanda vinculada à mesa específica na Fila. */
export function buildMesaQrUrl(origin: string, batchId?: string | null): string {
  const cleanOrigin = (origin || "https://odontoprint.app").replace(/\/+$/, "");
  if (batchId && batchId.trim().length > 0) {
    return `${cleanOrigin}/fila?mesa=${encodeURIComponent(batchId.trim())}`;
  }
  return `${cleanOrigin}/fila`;
}

/**
 * Extrai o UUID da mesa a partir de qualquer string lida pelo leitor Honeywell USB
 * (mesmo que o layout de teclado ABNT2 troque `:`, `/`, `?`, `=` ou `-` por símbolos vizinhos!).
 */
export function extractMesaBatchIdFromScan(rawText: string): string | null {
  if (!rawText || rawText.length < 32) return null;
  const trimmed = rawText.trim();

  // Aceita `mesa` (ou `opmesa`) seguido de até 3 caracteres separadores (resiliente a ABNT2: `=`, `+`, `;`, etc.)
  // e 32 dígitos hexadecimais agrupados em 8-4-4-4-12 (com `-` ou separador substituído pelo teclado).
  const match = trimmed.match(
    /mesa[^0-9a-f]{0,4}([0-9a-f]{8})[^0-9a-f]?([0-9a-f]{4})[^0-9a-f]?([0-9a-f]{4})[^0-9a-f]?([0-9a-f]{4})[^0-9a-f]?([0-9a-f]{12})/i
  );
  if (!match) return null;

  return `${match[1]}-${match[2]}-${match[3]}-${match[4]}-${match[5]}`.toLowerCase();
}

/**
 * Decide de forma 100% determinística qual ação executar ao bipar o QR Code da mesa:
 * - Mesa na Fila:
 *     1º bipe -> foca/destaca na Fila
 *     2º bipe -> abre modal de seleção de Resina (com a impressora da mesa pré-selecionada)
 *     3º bipe com modal já aberto -> confirma início da impressão
 * - Mesa Imprimindo:
 *     (respeita cooldown anti-duplo-bipe de 2,5s após iniciar)
 *     se ainda não está focada na tela -> foca na aba Imprimindo
 *     se já está focada -> finaliza a impressão e libera a impressora!
 * - Mesa Concluída:
 *     apenas foca na aba Concluídas sem alterar estado.
 */
export function resolveNextMesaScanAction(input: MesaScanStateInput): MesaScanAction {
  const cooldownMs = input.cooldownMs ?? 2500;

  if (input.stage === "NOT_FOUND") return "NOT_FOUND";
  if (input.stage === "CONCLUIDO") return "FOCUS_COMPLETED";

  if (input.stage === "NA_FILA") {
    if (input.isResinModalOpenForBatch) {
      return "CONFIRM_START_PRINT";
    }
    if (!input.isAlreadyFocusedOnFila) {
      return "FOCUS_IN_QUEUE";
    }
    return "OPEN_RESIN_MODAL";
  }

  // IMPRIMINDO
  if (input.msSinceLastTransition < cooldownMs) {
    return "COOLDOWN_IGNORE";
  }
  if (!input.isAlreadyFocusedOnFila) {
    return "FOCUS_PRINTING";
  }
  return "FINISH_PRINT";
}
