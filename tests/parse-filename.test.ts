import { describe, it, expect } from "vitest";
import {
  parseFileName,
  stripExtension,
  normalizeToken,
  buildPlateDisplayLabels,
} from "../src/lib/parse-filename";

describe("parseFileName: leitura do nome do arquivo", () => {
  it("extrai paciente do primeiro pedaço (comportamento antigo)", () => {
    const r = parseFileName("PAC123_MODELO.stl");
    expect(r.patient).toBe("PAC123");
    expect(r.clinic).toBeNull();
  });

  it("identifica clínica cadastrada + paciente + troquel", () => {
    const r = parseFileName("OdontoPrime_PAC45_Troquel.stl", ["OdontoPrime", "Sorriso Mais"]);
    expect(r.clinic).toBe("OdontoPrime");
    expect(r.patient).toBe("PAC45");
    expect(r.workType).toBe("MODELO_COM_TROQUEL");
  });

  it("entende padrão 'DRA NOME - código - peça'", () => {
    const r = parseFileName("DRA MARIA - 102 - PLACA.stl");
    expect(r.clinic).toBe("DRA MARIA");
    expect(r.patient).toBe("102");
    expect(r.workType).toBe("PLACA");
  });

  it("detecta modelo SEM troquel antes de confundir com COM", () => {
    const r = parseFileName("clinicaX_PAC77_sem_troquel.stl", ["clinicaX"]);
    expect(r.workType).toBe("MODELO_SEM_TROQUEL");
    expect(r.patient).toBe("PAC77");
  });

  it("detecta antagonista, gengiva e coroa sobre implante", () => {
    expect(parseFileName("PAC10_antagonista.stl").workType).toBe("ANTAGONISTA");
    expect(parseFileName("PAC10_gengiva.stl").workType).toBe("GENGIVA");
    expect(parseFileName("COROA IMPLANTE 205 DR PAULO.stl").workType).toBe("COROA_SOBRE_IMPLANTE");
  });

  it("não confunde medida (10MM) nem ano com paciente", () => {
    const r = parseFileName("PAC200_modelo_10mm.stl");
    expect(r.patient).toBe("PAC200");
  });

  it("ignora acentos e maiúsculas na clínica conhecida", () => {
    const r = parseFileName("odontoprime_pac9_modelo.stl", ["OdontoPrime"]);
    expect(r.clinic).toBe("OdontoPrime");
    expect(r.patient).toBe("PAC9");
  });

  it("retorna nulls quando não há o que extrair", () => {
    const r = parseFileName("modelo.stl");
    expect(r.patient).toBe("MODELO");
    expect(r.clinic).toBeNull();
    expect(r.workType).toBeNull();
  });

  it("stripExtension e normalizeToken", () => {
    expect(stripExtension("A.3MF")).toBe("A");
    expect(stripExtension("sem-extensao")).toBe("sem-extensao");
    expect(normalizeToken("João  da  Silva")).toBe("JOAO DA SILVA");
  });

  it("extrai nome real do paciente, OS, clínica e dentes FDI em arquivos Exocad/OMB", () => {
    const cases = [
      {
        file: "OMB BSB_6295-RAYSSA-MENDES-16-modelbase.stl",
        patient: "RAYSSA MENDES",
        clinic: "OMB BSB",
        orderCode: "6295",
        teeth: "16",
        arch: "SUP",
      },
      {
        file: "OMB BSB_6295-RAYSSA-MENDES-46-modelbase.stl",
        patient: "RAYSSA MENDES",
        clinic: "OMB BSB",
        orderCode: "6295",
        teeth: "46",
        arch: "INF",
      },
      {
        file: "OMB CEILANDIA_5836 - MARIA LUCIENE GOMES DE SOUSA SILVA--21-modelbase.stl",
        patient: "MARIA LUCIENE GOMES DE SOUSA SILVA",
        clinic: "OMB CEILANDIA",
        orderCode: "5836",
        teeth: "21",
        arch: "SUP",
      },
      {
        file: "OMB CEILANDIA_5836 - MARIA LUCIENE GOMES DE SOUSA SILVA--31-modelbase.stl",
        patient: "MARIA LUCIENE GOMES DE SOUSA SILVA",
        clinic: "OMB CEILANDIA",
        orderCode: "5836",
        teeth: "31",
        arch: "INF",
      },
      {
        file: "OMB DENTAL - GOIANIA_6309-RENATO-ABDALA-21-22-23-modelbase.stl",
        patient: "RENATO ABDALA",
        clinic: "OMB DENTAL - GOIANIA",
        orderCode: "6309",
        teeth: "21-22-23",
        arch: "SUP",
      },
      {
        file: "OMB DENTAL - GOIANIA_6309-RENATO-ABDALA-32-modelbase.stl",
        patient: "RENATO ABDALA",
        clinic: "OMB DENTAL - GOIANIA",
        orderCode: "6309",
        teeth: "32",
        arch: "INF",
      },
      {
        file: "OMB DENTAL - GOIANIA_6313-NEIDIMAR DE ALMEIDA-SILVA-16-modelbase.stl",
        patient: "NEIDIMAR DE ALMEIDA SILVA",
        clinic: "OMB DENTAL - GOIANIA",
        orderCode: "6313",
        teeth: "16",
        arch: "SUP",
      },
      {
        file: "OMB DENTAL - GOIANIA_6313-NEIDIMAR DE ALMEIDA-SILVA-46-modelbase.stl",
        patient: "NEIDIMAR DE ALMEIDA SILVA",
        clinic: "OMB DENTAL - GOIANIA",
        orderCode: "6313",
        teeth: "46",
        arch: "INF",
      },
      {
        file: "OMB GOIANIA_6311 - TELMA ALVES DE MORAES--16-26-modelbase.stl",
        patient: "TELMA ALVES DE MORAES",
        clinic: "OMB GOIANIA",
        orderCode: "6311",
        teeth: "16-26",
        arch: "SUP",
      },
      {
        file: "OMB GOIANIA_6311 - TELMA ALVES DE MORAES--36-46-modelbase.stl",
        patient: "TELMA ALVES DE MORAES",
        clinic: "OMB GOIANIA",
        orderCode: "6311",
        teeth: "36-46",
        arch: "INF",
      },
    ];

    for (const c of cases) {
      const r = parseFileName(c.file);
      expect(r.patient, c.file).toBe(c.patient);
      expect(r.clinic, c.file).toBe(c.clinic);
      expect(r.orderCode, c.file).toBe(c.orderCode);
      expect(r.teeth, c.file).toBe(c.teeth);
      expect(r.arch, c.file).toBe(c.arch);
    }
  });

  it("buildPlateDisplayLabels gera etiquetas curtas limpas com nome do paciente (e dentes quando há par)", () => {
    const labels = buildPlateDisplayLabels([
      { id: "1", patient: "TELMA ALVES DE MORAES", teeth: "16-26", arch: "SUP" },
      { id: "2", patient: "TELMA ALVES DE MORAES", teeth: "36-46", arch: "INF" },
      { id: "3", patient: "RAYSSA MENDES", teeth: "16", arch: "SUP" },
      { id: "4", patient: "MARIA LUCIENE GOMES", teeth: "21", arch: "SUP" },
      { id: "5", patient: "MARIA CLARA PEREIRA", teeth: "11", arch: "SUP" },
    ]);

    expect(labels.get("1")).toBe("TELMA · 16-26");
    expect(labels.get("2")).toBe("TELMA · 36-46");
    expect(labels.get("3")).toBe("RAYSSA");
    // Dois pacientes diferentes chamados MARIA ganham inicial do segundo nome!
    expect(labels.get("4")).toBe("MARIA L.");
    expect(labels.get("5")).toBe("MARIA C.");
  });

  it("extrai nome humano mesmo sem código de OS antes do nome", () => {
    const r1 = parseFileName("DR PAULO - TELMA ALVES - 16 - modelbase.stl");
    expect(r1.clinic).toBe("DR PAULO");
    expect(r1.patient).toBe("TELMA ALVES");
    expect(r1.teeth).toBe("16");
    expect(r1.arch).toBe("SUP");

    const r2 = parseFileName("TELMA_ALVES_36_46_modelbase.stl");
    expect(r2.patient).toBe("TELMA ALVES");
    expect(r2.teeth).toBe("36-46");
    expect(r2.arch).toBe("INF");
  });
});
