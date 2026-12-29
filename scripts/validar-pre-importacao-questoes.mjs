// Validação automática de pré-importação para public.exam_questions.
// Uso CLI: node scripts/validar-pre-importacao-questoes.mjs <arquivo.json>
import fs from 'node:fs';
import path from 'node:path';

export const LIMITE_TAMANHO_TEXTO = 4000;

const LEAK_PATTERNS = [
  { id: 'bullet_alternativa', re: /[•●▪]\s*ALTERNATIVA\b/i },
  { id: 'alternativa_embutida', re: /\balternativa\s+[B-E]\s*[:)\-–—.]/i },
  { id: 'cabecalho_modulo_copyright', re: /(?:todos\s+os\s+direitos\s+reservados|©|\bcopyright\b|\bm[óo]dulo\s+\d+\s*[-–—:]|@prof[\w.]*|https?:\/\/(?:www\.)?(?:qconcursos|tecconcursos|grancursosonline|estrategiaconcursos))/i },
  { id: 'gabarito_comentado_embutido', re: /\bgabarito\s+comentado\b/i }
];

const TRUNCATED_END_RE = /(?:\.{3}|…|[,;:\-–—]|(?:\b(?:de|da|do|das|dos|em|no|na|para|com|que|e|ou|a|o|as|os)\s*))$/i;

export function validarQuestaoPreImportacao(q) {
  const erros = [];
  const avisos = [];
  const statement = String(q?.statement ?? '').trim();
  const options = Array.isArray(q?.options) ? q.options : [];
  const optionsText = JSON.stringify(options);

  if (statement.length >= LIMITE_TAMANHO_TEXTO) {
    erros.push(`enunciado_muito_longo (${statement.length} >= ${LIMITE_TAMANHO_TEXTO})`);
  }
  if (optionsText.length >= LIMITE_TAMANHO_TEXTO) {
    erros.push(`alternativas_muito_longas (${optionsText.length} >= ${LIMITE_TAMANHO_TEXTO})`);
  }

  if (statement.length < 20) {
    erros.push(`enunciado_curto_ou_truncado (${statement.length} chars)`);
  } else if (TRUNCATED_END_RE.test(statement) && !/[?:.]\s*$/.test(statement)) {
    avisos.push('enunciado_possivelmente_truncado');
  }

  if (options.length < 2 || options.length > 5) {
    erros.push(`quantidade_alternativas_invalida (${options.length})`);
  }

  const combined = [statement, ...options.map((o) => (typeof o === 'string' ? o : JSON.stringify(o)))].join('\n');
  for (const p of LEAK_PATTERNS) {
    if (p.re.test(combined)) {
      erros.push(`vazamento_detectado:${p.id}`);
    }
  }

  // Promoção automática de pending_key para ok quando já verificada e com gabarito
  let qualityStatus = q?.quality_status ?? null;
  const answerUnknown = Boolean(q?.answer_unknown);
  const statusValidacao = String(q?.status_validacao || 'pendente').toLowerCase();
  if (erros.some((e) => e.startsWith('vazamento_detectado') || e.includes('muito_long'))) {
    qualityStatus = 'alternative_leak';
  } else if (qualityStatus === 'pending_key' && statusValidacao === 'verificada' && !answerUnknown) {
    qualityStatus = 'ok';
    avisos.push('promovido_pending_key_para_ok');
  }

  // Nunca usar fallback 0 para correct_index ausente
  const rawIdx = q?.correct_index;
  const hasValidIdx = (typeof rawIdx === 'number' || (typeof rawIdx === 'string' && rawIdx.trim() !== '')) &&
    Number.isInteger(Number(rawIdx)) && Number(rawIdx) >= 0 && Number(rawIdx) < options.length;
  const normalizedCorrectIndex = answerUnknown || !hasValidIdx ? -1 : Number(rawIdx);

  return {
    ok: erros.length === 0,
    erros,
    avisos,
    suggestedQualityStatus: qualityStatus,
    normalizedCorrectIndex
  };
}

// Execução direta via CLI
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error('Uso: node scripts/validar-pre-importacao-questoes.mjs <arquivo.json>');
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.questions) ? raw.questions : []);
  let bloqueadas = 0;
  let promovidas = 0;
  const detalhes = [];

  for (let i = 0; i < list.length; i++) {
    const r = validarQuestaoPreImportacao(list[i]);
    if (!r.ok) {
      bloqueadas++;
      if (detalhes.length < 30) detalhes.push({ index: i, id: list[i]?.id ?? null, erros: r.erros });
    }
    if (r.avisos.includes('promovido_pending_key_para_ok')) promovidas++;
  }

  console.log(JSON.stringify({ total: list.length, ok: list.length - bloqueadas, bloqueadas, promovidas, amostra_erros: detalhes }, null, 2));
  process.exit(bloqueadas > 0 ? 2 : 0);
}
