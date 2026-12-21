// Leitura inteligente do nome do arquivo 3D.
//
// O laboratório recebe os arquivos da pasta Drive da clínica / Exocad / 3Shape
// e joga na Montagem ou na Fila. O conteúdo do arquivo NUNCA sobe ao sistema
// (é pesado) — só nome, tamanho e hash. Este parser extrai clínica, código de OS,
// nome real do paciente, dentes FDI, arcada (SUP/INF), tipo de trabalho e versão.
//
// Exemplos reais suportados:
//   "OMB BSB_6295-RAYSSA-MENDES-16-modelbase.stl"
//     -> clinic: "OMB BSB", orderCode: "6295", patient: "RAYSSA MENDES", teeth: "16", arch: "SUP"
//   "OMB GOIANIA_6311 - TELMA ALVES DE MORAES--16-26-modelbase.stl"
//     -> clinic: "OMB GOIANIA", orderCode: "6311", patient: "TELMA ALVES DE MORAES", teeth: "16-26", arch: "SUP"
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
  if (/\b(SUPERIOR|UPPER|MAXILA|MAXILLA)\b/.test(normalizedFull)) return "SUP";
  if (/\b(INFERIOR|LOWER|MANDIBULA|MANDIBLE)\b/.test(normalizedFull)) return "INF";
  return null;
}

/** Verifica se um token representa parte de um nome humano (apenas letras/espaços, não é jargão CAD). */
function isHumanNameSegment(raw: string): boolean {
  const norm = normalizeToken(raw);
  if (!norm || norm.length < 2) return false;
  // Rejeita tokens com dígitos ou símbolos de código (ex: "PAC45", "102", "V2", "10MM")
  if (/\d/.test(norm)) return false;
  if (!/^[A-Z\s'.]+$/.test(norm)) return false;

  const words = norm.split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  // Se TODAS as palavras são ruído CAD ou conectores, não é nome
  let meaningful = 0;
  for (const w of words) {
    if (CAD_NOISE_WORDS.has(w)) return false;
    if (!NAME_CONNECTORS.has(w) && w.length >= 2) meaningful++;
  }
  return meaningful > 0;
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

/**
 * Tenta extrair o padrão real de laboratório CAD/Exocad:
 *   `[CLINICA_]OS - NOME DO PACIENTE - [DENTES FDI] - [modelbase]`
 * Exemplos:
 *   "OMB BSB_6295-RAYSSA-MENDES-16-modelbase"
 *   "OMB DENTAL - GOIANIA_6313-NEIDIMAR DE ALMEIDA-SILVA-16-modelbase"
 *   "OMB GOIANIA_6311 - TELMA ALVES DE MORAES--16-26-modelbase"
 */
function parseLabStructuredName(
  base: string,
  normalizedFull: string
): { clinic: string | null; orderCode: string | null; patient: string; teeth: string | null; arch: "SUP" | "INF" | null } | null {
  // Procura um código numérico de OS (3 a 7 dígitos) seguido de separador e nome humano.
  // Ex.: "OMB BSB_6295-RAYSSA-MENDES-16-modelbase" ou "6311 - TELMA ALVES--16-26-modelbase"
  const osMatch = base.match(/^(?:(.+?)[_\s-]+)?(\d{3,7})\s*[-_–—]+\s*(.+)$/);
  if (osMatch) {
    const rawPrefix = (osMatch[1] || "").trim();
    const orderCode = osMatch[2].trim();
    const rest = osMatch[3].trim();
    const restTokens = splitTokens(rest);

    const nameParts: string[] = [];
    let idx = 0;
    while (idx < restTokens.length && isHumanNameSegment(restTokens[idx])) {
      nameParts.push(restTokens[idx].trim());
      idx++;
    }

    if (nameParts.length > 0) {
      const teethList: string[] = [];
      for (let k = idx; k < restTokens.length; k++) {
        const tok = restTokens[k].trim();
        if (isFdiToothToken(tok)) {
          teethList.push(tok);
        }
      }
      const patient = nameParts
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
        .toUpperCase();
      const clinic = rawPrefix.length >= 2 ? rawPrefix.replace(/[-_\s]+$/, "").trim() : null;
      return {
        clinic,
        orderCode,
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
    if (/^(PACIENTE|PAC|PCT|PT)\d+[A-Z0-9]*$/.test(n)) {
      return { patient: t.trim().toUpperCase(), teeth: null };
    }
  }

  // 2. Sequência contígua de tokens que formam nome humano real (ex.: "TELMA ALVES", "RAYSSA-MENDES")
  // Priorizado sobre dígitos soltos de dente FDI (ex.: "DR PAULO - TELMA ALVES - 16 - modelbase.stl")
  const nameParts: string[] = [];
  let nameEndIdx = -1;
  for (let i = 0; i < usable.length; i++) {
    if (isHumanNameSegment(usable[i])) {
      nameParts.push(usable[i].trim());
      nameEndIdx = i;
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

  // 1. Tenta primeiro o padrão estruturado de laboratório (CLINICA_OS-NOME-DENTES-modelbase)
  const structured = parseLabStructuredName(base, normalizedFull);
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

  // 2. Fallback para padrões legados (PAC123, DRA MARIA - 102 - PLACA, etc.)
  const clinic = detectClinic(tokens, normalizedFull, knownClinics);
  const clinicTokens = new Set<string>();
  if (clinic) {
    for (const part of clinic.split(/\s+/)) clinicTokens.add(normalizeToken(part));
    clinicTokens.add(normalizeToken(clinic));
  }

  const fallback = detectPatientFallback(tokens, clinicTokens);
  let patient = fallback.patient;
  if (!patient && tokens.length > 0) patient = tokens[0].trim().toUpperCase();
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
 * - Se dois pacientes DIFERENTES têm o mesmo primeiro nome, acrescenta inicial do segundo nome
 * - Se o MESMO paciente tem 2+ modelos na mesa (ex.: superior + inferior), diferencia pelos dentes FDI ou arcada
 */
export function buildPlateDisplayLabels(items: PlateLabelSource[]): Map<string, string> {
  const result = new Map<string, string>();
  if (items.length === 0) return result;

  const parsed = items.map((it) => {
    const clean = (it.patient || "MODELO").trim().toUpperCase();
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
