// Provider correction 2026-12-11: text models, bounded fallback and complete JSON validation.
// Jornada do Caçador — função autocontida para CLI e editor do painel.
// Cópias para publicação: node scripts/build-supabase-dashboard.mjs

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GEMINI_KEY = Deno.env.get("GEMINI_API_KEY") ?? "";
const DEEPSEEK_KEY = Deno.env.get("DEEPSEEK_API_KEY") ?? "";
const GROQ_KEY = Deno.env.get("GROQ_API_KEY") ?? "";
const PUBLIC_KEY = "sb_publishable_IcHLyErTCzshPU3JHRccVg_jLKY_yxw";
const SITE = "https://jornada.wcaio.workers.dev";
const ALLOWED_ORIGINS = new Set([SITE, "http://localhost:4173", "http://localhost:3000"]);
function corsHeaders(request: Request) {
  const origin = request.headers.get("origin") ?? "";
  return { "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : SITE, "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Content-Type": "application/json; charset=utf-8", "Vary": "Origin" };
}
// Static names are only the emergency fallback. The function asks Gemini which
// generateContent models are actually enabled for this API key before each job.
const GEMINI_MODEL_FALLBACKS = ["gemini-2.5-flash-lite", "gemini-2.5-flash", "gemini-3.5-flash-lite"];
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const FALLBACK_STATUS = new Set([400, 404]);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const TEXT_CHUNK_TARGET = 28000;
const MAX_TEXT_CHUNKS = 14;
const TEXT_CHUNK_MAX = 44000;

const GEMINI_TEXT_FALLBACKS = [...GEMINI_MODEL_FALLBACKS];

function standardJsonSchema(value: any): any {
  if (Array.isArray(value)) return value.map(standardJsonSchema);
  if (!value || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    result[key] = key === "type" && typeof item === "string" ? item.toLowerCase() : standardJsonSchema(item);
  }
  return result;
}

async function createGeminiInteraction(input: any[], schema: any, maxOutputTokens = 32768, timeoutMs = 115000, geminiKey = GEMINI_KEY) {
  const budgetMs = Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : 115000;
  const deadline = Date.now() + budgetMs;
  let lastStatus = 0;
  let lastMessage = "O Gemini não concluiu a geração.";
  let terminalKeyFailure = false;
  const expired = () => {
    if (Date.now() < deadline) return false;
    lastStatus = 504;
    lastMessage = `A análise excedeu o tempo seguro de ${Math.round(budgetMs / 1000)} segundos.`;
    return true;
  };
  const parts = input.map((part) => {
    if (part?.type === "text") return { text: String(part.text || "") };
    if (part?.type === "document" && part?.data) return { inline_data: { mime_type: part.mime_type || "application/pdf", data: part.data } };
    if (part?.type === "document" && part?.uri) return { file_data: { mime_type: part.mime_type || "application/pdf", file_uri: part.uri } };
    if (part?.text || part?.inline_data || part?.file_data) return part;
    return null;
  }).filter(Boolean);
  const hasSchema = Boolean(schema && Object.keys(schema).length);
  const baseBody = {
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature: 0.15,
      maxOutputTokens,
      responseMimeType: "application/json",
      thinkingConfig: { thinkingBudget: 0 },
      ...(hasSchema ? { responseSchema: standardJsonSchema(schema) } : {}),
    },
  };
  const bodies = [JSON.stringify(baseBody)];
  if (hasSchema) bodies.push(JSON.stringify(relaxedGenerationBody(baseBody, maxOutputTokens)));
  const models = expired() ? [] : await collectGeminiModelCandidates(geminiKey, deadline);
  modelLoop: for (const model of models) {
    if (expired()) break;
    for (let attempt = 0; attempt < bodies.length; attempt++) {
      if (expired()) break modelLoop;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
      try {
        // Every network call, including catalog discovery, shares one deadline.
        if (expired()) break modelLoop;
        const result = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": geminiKey },
          signal: controller.signal,
          body: bodies[attempt],
        });
        const data = await result.json().catch(() => ({}));
        if (expired()) break modelLoop;
        if (result.ok) {
          try {
            const parsed = parseGeminiJsonText(data);
            if (expired()) break modelLoop;
            return { data, parsed, model };
          } catch (parseErr) {
            lastStatus = 502;
            lastMessage = String((parseErr as Error)?.message || parseErr);
            console.warn("Gemini generateContent invalid JSON", model, attempt + 1, lastMessage);
            // Preserve the existing JSON-only fallback, at most once per model.
            if (attempt === 0 && hasSchema) continue;
            break;
          }
        }
        lastStatus = result.status;
        lastMessage = String(data?.error?.message || data?.errors?.[0]?.message || `Gemini ${result.status}`);
        console.warn("Gemini generateContent", model, attempt + 1, result.status, lastMessage);
        const keyFailure = result.status === 401 || result.status === 403 ||
          (result.status === 400 && /(?:api.?key.*(?:not valid|invalid|expired)|API_KEY_(?:INVALID|EXPIRED|SERVICE_BLOCKED|HTTP_REFERRER_BLOCKED))/i.test(lastMessage + " " + JSON.stringify(data?.error?.details || [])));
        if (keyFailure) {
          terminalKeyFailure = true;
          break modelLoop;
        }
        const schemaFailure = /(?:response[_ ]?(?:schema|mime[_ ]?type)|generation[_ ]?config[^\n]*(?:schema|mime)|schema[^\n]*(?:invalid|unsupported)|(?:invalid|unsupported)[^\n]*schema)/i.test(lastMessage);
        if (result.status === 400 && attempt === 0 && hasSchema && schemaFailure) continue;
        // Model availability, quota and server failures can differ by model.
        if (result.status === 400 || result.status === 404 || result.status === 429 || result.status >= 500) break;
        break modelLoop;
      } catch (error) {
        const isAbort = (error as Error)?.name === "AbortError";
        lastMessage = String((error as Error)?.message || error);
        lastStatus = isAbort ? 504 : 500;
        console.warn("Gemini generateContent exception", model, lastMessage);
        if (expired()) break modelLoop;
        // A transport failure may affect one attempt; continue within the budget.
        break;
      } finally {
        clearTimeout(timer);
      }
    }
  }
  expired();
  const error = new Error(lastMessage) as Error & { retryable?: boolean; providerStatus?: number; userMessage?: string };
  error.retryable = !terminalKeyFailure && (RETRYABLE_STATUS.has(lastStatus) || FALLBACK_STATUS.has(lastStatus) || lastStatus >= 500 || lastStatus === 0);
  error.providerStatus = lastStatus;
  error.userMessage = lastStatus === 429
    ? "Os modelos Gemini tentados recusaram a análise por limite de uso (429). O PDF continua salvo e a tentativa não consumiu seu limite diário; confira os limites da chave no Google AI Studio."
    : lastStatus === 503 || lastStatus === 504
      ? "O Gemini está sobrecarregado ou excedeu o tempo de análise. O PDF continua salvo e a tentativa não consumiu seu limite diário; tente novamente mais tarde."
      : `O Gemini recusou a análise${lastStatus ? ` (erro ${lastStatus})` : ""}: ${lastMessage}`;
  throw error;
}

function parseGeminiJsonText(data: any) {
  const candidate = data?.candidates?.[0];
  const finishReason = String(candidate?.finishReason || "");
  if (finishReason && finishReason !== "STOP") throw new Error("INCOMPLETE_GEMINI_RESPONSE");
  if (data?.promptFeedback?.blockReason) throw new Error("BLOCKED_GEMINI_RESPONSE");
  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  const raw = parts.filter((part: any) => !part?.thought)
    .map((part: any) => typeof part?.text === "string" ? part.text : "").join("").trim();
  if (!raw) throw new Error("EMPTY_GEMINI_RESPONSE");
  let parsed: any;
  try { parsed = parseCompatibleProviderJson(raw); }
  catch { throw new Error("INVALID_GEMINI_JSON"); }
  if (Array.isArray(parsed)) return { summaries: parsed };
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed.summaries) && Array.isArray(parsed.resumos)) {
    const { resumos, ...rest } = parsed;
    return { ...rest, summaries: resumos };
  }
  return parsed;
}

function repairTruncatedSummariesJson(raw: string): any | null {
  const arrIdx = raw.search(/"(?:summaries|resumos)"\s*:\s*\[/);
  if (arrIdx < 0) return null;
  const openBracket = raw.indexOf("[", arrIdx);
  if (openBracket < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  let lastCompleteObjEnd = -1;
  for (let i = openBracket + 1; i < raw.length; i++) {
    const ch = raw[i];
    if (esc) { esc = false; continue; }
    if (ch === "\\") { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) lastCompleteObjEnd = i;
    }
  }
  if (lastCompleteObjEnd > openBracket) {
    const candidate = `${raw.slice(raw.indexOf("{"), lastCompleteObjEnd + 1)}]}`;
    try { return JSON.parse(candidate); } catch {}
    const arrayOnly = `[${raw.slice(openBracket + 1, lastCompleteObjEnd + 1)}]`;
    try { return { summaries: JSON.parse(arrayOnly) }; } catch {}
  }
  return null;
}

function relaxedGenerationBody(body: any, maxOutputTokens = 32768) {
  return {
    ...body,
    generationConfig: {
      temperature: body?.generationConfig?.temperature ?? 0.1,
      maxOutputTokens,
      responseMimeType: "application/json",
    },
  };
}

type GeminiTextCatalogCacheEntry = { models: string[]; expiresAt: number };
const geminiTextCatalogCache = new Map<string, GeminiTextCatalogCacheEntry>();
const GEMINI_CATALOG_TIMEOUT_MS = 8000;
const GEMINI_NON_TEXT_MODEL = /(image|embedding|imagen|veo|tts|audio|live|robotics|computer-use|gemma|learnlm|aqa)/i;
const GEMINI_LEGACY_TEXT_MODELS = new Set(["gemini-2.5-flash", "gemini-2.5-flash-lite"]);
function normalizeModelName(value: unknown) { return String(value ?? "").trim().replace(/^models\//i, ""); }
function isGeminiTextModelName(name: string) {
  return /^gemini-[a-z0-9][a-z0-9._-]*$/i.test(name) && !GEMINI_NON_TEXT_MODEL.test(name);
}
function compareGeminiTextModels(a: string, b: string) {
  const rank = (name: string) => (/preview|experimental|(?:^|-)exp(?:-|$)/i.test(name) ? 10 : 0) +
    (/flash-lite/i.test(name) ? 0 : /flash/i.test(name) ? 1 : /pro/i.test(name) ? 2 : 3);
  return rank(a) - rank(b) || b.localeCompare(a, "en", { numeric: true });
}
async function collectGeminiModelCandidates(geminiKey: string, deadline: number): Promise<string[]> {
  if (!geminiKey) return [];
  const configured = normalizeModelName(Deno.env.get("GEMINI_MODEL"));
  const validConfigured = configured && isGeminiTextModelName(configured) ? configured : "";
  if (configured && !validConfigured) {
    console.warn("Gemini GEMINI_MODEL override ignored: invalid or non-text model");
  }
  const cached = geminiTextCatalogCache.get(geminiKey);
  let discovered: string[] = cached && cached.expiresAt > Date.now() ? [...cached.models] : [];
  if (!cached || cached.expiresAt <= Date.now()) {
    const discoveryDeadline = Math.min(deadline, Date.now() + GEMINI_CATALOG_TIMEOUT_MS);
    let pageToken = "";
    let complete = false;
    const visitedPageTokens = new Set<string>();
    try {
      do {
        if (Date.now() >= discoveryDeadline) break;
        const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
        url.searchParams.set("pageSize", "1000");
        if (pageToken) url.searchParams.set("pageToken", pageToken);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.max(1, discoveryDeadline - Date.now()));
        try {
          if (Date.now() >= discoveryDeadline) break;
          const list = await fetch(url.toString(), { headers: { "x-goog-api-key": geminiKey }, signal: controller.signal });
          const data = await list.json().catch(() => ({}));
          if (!list.ok) {
            console.warn("Gemini models.list", list.status, data?.error?.message ?? "falha");
            break;
          }
          if (Array.isArray(data?.models)) {
            discovered.push(...data.models
              .filter((item: any) => Array.isArray(item?.supportedGenerationMethods) && item.supportedGenerationMethods.includes("generateContent"))
              .map((item: any) => normalizeModelName(item?.name))
              .filter(isGeminiTextModelName));
          }
          const nextPageToken = typeof data?.nextPageToken === "string" ? data.nextPageToken : "";
          if (!nextPageToken) { complete = true; break; }
          if (visitedPageTokens.has(nextPageToken)) break;
          visitedPageTokens.add(nextPageToken);
          pageToken = nextPageToken;
        } finally {
          clearTimeout(timer);
        }
      } while (pageToken);
      discovered = [...new Set(discovered)].sort(compareGeminiTextModels);
      if (complete) {
        if (geminiTextCatalogCache.size >= 128) geminiTextCatalogCache.delete(geminiTextCatalogCache.keys().next().value!);
        geminiTextCatalogCache.set(geminiKey, { models: [...discovered], expiresAt: Date.now() + 60000 });
      }
    } catch (error) {
      console.warn("Gemini model discovery failed", String((error as Error)?.message ?? error));
    }
  }
  // The catalog advertises methods, not guaranteed access or quota for this key.
  // The 3.5 lite name is recommended by the recorded provider 404, not guaranteed.
  const candidates = [...new Set([
    validConfigured,
    "gemini-3.5-flash-lite",
    ...discovered.filter((name) => !GEMINI_LEGACY_TEXT_MODELS.has(name)),
    ...GEMINI_TEXT_FALLBACKS.filter((name) => !GEMINI_LEGACY_TEXT_MODELS.has(name)),
    ...discovered.filter((name) => GEMINI_LEGACY_TEXT_MODELS.has(name)),
    ...GEMINI_TEXT_FALLBACKS.filter((name) => GEMINI_LEGACY_TEXT_MODELS.has(name)),
  ].filter((name) => name && isGeminiTextModelName(name)))];
  console.log("Gemini model candidates (catalog does not confirm access or quota)", candidates);
  return candidates;
}


async function availableGeminiModels(geminiKey = GEMINI_KEY) {
  return await collectGeminiModelCandidates(geminiKey, Date.now() + GEMINI_CATALOG_TIMEOUT_MS);
}

async function sha256(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((value) => value.toString(16).padStart(2, "0")).join("");
}

async function releaseStaleLocks(userId: string) {
  const cutoff = new Date(Date.now() - 170 * 1000).toISOString();
  await fetch(`${SUPABASE_URL}/rest/v1/ai_usage_events?user_id=eq.${encodeURIComponent(userId)}&status=eq.started&created_at=lt.${encodeURIComponent(cutoff)}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "error", error_code: "STALE_RELEASED" }),
  }).catch(() => undefined);
}

async function reserveUsage(userId: string, campaignId: string, operation: "material" | "exam", dailyLimit = 10) {
  await releaseStaleLocks(userId);
  const result = await fetch(`${SUPABASE_URL}/rest/v1/rpc/reserve_ai_usage`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ p_user_id: userId, p_campaign_id: campaignId, p_operation: operation, p_daily_limit: dailyLimit }),
  });
  if (result.ok) return await result.json();
  const detail = await result.text().catch(() => "");
  console.error("reserve_ai_usage", result.status, detail);
  return { allowed: false, reason: result.status === 404 ? "USAGE_GUARD_MISSING" : "USAGE_GUARD_UNAVAILABLE" };
}

async function setDocumentStatus(documentId: string, userId: string, processingStatus: "pending" | "processing" | "ready" | "error") {
  await fetch(`${SUPABASE_URL}/rest/v1/study_documents?id=eq.${encodeURIComponent(documentId)}&user_id=eq.${encodeURIComponent(userId)}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(processingStatus === "ready" ? { processing_status: processingStatus, server_verified: true } : { processing_status: processingStatus }),
  }).catch(() => undefined);
}

async function finishUsage(eventId: number | undefined, status: "success" | "error" | "cached", provider?: string, model?: string, errorCode?: string) {
  if (!eventId) return;
  await fetch(`${SUPABASE_URL}/rest/v1/ai_usage_events?id=eq.${eventId}`, { method: "PATCH", headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ status, provider: provider || null, model: model || null, error_code: errorCode || null }) }).catch(() => undefined);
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
  const result = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_user_ai_secret`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ p_user_id: userId, p_provider: "gemini" }),
  }).catch(() => null);
  if (!result || !result.ok) {
    if (result && result.status !== 404) console.warn("Personal Gemini key lookup unavailable", result.status);
    return "";
  }
  return extractSecretString(await result.json().catch(() => ""));
}

async function updateJob(documentId: string, values: Record<string, unknown>) {
  await fetch(`${SUPABASE_URL}/rest/v1/processing_jobs?document_id=eq.${encodeURIComponent(documentId)}`, { method: "PATCH", headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ ...values, updated_at: new Date().toISOString() }) }).catch(() => undefined);
}

async function createDocumentInventory(file: { uri: string; mimeType?: string }, title: string, geminiKey = GEMINI_KEY) {
  const requestBody = {
    contents: [{ parts: [
      { file_data: { mime_type: file.mimeType ?? "application/pdf", file_uri: file.uri } },
      { text: `Leia o PDF inteiro antes de responder. Crie um inventário estrutural fiel do documento “${title}”. Liste capítulos e seções relevantes na ordem em que aparecem, com página inicial e final estimadas, disciplina e importância para estudo. Considere início, meio, final e anexos. Não resuma ainda e não invente páginas. Se algo estiver ilegível, registre em warnings.` },
    ] }],
    generationConfig: {
      temperature: 0.05,
      maxOutputTokens: 12000,
      responseMimeType: "application/json",
      responseSchema: { type: "OBJECT", properties: {
        estimated_pages: { type: "INTEGER" },
        sections: { type: "ARRAY", minItems: 1, maxItems: 80, items: { type: "OBJECT", properties: {
          name: { type: "STRING" }, subject: { type: "STRING" }, start_page: { type: "INTEGER" }, end_page: { type: "INTEGER" }, importance: { type: "STRING", enum: ["alta", "media", "baixa"] },
        }, required: ["name", "subject", "start_page", "end_page", "importance"] } },
        warnings: { type: "ARRAY", items: { type: "STRING" } },
      }, required: ["estimated_pages", "sections", "warnings"] },
    },
  };
  let temporaryFailure = false;
  let lastStatus = 0;
  let lastMessage = "";
  for (const model of await availableGeminiModels(geminiKey)) {
    const result = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": geminiKey }, body: JSON.stringify(requestBody) });
    const data = await result.json().catch(() => ({}));
    if (!result.ok) {
      lastStatus = result.status;
      lastMessage = data?.error?.message ?? `Falha ao mapear o PDF (${result.status}).`;
      temporaryFailure ||= RETRYABLE_STATUS.has(result.status);
      console.warn("Inventory fallback", model, result.status, lastMessage);
      continue;
    }
    try {
      const parsed = parseGeminiJsonText(data);
      if (Array.isArray(parsed?.sections) && parsed.sections.length) return { ...parsed, model };
    } catch { /* tenta o modelo seguinte */ }
  }
  if (temporaryFailure) {
    const unavailable = new Error(lastMessage || "O serviço de IA está temporariamente indisponível.") as Error & { retryable?: boolean; providerStatus?: number; userMessage?: string };
    unavailable.retryable = true;
    unavailable.providerStatus = lastStatus;
    unavailable.userMessage = lastStatus === 429
      ? "O Gemini atingiu a cota ou está sobrecarregado. O PDF continua salvo e esta tentativa não consumiu seu limite diário."
      : "O Gemini está temporariamente indisponível. O PDF continua salvo e esta tentativa não consumiu seu limite diário.";
    throw unavailable;
  }
  // O inventário melhora a auditoria, mas uma resposta estrutural inválida não deve
  // impedir a leitura principal que já percorre o PDF inteiro.
  return { estimated_pages: 0, sections: [], warnings: ["O inventário preliminar não ficou disponível; confira o relatório de cobertura ao final."], model: "fallback" };
}

async function generateStudyPackage(file: { uri: string; mimeType?: string }, title: string, campaignContext: string, documentType: string, inventory: any, geminiKey = GEMINI_KEY) {
  const requestBody = {
    contents: [{ parts: [
      { file_data: { mime_type: file.mimeType ?? "application/pdf", file_uri: file.uri } },
      { text: `Crie um pacote de estudo completo e fiel exclusivamente ao PDF anexado, alinhado ao edital da campanha abaixo. Antes de escrever, percorra o documento inteiro, do início ao fim, inclusive anexos, capítulos finais e páginas posteriores à página 50. Faça internamente um inventário de capítulos, seções e subtópicos. Depois produza de 1 a 24 assuntos, conforme a extensão real do documento: não pare nos primeiros capítulos e não reduza um PDF longo a poucos resumos genéricos.

Para cada assunto produza: disciplina, título específico, aula escrita detalhada e autossuficiente para iniciante, 7 a 12 pontos essenciais, exemplo explicado passo a passo, bizu de prova, mnemônico útil, pegadinha frequente, 6 a 10 flashcards e exatamente 5 questões de múltipla escolha. A explicação deve desenvolver conceitos, regras, exceções e relações importantes; evite parágrafos curtos que apenas repetem o título. Quando o PDF for extenso, consolide apenas subtópicos diretamente relacionados, sem omitir capítulos independentes.

CONTEXTO DA CAMPANHA:
${campaignContext || "Edital ainda não disponível; use somente o PDF."}

INVENTÁRIO CRIADO NA PRIMEIRA ETAPA:
${JSON.stringify(inventory?.sections || []).slice(0, 30000)}

Use esse inventário como lista de verificação. Cada seção deve aparecer em pelo menos um resumo ou ser registrada em omissions com motivo. Inclua page_start e page_end em cada resumo, usando somente as páginas estimadas no inventário.

TIPO DO DOCUMENTO: ${documentType}. ${["prova", "simulado"].includes(documentType) ? "Extraia e classifique as questões existentes no PDF por disciplina, tópico, banca e ano quando esses dados estiverem expressos. Preserve o sentido e marque como adaptada_do_pdf; não invente identificação oficial." : "Produza conteúdo didático e questões de fixação com base no material."}

PADRÃO OBRIGATÓRIO DAS QUESTÕES:
0. No campo subject, reutilize exatamente o nome da disciplina presente no conteúdo do edital quando houver correspondência. Materiais diferentes da mesma disciplina devem continuar a trilha existente; não crie variações por caixa, acento, numeração, módulo, volume ou abreviação.
1. Revise ortografia, concordância, pontuação e clareza em português brasileiro antes de responder.
2. Para cada assunto gere exatamente: 1 questão fácil, 2 médias e 2 difíceis, nessa progressão pedagógica.
3. Fácil: conceito direto com distratores plausíveis. Média: exige comparação, interpretação ou aplicação. Difícil: exige análise de caso, exceção, combinação de regras ou distinção conceitual sutil.
4. Todas as quatro alternativas devem pertencer à mesma disciplina, ao mesmo assunto e ao mesmo contexto do enunciado. É proibido usar alternativas de temas alheios apenas para completar a questão.
5. As alternativas devem possuir estrutura gramatical e extensão semelhantes. Evite pistas como uma alternativa muito mais detalhada, palavras absolutas usadas apenas nos erros ou três opções evidentemente absurdas.
6. Deve existir uma única resposta inequivocamente correta segundo o PDF. Não invente lei, artigo, dado, jurisprudência ou exceção ausente.
7. A explicação (explanation) deve seguir o formato passo a passo que ensina: 'Conceito-chave: ... | ✅ Correta: ... | ❌ Demais alternativas: ... | ⚠️ Pegadinha: ...'.
8. Varie a posição da resposta correta entre A, B, C e D.
9. Se o PDF trouxer questões oficiais, crie uma adaptação fiel e marque origin como adaptada_do_pdf. Caso contrário, crie questão autoral e marque origin como autoral. Nunca apresente uma questão autoral como oficial.
10. Use o estilo de cobrança compatível com concursos policiais e com a banca indicada no próprio material, sem copiar questões externas nem alegar acesso a banco pago.

CONTROLE DE COBERTURA:
1. Informe em coverage as páginas estimadas, a lista das principais seções detectadas e quais foram cobertas.
2. sections_detected e sections_covered devem usar nomes comparáveis e refletir o documento inteiro.
3. Registre em omissions qualquer seção que não pôde ser estudada, com o motivo real (por exemplo: página ilegível, somente imagem ou conteúdo truncado). Não omita silenciosamente.
4. coverage_confidence deve variar de 0 a 1. Só use valor alto quando o início, o meio e o final do PDF tiverem sido considerados.
5. Se alguma página estiver ilegível, informe isso; nunca complete lacunas por suposição.

O arquivo se chama: ${title}.` },
    ] }],
    generationConfig: {
      temperature: 0.15,
      maxOutputTokens: 65536,
      responseMimeType: "application/json",
      responseSchema: { type: "OBJECT", properties: { coverage: { type: "OBJECT", properties: { estimated_pages: { type: "INTEGER" }, sections_detected: { type: "ARRAY", items: { type: "STRING" } }, sections_covered: { type: "ARRAY", items: { type: "STRING" } }, omissions: { type: "ARRAY", items: { type: "STRING" } }, coverage_confidence: { type: "NUMBER" } }, required: ["estimated_pages", "sections_detected", "sections_covered", "omissions", "coverage_confidence"] }, summaries: { type: "ARRAY", minItems: 1, maxItems: 24, items: { type: "OBJECT", properties: {
        subject: { type: "STRING" }, title: { type: "STRING" }, page_start: { type: "INTEGER" }, page_end: { type: "INTEGER" }, explanation: { type: "STRING" }, points: { type: "ARRAY", items: { type: "STRING" } }, example: { type: "STRING" }, bizu: { type: "STRING" }, mnemonic: { type: "STRING" }, trap: { type: "STRING" }, flashcards: { type: "ARRAY", items: { type: "OBJECT", properties: { question: { type: "STRING" }, answer: { type: "STRING" } }, required: ["question", "answer"] } }, questions: { type: "ARRAY", minItems: 5, maxItems: 5, items: { type: "OBJECT", properties: { statement: { type: "STRING" }, options: { type: "ARRAY", minItems: 4, maxItems: 4, items: { type: "STRING" } }, correct_index: { type: "INTEGER", minimum: 0, maximum: 3 }, explanation: { type: "STRING" }, difficulty: { type: "STRING", enum: ["facil", "medio", "dificil"] }, topic: { type: "STRING" }, origin: { type: "STRING", enum: ["autoral", "adaptada_do_pdf"] } }, required: ["statement", "options", "correct_index", "explanation", "difficulty", "topic", "origin"] } }
      }, required: ["subject", "title", "page_start", "page_end", "explanation", "points", "example", "bizu", "mnemonic", "trap", "flashcards", "questions"] } } }, required: ["coverage", "summaries"] },
    },
  };

  let lastError = "O serviço de IA está temporariamente indisponível.";
  let lastStatus = 0;
  const models = await availableGeminiModels(geminiKey);
  for (let modelIndex = 0; modelIndex < models.length; modelIndex++) {
    const model = models[modelIndex];
    const bodies = [requestBody, relaxedGenerationBody(requestBody)];
    for (let attempt = 0; attempt < bodies.length; attempt++) {
      const ai = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": geminiKey },
        body: JSON.stringify(bodies[attempt]),
      });
      const data = await ai.json().catch(() => ({}));
      if (ai.ok) {
        try {
          const parsed = parseGeminiJsonText(data);
          if (Array.isArray(parsed?.summaries) && parsed.summaries.length) return { data, parsed, model };
          lastError = "O modelo não devolveu resumos utilizáveis.";
        } catch {
          lastError = String(data?.candidates?.[0]?.finishReason || "") === "MAX_TOKENS"
            ? "A resposta do modelo foi interrompida pelo limite de saída."
            : "O modelo devolveu JSON incompleto.";
        }
        console.warn("Gemini invalid output", model, attempt + 1, lastError);
        continue;
      }
      lastStatus = ai.status;
      lastError = data?.error?.message ?? `Falha no modelo ${model} (${ai.status}).`;
      console.warn("Gemini fallback", model, attempt + 1, ai.status, lastError);
      // Invalid/unavailable model IDs and model-specific schema limitations must
      // fall through to the next compatible model instead of aborting the PDF.
      if (FALLBACK_STATUS.has(ai.status)) continue;
      if (!RETRYABLE_STATUS.has(ai.status)) {
        const fatal = new Error(lastError) as Error & { providerStatus?: number; userMessage?: string };
        fatal.providerStatus = ai.status;
        fatal.userMessage = `O Gemini recusou a geração (${ai.status}). O PDF continua salvo. Detalhe: ${lastError}`;
        throw fatal;
      }
      if (attempt === 0) await wait(900 * (modelIndex + 1));
    }
  }
  const unavailable = new Error(lastError) as Error & { retryable?: boolean; providerStatus?: number; userMessage?: string };
  unavailable.retryable = true;
  unavailable.providerStatus = lastStatus;
  unavailable.userMessage = FALLBACK_STATUS.has(lastStatus)
    ? `Nenhum modelo Gemini disponível aceitou esta análise (${lastStatus}). O PDF continua salvo e a tentativa não consumiu a cota. Confira a GEMINI_API_KEY e os modelos liberados para ela.`
    : "O Gemini está temporariamente indisponível. O PDF continua salvo e esta tentativa não consumiu sua cota.";
  throw unavailable;
}

// Fluxo estável: preserva o formato que funcionava nas primeiras versões e
// evita que inventário, esquema excessivo ou auditoria adicional impeçam o
// salvamento de um conteúdo que o Gemini já conseguiu produzir.
function pdfInlinePart(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return { inline_data: { mime_type: "application/pdf", data: btoa(binary) } };
}

async function generateStudyPackageStable(file: { uri: string; mimeType?: string }, title: string, campaignContext: string, documentType: string, inlineBytes: Uint8Array | undefined, geminiKey: string) {
  const sourcePart = file?.uri
    ? { type: "document", mime_type: file.mimeType ?? "application/pdf", uri: file.uri }
    : inlineBytes
      ? { type: "document", mime_type: "application/pdf", data: pdfInlinePart(inlineBytes).inline_data.data }
      : { type: "document", mime_type: file.mimeType ?? "application/pdf", uri: file.uri };
  const requestBody = {
    contents: [{ parts: [
      sourcePart,
      { text: `Leia integralmente o PDF “${title}” e crie um pacote de estudo fiel somente ao documento. Divida o conteúdo em até 12 assuntos coerentes, seguindo a ordem pedagógica do material.

Para cada assunto gere: subject, title, explanation, points, example, bizu, mnemonic, trap, flashcards e questions. A explanation deve ser uma aula detalhada e autossuficiente para iniciante. Gere de 5 a 10 pontos essenciais, de 5 a 8 flashcards e 5 questões com quatro alternativas, uma única correta, dificuldade progressiva e explicação comentada. Não invente leis, artigos, dados ou conteúdo ausente.

Em títulos jurídicos, escreva sempre a referência como “Art. 4°”, nunca “Art. 4o”.

CONTEXTO DO PORTAL:
${campaignContext || "Sem edital sincronizado; use exclusivamente o PDF."}

TIPO: ${documentType}. ${["prova", "simulado"].includes(documentType) ? "Quando houver questões no PDF, adapte-as fielmente sem afirmar que uma questão autoral é oficial." : "Produza conteúdo didático e questões de fixação."}` },
    ] }],
    generationConfig: {
      temperature: 0.15,
      maxOutputTokens: 32768,
      responseMimeType: "application/json",
      responseSchema: { type: "OBJECT", properties: { summaries: { type: "ARRAY", minItems: 1, maxItems: 12, items: { type: "OBJECT", properties: {
        subject: { type: "STRING" }, title: { type: "STRING" }, explanation: { type: "STRING" },
        points: { type: "ARRAY", items: { type: "STRING" } }, example: { type: "STRING" }, bizu: { type: "STRING" }, mnemonic: { type: "STRING" }, trap: { type: "STRING" },
        flashcards: { type: "ARRAY", items: { type: "OBJECT", properties: { question: { type: "STRING" }, answer: { type: "STRING" } }, required: ["question", "answer"] } },
        questions: { type: "ARRAY", items: { type: "OBJECT", properties: { statement: { type: "STRING" }, options: { type: "ARRAY", minItems: 4, maxItems: 4, items: { type: "STRING" } }, correct_index: { type: "INTEGER", minimum: 0, maximum: 3 }, explanation: { type: "STRING" }, difficulty: { type: "STRING", enum: ["facil", "medio", "dificil"] }, topic: { type: "STRING" }, origin: { type: "STRING" } }, required: ["statement", "options", "correct_index", "explanation", "difficulty", "topic"] } },
      }, required: ["subject", "title", "explanation", "points", "example", "bizu", "mnemonic", "trap", "flashcards", "questions"] } } }, required: ["summaries"] },
    },
  };
  const schema = requestBody.generationConfig.responseSchema;
  const prompt = requestBody.contents[0].parts[1].text;
  const result = await createGeminiInteraction([sourcePart, { type: "text", text: prompt }], schema, 32768, 115000, geminiKey);
  if (!Array.isArray(result.parsed?.summaries) || !result.parsed.summaries.length) {
    const error = new Error("O Gemini respondeu sem resumos utilizáveis.") as Error & { retryable?: boolean; userMessage?: string };
    error.retryable = true;
    error.userMessage = "O Gemini leu o arquivo, mas não devolveu resumos utilizáveis. O PDF continua salvo; tente novamente.";
    throw error;
  }
  return result;
}

type TextPage = { page: number; text: string };
type TextChunk = { index: number; pageStart: number; pageEnd: number; text: string; headings: string[] };
type ProviderAttempt = { provider: string; model: string; status: number; message: string };

function jsonFromModelText(value: unknown) {
  const raw = String(value ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try { return JSON.parse(raw); } catch { /* extrai o primeiro objeto completo */ }
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try { return JSON.parse(raw.slice(start, end + 1)); } catch {}
  }
  const repaired = repairTruncatedSummariesJson(raw);
  if (repaired) return repaired;
  throw new Error("INVALID_PROVIDER_JSON");
}

function stripWatermarksAndMeta(text: string): string {
  // Remove CPFs
  let t = text.replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, "");
  // Remove emails
  t = t.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "");
  // Remove license / buyer watermarks
  t = t.replace(/(?:licenciado\s+para|c[oó]pia\s+exclusiva|material\s+adquirido\s+por|adquirido\s+por)[^\n]*/gi, "");
  const lines = t.split("\n");
  const filtered: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Standalone teacher handle or social media link: @prof..., instagram, etc.
    if (/^@[\w.-]+$/i.test(line) || /^https?:\/\/(?:www\.)?(?:instagram|youtube|facebook|tiktok|t\.me)\b/i.test(line)) continue;
    // Standalone hashtag
    if (/^#\w+$/.test(line)) continue;
    // Standalone thank-you / closing slide text
    if (/^(?:gratid[aã]o!*|muito obrigado!*|obrigado!*|valeu!*|fim|fim da aula!?|at[eé] a pr[oó]xima!?|encerramento!?)$/i.test(line)) continue;
    filtered.push(line);
  }
  return filtered.join("\n");
}

/**
 * Remove linhas repetidas em muitas páginas (marca d'água com nome do comprador, cabeçalho/rodapé de curso).
 * É feito no documento inteiro: uma linha só é ruído se aparece em ao menos 40% das páginas, e títulos
 * legítimos ("Lei Maria da Penha", "Mandado de Segurança") aparecem em poucas páginas e são preservados.
 */
function removeRepeatedBoilerplate(pages: TextPage[]): TextPage[] {
  if (pages.length < 6) return pages;
  const normalize = (line: string) => line.trim().replace(/\s+/g, " ").toLowerCase();
  const examStructure = /julgue|assinale|marque|alternativa|quest[aã]o|certo|errado|gabarito|item\b/i;
  const counts = new Map<string, number>();
  for (const page of pages) {
    const seen = new Set<string>();
    for (const line of page.text.split("\n")) {
      const key = normalize(line);
      if (key.length < 12 || key.length > 120 || seen.has(key) || examStructure.test(key)) continue;
      seen.add(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const threshold = Math.max(4, Math.ceil(pages.length * 0.4));
  const repeated = new Set([...counts].filter(([, n]) => n >= threshold).map(([key]) => key));
  if (!repeated.size) return pages;
  return pages
    .map((page) => ({ page: page.page, text: page.text.split("\n").filter((line) => !repeated.has(normalize(line))).join("\n").trim() }))
    .filter((page) => page.text.length > 0);
}

function isNonDidacticSlide(text: string): boolean {
  const clean = text.replace(/[\s\d.,:;()º°ª\-–—/]/g, "");
  // Menos de 20 letras úteis
  if (clean.length < 20) return true;
  // Apenas nomes de disciplinas soltos ou expressões de agradecimento sem conteúdo didático
  if (/^(?:lei\s+\d+|racioc[ií]nio\s+l[oó]gico(?:\s+matem[aá]tico)?|equival[eê]ncias?\s+l[oó]gicas?|l[ií]ngua\s+portuguesa|gratid[aã]o!?|obrigado!?|capa|sum[aá]rio)$/i.test(text.trim())) {
    return true;
  }
  return false;
}

function normalizeExtractedPage(value: unknown) {
  const raw = String(value ?? "")
    .replace(/\u0000/g, "")
    .replace(/[\t ]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return stripWatermarksAndMeta(raw).trim();
}

function validateExtractedPagesList(rawPages: unknown): TextPage[] | null {
  if (!Array.isArray(rawPages) || !rawPages.length) return null;
  const cleaned = rawPages
    .map((item: any, index: number) => ({ page: Number(item?.page) || index + 1, text: normalizeExtractedPage(item?.text) }))
    .filter((page: TextPage) => page.text.length > 0);
  const pages = removeRepeatedBoilerplate(cleaned);
  // Identifica páginas com real densidade teórica/didática
  const substantivePages = pages.filter((page: TextPage) => !isNonDidacticSlide(page.text));
  const meaningfulCharacters = substantivePages.reduce((total: number, page: TextPage) => total + page.text.replace(/\s/g, "").length, 0);
  // Se o documento tiver menos de 150 caracteres de conteúdo didático substantivo,
  // significa que é composto por slides manuscritos/escaneados ou apenas capas/agradecimentos.
  // Devolve null para ativar o Gemini Vision nativo ou alertar sobre OCR.
  if (!pages.length || meaningfulCharacters < 150) return null;
  return pages;
}

async function loadBrowserExtractedPages(storagePath: string, inlinePages?: unknown): Promise<TextPage[] | null> {
  const fromInline = validateExtractedPagesList(inlinePages);
  let fromSidecar: TextPage[] | null = null;
  const sidecarPath = `${storagePath}.text.json`;
  const result = await fetch(`${SUPABASE_URL}/storage/v1/object/study-documents/${sidecarPath}`, {
    headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY },
  }).catch(() => null);
  if (result && result.ok) {
    const payload = await result.json().catch(() => null);
    fromSidecar = validateExtractedPagesList(payload?.pages);
  }
  const inlineChars = (fromInline || []).reduce((s, p) => s + p.text.length, 0);
  const sidecarChars = (fromSidecar || []).reduce((s, p) => s + p.text.length, 0);
  const best = sidecarChars >= inlineChars ? (fromSidecar || fromInline) : (fromInline || fromSidecar);
  if (best) console.log("Using browser-extracted PDF text", best.length, Math.max(inlineChars, sidecarChars));
  return best;
}

function pageHeadings(text: string) {
  return text.split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length >= 4 && line.length <= 120 && (/^[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ0-9][A-ZÁÀÂÃÉÊÍÓÔÕÚÇ0-9 .,:;()º°ª\-–—/]{3,}$/.test(line) || /^(cap[ií]tulo|t[ií]tulo|se[cç][aã]o|unidade|m[oó]dulo|art\.?)\s/i.test(line)))
    .slice(0, 8);
}

function createTextChunks(pages: TextPage[]): TextChunk[] {
  // Filtra páginas sem conteúdo didático (capas vazias, agradecimentos isolados) para não gerar resumos ou questões de ruído.
  const didacticPages = pages.filter((page) => !isNonDidacticSlide(page.text));
  const effectivePages = didacticPages.length ? didacticPages : pages;
  const totalLength = effectivePages.reduce((sum, page) => sum + page.text.length + 24, 0);
  const target = Math.min(TEXT_CHUNK_MAX, Math.max(TEXT_CHUNK_TARGET, Math.ceil(totalLength / MAX_TEXT_CHUNKS)));
  const chunks: TextChunk[] = [];
  let current: TextPage[] = [];
  let length = 0;
  const flush = () => {
    if (!current.length) return;
    chunks.push({
      index: chunks.length,
      pageStart: current[0].page,
      pageEnd: current[current.length - 1].page,
      text: current.map((page) => `[PÁGINA ${page.page}]\n${page.text}`).join("\n\n"),
      headings: [...new Set(current.flatMap((page) => pageHeadings(page.text)))].slice(0, 20),
    });
    current = [];
    length = 0;
  };
  for (const page of effectivePages) {
    const addition = page.text.length + 24;
    if (current.length && length + addition > target) flush();
    current.push(page);
    length += addition;
  }
  flush();
  return chunks;
}

/** Cobertura real: só conta como coberto o que um trecho analisado com sucesso devolveu. */
function buildTextCoverage(chunks: TextChunk[], analyzed: boolean[], totalPages: number) {
  const label = (chunk: TextChunk) => chunk.headings.length ? chunk.headings : [`Páginas ${chunk.pageStart}–${chunk.pageEnd}`];
  const sections = chunks.flatMap(label);
  const covered = chunks.filter((_, index) => analyzed[index]).flatMap(label);
  const missing = chunks.filter((_, index) => !analyzed[index]);
  const ratio = chunks.length ? (chunks.length - missing.length) / chunks.length : 0;
  return {
    estimated_pages: totalPages,
    sections_detected: sections,
    sections_covered: covered,
    omissions: missing.map((chunk) => `Páginas ${chunk.pageStart}–${chunk.pageEnd} não foram analisadas (tempo esgotado ou falha da IA). Reprocesse para completar.`),
    coverage_confidence: missing.length ? Math.max(0.1, Math.round(0.9 * ratio * 100) / 100) : 0.9,
  };
}

// Compatible providers must return one complete package; never salvage truncated output.
function parseCompatibleProviderJson(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw new Error("INVALID_PROVIDER_JSON");
  const raw = value.trim();
  const fence = raw.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  try { return JSON.parse(fence ? fence[1] : raw); }
  catch { throw new Error("INVALID_PROVIDER_JSON"); }
}

function assertChunkStudyPackage(parsed: unknown): any {
  const fail = () => { throw new Error("INVALID_PROVIDER_SCHEMA"); };
  const validate = (value: any, schema: any, required = false): void => {
    const type = String(schema?.type || "").toLowerCase();
    if (type === "object") {
      if (!value || typeof value !== "object" || Array.isArray(value)) fail();
      const properties = schema.properties || {};
      const requiredKeys: string[] = schema.required || [];
      if (Object.keys(value).some((key) => !Object.prototype.hasOwnProperty.call(properties, key))) fail();
      for (const key of requiredKeys) if (!Object.prototype.hasOwnProperty.call(value, key)) fail();
      for (const key of Object.keys(value)) validate(value[key], properties[key], requiredKeys.includes(key));
    } else if (type === "array") {
      if (!Array.isArray(value)) fail();
      if (schema.minItems !== undefined && value.length < schema.minItems) fail();
      if (schema.maxItems !== undefined && value.length > schema.maxItems) fail();
      for (const item of value) validate(item, schema.items, true);
    } else if (type === "string") {
      if (typeof value !== "string" || (required && !value.trim())) fail();
    } else if (type === "integer" || type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value) || (type === "integer" && !Number.isInteger(value))) fail();
      if (schema.minimum !== undefined && value < schema.minimum) fail();
      if (schema.maximum !== undefined && value > schema.maximum) fail();
    } else if (type === "boolean") {
      if (typeof value !== "boolean") fail();
    } else fail();
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) fail();
  };
  validate(parsed, CHUNK_SUMMARY_SCHEMA, true);
  for (const summary of (parsed as any).summaries) {
    for (const question of summary.questions) {
      if (question.correct_index >= question.options.length) fail();
    }
  }
  return parsed;
}

async function callOpenAiCompatibleProvider(
  provider: "deepseek" | "groq",
  prompt: string,
  attempts: ProviderAttempt[],
) {
  const config = provider === "deepseek"
    ? { key: DEEPSEEK_KEY, url: "https://api.deepseek.com/chat/completions", model: Deno.env.get("DEEPSEEK_MODEL") || "deepseek-flash" }
    : { key: GROQ_KEY, url: "https://api.groq.com/openai/v1/chat/completions", model: Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b" };
  if (!config.key) {
    attempts.push({ provider, model: config.model, status: 0, message: "chave não configurada" });
    return null;
  }
  const controller = new AbortController();
  const deadline = Date.now() + 35000;
  const timer = setTimeout(() => controller.abort(), 35000);
  const retryableJsonCodes = new Set(["INVALID_PROVIDER_JSON", "INVALID_PROVIDER_SCHEMA", "PROVIDER_RESPONSE_TRUNCATED"]);
  try {
    for (let requestIndex = 0; requestIndex < (provider === "groq" ? 2 : 1); requestIndex++) {
      if (controller.signal.aborted || Date.now() >= deadline) return null;
      const retry = requestIndex > 0;
      const system = retry
        ? `Você é um professor especialista em concursos. Gere novamente uma resposta completa e mais concisa. Responda SOMENTE com um objeto JSON válido, sem markdown, comentários ou texto adicional. Siga exatamente o schema JSON abaixo, sem propriedades extras. Não omita campos obrigatórios; seus textos devem ser não vazios. Não invente conteúdo ausente: quando um campo obrigatório não se aplicar, escreva "Não se aplica.". Um trecho sem conteúdo didático deve retornar {"summaries":[]}. Nunca corte a resposta. Schema: ${JSON.stringify(standardJsonSchema(CHUNK_SUMMARY_SCHEMA))}`
        : "Você é um professor especialista em concursos. Responda somente com um objeto JSON válido, sem markdown.";
      const result = await fetch(config.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.key}`, "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model: config.model,
          messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
          temperature: 0.15,
          max_tokens: 8192,
          ...(!retry ? { response_format: { type: "json_object" } } : {}),
        }),
      });
      const data = await result.json().catch(() => ({}));
      if (controller.signal.aborted || Date.now() >= deadline) throw Object.assign(new Error("PROVIDER_TIMEOUT"), { name: "AbortError" });
      if (!result.ok) {
        const message = String(data?.error?.message || `${provider} ${result.status}`).slice(0, 500);
        attempts.push({ provider, model: config.model, status: result.status, message });
        console.warn("AI provider fallback failed", provider, config.model, result.status, message.slice(0, 300));
        const jsonGenerationFailed = result.status === 400 && (data?.error?.code === "json_validate_failed" || /^Failed to generate JSON\b/i.test(message));
        if (provider === "groq" && !retry && jsonGenerationFailed) continue;
        return null;
      }
      try {
        const choice = data?.choices?.[0];
        if (choice?.finish_reason === "length") throw new Error("PROVIDER_RESPONSE_TRUNCATED");
        if (["content_filter", "refusal"].includes(choice?.finish_reason) || choice?.message?.refusal) throw new Error("PROVIDER_RESPONSE_REFUSED");
        const parsed = assertChunkStudyPackage(parseCompatibleProviderJson(choice?.message?.content));
        console.log("AI provider fallback succeeded", provider, config.model);
        return { parsed, provider, model: config.model };
      } catch (error) {
        const message = String((error as Error)?.message || "INVALID_PROVIDER_JSON");
        attempts.push({ provider, model: config.model, status: 502, message: retryableJsonCodes.has(message) || message === "PROVIDER_RESPONSE_REFUSED" ? message : "INVALID_PROVIDER_JSON" });
        if (provider === "groq" && !retry && retryableJsonCodes.has(message)) continue;
        return null;
      }
    }
    return null;
  } catch (error) {
    const status = (error as Error)?.name === "AbortError" ? 504 : 500;
    attempts.push({ provider, model: config.model, status, message: String((error as Error)?.message || error).slice(0, 500) });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function chunkStudyPrompt(chunk: TextChunk, totalChunks: number, title: string, campaignContext: string, documentType: string) {
  const isExam = ["prova", "simulado"].includes(documentType);
  if (isExam) {
    return `Analise o trecho abaixo das páginas ${chunk.pageStart} a ${chunk.pageEnd} do PDF de PROVA OFICIAL ou SIMULADO “${title}”. Bloco ${chunk.index + 1} de ${totalChunks}.
Seu objetivo é EXCLUSIVAMENTE EXTRAIR TODAS AS QUESTÕES DE CONCURSO PRESENTES NESTE TRECHO.
- PROVAS E SIMULADOS NÃO DEVEM VIRAR RESUMOS TEÓRICOS. Não escreva aulas nem invente resumos.
- Para cada disciplina ou grupo de questões encontradas, retorne um objeto no array summaries:
  - subject: nome oficial da disciplina correspondente (ex.: Língua Portuguesa, Direito Constitucional, Raciocínio Lógico, etc.);
  - title: "Caderno de Questões — ${title.slice(0, 50)}";
  - page_start: ${chunk.pageStart};
  - page_end: ${chunk.pageEnd};
  - explanation: "Questões extraídas diretamente da prova/simulado oficial.";
  - points: ["Treino prático focado em questões oficiais/simuladas."];
  - flashcards: [];
  - questions: todas as questões encontradas neste trecho (fielmente adaptadas com enunciado completo, 4 opções plausíveis A-D, correct_index 0 a 3 conforme o gabarito ou fundamentação jurídica, explanation detalhada, difficulty "facil"|"medio"|"dificil", topic e origin "adaptada_do_pdf"). ATENÇÃO PARA LÍNGUA PORTUGUESA E INTERPRETAÇÃO DE TEXTO: sempre que uma questão depender de um texto de apoio (Texto I, Texto II, crônica, poema, fragmento), inclua OBRIGATORIAMENTE o texto de apoio integral no início do campo statement no formato exato "Texto-base: [texto de apoio completo preservando os parágrafos com \n\n]\n\n[Enunciado da questão]", para que o sistema exiba o botão recolhível "📖 Ler texto referente à questão".
- Se não houver questões neste trecho (ex.: folhas de instrução, capa ou texto institucional), devolva {"summaries": []}.
- Responda apenas JSON no formato {"summaries":[...]}.

TIPO: ${documentType}.
CONTEXTO DO EDITAL (para classificação das disciplinas):
${campaignContext || "Sem edital sincronizado."}

TEXTO EXTRAÍDO:
${chunk.text}`;
  }

  return `Atue como um PROFESSOR COORDENADOR ESPECIALISTA EM CONCURSOS PÚBLICOS (com domínio profundo das bancas Instituto AOCP, Cebraspe, FGV, IBFC, IDECAN, UPENET/IAUPE e FCC).
Analise o trecho abaixo, extraído das páginas ${chunk.pageStart} a ${chunk.pageEnd} do material “${title}” (Bloco ${chunk.index + 1} de ${totalChunks}).

DIRETRIZ PEDAGÓGICA E METODOLÓGICA OBRIGATÓRIA:
1. OLHAR CLÍNICO DE PROFESSOR (CONTEÚDO REAL vs. ESTRUTURA DO ARQUIVO):
   - O aluno quer aprender a MATÉRIA DA PROVA, nunca metadados sobre o arquivo PDF.
   - É TERMINANTEMENTE PROIBIDO criar resumos, flashcards ou questões perguntando ou mencionando "Quais páginas compõem este bloco textual?", "Existe conteúdo detalhado nestas páginas?", "O que este trecho/slide aborda?", "Qual o nome do professor/curso?" ou qualquer referência a páginas, blocos, slides ou capítulos.
   - Se o material for composto por slides esquemáticos ou tópicos curtos, use sua bagagem de Professor Especialista para explicar a regra gramatical, jurídica, lógica ou científica daquele tópico com clareza, rigor técnico e foco no que cai em prova, sem jamais dizer "nestas páginas não há detalhes".
   - Se o trecho contiver APENAS capa, contracapa, sumário, agradecimentos ou propaganda sem nenhum tópico de estudo identificável, devolva {"summaries": []}.

2. RESUMO CLÍNICO E DIRECIONAMENTO DE BANCA (SEM ERROS):
   - explanation: escreva uma aula escrita impecável, didática e completa para que o aluno compreenda a regra geral, as exceções, as classificações e como o tema é cobrado nas provas.
   - points: liste de 5 a 10 regras, conceitos-chave, requisitos ou diferenças essenciais da matéria.
   - bizu: indique o ÍNDICE DE COBRANÇA EM PROVA (Alta, Média ou Baixa incidência) e dê o norte exato de como a banca costuma cobrar este assunto.
   - trap: explique a pegadinha clássica que as bancas usam para derrubar candidatos neste tópico.

3. MNEMÔNICOS E DICAS DO CRIADOR DO CONTEÚDO (PROIBIDO INVENTAR):
   - Verifique se o autor/professor do PDF incluiu algum mnemônico, macete, sigla ou dica especial no texto. Se houver no arquivo, extraia-o fielmente!
   - Caso o PDF não traga mnemônico próprio, só preencha o campo mnemonic se existir um mnemônico clássico e universalmente consagrado em concursos para essa regra exata (ex.: LIMPE, SOCIDIVAPLU, MP3.COM).
   - Se NÃO houver mnemônico no arquivo nem mnemônico clássico consagrado, devolva OBRIGATORIAMENTE mnemonic como string vazia ("")! NUNCA invente siglas forçadas ou frases sem sentido.

4. METODOLOGIA CIENTÍFICA DE FLASHCARDS (ACTIVE RECALL / ESTILO ANKI):
   - Flashcards servem exclusivamente para memorização ativa de conceitos, regras, artigos de lei, prazos, fórmulas e distinções técnicas.
   - Crie de 4 a 8 flashcards autossuficientes por tópico:
     * question (Frente): pergunta conceitual direta, curta e específica da matéria (ex.: "Qual a diferença entre adjunto adnominal e complemento nominal?", "Em quais casos a crase é proibida?", "Quais são os requisitos da legítima defesa no Código Penal?").
     * answer (Verso): resposta direta, enxuta e fácil de memorizar em até 3 frases curtas.
   - PROIBIDO criar flashcards sobre número de páginas, "bloco textual", se existe conteúdo na página, ou questões de interpretação que dependam de ler um texto externo.

5. QUESTÕES DE CONCURSO NO PADRÃO DA BANCA:
   - Crie 5 questões de múltipla escolha (1 fácil, 2 médias, 2 difíceis) com 4 alternativas (A a D), correct_index (0 a 3) e explanation passo a passo ("Conceito-chave: ... | ✅ Correta: ... | ❌ Demais alternativas: ... | ⚠️ Pegadinha: ...").
   - Em referências jurídicas use “Art. 4°” ou “Art. 5º”, nunca “Art. 4o”.

TIPO: ${documentType}.
CONTEXTO DO EDITAL (para alinhar a disciplina e o foco da banca):
${campaignContext || "Concurso policial/militar — priorize a cobrança das bancas AOCP, Cebraspe, FGV e IBFC."}

TÍTULOS DETECTADOS NESTE BLOCO:
${chunk.headings.join(" | ") || "Identifique o tópico pelo conteúdo teórico abaixo."}

TEXTO EXTRAÍDO:
${chunk.text}`;
}

const CHUNK_SUMMARY_SCHEMA = {
  type: "OBJECT",
  properties: {
    summaries: {
      type: "ARRAY",
      minItems: 0,
      maxItems: 6,
      items: {
        type: "OBJECT",
        properties: {
          subject: { type: "STRING" },
          title: { type: "STRING" },
          page_start: { type: "INTEGER" },
          page_end: { type: "INTEGER" },
          explanation: { type: "STRING" },
          points: { type: "ARRAY", items: { type: "STRING" } },
          example: { type: "STRING" },
          bizu: { type: "STRING" },
          mnemonic: { type: "STRING" },
          trap: { type: "STRING" },
          flashcards: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: { question: { type: "STRING" }, answer: { type: "STRING" } },
              required: ["question", "answer"],
            },
          },
          questions: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                statement: { type: "STRING" },
                options: { type: "ARRAY", minItems: 2, maxItems: 5, items: { type: "STRING" } },
                correct_index: { type: "INTEGER", minimum: 0, maximum: 4 },
                explanation: { type: "STRING" },
                difficulty: { type: "STRING", enum: ["facil", "medio", "dificil"] },
                topic: { type: "STRING" },
                origin: { type: "STRING" },
              },
              required: ["statement", "options", "correct_index", "explanation", "difficulty", "topic"],
            },
          },
        },
        required: ["subject", "title", "explanation", "points", "example", "bizu", "trap", "flashcards", "questions"],
      },
    },
  },
  required: ["summaries"],
};

async function generateChunkWithFallback(chunk: TextChunk, totalChunks: number, title: string, campaignContext: string, documentType: string, geminiKey: string) {
  const prompt = chunkStudyPrompt(chunk, totalChunks, title, campaignContext, documentType);
  const attempts: ProviderAttempt[] = [];
  const geminiKeys = [...new Set([geminiKey, GEMINI_KEY].filter(Boolean))];
  if (geminiKeys.length) {
    for (const candidateKey of geminiKeys) {
      try {
        const result = await createGeminiInteraction([{ type: "text", text: prompt }], CHUNK_SUMMARY_SCHEMA, 24576, 55000, candidateKey);
        assertChunkStudyPackage(result.parsed);
        return { ...result, provider: "gemini", attempts };
      } catch (error) {
        const status = Number((error as { providerStatus?: number })?.providerStatus || 500);
        attempts.push({ provider: "gemini", model: "automatic-fallback", status, message: String((error as Error)?.message || error).slice(0, 500) });
      }
    }
  } else attempts.push({ provider: "gemini", model: "", status: 0, message: "chave não configurada" });

  const deepseek = await callOpenAiCompatibleProvider("deepseek", prompt, attempts);
  if (deepseek) return { ...deepseek, attempts };
  const groq = await callOpenAiCompatibleProvider("groq", prompt, attempts);
  if (groq) return { ...groq, attempts };

  const error = new Error("ALL_AI_PROVIDERS_FAILED") as Error & { retryable?: boolean; providerStatus?: number; userMessage?: string; attempts?: ProviderAttempt[] };
  error.retryable = true;
  error.providerStatus = attempts.some((item) => item.status === 429) ? 429 : 503;
  error.attempts = attempts;
  const diagnosis = attempts.map((item) => `${item.provider}: ${item.status || item.message}`).join(" · ");
  error.userMessage = `Gemini, DeepSeek e Groq não concluíram este bloco. O PDF permanece salvo e a tentativa não consumiu a cota diária. Diagnóstico: ${diagnosis}.`;
  throw error;
}

async function generateStudyPackageFromText(
  pages: TextPage[], title: string, campaignContext: string, documentType: string,
  onProgress: (completed: number, total: number, providers: string[]) => Promise<void>,
  geminiKey: string,
) {
  const chunks = createTextChunks(pages);
  const results: any[] = new Array(chunks.length);
  const providers: string[] = [];
  const models: string[] = [];
  const attempts: ProviderAttempt[] = [];
  let nextIndex = 0;
  let completed = 0;
  let lastChunkError: any = null;
  const deadline = Date.now() + 105000;
  const worker = async (workerIndex: number) => {
    if (workerIndex > 0) await wait(650 * workerIndex);
    while (true) {
      if (Date.now() > deadline && completed > 0) return;
      const index = nextIndex++;
      if (index >= chunks.length) return;
      const chunk = chunks[index];
      try {
        const generated = await generateChunkWithFallback(chunk, chunks.length, title, campaignContext, documentType, geminiKey);
        results[index] = generated;
        providers.push(generated.provider);
        models.push(generated.model);
        attempts.push(...generated.attempts);
        completed += 1;
        await onProgress(completed, chunks.length, providers);
      } catch (chunkErr) {
        lastChunkError = chunkErr;
        if ( Array.isArray((chunkErr as any)?.attempts) ) attempts.push(...(chunkErr as any).attempts);
        console.warn("Chunk generation warning; continuing remaining chunks", index, String((chunkErr as Error)?.message || chunkErr));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, chunks.length) }, (_, idx) => worker(idx)));
  const summaries = results.flatMap((generated) => generated?.parsed?.summaries || []);
  if (!summaries.length && lastChunkError) throw lastChunkError;
  // Um trecho sem conteúdo didático (capa, propaganda) devolve summaries: [] e mesmo assim foi analisado.
  const analyzed = chunks.map((_, index) => Array.isArray(results[index]?.parsed?.summaries));
  return {
    parsed: {
      summaries,
      coverage: buildTextCoverage(chunks, analyzed, pages.length),
    },
    provider: [...new Set(providers)].join("+") || "unknown",
    model: [...new Set(models)].join("+") || "unknown",
    chunks: chunks.length,
    attempts,
  };
}

async function reviewGeneratedQuestions(summaries: unknown[], campaignContext: string, geminiKey = GEMINI_KEY) {
  const compact = summaries.map((summary: any, summaryIndex) => ({ summary_index: summaryIndex, subject: summary?.subject, title: summary?.title, questions: summary?.questions })).slice(0, 24);
  const model = (await availableGeminiModels(geminiKey))[0];
  if (!model) return summaries;
  const review = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": geminiKey },
    body: JSON.stringify({
      contents: [{ parts: [{ text: `Atue como revisor independente de questões de concurso. Revise o conjunto JSON abaixo usando apenas as informações contidas nele e o contexto do edital. Corrija português, ambiguidade, gabarito incompatível com a explicação e alternativas óbvias ou de tema diferente. Mantenha exatamente quatro alternativas, uma única correta e a progressão 1 fácil, 2 médias e 2 difíceis por resumo. Se não for possível corrigir com segurança, remova a questão. Nunca transforme uma questão autoral em oficial.\n\nCONTEXTO:\n${campaignContext}\n\nQUESTÕES:\n${JSON.stringify(compact)}` }] }],
      generationConfig: {
        temperature: 0.05,
        maxOutputTokens: 32768,
        responseMimeType: "application/json",
        responseSchema: { type: "OBJECT", properties: { reviews: { type: "ARRAY", items: { type: "OBJECT", properties: { summary_index: { type: "INTEGER" }, questions: { type: "ARRAY", items: { type: "OBJECT", properties: { statement: { type: "STRING" }, options: { type: "ARRAY", items: { type: "STRING" } }, correct_index: { type: "INTEGER" }, explanation: { type: "STRING" }, difficulty: { type: "STRING" }, topic: { type: "STRING" }, origin: { type: "STRING" } }, required: ["statement","options","correct_index","explanation","difficulty","topic","origin"] } } }, required: ["summary_index","questions"] } } }, required: ["reviews"] },
      },
    }),
  });
  if (!review.ok) { console.warn("Question review unavailable", review.status);return summaries; }
  const data = await review.json().catch(() => ({}));
  let parsed: any = {};
  try { parsed = JSON.parse(data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}"); } catch { return summaries; }
  const reviews = Array.isArray(parsed?.reviews) ? parsed.reviews : [];
  return summaries.map((summary: any, index) => ({ ...summary, questions: reviews.find((item: any) => Number(item.summary_index) === index)?.questions ?? summary?.questions, review_status: "ai_reviewed" }));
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
  if (!start.ok || !uploadUrl) {
    const error = new Error(`Falha ao iniciar envio ao Gemini (${start.status}).`) as Error & { retryable?: boolean; providerStatus?: number; userMessage?: string };
    error.retryable = RETRYABLE_STATUS.has(start.status);
    error.providerStatus = start.status;
    error.userMessage = start.status === 429 ? "O Gemini atingiu a cota ou está sobrecarregado. O PDF continua salvo e esta tentativa não consumiu seu limite diário." : "Não foi possível enviar o PDF ao Gemini agora. O arquivo continua salvo para uma nova tentativa.";
    throw error;
  }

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
  const data = await uploaded.json();
  if (!uploaded.ok || !data?.file?.uri) {
    const error = new Error(data?.error?.message ?? `Falha ao enviar PDF ao Gemini (${uploaded.status}).`) as Error & { retryable?: boolean; providerStatus?: number; userMessage?: string };
    error.retryable = RETRYABLE_STATUS.has(uploaded.status);
    error.providerStatus = uploaded.status;
    error.userMessage = uploaded.status === 429 ? "O Gemini atingiu a cota ou está sobrecarregado. O PDF continua salvo e esta tentativa não consumiu seu limite diário." : "O envio do PDF à IA falhou temporariamente. O arquivo continua salvo para uma nova tentativa.";
    throw error;
  }
  const file = data.file as { uri: string; name?: string; mimeType?: string; state?: string; error?: { message?: string } };
  if (!file.name) return file;
  // Files can remain PROCESSING after the resumable upload. Calling
  // generateContent before ACTIVE intermittently makes every later stage fail.
  for (let attempt = 0; attempt < 20; attempt++) {
    if (String(file.state || "").toUpperCase() === "ACTIVE") return file;
    if (String(file.state || "").toUpperCase() === "FAILED") {
      await removeGeminiFile(file.name, geminiKey);
      const failed = new Error(file.error?.message || "O Gemini não conseguiu preparar o PDF.") as Error & { retryable?: boolean; userMessage?: string };
      failed.retryable = true;
      failed.userMessage = "O Gemini não conseguiu preparar o PDF agora. O arquivo continua salvo e a tentativa não consumiu sua cota.";
      throw failed;
    }
    await wait(1500);
    const statusResponse = await fetch(`https://generativelanguage.googleapis.com/v1beta/${file.name}`, { headers: { "x-goog-api-key": geminiKey } });
    const statusData = await statusResponse.json().catch(() => ({}));
    if (!statusResponse.ok) {
      if (RETRYABLE_STATUS.has(statusResponse.status)) continue;
      await removeGeminiFile(file.name, geminiKey);
      const statusError = new Error(statusData?.error?.message || `Falha ao consultar o PDF no Gemini (${statusResponse.status}).`) as Error & { retryable?: boolean; providerStatus?: number; userMessage?: string };
      statusError.retryable = true;
      statusError.providerStatus = statusResponse.status;
      statusError.userMessage = "O PDF foi enviado, mas a IA não confirmou que ele está pronto. O arquivo continua salvo para tentar novamente.";
      throw statusError;
    }
    Object.assign(file, statusData);
  }
  await removeGeminiFile(file.name, geminiKey);
  const timeout = new Error("Tempo excedido aguardando o Gemini preparar o PDF.") as Error & { retryable?: boolean; userMessage?: string };
  timeout.retryable = true;
  timeout.userMessage = "O Gemini demorou para preparar o PDF. Ele continua salvo e esta tentativa não consumiu a cota; tente novamente em alguns minutos.";
  throw timeout;
}

async function removeGeminiFile(name?: string, geminiKey = GEMINI_KEY) {
  if (!name) return;
  await fetch(`https://generativelanguage.googleapis.com/v1beta/${name}`, {
    method: "DELETE",
    headers: { "x-goog-api-key": geminiKey },
  }).catch(() => undefined);
}

function cleanGeneratedText(value: unknown, max = 4000) {
  // NFC preserva símbolos semanticamente importantes do português, como
  // indicadores ordinais (ª/º). NFKC os convertia indevidamente em a/o.
  return String(value ?? "").normalize("NFC").replace(/\s+/g, " ").trim().slice(0, max);
}

function normalizeLegalNotation(value: unknown, max = 4000) {
  return cleanGeneratedText(value, max)
    .replace(/\b(\d+)\s*a(?=\s+[A-Za-zÀ-ÿ])/g, "$1ª")
    .replace(/\b(\d+)\s*o(?=\s+[A-Za-zÀ-ÿ])/g, "$1º")
    .replace(/\b(?:art(?:igo)?\.?)\s*(\d+)\s*(?:o|º|°)(?=\s|[,.;:()\-–—]|$)/gi, (_match, number) => `Art. ${number}°`)
    .replace(/\b(?:art(?:igo)?\.?)\s*(\d+)(?=\s|[,.;:()\-–—]|$)/gi, (_match, number) => `Art. ${number}°`);
}

function subjectKey(value: unknown) {
  return cleanGeneratedText(value, 200).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").replace(/\b(disciplina|materia|conteudo|modulo|parte)\b/g, " ").replace(/\b(i{1,3}|iv|v|[1-9])\b$/, " ").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

function preferredSubject(value: unknown) {
  const raw = cleanGeneratedText(value || "Conteúdo geral", 200);
  const key = subjectKey(raw);
  const aliases: Array<[RegExp, string]> = [
    [/^(lingua )?portugues(a)?$/, "Língua Portuguesa"],
    [/^(?:nocoes de )?direito constitucional$/, "Direito Constitucional"],
    [/^(?:nocoes de )?direito administrativo$/, "Direito Administrativo"],
    [/^(?:direito )?processual penal militar$|^cppm$/, "Direito Processual Penal Militar"],
    [/^(?:direito )?penal militar$|^cpm$/, "Direito Penal Militar"],
    [/^direito militar$/, "Direito Militar"],
    [/^(?:nocoes de )?direito processual penal$|^processo penal$|^cpp$/, "Direito Processual Penal"],
    [/^(?:nocoes de )?direito penal$|^cp$/, "Direito Penal"],
    [/^(raciocinio logico( matematico)?|matematica e rlm|rlm)$/, "Raciocínio Lógico-Matemático"],
    [/^(informatica|nocao de informatica|nocoes de informatica)$/, "Informática"],
    [/^historia de pernambuco$/, "História de Pernambuco"],
    [/^(direitos humanos|direito humano)$/, "Direitos Humanos"],
  ];
  return aliases.find(([pattern]) => pattern.test(key))?.[1] ?? raw;
}

function resolveSubject(value: unknown, knownSubjects: string[]) {
  const preferred = preferredSubject(value);
  const key = subjectKey(preferred);
  const exact = knownSubjects.find((subject) => subjectKey(preferredSubject(subject)) === key);
  if (exact) return preferredSubject(exact);
  // A ausência no edital não autoriza fundir CPP/CP ou especialidades militares.
  return preferred;
}

function sanitizeQuestions(value: unknown, fallbackTopic: string) {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const valid = [];
  for (const raw of value) {
    const rawStmtStr = String(raw?.statement ?? "").normalize("NFC").replace(/\r\n/g, "\n").trim();
    const hasBaseText = /^Texto-base:/i.test(rawStmtStr) || rawStmtStr.includes("\n\n");
    const statement = hasBaseText
      ? rawStmtStr.split(/\n{2,}/).map((p) => p.replace(/[ \t]+/g, " ").trim()).filter(Boolean).join("\n\n").slice(0, 7000)
      : cleanGeneratedText(raw?.statement, 2400);
    let options = Array.isArray(raw?.options) ? raw.options.map((option: unknown) => cleanGeneratedText(option, 600)) : [];
    const rawIdx = raw?.correct_index;
    const letterIdx = typeof rawIdx === "string" ? ({ A: 0, B: 1, C: 2, D: 3, E: 4 } as Record<string, number>)[rawIdx.trim().toUpperCase()] : undefined;
    const numIdx = Number(rawIdx);
    const hasIdx = (typeof rawIdx === "number" || typeof rawIdx === "string") && String(rawIdx).trim() !== "";
    let correctIndex = letterIdx !== undefined ? letterIdx : (hasIdx && Number.isInteger(numIdx) ? numIdx : -1);
    // Gabarito ausente, inválido ou fora das alternativas: descarta a questão em vez de assumir a letra A.
    if (correctIndex < 0 || correctIndex >= options.length) continue;
    if (options.length > 5 || options.some((option: string) => !option)) continue;
    const normalizedOptions = options.map((option: string) => option.toLocaleLowerCase("pt-BR"));
    const explanation = cleanGeneratedText(raw?.explanation || "Confira a justificativa no resumo deste tópico.", 3000);
    const difficulty = ["facil", "medio", "dificil"].includes(raw?.difficulty) ? raw.difficulty : "medio";
    const key = JSON.stringify([statement.toLocaleLowerCase("pt-BR"), normalizedOptions]);
    // Descarta questões sobre capas, nomes de professores, agradecimentos, estrutura de páginas ou marcas d'água
    const noiseCheck = `${statement} ${options.join(" ")} ${explanation}`.toLocaleLowerCase("pt-BR");
    if (/@prof|gratid[aã]o|pouca densidade conceitual|nome do professor|marca d['’]água|aparenta ser uma capa|bloco textual|nestas p[aá]ginas espec[ií]ficas|quais p[aá]ginas comp[oõ]em|com base exclusivamente nas p[aá]ginas|documento fornecido|material fornecido|o que se observa no conte[uú]do textual|dados de identifica[cç][aã]o pessoal|banca\s*:|\bprova\s*:|[óo]rg[aã]o\s*:/i.test(noiseCheck)) continue;
    if (statement.length < 10 || options.length < 2 || options.length > 5 || options.some((option: string) => option.length < 1)) continue;
    if (new Set(normalizedOptions).size !== options.length || !Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) continue;
    if (explanation.length < 8 || seen.has(key)) continue;
    seen.add(key);
    // A saída do modelo é uma proposta. A estrutura validada não certifica o gabarito.
    valid.push({ statement, options, correct_index: -1, suggested_correct_index: correctIndex,
      key_source: "ia_sugerido", answer_key_validation: "pendente", answer_unknown: true,
      explanation, difficulty, topic: cleanGeneratedText(raw?.topic || fallbackTopic, 300),
      origin: "autoral", source_label: "Questão autoral gerada por IA — aguarda validação" });
  }
  // Não descartar silenciosamente o sexto item nem mudar a ordem enviada.
  return valid;
}

function sanitizeStrings(value: unknown, maxItems: number, maxLength: number) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => cleanGeneratedText(item, maxLength)).filter(Boolean))].slice(0, maxItems);
}

function isNonDidacticSummary(title: string, explanation: string, points: string[]): boolean {
  const isMetaDocumentNoise = (text: string): boolean => {
    const s = String(text || "").toLocaleLowerCase("pt-BR").trim();
    if (!s) return true;
    return /\b(bloco textual|este bloco|neste bloco|deste bloco|nestas p[aá]ginas|estas p[aá]ginas|quais p[aá]ginas|p[aá]ginas espec[ií]ficas|p[aá]ginas comp[oõ]em|neste trecho|este trecho|deste trecho|neste slide|este slide|neste pdf|este pdf|neste arquivo|este arquivo|neste documento|este documento|no trecho analisado|no bloco analisado|trecho extra[ií]do|existe conte[uú]do .* nestas|h[aá] conte[uú]do .* nestas|qual o objetivo deste slide|qual o objetivo deste bloco|o que [eé] abordado neste bloco|sem detalhamento te[oó]rico nestas)\b/i.test(s);
  };
  const t = title.toLocaleLowerCase("pt-BR").trim();
  if (/^(?:gratid[aã]o!?|obrigado!?|muito obrigado!?|agradecimento|capa|encerramento|final da aula|prof[.\s]|redes sociais|abertura|apresenta[çc][aã]o|sum[aá]rio|bloco \d+|p[aá]ginas? \d+)/i.test(t)) {
    return true;
  }
  const full = `${title} ${explanation} ${points.join(" ")}`.toLocaleLowerCase("pt-BR");
  if (/(?:pouca densidade conceitual|sem aprofundamento|mensagem de agradecimento|agradece(?:ndo)? aos alunos|encerramento da aula|indica(?:ndo)? a autoria|n[aã]o h[aá] conte[uú]do did[aá]tico|n[aã]o apresenta conte[uú]do te[oó]rico)/i.test(full)) {
    return true;
  }
  if (isMetaDocumentNoise(title) || isMetaDocumentNoise(explanation)) {
    return true;
  }
  return false;
}

function isMetaDocumentNoise(text: string): boolean {
  const s = String(text || "").toLocaleLowerCase("pt-BR").trim();
  if (!s) return true;
  return /\b(bloco textual|este bloco|neste bloco|deste bloco|nestas p[aá]ginas|estas p[aá]ginas|quais p[aá]ginas|p[aá]ginas espec[ií]ficas|p[aá]ginas comp[oõ]em|neste trecho|este trecho|deste trecho|neste slide|este slide|neste pdf|este pdf|neste arquivo|este arquivo|neste documento|este documento|no trecho analisado|no bloco analisado|trecho extra[ií]do|existe conte[uú]do .* nestas|h[aá] conte[uú]do .* nestas|qual o objetivo deste slide|qual o objetivo deste bloco|o que [eé] abordado neste bloco|sem detalhamento te[oó]rico nestas)\b/i.test(s);
}

function isValidFlashcardContent(question: string, answer: string): boolean {
  const q = String(question || "").trim();
  const a = String(answer || "").trim();
  if (q.length < 10 || a.length < 5) return false;
  // Bloqueia meta-perguntas sobre páginas, blocos, slides, arquivos ou se "existe conteúdo"
  if (isMetaDocumentNoise(q) || isMetaDocumentNoise(a)) return false;
  if (/^(?:existe|h[aá])\s+(?:conte[uú]do|explica[cç][aã]o|detalhamento|informa[cç][aã]o|men[cç][aã]o|regra|assunto|t[oó]pico)\b/i.test(q)) {
    return false;
  }
  if (/^(?:p[aá]ginas?\s*\d+|as p[aá]ginas\s*\d+|n[aã]o[,.;\s]|sim[,.;\s]\s*(?:apenas|somente)|este bloco|neste trecho)/i.test(a)) {
    return false;
  }
  if (/\b(?:composto pelas p[aá]ginas|p[aá]ginas \d+\s*(?:a|at[eé]|e|–|-)\s*\d+|n[aã]o h[aá] conte[uú]do|n[aã]o apresenta conte[uú]do|apenas o t[ií]tulo|somente exerc[ií]cios|quem [eé] o professor|quem [eé] o autor|qual o nome da apostila)\b/i.test(`${q} ${a}`)) {
    return false;
  }
  // Nunca permitir flashcards que dependam de leitura de texto externo (interpretação de texto)
  if (/\b(segundo o texto|de acordo com o texto|conforme o texto|no texto acima|no texto lido|leia o texto|leia o trecho|leia a tirinha|leia o poema|leia a charge|leia o fragmento|no trecho acima|no excerto|no fragmento|no \d+[º°ª]?\s*par[aá]grafo|primeiro par[aá]grafo|segundo par[aá]grafo|terceiro par[aá]grafo|[uú]ltimo par[aá]grafo|na linha \d+|nas linhas \d+|no verso \d+|nos versos \d+|o autor do texto|o narrador do texto|infere-se do texto|depreende-se do texto|conclui-se do texto|a leitura do texto|ao longo do texto|no contexto do texto|passagem do texto|trecho do texto)\b/i.test(q)) {
    return false;
  }
  // Nunca permitir enunciados de questões de múltipla escolha virarem flashcards
  if (/\b(assinale a alternativa|marque a alternativa|assinale a op[cç][aã]o|marque a op[cç][aã]o|julgue os itens|analise as assertivas|analise as afirmativas|analise os itens|sobre as assertivas|qual das alternativas|dentre as alternativas|a alternativa correta)\b/i.test(q)) {
    return false;
  }
  if (/(?:^|\s)(?:[A-D]\)|\([A-D]\))\s+\S+[\s\S]+(?:[B-E]\)|\([B-E]\))\s+\S+/i.test(q)) {
    return false;
  }
  return true;
}

function fixCanonicalMnemonicsInText(text: string, title = ""): string {
  if (!text) return "";
  let out = text.replace(/\bSOCID(?:DAPRF|IVAP|IVA|DAPR|APRF|[A-Z]{2,8})\b/gi, "SO-CI-DI-VA-PLU")
    .replace(/\bCONGARPRO\b/gi, "CON-GAR-ERR-PRO")
    .replace(/\bLIMPPE\b/gi, "LIMPE")
    .replace(/\bCOFIFOMOOB\b/gi, "CO-FI-FO-MO-OB");
  if (/art\.?\s*1\b|fundamentos da rep[uú]blica/i.test(title + " " + out)) {
    out = out.replace(/(\bpela\s+sigla|\bmnem[oô]nico|\bsigla)\s+([A-Z]{6,15})(?=[,\s.);:!])/gi, "$1 SO-CI-DI-VA-PLU");
  }
  return out;
}

function sanitizeMnemonic(value: unknown, title = ""): string {
  const m = normalizeLegalNotation(value, 600).trim();
  if (!m || m.length < 4 || m.length > 320) return "";
  if (/^(?:n[aã]o h[aá]|nenhum|sem mnem[oô]nico|n\/a|n[aã]o consta|n[aã]o informado|n[aã]o se aplica|inexistente|null|undefined|-|\.)$/i.test(m)) {
    return "";
  }
  if (/\b(?:n[aã]o h[aá] mnem[oô]nico|sem mnem[oô]nico espec[ií]fico|n[aã]o foi apresentado mnem[oô]nico|o material n[aã]o traz mnem[oô]nico)\b/i.test(m)) {
    return "";
  }
  return fixCanonicalMnemonicsInText(m, title);
}

function sanitizeSummary(value: any, knownSubjects: string[], documentType = "material") {
  const title = normalizeLegalNotation(value?.title || "Resumo", 300);
  const rawPoints = Array.isArray(value?.points) ? value.points.map((p: unknown) => String(p || "")).filter((p) => !isMetaDocumentNoise(p)) : [];
  if (isNonDidacticSummary(title, String(value?.explanation || ""), rawPoints)) {
    return { title: "", explanation: "" };
  }
  const allowFlashcards = ["material", "anotacao", "lei"].includes(String(documentType || "material").toLowerCase());
  const flashcards = allowFlashcards && Array.isArray(value?.flashcards) ? value.flashcards.map((card: any) => ({
    question: cleanGeneratedText(card?.question, 1000),
    answer: cleanGeneratedText(card?.answer, 2400),
  })).filter((card: { question: string; answer: string }) => isValidFlashcardContent(card.question, card.answer)).slice(0, 10) : [];
  return {
    ...value,
    subject: resolveSubject(value?.subject || "Conteúdo", knownSubjects),
    title,
    page_start: Math.max(0, Math.floor(Number(value?.page_start) || 0)),
    page_end: Math.max(0, Math.floor(Number(value?.page_end) || 0)),
    explanation: fixCanonicalMnemonicsInText(normalizeLegalNotation(value?.explanation || (rawPoints.length ? rawPoints.join(". ") : ""), 18000), title),
    points: [...new Set(rawPoints.map((item: unknown) => normalizeLegalNotation(item, 1200)).filter(Boolean))].slice(0, 15),
    example: normalizeLegalNotation(value?.example, 6000),
    bizu: normalizeLegalNotation(value?.bizu, 3000),
    mnemonic: sanitizeMnemonic(value?.mnemonic, title),
    trap: normalizeLegalNotation(value?.trap, 3000),
    flashcards,
    questions: sanitizeQuestions(value?.questions, title),
  };
}

function coverageReport(value: any, summaries: any[]) {
  const detected = sanitizeStrings(value?.sections_detected, 120, 500);
  const covered = sanitizeStrings(value?.sections_covered, 120, 500);
  const omissions = sanitizeStrings(value?.omissions, 50, 1000);
  const confidence = Math.max(0, Math.min(1, Number(value?.coverage_confidence) || 0));
  const coveredKeys = covered.map(subjectKey);
  const matched = detected.filter((section) => { const key = subjectKey(section); return coveredKeys.some((coveredKey) => coveredKey === key || (key.length >= 8 && (coveredKey.includes(key) || key.includes(coveredKey)))); }).length;
  const percent = detected.length ? Math.round((matched / detected.length) * 100) : Math.round(confidence * 100);
  const shallow = summaries.filter((summary) => !summary.is_question_pack && (summary.explanation.length < 220 || summary.points.length < 3)).length;
  const warnings = [];
  if (percent < 80) warnings.push(`Cobertura declarada de ${percent}% das seções detectadas.`);
  if (confidence < 0.7) warnings.push("A IA informou baixa confiança na leitura integral do PDF.");
  if (omissions.length) warnings.push(`${omissions.length} seção(ões) não puderam ser cobertas.`);
  if (shallow) warnings.push(`${shallow} resumo(s) ficaram abaixo do nível mínimo de detalhamento.`);
  return {
    estimated_pages: Math.max(0, Math.floor(Number(value?.estimated_pages) || 0)),
    sections_detected: detected,
    sections_covered: covered,
    omissions,
    confidence,
    percent,
    summary_count: summaries.length,
    shallow_summaries: shallow,
    warnings,
    needs_review: warnings.length > 0,
  };
}

Deno.serve(async (request) => {
  const cors = corsHeaders(request);
  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: cors });
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return response({ error: "Método não permitido." }, 405);
  if (!SUPABASE_URL || !SERVICE_KEY) {
    console.error("material-gemini configuration missing", { supabase: Boolean(SUPABASE_URL), serviceRole: Boolean(SERVICE_KEY), gemini: Boolean(GEMINI_KEY), deepseek: Boolean(DEEPSEEK_KEY), groq: Boolean(GROQ_KEY) });
    return response({ error: "A função de materiais não está configurada. Confira SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY.", code: "MISSING_CONFIGURATION" }, 503);
  }
  const auth = request.headers.get("authorization") ?? "";
  const authResponse = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { Authorization: auth, apikey: PUBLIC_KEY } });
  const user = authResponse.ok ? await authResponse.json() : null;
  if (!user?.id) return response({ error: "Sessão inválida. Entre novamente." }, 401);
  const personalGeminiKey = await userGeminiKey(user.id);
  const activeGeminiKey = personalGeminiKey || GEMINI_KEY;
  const input = await request.json().catch(() => null);
  const path = String(input?.storage_path ?? ""), campaignId = String(input?.campaign_id ?? ""), documentId = String(input?.document_id ?? ""), title = String(input?.title ?? "PDF enviado");
  if (!path || !campaignId || !documentId) return response({ error: "Dados do documento incompletos." }, 400);
  if (!path.startsWith(`${user.id}/`)) return response({ error: "Documento de outra conta." }, 403);
  let usage: { allowed?: boolean; event_id?: number; reason?: string; limit?: number } | null = null;
  try {
    const campaignResponse = await fetch(`${SUPABASE_URL}/rest/v1/study_campaigns?id=eq.${encodeURIComponent(campaignId)}&user_id=eq.${encodeURIComponent(user.id)}&select=id,name,organization&limit=1`, { headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } });
    const campaigns = campaignResponse.ok ? await campaignResponse.json() : [];
    if (!Array.isArray(campaigns) || !campaigns[0]?.id) return response({ error: "Este portal não pertence à conta conectada." }, 403);
    const documentResponse = await fetch(`${SUPABASE_URL}/rest/v1/study_documents?id=eq.${encodeURIComponent(documentId)}&campaign_id=eq.${encodeURIComponent(campaignId)}&user_id=eq.${encodeURIComponent(user.id)}&storage_path=eq.${encodeURIComponent(path)}&select=id,document_type,title,source_name,metadata&limit=1`, { headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } });
    const documents = documentResponse.ok ? await documentResponse.json() : [];
    if (!Array.isArray(documents) || !documents[0]?.id) return response({ error: "O documento não pertence a este portal." }, 403);
    const documentType = String(documents[0].document_type || "material").toLowerCase();
    // Nunca reescrever uma prova com um gerador: preserve enunciado, numeração e opções do PDF.
    const examNamed = /\b(?:prova|simulado|caderno\s+de\s+quest[õo]es|banco\s+de\s+quest[õo]es|quest[õo]es\s+comentadas|\d+\s*quest[õo]es)\b/i.test(`${String(documents[0].title || title)} ${String(documents[0].source_name || "")}`);
    if (["prova", "simulado"].includes(documentType) || examNamed) return response({
      error: "Provas e simulados devem ser extraídos do PDF e conferidos na Central de revisão. A geração por IA não substitui as questões originais.",
      code: "EXAM_DETERMINISTIC_REVIEW_REQUIRED", retryable: false, preserved: true
    }, 409);
    if (["edital", "edital_concurso"].includes(documentType)) return response({ error: "Use a análise de edital para este documento.", code: "INVALID_MATERIAL_DOCUMENT_TYPE" }, 400);
    // A primeira análise é a única gravação deste endpoint. Reanálises passam por revisão explícita.
    const currentContentResponse = await fetch(`${SUPABASE_URL}/rest/v1/generated_study_content?source_document_id=eq.${encodeURIComponent(documentId)}&campaign_id=eq.${encodeURIComponent(campaignId)}&user_id=eq.${encodeURIComponent(user.id)}&select=id&limit=1`, { headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } });
    if (!currentContentResponse.ok) return response({ error: "Não foi possível conferir se já existe conteúdo. Nada foi substituído.", code: "CONTENT_CHECK_FAILED", preserved: true }, 503);
    const currentContent = await currentContentResponse.json().catch(() => null);
    if (!Array.isArray(currentContent)) return response({ error: "A conferência de conteúdo não retornou uma resposta válida.", code: "CONTENT_CHECK_FAILED", preserved: true }, 503);
    if (currentContent.length) return response({ error: "Este documento já possui conteúdo. Use a Central de revisão para comparar e aplicar uma reanálise preservando suas correções.", code: "DOCUMENT_REVIEW_REQUIRED", retryable: false, preserved: true }, 409);
    if (!activeGeminiKey && !DEEPSEEK_KEY && !GROQ_KEY) return response({ error: "Configure sua chave Gemini em Perfil → Configurações de IA." }, 503);
    const topicsResponse = await fetch(`${SUPABASE_URL}/rest/v1/campaign_topics?campaign_id=eq.${encodeURIComponent(campaignId)}&user_id=eq.${encodeURIComponent(user.id)}&select=subject,topic&order=edital_order.asc&limit=500`, { headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } });
    const editalTopics = topicsResponse.ok ? await topicsResponse.json() : [];
    const knownResponse = await fetch(`${SUPABASE_URL}/rest/v1/study_documents?campaign_id=eq.${encodeURIComponent(campaignId)}&user_id=eq.${encodeURIComponent(user.id)}&processing_status=eq.ready&detected_subject=not.is.null&select=detected_subject&limit=500`, { headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } });
    const knownDocuments = knownResponse.ok ? await knownResponse.json() : [];
    const knownSubjects = [...new Set([
      ...(Array.isArray(editalTopics) ? editalTopics.map((item: { subject?: string }) => cleanGeneratedText(item.subject, 200)) : []),
      ...(Array.isArray(knownDocuments) ? knownDocuments.map((item: { detected_subject?: string }) => cleanGeneratedText(item.detected_subject, 200)) : []),
    ].filter(Boolean).map(preferredSubject))];
    const campaignContext = [`Concurso: ${campaigns[0].name}`, campaigns[0].organization ? `Órgão: ${campaigns[0].organization}` : "", Array.isArray(editalTopics) && editalTopics.length ? `Conteúdo do edital: ${editalTopics.map((item: { subject?: string; topic?: string }) => `${item.subject}: ${item.topic}`).join("; ")}` : ""].filter(Boolean).join("\n").slice(0, 16000);
    const operation = "material";
    await fetch(`${SUPABASE_URL}/rest/v1/processing_jobs?on_conflict=document_id,job_type`, { method: "POST", headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ user_id: user.id, campaign_id: campaignId, document_id: documentId, job_type: operation, status: "processing", attempts: 1, locked_at: new Date().toISOString(), locked_by: "material-gemini" }) });
    const preExtractedPages = await loadBrowserExtractedPages(path, input?.extracted_pages);
    let bytes: Uint8Array | null = null;
    let byteLength = 0;
    let fingerprint = "";
    if (preExtractedPages && preExtractedPages.length) {
      const textBytes = new TextEncoder().encode(preExtractedPages.map((p) => `${p.page}:${p.text}`).join("\n"));
      byteLength = textBytes.byteLength;
      fingerprint = await sha256(textBytes);
    } else {
      const file = await fetch(`${SUPABASE_URL}/storage/v1/object/study-documents/${path}`, { headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } });
      if (!file.ok) {
        await setDocumentStatus(documentId, user.id, "error");
        await updateJob(documentId, { status: "failed", last_error: `STORAGE_${file.status}` });
        return response({ error: `Não foi possível abrir o PDF salvo (${file.status}). Confirme se a função e o arquivo pertencem ao mesmo projeto Supabase.`, code: "STORAGE_READ_FAILED" }, 502);
      }
      bytes = new Uint8Array(await file.arrayBuffer());
      byteLength = bytes.byteLength;
      if (bytes.byteLength > 50 * 1024 * 1024) {
        await setDocumentStatus(documentId, user.id, "error");
        await updateJob(documentId, { status: "failed", last_error: "FILE_TOO_LARGE" });
        return response({ error: "O PDF deve ter no máximo 50 MB para geração automática.", code: "FILE_TOO_LARGE" }, 413);
      }
      fingerprint = await sha256(bytes);
    }
    // Cache entre documentos desativado: conteúdo e revisões pertencem ao documento original.
    // O catálogo compartilhado continua sendo servido pela projeção autenticada existente,
    // não por leituras administrativas globais ou publicação automática no shared_question_bank.
    usage = await reserveUsage(user.id, campaignId, operation, personalGeminiKey ? 30 : 12);
    if (!usage.allowed) {
      await updateJob(documentId, { status: usage.reason === "BUSY" ? "queued" : "retry", available_at: new Date(Date.now() + 15 * 60000).toISOString(), last_error: usage.reason });
      await setDocumentStatus(documentId, user.id, "pending");
      if (usage.reason === "DAILY_LIMIT") return response({ error: `Você atingiu o limite diário de ${usage.limit || 10} análises de arquivo concluídas. O arquivo está salvo e poderá ser processado após a renovação da cota.`, retryable: true, code: "DAILY_LIMIT" }, 429);
      if (usage.reason === "BUSY") return response({ error: "Já existe uma análise em andamento. Este PDF entrou na fila e será o próximo.", retryable: true, queued: true, code: "BUSY" }, 409);
      if (usage.reason === "USAGE_GUARD_MISSING") return response({ error: "A tabela de controle de IA não existe neste projeto Supabase. Execute a migração 20261003_v60_fair_ai_quota.sql no projeto correto.", retryable: true, code: usage.reason }, 503);
      return response({ error: "A proteção de consumo está temporariamente indisponível. Confira os logs da função material-gemini.", retryable: true, code: usage.reason }, 503);
    }
    let generated: any;
    let inventory: any = documents[0]?.metadata?.analysis_plan;
    if (!Array.isArray(inventory?.sections)) inventory = { estimated_pages: 0, sections: [], warnings: [], model: "local-text-extraction" };
    await fetch(`${SUPABASE_URL}/rest/v1/study_documents?id=eq.${documentId}&user_id=eq.${user.id}`, { method: "PATCH", headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ metadata: { ...(documents[0]?.metadata || {}), analysis_plan: inventory, analysis_progress: { stage: "extracting_text", percent: 15, completed_sections: 0, total_sections: 0, updated_at: new Date().toISOString() } } }) });
    const browserPages = preExtractedPages;
    if (browserPages) {
      const pages = browserPages;
      inventory = {
        estimated_pages: pages.length,
        sections: pages.flatMap((page) => pageHeadings(page.text).map((name) => ({ name, start_page: page.page, end_page: page.page }))).slice(0, 100),
        warnings: [],
        model: "unpdf-local",
      };
      generated = await generateStudyPackageFromText(pages, title, campaignContext, documentType, async (completed, total, providers) => {
        const percent = 20 + Math.round((completed / total) * 55);
        await fetch(`${SUPABASE_URL}/rest/v1/study_documents?id=eq.${documentId}&user_id=eq.${user.id}`, { method: "PATCH", headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ metadata: { ...(documents[0]?.metadata || {}), analysis_plan: inventory, analysis_progress: { stage: "generation", percent, completed_sections: completed, total_sections: total, providers: [...new Set(providers)], updated_at: new Date().toISOString() } } }) });
      }, activeGeminiKey);
    } else {
      if (!activeGeminiKey) {
        const noOcr = new Error("OCR_PROVIDER_NOT_CONFIGURED") as Error & { retryable?: boolean; providerStatus?: number; userMessage?: string };
        noOcr.retryable = true;
        noOcr.providerStatus = 503;
        noOcr.userMessage = "O navegador não encontrou texto selecionável neste PDF e o Gemini Visual não está configurado. Aplique OCR ao PDF e tente novamente.";
        throw noOcr;
      }
      console.warn("Browser PDF text unavailable; using Gemini native document vision");
      const geminiFile = await uploadPdfToGemini(bytes!, title, activeGeminiKey);
      try {
        inventory = { estimated_pages: 0, sections: [], warnings: ["PDF digitalizado: leitura visual realizada pelo Gemini."], model: "gemini-native-vision" };
        try {
          generated = await generateStudyPackageStable(geminiFile, title, campaignContext, documentType, bytes && bytes.byteLength <= 14 * 1024 * 1024 ? bytes : undefined, activeGeminiKey);
          generated.provider = "gemini-vision";
          generated.key_source = personalGeminiKey ? "personal" : "shared";
        } catch (visionError) {
          const status = Number((visionError as { providerStatus?: number })?.providerStatus || 0);
          const wrapped = new Error(String((visionError as Error)?.message || visionError)) as Error & { retryable?: boolean; providerStatus?: number; userMessage?: string; code?: string };
          wrapped.retryable = true;
          wrapped.providerStatus = status || 503;
          wrapped.code = "OCR_PROVIDER_UNAVAILABLE";
          wrapped.userMessage = status === 429
            ? "Este PDF é digitalizado e precisa da leitura visual do Gemini, mas a cota visual foi atingida. DeepSeek e Groq só podem assumir depois que existir texto extraído. O arquivo continua salvo: tente mais tarde ou aplique OCR ao PDF e processe novamente."
            : "Este PDF é digitalizado e precisa da leitura visual do Gemini, que está temporariamente sobrecarregado. DeepSeek e Groq só podem assumir depois que existir texto extraído. O arquivo continua salvo: tente mais tarde ou aplique OCR ao PDF e processe novamente.";
          throw wrapped;
        }
      } finally {
        await removeGeminiFile(geminiFile.name, activeGeminiKey);
      }
    }
    const parsed: any = generated.parsed;
    const generatedSummaries = Array.isArray(parsed.summaries) ? parsed.summaries : [];
    await fetch(`${SUPABASE_URL}/rest/v1/study_documents?id=eq.${documentId}&user_id=eq.${user.id}`, { method: "PATCH", headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ metadata: { ...(documents[0]?.metadata || {}), analysis_plan: inventory, analysis_progress: { stage: "review", percent: 75, completed_sections: parsed?.coverage?.sections_covered?.length || 0, total_sections: inventory?.sections?.length || 0, updated_at: new Date().toISOString() } } }) });
    // A própria geração já exige questões revisadas e a sanitização abaixo faz a
    // validação determinística. Evitar uma terceira chamada grande reduz timeout,
    // consumo de cota e falhas depois de o PDF já ter sido lido com sucesso.
    const rawSummaries = generatedSummaries;
    const summaries = rawSummaries.map((content: Record<string, unknown>) => sanitizeSummary(content, knownSubjects, documentType)).filter((content: { title?: string; explanation?: string }) => Boolean(content.title && content.explanation));
    if (!summaries.length) { await setDocumentStatus(documentId, user.id, "error"); await finishUsage(usage.event_id,"error",undefined,undefined,"INSUFFICIENT_CONTENT");await updateJob(documentId,{status:"failed",last_error:"INSUFFICIENT_CONTENT"});return response({ error: "Não encontrei conteúdo de estudo suficiente no PDF." }, 422); }
    const coverage = coverageReport(parsed?.coverage, summaries);
    const hasDeclaredCoverage = Array.isArray(parsed?.coverage?.sections_detected) && parsed.coverage.sections_detected.length > 0;
    const grosslyIncomplete = hasDeclaredCoverage && ((coverage.sections_detected.length >= 4 && coverage.percent < 25) || coverage.confidence < 0.25);
    if (grosslyIncomplete) {
      coverage.needs_review = true;
      if (!coverage.warnings.some((w: string) => /cobertura/i.test(w))) {
        coverage.warnings.unshift("Algumas seções do PDF podem precisar de revisão complementar.");
      }
    }
    const isExam = ["prova", "simulado"].includes(documentType);
    const rows = summaries.map((content: Record<string, unknown>) => ({
      campaign_id: campaignId,
      user_id: user.id,
      source_document_id: documentId,
      content_type: isExam ? "question_pack" : "summary",
      title: String(content.title ?? (isExam ? `Caderno de Questões — ${title}` : "Resumo")),
      content: { ...content, source: title, is_question_pack: isExam },
      source_refs: [{ document_id: documentId, title }],
      server_verified: true
    }));
    const subjectCounts = summaries.reduce((counts: Record<string, number>, item: Record<string, unknown>) => { const subject = cleanGeneratedText(item.subject || "Conteúdo", 200);counts[subject] = (counts[subject] || 0) + 1;return counts; }, {});
    const detectedSubject = Object.entries(subjectCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || "Conteúdo geral";
    const saved = await fetch(`${SUPABASE_URL}/rest/v1/rpc/create_generated_document_content`, {
      method: "POST", headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ p_document_id: documentId, p_campaign_id: campaignId, p_owner_id: user.id,
        p_rows: rows, p_detected_subject: detectedSubject,
        p_document_metadata: { primary_subject: detectedSubject, subjects: Object.keys(subjectCounts), analyzed_at: new Date().toISOString(), analysis_plan: inventory, analysis_progress: { stage: "completed", percent: 100, completed_sections: coverage.sections_covered.length, total_sections: coverage.sections_detected.length, updated_at: new Date().toISOString() }, coverage } })
    });
    const savedResult = await saved.json().catch(() => null);
    if (!saved.ok || !savedResult || savedResult.saved !== rows.length || savedResult.status !== "ready") {
      const conflict = String(savedResult?.message || savedResult?.error || "").includes("DOCUMENT_REVIEW_REQUIRED");
      const missing = ["PGRST202", "42883"].includes(String(savedResult?.code || "")) || saved.status === 404;
      await finishUsage(usage.event_id, "error", undefined, undefined, conflict ? "DOCUMENT_REVIEW_REQUIRED" : "CONTENT_SAVE_FAILED");
      await updateJob(documentId, { status: "failed", last_error: conflict ? "DOCUMENT_REVIEW_REQUIRED" : missing ? "MIGRATION_V110_REQUIRED" : "CONTENT_SAVE_FAILED" });
      return response({ error: conflict ? "Outra análise já foi salva para este PDF. O conteúdo existente foi preservado; use a Central de revisão."
        : missing ? "A gravação segura de materiais exige a migração v110. Nenhum conteúdo anterior foi apagado."
        : "Não foi possível confirmar a gravação atômica do material. O conteúdo anterior foi preservado.",
        code: conflict ? "DOCUMENT_REVIEW_REQUIRED" : missing ? "MIGRATION_V110_REQUIRED" : "CONTENT_SAVE_FAILED", preserved: true, retryable: false }, conflict ? 409 : 503);
    }
    await fetch(`${SUPABASE_URL}/rest/v1/document_fingerprints`, { method: "POST", headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates" }, body: JSON.stringify({ user_id: user.id, document_id: documentId, sha256: fingerprint, byte_size: byteLength }) }).catch(() => undefined);
    await finishUsage(usage.event_id, "success", generated.provider, generated.model);
    await updateJob(documentId, { status: "completed", last_error: null });
    return response({ summaries: summaries.length, flashcards: summaries.reduce((n: number, x: { flashcards?: unknown[] }) => n + (x.flashcards?.length ?? 0), 0), questions: summaries.reduce((n: number, x: { questions?: unknown[] }) => n + (x.questions?.length ?? 0), 0), coverage, provider: generated.provider, model: generated.model, key_source: personalGeminiKey ? "personal" : "shared", chunks: generated.chunks || 1 });
  } catch (error) {
    console.error("material-gemini", error);
    await finishUsage(usage?.event_id, "error", undefined, undefined, (error as { retryable?: boolean })?.retryable ? "PROVIDER_UNAVAILABLE" : "PROCESSING_FAILED");
    await updateJob(documentId, { status: (error as { retryable?: boolean })?.retryable ? "retry" : "failed", available_at: new Date(Date.now() + 15 * 60000).toISOString(), last_error: String((error as Error)?.message ?? error).slice(0, 1000) });
    if ((error as { retryable?: boolean })?.retryable) {
      await fetch(`${SUPABASE_URL}/rest/v1/study_documents?id=eq.${documentId}&user_id=eq.${user.id}`, { method: "PATCH", headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ processing_status: "pending" }) });
      const providerStatus = Number((error as { providerStatus?: number })?.providerStatus || 0);
      return response({ error: (error as { userMessage?: string })?.userMessage || "As IAs estão com alta demanda agora. O PDF foi salvo, não consumiu a cota diária e continua aguardando análise.", retryable: true, code: providerStatus === 429 ? "PROVIDER_RATE_LIMIT" : "PROVIDER_UNAVAILABLE", attempts: (error as { attempts?: ProviderAttempt[] })?.attempts || [] }, providerStatus === 429 ? 429 : 503);
    }
    await setDocumentStatus(documentId, user.id, "error");
    const providerStatus = Number((error as { providerStatus?: number })?.providerStatus || 0);
    return response({ error: (error as { userMessage?: string })?.userMessage || `Falha ao gerar o conteúdo do PDF${providerStatus ? ` (provedor ${providerStatus})` : ""}. Consulte os logs de material-gemini para ver o detalhe.`, code: "PROCESSING_FAILED" }, 500);
  }
});
