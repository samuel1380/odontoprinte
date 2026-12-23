import { describe, it, expect } from "vitest";
import {
  parseFileName,
  parseFileNamesBatch,
  stripExtension,
  normalizeToken,
  buildPlateDisplayLabels,
  getWorkTypeBadgeInfo,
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

  it("remove SEMPRE o nome da clínica (conhecida ou inédita) em qualquer formato — sem OS, com `_`, travessão ou hífen", () => {
    // Casos reais relatados (ODC Planaltina sem OS + Odonto Linhares com OS)
    const m1 = parseFileName("ODC -PLANALTINA_MONICA CAVALCANTI- modelo sup.stl");
    expect(m1.patient).toBe("MONICA CAVALCANTI");
    expect(m1.clinic).toBe("ODC -PLANALTINA");
    expect(m1.arch).toBe("SUP");

    const m2 = parseFileName("ODC -PLANALTINA_MONICA CAVALCANTI--33-32-31-41-42-43-modelbase.stl");
    expect(m2.patient).toBe("MONICA CAVALCANTI");
    expect(m2.clinic).toBe("ODC -PLANALTINA");
    expect(m2.teeth).toBe("33-32-31-41-42-43");
    expect(m2.arch).toBe("INF");

    const c1 = parseFileName("ODONTO LINHARES_6314 - CRISTIANE FRANCISCA--17-16-27-modelbase.stl");
    expect(c1.patient).toBe("CRISTIANE FRANCISCA");
    expect(c1.clinic).toBe("ODONTO LINHARES");
    expect(c1.orderCode).toBe("6314");
    expect(c1.teeth).toBe("17-16-27");
    expect(c1.arch).toBe("SUP");

    // Qualquer clínica nova/desconhecida antes de `_`
    const unk1 = parseFileName("NOVA ERA_ANA PAULA SILVA-modelo inf.stl");
    expect(unk1.patient).toBe("ANA PAULA SILVA");
    expect(unk1.clinic).toBe("NOVA ERA");
    expect(unk1.arch).toBe("INF");

    const unk2 = parseFileName("XYZ_CARLOS-EDUARDO-11-21-modelbase.stl");
    expect(unk2.patient).toBe("CARLOS EDUARDO");
    expect(unk2.clinic).toBe("XYZ");
    expect(unk2.teeth).toBe("11-21");

    const unk3 = parseFileName("SORRIDENTS_JAMILE-sup.stl");
    expect(unk3.patient).toBe("JAMILE");
    expect(unk3.clinic).toBe("SORRIDENTS");
    expect(unk3.arch).toBe("SUP");

    // Sem underscore: blocos com travessão espaçado ` - ` (clínica antes ou depois do paciente!)
    const d1 = parseFileName("STUDIO VIDA - GOIANIA - BEATRIZ SOUZA - 14-15 - modelbase.stl");
    expect(d1.patient).toBe("BEATRIZ SOUZA");
    expect(d1.clinic).toBe("STUDIO VIDA - GOIANIA");
    expect(d1.teeth).toBe("14-15");

    const d2 = parseFileName("BEATRIZ SOUZA - ODONTO LINHARES - sup.stl");
    expect(d2.patient).toBe("BEATRIZ SOUZA");
    expect(d2.clinic).toBe("ODONTO LINHARES");
    expect(d2.arch).toBe("SUP");

    const d3 = parseFileName("DR. MARCOS ANTONIO - JULIANA PEREIRA - 36-46-modelbase.stl");
    expect(d3.patient).toBe("JULIANA PEREIRA");
    expect(d3.clinic).toBe("DR. MARCOS ANTONIO");
    expect(d3.teeth).toBe("36-46");
    expect(d3.arch).toBe("INF");

    const d4 = parseFileName("PLANALTINA - MONICA - modelo sup.stl");
    expect(d4.patient).toBe("MONICA");
    expect(d4.clinic).toBe("PLANALTINA");
    expect(d4.arch).toBe("SUP");

    const oNoOs = parseFileName("ODONTO LINHARES_CRISTIANE FRANCISCA--17-16-27-modelbase.stl");
    expect(oNoOs.patient).toBe("CRISTIANE FRANCISCA");
    expect(oNoOs.clinic).toBe("ODONTO LINHARES");
    expect(oNoOs.teeth).toBe("17-16-27");
    expect(oNoOs.arch).toBe("SUP");

    // Só hífens simples ou só underscores com sigla de clínica
    const h1 = parseFileName("ODC-PLANALTINA-MONICA-CAVALCANTI-16-modelbase.stl");
    expect(h1.patient).toBe("MONICA CAVALCANTI");
    expect(h1.clinic).toBe("ODC PLANALTINA");
    expect(h1.teeth).toBe("16");

    const u1 = parseFileName("ODC_PLANALTINA_MONICA_CAVALCANTI_16_modelbase.stl");
    expect(u1.patient).toBe("MONICA CAVALCANTI");
    expect(u1.clinic).toBe("ODC PLANALTINA");
    expect(u1.teeth).toBe("16");

    // Arquivo sem clínica NÃO deve cortar o primeiro nome do paciente
    const noClinic1 = parseFileName("MONICA CAVALCANTI - modelo sup.stl");
    expect(noClinic1.patient).toBe("MONICA CAVALCANTI");
    expect(noClinic1.clinic).toBeNull();
    expect(noClinic1.arch).toBe("SUP");

    const noClinic2 = parseFileName("ANA_PAULA-sup.stl");
    expect(noClinic2.patient).toBe("ANA PAULA");
    expect(noClinic2.clinic).toBeNull();
    expect(noClinic2.arch).toBe("SUP");

    // Etiquetas da mesa nunca mostram sigla da clínica (mesmo em fallback)
    const labels = buildPlateDisplayLabels([
      { id: "m1", patient: m1.patient!, teeth: m1.teeth, arch: m1.arch },
      { id: "m2", patient: m2.patient!, teeth: m2.teeth, arch: m2.arch },
      { id: "guard", patient: "ODC PLANALTINA MONICA CAVALCANTI", teeth: null, arch: "SUP" },
    ]);
    expect(labels.get("m1")).toBe("MONICA · SUP");
    expect(labels.get("m2")).toBe("MONICA · 33-43");
    expect(labels.get("guard")).toBe("MONICA · SUP");
  });

  it("parseFileNamesBatch remove prefixos comuns de clínicas inéditas em lote sem cortar nomes próprios repetidos", () => {
    // Clínica inédita sem palavras odontológicas, só com espaço no lote
    const batch = parseFileNamesBatch([
      "VITA BELLA JOAO PEDRO-16-modelbase.stl",
      "VITA BELLA CARLOS SILVA-21-modelbase.stl",
    ]);
    expect(batch[0].clinic).toBe("VITA BELLA");
    expect(batch[0].patient).toBe("JOAO PEDRO");
    expect(batch[1].clinic).toBe("VITA BELLA");
    expect(batch[1].patient).toBe("CARLOS SILVA");

    // Proteção: duas pacientes diferentes chamadas MARIA NÃO perdem o primeiro nome!
    const marias = parseFileNamesBatch([
      "MARIA_CLARA-16-modelbase.stl",
      "MARIA_LUCIENE-21-modelbase.stl",
    ]);
    expect(marias[0].patient).toBe("MARIA CLARA");
    expect(marias[1].patient).toBe("MARIA LUCIENE");
  });

  it("detecta dentes de resina (crown_cad, waxup_slm_cad, inlay_cad, faceta) sem confundir modelbase", () => {
    const r1 = parseFileName("ODC - PORTAL SHOPPING_6264 - FELIPE SANTOS DA SILVA--46-crown_cad.stl");
    expect(r1.patient).toBe("FELIPE SANTOS DA SILVA");
    expect(r1.orderCode).toBe("6264");
    expect(r1.teeth).toBe("46");
    expect(r1.workType).toBe("COROA");

    const r2 = parseFileName("UNOVITTA_6261 - JESSICA GOMES--25-crown_cad.stl");
    expect(r2.patient).toBe("JESSICA GOMES");
    expect(r2.teeth).toBe("25");
    expect(r2.workType).toBe("COROA");

    const r3 = parseFileName("ODC -PLANALTINA_6248 - JHONATA DA SILVA GOMES--12-11-21-waxup_slm_cad.stl");
    expect(r3.patient).toBe("JHONATA DA SILVA GOMES");
    expect(r3.teeth).toBe("12-11-21");
    expect(r3.workType).toBe("COROA");

    const r4 = parseFileName("INOVE ODONTOLOGIA FORMOSA_6144 - RITA SHIRLEY-41-inlay_cad.stl");
    expect(r4.teeth).toBe("41");
    expect(r4.workType).toBe("COROA");

    const r5 = parseFileName("UNOVITTA_7001 - ANA PAULA--11-21-faceta.stl");
    expect(r5.patient).toBe("ANA PAULA");
    expect(r5.workType).toBe("COROA");

    const rModel = parseFileName("OMB BSB_6295-RAYSSA-MENDES-16-modelbase.stl");
    expect(rModel.workType).toBeNull();

    // Precedência: modelbase / troquel que mencionam "coroa" ou "carga" NÃO podem virar dente de resina
    expect(parseFileName("ODC_6300 - JOAO--46-coroa-modelbase.stl").workType).toBeNull();
    expect(parseFileName("CARGA_6264_MARIA_16_modelbase.stl").workType).toBeNull();
    expect(parseFileName("PAC10_46_coroa_troquel.stl").workType).toBe("MODELO_COM_TROQUEL");
    expect(parseFileName("OMB_6295-RAYSSA-16-modelgingiva.stl").workType).toBe("GENGIVA");

    expect(getWorkTypeBadgeInfo("CERAMICA_DE_CARGA").label).toBe("Carga Cerâmica");
  });
});
