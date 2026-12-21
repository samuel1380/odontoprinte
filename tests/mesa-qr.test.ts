import { describe, it, expect } from "vitest";
import {
  buildMesaQrUrl,
  extractMesaBatchIdFromScan,
  resolveNextMesaScanAction,
} from "@/lib/mesa-qr";

const SAMPLE_UUID = "3f2a1b4c-5d6e-7f8a-9b0c-1d2e3f4a5b6c";

describe("mesa-qr — Protocolo QR Honeywell & Máquina de Estados de 3 Bipes", () => {
  it("gera URL rastreável da mesa na fila e fallback limpo quando sem batchId", () => {
    expect(buildMesaQrUrl("https://odontoprinte.onrender.com/", SAMPLE_UUID)).toBe(
      `https://odontoprinte.onrender.com/fila?mesa=${SAMPLE_UUID}`
    );
    expect(buildMesaQrUrl("https://odontoprinte.onrender.com", null)).toBe(
      "https://odontoprinte.onrender.com/fila"
    );
  });

  it("extrai UUID mesmo quando leitor Honeywell em teclado ABNT2 altera pontuação (: / ? = -)", () => {
    expect(
      extractMesaBatchIdFromScan(`https://odontoprinte.onrender.com/fila?mesa=${SAMPLE_UUID}`)
    ).toBe(SAMPLE_UUID);

    // Simulação real de leitor Honeywell US em Windows ABNT2 (troca : por Ç, / por ;, ? por :, = por =)
    expect(
      extractMesaBatchIdFromScan(
        `httpsÇ;;odontoprinte.onrender.com;fila:mesa=${SAMPLE_UUID.toUpperCase()}`
      )
    ).toBe(SAMPLE_UUID);

    // Mesmo se hífens virarem outro caractere no teclado
    expect(
      extractMesaBatchIdFromScan(
        "https://odontoprinte.onrender.com/fila?mesa=3f2a1b4c_5d6e_7f8a_9b0c_1d2e3f4a5b6c"
      )
    ).toBe(SAMPLE_UUID);

    // Texto normal digitado pelo usuário não dispara falso positivo
    expect(extractMesaBatchIdFromScan("TELMA ALVES DE MORAES")).toBeNull();
    expect(extractMesaBatchIdFromScan("https://odontoprinte.onrender.com/fila")).toBeNull();
  });

  it("executa corretamente o ciclo completo de 3 bipes: localizar -> abrir resina -> iniciar -> finalizar", () => {
    // 1º bipe: mesa está NA_FILA e ainda não está focada -> localiza e destaca na Fila
    expect(
      resolveNextMesaScanAction({
        stage: "NA_FILA",
        isAlreadyFocusedOnFila: false,
        isResinModalOpenForBatch: false,
        msSinceLastTransition: 99999,
      })
    ).toBe("FOCUS_IN_QUEUE");

    // 2º bipe: já está focada na Fila -> abre janela para selecionar Resina (com impressora da mesa)
    expect(
      resolveNextMesaScanAction({
        stage: "NA_FILA",
        isAlreadyFocusedOnFila: true,
        isResinModalOpenForBatch: false,
        msSinceLastTransition: 99999,
      })
    ).toBe("OPEN_RESIN_MODAL");

    // Bipe extra com modal de resina já aberto -> confirma início da impressão
    expect(
      resolveNextMesaScanAction({
        stage: "NA_FILA",
        isAlreadyFocusedOnFila: true,
        isResinModalOpenForBatch: true,
        msSinceLastTransition: 99999,
      })
    ).toBe("CONFIRM_START_PRINT");

    // Proteção anti-duplo-bipe logo após iniciar impressão (< 2,5s) -> ignora para não finalizar sem querer!
    expect(
      resolveNextMesaScanAction({
        stage: "IMPRIMINDO",
        isAlreadyFocusedOnFila: true,
        isResinModalOpenForBatch: false,
        msSinceLastTransition: 800,
      })
    ).toBe("COOLDOWN_IGNORE");

    // 3º bipe (já imprimindo e focada na tela, fora do cooldown) -> FINALIZA impressão!
    expect(
      resolveNextMesaScanAction({
        stage: "IMPRIMINDO",
        isAlreadyFocusedOnFila: true,
        isResinModalOpenForBatch: false,
        msSinceLastTransition: 5000,
      })
    ).toBe("FINISH_PRINT");

    // Bipe vindo de outra tela quando mesa está IMPRIMINDO -> foca primeiro na aba Imprimindo
    expect(
      resolveNextMesaScanAction({
        stage: "IMPRIMINDO",
        isAlreadyFocusedOnFila: false,
        isResinModalOpenForBatch: false,
        msSinceLastTransition: 5000,
      })
    ).toBe("FOCUS_PRINTING");

    // Mesa já concluída -> apenas foca em Concluídas sem modificar nada
    expect(
      resolveNextMesaScanAction({
        stage: "CONCLUIDO",
        isAlreadyFocusedOnFila: true,
        isResinModalOpenForBatch: false,
        msSinceLastTransition: 5000,
      })
    ).toBe("FOCUS_COMPLETED");
  });
});
