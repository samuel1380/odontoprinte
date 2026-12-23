// Leitura inteligente do nome do arquivo 3D.
//
// O laboratório recebe os arquivos da pasta Drive da clínica / Exocad / 3Shape
// e joga na Montagem ou na Fila. O conteúdo do arquivo NUNCA sobe ao sistema
// (é pesado) — só nome, tamanho e hash. Este parser extrai clínica, código de OS,
// nome real do paciente, dentes FDI, arcada (SUP/INF), tipo de trabalho e versão,
// garantindo que o nome da clínica NUNCA vaze para o nome do paciente na mesa.
//
// Exemplos reais suportados:
//   "OMB BSB_6295-RAYSSA-MENDES-16-modelbase.stl"
//     -> clinic: "OMB BSB", orderCode: "6295", patient: "RAYSSA MENDES", teeth: "16", arch: "SUP"
//   "ODC -PLANALTINA_MONICA CAVALCANTI- modelo sup.stl"
//     -> clinic: "ODC -PLANALTINA", patient: "MONICA CAVALCANTI", arch: "SUP"
//   "ODC -PLANALTINA_MONICA CAVALCANTI--33-32-31-41-42-43-modelbase.stl"
//     -> clinic: "ODC -PLANALTINA", patient: "MONICA CAVALCANTI", teeth: "33-32-31-41-42-43", arch: "INF"
//   "ODONTO LINHARES_6314 - CRISTIANE FRANCISCA--17-16-27-modelbase.stl"
//     -> clinic: "ODONTO LINHARES", orderCode: "6314", patient: "CRISTIANE FRANCISCA", teeth: "17-16-27", arch: "SUP"
//   "OdontoPrime_PAC45_Troquel.stl" -> clínica OdontoPrime, paciente PAC45, com troquel
//   "DRA MARIA - 102 - PLACA.stl"   -> clínica DRA MARIA, paciente 102, placa

export interface ParsedFileName {
  /** Clínica ou doutor identificado no nome (null se não achou). */
  clinic: string | null;
  /** Nome ou código do paciente (null se não achou). */
  patient: string | null;
  /** Código numérico da OS / pedido quando acompanhado do nome do paciente (ex: "6311"). */
  orderCode?: string | null;
  /** Dentes FDI identificados no arquivo (ex: "16", "21-22-23", "36-46"). */
  teeth?: string | null;
  /** Arcada inferida pelos dentes FDI ou palavras-chave ("SUP" | "INF" | null). */
  arch?: "SUP" | "INF" | null;
  /** Id de LAB_WORK_TYPES (null = manter o padrão da tela). */
  workType: string | null;
  /** Versão ou revisão detectada no nome (ex: "v2", "final", null). */
  version?: string | null;
}

const VALID_EXTENSIONS = [".stl", ".obj", ".3mf", ".ply"];

export function stripExtension(fileName: string): string {
  const lower = fileName.toLowerCase();
  for (const ext of VALID_EXTENSIONS) {
    if (lower.endsWith(ext)) return fileName.slice(0, -ext.length);
  }
  return fileName.replace(/\.[^/.]+$/, "");
}

/** Maiúsculas sem acento, espaços colapsados. */
export function normalizeToken(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

function splitTokens(nameWithoutExt: string): string[] {
  return nameWithoutExt
    .split(/[-_–—|]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

/**
 * Palavras que introduzem o nome de uma clínica/consultório/doutor
 * (normalmente acompanhadas de um 2º termo: cidade, unidade ou nome do dentista).
 */
const CLINIC_PREFIX_KEYWORDS = new Set([
  "DR",
  "DRA",
  "DOUTOR",
  "DOUTORA",
  "CLINICA",
  "CONSULTORIO",
  "INSTITUTO",
  "CENTRO",
  "STUDIO",
  "ESTUDIO",
  "ESPACO",
  "ODONTO",
  "DENTAL",
  "ORAL",
  "ORTO",
  "ORTHO",
  "IMPLANTO",
  "IMPLANTE",
  "REDE",
  "GRUPO",
  "UNIDADE",
  "POLICLINICA",
  "HOSPITAL",
  "LAB",
  "LABORATORIO",
  "PROTESE",
  "ESTETICA",
  "SAUDE",
]);

/** Palavras de marca/clínica que por si só já identificam a origem (não exigem 2º termo). */
const CLINIC_STANDALONE_BRANDS = new Set([
  "ODONTOLOGIA",
  "ODONTOLOGICA",
  "ODONTOLOGICO",
  "DENTISTA",
  "SORRIDENTS",
  "SORRISO",
  "IMPLANTODONTIA",
  "IMPLANTOCENTER",
  "ORTHOPRIDE",
  "ODONTOCOMPANY",
  "ODONTOPRIME",
  "ODONTOEXCELLENCE",
  "ODONTOMAX",
  "ODONTOVIDA",
  "ODONTOMED",
  "ODONTOPRINT",
  "DENTALLAB",
  "ORALUNIC",
  "ORALSIN",
  "ORALCLASS",
  "SMILE",
]);

/** Siglas comuns de redes odontológicas, clínicas e unidades/UFs (nunca são primeiro nome humano). */
const CLINIC_ACRONYMS = new Set([
  "ODC",
  "OMB",
  "COI",
  "CIO",
  "CEO",
  "CDO",
  "CPO",
  "IOB",
  "ABO",
  "CBO",
  "SBO",
  "RDC",
  "SDO",
  "IDC",
  "CDD",
  "NDO",
  "BSB",
  "DF",
  "GO",
  "SP",
  "RJ",
  "MG",
  "BA",
  "PR",
  "SC",
  "RS",
  "CE",
  "PE",
  "ES",
  "MT",
  "MS",
  "PA",
  "AM",
  "MA",
  "PB",
  "RN",
  "PI",
  "AL",
  "SE",
  "TO",
  "RO",
  "AC",
  "AP",
  "RR",
]);

/** Radicais inequívocos de nomes de clínica/marca odontológica. */
const CLINIC_BRAND_STEM_RE =
  /^(ODONTO|DENTAL|CLINIC|CONSULTOR|ORTHO|ORTODONT|ORTOCLIN|ORTOPRIM|IMPLANT|SORRID|PROTES|POLICLIN)/;

const CLINIC_PREFIXES = ["DRA", "DR", "DOUTORA", "DOUTOR", "CLINICA", "ODONTO"];

/** Palavras técnicas de CAD/odontologia que NÃO são nomes de pacientes. */
const CAD_NOISE_WORDS = new Set([
  "MODELBASE",
  "MODEL",
  "MODELO",
  "BASE",
  "UPPER",
  "LOWER",
  "SUPERIOR",
  "INFERIOR",
  "SUP",
  "INF",
  "MAXILLA",
  "MAXILA",
  "MANDIBLE",
  "MANDIBULA",
  "ANTAGONIST",
  "ANTAGONISTA",
  "OPOSITOR",
  "OPONENTE",
  "JAW",
  "SCAN",
  "BITE",
  "GINGIVA",
  "GENGIVA",
  "GENGIVAL",
  "MASCARA",
  "MASK",
  "DIE",
  "DIES",
  "TROQUEL",
  "TROQUEIS",
  "COM",
  "SEM",
  "SOLIDO",
  "MACICO",
  "CROWN",
  "COROA",
  "WAXUP",
  "SLM",
  "INLAY",
  "ONLAY",
  "OVERLAY",
  "VENEER",
  "FACETA",
  "FACETAS",
  "COPING",
  "PONTIC",
  "PONTICO",
  "PROVISORIA",
  "ABUTMENT",
  "BRIDGE",
  "PONTE",
  "SPLINT",
  "PLACA",
  "MIORRELAXANTE",
  "BRUXISMO",
  "GUIDE",
  "GUIA",
  "SURGICAL",
  "CIRURGICO",
  "ALINHADOR",
  "ALIGNER",
  "SETUP",
  "ESTUDO",
  "PROTESE",
  "DENTADURA",
  "PROTOCOLO",
  "IMPLANTE",
  "DENTE",
  "DENTES",
  "PROVA",
  "PROVISORIO",
  "CERAMICA",
  "CARGA",
  "FINAL",
  "AJUSTADO",
  "CORRIGIDO",
  "REPRINT",
  "HOLLOW",
  "SOLID",
  "TRIMMED",
  "MERGED",
  "EXOCAD",
  "3SHAPE",
  "MEDIT",
  "CAD",
  "ARCH",
  "ARCADA",
  "WORK",
  "TRABALHO",
  "DENTAL",
  "LAB",
  "LABORATORIO",
  "STL",
  "OBJ",
  "3MF",
  "PLY",
]);

const NAME_CONNECTORS = new Set(["DE", "DA", "DO", "DOS", "DAS", "E", "DEL", "VON", "VAN"]);

/** Verifica se uma palavra individual é claramente um marcador de clínica/sigla de rede. */
function isClinicIndicatorWord(word: string): boolean {
  const w = normalizeToken(word).replace(/[^A-Z0-9]/g, "");
  if (!w) return false;
  if (CLINIC_PREFIX_KEYWORDS.has(w)) return true;
  if (CLINIC_STANDALONE_BRANDS.has(w)) return true;
  if (CLINIC_ACRONYMS.has(w)) return true;
  if (CLINIC_BRAND_STEM_RE.test(w)) return true;
  // Sigla de 2 a 4 letras apenas consoantes (ex.: BSB, RDC, CLN, CDD, VDF) — nunca é nome próprio
  if (/^[A-Z]{2,4}$/.test(w) && !/[AEIOUY]/.test(w)) return true;
  return false;
}

/** Verifica se uma palavra é marca autônoma (não consome a próxima palavra como parte da clínica). */
function isStandaloneClinicWord(word: string): boolean {
  const w = normalizeToken(word).replace(/[^A-Z0-9]/g, "");
  if (!w) return false;
  if (CLINIC_STANDALONE_BRANDS.has(w)) return true;
  if (CLINIC_BRAND_STEM_RE.test(w) && !CLINIC_PREFIX_KEYWORDS.has(w)) return true;
  return false;
}

/** Verifica se um bloco de texto representa uma clínica / filial / doutor. */
function looksLikeClinicSegment(raw: string, knownClinics: string[] = []): boolean {
  const norm = normalizeToken(raw).replace(/[-–—|/]+/g, " ").replace(/\s+/g, " ").trim();
  if (!norm) return false;

  for (const clinic of knownClinics) {
    const cn = normalizeToken(clinic).replace(/[-–—|/]+/g, " ").replace(/\s+/g, " ").trim();
    if (cn.length >= 3 && (norm === cn || norm.includes(cn) || cn.includes(norm) && norm.length >= 4)) {
      return true;
    }
  }

  const words = norm.split(/\s+/).filter(Boolean);
  for (const w of words) {
    if (isClinicIndicatorWord(w)) return true;
  }
  return false;
}

/** Verifica se um token é um número de dente FDI válido (11-18, 21-28, 31-38, 41-48 ou decíduos 51-85). */
function isFdiToothToken(raw: string): boolean {
  if (!/^\d{2}$/.test(raw)) return false;
  const n = Number(raw);
  const quad = Math.floor(n / 10);
  const tooth = n % 10;
  if (quad >= 1 && quad <= 4) return tooth >= 1 && tooth <= 8;
  if (quad >= 5 && quad <= 8) return tooth >= 1 && tooth <= 5;
  return false;
}

function inferArchFromTeeth(teethList: string[], normalizedFull: string): "SUP" | "INF" | null {
  if (teethList.length > 0) {
    let hasUpper = false;
    let hasLower = false;
    for (const t of teethList) {
      const q = Math.floor(Number(t) / 10);
      if (q === 1 || q === 2 || q === 5 || q === 6) hasUpper = true;
      if (q === 3 || q === 4 || q === 7 || q === 8) hasLower = true;
    }
    if (hasUpper && !hasLower) return "SUP";
    if (hasLower && !hasUpper) return "INF";
  }
  if (/\b(SUPERIOR|SUP|UPPER|MAXILA|MAXILLA)\b/.test(normalizedFull)) return "SUP";
  if (/\b(INFERIOR|INF|LOWER|MANDIBULA|MANDIBLE)\b/.test(normalizedFull)) return "INF";
  return null;
}

/**
 * Limpa palavras CAD no final de um segmento de nome (ex.: "MONICA CAVALCANTI modelo sup" -> "MONICA CAVALCANTI").
 * Retorna null se o segmento contiver dígitos, símbolos inválidos ou começar com ruído CAD.
 */
function cleanHumanNameSegment(raw: string): string | null {
  const norm = normalizeToken(raw);
  if (!norm || norm.length < 2) return null;
  if (/\d/.test(norm)) return null;
  if (!/^[A-Z\s'.]+$/.test(norm)) return null;

  const words = norm.split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;

  // Se a primeira palavra já é jargão CAD (ex.: "MODELO SUP", "COROA IMPLANTE"), não é nome de paciente
  if (CAD_NOISE_WORDS.has(words[0])) return null;

  // Remove sufixos CAD ao final do segmento (ex.: "MONICA CAVALCANTI MODELO SUP")
  let end = words.length;
  while (end > 0 && CAD_NOISE_WORDS.has(words[end - 1])) {
    end--;
  }
  const kept = words.slice(0, end);
  if (kept.length === 0) return null;

  let meaningful = 0;
  for (const w of kept) {
    if (CAD_NOISE_WORDS.has(w)) return null;
    if (!NAME_CONNECTORS.has(w) && w.length >= 2) meaningful++;
  }
  if (meaningful === 0) return null;
  return kept.join(" ");
}

/** Verifica se um token representa parte de um nome humano (apenas letras/espaços, não é jargão CAD). */
function isHumanNameSegment(raw: string): boolean {
  return cleanHumanNameSegment(raw) !== null;
}

/** Palavras que indicam tipo de peça (ordem importa: checar SEM antes de COM). */
export function detectWorkType(normalized: string): string | null {
  const has = (kw: string) => normalized.includes(kw);
  if (has("SEM TROQUEL") || has("SEM TROQUEIS") || has("SOLIDO") || has("MACICO") || has("SEM DENTE")) {
    return "MODELO_SEM_TROQUEL";
  }
  if (has("ALINHADOR") || has("ALIGNER") || has("SETUP")) return "ALINHADOR";
  if (has("GUIA") || has("SURGICAL") || has("CIRURGICO")) return "GUIA_CIRURGICO";
  if (has("ESTUDO")) return "MODELO_ESTUDO";
  if (has("PROTESE") || has("DENTADURA") || has("PROTOCOLO")) return "PROTOCOLO";
  if (has("ANTAGONISTA") || has("OPOSITOR") || has("OPONENTE")) return "ANTAGONISTA";
  if (has("GENGIVA") || has("GENGIVAL") || has("MASCARA") || has("MASK")) return "GENGIVA";
  if (has("MIORRELAXANTE") || has("PLACA") || has("BRUXISMO")) return "PLACA";
  if (has("COROA") && has("IMPLANTE")) return "COROA_SOBRE_IMPLANTE";
  if (has("COROA") && has("DENTE") && !has("TROQUEL")) return "COROA_SOBRE_DENTE";
  if (has("COROA")) return "COROA";
  if (has("CERAMICA") || has("CARGA")) return "CERAMICA_DE_CARGA";
  if (
    !has("MODELBASE") &&
    !has("MODELGINGIVA") &&
    (has("CROWN") ||
      has("WAXUP") ||
      has("INLAY") ||
      has("ONLAY") ||
      has("OVERLAY") ||
      has("VENEER") ||
      has("FACETA") ||
      has("COPING") ||
      has("PONTIC") ||
      has("PONTICO") ||
      has("PROVISORIO") ||
      has("PROVISORIA") ||
      has("BRIDGE"))
  ) {
    return "COROA";
  }
  if (has("TROQUEL") || has("TROQUEIS") || has("COM TROQUEL")) return "MODELO_COM_TROQUEL";
  return null;
}

/** Detecta indicação de revisão ou versão no nome do arquivo (ex: v2, _final, _rev1) */
export function detectVersionTag(fileName: string): string | null {
  const base = stripExtension(fileName);
  const match = base.match(/[-_\s.](V\d+|REV\d+|VERSAO\d+|FINAL|AJUSTADO|CORRIGIDO|REPRINT)(\b|[-_\s.])/i);
  if (match) {
    return match[1].toLowerCase();
  }
  return null;
}

export interface WorkTypeBadgeInfo {
  label: string;
  badgeClass: string;
  dotColor: string;
}

export function getWorkTypeBadgeInfo(workType: string | null | undefined): WorkTypeBadgeInfo {
  switch (workType) {
    case "ALINHADOR":
      return { label: "Alinhador", badgeClass: "bg-cyan-500/15 text-cyan-400 border-cyan-500/30", dotColor: "#06b6d4" };
    case "MODELO_COM_TROQUEL":
      return { label: "Com Troquel", badgeClass: "bg-purple-500/15 text-purple-400 border-purple-500/30", dotColor: "#a855f7" };
    case "MODELO_SEM_TROQUEL":
      return { label: "Sem Troquel", badgeClass: "bg-slate-500/15 text-slate-300 border-slate-500/30", dotColor: "#94a3b8" };
    case "PLACA":
      return { label: "Placa / Bruxis.", badgeClass: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30", dotColor: "#10b981" };
    case "GUIA_CIRURGICO":
      return { label: "Guia Cirúrgico", badgeClass: "bg-amber-500/15 text-amber-400 border-amber-500/30", dotColor: "#f59e0b" };
    case "ANTAGONISTA":
      return { label: "Antagonista", badgeClass: "bg-pink-500/15 text-pink-400 border-pink-500/30", dotColor: "#ec4899" };
    case "GENGIVA":
      return { label: "Gengiva", badgeClass: "bg-rose-500/15 text-rose-400 border-rose-500/30", dotColor: "#f43f5e" };
    case "COROA":
    case "COROA_SOBRE_DENTE":
    case "COROA_SOBRE_IMPLANTE":
      return { label: "Coroa", badgeClass: "bg-indigo-500/15 text-indigo-400 border-indigo-500/30", dotColor: "#6366f1" };
    case "CERAMICA_DE_CARGA":
      return { label: "Carga Cerâmica", badgeClass: "bg-violet-500/15 text-violet-400 border-violet-500/30", dotColor: "#8b5cf6" };
    case "MODELO_ESTUDO":
      return { label: "Estudo", badgeClass: "bg-blue-500/15 text-blue-400 border-blue-500/30", dotColor: "#3b82f6" };
    case "PROTOCOLO":
      return { label: "Protocolo", badgeClass: "bg-teal-500/15 text-teal-400 border-teal-500/30", dotColor: "#14b8a6" };
    default:
      return { label: "Modelo", badgeClass: "bg-slate-800 text-slate-300 border-slate-700", dotColor: "#64748b" };
  }
}

function detectClinic(
  tokens: string[],
  normalizedFull: string,
  knownClinics: string[]
): string | null {
  // 1. Clínica já cadastrada no sistema (a mais longa ganha).
  let best: string | null = null;
  for (const clinic of knownClinics) {
    const norm = normalizeToken(clinic);
    if (norm.length >= 3 && normalizedFull.includes(norm)) {
      if (!best || norm.length > normalizeToken(best).length) best = clinic.trim();
    }
  }
  if (best) return best;

  // 2. Padrão "DR/DRA/DOUTOR + nome" ou "CLINICA/ODONTO + nome"
  const upper = tokens.map((t) => normalizeToken(t));
  for (let i = 0; i < upper.length; i++) {
    const cur = upper[i];
    if (CLINIC_PREFIXES.includes(cur) && upper[i + 1]) {
      return `${tokens[i].trim()} ${tokens[i + 1].trim()}`.trim();
    }
    for (const prefix of CLINIC_PREFIXES) {
      if (cur.startsWith(prefix + " ") && cur.length > prefix.length + 2) {
        return tokens[i].trim();
      }
    }
  }
  return null;
}

const CODE_LIKE = /^([A-ZÀ-Ú]*\d+[A-Z0-9]*|\d{2,})$/;
const EXPLICIT_PATIENT_CODE_RE = /^(PACIENTE|PAC|PCT|PT)\d+[A-Z0-9]*$/;
const LOOSE_FIELD_SEP_RE = /\s+[-–—]\s*|\s*[-–—]\s+|--+|\s*\|\s*/;

interface ExtractedPatientSegment {
  patient: string | null;
  teeth: string | null;
  isExplicitCode: boolean;
  wordCount: number;
  firstTokenWordCount: number;
}

/** Extrai o nome do paciente (ou código PACxx) e dentes FDI a partir de um segmento que começa no paciente. */
function extractPatientAndTeethFromSegment(segment: string): ExtractedPatientSegment {
  const toks = splitTokens(segment);
  if (toks.length === 0) {
    return { patient: null, teeth: null, isExplicitCode: false, wordCount: 0, firstTokenWordCount: 0 };
  }

  const firstCompact = normalizeToken(toks[0]).replace(/\s+/g, "");
  if (EXPLICIT_PATIENT_CODE_RE.test(firstCompact)) {
    const teethList: string[] = [];
    for (let k = 1; k < toks.length; k++) {
      if (isFdiToothToken(toks[k])) teethList.push(toks[k]);
    }
    return {
      patient: toks[0].trim().toUpperCase(),
      teeth: teethList.length > 0 ? teethList.join("-") : null,
      isExplicitCode: true,
      wordCount: 1,
      firstTokenWordCount: 1,
    };
  }

  const nameParts: string[] = [];
  let idx = 0;
  let firstTokenWordCount = 0;
  while (idx < toks.length) {
    const cleaned = cleanHumanNameSegment(toks[idx]);
    if (!cleaned) break;
    if (idx === 0) firstTokenWordCount = cleaned.split(/\s+/).length;
    nameParts.push(cleaned);
    // Se o token original já tinha ruído CAD removido no final (ex.: "MONICA CAVALCANTI modelo sup"),
    // o nome do paciente termina aqui.
    if (cleaned !== normalizeToken(toks[idx])) {
      idx++;
      break;
    }
    idx++;
  }

  if (nameParts.length === 0) {
    return { patient: null, teeth: null, isExplicitCode: false, wordCount: 0, firstTokenWordCount: 0 };
  }

  const teethList: string[] = [];
  for (let k = idx; k < toks.length; k++) {
    if (isFdiToothToken(toks[k])) teethList.push(toks[k]);
  }
  const fullName = nameParts.join(" ").replace(/\s+/g, " ").trim().toUpperCase();
  const wordCount = fullName.split(/\s+/).filter(Boolean).length;
  return {
    patient: fullName,
    teeth: teethList.length > 0 ? teethList.join("-") : null,
    isExplicitCode: false,
    wordCount,
    firstTokenWordCount,
  };
}

/**
 * Remove prefixo de clínica caso ainda tenha vazado para o início da string do paciente
 * (ex.: arquivos com tudo separado só por espaço ou hífen simples:
 * "ODC-PLANALTINA-MONICA-CAVALCANTI-16.stl" ou "ODONTO LINHARES CRISTIANE FRANCISCA").
 */
export function stripLeadingClinicFromPatient(
  rawPatient: string,
  knownClinics: string[] = []
): { patient: string; strippedClinic: string | null } {
  const clean = normalizeToken(rawPatient);
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return { patient: clean, strippedClinic: null };

  // 1. Clínica já conhecida cadastrada no sistema no início da string (a mais longa ganha)
  const sortedKnown = [...knownClinics]
    .map((c) => ({
      orig: c.trim(),
      words: normalizeToken(c).replace(/[-–—|/]+/g, " ").split(/\s+/).filter(Boolean),
    }))
    .filter((c) => c.words.length > 0)
    .sort((a, b) => b.words.length - a.words.length);

  for (const kc of sortedKnown) {
    if (words.length > kc.words.length) {
      let match = true;
      for (let i = 0; i < kc.words.length; i++) {
        if (words[i] !== kc.words[i]) {
          match = false;
          break;
        }
      }
      if (match) {
        return {
          patient: words.slice(kc.words.length).join(" "),
          strippedClinic: kc.orig,
        };
      }
    }
  }

  // 2. Palavra/sigla indicadora de clínica no início do nome
  if (!isClinicIndicatorWord(words[0])) {
    return { patient: clean, strippedClinic: null };
  }

  let cut = 0;
  // Marca autônoma (ex.: SORRIDENTS, ODONTOPRIME, IMPLANTOCENTER)
  if (isStandaloneClinicWord(words[0])) {
    cut = 1;
    // Se a 2ª palavra também for sigla/unidade (ex.: "SORRIDENTS BSB MONICA") e ainda sobrar nome, consome
    while (cut < words.length - 1 && isClinicIndicatorWord(words[cut])) {
      cut++;
    }
  } else {
    // Prefixo ou sigla de clínica (ex.: ODC, OMB, DR, DRA, CLINICA, ODONTO, DENTAL, ORAL)
    cut = 1;
    // Consome palavras adicionais que também sejam indicadoras de clínica (ex.: "OMB DENTAL GOIANIA RENATO")
    while (cut < words.length - 1 && isClinicIndicatorWord(words[cut])) {
      cut++;
    }
    // Consome 1 nome/cidade/unidade complementar da clínica (ex.: "ODC PLANALTINA", "DR PAULO", "ODONTO LINHARES")
    // desde que ainda sobre pelo menos 1 nome de paciente (e preferencialmente 2 quando houver 3+ palavras).
    const remainingAfterCompanion = words.length - (cut + 1);
    if (remainingAfterCompanion >= 2 || (cut === 1 && remainingAfterCompanion >= 1 && words.length >= 3)) {
      cut++;
    }
  }

  if (cut > 0 && cut < words.length) {
    return {
      patient: words.slice(cut).join(" "),
      strippedClinic: words.slice(0, cut).join(" "),
    };
  }
  return { patient: clean, strippedClinic: null };
}

/**
 * Tenta extrair o padrão estruturado de laboratório com OS numérica:
 *   `[CLINICA_]OS - NOME DO PACIENTE - [DENTES FDI] - [modelbase]`
 */
function parseLabStructuredName(
  base: string,
  normalizedFull: string,
  knownClinics: string[]
): {
  clinic: string | null;
  orderCode: string | null;
  patient: string;
  teeth: string | null;
  arch: "SUP" | "INF" | null;
} | null {
  const osMatch = base.match(/^(?:(.+?)[_\s-]+)?(?:OS\s*#?\s*)?(\d{3,7})\s*[-_–—]+\s*(.+)$/i);
  if (!osMatch) return null;

  const rawPrefix = (osMatch[1] || "").trim();
  const orderCode = osMatch[2].trim();
  const rest = osMatch[3].trim();

  // Caso raro: OS primeiro e clínica depois (ex.: "6314 - ODONTO LINHARES - CRISTIANE FRANCISCA - 17-modelbase")
  const looseFromRest = parseLooseDelimitedName(rest, normalizedFull, knownClinics);
  if (looseFromRest && looseFromRest.clinic && !rawPrefix) {
    return {
      clinic: looseFromRest.clinic,
      orderCode,
      patient: looseFromRest.patient,
      teeth: looseFromRest.teeth,
      arch: looseFromRest.arch,
    };
  }

  const extracted = extractPatientAndTeethFromSegment(rest);
  if (!extracted.patient || extracted.isExplicitCode) return null;

  const stripped = stripLeadingClinicFromPatient(extracted.patient, knownClinics);
  const clinicFromPrefix = rawPrefix.length >= 2 ? rawPrefix.replace(/[-_\s]+$/, "").trim() : null;
  const clinic = clinicFromPrefix || stripped.strippedClinic;
  const teethArr = extracted.teeth ? extracted.teeth.split("-") : [];

  return {
    clinic,
    orderCode,
    patient: stripped.patient,
    teeth: extracted.teeth,
    arch: inferArchFromTeeth(teethArr, normalizedFull),
  };
}

/**
 * Tenta extrair o padrão universal de pasta/Drive/Exocad separado por `_`:
 *   `CLINICA_PACIENTE[-DENTES][-modelbase]`
 * Exemplos:
 *   "ODC -PLANALTINA_MONICA CAVALCANTI- modelo sup" -> clinic: "ODC -PLANALTINA", patient: "MONICA CAVALCANTI"
 *   "ODC -PLANALTINA_MONICA CAVALCANTI--33-32-31-41-42-43-modelbase" -> clinic: "ODC -PLANALTINA", patient: "MONICA CAVALCANTI"
 *   "QUALQUER CLINICA_JOAO PEDRO-16-modelbase" -> clinic: "QUALQUER CLINICA", patient: "JOAO PEDRO"
 *   "SORRIDENTS_RAYSSA-MENDES-16-modelbase" -> clinic: "SORRIDENTS", patient: "RAYSSA MENDES"
 * Preserva nomes sem clínica como "TELMA_ALVES_36_46_modelbase" e "PAC123_MODELO".
 */
function parseUnderscoreClinicName(
  base: string,
  normalizedFull: string,
  knownClinics: string[]
): {
  clinic: string;
  patient: string;
  teeth: string | null;
  arch: "SUP" | "INF" | null;
} | null {
  if (!base.includes("_")) return null;
  const uParts = base
    .split(/_+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (uParts.length < 2) return null;

  const finalize = (leftParts: string[], rightParts: string[]) => {
    const clinicRaw = leftParts.join(" ").replace(/[-_\s]+$/, "").trim();
    const rightRaw = rightParts.join("_");
    const extracted = extractPatientAndTeethFromSegment(rightRaw);
    if (!extracted.patient) return null;
    const stripped = extracted.isExplicitCode
      ? { patient: extracted.patient, strippedClinic: null }
      : stripLeadingClinicFromPatient(extracted.patient, knownClinics);
    const teethArr = extracted.teeth ? extracted.teeth.split("-") : [];
    const knownMatch = detectClinic(splitTokens(clinicRaw), normalizeToken(clinicRaw), knownClinics);
    return {
      clinic: knownMatch || clinicRaw,
      patient: stripped.patient,
      teeth: extracted.teeth,
      arch: inferArchFromTeeth(teethArr, normalizedFull),
    };
  };

  // Passo A (estrutural forte — da direita para a esquerda):
  // Se o pedaço à direita de `_` JÁ contém código explícito (`PAC45`) OU um nome completo de 2+ palavras
  // usando espaço (`MONICA CAVALCANTI`) ou hífen (`RAYSSA-MENDES`), então TUDO antes do `_` é clínica/pasta!
  for (let k = uParts.length - 1; k >= 1; k--) {
    const rightRaw = uParts.slice(k).join("_");
    const cand = extractPatientAndTeethFromSegment(rightRaw);
    if (!cand.patient) continue;

    const strongSplit =
      cand.isExplicitCode ||
      cand.firstTokenWordCount >= 2 ||
      (cand.wordCount >= 2 && /[-–—]/.test(uParts[k]));

    if (strongSplit) {
      return finalize(uParts.slice(0, k), uParts.slice(k));
    }
  }

  // Passo B (clínica conhecida ou prefixo/sigla de clínica à esquerda — da esquerda para a direita):
  // Ex.: "ODC -PLANALTINA_MONICA-modelo sup", "SORRIDENTS_JAMILE-sup", "ODC_PLANALTINA_MONICA_CAVALCANTI_16"
  const firstPart = uParts[0];
  const rest1 = extractPatientAndTeethFromSegment(uParts.slice(1).join("_"));
  if (rest1.patient) {
    // Clínica com 2 pedaços separados por `_` (ex.: "ODC_PLANALTINA_MONICA_CAVALCANTI_16")
    if (
      uParts.length >= 4 &&
      isClinicIndicatorWord(firstPart) &&
      !isStandaloneClinicWord(firstPart) &&
      !/[-–—\s]/.test(firstPart)
    ) {
      const rest2 = extractPatientAndTeethFromSegment(uParts.slice(2).join("_"));
      if (rest2.patient && rest2.wordCount >= 2) {
        return finalize(uParts.slice(0, 2), uParts.slice(2));
      }
    }

    const leftIsClinic =
      looksLikeClinicSegment(firstPart, knownClinics) ||
      /[-–—/|0-9]/.test(firstPart) ||
      (/\s/.test(firstPart) && /[-–—]/.test(uParts[1]));

    if (leftIsClinic) {
      return finalize([firstPart], uParts.slice(1));
    }
  }

  return null;
}

/**
 * Tenta extrair o padrão de blocos separados por travessão espaçado (` - `), `--` ou `|`:
 *   `CLINICA - PACIENTE - [DENTES / MODELO]`
 *   `CLINICA - FILIAL - PACIENTE - [DENTES / MODELO]`
 *   `PACIENTE - CLINICA - [DENTES / MODELO]`
 */
function parseLooseDelimitedName(
  base: string,
  normalizedFull: string,
  knownClinics: string[]
): {
  clinic: string | null;
  patient: string;
  teeth: string | null;
  arch: "SUP" | "INF" | null;
} | null {
  if (!LOOSE_FIELD_SEP_RE.test(base)) return null;

  const rawBlocks = base
    .split(LOOSE_FIELD_SEP_RE)
    .map((b) => b.trim())
    .filter(Boolean);
  if (rawBlocks.length < 2) return null;

  // Coleta dentes FDI presentes nos blocos
  const allTeeth: string[] = [];
  for (const b of rawBlocks) {
    for (const tok of splitTokens(b)) {
      if (isFdiToothToken(tok)) allTeeth.push(tok);
    }
  }

  // Classifica blocos candidatos (ignorando blocos que são só CAD noise ou só dentes)
  interface BlockInfo {
    raw: string;
    isClinic: boolean;
    extracted: ExtractedPatientSegment;
    isPureCode: boolean;
  }

  const candidates: BlockInfo[] = [];
  for (const b of rawBlocks) {
    const toks = splitTokens(b);
    const allTeethOrNoise = toks.every((t) => isFdiToothToken(t) || CAD_NOISE_WORDS.has(normalizeToken(t)));
    if (allTeethOrNoise) continue;

    const extracted = extractPatientAndTeethFromSegment(b);
    const compact = normalizeToken(b).replace(/\s+/g, "");
    const isPureCode =
      !extracted.patient &&
      CODE_LIKE.test(compact) &&
      !(/^(MM|CM)$/.test(compact.slice(-2)) && /^\d/.test(compact)) &&
      !(/^\d{3,4}$/.test(compact) && Number(compact) >= 1900 && Number(compact) <= 2100) &&
      !/^(V\d+|REV\d+|VERSAO\d+)$/.test(compact);

    if (!extracted.patient && !isPureCode && !looksLikeClinicSegment(b, knownClinics)) continue;

    candidates.push({
      raw: b,
      isClinic: looksLikeClinicSegment(b, knownClinics),
      extracted,
      isPureCode,
    });
  }

  if (candidates.length === 0) return null;

  // Apenas 1 bloco válido (ex.: "MONICA CAVALCANTI - modelo sup") -> paciente sem clínica
  if (candidates.length === 1) {
    const only = candidates[0];
    if (only.extracted.patient) {
      const stripped = stripLeadingClinicFromPatient(only.extracted.patient, knownClinics);
      return {
        clinic: stripped.strippedClinic,
        patient: stripped.patient,
        teeth: allTeeth.length > 0 ? allTeeth.join("-") : only.extracted.teeth,
        arch: inferArchFromTeeth(allTeeth, normalizedFull),
      };
    }
    return null;
  }

  // 2+ blocos válidos: separa blocos de clínica dos blocos de paciente!
  const nonClinic = candidates.filter((c) => !c.isClinic);
  const clinicBlocks = candidates.filter((c) => c.isClinic);

  // Caso 1: existe exatamente 1 bloco não-clínica (ex.: "DR PAULO - TELMA ALVES", "DRA MARIA - 102", "BEATRIZ SOUZA - ODONTO LINHARES")
  if (nonClinic.length === 1 && clinicBlocks.length >= 1) {
    const target = nonClinic[0];
    const patient = target.extracted.patient || target.raw.trim().toUpperCase();
    const teethList = allTeeth.length > 0 ? allTeeth : target.extracted.teeth ? target.extracted.teeth.split("-") : [];
    const clinicJoined = clinicBlocks.map((c) => c.raw).join(" - ");
    const knownMatch = detectClinic(splitTokens(clinicJoined), normalizeToken(clinicJoined), knownClinics);
    return {
      clinic: knownMatch || clinicJoined,
      patient,
      teeth: teethList.length > 0 ? teethList.join("-") : null,
      arch: inferArchFromTeeth(teethList, normalizedFull),
    };
  }

  // Caso 2: 2+ blocos não-clínica (ex.: "STUDIO VIDA - GOIANIA - BEATRIZ SOUZA" ou "PLANALTINA - MONICA - modelo sup")
  // O último bloco humano antes dos dentes/CAD é o PACIENTE; todos os anteriores são CLÍNICA/FILIAL!
  if (nonClinic.length >= 2) {
    const last = nonClinic[nonClinic.length - 1];
    const prev = candidates.filter((c) => c !== last);
    const hasSymmetricSep = /\s+[-–—]\s+|--+|\|/.test(base);
    const shouldSplit =
      last.extracted.wordCount >= 2 ||
      clinicBlocks.length > 0 ||
      prev.some((p) => /\s/.test(p.raw)) ||
      hasSymmetricSep;

    if (shouldSplit && (last.extracted.patient || last.isPureCode)) {
      const patient = last.extracted.patient || last.raw.trim().toUpperCase();
      const clinicJoined = prev.map((c) => c.raw).join(" - ");
      const knownMatch = detectClinic(splitTokens(clinicJoined), normalizeToken(clinicJoined), knownClinics);
      const teethList = allTeeth.length > 0 ? allTeeth : last.extracted.teeth ? last.extracted.teeth.split("-") : [];
      return {
        clinic: knownMatch || clinicJoined,
        patient,
        teeth: teethList.length > 0 ? teethList.join("-") : null,
        arch: inferArchFromTeeth(teethList, normalizedFull),
      };
    }
  }

  return null;
}

function detectPatientFallback(tokens: string[], clinicTokens: Set<string>): {
  patient: string | null;
  teeth: string | null;
} {
  const usable = tokens.filter((t) => !clinicTokens.has(normalizeToken(t)));

  // 1. Código explícito de paciente com prefixo (ex.: "PAC123", "PAC45", "PACIENTE102")
  for (const t of usable) {
    const n = normalizeToken(t).replace(/\s+/g, "");
    if (EXPLICIT_PATIENT_CODE_RE.test(n)) {
      return { patient: t.trim().toUpperCase(), teeth: null };
    }
  }

  // 2. Sequência contígua de tokens que formam nome humano real (ex.: "TELMA ALVES", "RAYSSA-MENDES")
  const nameParts: string[] = [];
  let nameEndIdx = -1;
  for (let i = 0; i < usable.length; i++) {
    const cleaned = cleanHumanNameSegment(usable[i]);
    if (cleaned) {
      nameParts.push(cleaned);
      nameEndIdx = i;
      if (cleaned !== normalizeToken(usable[i])) break;
    } else if (nameParts.length > 0) {
      break;
    }
  }
  if (nameParts.length > 0) {
    const teethList: string[] = [];
    for (let k = nameEndIdx + 1; k < usable.length; k++) {
      if (isFdiToothToken(usable[k].trim())) teethList.push(usable[k].trim());
    }
    return {
      patient: nameParts.join(" ").replace(/\s+/g, " ").toUpperCase(),
      teeth: teethList.length > 0 ? teethList.join("-") : null,
    };
  }

  // 3. Token numérico/código legado quando não há nome humano (ex.: "DRA MARIA - 102 - PLACA.stl")
  for (const t of usable) {
    const n = normalizeToken(t).replace(/\s+/g, "");
    if (CODE_LIKE.test(n)) {
      if (/^(MM|CM)$/.test(n.slice(-2)) && /^\d/.test(n)) continue;
      if (/^\d{3,4}$/.test(n) && Number(n) >= 1900 && Number(n) <= 2100) continue;
      if (/^(V\d+|REV\d+|VERSAO\d+)$/.test(n)) continue;
      return { patient: t.trim().toUpperCase(), teeth: null };
    }
  }

  // 4. Primeiro token útil que não seja tipo de peça.
  for (const t of usable) {
    const n = normalizeToken(t);
    if (!CAD_NOISE_WORDS.has(n)) return { patient: t.trim().toUpperCase(), teeth: null };
  }
  return { patient: usable.length > 0 ? usable[0].trim().toUpperCase() : null, teeth: null };
}

export function parseFileName(fileName: string, knownClinics: string[] = []): ParsedFileName {
  const base = stripExtension(fileName);
  const tokens = splitTokens(base);
  const normalizedFull = normalizeToken(tokens.join(" "));
  const workType = detectWorkType(normalizedFull);
  const version = detectVersionTag(fileName);

  // 1. Padrão estruturado de laboratório com OS numérica (CLINICA_OS-NOME-DENTES-modelbase)
  const structured = parseLabStructuredName(base, normalizedFull, knownClinics);
  if (structured) {
    const knownClinic = detectClinic(tokens, normalizedFull, knownClinics);
    return {
      clinic: knownClinic || structured.clinic,
      patient: structured.patient.slice(0, 60),
      orderCode: structured.orderCode,
      teeth: structured.teeth,
      arch: structured.arch,
      workType,
      version,
    };
  }

  // 2. Padrão universal separado por `_` sem OS (ex.: "ODC -PLANALTINA_MONICA CAVALCANTI- modelo sup.stl")
  const byUnderscore = parseUnderscoreClinicName(base, normalizedFull, knownClinics);
  if (byUnderscore) {
    return {
      clinic: byUnderscore.clinic,
      patient: byUnderscore.patient.slice(0, 60),
      orderCode: null,
      teeth: byUnderscore.teeth,
      arch: byUnderscore.arch,
      workType,
      version,
    };
  }

  // 3. Padrão de blocos separados por travessão espaçado ` - `, `--` ou `|`
  const byLoose = parseLooseDelimitedName(base, normalizedFull, knownClinics);
  if (byLoose) {
    return {
      clinic: byLoose.clinic,
      patient: byLoose.patient.slice(0, 60),
      orderCode: null,
      teeth: byLoose.teeth,
      arch: byLoose.arch,
      workType,
      version,
    };
  }

  // 4. Fallback para padrões legados / hífens simples / só espaços
  let clinic = detectClinic(tokens, normalizedFull, knownClinics);
  const clinicTokens = new Set<string>();
  if (clinic) {
    for (const part of clinic.split(/\s+/)) clinicTokens.add(normalizeToken(part));
    clinicTokens.add(normalizeToken(clinic));
  }

  const fallback = detectPatientFallback(tokens, clinicTokens);
  let patient = fallback.patient;
  if (!patient && tokens.length > 0) patient = tokens[0].trim().toUpperCase();

  // 5. Trava final: garante que prefixos de clínica (ex.: "ODC-PLANALTINA-MONICA-CAVALCANTI") nunca fiquem no nome
  if (patient && !EXPLICIT_PATIENT_CODE_RE.test(patient.replace(/\s+/g, ""))) {
    const stripped = stripLeadingClinicFromPatient(patient, knownClinics);
    patient = stripped.patient;
    if (!clinic && stripped.strippedClinic) clinic = stripped.strippedClinic;
  }

  if (patient && patient.length > 60) patient = patient.slice(0, 60);

  const teethArr = fallback.teeth ? fallback.teeth.split("-") : [];
  const arch = inferArchFromTeeth(teethArr, normalizedFull);

  return {
    clinic,
    patient,
    orderCode: null,
    teeth: fallback.teeth,
    arch,
    workType,
    version,
  };
}

/**
 * Analisa um lote inteiro de arquivos juntos: além do parser individual,
 * identifica prefixos comuns de clínicas inéditas presentes em 2+ pacientes diferentes
 * (ex.: "VITA BELLA-MARIA.stl" e "VITA BELLA-JOAO.stl" -> clínica "VITA BELLA", pacientes "MARIA" e "JOAO"),
 * sem jamais cortar primeiros nomes repetidos de pessoas (ex.: "MARIA CLARA" e "MARIA LUCIENE").
 */
export function parseFileNamesBatch(
  fileNames: string[],
  knownClinics: string[] = []
): ParsedFileName[] {
  const results = fileNames.map((f) => parseFileName(f, knownClinics));
  if (results.length < 2) return results;

  // Passo 1: prefixo antes de `_` repetido em 2+ arquivos cujos restos são nomes humanos distintos
  const byUnderscorePrefix = new Map<string, number[]>();
  fileNames.forEach((fn, idx) => {
    if (results[idx].clinic) return;
    const base = stripExtension(fn);
    const uIdx = base.indexOf("_");
    if (uIdx <= 1) return;
    const pref = normalizeToken(base.slice(0, uIdx));
    if (!pref) return;
    const list = byUnderscorePrefix.get(pref) || [];
    list.push(idx);
    byUnderscorePrefix.set(pref, list);
  });

  byUnderscorePrefix.forEach((indices, pref) => {
    if (indices.length < 2) return;
    const distinctRemainders = new Set<string>();
    const extractedByIdx = new Map<number, ExtractedPatientSegment>();
    let allMultiWordRemainders = true;
    for (const idx of indices) {
      const base = stripExtension(fileNames[idx]);
      const right = base.slice(base.indexOf("_") + 1);
      const cand = extractPatientAndTeethFromSegment(right);
      if (cand.patient) {
        distinctRemainders.add(cand.patient);
        extractedByIdx.set(idx, cand);
        if (cand.wordCount < 2 && !cand.isExplicitCode) {
          allMultiWordRemainders = false;
        }
      }
    }
    // Só remove o prefixo compartilhado antes de `_` se o prefixo tem cara de clínica/unidade
    // OU se cada arquivo já traz nome+sobrenome completo depois do `_` (protege "MARIA_CLARA" + "MARIA_LUCIENE").
    const safePrefix =
      /\s|[-–—/|0-9]/.test(pref) ||
      looksLikeClinicSegment(pref, knownClinics) ||
      allMultiWordRemainders;
    if (distinctRemainders.size >= 2 && safePrefix) {
      for (const idx of indices) {
        const cand = extractedByIdx.get(idx);
        if (!cand?.patient) continue;
        const origBase = stripExtension(fileNames[idx]);
        const origPrefix = origBase.slice(0, origBase.indexOf("_")).trim();
        results[idx] = {
          ...results[idx],
          clinic: origPrefix || pref,
          patient: cand.patient.slice(0, 60),
          teeth: cand.teeth || results[idx].teeth,
        };
      }
    }
  });

  // Passo 2: prefixo multi-palavra (2+ palavras) repetido no início de 2+ pacientes distintos sem clínica detectada
  const byTwoWordPrefix = new Map<string, number[]>();
  results.forEach((r, idx) => {
    if (r.clinic || !r.patient) return;
    const words = r.patient.split(/\s+/).filter(Boolean);
    if (words.length < 3) return;
    const key = `${words[0]} ${words[1]}`;
    const list = byTwoWordPrefix.get(key) || [];
    list.push(idx);
    byTwoWordPrefix.set(key, list);
  });

  byTwoWordPrefix.forEach((indices, prefix2) => {
    if (indices.length < 2) return;
    const remainders = new Set<string>();
    for (const idx of indices) {
      const words = (results[idx].patient || "").split(/\s+/).filter(Boolean);
      const rem = words.slice(2).join(" ");
      if (rem) remainders.add(rem);
    }
    if (remainders.size >= 2) {
      for (const idx of indices) {
        const words = (results[idx].patient || "").split(/\s+/).filter(Boolean);
        const rem = words.slice(2).join(" ");
        if (!rem) continue;
        results[idx] = {
          ...results[idx],
          clinic: prefix2,
          patient: rem.slice(0, 60),
        };
      }
    }
  });

  return results;
}

export interface PlateLabelSource {
  id: string;
  patient: string;
  teeth?: string | null;
  arch?: "SUP" | "INF" | null;
}

/**
 * Gera etiquetas curtas e legíveis para exibir diretamente em cima de cada modelo
 * na mesa (ex.: "TELMA · 16-26", "TELMA · 36-46", "RAYSSA", "MARIA L."):
 * - Usa o primeiro nome real do paciente em vez de números genéricos (1, 2, 3...)
 * - Nunca deixa sigla/nome de clínica na etiqueta da mesa
 * - Se dois pacientes DIFERENTES têm o mesmo primeiro nome, acrescenta inicial do segundo nome
 * - Se o MESMO paciente tem 2+ modelos na mesa (ex.: superior + inferior), diferencia pelos dentes FDI ou arcada
 */
export function buildPlateDisplayLabels(items: PlateLabelSource[]): Map<string, string> {
  const result = new Map<string, string>();
  if (items.length === 0) return result;

  const parsed = items.map((it) => {
    const rawClean = (it.patient || "MODELO").trim().toUpperCase();
    const clean = stripLeadingClinicFromPatient(rawClean).patient || rawClean;
    const words = clean.split(/\s+/).filter(Boolean);
    const first = words[0] || "MODELO";
    const second = words.slice(1).find((w) => !NAME_CONNECTORS.has(w)) || null;
    return { item: it, clean, first, second };
  });

  // Detecta primeiros nomes compartilhados por pacientes DIFERENTES
  const distinctPatientsPerFirst = new Map<string, Set<string>>();
  for (const p of parsed) {
    let set = distinctPatientsPerFirst.get(p.first);
    if (!set) {
      set = new Set<string>();
      distinctPatientsPerFirst.set(p.first, set);
    }
    set.add(p.clean);
  }

  // Conta quantos modelos cada paciente tem na montagem
  const countPerPatient = new Map<string, number>();
  for (const p of parsed) {
    countPerPatient.set(p.clean, (countPerPatient.get(p.clean) || 0) + 1);
  }

  const seenIdxPerPatient = new Map<string, number>();

  for (const p of parsed) {
    const needsSecondInitial = (distinctPatientsPerFirst.get(p.first)?.size || 0) > 1;
    let baseName =
      needsSecondInitial && p.second ? `${p.first} ${p.second[0]}.` : p.first;

    if (baseName.length > 13) {
      baseName = `${baseName.slice(0, 12)}.`;
    }

    const totalForPatient = countPerPatient.get(p.clean) || 1;
    const seq = (seenIdxPerPatient.get(p.clean) || 0) + 1;
    seenIdxPerPatient.set(p.clean, seq);

    if (totalForPatient > 1) {
      if (p.item.teeth) {
        // Compacta lista longa de dentes (ex: "21-22-23" -> "21-23")
        const parts = p.item.teeth.split("-");
        const shortTeeth =
          parts.length >= 3 ? `${parts[0]}-${parts[parts.length - 1]}` : p.item.teeth;
        result.set(p.item.id, `${baseName} · ${shortTeeth}`);
      } else if (p.item.arch) {
        result.set(p.item.id, `${baseName} · ${p.item.arch}`);
      } else {
        result.set(p.item.id, `${baseName} · ${seq}`);
      }
    } else {
      result.set(p.item.id, baseName);
    }
  }

  return result;
}
