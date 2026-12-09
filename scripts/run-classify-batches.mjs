#!/usr/bin/env node
/**
 * Executa a Edge Function classify-subjects em lotes automáticos com pausa e retry,
 * sem precisar rodar curl manualmente um por um.
 *
 * Uso no CMD do Windows:
 *   set VALIDATION_ADMIN_TOKEN=SUA_SENHA_DO_SECRET
 *   node scripts/run-classify-batches.mjs --limit=20 --pause=15 --max-batches=30
 *
 * Para parar com segurança a qualquer momento: Ctrl + C (o progresso já fica salvo no banco).
 */

function parseArgs(argv) {
  const opts = {
    url: process.env.SUPABASE_URL || 'https://jybislbbblyjsrcdegjt.supabase.co',
    token: process.env.VALIDATION_ADMIN_TOKEN || '',
    limit: 20,
    pauseSec: 15,
    maxBatches: 30,
  };
  for (const arg of argv) {
    if (arg.startsWith('--limit=')) opts.limit = Math.max(1, Math.min(40, Number(arg.split('=')[1]) || 20));
    else if (arg.startsWith('--pause=')) opts.pauseSec = Math.max(2, Number(arg.split('=')[1]) || 15);
    else if (arg.startsWith('--max-batches=')) opts.maxBatches = Math.max(1, Number(arg.split('=')[1]) || 30);
    else if (arg.startsWith('--url=')) opts.url = arg.split('=')[1];
  }
  return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TRANSIENT = new Set([502, 503, 504, 546]);

async function callBatch(endpoint, token, limit, batchNum) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': token },
      body: JSON.stringify({ limit, dry_run: false }),
    });
    const raw = await res.text().catch(() => '');
    let data = null;
    try { data = JSON.parse(raw); } catch {}
    if (res.ok && data) return { ok: true, status: res.status, data };
    if (TRANSIENT.has(res.status) && attempt < 3) {
      const wait = 15 * attempt;
      console.warn(`[Lote ${batchNum}] HTTP ${res.status} transitório (tentativa ${attempt}/3). Aguardando ${wait}s...`);
      await sleep(wait * 1000);
      continue;
    }
    return { ok: false, status: res.status, data: data || raw };
  }
  return { ok: false, status: 0, data: 'falha_inesperada' };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.token) {
    console.error('Erro: defina VALIDATION_ADMIN_TOKEN no CMD antes de rodar.');
    console.error('Exemplo: set VALIDATION_ADMIN_TOKEN=seu_token');
    process.exit(1);
  }

  const endpoint = `${opts.url.replace(/\/+$/, '')}/functions/v1/classify-subjects`;
  const totals = { batches: 0, processadas: 0, aplicada: 0, proposta: 0, invalida: 0, erro: 0 };

  console.log(`Iniciando classificação em lotes em ${endpoint}`);
  console.log(`Config: limit=${opts.limit}, pause=${opts.pauseSec}s, maxBatches=${opts.maxBatches}`);

  let consecutiveFullErrors = 0;
  for (let b = 1; b <= opts.maxBatches; b++) {
    const res = await callBatch(endpoint, opts.token, opts.limit, b);
    if (!res.ok) {
      console.error(`[Lote ${b}] Erro HTTP ${res.status}:`, res.data);
      break;
    }
    const d = res.data;
    if (!d.processadas) {
      console.log(`[Lote ${b}] Fila concluída! Nenhuma questão pendente restante.`);
      break;
    }

    const r = d.resumo || {};
    totals.batches += 1;
    totals.processadas += Number(d.processadas || 0);
    totals.aplicada += Number(r.aplicada || 0);
    totals.proposta += Number(r.proposta || 0);
    totals.invalida += Number(r.invalida || 0);
    totals.erro += Number(r.erro || 0);

    console.log(`[Lote ${b}/${opts.maxBatches}] batch=${d.batch} | model=${d.model} | proc=${d.processadas} | resumo=${JSON.stringify(r)}`);

    if (Number(r.erro || 0) === Number(d.processadas || 0)) {
      consecutiveFullErrors += 1;
      if (consecutiveFullErrors >= 3) {
        console.log('3 lotes seguidos com 100% de erro (provável cota diária atingida). Parando com segurança.');
        break;
      }
      const wait = Math.max(45, opts.pauseSec * 2);
      console.log(`[Lote ${b}] 100% erro (possível 429). Pausando ${wait}s...`);
      await sleep(wait * 1000);
    } else {
      consecutiveFullErrors = 0;
      if (b < opts.maxBatches) await sleep(opts.pauseSec * 1000);
    }
  }

  console.log('\n=== RESUMO ACUMULADO DA SESSÃO ===');
  console.log(JSON.stringify(totals, null, 2));
}

main().catch((err) => {
  console.error('Erro fatal:', err?.message || err);
  process.exit(1);
});
