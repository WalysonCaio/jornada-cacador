// Jornada do Caçador — função autocontida para CLI e editor do painel.
// Cópias para publicação: node scripts/build-supabase-dashboard.mjs

// Análise de editais em trechos + extrator determinístico para editais verticalizados/tabelados:
// nenhuma página é descartada por amostragem, editais verticalizados extraem 100% das disciplinas
// e tópicos sem colapsar em 1 matéria, e trechos de editais longos são analisados separadamente.

export type EditalPage = { page: number; text: string };
export type EditalChunk = { index: number; pageStart: number; pageEnd: number; text: string; chars: number };

export const CHUNK_TARGET_CHARS = 24000;
export const CHUNK_MAX_CHARS = 30000;
export const MAX_CHUNKS = 18;

const clean = (value: unknown) => String(value ?? "")
  .replace(/\u0000/g, "")
  .replace(/[\t ]+/g, " ")
  .replace(/\n{3,}/g, "\n\n")
  .trim();

const normalizeKey = (value: unknown) => String(value ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase("pt-BR");
const normalizeSearch = (value: unknown) => normalizeKey(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "");

const EMAIL_LINE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;
const CPF_LINE_RE = /^(?:cpf\s*:?\s*)?\d{3}\.?\d{3}\.?\d{3}[-./]\d{2}$/i;
const INCIDENCE_ONLY_LINE_RE = /^(?:(?:n[ií]vel\s+de\s+)?incid[eê]ncia\s*:?\s*)?(?:alta|m[eé]dia|media|baixa)(?:[\s,/|-]+(?:incid[eê]ncia\s+)?(?:alta|m[eé]dia|media|baixa))*$/i;
const LEGEND_OR_CHECKLIST_LINE_RE = /^(?:cai\s+muito.*|cai\s+com\s+frequ[eê]ncia.*|dificilmente\s+cai.*|incid[eê]ncia\s+(?:alta|m[eé]dia|media|baixa).*|as\s+ma\s*t[eé]rias\s+foram\s+organizadas.*|para\s+tornar\s+o\s+estudo\s+mais\s+pr[aá]tico.*|poss[ií]vel\s+identificar\s+rapidamente.*|definir\s+prioridades\s+de\s+revis[aã]o.*|aprendizado|\(somente\s+para\s+a?\s*prova\s+discursiva\)|checklist|s\s*i\s*m\s*u\s*l\s*a\s*d\s*o\s*s.*|acompanhe\s+sua\s+evolu[cç][aã]o.*|__\/__.*|anota[cç][oõ]es\s*:?|(?:0?\d\s+){3,}.*)$/i;
const TABLE_CHROME_LINE_RE = /^(leitura|-?\s*letra|da\s+lei|letra\s+de\s+lei|leitura\s*-?\s*letra\s+d[ae]\s+lei|quest[oõ]|es|quest[oõ]es|acerto|s\s*\(\%\).*|acertos?\s*(?:\(\%\))?.*|tempo|revis[aã]|o|revis[aã]o|teoria|resumo|videoaula|pdf|status|conclu[ií]do|\(\%\)|incid[eê]ncia)$/i;

const GENERIC_SUBJECT = /^(edital(\s+verticalizado|\s+do\s+concurso|\s+de\s+abertura|\s+esquematizado|\s+sintetizado|\s+n[ºo°]?\s*[\d\/.-]+)?.*|ciclo\s*\d+.*|conte[uú]do(s)?\s*program[aá]tico(s)?|conhecimentos?\s*(gerais|b[aá]sicos|espec[ií]ficos|complementares|t[eé]cnicos|profissionais)?|objetos?\s*de\s*avalia[cç][aã]o|disciplinas?|mat[eé]rias?|programa(s)?|anexo\s*[ivxlcdm\d]*.*|bloco\s*[ivxlcdm\d]*.*|m[oó]dulo\s*[ivxlcdm\d]*.*|parte\s*[ivxlcdm\d]*.*|geral|comum\s+a\s+todos.*|cargo\s*\d*.*|pol[ií]cia\s*(penal|militar|civil|federal|rodovi[aá]ria|cient[ií]fica|legislativa|judicial).*|corpo\s+de\s+bombeiros.*|guarda\s+(municipal|civil).*|agente\s+(penitenci[aá]rio|de\s+pol[ií]cia|socioeducativo).*|soldado.*|oficial.*|pm\s*pe.*|pp\s*pe.*|pc\s*pe.*|cbm\s*pe.*|pm\s*ba.*|pp\s*ba.*|pc\s*ba.*|cbm\s*ba.*|prf.*|pf.*)$/i;

export const KNOWN_SUBJECT_HEADER_RE = /^(?:disciplina\s*:\s*|mat[eé]ria\s*:\s*)?(?:[ivxlcdm\d]{1,4}(?:\.\d{1,2})?\s*[.\-–—)]?\s*)?(l[ií]ngua\s+portuguesa|portugu[eê]s|interpreta[cç][aã]o\s+de\s+textos?|reda[cç][aã]o(\s+oficial|\s+discursiva)?|[eé]tica(\s+no\s+servi[cç]o\s+p[uú]blico|\s+na\s+administra[cç][aã]o\s+p[uú]blica|\s+p[uú]blica|\s+e\s+cidadania)?|racioc[ií]nio\s+l[oó]gico(\s*[-e/]\s*matem[aá]tico|\s+quantitativo)?|matem[aá]tica(\s+financeira|\s+b[aá]sica|\s+e\s+racioc[ií]nio\s+l[oó]gico)?|estat[ií]stica|(no[cç][oõ]es\s+de\s+)?inform[aá]tica|tecnologia\s+da\s+informa[cç][aã]o(\s+e\s+comunica[cç][aã]o)?|atualidades(\s*\(.*\)|\s+e\s+conhecimentos\s+gerais)?|conhecimentos\s+regionais.*|realidade\s+[eé]tnica.*|hist[oó]ria(\s+de\s+pernambuco|\s+do\s+brasil|\s+geral)?|geografia(\s+de\s+pernambuco|\s+do\s+brasil|\s+geral)?|(no[cç][oõ]es\s+de\s+)?direito\s+(constitucional|administrativo|penal(\s+militar)?|processual\s+penal(\s+militar)?|militar|civil|processual\s+civil|tribut[aá]rio|previdenci[aá]rio|eleitoral|do\s+trabalho|ambiental|financeiro|empresarial|consumidor|internacional|humanos).*|direitos?\s+humanos(\s+e\s+participa[cç][aã]o\s+social|\s+e\s+cidadania|\s+e\s+legisla[cç][aã]o.*)?|legisla[cç][aã]o\s+(estadual|especial|extravagante|institucional|penal(\s+especial)?|espec[ií]fica|municipal|de\s+tr[aâ]nsito|aplicada|pertinente|penitenci[aá]ria|do\s+sistema\s+prisional).*|c[oó]digo\s+de\s+tr[aâ]nsito.*|ctb|leis?\s+(especiais|extravagantes|penais\s+especiais).*|(?:no[cç][oõ]es\s+de\s+)?execu[cç][aã]o\s+penal.*|(?:no[cç][oõ]es\s+de\s+)?direito\s+penitenci[aá]rio.*|estatuto.*|criminologia|(no[cç][oõ]es\s+de\s+)?criminologia|(no[cç][oõ]es\s+de\s+)?medicina\s+legal|(no[cç][oõ]es\s+de\s+)?administra[cç][aã]o(\s+p[uú]blica|\s+geral|\s+financeira\s+e\s+or[cç]ament[aá]ria)?|afo|arquivologia|(no[cç][oõ]es\s+de\s+)?arquivologia|contabilidade(\s+geral|\s+p[uú]blica)?|economia|conhecimentos\s+banc[aá]rios(\s+.*)?|legisla[cç][aã]o\s+banc[aá]ria(\s+.*)?|legisla[cç][aã]o\s+pr[oó]pria(\s*[-–—]?\s*.*)?|atualidades\s+(do\s+)?mercado\s+financeiro(\s+.*)?|vendas\s+e\s+negocia[cç][aã]o|atendimento\s+(banc[aá]rio|ao\s+p[uú]blico)|l[ií]ngua\s+(inglesa|espanhola|estrangeira).*|ingl[eê]s|espanhol|f[ií]sica|qu[ií]mica|biologia|anatomia\s+humana|primeiros\s+socorros|defesa\s+civil|igualdade\s+racial(\s+e\s+de\s+g[eê]nero)?)\s*:?\s*$/i;

export function isGenericSubjectName(value: unknown, campaignName = "", docTitle = ""): boolean {
  const s = normalizeSearch(value).replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return true;
  if (KNOWN_SUBJECT_HEADER_RE.test(String(value ?? "").trim())) return false;
  if (GENERIC_SUBJECT.test(s)) return true;
  const camp = normalizeSearch(campaignName).replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  if (camp && (s === camp || (camp.length >= 4 && s.includes(camp)) || (s.length >= 4 && camp.includes(s)))) return true;
  const title = normalizeSearch(docTitle).replace(/\.pdf$/i, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  if (title && (s === title || (title.length >= 5 && s.includes(title)))) return true;
  return false;
}

export function sanitizeWatermarkText(value: unknown): string {
  return String(value ?? "")
    .replace(/\b[^\s@]+@[^\s@]+\.[^\s@]+\b/gi, "")
    .replace(/\b(?:cpf\s*:?\s*)?\d{3}\.?\d{3}\.?\d{3}[-./]\d{2}\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

const PAGE_BOILERPLATE_RE = /^(?:#\s*faz\s*quest[aã]o.*|youtube\s*[-:–].*|insta(?:gram)?\s*[-:–].*|(?:www\.)?faz\s*quest[aã]o\.com.*)$/i;

/**
 * Palavras do nome do titular, repetido como marca d'água em cada página (às vezes intercalado com o texto do edital).
 * Uma palavra é do titular quando quase todas as suas ocorrências caem perto de uma linha de e-mail, em 2+ páginas.
 * Com 1 página só vale o caso simples: uma linha com cara de nome logo acima do e-mail.
 */
const NAME_LIKE_RE = /^[A-ZÀ-Ý][a-zà-ÿ]+(?:\s+(?:d[aeo]s?|e|[A-ZÀ-Ý][a-zà-ÿ]+)){1,5}$/;
const CAPITALIZED_WORD_RE = /[A-ZÀ-Ý][a-zà-ÿ]{2,}/g;

export function collectWatermarkNames(pages: EditalPage[]): string[] {
  const tokens = new Set<string>();
  const windowPages = new Map<string, Set<number>>();
  const windowCount = new Map<string, number>();
  const totalCount = new Map<string, number>();
  const allText = pages.map((p) => String(p.text ?? "")).join("\n");
  for (const w of allText.match(CAPITALIZED_WORD_RE) ?? []) totalCount.set(w, (totalCount.get(w) ?? 0) + 1);
  for (const p of pages) {
    const lines = String(p.text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      if (!EMAIL_LINE_RE.test(lines[i])) continue;
      const prev = lines[i - 1] ?? "";
      if (NAME_LIKE_RE.test(prev) && prev.length <= 65 && !KNOWN_SUBJECT_HEADER_RE.test(prev) && !GENERIC_SUBJECT.test(normalizeSearch(prev))) {
        for (const w of prev.match(CAPITALIZED_WORD_RE) ?? []) tokens.add(w);
      }
      for (const line of lines.slice(Math.max(0, i - 8), i + 9)) {
        for (const w of new Set(line.match(CAPITALIZED_WORD_RE) ?? [])) {
          windowCount.set(w, (windowCount.get(w) ?? 0) + 1);
          if (!windowPages.has(w)) windowPages.set(w, new Set());
          windowPages.get(w)!.add(p.page);
        }
      }
    }
  }
  if (pages.length >= 2) {
    for (const [w, set] of windowPages) {
      const win = windowCount.get(w) ?? 0;
      if (set.size >= 2 && (totalCount.get(w) ?? 0) <= win + 1) tokens.add(w);
    }
  }
  return [...tokens];
}

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Remove e-mail, CPF e o nome do titular do texto das páginas, antes de qualquer análise ou gravação. */
export function scrubEditalPages(pages: EditalPage[]): EditalPage[] {
  const names = collectWatermarkNames(pages);
  const nameRes = names.map((n) => new RegExp(escapeRe(n) + "(?![a-zà-ÿ])", "g"));
  return pages.map((p) => {
    const lines = String(p.text ?? "").split(/\r?\n/);
    // O nome só é removido perto das linhas de e-mail (±8 linhas), onde a marca d'água realmente está.
    // Assim "Duarte Coelho" no meio do conteúdo do edital não é afetado.
    const near = new Set<number>();
    lines.forEach((l, i) => {
      if (!EMAIL_LINE_RE.test(l.trim())) return;
      for (let k = Math.max(0, i - 8); k <= Math.min(lines.length - 1, i + 8); k++) near.add(k);
    });
    const cleaned = lines.map((line, i) => {
      let out = line;
      if (near.has(i)) for (const re of nameRes) out = out.replace(re, " ");
      return out.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, " ").replace(/(?:cpf\s*:?\s*)?\d{3}\.?\d{3}\.?\d{3}[-./]\d{2}/gi, " ").replace(/[ \t]{2,}/g, " ");
    });
    return { page: p.page, text: cleaned.join("\n") };
  });
}

/** Limpa linhas de marca d'água (nome + e-mail + CPF) e cabeçalhos de tabela verticalizada. */
export function cleanEditalPageLines(pageText: string): string[] {
  const fullStr = String(pageText ?? "");
  if (/__\/__\s+__\/__/i.test(fullStr) || (/checklist/i.test(fullStr) && /s\s*i\s*m\s*u\s*l\s*a\s*d\s*o\s*s/i.test(fullStr))) {
    return [];
  }
  const rawLines = fullStr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const removeIdx = new Set<number>();
  for (let i = 0; i < rawLines.length; i++) {
    if (EMAIL_LINE_RE.test(rawLines[i]) || CPF_LINE_RE.test(rawLines[i])) {
      removeIdx.add(i);
      if (i > 0 && EMAIL_LINE_RE.test(rawLines[i]) && !/\d/.test(rawLines[i - 1]) && rawLines[i - 1].length <= 65) {
        const prev = rawLines[i - 1];
        if (!KNOWN_SUBJECT_HEADER_RE.test(prev) && !GENERIC_SUBJECT.test(normalizeSearch(prev))) {
          removeIdx.add(i - 1);
        }
      }
    }
  }
  for (let i = 0; i < rawLines.length; i++) {
    if (/^#\s*faz\s*quest[aã]o/i.test(rawLines[i]) && i + 1 < rawLines.length && /^\d{1,3}$/.test(rawLines[i + 1])) removeIdx.add(i + 1);
  }
  const out: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    if (removeIdx.has(i)) continue;
    if (PAGE_BOILERPLATE_RE.test(rawLines[i])) continue;
    let line = sanitizeWatermarkText(rawLines[i]);
    if (!line) continue;
    if (INCIDENCE_ONLY_LINE_RE.test(line) || LEGEND_OR_CHECKLIST_LINE_RE.test(line)) continue;
    line = line
      .replace(/^(?:(?:incid[eê]ncia\s+)?(?:alta|m[eé]dia|media|baixa)\s+)+(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ•▪▸→☐▢☑])/i, "")
      .replace(/(?:\s+(?:incid[eê]ncia\s+)?(?:alta|m[eé]dia|media|baixa))+$/i, "")
      .trim();
    if (!line) continue;
    if (INCIDENCE_ONLY_LINE_RE.test(line) || LEGEND_OR_CHECKLIST_LINE_RE.test(line)) continue;
    if (TABLE_CHROME_LINE_RE.test(line)) continue;
    const norm = normalizeSearch(line);
    if (TABLE_CHROME_LINE_RE.test(norm) || INCIDENCE_ONLY_LINE_RE.test(norm) || LEGEND_OR_CHECKLIST_LINE_RE.test(norm)) continue;
    if (/^(edital\s+verticalizado.*|ciclo\s*\d+.*|policia\s+(penal|militar|civil|federal)(?:\s+de\s+pernambuco.*|\s*[-–—]?\s*[a-z]{0,3}))$/i.test(norm)) continue;
    out.push(line);
  }
  return out;
}

/** Normaliza páginas vindas do navegador ou do arquivo .text.json. */
export function normalizePages(raw: unknown): EditalPage[] {
  const list = Array.isArray(raw) ? raw : [];
  const byPage = new Map<number, string>();
  list.forEach((item: any, idx: number) => {
    const page = Number(item?.page) || idx + 1;
    const text = clean(item?.text);
    if (text.length <= 10) return;
    byPage.set(page, byPage.has(page) ? `${byPage.get(page)}\n${text}` : text);
  });
  return [...byPage.entries()].sort((a, b) => a[0] - b[0]).map(([page, text]) => ({ page, text }));
}

/** Converte o texto antigo "[PÁGINA n]\n..." em páginas. */
export function pagesFromMarkedText(raw: unknown): EditalPage[] {
  const text = String(raw ?? "");
  const parts = text.split(/\[P[ÁA]GINA\s+(\d+)\]\s*/i);
  if (parts.length < 3) return normalizePages(text.trim() ? [{ page: 1, text }] : []);
  const pages: Array<{ page: number; text: string }> = [];
  for (let i = 1; i < parts.length; i += 2) pages.push({ page: Number(parts[i]), text: parts[i + 1] ?? "" });
  return normalizePages(pages);
}

export const totalChars = (pages: EditalPage[]) => pages.reduce((sum, p) => sum + p.text.length, 0);

function splitLongText(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf("\n", maxChars);
    if (cut < maxChars * 0.5) cut = rest.lastIndexOf(" ", maxChars);
    if (cut < maxChars * 0.5) cut = maxChars;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) pieces.push(rest);
  return pieces;
}

/** Divide TODAS as páginas em trechos de ~24 mil caracteres, sem perder nenhuma. */
export function buildChunks(pages: EditalPage[], target = CHUNK_TARGET_CHARS, max = CHUNK_MAX_CHARS): EditalChunk[] {
  const blocks: Array<{ page: number; text: string }> = [];
  for (const page of pages) {
    for (const piece of splitLongText(page.text, max - 40)) blocks.push({ page: page.page, text: `[PÁGINA ${page.page}]\n${piece}` });
  }
  const chunks: EditalChunk[] = [];
  let current: typeof blocks = [];
  let size = 0;
  const flush = () => {
    if (!current.length) return;
    const text = current.map((b) => b.text).join("\n\n");
    chunks.push({ index: chunks.length, pageStart: current[0].page, pageEnd: current[current.length - 1].page, text, chars: text.length });
    current = [];
    size = 0;
  };
  for (const block of blocks) {
    if (size > 0 && size + block.text.length > target) flush();
    current.push(block);
    size += block.text.length + 2;
  }
  flush();
  return chunks;
}

const STRONG = /conte[uú]do(s)? program[aá]tico(s)?|programa(s)? (das|de|da|do) (prova|provas|disciplina|disciplinas|mat[eé]ria|materias|concurso)|conhecimentos (gerais|espec[ií]ficos|b[aá]sicos|profissionais|t[eé]cnicos|complementares)|objetos? de avalia[cç][aã]o|edital verticalizado|anexo [ivxlcdm\d]+\W.{0,120}(conte[uú]do|programa|disciplina|mat[eé]ria|descri[cç][aã]o)/i;
const SUBJECTS = [
  /l[ií]ngua portuguesa|portugu[eê]s|interpreta[cç][aã]o de texto/i, /racioc[ií]nio l[oó]gico/i, /matem[aá]tica/i, /inform[aá]tica|tecnologia da informa[cç][aã]o/i,
  /direito constitucional/i, /direito administrativo/i, /direito penal/i, /direito processual/i, /direito civil|direito tribut[aá]rio|direito previdenci[aá]rio|direito eleitoral/i,
  /direito penal militar|processual penal militar|estatuto dos policiais|legisla[cç][aã]o institucional/i,
  /direitos? humanos/i, /legisla[cç][aã]o|leis? extravagantes|maria da penha|crimes hediondos/i, /no[cç][oõ]es de/i, /atualidades/i, /hist[oó]ria/i, /geografia/i,
  /ingl[eê]s|espanhol/i, /ci[eê]ncias/i, /biologia|f[ií]sica|qu[ií]mica/i, /contabilidade|administra[cç][aã]o|economia|arquivologia|afo/i, /conhecimentos banc[aá]rios|legisla[cç][aã]o banc[aá]ria|mercado financeiro|matem[aá]tica financeira|vendas e negocia[cç][aã]o|atendimento banc[aá]rio/i, /[eé]tica|redac[aã]o oficial|criminologia|medicina legal|tr[aâ]nsito/i,
];
const NUMBERED_SYLLABUS = /(?:^|\n)\s*(?:1|01|I)\s*(?:[.\-)]\s+|\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ]|\n)[^\n]{4,}[\s\S]{5,600}(?:^|\n)\s*(?:2|02|II)\s*(?:[.\-)]\s+|\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ]|\n)[^\n]{4,}/;

export function chunkScore(text: string): number {
  let score = STRONG.test(text) ? 3 : 0;
  if (NUMBERED_SYLLABUS.test(text)) score += 2;
  for (const re of SUBJECTS) if (re.test(text)) score += 1;
  return score;
}

export function selectProgrammeChunks(chunks: EditalChunk[], maxChunks = MAX_CHUNKS) {
  if (chunks.length <= 8) return { selected: chunks, skipped: 0 };
  const scores = chunks.map((c) => chunkScore(c.text));
  let hits = scores.map((score, i) => (score >= 4 ? i : -1)).filter((i) => i >= 0);
  if (!hits.length || hits.every((h) => h <= 1)) {
    const secondary = scores.map((score, i) => (score >= 2 ? i : -1)).filter((i) => i >= 0);
    if (secondary.length) hits = [...new Set([...hits, ...secondary])].sort((a, b) => a - b);
  }
  let indexes: number[];
  if (!hits.length) {
    indexes = chunks.map((_, i) => i);
  } else {
    const first = hits[0];
    let last = Math.min(chunks.length - 1, hits[hits.length - 1] + 1);
    while (last + 1 < chunks.length && scores[last + 1] >= 1 && (last + 1 - first + 1) <= maxChunks) {
      last += 1;
    }
    if (last - first + 1 <= maxChunks) {
      indexes = Array.from({ length: last - first + 1 }, (_, k) => first + k);
    } else {
      const wanted = new Set<number>();
      hits.forEach((i) => { wanted.add(i); if (i + 1 < chunks.length) wanted.add(i + 1); });
      indexes = [...wanted];
    }
  }
  if (indexes.length > maxChunks) {
    indexes = indexes.sort((a, b) => scores[b] - scores[a] || a - b).slice(0, maxChunks);
  }
  indexes.sort((a, b) => a - b);
  return { selected: indexes.map((i) => chunks[i]), skipped: chunks.length - indexes.length };
}

export type ChunkCaller = (prompt: string, timeoutMs: number) => Promise<any | null>;
export type ChunkResult = { index: number; parsed: any };

export async function runChunked(
  chunks: EditalChunk[],
  makePrompt: (chunk: EditalChunk, position: number, total: number) => string,
  caller: ChunkCaller,
  options: { concurrency?: number; deadline: number; perCallMs?: number; now?: () => number },
) {
  const now = options.now ?? Date.now;
  const results: ChunkResult[] = [];
  let failed = 0;
  let notRun = 0;
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const position = cursor++;
      if (position >= chunks.length) return;
      const remaining = options.deadline - now();
      if (remaining < 12000) { notRun++; continue; }
      const timeout = Math.min(options.perCallMs ?? 50000, remaining - 4000);
      let parsed: any = null;
      try { parsed = await caller(makePrompt(chunks[position], position, chunks.length), timeout); } catch { parsed = null; }
      if (parsed && Array.isArray(parsed.topics)) results.push({ index: chunks[position].index, parsed });
      else failed++;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(options.concurrency ?? 3, chunks.length)) }, worker));
  results.sort((a, b) => a.index - b.index);
  return { results, failed, notRun };
}

const ADMIN_ONLY = /^(inscri(c|ç)(a|ã)o|cronograma|remunera(c|ç)(a|ã)o|vagas?|isen(c|ç)(a|ã)o|taxa de inscri(c|ç)(a|ã)o|resultado|recursos?|exame m[eé]dico|teste de aptid(a|ã)o f[ií]sica|investiga(c|ç)(a|ã)o social|documentos?|matr[ií]cula|curso de forma(c|ç)(a|ã)o)$/i;

export function splitCompoundSyllabusBlock(topic: string): string[] {
  const cleanTopic = sanitizeWatermarkText(topic).replace(/\s+/g, " ").trim();
  if (cleanTopic.length <= 180) return [cleanTopic];
  // Split giant blocks on clear top-level sentence/domain boundaries (". Novo Tema: ...")
  const sectionParts = cleanTopic
    .split(/(?<=\.)\s+(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ][A-Za-zÁÉÍÓÚÂÊÔÃÕÇáéíóúâêôãõç\s]{3,42}:\s+)/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 6);
  const out: string[] = [];
  for (const part of (sectionParts.length >= 2 ? sectionParts : [cleanTopic])) {
    if (part.length <= 180) { out.push(part); continue; }
    const semiIdx = part.indexOf(":");
    const prefix = semiIdx > 0 && semiIdx <= 55 ? part.slice(0, semiIdx).trim() : "";
    const body = prefix ? part.slice(semiIdx + 1).trim() : part;
    const chunks = body.split(/\s*;\s+/).map((c) => c.trim()).filter((c) => c.length >= 4);
    if (chunks.length >= 3) {
      for (const ch of chunks) out.push(prefix ? `${prefix}: ${ch}` : ch);
    } else {
      out.push(part);
    }
  }
  return out.length ? out : [cleanTopic];
}

export function splitNumberedTopicBlock(topic: string): string[] {
  const cleanTopic = sanitizeWatermarkText(topic).replace(/\s+/g, " ").trim();
  if (cleanTopic.length <= 140) return [cleanTopic];
  const hasPunct1 = /(?:^|[\s.;:])0?1\s*[.\-)]\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ]/i.test(cleanTopic);
  const hasPunct2 = /[\s.;:]0?2\s*[.\-)]\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ]/i.test(cleanTopic);
  const hasPunct3 = /[\s.;:]0?3\s*[.\-)]\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ]/i.test(cleanTopic);
  if (hasPunct1 && hasPunct2 && hasPunct3) {
    const parts = cleanTopic
      .split(/(?=(?:^|[\s.;:])\d{1,2}\s*[.\-)]\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ])/g)
      .map((p) => p.replace(/^[\s.;:]+|[\s.;]+$/g, "").trim())
      .filter((p) => p.length >= 3);
    if (parts.length >= 3) return parts;
  }
  const hasSpace1 = /(?:^|[\s.;:])1\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ][a-záéíóúâêôãõç]{2,}/.test(cleanTopic);
  const hasSpace2 = /[\s.;:]2\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ][a-záéíóúâêôãõç]{2,}/.test(cleanTopic);
  const hasSpace3 = /[\s.;:]3\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ][a-záéíóúâêôãõç]{2,}/.test(cleanTopic);
  if (hasSpace1 && hasSpace2 && hasSpace3) {
    const parts = cleanTopic
      .split(/(?=(?:^|[\s.;:])\d{1,2}\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ][a-záéíóúâêôãõç]{2,})/g)
      .map((p) => p.replace(/^[\s.;:]+|[\s.;]+$/g, "").trim())
      .filter((p) => p.length >= 3);
    if (parts.length >= 3) return parts;
  }
  return [cleanTopic];
}

type RuleScope = "all" | "policial" | "pe" | "bancario";
const TOPIC_DISCIPLINE_RULES: Array<{ subject: string; scope: RuleScope; re: RegExp }> = [
  { subject: "Língua Portuguesa", scope: "all", re: /\b(compreensao e interpretacao|tipologia textual|generos textuais|ortografia|coesao|coerencia|morfossintatica|classes de palavras|coordenacao entre oracoes|subordinacao entre oracoes|sinais de pontuacao|concordancia verbal|regencia verbal|indicativo de crase|pronomes atonos|colocacao pronominal|semantica|figuras de linguagem|redacao oficial)\b/i },
  { subject: "Ética no Serviço Público", scope: "pe", re: /\b(etica e moral|etica, principios e valores|etica e democracia|etica e funcao publica|etica no setor publico|codigo de etica|decreto n[ºo°]?\s*46[\s.]*852|sindicancias? investigativa)\b/i },
  { subject: "Legislação Estadual", scope: "pe", re: /\b(codigo penitenciario do estado de pernambuco|15[\s.]*755\/2016|106\/2007|422\/2019|150\/2009|6[\s.]*123\/1968|regime juridico dos funcionarios publicos civis do estado de pernambuco|policial penal de pernambuco|normas disciplinares dos policiais penais)\b/i },
  { subject: "Informática", scope: "all", re: /\b(sistema operacional|ambientes linux e windows|redes de computadores|intranet|microsoft edge|mozilla firefox|google chrome|correio eletronico|computacao na nuvem|cloud computing|arquivos, pastas e programas|seguranca da informacao|virus, worms|antivirus|firewall|procedimentos de backup|cloud storage)\b/i },
  { subject: "Raciocínio Lógico", scope: "all", re: /\b(estruturas logicas|logica de argumentacao|logica sentencial|proposicoes simples e compostas|tabelas verdade|equivalencias|leis de de morgan|diagramas logicos|logica de primeira ordem|principios de contagem|operacoes com conjuntos|problemas aritmeticos, geometricos e matriciais)\b/i },
  { subject: "Atualidades", scope: "policial", re: /\b(topicos relevantes e atuais|seguranca prisional nacional|somente para prova discursiva)\b/i },
  { subject: "Direito Administrativo", scope: "all", re: /\b(estado, governo e administracao publica|direito administrativo\. objeto|ato administrativo|extincao do ato administrativo|cassacao, anulacao, revogacao e convalidacao|decadencia administrativa|agentes publicos.*cargo, emprego e funcao|poderes da administracao publica|hierarquico, disciplinar, regulamentar e de policia|regime juridico-administrativo|responsabilidade civil do estado|servicos publicos.*concessao, permissao|organizacao administrativa.*autarquias, fundacoes|controle da administracao publica|improbidade administrativa|8[\s.]*429\/1992|9[\s.]*784\/1999)\b/i },
  { subject: "Direito Constitucional", scope: "all", re: /\b(constituicao da republica federativa do brasil de 1988|aplicabilidade das normas constitucionais|eficacia plena, contida e limitada|direitos e garantias fundamentais|direitos e deveres individuais e coletivos|organizacao politico-administrativa do estado|poder executivo.*presidente da republica|poder legislativo.*processo legislativo|poder judiciario.*conselho nacional de justica|funcoes essenciais a justica)\b/i },
  { subject: "Direito Processual Penal", scope: "all", re: /\b(disposicoes preliminares do codigo de processo penal|inquerito policial|acao penal|9[\s.]*296\/1996|interceptacao telefonica|juiz, ministerio publico, acusado, defensor|prisao, liberdade provisoria e fianca|crimes de responsabilidade dos funcionarios publicos|habeas corpus e seu processo|aplicaveis ao direito processual penal)\b/i },
  { subject: "Direito Penal", scope: "all", re: /\b(aplicacao da lei penal|lei penal no tempo e no espaco|territorialidade e extraterritorialidade|fato tipico e seus elementos|crime consumado e tentado|ilicitude e causas de exclusao|culpabilidade|imputabilidade penal|concurso de pessoas|crimes contra a pessoa|crimes contra o patrimonio|crimes contra a fe publica|crimes contra a administracao publica|8[\s.]*072\/1990|delitos hediondos|aplicaveis ao direito penal)\b/i },
  { subject: "Direitos Humanos e Participação Social", scope: "policial", re: /\b(declaracao universal dos direitos humanos|regras minimas da onu|tratamento de pessoas presas|programa nacional de direitos humanos|7[\s.]*037\/2009|conselhos da comunidade|conselhos penitenciarios|arts\. 62 a 64 da lei de execucao penal)\b/i },
  { subject: "Legislação Especial", scope: "policial", re: /\b(12[\s.]*850\/2013|organizacoes criminosas|9[\s.]*613\/1998|lavagem de dinheiro|9[\s.]*455\/1997|antitortura|12[\s.]*846\/2013|anticorrupcao|13[\s.]*869\/2019|abuso de autoridade|10[\s.]*826\/2003|estatuto do desarmamento|11[\s.]*343\/2006|lei de drogas|13[\s.]*964\/2019|lei de execucao penal|sistema penitenciario federal|11[\s.]*671\/2008|atencao integral a saude das pessoas privadas de liberdade|plano estrategico de educacao no ambito do sistema prisional|atencao as mulheres em situacao de privacao de liberdade)\b/i },
  { subject: "Direito Militar", scope: "pe", re: /\b(estatuto dos policiais militares|codigo disciplinar dos militares|penal militar|processual penal militar|sunor|lei\s*6[\s.]*783|lei\s*11[\s.]*817)\b/i },
  { subject: "História de Pernambuco", scope: "pe", re: /\b(insurreicao pernambucana|revolucao pernambucana|confederacao do equador|revolucao praieira|capitania de pernambuco|guerra dos mascates)\b/i },
  { subject: "Conhecimentos Bancários", scope: "bancario", re: /\b(sistema financeiro nacional|banco central|conselho monet[aá]rio nacional|opera[cç][oõ]es de cr[eé]dito|cr[eé]dito rural|pronaf|fne|bndes|finame|fat|microfinan[cç]as|conta corrente|cdb|rdb|fundos de investimentos|caderneta de poupan[cç]a|t[ií]tulos de capitaliza[cç][aã]o|previd[eê]ncia privada|spb|garantias do sfn|fian[cç]a e aval|aliena[cç][aã]o fiduci[aá]ria|t[ií]tulos de cr[eé]dito|nota promiss[oó]ria|duplicata|cheque)\b/i },
  { subject: "Legislação Bancária", scope: "bancario", re: /\b(banco do nordeste|c[oó]digo de conduta [eé]tica|responsabilidade socioambiental|estrat[eé]gia asg|lgpd|13[\s.]*709|12[\s.]*846|decreto n[ºo°]?\s*11[\s.]*129|seguran[cç]a cibern[eé]tica|resolu[cç][aã]o cmn|4[\s.]*893)\b/i },
  { subject: "Atualidades do Mercado Financeiro", scope: "bancario", re: /\b(era digital|internet banking|mobile banking|open banking|open finance|fintechs|big techs|shadow banking|criptomoedas|arranjos de pagamento|pix|transforma[cç][aã]o digital)\b/i },
  { subject: "Matemática Financeira", scope: "bancario", re: /\b(juros simples|juros compostos|capitaliza[cç][aã]o|descontos?|taxas? de juros|nominal, efetiva|sistemas de amortiza[cç][aã]o|sac e price|custo real efetivo|taxas? de retorno)\b/i },
  { subject: "Geografia de Pernambuco", scope: "pe", re: /\b(mesorregioes de pernambuco|bacias hidrograficas de pernambuco|relevo de pernambuco|agreste e sertao pernambucano)\b/i },
];

/** Só aplica regras do escopo do concurso ("all" vale para todos). Sem escopo detectado, só as gerais. */
export function inferDisciplineFromTopicsBlock(topicsText: string, scopes: ReadonlySet<string> = new Set()): string {
  const norm = normalizeSearch(topicsText);
  let bestSubject = "";
  let bestHits = 0;
  for (const rule of TOPIC_DISCIPLINE_RULES) {
    if (rule.scope !== "all" && !scopes.has(rule.scope)) continue;
    const matches = norm.match(new RegExp(rule.re.source, "gi"));
    const count = matches ? matches.length : 0;
    if (count > bestHits) {
      bestHits = count;
      bestSubject = rule.subject;
    }
  }
  return bestSubject;
}

function isSubjectHeaderLine(line: string, nextLine: string, campaignName = "", docTitle = ""): boolean {
  const s = normalizeSubjectHeader(line);
  if (s.length < 4 || s.length > 88) return false;
  if (/\d+\s+aulas?\b/i.test(s)) return false;
  if (/^\d+\s+[a-záéíóúâêôãõç]/.test(s)) return false;
  if (/[.;]$/.test(s)) return false;
  if (isGenericSubjectName(s, campaignName, docTitle)) return false;
  const cleanedHeader = s.replace(/^(?:[ivxlcdm\d]{1,4}\s*[.\-–—)]\s*)/i, "").trim();
  if (KNOWN_SUBJECT_HEADER_RE.test(cleanedHeader)) {
    const letters = cleanedHeader.replace(/[^A-Za-zÀ-ÿ]/g, "");
    const upper = cleanedHeader.replace(/[^A-ZÀ-Ý]/g, "");
    if (letters.length >= 4 && upper.length / letters.length >= 0.65) return true;
    if (nextLine && /^(?:0?1|I)(?:\s*$|[.\-)]\s*|\s+[A-ZÀ-Ý])/i.test(nextLine)) return true;
  }
  const letters = s.replace(/[^A-Za-zÀ-ÿ]/g, "");
  const upper = s.replace(/[^A-ZÀ-Ý]/g, "");
  if (!/^\d/.test(s) && letters.length >= 5 && upper.length === letters.length && nextLine && /^0?1(?:\s*$|[.\-)]\s+|\s+[A-ZÀ-Ý])/i.test(nextLine)) {
    return true;
  }
  return false;
}

export type MergedTopic = {
  subject: string; unit: string; topic: string; edital_order: number; subject_order: number; learning_order: number;
  difficulty: string; prerequisite_topic: string; pedagogical_reason: string;
  /** 0 = tópico, 1 = subtópico, 2 = assunto. */
  level: number;
  /** Título do pai imediato (vazio no nível 0). O caminho completo fica em `unit`, separado por " › ". */
  parent_topic: string;
};

const SMALL_WORDS = new Set(["de", "da", "do", "das", "dos", "e", "em", "no", "na", "nos", "nas", "a", "o", "ao", "para", "com"]);

/** "LÍNGUA PORTUGUESA" -> "Língua Portuguesa"; nomes já em caixa mista ficam como estão. */
export function prettySubject(value: string): string {
  const t = String(value ?? "").replace(/\s+/g, " ").trim();
  if (/^portugu[eê]s$/i.test(t)) return "Língua Portuguesa";
  const letters = t.replace(/[^A-Za-zÀ-ÿ]/g, "");
  const upper = t.replace(/[^A-ZÀ-Ý]/g, "");
  if (letters.length < 4 || upper.length / letters.length < 0.8) return t;
  return t.toLocaleLowerCase("pt-BR").split(" ")
    .map((w, i) => (i > 0 && SMALL_WORDS.has(w) ? w : w.charAt(0).toLocaleUpperCase("pt-BR") + w.slice(1)))
    .join(" ");
}

/** Tira prefixos/sufixos que não fazem parte do nome da disciplina: "ASSUNTOS DO EDITAL –", "– BNB – 2024", aspas, "PURO". */
export function normalizeSubjectHeader(raw: string): string {
  return String(raw ?? "")
    .replace(/^\s*(?:disciplina|mat[eé]ria)\s*:\s*/i, "")
    .replace(/[“”"']/g, "")
    .replace(/^\s*assuntos?\s+(?:do\s+)?edital\s*[-–—:]\s*/i, "")
    .replace(/\s*[-–—]\s*(?:[A-Za-zÀ-ÿ.]{2,15}\s*[-–—]\s*)?(?:19|20)\d{2}\s*$/, "")
    .replace(/\s+(?:puro|pura)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Sub-cabeçalhos que pertencem a uma disciplina maior: viram "unit", não uma matéria nova.
const SUBJECT_SUBHEADERS: Array<{ re: RegExp; subject: string }> = [
  { re: /^legisla[cç][aã]o\s+pr[oó]pria\b/i, subject: "Legislação Bancária" },
  { re: /^legisla[cç][aã]o\s+banc[aá]ria\s+geral\b/i, subject: "Legislação Bancária" },
];

/** Escopos do concurso (bancario, policial, pe). As regras específicas só valem dentro do escopo detectado. */
export function detectContestScopes(...texts: string[]): Set<string> {
  const hay = normalizeSearch(texts.join(" \n "));
  const scopes = new Set<string>();
  if (/\b(banco|bancari[oa]s?|bnb|caixa economica|cesgranrio|sistema financeiro)\b/.test(hay)) scopes.add("bancario");
  if (/\b(policia|pmpe|pm\s*-?\s*pe|soldado|bombeiros?|penitenciari[oa]|policial penal|prf|guarda municipal)\b/.test(hay)) scopes.add("policial");
  if (/\b(pernambuc\w*|pmpe|pm\s*-?\s*pe|pp\s*-?\s*pe|pc\s*-?\s*pe)\b/.test(hay)) scopes.add("pe");
  return scopes;
}

const fragmentMin = 14;

function mergeFragments(parts: string[]): string[] {
  const out: string[] = [];
  for (const part of parts) {
    if (out.length && part.length < fragmentMin) out[out.length - 1] = `${out[out.length - 1]}; ${part}`;
    else out.push(part);
  }
  return out;
}

export type DecomposedItem = { title: string; children: string[] };

/**
 * Desdobra um item longo do edital: "Título: assunto; assunto; assunto" vira título + assuntos.
 * Seções novas começam em "Outro Título:" depois de "." ou ";". Itens curtos passam intactos.
 */
export function decomposeSyllabusItem(text: string): DecomposedItem[] {
  const t = sanitizeWatermarkText(text).replace(/\s+/g, " ").trim();
  if (t.length <= 180) return [{ title: t, children: [] }];
  const sections = t
    .split(/(?<=[.;])\s+(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ][^:;.]{3,60}:\s)/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: DecomposedItem[] = [];
  for (const sec of (sections.length ? sections : [t])) {
    const colon = sec.indexOf(":");
    const hasPrefix = colon > 3 && colon <= 90 && !/^\d/.test(sec);
    const title = hasPrefix ? sec.slice(0, colon).trim() : "";
    const body = hasPrefix ? sec.slice(colon + 1).trim() : sec;
    const parts = mergeFragments(body.split(/\s*;\s+/).map((c) => c.trim().replace(/[;]+$/, "").trim()).filter(Boolean));
    if (hasPrefix && parts.length >= 2) out.push({ title, children: parts });
    else if (!hasPrefix && parts.length >= 3) for (const p of parts) out.push({ title: p, children: [] });
    else out.push({ title: sec.replace(/[;]+$/, "").trim(), children: [] });
  }
  return out;
}

const shortTitle = (value: string) => {
  const t = String(value ?? "").replace(/^\d+\.\s*/, "").replace(/[.;\s]+$/, "").trim();
  return t.length > 110 ? `${t.slice(0, 107)}…` : t;
};

/** Texto que parece cortado ou fora do lugar: começa em minúscula, termina em conectivo ou é gigante. */
export function isSuspiciousTopicText(topic: string): boolean {
  const body = String(topic ?? "").replace(/^\d+\.\s*/, "").trim();
  if (!body) return true;
  return /^[a-zà-ÿ]/.test(body) || /(?:\s(?:e|de|do|da|dos|das|ou|que|em|a)|,)$/i.test(body) || body.length > 300;
}

/**
 * Extrator determinístico para editais verticalizados ou quadros numerados de conteúdo programático.
 * Garante que todas as disciplinas e tópicos numerados sejam extraídos mesmo sem depender da IA.
 */
export function extractStructuredEditalTopics(
  inputPages: EditalPage[],
  options: { title?: string; campaignName?: string; scopes?: ReadonlySet<string> } = {},
): { isVerticalized: boolean; subjectCount: number; topics: MergedTopic[]; meta: any } {
  const campaignName = options.campaignName ?? "";
  const docTitle = options.title ?? "";
  const pages = scrubEditalPages(inputPages);
  const scopes = options.scopes ?? detectContestScopes(campaignName, docTitle, pages.slice(0, 2).map((p) => p.text).join("\n").slice(0, 3000));
  const fullRawText = pages.map((p) => p.text).join("\n");
  const isVerticalizedHint = /verticalizado|leitura\s*-\s*letra\s+da\s+lei|acertos\s*\(\%\)/i.test(`${docTitle}\n${fullRawText.slice(0, 4000)}`);

  const allLines: string[] = [];
  for (const p of pages) {
    allLines.push(...cleanEditalPageLines(p.text));
  }

  type RawItem = { subject: string; unitBase: string; code: string; level: number; section: string; topic: string };
  const rawExtracted: RawItem[] = [];
  let currentSubject = "";
  let currentUnit = "";
  let currentTableNum = 0;
  let currentTopicParts: string[] = [];
  let pendingCode = "";

  const flushTopic = () => {
    const code = pendingCode;
    pendingCode = "";
    if (!currentSubject || !currentTopicParts.length) return;
    const rawBody = sanitizeWatermarkText(currentTopicParts.join(" ").replace(/\s+/g, " ").replace(/-\s+/g, "-").trim());
    currentTopicParts = [];
    if (rawBody.length < 3) return;
    const subKey = normalizeSearch(currentSubject);
    if (ADMIN_ONLY.test(normalizeSearch(rawBody)) || normalizeSearch(rawBody) === subKey) return;
    const baseLevel = Math.min(2, (code ? code.split(".").length : 1) - 1);
    for (const piece of splitNumberedTopicBlock(rawBody)) {
      const stripped = piece.replace(/^\d{1,2}\s*(?:[.\-)]\s*|\s+)/, "").trim();
      if (stripped.length < 2) continue;
      for (const sec of decomposeSyllabusItem(stripped)) {
        if (sec.children.length) {
          for (const child of sec.children) {
            rawExtracted.push({ subject: currentSubject, unitBase: currentUnit, code, level: Math.min(2, baseLevel + 1), section: sec.title, topic: `${sec.title}: ${child}` });
          }
        } else {
          rawExtracted.push({ subject: currentSubject, unitBase: currentUnit, code, level: baseLevel, section: "", topic: sec.title });
        }
      }
    }
  };

  for (let i = 0; i < allLines.length; i++) {
    const line = allLines[i];
    const nextLine = allLines[i + 1] ?? "";
    if (isSubjectHeaderLine(line, nextLine, campaignName, docTitle)) {
      flushTopic();
      const headerName = normalizeSubjectHeader(line)
        .replace(/^(?:[ivxlcdm\d]{1,4}\s*[.\-–—)]\s*)/i, "")
        .replace(/\s*:\s*$/, "")
        .trim();
      const alias = SUBJECT_SUBHEADERS.find((r) => r.re.test(headerName));
      currentSubject = alias ? alias.subject : prettySubject(headerName);
      currentUnit = alias ? prettySubject(headerName) : "";
      currentTableNum = 0;
      continue;
    }
    if (!currentSubject) continue;

    const standaloneNum = line.match(/^0?(\d{1,3})\s*[.\-)]?$/);
    if (standaloneNum) {
      const n = Number(standaloneNum[1]);
      const isFirstInSubject = currentTableNum === 0 && n >= 1 && n <= 400;
      const isSequential = currentTableNum > 0 && (n === currentTableNum + 1 || n === currentTableNum + 2);
      const isResetToOne = currentTableNum >= 2 && n === 1;
      if (isFirstInSubject || isSequential || isResetToOne) {
        flushTopic();
        if (isResetToOne) {
          const lookahead = allLines.slice(i + 1, i + 8).join(" ");
          const inf = inferDisciplineFromTopicsBlock(lookahead, scopes);
          if (inf && normalizeSearch(inf) !== normalizeSearch(currentSubject)) currentSubject = inf;
        }
        currentTableNum = n;
        pendingCode = String(n);
        continue;
      }
    }

    if (/^RELA[CÇ][AÃ]O\s+(?:(?:COM|DE)\s+(?:AS\s+)?)?AULAS\b/i.test(line)) { flushTopic(); break; }
    const inlineNum = line.match(/^(?:T[OÓ]PICO\s+)?0?(\d{1,3})(?:\.(\d{1,2})(?:\.(\d{1,2}))?)?(?:\s*[.\-–—)]\s*|\s+)([A-ZÀ-Ýa-zà-ÿ].*)$/i);
    if (inlineNum) {
      const n = Number(inlineNum[1]);
      const subN = inlineNum[2] ? Number(inlineNum[2]) : null;
      const subSubN = inlineNum[3] ? Number(inlineNum[3]) : null;
      const rest = inlineNum[4].trim();
      const isLawContinuation = /^(?:a\s+\d+|de\s+\d+|\d|º|°|da\s+lei|do\s+decreto|do\s+c[oó]digo|da\s+constitui[cç][aã]o|e\s+\d+)/i.test(rest);
      if (!isLawContinuation) {
        const isFirstInSubject = currentTableNum === 0 && n >= 1 && n <= 400;
        const isSequential = currentTableNum > 0 && (n === currentTableNum + 1 || n === currentTableNum + 2 || (subN !== null && n === currentTableNum));
        const isResetToOne = currentTableNum >= 2 && n === 1 && subN === null;
        if (isFirstInSubject || isSequential || isResetToOne) {
          flushTopic();
          if (isResetToOne) {
            const lookahead = [rest, ...allLines.slice(i + 1, i + 7)].join(" ");
            const inf = inferDisciplineFromTopicsBlock(lookahead, scopes);
            if (inf && normalizeSearch(inf) !== normalizeSearch(currentSubject)) currentSubject = inf;
          }
          currentTableNum = n;
          pendingCode = [n, subN, subSubN].filter((v) => v !== null).join(".");
          currentTopicParts.push(rest);
          continue;
        }
      }
    }

    if (currentTableNum > 0) {
      currentTopicParts.push(line);
    } else if (line.length > 40 && /(?:^|[\s.;:])0?1\s*(?:[.\-)]\s+|\s+)[A-ZÀ-Ý]/.test(line)) {
      currentTableNum = 1;
      currentTopicParts.push(line);
      flushTopic();
    }
  }
  flushTopic();

  // Títulos por código (2, 2.8, 2.8.1...) para montar o caminho hierárquico de cada item.
  const titleByCode = new Map<string, string>();
  for (const it of rawExtracted) {
    if (!it.code || it.section) continue;
    const k = `${normalizeSearch(it.subject)}|${it.code}`;
    if (!titleByCode.has(k)) titleByCode.set(k, it.topic);
  }

  const subjectDisplay = new Map<string, string>();
  const subjectOrder = new Map<string, number>();
  const perSubjectDisplayCount = new Map<string, number>();
  const bySubject = new Map<string, Array<MergedTopic>>();
  const seen = new Set<string>();

  for (const item of rawExtracted) {
    const subjectKey = normalizeSearch(item.subject);
    if (!subjectDisplay.has(subjectKey)) subjectDisplay.set(subjectKey, item.subject);
    if (!subjectOrder.has(subjectKey)) subjectOrder.set(subjectKey, subjectOrder.size);
    const dedupKey = `${subjectKey}\u0000${normalizeSearch(item.topic)}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const chain: string[] = [];
    let c = item.code;
    while (c.includes(".")) {
      c = c.slice(0, c.lastIndexOf("."));
      const t = titleByCode.get(`${subjectKey}|${c}`);
      if (t) chain.unshift(shortTitle(t));
    }
    const path = [item.unitBase, ...chain, item.section ? shortTitle(item.section) : ""].filter(Boolean);
    const nextCount = (perSubjectDisplayCount.get(subjectKey) ?? 0) + 1;
    perSubjectDisplayCount.set(subjectKey, nextCount);
    const list = bySubject.get(subjectKey) ?? [];
    list.push({
      subject: subjectDisplay.get(subjectKey)!,
      unit: path.join(" › ").slice(0, 300),
      topic: `${nextCount}. ${item.topic}`.slice(0, 700),
      edital_order: 0, subject_order: subjectOrder.get(subjectKey) ?? 0, learning_order: 0,
      difficulty: "basic", prerequisite_topic: "", pedagogical_reason: "",
      level: item.level,
      parent_topic: item.section ? shortTitle(item.section) : (chain.length ? chain[chain.length - 1] : ""),
    });
    bySubject.set(subjectKey, list);
  }

  const topics: MergedTopic[] = [];
  let globalIdx = 0;
  for (const [, list] of bySubject.entries()) {
    list.forEach((entry, lIdx) => {
      const ratio = list.length > 1 ? lIdx / (list.length - 1) : 0;
      topics.push({
        ...entry,
        edital_order: globalIdx++,
        learning_order: lIdx,
        difficulty: ratio < 0.4 ? "basic" : ratio < 0.8 ? "intermediate" : "advanced",
        prerequisite_topic: lIdx > 0 ? list[lIdx - 1].topic.slice(0, 700) : "",
        pedagogical_reason: lIdx === 0 ? "Tópico base inicial da disciplina no edital." : "Sequência progressiva direta do edital verticalizado.",
      });
    });
  }

  const suspicious = topics.filter((t) => isSuspiciousTopicText(t.topic)).length;
  const warnings: string[] = [];
  if (isVerticalizedHint) warnings.push("Edital verticalizado aceito como base do mapa. Confira os tópicos com o edital oficial quando ele estiver disponível.");
  if (suspicious > 0) warnings.push(`${suspicious} tópico(s) parecem cortados ou fora do lugar (começam em minúscula, terminam em conectivo ou são muito longos). Revise o mapa.`);

  return {
    // Só o próprio documento diz se é verticalizado; contar disciplinas não prova isso.
    isVerticalized: isVerticalizedHint,
    subjectCount: bySubject.size,
    topics,
    meta: {
      document_kind: isVerticalizedHint ? "edital_verticalizado" : "edital_oficial",
      classification_reason: isVerticalizedHint
        ? "Edital verticalizado estruturado identificado com extração integral de disciplinas e tópicos."
        : "Conteúdo programático estruturado identificado.",
      detected_scope: campaignName || docTitle || "Edital",
      confidence: bySubject.size >= 3 ? 0.96 : 0.88,
      warnings,
    },
  };
}

/** Junta os resultados dos trechos, remove duplicatas, desdobra disciplinas agrupadas sob rótulo genérico e recalcula as ordens globais. */
export function mergeChunkResults(results: ChunkResult[], maxTopics = 4000, context: { campaignName?: string; docTitle?: string; scopes?: ReadonlySet<string> } = {}) {
  const campaignName = context.campaignName ?? "";
  const docTitle = context.docTitle ?? "";
  const scopes = context.scopes ?? detectContestScopes(campaignName, docTitle);
  const subjectDisplay = new Map<string, string>();
  const seen = new Set<string>();
  const raw: Array<MergedTopic & { chunk: number; modelOrder: number; seq: number; subjectKey: string }> = [];
  const kinds: string[] = [];
  const confidences: number[] = [];
  const warnings: string[] = [];
  let reason = "";
  let scope = "";
  let seq = 0;

  const allItems = results.flatMap((r) => (Array.isArray(r.parsed?.topics) ? r.parsed.topics : []));
  const nonGenericSubjects = new Set(
    allItems
      .map((it: any) => String(it?.subject ?? "").trim())
      .filter((s: string) => s && !isGenericSubjectName(s, campaignName, docTitle))
      .map((s: string) => normalizeSearch(s)),
  );
  const distinctRawUnits = new Set(
    allItems
      .map((it: any) => String(it?.unit ?? it?.unit_name ?? "").trim())
      .filter((u: string) => u.length >= 3 && !isGenericSubjectName(u, campaignName, docTitle))
      .map((u: string) => normalizeSearch(u)),
  );
  const promoteUnitGlobally = nonGenericSubjects.size <= 1 && distinctRawUnits.size >= 2;

  const flatExpanded: Array<{ chunk: number; item: any; piece: string }> = [];
  for (const { index, parsed } of results) {
    const meta = parsed?.meta ?? {};
    const topics = Array.isArray(parsed?.topics) ? parsed.topics : [];
    if (topics.length) {
      const kind = String(meta.document_kind ?? "").toLowerCase().trim();
      if (kind) kinds.push(kind);
      const conf = Number(meta.confidence);
      if (Number.isFinite(conf)) confidences.push(Math.max(0, Math.min(1, conf)));
      if (!reason && meta.classification_reason) reason = String(meta.classification_reason).trim();
      if (!scope && meta.detected_scope) scope = String(meta.detected_scope).trim();
      if (Array.isArray(meta.warnings)) for (const w of meta.warnings) { const t = String(w).trim(); if (t && !warnings.includes(t)) warnings.push(t); }
    }
    for (const item of topics) {
      const rawTopic = sanitizeWatermarkText(item?.topic ?? item?.name ?? "");
      if (rawTopic.length < 3) continue;
      for (const piece of splitNumberedTopicBlock(rawTopic)) {
        if (piece.length >= 3) flatExpanded.push({ chunk: index, item, piece });
      }
    }
  }

  const inferredBlockSubjects = new Map<number, string>();
  if (nonGenericSubjects.size <= 1 && !promoteUnitGlobally && flatExpanded.length >= 4) {
    const blocks: Array<number[]> = [];
    let currentBlock: number[] = [];
    let prevNum = 0;
    let explicitHeaderSubject = "";
    for (let i = 0; i < flatExpanded.length; i++) {
      const piece = flatExpanded[i].piece.trim();
      if (KNOWN_SUBJECT_HEADER_RE.test(piece) && piece.length <= 80 && !/^\d/.test(piece)) {
        explicitHeaderSubject = piece;
        inferredBlockSubjects.set(i, "__SKIP_HEADER__");
        continue;
      }
      if (explicitHeaderSubject) {
        inferredBlockSubjects.set(i, explicitHeaderSubject);
        continue;
      }
      const numMatch = piece.match(/^0?(\d{1,2})(?:\s*[.\-)]\s*|\s+)/);
      const num = numMatch ? Number(numMatch[1]) : 0;
      if (currentBlock.length > 0 && num === 1 && prevNum >= 1) {
        blocks.push(currentBlock);
        currentBlock = [];
      }
      currentBlock.push(i);
      if (num > 0) prevNum = num;
    }
    if (currentBlock.length) blocks.push(currentBlock);
    for (const b of blocks) {
      const perItem = b.map((idx) => ({ idx, s: inferDisciplineFromTopicsBlock(flatExpanded[idx].piece, scopes) }));
      const distinctInBlock = new Set(perItem.map((x) => x.s).filter(Boolean));
      if (blocks.length >= 2 && distinctInBlock.size <= 1) {
        const combinedText = b.map((idx) => flatExpanded[idx].piece).join(" \n ");
        const bSubj = inferDisciplineFromTopicsBlock(combinedText, scopes);
        if (bSubj) {
          for (const idx of b) inferredBlockSubjects.set(idx, bSubj);
        }
      } else {
        for (const { idx, s } of perItem) {
          if (s) inferredBlockSubjects.set(idx, s);
        }
      }
    }
  }

  let lastValidSubject = "";
  for (let i = 0; i < flatExpanded.length; i++) {
    const { chunk: index, item, piece } = flatExpanded[i];
    const blockHint = inferredBlockSubjects.get(i) ?? "";
    if (blockHint === "__SKIP_HEADER__") continue;

    let subject = sanitizeWatermarkText(item?.subject ?? "").slice(0, 200);
    let unit = sanitizeWatermarkText(item?.unit ?? item?.unit_name ?? "");
    let rawTopic = piece;

    if ((promoteUnitGlobally || isGenericSubjectName(subject, campaignName, docTitle)) && unit && !isGenericSubjectName(unit, campaignName, docTitle)) {
      subject = unit;
      unit = "";
    } else if (blockHint) {
      subject = blockHint;
    } else if (isGenericSubjectName(subject, campaignName, docTitle) || nonGenericSubjects.size <= 1) {
      const prefixMatch = rawTopic.match(/^([A-ZÁÉÍÓÚÂÊÔÃÕÇ][A-Za-záéíóúâêôãõçÁÉÍÓÚÂÊÔÃÕÇ\s\-\/()]{2,60}?)\s*(?::|\s[–—-]\s)\s*(.+)$/);
      if (prefixMatch && !/^\d/.test(prefixMatch[1]) && !isGenericSubjectName(prefixMatch[1], campaignName, docTitle) && (KNOWN_SUBJECT_HEADER_RE.test(prefixMatch[1].trim()) || SUBJECTS.some((re) => re.test(prefixMatch[1])))) {
        subject = prefixMatch[1].trim();
        rawTopic = prefixMatch[2].trim();
      } else {
        const inferredSingle = inferDisciplineFromTopicsBlock(rawTopic, scopes);
        if (inferredSingle) subject = inferredSingle;
        else if (isGenericSubjectName(subject, campaignName, docTitle) && lastValidSubject) subject = lastValidSubject;
      }
    }

    if (!subject || isGenericSubjectName(subject, campaignName, docTitle)) {
      subject = lastValidSubject || sanitizeWatermarkText(item?.subject ?? "") || "Edital";
    } else {
      lastValidSubject = subject;
    }

    const topic = rawTopic.slice(0, 700).trim();
    if (topic.length < 3) continue;
    const subjectKey = normalizeSearch(subject);
    if (subjectKey === normalizeSearch(topic)) continue;
    if (ADMIN_ONLY.test(normalizeSearch(topic))) continue;
    if (!subjectDisplay.has(subjectKey)) subjectDisplay.set(subjectKey, subject);
    const finalSubject = subjectDisplay.get(subjectKey)!;
    const key = `${subjectKey}\u0000${normalizeSearch(topic)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const difficulty = ["basic", "intermediate", "advanced"].includes(String(item?.difficulty)) ? String(item.difficulty) : "basic";
    raw.push({
      subject: finalSubject, unit, topic, edital_order: 0, subject_order: 0, learning_order: 0,
      level: Math.max(0, Math.min(2, Math.trunc(Number(item?.level)) || 0)), parent_topic: String(item?.parent_topic ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
      difficulty, prerequisite_topic: String(item?.prerequisite_topic ?? "").replace(/\s+/g, " ").trim(),
      pedagogical_reason: String(item?.pedagogical_reason ?? "").trim().slice(0, 500),
      chunk: index, modelOrder: Math.max(0, Number(item?.learning_order) || 0), seq: seq++, subjectKey,
    });
  }

  const limited = raw.slice(0, maxTopics);
  const subjectOrder = new Map<string, number>();
  limited.forEach((t) => { if (!subjectOrder.has(t.subjectKey)) subjectOrder.set(t.subjectKey, subjectOrder.size); });
  const bySubject = new Map<string, typeof limited>();
  limited.forEach((t) => { const list = bySubject.get(t.subjectKey) ?? []; list.push(t); bySubject.set(t.subjectKey, list); });
  for (const list of bySubject.values()) {
    [...list].sort((a, b) => a.chunk - b.chunk || a.modelOrder - b.modelOrder || a.seq - b.seq).forEach((t, i) => { t.learning_order = i; });
    const titles = new Set(list.map((t) => normalizeSearch(t.topic)));
    for (const t of list) {
      if (t.prerequisite_topic && (!titles.has(normalizeSearch(t.prerequisite_topic)) || normalizeSearch(t.prerequisite_topic) === normalizeSearch(t.topic))) t.prerequisite_topic = "";
    }
  }
  const topics: MergedTopic[] = limited.map((t, i) => ({
    subject: t.subject, unit: t.unit, topic: t.topic, edital_order: i, subject_order: subjectOrder.get(t.subjectKey) ?? 0,
    learning_order: t.learning_order, level: t.level, parent_topic: t.parent_topic, difficulty: t.difficulty, prerequisite_topic: t.prerequisite_topic, pedagogical_reason: t.pedagogical_reason,
  }));

  const officialKinds = ["edital_oficial", "edital_verticalizado", "edital_concurso"];
  const kind = officialKinds.find((k) => kinds.includes(k)) ?? (kinds.find((k) => k !== "material_estudo") ?? kinds[0] ?? "");
  const confidence = confidences.length ? confidences.reduce((a, b) => a + b, 0) / confidences.length : 0.85;
  return {
    topics,
    truncatedByLimit: raw.length > maxTopics,
    meta: {
      document_kind: kind, classification_reason: reason || "Conteúdo programático identificado.",
      detected_scope: scope, confidence, warnings: warnings.slice(0, 10),
    },
  };
}

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY") ?? "";
const DEEPSEEK_API_KEY = Deno.env.get("DEEPSEEK_API_KEY") ?? "";
const GROQ_API_KEY = Deno.env.get("GROQ_API_KEY") ?? "";

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 34000): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
const PUBLISHABLE_KEY = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY") || "sb_publishable_IcHLyErTCzshPU3JHRccVg_jLKY_yxw";
const FALLBACK_MODELS = ["gemini-2.5-flash", "gemini-2.5-flash-lite"];
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const FALLBACK_STATUS = new Set([400, 404]);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const modelDiscovery = new Map<string, Promise<string[]>>();

async function availableGeminiModels(geminiKey: string): Promise<string[]> {
  if (modelDiscovery.has(geminiKey)) return modelDiscovery.get(geminiKey)!;
  const discovery = (async () => {
    const configured = String(Deno.env.get("GEMINI_MODEL") ?? "").replace(/^models\//, "").trim();
    try {
      const response = await fetchWithTimeout("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", { headers: { "x-goog-api-key": geminiKey } }, 10000);
      if (!response) throw new Error("Tempo esgotado ao listar os modelos Gemini.");
      const data = await response.json().catch(() => ({}));
      const blocked = /(embedding|imagen|veo|tts|audio|live|robotics|computer-use|gemma|learnlm|aqa)/i;
      const names = Array.isArray(data?.models)
        ? data.models
            .filter((item: any) => item?.supportedGenerationMethods?.includes("generateContent"))
            .map((item: any) => String(item?.name ?? "").replace(/^models\//, "").trim())
            .filter((name: string) => name && !blocked.test(name))
            .sort((a: string, b: string) => {
              const score = (name: string) =>
                (name === "gemini-2.5-flash" ? 0 : name === "gemini-2.5-flash-lite" ? 1 : /flash(?!.*lite)/i.test(name) ? 2 : /flash-lite/i.test(name) ? 3 : /pro/i.test(name) ? 4 : 5) +
                (/preview|experimental|exp/i.test(name) ? 6 : 0);
              return score(a) - score(b) || a.localeCompare(b);
            })
        : [];
      const preferred = [
        configured && names.includes(configured) ? configured : "",
        ...FALLBACK_MODELS.filter((m) => names.includes(m)),
        ...names,
        ...(names.length === 0 ? [configured, ...FALLBACK_MODELS] : []),
      ].filter(Boolean);
      const unique = [...new Set(preferred)].slice(0, 5);
      if (!unique.length) throw new Error(data?.error?.message || "Nenhum modelo generateContent liberado.");
      console.log("Gemini edital models", unique);
      return unique;
    } catch (error) {
      modelDiscovery.delete(geminiKey);
      console.error("Gemini model discovery", String((error as Error)?.message ?? error));
      const fallback = [...new Set([configured, ...FALLBACK_MODELS].filter(Boolean))];
      if (fallback.length) return fallback;
      throw new Error("A chave Gemini não possui um modelo disponível para analisar o edital.");
    }
  })();
  modelDiscovery.set(geminiKey, discovery);
  return discovery;
}

function parseGeminiJsonText(data: any) {
  const parts = Array.isArray(data?.candidates?.[0]?.content?.parts)
    ? data.candidates[0].content.parts.filter((part: any) => !part?.thought)
    : [];
  const raw = String((parts.length ? parts : data?.candidates?.[0]?.content?.parts || []).map((part: any) => part?.text || "").join("") ?? "").trim();
  if (!raw) throw new Error("EMPTY_GEMINI_RESPONSE");
  const unfenced = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    return JSON.parse(unfenced);
  } catch {
    const start = unfenced.indexOf("{");
    const end = unfenced.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try { return JSON.parse(unfenced.slice(start, end + 1)); } catch {}
    }
    const arrIdx = unfenced.search(/"topics"\s*:\s*\[/);
    if (arrIdx >= 0) {
      const openB = unfenced.indexOf("[", arrIdx);
      let depth = 0, inStr = false, esc = false, lastEnd = -1;
      for (let i = openB + 1; i < unfenced.length; i++) {
        const ch = unfenced[i];
        if (esc) { esc = false; continue; }
        if (ch === "\\") { esc = true; continue; }
        if (ch === '"') { inStr = !inStr; continue; }
        if (inStr) continue;
        if (ch === "{") depth++;
        else if (ch === "}") { depth--; if (depth === 0) lastEnd = i; }
      }
      if (lastEnd > openB) {
        try {
          const topicsArr = JSON.parse(`[${unfenced.slice(openB + 1, lastEnd + 1)}]`);
          return { _partial: true, meta: { document_kind: "edital_oficial", classification_reason: "Recuperado de JSON parcial", detected_scope: "Edital", confidence: 0.85, warnings: ["A resposta da IA foi cortada; parte final recuperada automaticamente."] }, topics: topicsArr };
        } catch {}
      }
    }
    throw new Error("INVALID_GEMINI_JSON");
  }
}

async function setDocumentStatus(documentId: string, userId: string, processingStatus: "pending" | "processing" | "ready" | "error") {
  if (!documentId || !userId) return;
  await fetch(`${SUPABASE_URL}/rest/v1/study_documents?id=eq.${encodeURIComponent(documentId)}&user_id=eq.${encodeURIComponent(userId)}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, apikey: SERVICE_ROLE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ processing_status: processingStatus }),
  }).catch(() => undefined);
}

const ALLOWED_ORIGINS = new Set([
  "https://jornada.wcaio.workers.dev",
  "http://localhost:4173",
  "http://localhost:3000",
]);

function headers(request: Request) {
  const origin = request.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "https://jornada.wcaio.workers.dev",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
    "Vary": "Origin",
  };
}

function reply(request: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: headers(request) });
}

function pdfInlinePart(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return { inline_data: { mime_type: "application/pdf", data: btoa(binary) } };
}

async function uploadPdfToGemini(bytes: Uint8Array, title: string, geminiKey: string) {
  const start = await fetch("https://generativelanguage.googleapis.com/upload/v1beta/files", {
    method: "POST",
    headers: {
      "x-goog-api-key": geminiKey,
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(bytes.byteLength),
      "X-Goog-Upload-Header-Content-Type": "application/pdf",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file: { display_name: title } }),
  });
  const uploadUrl = start.headers.get("x-goog-upload-url");
  if (!start.ok || !uploadUrl) throw new Error(`Falha ao iniciar envio ao Gemini (${start.status}).`);

  const uploaded = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(bytes.byteLength),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
    },
    body: bytes,
  });
  const data = await uploaded.json().catch(() => ({}));
  if (!uploaded.ok || !data?.file?.uri) throw new Error(data?.error?.message ?? `Falha ao enviar PDF ao Gemini (${uploaded.status}).`);
  const file = data.file as { uri: string; name?: string; mimeType?: string; state?: string; error?: { message?: string } };
  if (!file.name) return file;
  for (let attempt = 0; attempt < 20; attempt++) {
    if (String(file.state || "").toUpperCase() === "ACTIVE") return file;
    if (String(file.state || "").toUpperCase() === "FAILED") {
      await removeGeminiFile(file.name, geminiKey);
      throw new Error(file.error?.message || "O Gemini não conseguiu preparar o edital.");
    }
    await wait(1500);
    const statusResponse = await fetch(`https://generativelanguage.googleapis.com/v1beta/${file.name}`, { headers: { "x-goog-api-key": geminiKey } });
    const statusData = await statusResponse.json().catch(() => ({}));
    if (!statusResponse.ok) {
      if (RETRYABLE_STATUS.has(statusResponse.status)) continue;
      await removeGeminiFile(file.name, geminiKey);
      throw new Error(statusData?.error?.message || `Falha ao consultar o edital no Gemini (${statusResponse.status}).`);
    }
    Object.assign(file, statusData);
  }
  await removeGeminiFile(file.name, geminiKey);
  throw new Error("O Gemini demorou demais para preparar o edital. Tente novamente em alguns minutos.");
}

async function removeGeminiFile(name?: string, geminiKey = GEMINI_API_KEY) {
  if (!name) return;
  await fetch(`https://generativelanguage.googleapis.com/v1beta/${name}`, {
    method: "DELETE",
    headers: { "x-goog-api-key": geminiKey },
  }).catch(() => undefined);
}

async function releaseStaleLocks(userId: string) {
  const cutoff = new Date(Date.now() - 170 * 1000).toISOString();
  await fetch(`${SUPABASE_URL}/rest/v1/ai_usage_events?user_id=eq.${encodeURIComponent(userId)}&status=eq.started&created_at=lt.${encodeURIComponent(cutoff)}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, apikey: SERVICE_ROLE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "error", error_code: "STALE_RELEASED" }),
  }).catch(() => undefined);
}

async function loadEditalPages(storagePath: string, inlinePayload?: any): Promise<{ pages: EditalPage[]; pdfTotalPages: number; truncatedPages: boolean }> {
  let inline: EditalPage[] = [];
  if (Array.isArray(inlinePayload?.extracted_pages) && inlinePayload.extracted_pages.length) inline = normalizePages(inlinePayload.extracted_pages);
  if (!inline.length && typeof inlinePayload?.extracted_text === "string") inline = pagesFromMarkedText(inlinePayload.extracted_text);
  let stored: EditalPage[] = [];
  let pdfTotalPages = Number(inlinePayload?.pdf_total_pages) || 0;
  let truncatedPages = Boolean(inlinePayload?.truncated_pages);
  const result = await fetch(`${SUPABASE_URL}/storage/v1/object/study-documents/${storagePath}.text.json`, {
    headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, apikey: SERVICE_ROLE_KEY },
  }).catch(() => null);
  if (result?.ok) {
    const payload = await result.json().catch(() => null);
    if (Number(payload?.version) >= 2 || !inline.length) {
      stored = normalizePages(payload?.pages);
    }
    pdfTotalPages = Number(payload?.pdf_total_pages) || pdfTotalPages;
    if (payload?.truncated_pages) truncatedPages = true;
  }
  // Usa a versão mais completa (o arquivo salvo no Storage ou o que o navegador enviou).
  const best = totalChars(stored) >= totalChars(inline) ? stored : inline;
  if (totalChars(best) < 120) return { pages: [], pdfTotalPages, truncatedPages };
  return { pages: best, pdfTotalPages, truncatedPages };
}

async function reserveUsage(userId: string, campaignId: string, dailyLimit = 10) {
  await releaseStaleLocks(userId);
  const result = await fetch(`${SUPABASE_URL}/rest/v1/rpc/reserve_ai_usage`, { method: "POST", headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, apikey: SERVICE_ROLE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ p_user_id: userId, p_campaign_id: campaignId, p_operation: "edital", p_daily_limit: dailyLimit }) });
  return result.ok ? await result.json() : { allowed: false, reason: "USAGE_GUARD_UNAVAILABLE" };
}

async function finishUsage(eventId: number | undefined, status: "success" | "error", errorCode?: string, model = "gemini-2.5-flash", provider = "gemini") {
  if (!eventId) return;
  await fetch(`${SUPABASE_URL}/rest/v1/ai_usage_events?id=eq.${eventId}`, { method: "PATCH", headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, apikey: SERVICE_ROLE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ status, provider, model, error_code: errorCode || null }) }).catch(() => undefined);
}

function extractSecretString(raw: unknown): string {
  if (typeof raw === "string") return raw.replace(/[\s\u200B-\u200D\uFEFF]+/g, "").trim();
  if (Array.isArray(raw) && raw[0]) return extractSecretString(raw[0]);
  if (raw && typeof raw === "object") {
    const val = (raw as Record<string, unknown>).get_user_ai_secret ?? (raw as Record<string, unknown>).decrypted_secret ?? "";
    return typeof val === "string" ? val.replace(/[\s\u200B-\u200D\uFEFF]+/g, "").trim() : "";
  }
  return "";
}

async function userGeminiKey(userId: string) {
  const result = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_user_ai_secret`, { method: "POST", headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, apikey: SERVICE_ROLE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ p_user_id: userId, p_provider: "gemini" }) }).catch(() => null);
  if (!result?.ok) return "";
  return extractSecretString(await result.json().catch(() => ""));
}

Deno.serve(async (request) => {
  const deadline = Date.now() + 115000; // Edge Functions encerram por volta de 150 s
  if (request.method === "OPTIONS") return new Response("ok", { headers: headers(request) });
  if (request.method !== "POST") return reply(request, { error: "Método não permitido." }, 405);
  const authorization = request.headers.get("authorization") ?? "";
  const userResponse = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { "Authorization": authorization, "apikey": PUBLISHABLE_KEY } });
  const user = userResponse.ok ? await userResponse.json() : null;
  if (!user?.id) return reply(request, { error: "Sessão inválida. Entre novamente." }, 401);
  const personalGeminiKey = await userGeminiKey(user.id);
  const activeGeminiKey = personalGeminiKey || GEMINI_API_KEY;
  if (!activeGeminiKey) return reply(request, { error: "Configure sua chave Gemini em Minha conta → Configurar minha IA." }, 503);

  const payload = await request.json().catch(() => null);
  const storagePath = String(payload?.storage_path ?? "");
  const campaignId = String(payload?.campaign_id ?? "");
  const documentId = String(payload?.document_id ?? "");
  const title = String(payload?.title ?? "Edital enviado");
  if (!storagePath || !campaignId || !documentId) {
    console.error("Campos ausentes", { storagePath: !!storagePath, campaignId: !!campaignId, documentId: !!documentId });
    return reply(request, { error: "O aplicativo não enviou todos os dados do documento." }, 400);
  }
  if (!storagePath.startsWith(`${user.id}/`)) return reply(request, { error: "Este documento não pertence à conta conectada." }, 403);

  let geminiFileName: string | undefined;
  let geminiFileKey = activeGeminiKey;
  let usage: { allowed?: boolean; event_id?: number; reason?: string; limit?: number } | null = null;
  let selectedModel = "gemini-2.5-flash";
  let usedKeySource: "personal" | "shared" = personalGeminiKey ? "personal" : "shared";
  try {
    const campaignResponse = await fetch(`${SUPABASE_URL}/rest/v1/study_campaigns?id=eq.${encodeURIComponent(campaignId)}&user_id=eq.${encodeURIComponent(user.id)}&select=id,name&limit=1`, { headers: { "Authorization": `Bearer ${SERVICE_ROLE_KEY}`, "apikey": SERVICE_ROLE_KEY } });
    const campaigns = campaignResponse.ok ? await campaignResponse.json() : [];
    if (!Array.isArray(campaigns) || !campaigns[0]?.id) return reply(request, { error: "Este portal não pertence à conta conectada." }, 403);
    const documentResponse = await fetch(`${SUPABASE_URL}/rest/v1/study_documents?id=eq.${encodeURIComponent(documentId)}&campaign_id=eq.${encodeURIComponent(campaignId)}&user_id=eq.${encodeURIComponent(user.id)}&select=id,document_type,storage_path&limit=1`, { headers: { "Authorization": `Bearer ${SERVICE_ROLE_KEY}`, "apikey": SERVICE_ROLE_KEY } });
    const documents = documentResponse.ok ? await documentResponse.json() : [];
    const document = Array.isArray(documents) ? documents[0] : null;
    if (!document || !["edital", "edital_concurso"].includes(String(document.document_type)) || document.storage_path !== storagePath) {
      await setDocumentStatus(documentId, user.id, "error");
      return reply(request, { error: "O arquivo não está registrado como edital deste portal." }, 422);
    }
    usage = await reserveUsage(user.id, campaignId, personalGeminiKey ? 40 : 15);
    if (!usage.allowed) {
      await setDocumentStatus(documentId, user.id, "pending");
      if (usage.reason === "DAILY_LIMIT") return reply(request, { error: `Você atingiu o limite diário de ${usage.limit || (personalGeminiKey ? 40 : 15)} análises de arquivo concluídas. O edital está salvo e poderá ser processado após a renovação da cota.`, retryable: true, code: "DAILY_LIMIT" }, 429);
      if (usage.reason === "BUSY") return reply(request, { error: "Já existe um PDF sendo analisado. Este edital continuará aguardando na fila.", retryable: true, queued: true, code: "BUSY" }, 409);
      return reply(request, { error: "A proteção de consumo está temporariamente indisponível.", retryable: true }, 503);
    }
    const campaignName = String(payload?.campaign_name ?? campaigns[0]?.name ?? "").trim();
    const editalLoad = await loadEditalPages(storagePath, payload);
    const editalPages = scrubEditalPages(editalLoad.pages);
    const contestName = String(payload?.concurso ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    const roleName = String(payload?.cargo ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    const boardName = String(payload?.banca ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    const scopes = detectContestScopes(campaignName, title, contestName, roleName, boardName, editalPages.slice(0, 2).map((p) => p.text).join("\n").slice(0, 3000));
    const structured = extractStructuredEditalTopics(editalPages, { title, campaignName, scopes });
    let bytes: Uint8Array | null = null;
    const ensurePdfBytes = async (): Promise<Uint8Array | Response> => {
      if (bytes) return bytes;
      const fileResponse = await fetch(`${SUPABASE_URL}/storage/v1/object/study-documents/${storagePath}`, { headers: { "Authorization": `Bearer ${SERVICE_ROLE_KEY}`, "apikey": SERVICE_ROLE_KEY } });
      if (!fileResponse.ok) {
        await finishUsage(usage?.event_id, "error", "FILE_READ_FAILED");
        await setDocumentStatus(documentId, user.id, "error");
        return reply(request, { error: "Não foi possível abrir o PDF armazenado." }, 502);
      }
      const loaded = new Uint8Array(await fileResponse.arrayBuffer());
      if (loaded.byteLength > 50 * 1024 * 1024) {
        await finishUsage(usage?.event_id, "error", "FILE_TOO_LARGE");
        await setDocumentStatus(documentId, user.id, "error");
        return reply(request, { error: "O edital deve ter no máximo 50 MB para análise." }, 413);
      }
      bytes = loaded;
      return bytes;
    };

    const promptText = `Você é um analista de editais de concursos públicos brasileiros. Analise exclusivamente o PDF anexado e extraia o conteúdo programático que realmente gera matérias de estudo e missões.

Portal do estudante: ${campaignName || "não informado"}
Concurso: ${contestName || "não informado"}
Cargo: ${roleName || "não informado"}
Banca: ${boardName || "não informado"}
Nome do arquivo: ${title}

REGRAS OBRIGATÓRIAS:
1. Localize primeiro as seções intituladas Conteúdo Programático, Conhecimentos Gerais, Conhecimentos Específicos, Objetos de Avaliação ou equivalentes.
2. Se o PDF possuir vários cargos, use somente o cargo informado em "Cargo" acima (se estiver "não informado", use o que corresponda ao nome do portal ou do arquivo). Se não for possível identificar com segurança, registre um aviso em meta.warnings; não misture silenciosamente cargos diferentes.
3. ATENÇÃO CRÍTICA SOBRE DISCIPLINAS (subject): subject DEVE ser o nome individual de cada matéria/disciplina (ex.: "Língua Portuguesa", "Raciocínio Lógico-Matemático", "Informática", "História de Pernambuco", "Direito Constitucional", "Direito Administrativo", "Direito Penal", "Direito Processual Penal", "Legislação Extravagante"). NUNCA agrupe várias disciplinas sob um único subject genérico como "Conhecimentos Gerais", "Conhecimentos Básicos", "Conhecimentos Específicos", "Conteúdo Programático", "Edital" ou o nome do cargo. Cada disciplina do edital precisa ter seu próprio subject separado.
4. unit representa apenas bloco intermediário dentro daquela disciplina quando existir. Se o edital tiver "Conhecimentos Gerais > Língua Portuguesa", o subject é "Língua Portuguesa" (e NÃO "Conhecimentos Gerais").
5. topic deve ser um item de estudo ATÔMICO e estudável em 1 sessão (máximo ~140 caracteres sempre que possível). NUNCA junte dois assuntos grandes no mesmo tópico (ex.: não cole "Direitos Sociais" com "Organização do Estado" nem corte frases no meio). Quando o edital usar numeração hierárquica (ex.: TÓPICO 05 e TÓPICO 05.1, 05.2), coloque o título pai em "unit" e cada subtópico em seu próprio "topic". Se uma linha de curso começar com "RELAÇÃO COM AULAS", ignore-a para não duplicar tópicos. Use "level" 0 para tópico, 1 para subtópico e 2 para assunto, e "parent_topic" com o título do pai imediato (vazio no nível 0). Nunca crie um tópico acima de ~220 caracteres: desdobre listas separadas por ";" em subtópicos.
6. Não transforme título de disciplina em tópico e NUNCA crie tópicos ou missões com palavras de nível de incidência ("ALTA", "MÉDIA", "BAIXA", "INCIDÊNCIA ALTA", "CAI MUITO", etc.). Quando uma disciplina possuir um título de CONTEÚDO (bloco pai terminado em ":") seguido de subitens/assuntos (com marcadores • ou →), não crie uma missão vazia só com o título do conteúdo; coloque o nome do conteúdo em unit e forme topic como "Nome do Conteúdo — Assunto".
7. Ignore inscrições, vagas, cotas, salários, datas, etapas, TAF, exames médicos, recursos, documentação e demais regras administrativas, salvo quando fizerem parte expressa de uma disciplina cobrada.
8. Preserve em edital_order a ordem original, mas organize learning_order como um professor planejando um currículo: fundamentos e pré-requisitos antes de aplicações e conteúdos avançados. Dentro de cada disciplina, cada etapa deve preparar a próxima.
9. Não use conhecimento externo e não complete texto truncado por suposição.
10. subject_order define a rotação das disciplinas; learning_order começa em 0 dentro de cada disciplina; difficulty é basic, intermediate ou advanced; prerequisite_topic deve conter o título exato de outro tópico retornado na mesma disciplina, ou string vazia; pedagogical_reason explica brevemente por que aquela posição facilita a aprendizagem.
11. Antes de extrair, classifique document_kind como edital_oficial, edital_verticalizado, material_estudo ou outro.
12. edital_oficial é o documento normativo de abertura do concurso. edital_verticalizado é uma organização fiel do conteúdo programático de um edital, normalmente separada por disciplinas, tópicos ou itens de acompanhamento. AMBOS SÃO FONTES VÁLIDAS para criar o mapa e as missões. Não rejeite um PDF apenas por ser verticalizado ou por não conter inscrições, vagas e regras administrativas.
13. Somente classifique como material_estudo quando o documento for apostila, aula, livro, resumo explicativo ou lei isolada, sem funcionar como lista do conteúdo programático do concurso.
14. Em meta, informe detected_scope, confidence de 0 a 1 e warnings objetivos. Se for verticalizado, avise que ele é uma fonte derivada e deve ser conferido com o edital oficial, mas extraia todos os tópicos normalmente.

Retorne somente o JSON solicitado no formato {"meta":{"document_kind":"edital_oficial","classification_reason":"...","detected_scope":"...","confidence":0.95,"warnings":[]},"topics":[{"subject":"...","unit":"...","topic":"...","subject_order":0,"learning_order":0,"difficulty":"basic","prerequisite_topic":"","pedagogical_reason":"..."}]}.`;

    const responseSchema = {
      type: "OBJECT",
      properties: {
        meta: { type: "OBJECT", properties: { document_kind: { type: "STRING", enum: ["edital_oficial", "edital_verticalizado", "material_estudo", "outro"] }, classification_reason: { type: "STRING" }, detected_scope: { type: "STRING" }, confidence: { type: "NUMBER" }, warnings: { type: "ARRAY", items: { type: "STRING" } } }, required: ["document_kind", "classification_reason", "detected_scope", "confidence", "warnings"] },
        topics: { type: "ARRAY", items: { type: "OBJECT", properties: { subject: { type: "STRING" }, unit: { type: "STRING" }, topic: { type: "STRING" }, subject_order: { type: "INTEGER" }, learning_order: { type: "INTEGER" }, difficulty: { type: "STRING", enum: ["basic", "intermediate", "advanced"] }, prerequisite_topic: { type: "STRING" }, pedagogical_reason: { type: "STRING" }, level: { type: "INTEGER" }, parent_topic: { type: "STRING" } }, required: ["subject", "topic", "subject_order", "learning_order", "difficulty", "prerequisite_topic", "pedagogical_reason"] } },
      },
      required: ["meta", "topics"],
    };

    const keysToTry: Array<{ key: string; source: "personal" | "shared" }> = [];
    if (personalGeminiKey) keysToTry.push({ key: personalGeminiKey, source: "personal" });
    if (GEMINI_API_KEY && GEMINI_API_KEY !== personalGeminiKey) keysToTry.push({ key: GEMINI_API_KEY, source: "shared" });

    let parsed: any = null;
    let lastStatus = 502;
    let lastErrorMessage = "O Gemini não conseguiu analisar o edital.";
    let providerUsed = "gemini";

    // ── Análise por trechos: TODAS as páginas são lidas; nada é amostrado ou cortado ──
    const allChunks = buildChunks(editalPages);
    const { selected: selectedChunks, skipped: skippedChunks } = selectProgrammeChunks(allChunks);
    const contextHead = editalPages.slice(0, 2).map((p) => p.text).join("\n").slice(0, 2500);
    const chunkBasePrompt = promptText.replace("Analise exclusivamente o PDF anexado", "Analise exclusivamente o texto fornecido");
    const makeChunkPrompt = (chunk: { pageStart: number; pageEnd: number; text: string }, position: number, total: number) => `${chunkBasePrompt}

ANÁLISE POR TRECHOS:
- Este é o trecho ${position + 1} de ${total} do edital, cobrindo as páginas ${chunk.pageStart} a ${chunk.pageEnd}. Os demais trechos são analisados separadamente.
- Extraia TODAS as disciplinas e TODOS os tópicos de conteúdo programático que aparecem neste trecho, sem omitir nenhuma matéria e sem parar na primeira tabela.
- Se o trecho só tiver regras administrativas, devolva {"meta":{"document_kind":"edital_oficial","classification_reason":"Trecho sem conteúdo programático","detected_scope":"","confidence":0.5,"warnings":[]},"topics":[]}.
- Se uma disciplina começar no trecho anterior ou continuar no seguinte, use o nome exato da disciplina como aparece e extraia apenas os itens presentes aqui.
- Mantenha cada item completo e literal; não resuma listas nem junte vários itens em um só.
- Trate "CONHECIMENTOS ESPECÍFICOS" apenas como título de bloco, NUNCA como disciplina: use o nome real de cada disciplina abaixo dele (ex.: Direito Constitucional, Direito Administrativo, Direito Penal, Igualdade Racial e de Gênero, Direito Penal Militar).
- Mantenha "Matemática" separada de "Raciocínio Lógico" quando o edital separar os temas (não converta Matemática pura em RLM).
- Ignore seções inteiras exatamente duplicadas no próprio PDF (ex.: blocos 7 e 8 repetidos).${position > 0 ? `

INÍCIO DO EDITAL (apenas para identificar concurso e cargo):
${contextHead}` : ""}

TEXTO DO TRECHO:
${chunk.text}`;

    const geminiChunkCaller = (key: string, models: string[]): ChunkCaller => async (prompt, timeoutMs) => {
      const started = Date.now();
      let localStatus = lastStatus;
      let localModel = selectedModel;
      let localError = lastErrorMessage;
      for (let mIdx = 0; mIdx < Math.min(2, models.length); mIdx++) {
        for (const useSchema of [true, false]) {
          const left = timeoutMs - (Date.now() - started);
          if (left < 8000) {
            lastStatus = localStatus;
            selectedModel = localModel;
            lastErrorMessage = localError;
            return null;
          }
          const candidateModel = models[mIdx];
          localModel = candidateModel;
          const resp = await fetchWithTimeout(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": key },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { temperature: 0.1, maxOutputTokens: 32768, responseMimeType: "application/json", ...(useSchema ? { responseSchema } : {}) },
            }),
          }, left);
          if (!resp) { localStatus = 504; continue; }
          if (!resp.ok) {
            localStatus = resp.status;
            localError = `O Gemini não conseguiu analisar o edital (${resp.status}).`;
            if (resp.status === 429 || resp.status === 503) await wait(2500);
            continue;
          }
          try {
            const data = await resp.json();
            const result = parseGeminiJsonText(data);
            if (result && Array.isArray(result.topics)) {
              if (data?.candidates?.[0]?.finishReason === "MAX_TOKENS") result._partial = true;
              selectedModel = candidateModel;
              return result;
            }
          } catch { /* tenta a próxima variação */ }
        }
      }
      lastStatus = localStatus;
      selectedModel = localModel;
      lastErrorMessage = localError;
      return null;
    };

    const buildChunkedParsed = (run: { results: Array<{ index: number; parsed: any }>; failed: number; notRun: number }) => {
      if (!run.results.length) return null;
      const merged = mergeChunkResults(run.results, 4000, { campaignName, docTitle: title, scopes });
      if (!merged.topics.length) return null;
      const missing = run.failed + run.notRun;
      const partialChunks = run.results.filter((r) => r.parsed?._partial).length;
      const warnings = [...merged.meta.warnings];
      if (editalLoad.truncatedPages) warnings.unshift(`O PDF tem ${editalLoad.pdfTotalPages || "mais"} páginas e só as primeiras ${editalPages.length} com texto foram lidas. O restante do edital não entrou no mapa.`);
      if (partialChunks > 0) warnings.unshift(`${partialChunks} trecho(s) tiveram a resposta da IA cortada; alguns tópicos podem estar ausentes.`);
      if (skippedChunks > 0) warnings.unshift(`${skippedChunks} trecho(s) do edital ficaram de fora porque não pareciam conter conteúdo programático. Se faltar alguma disciplina no mapa, reprocesse ou envie o edital verticalizado.`);
      if (missing > 0) warnings.unshift(`Análise parcial: ${missing} de ${selectedChunks.length} trechos do edital não puderam ser lidos. Reprocesse o edital para completar o mapa.`);
      if (merged.truncatedByLimit) warnings.push("O edital tem mais tópicos do que o limite de 4000 do mapa; os últimos foram ignorados.");
      return {
        meta: { ...merged.meta, warnings: warnings.slice(0, 10) },
        topics: merged.topics,
        _coverage: {
          pdf_total_pages: editalLoad.pdfTotalPages || editalPages.length,
          pages_with_text: editalPages.length,
          chunks_total: allChunks.length,
          chunks_selected: selectedChunks.length,
          chunks_ok: run.results.length,
          chunks_failed: run.failed,
          chunks_not_run: run.notRun,
          chunks_partial: partialChunks,
          chunks_skipped: skippedChunks,
          incomplete: missing > 0 || partialChunks > 0 || skippedChunks > 0 || merged.truncatedByLimit || editalLoad.truncatedPages,
        },
      };
    };

    // Só pula a chamada de IA se a extração verticalizada passar por checagem de integridade.
    // Se houver sinais de tabela quebrada (ex.: linha começando minúscula/preposição, bloco
    // muito longo com numeração embutida ou disciplina colapsada), deixa a IA analisar.
    const checkStructuredIntegrity = (s: typeof structured): boolean => {
      if (!s.isVerticalized || s.subjectCount < 3 || s.topics.length < 12) return false;
      const bySubject = new Map<string, number>();
      let suspiciousCount = 0;
      for (const item of s.topics) {
        const subjKey = normalizeSearch(item.subject || "");
        bySubject.set(subjKey, (bySubject.get(subjKey) ?? 0) + 1);
        const t = String(item.topic || "").trim();
        if (!t) { suspiciousCount++; continue; }
        // Começa com letra minúscula ou pontuação (sinal típico de quebra de linha de tabela no pdf.js/pdftotext)
        if (/^[a-zà-öø-ÿ,;:]/.test(t)) suspiciousCount++;
        // Bloco longo contendo provável item seguinte grudado (" 2 ", " 3. ", etc.)
        if (t.length > 260 && /\s\d{1,2}[.)]?\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ]/.test(t)) suspiciousCount++;
      }
      const counts = Array.from(bySubject.values());
      const minPerSubject = counts.length ? Math.min(...counts) : 0;
      // Disciplina colapsada em apenas 1 tópico ou 8% ou mais dos tópicos suspeitos -> usa IA
      if (minPerSubject < 2) return false;
      if (suspiciousCount > 0 && suspiciousCount / s.topics.length >= 0.08) return false;
      // Controle de cobertura por seção (ignora bloco 'RELAÇÃO COM AULAS' do BNB para evitar falso positivo)
      const allLines = editalPages.flatMap((p) => String(p.text || '').split(/\r?\n/));
      let currentSection = '';
      const sectionContentLines = new Map<string, number>();
      for (const rawLine of allLines) {
        const line = clean(rawLine);
        if (!line) continue;
        if (/rela[cç][aã]o\s+com\s+aulas/i.test(line)) { currentSection = ''; continue; }
        if (TABLE_CHROME_LINE_RE.test(line) || INCIDENCE_ONLY_LINE_RE.test(line) || LEGEND_OR_CHECKLIST_LINE_RE.test(line)) continue;
        const headerCandidate = line.replace(/^(?:[ivxlcdm\d]{1,4}(?:\.\d{1,2})?\s*[.\-–—)]?\s*)/i, '').replace(/:$/, '').trim();
        if (line.length <= 88 && KNOWN_SUBJECT_HEADER_RE.test(headerCandidate)) {
          const alias = SUBJECT_SUBHEADERS.find((r) => r.re.test(headerCandidate));
          currentSection = normalizeSearch(alias ? alias.subject : prettySubject(headerCandidate));
          if (!sectionContentLines.has(currentSection)) sectionContentLines.set(currentSection, 0);
          continue;
        }
        if (currentSection && line.length >= 12 && !/^(?:cpf|pagina|p[aá]gina|\d+\/\d+)/i.test(line)) {
          sectionContentLines.set(currentSection, (sectionContentLines.get(currentSection) ?? 0) + 1);
        }
      }
      for (const [secKey, contentCount] of sectionContentLines.entries()) {
        const extractedCount = bySubject.get(secKey) ?? 0;
        if (extractedCount === 0 && contentCount >= 2) return false;
        if (contentCount >= 4 && extractedCount < contentCount * 0.5) return false;
      }
      return true;
    };

    if (checkStructuredIntegrity(structured)) {
      parsed = {
        meta: structured.meta,
        topics: structured.topics,
        _coverage: {
          pdf_total_pages: editalLoad.pdfTotalPages || editalPages.length,
          pages_with_text: editalPages.length,
          chunks_total: Math.max(1, allChunks.length),
          chunks_selected: Math.max(1, selectedChunks.length),
          chunks_ok: Math.max(1, selectedChunks.length),
          chunks_failed: 0,
          chunks_not_run: 0,
          chunks_partial: 0,
          chunks_skipped: 0,
          incomplete: Boolean(editalLoad.truncatedPages),
          mode: "structured_vertical",
        },
      };
      providerUsed = "structured-vertical";
    }

    keyLoop: for (const candidateKey of (parsed ? [] : keysToTry)) {
      geminiFileKey = candidateKey.key;
      usedKeySource = candidateKey.source;
      const models = await availableGeminiModels(candidateKey.key);

      // 1ª Tentativa: texto extraído no navegador, analisado em trechos (todas as páginas, sem amostragem)
      let partialChunkAttempt: any = null;
      if (selectedChunks.length) {
        const caller = geminiChunkCaller(candidateKey.key, models);
        const run = await runChunked(selectedChunks, makeChunkPrompt, caller, { concurrency: 2, deadline });
        // Se alguns trechos falharam (ex.: limite de taxa temporário) e ainda há tempo, tenta novamente em sequência
        if (run.failed > 0 && deadline - Date.now() > 16000) {
          await wait(1200);
          const succeededIndexes = new Set(run.results.map((r) => r.index));
          const missingChunks = selectedChunks.filter((c) => !succeededIndexes.has(c.index));
          if (missingChunks.length) {
            const retryRun = await runChunked(missingChunks, (c, pos) => makeChunkPrompt(c, selectedChunks.findIndex((x) => x.index === c.index), selectedChunks.length), caller, { concurrency: 1, deadline });
            if (retryRun.results.length) {
              run.results.push(...retryRun.results);
              run.results.sort((a, b) => a.index - b.index);
              run.failed = Math.max(0, run.failed - retryRun.results.length);
            }
          }
        }
        const attempt = buildChunkedParsed(run);
        if (attempt) {
          const subjectCount = new Set((attempt.topics || []).map((t: any) => normalizeSearch(t.subject))).size;
          const minRequiredSubjects = structured.subjectCount >= 2 ? Math.min(structured.subjectCount, 3) : 2;
          if (subjectCount >= minRequiredSubjects && (!structured.topics.length || attempt.topics.length >= structured.topics.length * 0.75)) {
            parsed = attempt;
            break keyLoop;
          }
          partialChunkAttempt = attempt;
        }
      }

      // 2ª Tentativa: leitura multimodal nativa do PDF no Gemini (baixa o PDF somente agora se necessário)
      if (deadline - Date.now() < 45000) {
        lastStatus = 504;
        lastErrorMessage = "O tempo limite da análise foi atingido antes da leitura visual do PDF. Tente novamente.";
        break;
      }
      const loadedOrReply = await ensurePdfBytes();
      if (loadedOrReply instanceof Response) return loadedOrReply;
      const pdfBytes = loadedOrReply;

      let documentPart: any = null;
      try {
        if (pdfBytes.byteLength <= 12 * 1024 * 1024) {
          documentPart = pdfInlinePart(pdfBytes);
        } else {
          const geminiFile = await uploadPdfToGemini(pdfBytes, title, candidateKey.key);
          geminiFileName = geminiFile.name;
          documentPart = { file_data: { mime_type: geminiFile.mimeType ?? "application/pdf", file_uri: geminiFile.uri } };
        }
      } catch (uploadErr) {
        if (pdfBytes.byteLength <= 18 * 1024 * 1024) {
          documentPart = pdfInlinePart(pdfBytes);
        } else {
          lastErrorMessage = String((uploadErr as Error)?.message ?? uploadErr);
          continue;
        }
      }

      const baseRequestBody = {
        contents: [{ parts: [documentPart, { text: promptText }] }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 65536,
          responseMimeType: "application/json",
          responseSchema,
        },
      };
      const relaxedBody = {
        contents: baseRequestBody.contents,
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 65536,
          responseMimeType: "application/json",
        },
      };

      for (let mIdx = 0; mIdx < models.length; mIdx++) {
        const candidateModel = models[mIdx];
        selectedModel = candidateModel;
        const bodies = [baseRequestBody, relaxedBody];
        for (let attempt = 0; attempt < bodies.length; attempt++) {
          const geminiResponse = await fetchWithTimeout(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": candidateKey.key },
            body: JSON.stringify(bodies[attempt]),
          }, 36000);
          if (!geminiResponse) {
            lastStatus = 504;
            lastErrorMessage = "Tempo limite excedido no modelo visual; tentando alternativa.";
            break;
          }
          const geminiData = await geminiResponse.json().catch(() => ({}));
          if (geminiResponse.ok) {
            try {
              parsed = parseGeminiJsonText(geminiData);
              if (parsed && (Array.isArray(parsed.topics) || parsed.meta)) {
                if (geminiData?.candidates?.[0]?.finishReason === "MAX_TOKENS" || parsed._partial) {
                  parsed._coverage = { mode: "pdf_visual", incomplete: true };
                  parsed.meta = parsed.meta || {};
                  parsed.meta.warnings = [...(Array.isArray(parsed.meta.warnings) ? parsed.meta.warnings : []), "A resposta da IA foi cortada por tamanho; o mapa pode estar incompleto. Reprocesse ou envie o edital verticalizado."];
                }
                await removeGeminiFile(geminiFileName, candidateKey.key);
                geminiFileName = undefined;
                break keyLoop;
              }
            } catch (parseErr) {
              console.warn("edital-gemini JSON parse warning", candidateModel, attempt + 1, String((parseErr as Error)?.message ?? parseErr));
              lastStatus = 502;
              lastErrorMessage = "O modelo devolveu uma resposta incompleta ao analisar o edital.";
              continue;
            }
          }
          lastStatus = geminiResponse.status;
          lastErrorMessage = geminiData?.error?.message ?? `O Gemini não conseguiu analisar o edital (${geminiResponse.status}).`;
          console.warn("Gemini edital attempt", candidateKey.source, candidateModel, attempt + 1, geminiResponse.status, lastErrorMessage);
          if (geminiResponse.status === 400 && attempt === 0) continue;
          // Em caso de 429 (cota por modelo) ou 503, aguarda brevemente e tenta o próximo modelo habilitado na mesma chave.
          if (geminiResponse.status === 429 || geminiResponse.status === 503 || FALLBACK_STATUS.has(geminiResponse.status)) {
            if (mIdx + 1 < models.length) await wait(1200);
            break;
          }
          break;
        }
      }
      await removeGeminiFile(geminiFileName, candidateKey.key);
      geminiFileName = undefined;
      if (!parsed && partialChunkAttempt) {
        parsed = partialChunkAttempt;
        break keyLoop;
      }
    }

    if (!parsed && selectedChunks.length && deadline - Date.now() > 20000) {
      const fallbackProviders = [
        { name: "deepseek", key: DEEPSEEK_API_KEY, url: "https://api.deepseek.com/chat/completions", model: Deno.env.get("DEEPSEEK_MODEL") || "deepseek-chat" },
        { name: "groq", key: GROQ_API_KEY, url: "https://api.groq.com/openai/v1/chat/completions", model: Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b" },
      ].filter((p) => Boolean(p.key));
      for (const prov of fallbackProviders) {
        const providerCaller: ChunkCaller = async (prompt, timeoutMs) => {
          const resp = await fetchWithTimeout(prov.url, {
            method: "POST",
            headers: { Authorization: `Bearer ${prov.key}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: prov.model,
              temperature: 0.1,
              response_format: { type: "json_object" },
              messages: [
                { role: "system", content: 'Você é um analista de editais de concursos. Responda apenas com JSON válido no formato {"meta":{"document_kind":"edital_oficial","classification_reason":"Extraído do texto","detected_scope":"Edital","confidence":0.9,"warnings":[]},"topics":[{"subject":"...","unit":"","topic":"...","subject_order":0,"learning_order":0,"difficulty":"basic","prerequisite_topic":"","pedagogical_reason":""}]}.' },
                { role: "user", content: prompt },
              ],
            }),
          }, timeoutMs);
          if (!resp || !resp.ok) return null;
          try {
            const d = await resp.json().catch(() => ({}));
            const rawContent = String(d?.choices?.[0]?.message?.content ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
            const candidate = JSON.parse(rawContent);
            return Array.isArray(candidate?.topics) ? candidate : null;
          } catch { return null; }
        };
        const run = await runChunked(selectedChunks, makeChunkPrompt, providerCaller, { concurrency: 2, deadline });
        const attempt = buildChunkedParsed(run);
        if (attempt) {
          parsed = attempt;
          selectedModel = prov.model;
          providerUsed = prov.name;
          break;
        }
      }
    }

    if (!parsed && structured.subjectCount >= 2 && structured.topics.length >= 5) {
      parsed = {
        meta: structured.meta,
        topics: structured.topics,
        _coverage: {
          pdf_total_pages: editalLoad.pdfTotalPages || editalPages.length,
          pages_with_text: editalPages.length,
          chunks_total: Math.max(1, allChunks.length),
          chunks_selected: Math.max(1, selectedChunks.length),
          chunks_ok: Math.max(1, selectedChunks.length),
          chunks_failed: 0,
          chunks_not_run: 0,
          chunks_partial: 0,
          chunks_skipped: 0,
          incomplete: Boolean(editalLoad.truncatedPages),
          mode: "structured_fallback",
        },
      };
      providerUsed = "structured-vertical";
    }

    if (!parsed) {
      const retryable = RETRYABLE_STATUS.has(lastStatus);
      const code = lastStatus === 429 ? "PROVIDER_429" : retryable ? "PROVIDER_UNAVAILABLE" : "AI_ERROR";
      await finishUsage(usage.event_id, "error", code, selectedModel);
      await setDocumentStatus(documentId, user.id, retryable ? "pending" : "error");
      const error = lastStatus === 429
        ? "A cota da sua chave Gemini foi atingida (erro 429). O edital permanece salvo e esta tentativa não foi contabilizada."
        : retryable
          ? "O Gemini está temporariamente indisponível. O edital permanece salvo na fila; tente novamente em alguns minutos."
          : lastErrorMessage;
      return reply(request, { error, retryable, code, provider_status: lastStatus, model: selectedModel, key_source: usedKeySource }, lastStatus === 429 ? 429 : 502);
    }

    const rawKind = String(parsed?.meta?.document_kind ?? "").toLowerCase().trim();
    const hasExtractedTopics = Array.isArray(parsed?.topics) && parsed.topics.length >= 1;
    const normalizedKind = ["edital_oficial", "edital_verticalizado", "edital_concurso"].includes(rawKind)
      ? rawKind
      : (structured.isVerticalized || /verticalizado/i.test(title) ? "edital_verticalizado" : (hasExtractedTopics && (rawKind !== "material_estudo" || structured.subjectCount >= 2) ? "edital_oficial" : (rawKind || "outro")));
    const meta = {
      document_kind: normalizedKind,
      classification_reason: String(parsed?.meta?.classification_reason ?? "Conteúdo programático identificado.").trim(),
      detected_scope: String(parsed?.meta?.detected_scope ?? campaignName ?? title).trim(),
      confidence: Math.max(0, Math.min(1, Number(parsed?.meta?.confidence ?? (hasExtractedTopics ? 0.88 : 0)))),
      warnings: Array.isArray(parsed?.meta?.warnings) ? parsed.meta.warnings.map((warning: unknown) => String(warning).trim()).filter(Boolean).slice(0, 10) : [],
    };
    const validEditalKinds = new Set(["edital_oficial", "edital_verticalizado", "edital_concurso"]);
    if (!validEditalKinds.has(meta.document_kind)) {
      await finishUsage(usage.event_id, "error", "NOT_AN_EDITAL", selectedModel);
      await setDocumentStatus(documentId, user.id, "error");
      return reply(request, { error: `Este PDF não parece ser um edital oficial nem um edital verticalizado. ${meta.classification_reason} Exclua-o desta categoria e envie novamente como Material de estudo, Lei ou norma, Prova ou Simulado.`, code: "NOT_AN_EDITAL" }, 422);
    }
    if (meta.document_kind === "edital_verticalizado" && !meta.warnings.some((warning: string) => /verticalizado/i.test(warning))) meta.warnings.unshift("Edital verticalizado aceito como base do mapa. Confira os tópicos com o edital oficial quando ele estiver disponível.");
    const normalizedMerged = mergeChunkResults([{ index: 0, parsed }], 4000, { campaignName, docTitle: title, scopes });
    let uniqueTopics = normalizedMerged.topics;
    const aiSubjectCount = new Set(uniqueTopics.map((t) => normalizeSearch(t.subject))).size;
    if (
      checkStructuredIntegrity(structured) &&
      structured.subjectCount >= 2 &&
      structured.topics.length >= 6 &&
      (aiSubjectCount < structured.subjectCount || uniqueTopics.length < structured.topics.length * 0.8)
    ) {
      uniqueTopics = structured.topics;
      if (structured.isVerticalized) meta.document_kind = "edital_verticalizado";
    }
    // Deduplica tópicos idênticos na mesma disciplina (ex.: seções 7 e 8 repetidas no PDF da PMBA)
    const seenTopicKeys = new Set<string>();
    uniqueTopics = uniqueTopics.filter((item) => {
      const k = `${normalizeSearch(item.subject)}::${normalizeSearch(item.topic).replace(/[^a-z0-9]+/g, ' ').trim()}`;
      if (seenTopicKeys.has(k)) return false;
      seenTopicKeys.add(k);
      return true;
    });
    if (uniqueTopics.length < 1) {
      await finishUsage(usage.event_id, "error", "INSUFFICIENT_TOPICS", selectedModel);
      await setDocumentStatus(documentId, user.id, "error");
      return reply(request, { error: "A análise não encontrou conteúdo programático suficiente com segurança. Confira se o PDF contém as disciplinas e se o nome do portal corresponde ao cargo." }, 422);
    }
    if (meta.confidence < 0.65) meta.warnings.unshift("A IA indicou baixa confiança na identificação do cargo ou do conteúdo programático. Revise o mapa antes de iniciar as missões.");

    const coverage = parsed?._coverage ?? null;
    const partialCount = Number(coverage?.chunks_partial || 0);
    const isVisualPartial = coverage?.mode === "pdf_visual" && Boolean(coverage?.incomplete);
    // Bloqueia gravação silenciosa de resposta cortada da IA (evita salvar só 6 de 12 disciplinas no 1º envio)
    if (partialCount > 0 || isVisualPartial) {
      await finishUsage(usage.event_id, "error", "PARTIAL_AI_RESPONSE", selectedModel);
      await setDocumentStatus(documentId, user.id, "pending");
      return reply(request, { error: "A resposta da IA foi cortada antes de concluir todas as disciplinas do edital. Nenhum mapa incompleto foi salvo; clique em reprocessar.", retryable: true, code: "PARTIAL_AI_RESPONSE", coverage, warnings: meta.warnings }, 422);
    }
    const rows = uniqueTopics.map((item) => ({ subject: item.subject, unit_name: item.unit, topic: item.topic, edital_order: item.edital_order, subject_order: item.subject_order, learning_order: item.learning_order, difficulty: item.difficulty, prerequisite_topic: item.prerequisite_topic || null, pedagogical_reason: item.pedagogical_reason || null }));
    const completeChunks = Math.max(0, Number(coverage?.chunks_ok || 0) - partialCount);
    const chunkPct = coverage?.chunks_selected ? Math.round((completeChunks / coverage.chunks_selected) * 100) : 100;
    const pagesPct = coverage?.pdf_total_pages && coverage?.pages_with_text ? Math.round((coverage.pages_with_text / coverage.pdf_total_pages) * 100) : 100;
    // Tópicos, preservação de IDs/progresso e status do documento são uma única
    // transação. Sem v107, falha fechada: nunca tenta DELETE + POST separados.
    const persisted = await fetch(`${SUPABASE_URL}/rest/v1/rpc/replace_campaign_topics_atomic`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, apikey: SERVICE_ROLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        p_user_id: user.id,
        p_campaign_id: campaignId,
        p_document_id: documentId,
        p_topics: rows,
        p_coverage: {
          percent: Math.max(1, Math.min(100, chunkPct, pagesPct)),
          summary_count: rows.length,
          estimated_pages: Number(coverage?.pdf_total_pages) || editalPages.length,
          needs_review: Boolean(coverage?.incomplete) || meta.confidence < 0.65,
          incomplete: Boolean(coverage?.incomplete),
          warnings: meta.warnings.slice(0, 5),
        },
      }),
    }).catch(() => null);
    const persistedData = persisted ? await persisted.json().catch(() => null) : null;
    const savedTopics = persistedData?.topics;
    if (!persisted?.ok || !Array.isArray(savedTopics) || savedTopics.length === 0 || persistedData?.saved !== savedTopics.length) {
      const missingMigration = persisted?.status === 404 || persistedData?.code === "PGRST202";
      const partial = String(persistedData?.message || "").includes("PARTIAL_RESULT");
      const code = missingMigration ? "MAP_STORAGE_MIGRATION_REQUIRED" : partial ? "PARTIAL_RESULT" : "TOPICS_SAVE_FAILED";
      await finishUsage(usage.event_id, "error", code, selectedModel);
      await setDocumentStatus(documentId, user.id, "pending");
      const error = missingMigration
        ? "Aplique a migração v107 no Supabase para salvar o edital com segurança. O mapa atual foi preservado."
        : partial
          ? "A análise parcial encontrou menos tópicos que o mapa atual. O mapa anterior foi preservado; tente novamente."
          : "Não foi possível confirmar a gravação do mapa. Recarregue o portal antes de tentar novamente; nenhuma substituição parcial é feita.";
      return reply(request, { error, retryable: !missingMigration, code, coverage, warnings: meta.warnings }, missingMigration || partial ? 503 : 502);
    }
    // Sem chamada de IA não há custo: o evento é encerrado como não contabilizado, para não gastar a cota diária.
    if (providerUsed === "structured-vertical") await finishUsage(usage.event_id, "error", "NO_AI_CALL_NOT_COUNTED", "none", providerUsed);
    else await finishUsage(usage.event_id, "success", undefined, selectedModel, providerUsed);
    return reply(request, { topics: uniqueTopics, saved: savedTopics.length, provider: providerUsed, model: selectedModel, key_source: usedKeySource, meta, coverage });
  } catch (error) {
    console.error("edital-gemini", error);
    await finishUsage(usage?.event_id, "error", "PROCESSING_FAILED", selectedModel);
    if (documentId) await setDocumentStatus(documentId, user.id, "error");
    return reply(request, { error: String((error as Error)?.message || "Falha interna ao interpretar o edital.") }, 500);
  } finally {
    await removeGeminiFile(geminiFileName, geminiFileKey);
  }
});