/* Jornada do Caçador — r196: Combo Missão Elite & Diagnóstico de Aprovação
 * 8 melhorias integradas com zero dependências externas e renderização leve:
 * 1. Radar de Eliminação (regras reais do edital: zerar matéria, mínimo 30% por bloco, 18/60 geral)
 * 2. Card "Missão de Hoje" na Home (2 blocos prontos de 15 questões + tempo estimado + revisões)
 * 3. Caderno de Erros 2.0 (badge Reincidente 2+x, KPIs e botão Refazer todas as erradas)
 * 4. Feedback de Erro Estruturado (Onde errou + Pegadinha da banca + Ver outras + Aula do Invocador)
 * 5. Botão "Reportar erro" nas questões (alimenta fila de revisão humana / log local)
 * 6. Redação 2.0 (4 critérios 0–40, mínimo 12/40, média histórica e sublinhado inline nos trechos)
 * 7. Simulado 2.0 (Marcar para revisar na folha, Tempo Ativo vs Total, Tempo médio e comparativo)
 * 8. Cronograma Adaptativo + Heatmap semanal (recalcula metas atrasadas até a prova)
 */
(function initMissaoEliteFeatures() {
  'use strict';
  if (typeof window === 'undefined' || window.JCMissaoElite) return;

  const esc = (v) => String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const normKey = (v) => String(v || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  const todayKey = () => {
    try {
      if (typeof window.localDayKey === 'function') return window.localDayKey();
    } catch (_e) {}
    const d = new Date(Date.now() - 3 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 10);
  };

  const scoreDayKey = (rawDate) => {
    if (!rawDate) return '';
    if (typeof rawDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawDate.trim())) return rawDate.trim();
    const dt = rawDate instanceof Date ? rawDate : new Date(rawDate);
    if (!Number.isFinite(dt.getTime())) return '';
    try {
      if (typeof window.localDayKey === 'function') return window.localDayKey(dt);
    } catch (_e) {}
    const fallback = new Date(dt.getTime() - 3 * 60 * 60 * 1000);
    return fallback.toISOString().slice(0, 10);
  };

  const validKeyIndex = (item) => {
    if (!item || item.superseded_at || String(item.quality_status || '').toLowerCase() === 'alternative_leak' || item.answer_unknown || item.annulled || item.anulada) return null;
    const raw = item.correct_index;
    if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) return null;
    if (Array.isArray(item.options) && n >= item.options.length) return null;
    return n;
  };

  const getState = () => (typeof state === 'object' && state ? state : (window.state || {}));
  const getCampaignId = () => getState().activeCampaignId || '';
  const getActiveCampaign = () => {
    try {
      if (typeof activeCampaign === 'function') return activeCampaign();
    } catch (_e) {}
    const st = getState();
    return (st.campaigns || []).find((c) => c.id === st.activeCampaignId) || { id: '', name: '', examDate: '' };
  };

  const getPool = () => {
    try {
      if (typeof questionPool === 'function') return questionPool() || [];
    } catch (_e) {}
    return Array.isArray(window.ALL_QUESTIONS) ? window.ALL_QUESTIONS : [];
  };

  const getCanonSubj = (raw, ctx = '') => {
    try {
      if (typeof canonicalSubjectName === 'function') return canonicalSubjectName(raw, ctx);
    } catch (_e) {}
    return String(raw || 'Geral').trim() || 'Geral';
  };

  // ── 1. RADAR DE ELIMINAÇÃO (REGRAS REAIS DO EDITAL PMPE / AOCP E PORTAIS) ──
  const PMPE_BLOCKS = [
    { id: 'bloco-1', name: 'Bloco I', minPct: 30, targetQ: 20, subjects: ['Língua Portuguesa', 'História de Pernambuco'] },
    { id: 'bloco-2', name: 'Bloco II', minPct: 30, targetQ: 20, subjects: ['Raciocínio Lógico-Matemático', 'Informática'] },
    { id: 'bloco-3', name: 'Bloco III', minPct: 30, targetQ: 20, subjects: ['Direito Constitucional', 'Legislação Extravagante'] },
  ];

  function getEditalBlocks() {
    const camp = getActiveCampaign();
    const cname = normKey(camp?.name || '');
    if (cname && (cname.includes('pmpe') || cname.includes('policia militar de pernambuco'))) {
      return PMPE_BLOCKS;
    }
    const missions = camp?.customCampaign?.missions || getState().customCampaign?.missions || [];
    const subjects = [...new Set(missions.map((m) => getCanonSubj(m?.subject || '')).filter(Boolean))];
    if (subjects.length <= 2) {
      return [{ id: 'bloco-1', name: 'Bloco Único', minPct: 30, targetQ: 60, subjects: subjects.length ? subjects : ['Geral'] }];
    }
    const size = Math.ceil(subjects.length / 3);
    return [0, 1, 2].map((idx) => ({
      id: `bloco-${idx + 1}`,
      name: `Bloco ${['I', 'II', 'III'][idx]}`,
      minPct: 30,
      targetQ: 20,
      subjects: subjects.slice(idx * size, (idx + 1) * size),
    })).filter((b) => b.subjects.length);
  }

  function computeEliminationRadar() {
    const st = getState();
    const campId = getCampaignId();
    const blocks = getEditalBlocks();
    const scores = (st.scores || []).filter((s) => !s.campaignId || s.campaignId === campId);

    const bySubj = new Map();
    for (const s of scores) {
      const name = getCanonSubj(s.subject || '', `${s.topic || ''} ${s.name || ''}`);
      const k = normKey(name);
      if (!k) continue;
      const cur = bySubj.get(k) || { name, total: 0, correct: 0 };
      cur.total += Number(s.total || 0);
      cur.correct += Number(s.correct || 0);
      bySubj.set(k, cur);
    }

    const matchSubjectStats = (label) => {
      const k = normKey(label);
      if (bySubj.has(k)) return bySubj.get(k);
      for (const [mk, val] of bySubj.entries()) {
        if (mk.includes(k) || k.includes(mk) || (k.includes('legislacao') && mk.includes('direitos humanos'))) {
          return val;
        }
      }
      return { name: label, total: 0, correct: 0 };
    };

    const blockResults = blocks.map((b) => {
      let total = 0, correct = 0;
      const subs = b.subjects.map((subj) => {
        const s = matchSubjectStats(subj);
        total += s.total;
        correct += s.correct;
        const pct = s.total ? Math.round((s.correct / s.total) * 100) : null;
        return { subject: subj, total: s.total, correct: s.correct, pct, zeroed: s.total > 0 && s.correct === 0 };
      });
      const pct = total ? Math.round((correct / total) * 100) : null;
      const atRisk = (pct !== null && pct < b.minPct) || subs.some((s) => s.zeroed);
      return { ...b, total, correct, pct, atRisk, subjectsData: subs };
    });

    const totalAnswered = blockResults.reduce((acc, b) => acc + b.total, 0);
    const totalCorrect = blockResults.reduce((acc, b) => acc + b.correct, 0);
    const overallPct = totalAnswered ? Math.round((totalCorrect / totalAnswered) * 100) : null;
    const projected60 = overallPct !== null ? Math.round((overallPct / 100) * 60) : null;

    const zeroedSubjects = blockResults.flatMap((b) => b.subjectsData.filter((s) => s.zeroed));
    const lowBlocks = blockResults.filter((b) => b.pct !== null && b.pct < b.minPct);

    let status = 'sem_dados';
    let headline = 'Resolva questões para ativar o Radar de Eliminação do edital.';
    let criticalSubject = blocks[0]?.subjects[0] || 'Língua Portuguesa';

    if (totalAnswered > 0) {
      const allSubs = blockResults.flatMap((b) => b.subjectsData);
      const weakest = [...allSubs].sort((a, b) => {
        const pa = a.pct === null ? -1 : a.pct;
        const pb = b.pct === null ? -1 : b.pct;
        return pa - pb;
      })[0];
      if (zeroedSubjects.length) criticalSubject = zeroedSubjects[0].subject;
      else if (weakest) criticalSubject = weakest.subject;

      if (zeroedSubjects.length) {
        status = 'eliminado';
        headline = `Risco crítico: você zerou ${zeroedSubjects.map((s) => s.subject).join(', ')} (zerar matéria elimina na banca).`;
      } else if (lowBlocks.length) {
        status = 'risco';
        const b0 = lowBlocks[0];
        headline = `Risco de eliminação no ${b0.name}: ${b0.pct}% de acerto (o edital exige mínimo de ${b0.minPct}%).`;
      } else if (projected60 !== null && projected60 < 18) {
        status = 'risco';
        headline = `Projeção atual em ${projected60}/60 pontos (mínimo geral do edital: 18/60).`;
      } else if (totalAnswered < 10 || blockResults.filter((b) => b.total > 0).length < Math.min(2, blockResults.length)) {
        status = 'sem_dados';
        headline = `Amostra inicial (${totalAnswered} questão${totalAnswered === 1 ? '' : 'ões'}): responda pelo menos 10 questões distribuídas nos blocos para projeção confiável do edital.`;
      } else {
        status = 'seguro';
        headline = `Dentro dos mínimos do edital (${overallPct}% geral · projeção ${projected60}/60). Continue subindo para a nota de corte.`;
      }
    }

    return { blocks: blockResults, totalAnswered, totalCorrect, overallPct, projected60, status, headline, criticalSubject };
  }

  function startQuickSubjectTrain(subjectName, count = 15, onlyErrors = false) {
    try {
      if (typeof window.openView === 'function') window.openView('report');
      setTimeout(() => {
        const subjSel = document.querySelector('#questionSubject');
        if (subjSel && subjectName && subjectName !== 'all') {
          const match = [...subjSel.options].find((o) => normKey(o.value) === normKey(subjectName));
          if (match) {
            subjSel.value = match.value;
            subjSel.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }
        const modeSel = document.querySelector('#questionBattleMode');
        if (modeSel && onlyErrors) {
          modeSel.value = 'errors';
          modeSel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (typeof window.startSubjectTargetedFix === 'function' && subjectName && subjectName !== 'all' && !onlyErrors) {
          window.startSubjectTargetedFix(subjectName, true);
          return;
        }
        const btn = onlyErrors ? document.querySelector('#startErrorReinforcementBtn') : document.querySelector('#startQuestions');
        if (btn && !btn.disabled) btn.click();
      }, 120);
    } catch (_e) {}
  }

  function renderHomeEliminationRadar() {
    const todayView = document.querySelector('#today');
    if (!todayView) return;
    const radar = computeEliminationRadar();
    let card = document.querySelector('#meEliminationRadarHome');
    if (!card) {
      card = document.createElement('section');
      card.id = 'meEliminationRadarHome';
      card.className = 'card meRadarCard';
      const anchor = document.querySelector('#meTodayMissionCard') || document.querySelector('#today .desktopGrid');
      if (anchor) anchor.insertAdjacentElement('afterend', card);
      else todayView.prepend(card);
    }
    const tone = radar.status === 'eliminado' ? 'danger' : radar.status === 'risco' ? 'warn' : radar.status === 'seguro' ? 'ok' : 'neutral';
    card.dataset.tone = tone;
    card.innerHTML = `
      <div class="meRadarHead">
        <div>
          <span class="mePill mePill--${tone}">${radar.status === 'eliminado' ? '🚨 RISCO DE ELIMINAÇÃO' : radar.status === 'risco' ? '⚠️ RADAR DE ELIMINAÇÃO' : radar.status === 'seguro' ? '✓ ACIMA DOS MÍNIMOS' : '📡 RADAR DO EDITAL'}</span>
          <h3 class="meRadarTitle">${esc(radar.headline)}</h3>
        </div>
        <button type="button" class="action small meRadarBtn" data-me-train="${esc(radar.criticalSubject)}">Treinar agora →</button>
      </div>
      <div class="meBlockGrid">
        ${radar.blocks.map((b) => `
          <div class="meBlockItem ${b.atRisk ? 'isRisk' : ''}">
            <div class="meBlockTop">
              <b>${esc(b.name)}</b>
              <span>${b.pct !== null ? `${b.pct}%` : 'Sem dados'} <small>(mín. ${b.minPct}%)</small></span>
            </div>
            <div class="meBlockTrack"><i style="width:${Math.min(100, b.pct || 0)}%"></i><s style="left:${b.minPct}%" title="Mínimo ${b.minPct}%"></s></div>
            <div class="meBlockSubs">${b.subjectsData.map((s) => `<span class="${s.zeroed ? 'isZero' : ''}">${esc(s.subject.split(' ')[0])}: ${s.pct !== null ? `${s.pct}%` : '—'}</span>`).join(' · ')}</div>
          </div>
        `).join('')}
      </div>
    `;
    const btn = card.querySelector('[data-me-train]');
    if (btn) btn.onclick = () => startQuickSubjectTrain(btn.dataset.meTrain, 15, false);
  }

  // ── 2. CARD "MISSÃO DE HOJE" NA HOME ──
  function getTodayMissionBlocks() {
    const st = getState();
    const day = todayKey();
    const campId = getCampaignId();
    const radar = computeEliminationRadar();
    const allSubs = radar.blocks.flatMap((b) => b.subjectsData);
    const ranked = [...allSubs].sort((a, b) => {
      const pa = a.pct === null ? -1 : a.pct;
      const pb = b.pct === null ? -1 : b.pct;
      return pa - pb || a.total - b.total;
    });
    const top2 = ranked.slice(0, 2);
    if (!top2.length) {
      top2.push({ subject: 'Língua Portuguesa', pct: null }, { subject: 'História de Pernambuco', pct: null });
    }
    const todayScores = (st.scores || []).filter((s) => (!s.campaignId || s.campaignId === campId) && scoreDayKey(s.date) === day);
    return top2.map((item, idx) => {
      const done = todayScores
        .filter((s) => normKey(getCanonSubj(s.subject || '')) === normKey(item.subject))
        .reduce((acc, s) => acc + Number(s.total || 0), 0);
      const target = 15;
      return {
        idx,
        subject: item.subject,
        target,
        done: Math.min(target, done),
        completed: done >= target,
        minutes: 35,
      };
    });
  }

  function renderHomeTodayMission() {
    const todayView = document.querySelector('#today');
    if (!todayView) return;
    let card = document.querySelector('#meTodayMissionCard');
    if (!card) {
      card = document.createElement('section');
      card.id = 'meTodayMissionCard';
      card.className = 'card meTodayMission';
      const grid = document.querySelector('#today .desktopGrid');
      if (grid) grid.insertAdjacentElement('beforebegin', card);
      else todayView.prepend(card);
    }
    const blocks = getTodayMissionBlocks();
    const doneBlocks = blocks.filter((b) => b.completed).length;
    const nextBlock = blocks.find((b) => !b.completed) || blocks[0];
    const dueCount = typeof dueReviews === 'function' ? dueReviews().length : 0;
    const errCount = Object.values(getState().errors || {}).filter((e) => !e.campaignId || e.campaignId === getCampaignId()).length;

    card.innerHTML = `
      <div class="meMissionHead">
        <div>
          <span class="meMissionCount">${doneBlocks}/${blocks.length}</span>
          <strong class="meMissionTitle">⚡ Missão de hoje</strong>
          <span class="small muted">Concluir mantém sua ofensiva viva</span>
        </div>
        <button type="button" class="action meMissionCta" data-me-continue="${esc(nextBlock.subject)}">Continuar missão →</button>
      </div>
      <div class="meMissionList">
        ${blocks.map((b) => `
          <button type="button" class="meMissionRow ${b.completed ? 'done' : ''}" data-me-block-subj="${esc(b.subject)}">
            <span class="meMissionCheck">${b.completed ? '✓' : '○'}</span>
            <span class="meMissionBody">
              <b>${b.target} questões de ${esc(b.subject)}</b>
              <small>~${b.minutes} min · foco nos pontos críticos do edital</small>
            </span>
            <span class="meMissionProg">${b.done}/${b.target} ›</span>
          </button>
        `).join('')}
      </div>
      <div class="meMissionFoot">
        <button type="button" class="ghost small" data-me-open="review">🔄 ${dueCount} revisões · ${errCount} erros para refazer ›</button>
        <button type="button" class="ghost small" data-me-open="study">🗂️ Flashcards e resumos ›</button>
      </div>
    `;

    card.querySelector('[data-me-continue]')?.addEventListener('click', (e) => {
      startQuickSubjectTrain(e.currentTarget.dataset.meContinue, 15, false);
    });
    card.querySelectorAll('[data-me-block-subj]').forEach((btn) => {
      btn.onclick = () => startQuickSubjectTrain(btn.dataset.meBlockSubj, 15, false);
    });
    card.querySelectorAll('[data-me-open]').forEach((btn) => {
      btn.onclick = () => window.openView?.(btn.dataset.meOpen);
    });
  }

  // ── 3. CADERNO DE ERROS 2.0 — REINCIDENTE (2+x) + REFAZER TODAS ──
  function enhanceErrorNotebookReincidente() {
    const reviewView = document.querySelector('#review');
    if (!reviewView) return;
    const st = getState();
    const campId = getCampaignId();
    const allErrors = Object.entries(st.errors || {}).filter(([, e]) => !e.campaignId || e.campaignId === campId);
    const reincidentes = allErrors.filter(([, e]) => Number(e?.misses || 1) >= 2);
    const resolvedCount = Number(st.resolvedErrorsCount?.[campId] || 0);

    let bar = document.querySelector('#meErrorNotebookBar');
    if (!bar) {
      bar = document.createElement('section');
      bar.id = 'meErrorNotebookBar';
      bar.className = 'card meErrorBar';
      const head = reviewView.querySelector('.sectionHead');
      if (head) head.insertAdjacentElement('afterend', bar);
      else reviewView.prepend(bar);
    }

    const bySubj = new Map();
    for (const [, e] of allErrors) {
      const s = getCanonSubj(e?.subject || 'Geral');
      const cur = bySubj.get(s) || { total: 0, reinc: 0 };
      cur.total += 1;
      if (Number(e?.misses || 1) >= 2) cur.reinc += 1;
      bySubj.set(s, cur);
    }
    const subjRows = [...bySubj.entries()].sort((a, b) => b[1].reinc - a[1].reinc || b[1].total - a[1].total);

    bar.innerHTML = `
      <div class="meErrHeader">
        <div>
          <div class="eyebrow">CADERNO DE ERROS INTELIGENTE</div>
          <h3 style="margin:2px 0 0">Acertou ao refazer, a questão sai da fila</h3>
        </div>
        <button type="button" class="action small" id="meRedoAllErrorsBtn" ${allErrors.length ? '' : 'disabled'}>🎯 Refazer todas as erradas (${allErrors.length})</button>
      </div>
      <div class="meErrKpis">
        <div class="meErrKpi"><b>${allErrors.length}</b><span>para refazer</span></div>
        <div class="meErrKpi isHot"><b>${reincidentes.length}</b><span>errou 2+ vezes</span></div>
        <div class="meErrKpi isOk"><b>${resolvedCount}</b><span>resolvidas</span></div>
      </div>
      ${subjRows.length ? `
        <div class="meErrSubjList">
          ${subjRows.map(([subj, info]) => `
            <div class="meErrSubjRow">
              <span><b>${esc(subj)}</b> <small class="muted">${info.total} para refazer</small> ${info.reinc ? `<span class="meReincBadge">🔥 ${info.reinc} reincidente${info.reinc > 1 ? 's' : ''}</span>` : ''}</span>
              <button type="button" class="ghost small" data-me-redo-subj="${esc(subj)}">Refazer ›</button>
            </div>
          `).join('')}
        </div>
      ` : '<p class="small muted" style="margin:8px 0 0">Nenhum erro pendente neste portal. Ótimo ritmo!</p>'}
    `;

    bar.querySelector('#meRedoAllErrorsBtn')?.addEventListener('click', () => startQuickSubjectTrain('all', 15, true));
    bar.querySelectorAll('[data-me-redo-subj]').forEach((btn) => {
      btn.onclick = () => startQuickSubjectTrain(btn.dataset.meRedoSubj, 10, true);
    });
  }

  // ── 4. FEEDBACK DE ERRO ESTRUTURADO + 5. BOTÃO REPORTAR ERRO ──
  function getActiveQuestionItem() {
    try {
      if (typeof activeQuestions === 'object' && activeQuestions?.questions) {
        const idx = Number(activeQuestions.index ?? activeQuestions.current ?? 0);
        return activeQuestions.questions[idx] || null;
      }
    } catch (_e) {}
    return null;
  }

  function inferTrapHint(item, chosenIdx) {
    const stmt = String(item?.statement || '');
    if (/\b(exceto|incorret[ao]|errad[ao]|falso|falsa|não\s+é)\b/i.test(stmt)) {
      return 'Comando invertido (EXCETO / INCORRETA) — atenção à negação no enunciado.';
    }
    if (/\b(sempre|nunca|apenas|somente|exclusivamente|jamais)\b/i.test(String(item?.options?.[chosenIdx] || ''))) {
      return 'Termo absoluto/restritivo na alternativa marcada (ex.: "sempre", "apenas", "nunca").';
    }
    if (/\b(art\.|artigo|lei|decreto|súmula|constituição)\b/i.test(stmt)) {
      return 'Troca sutil de letra de lei, prazo, competência ou exceção legal.';
    }
    return 'Distrator clássico da banca — compare a palavra-chave do comando com a alternativa correta.';
  }

  function openReportQuestionDialog(item) {
    let dlg = document.querySelector('#meReportQuestionDialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'meReportQuestionDialog';
      dlg.className = 'meReportDialog';
      dlg.innerHTML = `
        <div class="sectionHead">
          <div>
            <div class="eyebrow">QUALIDADE DO BANCO</div>
            <h3 style="margin:2px 0 0">⚑ Reportar erro nesta questão</h3>
          </div>
          <button type="button" class="ghost small" id="meCloseReportDlg">Fechar</button>
        </div>
        <p class="small muted" id="meReportQuestionPreview" style="margin:8px 0 12px"></p>
        <div class="meReportReasons">
          <label><input type="radio" name="meReportReason" value="enunciado_incompleto" checked> Enunciado incompleto ou texto-base ausente</label>
          <label><input type="radio" name="meReportReason" value="gabarito_incorreto"> Gabarito parece incorreto ou desatualizado</label>
          <label><input type="radio" name="meReportReason" value="alternativa_defeito"> Alternativa truncada ou duplicada</label>
          <label><input type="radio" name="meReportReason" value="disciplina_errada"> Disciplina ou tópico trocado</label>
        </div>
        <label class="field" style="margin-top:10px">
          <span>Observação opcional</span>
          <textarea id="meReportNote" rows="3" maxlength="400" placeholder="Ex.: falta o texto-base citado no enunciado..."></textarea>
        </label>
        <div class="modalActions" style="margin-top:12px">
          <button type="button" class="ghost" id="meCancelReportBtn">Cancelar</button>
          <button type="button" class="action" id="meSubmitReportBtn">Enviar reporte</button>
        </div>
      `;
      document.body.appendChild(dlg);
      dlg.querySelector('#meCloseReportDlg').onclick = () => dlg.close();
      dlg.querySelector('#meCancelReportBtn').onclick = () => dlg.close();
    }
    const preview = dlg.querySelector('#meReportQuestionPreview');
    if (preview) preview.textContent = String(item?.statement || '').slice(0, 140) + (String(item?.statement || '').length > 140 ? '…' : '');
    const noteEl = dlg.querySelector('#meReportNote');
    if (noteEl) noteEl.value = '';
    dlg.querySelector('#meSubmitReportBtn').onclick = () => {
      const reason = dlg.querySelector('input[name="meReportReason"]:checked')?.value || 'outro';
      const note = (noteEl?.value || '').trim();
      const st = getState();
      st.questionErrorReports = Array.isArray(st.questionErrorReports) ? st.questionErrorReports : [];
      st.questionErrorReports.unshift({
        id: item?.id || item?._fp || `q_${Date.now()}`,
        subject: item?.subject || '',
        topic: item?.topic || '',
        reason,
        note,
        at: new Date().toISOString(),
        campaignId: getCampaignId(),
      });
      st.questionErrorReports = st.questionErrorReports.slice(0, 200);
      try { if (typeof save === 'function') save(); } catch (_e) {}
      dlg.close();
      if (typeof toast === 'function') toast('⚑ Reporte registrado para revisão humana. Obrigado por ajudar a melhorar o banco!');
    };
    if (!dlg.open) dlg.showModal();
  }

  function bindQuestionFeedbackObserver() {
    const fb = document.querySelector('#questionFeedback');
    const dlg = document.querySelector('#questionDialog');
    if (!fb || !dlg || fb.dataset.meBound) return;
    fb.dataset.meBound = '1';

    // Adiciona botão Reportar erro no rodapé do modal de questões
    const footer = dlg.querySelector('.qModalFooterBar');
    if (footer && !dlg.querySelector('#meReportQuestionBtn')) {
      const reportBtn = document.createElement('button');
      reportBtn.type = 'button';
      reportBtn.id = 'meReportQuestionBtn';
      reportBtn.className = 'ghost small meReportBtn';
      reportBtn.textContent = '⚑ Reportar erro nesta questão';
      reportBtn.onclick = () => openReportQuestionDialog(getActiveQuestionItem());
      footer.appendChild(reportBtn);
    }

    let rafId = 0;
    const obs = new MutationObserver(() => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (!fb.textContent.trim() || fb.querySelector('.meFeedbackExtra')) return;
        const item = getActiveQuestionItem();
        if (!item) return;
        const wrong = fb.classList.contains('wrong') || /você errou|incorret|errou/i.test(fb.textContent);
        const subj = getCanonSubj(item.subject || 'Geral');
        const topic = item.topic || subj;
        const extra = document.createElement('div');
        extra.className = 'meFeedbackExtra';
        const chosenIdx = Number(item._lastChosenIndex ?? -1);
        const trapHtml = wrong
          ? `<div class="meTrapPill"><strong>🎯 Pegadinha da banca:</strong> ${esc(inferTrapHint(item, chosenIdx))}</div>`
          : '';
        const otherOpts = Array.isArray(item.options)
          ? item.options.map((opt, idx) => idx !== Number(item.correct_index) ? `<li><b>${String.fromCharCode(65 + idx)})</b> ${esc(String(opt).slice(0, 160))}</li>` : '').filter(Boolean).join('')
          : '';
        extra.innerHTML = `
          ${trapHtml}
          ${otherOpts ? `<details class="meOtherOpts"><summary>Ver as outras alternativas (${item.options.length - 1})</summary><ul>${otherOpts}</ul></details>` : ''}
          <div class="meFeedbackActions">
            <button type="button" class="ghost small" data-me-open-classroom="1">🎓 Abrir Aula do Invocador sobre este tema</button>
            <button type="button" class="ghost small" data-me-report-inline="1">⚑ Reportar erro</button>
          </div>
        `;
        fb.appendChild(extra);
        extra.querySelector('[data-me-open-classroom]')?.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          openQuestionToolPopup('invocador', item);
        });
        extra.querySelector('[data-me-report-inline]')?.addEventListener('click', () => openReportQuestionDialog(item));
      });
    });
    obs.observe(fb, { childList: true });
  }

  // ── 6. REDAÇÃO 2.0 — 4 CRITÉRIOS (0–40, MÍN 12) + SUBLINHADO INLINE ──
  const ESSAY_CRITERIA_NAMES = [
    'Tema, informatividade e argumentação',
    'Coesão e coerência',
    'Estrutura do texto e dos parágrafos',
    'Gramática e norma culta',
  ];

  function extractEssayScore40(essay) {
    const r = essay?.result || {};
    const raw = Number(r.score ?? r.nota ?? r.total_score ?? r.grade ?? NaN);
    if (!Number.isFinite(raw)) return null;
    if (raw > 40 && raw <= 100) return Math.round((raw / 100) * 40 * 10) / 10;
    if (raw > 100 && raw <= 1000) return Math.round((raw / 1000) * 40 * 10) / 10;
    return Math.min(40, Math.max(0, raw));
  }

  function highlightEssayText(text, highlights = []) {
    if (!text) return '';
    let html = esc(text);
    const list = Array.isArray(highlights) && highlights.length
      ? highlights
      : [
          { excerpt: 'uma coisa', note: 'Evite termos vagos/coloquiais; substitua por expressão precisa.' },
          { excerpt: 'hoje em dia', note: 'Clichê redacional; prefira "na contemporaneidade" ou "atualmente".' },
          { excerpt: 'a gente', note: 'Registro informal inadequado à norma culta dissertativa.' },
        ];
    let idx = 0;
    for (const h of list) {
      const ex = String(h?.excerpt || h?.trecho || h?.quote || '').trim();
      if (!ex || ex.length < 3) continue;
      const escapedEx = esc(ex);
      const pos = html.toLowerCase().indexOf(escapedEx.toLowerCase());
      if (pos !== -1) {
        idx += 1;
        const orig = html.slice(pos, pos + escapedEx.length);
        const tip = esc(h?.note || h?.correcao || h?.motivo || 'Trecho sinalizado para revisão.');
        html = html.slice(0, pos)
          + `<mark class="meEssayMark" title="${tip}">${orig}<sup>${idx}</sup></mark>`
          + html.slice(pos + escapedEx.length);
      }
    }
    return html.replace(/\n/g, '<br>');
  }

  function enhanceEssayView40() {
    const essayView = document.querySelector('#essay');
    if (!essayView) return;
    const essays = Array.isArray(window.cloudEssays) ? window.cloudEssays : [];
    const scored = essays.map((e) => ({ essay: e, score40: extractEssayScore40(e) })).filter((x) => x.score40 !== null);

    let panel = document.querySelector('#meEssayCriteriaPanel');
    if (!panel) {
      panel = document.createElement('section');
      panel.id = 'meEssayCriteriaPanel';
      panel.className = 'card meEssayPanel';
      const head = essayView.querySelector('.sectionHead');
      if (head) head.insertAdjacentElement('afterend', panel);
      else essayView.prepend(panel);
    }

    const avg40 = scored.length ? Math.round((scored.reduce((a, b) => a + b.score40, 0) / scored.length) * 10) / 10 : null;
    const critAvgs = ESSAY_CRITERIA_NAMES.map((label, i) => {
      const vals = scored.map(({ essay, score40 }) => {
        const crits = essay?.result?.criteria || essay?.result?.criterios;
        if (Array.isArray(crits) && crits[i] && Number.isFinite(Number(crits[i].score ?? crits[i].nota))) {
          const v = Number(crits[i].score ?? crits[i].nota);
          return v > 10 ? Math.round((v / 100) * 10 * 10) / 10 : v;
        }
        return Math.round((score40 / 4) * 10) / 10;
      });
      const avg = vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null;
      return { label, avg };
    });

    const latest = scored[0];
    const latestText = latest?.essay?.text_content || latest?.essay?.content || latest?.essay?.result?.transcricao || '';
    const latestMarks = latest?.essay?.result?.highlights || latest?.essay?.result?.erros_trechos || [];

    panel.innerHTML = `
      <div class="meEssayTop">
        <div>
          <div class="eyebrow">PADRÃO BANCA AOCP · 0 A 40 PONTOS</div>
          <h3 style="margin:2px 0 0">Sua média por critério</h3>
        </div>
        ${avg40 !== null
          ? `<span class="mePill ${avg40 >= 12 ? 'mePill--ok' : 'mePill--danger'}">${avg40 >= 12 ? `✓ Média ${avg40}/40 (mín. 12)` : `🚨 Média ${avg40}/40 (abaixo de 12 elimina)`}</span>`
          : '<span class="mePill mePill--neutral">Mínimo do edital: 12/40</span>'}
      </div>
      <div class="meEssayCritGrid">
        ${critAvgs.map((c) => `
          <div class="meEssayCritRow">
            <div class="meEssayCritHead"><span>${esc(c.label)}</span><b>${c.avg !== null ? `${c.avg} / 10` : '— / 10'}</b></div>
            <div class="meBlockTrack"><i style="width:${c.avg !== null ? Math.min(100, c.avg * 10) : 0}%"></i></div>
          </div>
        `).join('')}
      </div>
      ${latestText ? `
        <details class="meEssayHighlightBox">
          <summary>🔍 Ver marcações inline na sua última redação</summary>
          <div class="meEssayMarkedText">${highlightEssayText(latestText, latestMarks)}</div>
        </details>
      ` : ''}
    `;
  }

  // ── 7. SIMULADO 2.0 — MARCAR PARA REVISAR + TEMPO ATIVO + COMPARATIVO ──
  let simActiveSec = 0;
  let simActiveTimer = null;
  let lastInteractionTs = Date.now();

  function stopActiveSimuladoClock() {
    if (simActiveTimer) { clearInterval(simActiveTimer); simActiveTimer = null; }
  }
  function startActiveSimuladoClock() {
    stopActiveSimuladoClock();
    simActiveSec = 0;
    lastInteractionTs = Date.now();
    const simDlg = document.querySelector('#simuladoDialog');
    if (simDlg && !simDlg.dataset.meCloseBound) {
      simDlg.dataset.meCloseBound = '1';
      simDlg.addEventListener('close', stopActiveSimuladoClock);
    }
    simActiveTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && (Date.now() - lastInteractionTs) < 60_000) {
        simActiveSec += 1;
      }
    }, 1000);
  }

  ['click', 'keydown', 'touchstart'].forEach((ev) => {
    document.addEventListener(ev, () => { lastInteractionTs = Date.now(); }, { passive: true });
  });

  function onSimuladoQuestionRendered(activeSim, item, currentIdx) {
    if (!activeSim) return;
    if (!activeSim._meClockStarted) {
      activeSim._meClockStarted = true;
      activeSim.markedReview = activeSim.markedReview || new Set();
      startActiveSimuladoClock();
    }
    const marked = activeSim.markedReview instanceof Set ? activeSim.markedReview : (activeSim.markedReview = new Set());
    const metaEl = document.querySelector('#simuladoQuestionMeta');
    if (metaEl) {
      let actions = document.querySelector('#meSimQuestionActions');
      if (!actions) {
        actions = document.createElement('div');
        actions.id = 'meSimQuestionActions';
        actions.className = 'meSimActions';
        metaEl.insertAdjacentElement('afterend', actions);
      }
      const isMarked = marked.has(currentIdx);
      actions.innerHTML = `
        <button type="button" class="ghost small ${isMarked ? 'isMarked' : ''}" id="meMarkReviewBtn">${isMarked ? '★ Marcada para revisar' : '☆ Marcar para revisar'}</button>
        <button type="button" class="ghost small" id="meSimReportBtn">⚑ Reportar erro</button>
      `;
      actions.querySelector('#meMarkReviewBtn').onclick = () => {
        if (marked.has(currentIdx)) marked.delete(currentIdx);
        else marked.add(currentIdx);
        onSimuladoQuestionRendered(activeSim, item, currentIdx);
      };
      actions.querySelector('#meSimReportBtn').onclick = () => openReportQuestionDialog(item);
    }
    // Destaca na folha de respostas as questões marcadas para revisar
    document.querySelectorAll('#simuladoSheetGrid .sheetBubble').forEach((b) => {
      const idx = Number(b.dataset.simuladoJump);
      b.classList.toggle('markedReview', marked.has(idx));
    });
  }

  function onTimedSimuladoFinished(info) {
    if (simActiveTimer) { clearInterval(simActiveTimer); simActiveTimer = null; }
    const st = getState();
    const campId = getCampaignId();
    st.simuladoHistory = Array.isArray(st.simuladoHistory) ? st.simuladoHistory : [];
    const totalQ = info.questions?.length || 1;
    const pct = Math.round((info.totalCorrect / totalQ) * 100);
    const avgSecPerQ = Math.max(1, Math.round((info.elapsedSeconds || 1) / totalQ));
    const prev = st.simuladoHistory.find((h) => h.campaignId === campId) || null;
    const entry = {
      sessionId: info.sessionId,
      campaignId: campId,
      date: new Date().toISOString(),
      totalQ,
      correct: info.totalCorrect,
      wrong: info.totalWrong,
      blank: info.totalBlank,
      pct,
      elapsedSeconds: info.elapsedSeconds,
      activeSeconds: Math.min(info.elapsedSeconds, simActiveSec || info.elapsedSeconds),
      avgSecPerQ,
      zeroedSubjects: Object.entries(info.bySubject || {}).filter(([, d]) => d.total > 0 && d.correct === 0).map(([s]) => s),
    };
    st.simuladoHistory.unshift(entry);
    st.simuladoHistory = st.simuladoHistory.slice(0, 20);

    // Injeta card de métricas extras no resultado do simulado logo após renderizar
    setTimeout(() => {
      const target = document.querySelector('#simuladoResultSummary') || document.querySelector('#simuladoDialog .card');
      if (!target || target.querySelector('#meSimResultExtra')) return;
      const diffPct = prev ? pct - prev.pct : null;
      const box = document.createElement('div');
      box.id = 'meSimResultExtra';
      box.className = 'meSimSummaryBox';
      box.innerHTML = `
        <div class="meErrKpis">
          <div class="meErrKpi"><b>${Math.round(entry.elapsedSeconds / 60)} min</b><span>tempo total</span></div>
          <div class="meErrKpi"><b>${Math.round(entry.activeSeconds / 60)} min</b><span>tempo ativo</span></div>
          <div class="meErrKpi"><b>${entry.avgSecPerQ}s</b><span>média / questão</span></div>
          <div class="meErrKpi ${diffPct !== null && diffPct >= 0 ? 'isOk' : ''}"><b>${diffPct === null ? '1º' : `${diffPct >= 0 ? '+' : ''}${diffPct}%`}</b><span>vs. anterior</span></div>
        </div>
        ${entry.zeroedSubjects.length ? `<div class="meTrapPill" style="margin-top:8px">🚨 <b>Atenção (Regra do Edital):</b> você zerou ${esc(entry.zeroedSubjects.join(', '))} neste simulado.</div>` : ''}
      `;
      target.prepend(box);
    }, 120);
  }

  // ── 8. CRONOGRAMA ADAPTATIVO + CALENDÁRIO REAL SINCRONIZADO COM OFENSIVA E PROVA ──
  let meCalMonthOffset = 0;
  function pad2(n) { return String(n).padStart(2, '0'); }
  function dateKeyLocal(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }

  function renderAdaptiveScheduleAndHeatmap() {
    const mapView = document.querySelector('#map');
    if (!mapView) return;
    const st = getState();
    const camp = getActiveCampaign();
    const examDateStr = camp?.examDate || camp?.exam_date || (camp?.id === 'pmpe' ? '2027-02-21' : todayKey());
    const todayStr = todayKey();
    const today = new Date(`${todayStr}T00:00:00`);
    const examDate = new Date(`${examDateStr}T00:00:00`);
    const daysLeft = Math.max(0, Math.ceil((examDate - today) / 86_400_000));

    const allowedWeekDays = new Set(Array.isArray(st.settings?.studyDays) && st.settings.studyDays.length ? st.settings.studyDays.map(Number) : [1, 2, 3, 4, 5, 6]);
    let exactStudyDays = 0;
    if (examDate >= today) {
      for (let dt = new Date(today.getTime()); dt <= examDate; dt.setDate(dt.getDate() + 1)) {
        if (allowedWeekDays.has(dt.getDay())) exactStudyDays++;
      }
    }
    const effectiveStudyDays = Math.max(1, exactStudyDays || daysLeft || 1);

    const missions = camp?.customCampaign?.missions || st.customCampaign?.missions || [];
    const doneMap = st.done || {};
    const remainingMissions = missions.filter((m) => !doneMap[m.id]).length;
    const topicsPerDay = remainingMissions ? Math.max(1, Math.ceil(remainingMissions / effectiveStudyDays)) : 0;
    const topicsPerWeek = remainingMissions ? Math.max(1, Math.ceil(topicsPerDay * Math.max(1, allowedWeekDays.size))) : 0;

    // Sincroniza dias de ofensiva e atividade real (studyByDay está em segundos!)
    const actDays = st.activityDays || {};
    const studyByDay = st.studyByDay || {};
    const streakCount = Math.max(0, Number(st.streak || 0));
    const streakSet = new Set();
    if (streakCount > 0) {
      for (let i = 0; i < streakCount; i++) {
        const sd = new Date(today.getTime() - i * 86_400_000);
        streakSet.add(dateKeyLocal(sd));
      }
    }

    // Descobre primeiro mês visível (início da ofensiva / atividade ou mês atual)
    const allActiveKeys = [...new Set([...Object.keys(actDays).filter((k) => actDays[k]), ...Object.keys(studyByDay).filter((k) => Number(studyByDay[k] || 0) > 0), ...streakSet])].sort();
    const firstActiveDate = allActiveKeys.length ? new Date(`${allActiveKeys[0]}T00:00:00`) : new Date(today.getFullYear(), today.getMonth(), 1);
    const minMonthDate = new Date(firstActiveDate.getFullYear(), firstActiveDate.getMonth(), 1);
    const maxMonthDate = new Date(Math.max(today.getTime(), examDate.getTime()));
    const maxMonthFirst = new Date(maxMonthDate.getFullYear(), maxMonthDate.getMonth(), 1);

    const viewMonth = new Date(today.getFullYear(), today.getMonth() + meCalMonthOffset, 1);
    const clampedMonth = viewMonth < minMonthDate ? minMonthDate : (viewMonth > maxMonthFirst ? maxMonthFirst : viewMonth);
    meCalMonthOffset = (clampedMonth.getFullYear() - today.getFullYear()) * 12 + (clampedMonth.getMonth() - today.getMonth());

    const year = clampedMonth.getFullYear();
    const month = clampedMonth.getMonth();
    const firstWeekday = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const monthLabel = clampedMonth.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    const monthLabelCap = monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1);
    const canPrev = clampedMonth > minMonthDate;
    const canNext = clampedMonth < maxMonthFirst;

    const calCells = [];
    for (let b = 0; b < firstWeekday; b++) {
      calCells.push('<span style="visibility:hidden"></span>');
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const cellDate = new Date(year, month, day);
      const key = dateKeyLocal(cellDate);
      const secs = Number(studyByDay[key] || 0);
      const mins = Math.floor(secs / 60);
      const isToday = key === todayStr;
      const isExam = key === examDateStr;
      const isAfterExam = cellDate > examDate;
      const isActive = Boolean(actDays[key]) || secs > 0 || streakSet.has(key);
      const bg = isExam
        ? 'rgba(245,158,11,.28)'
        : isActive
          ? (mins >= 90 ? 'rgba(16,185,129,.78)' : mins >= 35 ? 'rgba(16,185,129,.52)' : 'rgba(16,185,129,.34)')
          : 'rgba(148,163,184,.08)';
      const border = isExam
        ? '2px solid #f59e0b'
        : isToday
          ? '2px solid #38bdf8'
          : isActive
            ? '1px solid rgba(16,185,129,.55)'
            : '1px solid rgba(148,163,184,.16)';
      const opacity = isAfterExam ? '0.35' : '1';
      const titleParts = [key.split('-').reverse().join('/')];
      if (isToday) titleParts.push('HOJE');
      if (isExam) titleParts.push('DIA DA PROVA');
      if (streakSet.has(key)) titleParts.push(`Ofensiva (${streakCount}d)`);
      if (mins > 0) titleParts.push(`${mins} min estudados`);
      calCells.push(`<span title="${esc(titleParts.join(' · '))}" style="display:flex;align-items:center;justify-content:center;height:30px;border-radius:8px;font-size:.78rem;font-weight:${isToday || isExam ? '800' : '600'};background:${bg};border:${border};opacity:${opacity};color:${isExam ? '#fde68a' : isToday ? '#e0f2fe' : '#e2e8f0'}">${isExam ? `🎯${day}` : day}</span>`);
    }

    let panel = document.querySelector('#meAdaptiveScheduleCard');
    if (!panel) {
      panel = document.createElement('section');
      panel.id = 'meAdaptiveScheduleCard';
      panel.className = 'card meScheduleCard';
      const anchor = mapView.querySelector('#reverseScheduleCard') || mapView.querySelector('.card');
      if (anchor) anchor.insertAdjacentElement('beforebegin', panel);
      else mapView.prepend(panel);
    }

    const examBr = examDateStr.split('-').reverse().join('/');
    const lastRecalc = st._adaptivePlan?.calculatedAt ? new Date(st._adaptivePlan.calculatedAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';

    panel.innerHTML = `
      <div class="meRadarHead">
        <div>
          <div class="eyebrow">CRONOGRAMA ADAPTATIVO · ${daysLeft > 0 ? `PROVA EM ${daysLeft} DIAS` : 'DIA DA PROVA'}</div>
          <h3 style="margin:2px 0 0">Atrasou um dia? O plano se ajusta até a prova</h3>
          <p class="small muted" style="margin:4px 0 0">
            ${remainingMissions === 0
              ? `Edital concluído! Use os próximos <b>${daysLeft} dia(s)</b> para revisão e simulados até ${esc(examBr)}.`
              : `Estude <b>${topicsPerDay} tópico(s)/dia</b> (~${topicsPerWeek}/semana) nos próximos <b>${effectiveStudyDays} dias de estudo</b> para bater os <b>${remainingMissions} tópico(s) restante(s)</b> até <b>${esc(examBr)}</b>.`}
            ${lastRecalc ? ` <span style="opacity:.75">(Recalculado em ${esc(lastRecalc)})</span>` : ''}
          </p>
        </div>
        <button type="button" class="ghost small" id="meRecalcScheduleBtn">🔄 Recalcular plano</button>
      </div>
      <div style="margin-top:12px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap">
          <div class="small" style="font-weight:700">📅 ${esc(monthLabelCap)} <span class="muted" style="font-weight:400">· Ofensiva: ${streakCount} dia(s)</span></div>
          <div style="display:flex;gap:6px">
            <button type="button" class="ghost small" id="meCalPrevBtn" ${canPrev ? '' : 'disabled'} style="width:auto;padding:4px 10px">‹</button>
            <button type="button" class="ghost small" id="meCalTodayBtn" style="width:auto;padding:4px 10px">Hoje</button>
            <button type="button" class="ghost small" id="meCalExamBtn" style="width:auto;padding:4px 10px">Prova</button>
            <button type="button" class="ghost small" id="meCalNextBtn" ${canNext ? '' : 'disabled'} style="width:auto;padding:4px 10px">›</button>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px;text-align:center;font-size:.7rem;color:#94a3b8;margin-bottom:4px">
          <span>D</span><span>S</span><span>T</span><span>Q</span><span>Q</span><span>S</span><span>S</span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px">
          ${calCells.join('')}
        </div>
        <div class="small muted" style="display:flex;gap:12px;flex-wrap:wrap;margin-top:8px">
          <span><b style="color:#38bdf8">■</b> Hoje</span>
          <span><b style="color:#10b981">■</b> Estudo / Ofensiva</span>
          <span><b style="color:#f59e0b">■</b> Dia da Prova (${esc(examBr)})</span>
        </div>
      </div>
    `;

    panel.querySelector('#meCalPrevBtn')?.addEventListener('click', () => { meCalMonthOffset--; renderAdaptiveScheduleAndHeatmap(); });
    panel.querySelector('#meCalNextBtn')?.addEventListener('click', () => { meCalMonthOffset++; renderAdaptiveScheduleAndHeatmap(); });
    panel.querySelector('#meCalTodayBtn')?.addEventListener('click', () => { meCalMonthOffset = 0; renderAdaptiveScheduleAndHeatmap(); });
    panel.querySelector('#meCalExamBtn')?.addEventListener('click', () => {
      meCalMonthOffset = (examDate.getFullYear() - today.getFullYear()) * 12 + (examDate.getMonth() - today.getMonth());
      renderAdaptiveScheduleAndHeatmap();
    });

    panel.querySelector('#meRecalcScheduleBtn').onclick = () => {
      st._lastScheduleRecalc = new Date().toISOString();
      st._adaptivePlan = {
        calculatedAt: st._lastScheduleRecalc,
        examDate: examDateStr,
        daysLeft,
        effectiveStudyDays,
        remainingMissions,
        topicsPerDay,
        topicsPerWeek,
        cappedToExamDate: true
      };
      try {
        if (typeof save === 'function') save();
        if (typeof renderReverseSchedule === 'function') renderReverseSchedule();
      } catch (_e) {}
      renderAdaptiveScheduleAndHeatmap();
      if (typeof toast === 'function') {
        toast(`🔄 Plano recalculado até ${examBr}: estude ${topicsPerDay || 1} tópico(s)/dia (~${topicsPerWeek || 1}/sem) nos próximos ${effectiveStudyDays} dias de estudo para fechar o edital!`);
      }
    };
  }

  // ── ORQUESTRAÇÃO LEVE POR ABA (ZERO TRAVAMENTO) ──

  function ensureProfileLogoutButton() {
    const prof = document.querySelector('#profile');
    if (!prof) return;
    const signed = Boolean(typeof cloudSession !== 'undefined' && cloudSession?.user?.id);
    let bar = prof.querySelector('#meProfileLogoutBar');
    if (!signed) {
      if (bar) bar.remove();
      return;
    }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'meProfileLogoutBar';
      bar.className = 'card';
      bar.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:12px';
      bar.innerHTML = '<div><strong>Sessão ativa</strong><div class="small muted">Seu progresso é salvo automaticamente na nuvem.</div></div><button type="button" class="ghost danger" id="meProfileLogoutBtn">🚪 Sair desta conta</button>';
      prof.appendChild(bar);
      bar.querySelector('#meProfileLogoutBtn').onclick = () => {
        if (typeof window.requestLogoutAccount === 'function') window.requestLogoutAccount();
        else document.querySelector('#logoutBtn')?.click();
      };
    }
  }

  function onViewEnhanced(id) {
    if (id === 'today') {
      renderHomeTodayMission();
      renderHomeEliminationRadar();
    } else if (id === 'review') {
      enhanceErrorNotebookReincidente();
    } else if (id === 'essay') {
      enhanceEssayView40();
    } else if (id === 'map') {
      renderAdaptiveScheduleAndHeatmap();
    } else if (id === 'profile') {
      ensureProfileLogoutButton();
    }
    bindQuestionFeedbackObserver();
  }


  // ── 9. POP-UP IN-MODAL UNIVERSAL DENTRO DA QUESTÃO (SEM SAIR DA BATERIA!) ──
  // Intercepta Invocador, Comentário, Teoria & Lei, Cadernos, Anotações e Meu Histórico
  // abrindo um modal sobreposto (#jcQuestionToolPopup) que preserva 100% a bateria ativa.
  function getQuestionFp(item) {
    try {
      if (typeof questionFingerprint === 'function') return questionFingerprint(item);
    } catch (_e) {}
    return String(item?.id || item?._fp || item?.statement?.slice(0, 60) || 'q');
  }

  let _popupAiSeq = 0;
  let _popupAiController = null;

  function abortPopupAiRequest() {
    _popupAiSeq += 1;
    if (_popupAiController) {
      try { _popupAiController.abort(); } catch (_e) {}
      _popupAiController = null;
    }
  }

  function buildQuestionContextForPopup(item) {
    const opts = Array.isArray(item?.options)
      ? item.options.map((o, i) => `${String.fromCharCode(65 + i)}) ${o}`).join('\n')
      : '';
    const validCi = validKeyIndex(item);
    return [
      `Disciplina: ${getCanonSubj(item?.subject || 'Geral')} | Tópico: ${item?.topic || 'Geral'} | Banca: ${item?.board || 'Não informada'}`,
      `Enunciado: ${item?.statement || ''}`,
      opts ? `Alternativas:\n${opts}` : '',
      validCi !== null ? `Gabarito cadastrado: ${String.fromCharCode(65 + validCi)}` : 'Gabarito cadastrado: não confirmado',
      item?.explanation ? `Comentário base: ${String(item.explanation).slice(0, 600)}` : '',
    ].filter(Boolean).join('\n');
  }

  async function askInvocadorInPopup(item, promptText, outEl, btnEl, scopeRoot = null) {
    if (!outEl) return;
    const text = String(promptText || '').trim();
    if (text.length < 3) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      outEl.innerHTML = '<div class="meTrapPill">Sem internet no momento. Verifique sua conexão e tente novamente.</div>';
      return;
    }
    const sess = typeof validSession === 'function' ? await validSession().catch(() => null) : (typeof cloudSession !== 'undefined' ? cloudSession : null);
    const startUserId = sess?.user?.id || getState()?._ownerUserId || '';
    const startCampId = getCampaignId();
    const startReset = Number(getState()?._resetEpoch || 0);
    const startFp = getQuestionFp(item);
    if (!sess?.access_token) {
      outEl.innerHTML = '<div class="meTrapPill">Entre na sua conta para conversar com o Invocador IA.</div>';
      return;
    }

    abortPopupAiRequest();
    const mySeq = _popupAiSeq;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    _popupAiController = controller;

    const root = scopeRoot || outEl.closest('#jcQuestionToolPopup') || document;
    const chips = [...root.querySelectorAll('[data-jc-qprompt]')];
    const setBusy = (busy) => {
      if (btnEl) { btnEl.disabled = busy; btnEl.textContent = busy ? 'Consultando Invocador...' : 'Enviar ao Invocador'; }
      chips.forEach((c) => { c.disabled = busy; });
    };
    const stillValid = () => {
      const curUser = (typeof cloudSession !== 'undefined' && cloudSession?.user?.id) || getState()?._ownerUserId || '';
      const dlg = document.querySelector('#jcQuestionToolPopup');
      return _popupAiSeq === mySeq
        && curUser === startUserId
        && getCampaignId() === startCampId
        && Number(getState()?._resetEpoch || 0) === startReset
        && getQuestionFp(getActiveQuestionItem() || item) === startFp
        && (!dlg || dlg.open);
    };

    setBusy(true);
    outEl.innerHTML = '<div class="small muted" style="padding:10px 0">🧙‍♂️ Invocador analisando a questão...</div>';
    try {
      const camp = getActiveCampaign();
      const qContext = buildQuestionContextForPopup(item);
      const baseUrl = typeof SUPABASE_URL !== 'undefined' ? SUPABASE_URL : 'https://jybislbbblyjsrcdegjt.supabase.co';
      const headers = typeof authHeaders === 'function'
        ? authHeaders(sess.access_token)
        : { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.access_token}` };
      const resp = await fetch(`${baseUrl}/functions/v1/assistente-pmpe`, {
        method: 'POST',
        headers,
        signal: controller?.signal,
        body: JSON.stringify({
          question: text,
          context: qContext.slice(0, 12000),
          mode: 'explicar',
          campaign_id: camp?.dbId || null,
          campaign: camp?.name || 'Concurso',
        }),
      });
      if (!stillValid()) return;
      const data = await resp.json().catch(() => ({}));
      if (!stillValid()) return;
      if (!resp.ok) throw new Error(data?.error || `Erro HTTP ${resp.status}`);
      const answer = String(data?.answer || '').trim();
      if (!answer) throw new Error('O Invocador retornou resposta vazia.');
      const cleanAiText = (raw) => {
        // Colapsa loops de repeticao do modelo (ex.: "aquela, aquela, aquela...")
        return String(raw || '')
          .replace(/(\b[\p{L}0-9]+\b(?:,\s*))(?:\1){3,}/gu, '$1... ')
          .replace(/(\b[\p{L}0-9]+\b(?:\s+\1){4,})/giu, '$1')
          .trim();
      };
      /* r218 md table */
      const renderAiMarkdown = (raw) => {
        const lines = esc(cleanAiText(raw)).split(/\r?\n/);
        const html = [];
        let inList = false;
        let tableRows = [];
        const closeList = () => { if (inList) { html.push('</ul>'); inList = false; } };
        const inline = (t) => t
          .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
          .replace(/(^|[^*])\*([^*\n]+?)\*/g, '$1<em>$2</em>')
          .replace(/`([^`]+)`/g, '<code>$1</code>');
        const flushTable = () => {
          if (!tableRows.length) return;
          const cleanRow = (r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
          const rows = tableRows.filter((r) => !/^[\s|:\-]+$/.test(r));
          tableRows = [];
          if (!rows.length) return;
          const head = cleanRow(rows[0]);
          const body = rows.slice(1).map(cleanRow);
          let t = '<div class="jcAiTableWrap"><table class="jcAiTable"><thead><tr>';
          t += head.map((c) => '<th>' + inline(c) + '</th>').join('');
          t += '</tr></thead><tbody>';
          for (const b of body) {
            t += '<tr>' + b.map((c) => '<td>' + inline(c) + '</td>').join('') + '</tr>';
          }
          t += '</tbody></table></div>';
          html.push(t);
        };
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (/^\|.*\|$/.test(line)) { closeList(); tableRows.push(line); continue; }
          flushTable();
          if (!line) { closeList(); continue; }
          if (/^(-{3,}|_{3,}|\*{3,})$/.test(line)) { closeList(); html.push('<hr class="jcAiHr">'); continue; }
          const h = line.match(/^#{1,4}\s+(.+)$/);
          if (h) { closeList(); html.push('<h4 class="jcAiH">' + inline(h[1]) + '</h4>'); continue; }
          const bq = line.match(/^&gt;\s*(.+)$/);
          if (bq) { closeList(); html.push('<blockquote class="jcAiBq">' + inline(bq[1]) + '</blockquote>'); continue; }
          const li = line.match(/^(?:[-•*]|\d+\.)\s+(.+)$/);
          if (li) {
            if (!inList) { html.push('<ul class="jcAiList">'); inList = true; }
            html.push('<li>' + inline(li[1]) + '</li>');
            continue;
          }
          closeList();
          html.push('<p class="jcAiP">' + inline(line) + '</p>');
        }
        flushTable();
        closeList();
        return html.join('');
      };
      outEl.innerHTML = `<div class="jcPopupAnswer jcAiFormatted">${renderAiMarkdown(answer)}</div>`;
    } catch (err) {
      if (err?.name === 'AbortError' || !stillValid()) return;
      outEl.innerHTML = `<div class="meTrapPill">Não foi possível consultar o Invocador agora: ${esc(err?.message || 'erro de conexão')}</div>`;
    } finally {
      if (_popupAiSeq === mySeq) {
        _popupAiController = null;
        setBusy(false);
      }
    }
  }

  function resetForAccountChange() {
    abortPopupAiRequest();
    stopActiveSimuladoClock();
    const dlg = document.querySelector('#jcQuestionToolPopup');
    if (dlg) {
      try { if (dlg.open) dlg.close(); } catch (_e) {}
      const body = dlg.querySelector('#jcToolPopupBody');
      if (body) body.innerHTML = '';
    }
  }

  function renderToolPopupTab(dlg, tab, item) {
    const body = dlg.querySelector('#jcToolPopupBody');
    if (!body) return;
    dlg.querySelectorAll('[data-jc-popup-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.jcPopupTab === tab);
    });
    const subj = getCanonSubj(item?.subject || 'Geral');
    const topic = item?.topic || subj;
    const fp = getQuestionFp(item);
    const st = getState();

    if (tab === 'invocador') {
      body.innerHTML = `
        <div class="jcPopupContext">
          <span class="mePill mePill--neutral">${esc(subj)} · ${esc(topic)}</span>
          <p class="small muted" style="margin:6px 0 0">${esc(String(item?.statement || '').slice(0, 220))}${String(item?.statement || '').length > 220 ? '…' : ''}</p>
        </div>
        <div class="jcPopupQuickChips">
          <button type="button" class="ghost small" data-jc-qprompt="Explique passo a passo por que a alternativa correta é a certa e por que as outras estão erradas.">🎯 Por que essa é a correta?</button>
          <button type="button" class="ghost small" data-jc-qprompt="Qual é a principal pegadinha da banca nesta questão e como não cair nela?">⚠️ Pegadinha da banca</button>
          <button type="button" class="ghost small" data-jc-qprompt="Explique o conceito desta questão usando uma analogia simples e fácil de memorizar.">🧠 Analogia fácil</button>
          <button type="button" class="ghost small" data-jc-qprompt="Cite exatamente a regra, artigo de lei ou princípio teórico cobrado nesta questão.">⚖️ Regra / Lei aplicada</button>
        </div>
        <div class="jcPopupInputRow">
          <textarea id="jcPopupAiInput" rows="2" placeholder="Pergunte qualquer dúvida sobre esta questão ao Invocador..."></textarea>
          <button type="button" class="action small" id="jcPopupAiSendBtn">Enviar ao Invocador</button>
        </div>
        <div id="jcPopupAiOutput" class="jcPopupAiOutput">
          <p class="small muted">Escolha um atalho acima ou digite sua dúvida. Sua bateria continua intacta logo atrás desta janela.</p>
        </div>
      `;
      const outEl = body.querySelector('#jcPopupAiOutput');
      const inpEl = body.querySelector('#jcPopupAiInput');
      const sendBtn = body.querySelector('#jcPopupAiSendBtn');
      sendBtn.onclick = () => askInvocadorInPopup(item, inpEl.value, outEl, sendBtn);
      body.querySelectorAll('[data-jc-qprompt]').forEach((chip) => {
        chip.onclick = () => {
          inpEl.value = chip.dataset.jcQprompt;
          askInvocadorInPopup(item, chip.dataset.jcQprompt, outEl, sendBtn);
        };
      });
      return;
    }

    if (tab === 'comentario') {
      const isAnswered = Boolean((typeof activeQuestions === 'object' && activeQuestions?.answered) || item?._lastAttempt || item?._meSpoilerRevealed);
      if (!isAnswered) {
        body.innerHTML = `
          <div class="jcPopupContext">
            <b>🔒 Gabarito oculto para evitar spoiler</b>
            <p class="small muted" style="margin:8px 0 12px;line-height:1.55">Responda à questão primeiro para ver o gabarito e o comentário completo. Se quiser estudar a resolução antes de marcar, clique abaixo.</p>
            <button type="button" class="ghost small" id="jcRevealSpoilerBtn">👁️ Revelar gabarito e comentário mesmo assim</button>
          </div>
        `;
        body.querySelector('#jcRevealSpoilerBtn')?.addEventListener('click', () => {
          if (item) item._meSpoilerRevealed = true;
          renderToolPopupTab(dlg, 'comentario', item);
        });
        return;
      }
      const exp = String(item?.explanation || item?.fundamento_ia || '').trim();
      const correctIdx = validKeyIndex(item);
      const hasCorrect = correctIdx !== null;
      body.innerHTML = `
        <div class="jcPopupContext">
          <b>${hasCorrect ? `✓ Gabarito: Alternativa ${String.fromCharCode(65 + correctIdx)}` : 'Gabarito em conferência'}</b>
          <p style="margin:8px 0 0;line-height:1.55">${exp ? esc(exp).replace(/\n/g, '<br>') : 'Esta questão ainda não tem comentário detalhado cadastrado. Clique abaixo para pedir a análise ao Invocador sem sair da questão.'}</p>
        </div>
        ${Array.isArray(item?.options) ? `
          <ul class="jcPopupOptList">
            ${item.options.map((o, i) => `<li class="${i === correctIdx ? 'isRight' : ''}"><b>${String.fromCharCode(65 + i)})</b> ${esc(o)}</li>`).join('')}
          </ul>
        ` : ''}
        <button type="button" class="action small" style="margin-top:10px" data-jc-switch-tab="invocador">🧙‍♂️ Pedir explicação detalhada ao Invocador</button>
      `;
      body.querySelector('[data-jc-switch-tab]')?.addEventListener('click', () => renderToolPopupTab(dlg, 'invocador', item));
      return;
    }

    if (tab === 'teoria') {
      const summaries = Array.isArray(window.ALL_SUMMARIES) ? window.ALL_SUMMARIES : [];
      const sKey = normKey(subj);
      const tKey = normKey(topic);
      const matched = summaries
        .filter((s) => !(typeof window.isHunterManualArtifact === 'function' && window.isHunterManualArtifact(s)))
        .filter((s) => {
          const cat = normKey(s?.category || s?.subject || '');
          const tit = normKey(s?.title || '');
          return (tKey && (tit.includes(tKey) || tKey.includes(tit))) || (sKey && (cat.includes(sKey) || sKey.includes(cat)));
        })
        .slice(0, 5);
      body.innerHTML = matched.length
        ? matched.map((s) => `
            <details class="jcPopupSummaryCard" open>
              <summary>📖 ${esc(s.title || s.category || subj)}</summary>
              <div class="jcPopupSummaryBody">${esc(String(s.content || s.text || s.body || '').replace(/<[^>]+>/g, ' ').slice(0, 1400)).replace(/\n/g, '<br>')}</div>
            </details>
          `).join('')
        : `<div class="jcPopupContext">
            <p class="small muted">Nenhum resumo local encontrado especificamente para <b>${esc(topic)}</b> (${esc(subj)}).</p>
            <button type="button" class="action small" style="margin-top:8px" data-jc-ask-theory="1">🧙‍♂️ Gerar resumo rápido com o Invocador aqui</button>
          </div>`;
      body.querySelector('[data-jc-ask-theory]')?.addEventListener('click', () => {
        renderToolPopupTab(dlg, 'invocador', item);
        const inp = dlg.querySelector('#jcPopupAiInput');
        const out = dlg.querySelector('#jcPopupAiOutput');
        const btn = dlg.querySelector('#jcPopupAiSendBtn');
        if (inp) {
          inp.value = `Faça um resumo objetivo da teoria e dos artigos de lei essenciais sobre "${topic}" (${subj}) para acertar questões como esta.`;
          askInvocadorInPopup(item, inp.value, out, btn);
        }
      });
      return;
    }

    if (tab === 'cadernos') {
      st.favoriteQuestions = st.favoriteQuestions || {};
      st.questionNotebooks = st.questionNotebooks || { 'Revisão de Ouro': [], 'Pegadinhas da Banca': [] };
      const isFav = Boolean(st.favoriteQuestions[fp]);
      const nbNames = Object.keys(st.questionNotebooks);
      body.innerHTML = `
        <div class="jcPopupContext">
          <button type="button" class="action small" id="jcPopupFavBtn" style="width:100%">${isFav ? '⭐ Salva em Favoritas (clique para remover)' : '☆ Adicionar às Questões Favoritas'}</button>
        </div>
        <div style="margin-top:10px">
          <div class="small muted" style="margin-bottom:6px">Seus cadernos rápidos (sem sair da bateria):</div>
          <div class="jcPopupNbList">
            ${nbNames.map((nb) => {
              const list = Array.isArray(st.questionNotebooks[nb]) ? st.questionNotebooks[nb] : [];
              const has = list.includes(fp);
              return `<button type="button" class="ghost small jcPopupNbBtn ${has ? 'active' : ''}" data-jc-nb="${esc(nb)}">${has ? '✓' : '＋'} ${esc(nb)} (${list.length})</button>`;
            }).join('')}
          </div>
          <div class="jcPopupInputRow" style="margin-top:10px">
            <input type="text" id="jcNewNotebookName" placeholder="Novo caderno (ex.: Direito Penal - Revisão)">
            <button type="button" class="ghost small" id="jcCreateNotebookBtn">Criar e salvar</button>
          </div>
        </div>
      `;
      body.querySelector('#jcPopupFavBtn').onclick = () => {
        if (st.favoriteQuestions[fp]) delete st.favoriteQuestions[fp];
        else st.favoriteQuestions[fp] = { savedAt: new Date().toISOString(), subject: subj, topic };
        try { if (typeof save === 'function') save(); } catch (_e) {}
        renderToolPopupTab(dlg, 'cadernos', item);
      };
      body.querySelectorAll('[data-jc-nb]').forEach((b) => {
        b.onclick = () => {
          const nb = b.dataset.jcNb;
          const arr = Array.isArray(st.questionNotebooks[nb]) ? st.questionNotebooks[nb] : (st.questionNotebooks[nb] = []);
          const idx = arr.indexOf(fp);
          if (idx >= 0) arr.splice(idx, 1);
          else arr.push(fp);
          try { if (typeof save === 'function') save(); } catch (_e) {}
          renderToolPopupTab(dlg, 'cadernos', item);
        };
      });
      body.querySelector('#jcCreateNotebookBtn').onclick = () => {
        const name = (body.querySelector('#jcNewNotebookName')?.value || '').trim();
        if (!name) return;
        st.questionNotebooks[name] = st.questionNotebooks[name] || [];
        if (!st.questionNotebooks[name].includes(fp)) st.questionNotebooks[name].push(fp);
        try { if (typeof save === 'function') save(); } catch (_e) {}
        renderToolPopupTab(dlg, 'cadernos', item);
      };
      return;
    }

    if (tab === 'anotacoes') {
      const savedNote = st.questionPersonalNotes?.[fp] || '';
      body.innerHTML = `
        <div class="jcPopupContext">
          <label class="small muted" for="jcPopupNoteArea">✏️ Seu bizu / anotação pessoal nesta questão (${esc(subj)}):</label>
          <textarea id="jcPopupNoteArea" rows="5" style="width:100%;margin-top:6px" placeholder="Escreva seu mnemônico, resumo da regra ou motivo do erro...">${esc(savedNote)}</textarea>
          <div class="meFeedbackActions" style="margin-top:8px">
            <button type="button" class="action small" id="jcPopupSaveNoteBtn">💾 Salvar anotação</button>
          </div>
        </div>
      `;
      body.querySelector('#jcPopupSaveNoteBtn').onclick = () => {
        const val = (body.querySelector('#jcPopupNoteArea')?.value || '').trim();
        st.questionPersonalNotes = st.questionPersonalNotes || {};
        if (val) st.questionPersonalNotes[fp] = val;
        else delete st.questionPersonalNotes[fp];
        const inlineInput = document.querySelector('#personalQuestionCommentInput');
        if (inlineInput) inlineInput.value = val;
        try { if (typeof save === 'function') save(); } catch (_e) {}
        if (typeof toast === 'function') toast(val ? '✏️ Anotação salva sem sair da questão!' : 'Anotação removida.');
      };
      return;
    }

    if (tab === 'historico') {
      const lastStatus = st.answeredQuestionFingerprints?.[fp] || 'ainda não registrada';
      const errEntry = Object.values(st.errors || {}).find((e) => e?.fp === fp || (e?.question && item?.statement && String(e.question).slice(0, 60) === String(item.statement).slice(0, 60)));
      const campId = getCampaignId();
      const subjScores = (st.scores || []).filter((s) => (!s.campaignId || s.campaignId === campId) && normKey(getCanonSubj(s.subject || '')) === normKey(subj));
      const sTot = subjScores.reduce((a, b) => a + Number(b.total || 0), 0);
      const sCor = subjScores.reduce((a, b) => a + Number(b.correct || 0), 0);
      const sPct = sTot ? Math.round((sCor / sTot) * 100) : null;
      body.innerHTML = `
        <div class="meErrKpis">
          <div class="meErrKpi"><b>${lastStatus === 'correct' ? '✓ Acerto' : lastStatus === 'wrong' ? '✗ Erro' : '—'}</b><span>último status</span></div>
          <div class="meErrKpi ${Number(errEntry?.misses || 0) >= 2 ? 'isHot' : ''}"><b>${Number(errEntry?.misses || 0)}x</b><span>erros nesta questão</span></div>
          <div class="meErrKpi ${sPct !== null && sPct >= 72 ? 'isOk' : ''}"><b>${sPct !== null ? `${sPct}%` : '—'}</b><span>média em ${esc(subj.split(' ')[0])}</span></div>
        </div>
        <p class="small muted" style="margin-top:10px">${sTot ? `Você já resolveu ${sTot} questões de ${esc(subj)} (${sCor} acertos).` : `Esta é uma das suas primeiras questões em ${esc(subj)}.`}</p>
      `;
    }
  }

  function openQuestionToolPopup(tab = 'invocador', forcedItem = null) {
    const item = forcedItem || getActiveQuestionItem();
    if (!item) return false;
    let dlg = document.querySelector('#jcQuestionToolPopup');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'jcQuestionToolPopup';
      dlg.className = 'jcToolPopupDialog';
      dlg.innerHTML = `
        <div class="jcToolPopupHead">
          <div>
            <div class="eyebrow">APOIO NA QUESTÃO · BATERIA PRESERVADA</div>
            <h3 style="margin:2px 0 0;font-size:1.05rem">Ferramentas da Questão</h3>
          </div>
          <button type="button" class="ghost small" id="jcCloseToolPopupBtn"><span aria-hidden="true" style="font-weight:900;margin-right:4px">&times;</span>Voltar para a questão</button>
        </div>
        <div class="jcToolPopupTabs" role="tablist">
          <button type="button" class="ghost small" data-jc-popup-tab="invocador">🧙‍♂️ Invocador</button>
          <button type="button" class="ghost small" data-jc-popup-tab="comentario">💬 Comentário</button>
          <button type="button" class="ghost small" data-jc-popup-tab="teoria">📖 Teoria &amp; Lei</button>
          <button type="button" class="ghost small" data-jc-popup-tab="cadernos">📱 Cadernos</button>
          <button type="button" class="ghost small" data-jc-popup-tab="anotacoes">✏️ Anotações</button>
          <button type="button" class="ghost small" data-jc-popup-tab="historico">📈 Histórico</button>
        </div>
        <div id="jcToolPopupBody" class="jcToolPopupBody"></div>
      `;
      document.body.appendChild(dlg);
      dlg.querySelector('#jcCloseToolPopupBtn').onclick = () => { abortPopupAiRequest(); dlg.close(); };
      dlg.addEventListener('close', abortPopupAiRequest);
      dlg.addEventListener('cancel',function(ev){ev.preventDefault();});
    }
    dlg.querySelectorAll('[data-jc-popup-tab]').forEach((b) => {
      b.onclick = () => { b.blur(); abortPopupAiRequest(); renderToolPopupTab(dlg, b.dataset.jcPopupTab, item); };
    });
    renderToolPopupTab(dlg, tab, item);
    if (!dlg.open) dlg.showModal();
    return true;
  }

  function detectToolTabFromButton(btn) {
    if (!btn) return null;
    const id = String(btn.id || '').toLowerCase();
    const txt = normKey(btn.textContent || '');
    const dataTab = normKey(btn.dataset?.tab || btn.dataset?.tool || btn.dataset?.qtab || '');
    const combined = `${id} ${txt} ${dataTab}`;
    // Nunca interceptar botões de navegação/resposta/saída/reporte da bateria
    if (/proxima|anterior|encerrar|sair|responder|branco|modo papel|reportar|corrigir|favorit|gemea|analogia|flashcard|salvar bizu|salvar no caderno/.test(combined)) {
      return null;
    }
    if (id === 'askqapinstructorbtn' || btn.hasAttribute('data-me-open-classroom') || /\binvocador\b/.test(txt)) return 'invocador';
    if (/comentario da questao/.test(txt)) return 'comentario';
    if (/teoria.*lei|\bteoria\b/.test(txt)) return 'teoria';
    if (/^cadernos$|meus cadernos/.test(txt)) return 'cadernos';
    if (/^anotacoes$|minhas anotacoes/.test(txt)) return 'anotacoes';
    if (/meu historico|^historico$/.test(txt)) return 'historico';
    return null;
  }

  // Interceptador universal em fase de captura dentro de #questionDialog:
  // impede que qualquer botão auxiliar feche #questionDialog ou redirecione para fora da bateria!
  if (!window._jcQuestionPopupInterceptorBound) {
    window._jcQuestionPopupInterceptorBound = true;
    document.addEventListener('click', (ev) => {
      const btn = ev.target?.closest?.('button, a');
      if (!btn) return;
      const qDlg = btn.closest('#questionDialog');
      if (!qDlg || !qDlg.open) return;
      const tab = detectToolTabFromButton(btn);
      if (!tab) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      openQuestionToolPopup(tab, getActiveQuestionItem());
    }, true);
  }

  window.JCMissaoElite = {
    version: 'r199',
    scoreDayKey,
    validKeyIndex,
    buildQuestionContextForPopup,
    resetForAccountChange,
    openQuestionToolPopup,
    detectToolTabFromButton,
    computeEliminationRadar,
    getTodayMissionBlocks,
    highlightEssayText,
    onViewEnhanced,
    onSimuladoQuestionRendered,
    onTimedSimuladoFinished,
    openReportQuestionDialog,
  };


  // =========================================================================
  // r202: Diagnóstico de Erro ("Onde meu raciocínio quebrou?") + Lei Seca 1-3-7d
  // =========================================================================
  function getActiveStateRef() {
    try { return typeof state !== 'undefined' ? state : window.state; } catch { return window.state; }
  }

  async function callAssistenteJSONOrText(promptText, modeLabel = 'explicacao') {
    const session = typeof validSession === 'function' ? await validSession() : null;
    if (!session || !session.access_token) {
      throw new Error('Entre na sua conta para usar a IA neste recurso.');
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('Sem internet no momento. Verifique sua conexão.');
    }
    const st = getActiveStateRef() || {};
    const camp = typeof activeCampaign === 'function' ? activeCampaign() : null;
    const url = (typeof SUPABASE_URL !== 'undefined' ? SUPABASE_URL : 'https://jybislbbblyjsrcdegjt.supabase.co') + '/functions/v1/assistente-pmpe';
    const headers = typeof authHeaders === 'function'
      ? authHeaders(session.access_token)
      : { 'Authorization': `Bearer ${session.access_token}`, 'Content-Type': 'application/json' };

    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const tId = ctrl ? setTimeout(() => ctrl.abort(), 45000) : null;
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers,
        signal: ctrl ? ctrl.signal : undefined,
        body: JSON.stringify({
          question: promptText,
          context: '',
          mode: modeLabel,
          campaign_id: camp?.dbId || null,
          campaign: camp?.name || 'Concurso',
          document_titles: []
        })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = typeof classifyAssistantErrorMessage === 'function'
          ? classifyAssistantErrorMessage(null, resp.status, data)
          : (data?.error || `Erro HTTP ${resp.status}`);
        throw new Error(msg);
      }
      const raw = String(data?.answer || '').trim();
      if (!raw) throw new Error('A IA retornou uma resposta vazia. Tente novamente.');
      return { answer: raw, provider: data?.provider || 'ia' };
    } finally {
      if (tId) clearTimeout(tId);
    }
  }

  window.requestErrorDiagnosisFromAI = async function ({
    question,
    options = [],
    chosenIndex = null,
    chosenText = '',
    correctIndex = null,
    correctText = '',
    errorKey = '',
    topic = '',
    subject = '',
    targetEl = null,
    triggerBtn = null
  }) {
    const st = getActiveStateRef();
    if (!st) return;
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.dataset.origText = triggerBtn.textContent;
      triggerBtn.textContent = '⏳ Analisando seu raciocínio...';
    }
    if (targetEl) {
      targetEl.innerHTML = '<div class="small muted" style="padding:8px 10px;border-radius:10px;background:rgba(14,34,56,.65);border:1px solid rgba(56,189,248,.25);margin-top:8px">🧠 Analisando exatamente onde seu raciocínio quebrou...</div>';
    }

    try {
      const chosenLetter = Number.isInteger(chosenIndex) ? String.fromCharCode(65 + chosenIndex) : '';
      const correctLetter = Number.isInteger(correctIndex) ? String.fromCharCode(65 + correctIndex) : '';
      const chosenFull = chosenText || (Number.isInteger(chosenIndex) ? options[chosenIndex] : '') || 'Alternativa marcada pelo aluno';
      const correctFull = correctText || (Number.isInteger(correctIndex) ? options[correctIndex] : '') || 'Gabarito oficial';
      const optsBlock = Array.isArray(options) && options.length
        ? options.map((o, idx) => `${String.fromCharCode(65 + idx)}) ${o}`).join('\n')
        : '';

      const prompt = [
        `Você é um mentor especialista em concursos públicos.`,
        `O aluno errou a seguinte questão${subject ? ` de ${subject}` : ''}${topic ? ` (${topic})` : ''}:`,
        `ENUNCIADO: ${String(question || '').slice(0, 1400)}`,
        optsBlock ? `ALTERNATIVAS:\n${optsBlock}` : '',
        `RESPOSTA QUE O ALUNO MARCOU (ERRADA): ${chosenLetter ? chosenLetter + ') ' : ''}${chosenFull}`,
        `GABARITO CORRETO: ${correctLetter ? correctLetter + ') ' : ''}${correctFull}`,
        ``,
        `Responda de forma direta e objetiva (máximo 5 linhas) usando exatamente estas 2 partes:`,
        `1) Onde o raciocínio quebrou: explique em 1-2 frases qual pegadinha ou erro conceitual levou à alternativa marcada.`,
        `2) Regra de ouro: 1 frase curta para nunca mais errar esse ponto.`
      ].filter(Boolean).join('\n');

      const res = await callAssistenteJSONOrText(prompt, 'explicacao');
      const diagnosisText = res.answer;

      // Salvar no Caderno de Erros (state.errors)
      st.errors = st.errors || {};
      let targetKey = errorKey && st.errors[errorKey] ? errorKey : '';
      if (!targetKey && question && typeof findMatchingErrorKey === 'function') {
        const fakeQ = { statement: question, subject, topic, options, correct_index: correctIndex };
        const cand = findMatchingErrorKey(fakeQ, null);
        if (st.errors[cand]) targetKey = cand;
      }
      if (targetKey && st.errors[targetKey]) {
        st.errors[targetKey].aiDiagnosis = {
          text: diagnosisText,
          chosenText: chosenFull,
          createdAt: new Date().toISOString(),
          provider: res.provider
        };
      }

      if (typeof save === 'function') save();
      if (typeof renderErrorNotebook === 'function') renderErrorNotebook();
      if (typeof cloudSession !== 'undefined' && cloudSession && navigator.onLine && typeof pushCloudState === 'function') {
        pushCloudState().catch(() => {});
      }

      if (targetEl) {
        targetEl.innerHTML = `<div style="margin-top:8px;padding:10px 12px;border-radius:10px;background:rgba(14,34,56,.82);border:1px solid rgba(56,189,248,.38);font-size:.86rem;line-height:1.5;color:#e2e8f0"><div style="font-weight:800;color:#7dd3fc;margin-bottom:4px">🧠 Onde seu raciocínio quebrou (salvo no Caderno de Erros):</div><div style="white-space:pre-line">${escHtml(diagnosisText)}</div></div>`;
      }
      if (typeof toast === 'function') toast('🧠 Diagnóstico salvo no seu Caderno de Erros!');
    } catch (err) {
      const msg = String(err?.message || 'Não foi possível analisar agora.');
      if (targetEl) {
        targetEl.innerHTML = `<div class="small" style="margin-top:8px;padding:8px 10px;border-radius:8px;background:rgba(239,68,68,.14);border:1px solid rgba(239,68,68,.35);color:#fca5a5">${escHtml(msg)}</div>`;
      }
      if (typeof toast === 'function') toast(msg);
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = triggerBtn.dataset.origText || '🧠 Onde meu raciocínio quebrou? (IA)';
      }
    }
  };

  // =========================================================================
  // MÓDULO B: Lei Seca Prática (Caso do Dia a Dia + Revisão 1d, 3d, 7d)
  // =========================================================================
  function getLeiSecaCards() {
    const st = getActiveStateRef();
    if (!st) return [];
    if (!Array.isArray(st.leiSecaCards)) st.leiSecaCards = [];
    const cid = st.activeCampaignId || 'pmpe';
    return st.leiSecaCards.filter(c => !c.campaignId || c.campaignId === cid);
  }

  function leiSecaStepStatus(card, stepDays, key) {
    if (card?.schedule?.[key]) return 'done';
    const createdMs = Date.parse(card?.createdAt || 0);
    if (!Number.isFinite(createdMs)) return 'future';
    const dueMs = createdMs + stepDays * 86400000;
    return Date.now() >= dueMs ? 'due' : 'future';
  }

  window.getDueLeiSecaReviews = function () {
    const cards = getLeiSecaCards();
    const out = [];
    const steps = [
      { key: 'd1', days: 1, label: '1 dia' },
      { key: 'd3', days: 3, label: '3 dias' },
      { key: 'd7', days: 7, label: '7 dias' }
    ];
    for (const card of cards) {
      const createdMs = Date.parse(card?.createdAt || 0);
      if (!Number.isFinite(createdMs)) continue;
      for (const s of steps) {
        if (!card?.schedule?.[s.key] && Date.now() >= createdMs + s.days * 86400000) {
          out.push({ kind: 'leiseca', card, stepKey: s.key, d: s.days, stepLabel: s.label, key: `leiseca-${card.id}-${s.key}` });
          break; // exibe o próximo marco vencido do card por vez
        }
      }
    }
    return out;
  };

  window.markLeiSecaCheckpoint = function (cardId, stepKey) {
    const st = getActiveStateRef();
    if (!st || !Array.isArray(st.leiSecaCards)) return;
    const card = st.leiSecaCards.find(c => c.id === cardId);
    if (!card) return;
    card.schedule = card.schedule || { d1: false, d3: false, d7: false };
    card.schedule[stepKey] = true;
    card.lastReviewedAt = new Date().toISOString();
    if (typeof save === 'function') save();
    renderLeiSecaCardsList();
    if (typeof renderReviews === 'function') renderReviews();
    if (typeof renderNotifications === 'function') renderNotifications();
    if (typeof cloudSession !== 'undefined' && cloudSession && navigator.onLine && typeof pushCloudState === 'function') {
      pushCloudState().catch(() => {});
    }
    if (typeof toast === 'function') toast(`⚖️ Revisão de ${stepKey.replace('d', '')} dia(s) da Lei Seca registrada!`);
  };

  function parseLeiSecaAIResponse(raw, refText) {
    const cleaned = String(raw || '').trim();
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        if (parsed && (parsed.caso_pratico || parsed.pergunta)) {
          return {
            casoPratico: String(parsed.caso_pratico || '').trim(),
            pegadinha: String(parsed.pegadinha || '').trim(),
            pergunta: String(parsed.pergunta || '').trim(),
            resposta: String(parsed.resposta || '').trim()
          };
        }
      } catch {}
    }
    // Fallback por marcadores de texto
    const extractSection = (labelRegex, nextRegex) => {
      const m = cleaned.match(new RegExp(labelRegex + '\\s*[:\\-]?\\s*([\\s\\S]*?)(?=' + nextRegex + '|$)', 'i'));
      return m ? m[1].trim() : '';
    };
    const casoPratico = extractSection('caso[_\\s]?pr[aá]tico', 'pegadinha|pergunta|resposta') || cleaned.slice(0, 420);
    const pegadinha = extractSection('pegadinha(?:\\s+da\\s+banca)?', 'pergunta|resposta') || 'Confira prazos, exceções e palavras absolutas ("sempre", "nunca", "salvo").';
    const pergunta = extractSection('pergunta(?:\\s+de\\s+revis[aã]o)?', 'resposta') || `Qual é a regra central de ${refText}?`;
    const resposta = extractSection('resposta', '$') || cleaned.slice(0, 300);
    return { casoPratico, pegadinha, pergunta, resposta };
  }

  function renderLeiSecaCardsList() {
    const root = document.getElementById('leiSecaCardsList');
    if (!root) return;
    const cards = [...getLeiSecaCards()].sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
    if (!cards.length) {
      root.innerHTML = '<div class="empty">Nenhum artigo salvo ainda. Cole ou digite um artigo acima para gerar um caso prático do dia a dia e agendar revisões automáticas em 1, 3 e 7 dias.</div>';
      return;
    }
    root.innerHTML = cards.map(c => {
      const badges = [
        { key: 'd1', days: 1, label: '1d' },
        { key: 'd3', days: 3, label: '3d' },
        { key: 'd7', days: 7, label: '7d' }
      ].map(s => {
        const stt = leiSecaStepStatus(c, s.days, s.key);
        const bg = stt === 'done' ? 'rgba(16,185,129,.2)' : stt === 'due' ? 'rgba(245,158,11,.22)' : 'rgba(148,163,184,.14)';
        const col = stt === 'done' ? '#6ee7b7' : stt === 'due' ? '#fcd34d' : '#94a3b8';
        const icon = stt === 'done' ? '✓ ' : stt === 'due' ? '⏰ ' : '';
        return `<span class="tag" style="background:${bg};color:${col};font-size:.72rem">${icon}${s.label}</span>`;
      }).join('');

      const nextDue = [{ key: 'd1', days: 1 }, { key: 'd3', days: 3 }, { key: 'd7', days: 7 }]
        .find(s => !c?.schedule?.[s.key]);

      return `<div class="notebookItem" style="display:grid;gap:8px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <div>
            <b style="font-size:.98rem">${escHtml(c.ref)}</b>
            <div class="small muted">${escHtml(c.subject || 'Legislação')} · criado em ${new Date(c.createdAt).toLocaleDateString('pt-BR')}</div>
          </div>
          <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap">${badges}</div>
        </div>
        <div style="padding:8px 10px;border-radius:8px;background:rgba(14,34,56,.6);border:1px solid rgba(56,189,248,.22);font-size:.86rem;line-height:1.48">
          <b style="color:#7dd3fc">💡 Caso do dia a dia:</b> ${escHtml(c.casoPratico)}
        </div>
        ${c.pegadinha ? `<div class="small" style="color:#fcd34d"><b>⚠️ Pegadinha de banca:</b> ${escHtml(c.pegadinha)}</div>` : ''}
        <div style="padding:8px 10px;border-radius:8px;background:rgba(15,23,42,.55);border:1px dashed rgba(148,163,184,.3);font-size:.86rem">
          <div><b>❓ Revisão ativa:</b> ${escHtml(c.pergunta)}</div>
          <div class="leiSecaAns" hidden style="margin-top:6px;padding-top:6px;border-top:1px dashed rgba(148,163,184,.25);color:#6ee7b7"><b>✓ Resposta:</b> ${escHtml(c.resposta)}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button type="button" class="ghost small" data-leiseca-toggle style="width:auto;padding:5px 10px">👁️ Ver resposta</button>
          ${nextDue ? `<button type="button" class="action small" data-leiseca-check="${escHtml(c.id)}" data-leiseca-step="${nextDue.key}" style="width:auto;padding:5px 12px">✓ Marcar revisão ${nextDue.days}d</button>` : '<span class="tag" style="color:#6ee7b7">🏆 Ciclo 1-3-7d concluído</span>'}
          <button type="button" class="ghost small" data-leiseca-del="${escHtml(c.id)}" style="width:auto;padding:5px 10px;color:#fca5a5">Excluir</button>
        </div>
      </div>`;
    }).join('');

    root.querySelectorAll('[data-leiseca-toggle]').forEach(btn => {
      btn.onclick = () => {
        const ans = btn.closest('.notebookItem')?.querySelector('.leiSecaAns');
        if (!ans) return;
        ans.hidden = !ans.hidden;
        btn.textContent = ans.hidden ? '👁️ Ver resposta' : '🙈 Ocultar resposta';
      };
    });
    root.querySelectorAll('[data-leiseca-check]').forEach(btn => {
      btn.onclick = () => window.markLeiSecaCheckpoint(btn.dataset.leisecaCheck, btn.dataset.leisecaStep);
    });
    root.querySelectorAll('[data-leiseca-del]').forEach(btn => {
      btn.onclick = () => {
        const st = getActiveStateRef();
        if (!st || !Array.isArray(st.leiSecaCards)) return;
        st.leiSecaCards = st.leiSecaCards.filter(x => x.id !== btn.dataset.leisecaDel);
        if (typeof save === 'function') save();
        renderLeiSecaCardsList();
        if (typeof renderReviews === 'function') renderReviews();
        if (typeof cloudSession !== 'undefined' && cloudSession && navigator.onLine && typeof pushCloudState === 'function') {
          pushCloudState().catch(() => {});
        }
        if (typeof toast === 'function') toast('Artigo removido da Lei Seca Prática.');
      };
    });
  }

  function activateStudyTabById(tabKey) {
    const studyEl = document.getElementById('study');
    if (!studyEl) return;
    studyEl.querySelectorAll('.studyTab[data-study]').forEach(b => b.classList.toggle('active', b.dataset.study === tabKey));
    studyEl.querySelectorAll('.studyPanel').forEach(p => p.classList.toggle('active', p.id === tabKey));
  }

  function initLeiSecaStudyPanel() {
    const studyEl = document.getElementById('study');
    const tabsBar = studyEl?.querySelector('.studyTabs');
    if (!studyEl || !tabsBar) return;

    if (!tabsBar.querySelector('[data-study="leiseca"]')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'studyTab';
      btn.dataset.study = 'leiseca';
      btn.textContent = '⚖️ Lei Seca 1-3-7d';
      tabsBar.appendChild(btn);
      btn.addEventListener('click', () => {
        activateStudyTabById('leiseca');
        renderLeiSecaCardsList();
      });
    }

    if (!document.getElementById('leiseca')) {
      const panel = document.createElement('div');
      panel.className = 'studyPanel';
      panel.id = 'leiseca';
      panel.innerHTML = `
        <div class="card" style="margin-bottom:12px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
            <div>
              <h3 style="margin:0">⚖️ Lei Seca Prática + Revisão 1-3-7 dias</h3>
              <p class="small muted" style="margin:3px 0 0">A IA traduz o artigo em um caso real do dia a dia, aponta a pegadinha da banca e agenda perguntas em 1, 3 e 7 dias na Sala de Revisão.</p>
            </div>
          </div>
          <div class="noteForm">
            <input id="leiSecaRefInput" placeholder="Ex.: Art. 5º, XI da CF/88 ou Art. 15 do Estatuto do Desarmamento">
            <input id="leiSecaSubjectInput" placeholder="Disciplina (ex.: Direito Constitucional, Legislação Extravagante)">
            <textarea id="leiSecaTextInput" placeholder="Cole aqui o texto do artigo (opcional — se colar, a IA usa o texto exato da lei)..." style="min-height:80px"></textarea>
            <button type="button" class="action" id="leiSecaGenerateBtn">⚡ Gerar Caso Prático + Agendar 1-3-7d (IA)</button>
          </div>
        </div>
        <div id="leiSecaCardsList" class="list"></div>
      `;
      studyEl.appendChild(panel);

      const genBtn = panel.querySelector('#leiSecaGenerateBtn');
      genBtn.addEventListener('click', async () => {
        const ref = panel.querySelector('#leiSecaRefInput').value.trim();
        const subject = panel.querySelector('#leiSecaSubjectInput').value.trim() || 'Legislação / Lei Seca';
        const articleText = panel.querySelector('#leiSecaTextInput').value.trim();
        if (ref.length < 3 && articleText.length < 10) {
          if (typeof toast === 'function') toast('Informe o artigo (ex.: Art. 5º, XI da CF) ou cole o texto da lei.');
          return;
        }
        const labelRef = ref || articleText.slice(0, 55) + '...';
        genBtn.disabled = true;
        const origTxt = genBtn.textContent;
        genBtn.textContent = '⏳ Criando caso prático e agendando 1-3-7d...';

        try {
          const prompt = [
            `Você é um professor de Direito para concursos brasileiros.`,
            `Artigo/Norma: ${labelRef} (${subject}).`,
            articleText ? `Texto exato do artigo:\n${articleText.slice(0, 1800)}` : '',
            ``,
            `Crie um estudo ativo de Lei Seca respondendo SOMENTE em JSON válido com estas 4 chaves:`,
            `{`,
            `  "caso_pratico": "Um exemplo curto do dia a dia (2 a 4 linhas) mostrando como esse artigo funciona na prática.",`,
            `  "pegadinha": "O que as bancas costumam trocar nesse artigo (1 frase).",`,
            `  "pergunta": "Uma pergunta direta de revisão ativa para testar se o aluno lembrou a regra/exceção.",`,
            `  "resposta": "A resposta objetiva e completa da pergunta."`,
            `}`
          ].filter(Boolean).join('\n');

          const res = await callAssistenteJSONOrText(prompt, 'resumo');
          const parsed = parseLeiSecaAIResponse(res.answer, labelRef);
          const st = getActiveStateRef();
          if (!st) return;
          const cid = st.activeCampaignId || 'pmpe';
          st.leiSecaCards = Array.isArray(st.leiSecaCards) ? st.leiSecaCards : [];
          const newCard = {
            id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `leiseca-${Date.now()}`,
            campaignId: cid,
            ref: labelRef,
            subject,
            articleText,
            casoPratico: parsed.casoPratico,
            pegadinha: parsed.pegadinha,
            pergunta: parsed.pergunta,
            resposta: parsed.resposta,
            createdAt: new Date().toISOString(),
            schedule: { d1: false, d3: false, d7: false }
          };
          st.leiSecaCards.push(newCard);

          // Também adiciona nos Flashcards customizados do portal
          st.customFlashcardsByCampaign = st.customFlashcardsByCampaign || {};
          const arr = Array.isArray(st.customFlashcardsByCampaign[cid]) ? st.customFlashcardsByCampaign[cid] : [];
          arr.push([subject, `${labelRef}: ${parsed.pergunta}`, `${parsed.resposta}\n\n💡 Caso prático: ${parsed.casoPratico}`]);
          st.customFlashcardsByCampaign[cid] = arr;

          if (typeof save === 'function') save();
          panel.querySelector('#leiSecaRefInput').value = '';
          panel.querySelector('#leiSecaTextInput').value = '';
          renderLeiSecaCardsList();
          if (typeof renderFlashcards === 'function') renderFlashcards();
          if (typeof renderReviews === 'function') renderReviews();
          if (typeof cloudSession !== 'undefined' && cloudSession && navigator.onLine && typeof pushCloudState === 'function') {
            pushCloudState().catch(() => {});
          }
          if (typeof toast === 'function') toast('⚖️ Caso prático criado, salvo nos Flashcards e agendado para 1d, 3d e 7d!');
        } catch (err) {
          if (typeof toast === 'function') toast(String(err?.message || 'Erro ao gerar Lei Seca Prática.'));
        } finally {
          genBtn.disabled = false;
          genBtn.textContent = origTxt;
        }
      });
    }
    renderLeiSecaCardsList();
  }

  // Conecta na renderização da view 'study'
  const _origOnViewEnhanced = onViewEnhanced;
  onViewEnhanced = function (viewId) {
    _origOnViewEnhanced(viewId);
    if (viewId === 'study') {
      initLeiSecaStudyPanel();
    }
  };
  if (window.MissaoElite) {
    window.MissaoElite.onViewEnhanced = onViewEnhanced;
    window.MissaoElite.initLeiSecaStudyPanel = initLeiSecaStudyPanel;
  }


  // =========================================================================
  // r203: Skeleton Loader helper + Tooltips modernos
  // =========================================================================
  window.jcSkeletonHtml = function (count = 2) {
    const n = Math.max(1, Math.min(6, Number(count) || 2));
    return `<div class="jcSkeletonStack" aria-busy="true" aria-label="Carregando conteúdo">${Array.from({ length: n }, () => `
      <div class="jcSkeletonCard">
        <div class="jcSkeletonLine lg"></div>
        <div class="jcSkeletonLine md"></div>
        <div class="jcSkeletonLine sm"></div>
      </div>`).join('')}</div>`;
  };

  function applyModernTooltips() {
    const fixedTips = [
      ['#syncDot', 'Status da sincronização na nuvem'],
      ['#openSettings', 'Configurar meta diária, dias e lembretes'],
      ['#openNotifications', 'Central de avisos e revisões pendentes'],
      ['#openAccount', 'Conta, senha, backup e sair']
    ];
    for (const [sel, tip] of fixedTips) {
      const el = document.querySelector(sel);
      if (el && !el.getAttribute('data-tooltip')) el.setAttribute('data-tooltip', tip);
    }
    document.querySelectorAll('button[title], [role="button"][title], .planItem[title], .syncDot[title]').forEach(el => {
      const t = (el.getAttribute('title') || '').trim();
      if (t && !el.getAttribute('data-tooltip')) {
        el.setAttribute('data-tooltip', t);
        el.removeAttribute('title'); // evita tooltip duplo lento do navegador
      }
    });
  }

  // Substitui o loading de texto simples do diagnóstico de erro pelo Skeleton Loader
  const _origDiag = window.requestErrorDiagnosisFromAI;
  if (typeof _origDiag === 'function') {
    window.requestErrorDiagnosisFromAI = async function (opts) {
      if (opts?.targetEl && typeof window.jcSkeletonHtml === 'function') {
        opts.targetEl.innerHTML = `<div style="margin-top:8px">${window.jcSkeletonHtml(1)}</div>`;
      }
      return _origDiag(opts);
    };
  }

  const _origViewR203 = onViewEnhanced;
  onViewEnhanced = function (viewId) {
    _origViewR203(viewId);
    applyModernTooltips();
  };
  if (window.MissaoElite) {
    window.MissaoElite.onViewEnhanced = onViewEnhanced;
    window.MissaoElite.applyModernTooltips = applyModernTooltips;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      const activeId = document.querySelector('.view.active')?.id || 'today';
      onViewEnhanced(activeId);
    });
  } else {
    const activeId = document.querySelector('.view.active')?.id || 'today';
    setTimeout(() => onViewEnhanced(activeId), 40);
  }
})();


/* ==================== r205: UX, Micro-interações, Login Último Usado & Regra do Pico-Fim ==================== */
(function initR205UXAndPeakEnd() {
  if (window.__jcR205Loaded) return;
  window.__jcR205Loaded = true;

  // 1. Estilos r205 (Pulsar para confirmar, backdrop de modais, efeito elástico, badge Último usado, modal Pico-Fim)
  const styleId = 'jc-r205-styles';
  if (!document.getElementById(styleId)) {
    const st = document.createElement('style');
    st.id = styleId;
    st.textContent = `
      /* Etiqueta "Último usado" na tela de login */
      .jc-fitts-btn { display: inline-flex; align-items: center; justify-content: center; gap: 10px; position: relative; }
      .jcLastUsedBadge {
        font-size: 0.72rem;
        font-weight: 700;
        letter-spacing: 0.02em;
        padding: 2px 8px;
        border-radius: 999px;
        background: rgba(89, 230, 255, 0.18);
        color: #7eeeff;
        border: 1px solid rgba(89, 230, 255, 0.42);
      }

      /* Pulsar para confirmar (sem atrasar resposta do clique) */
      @keyframes jcPulseConfirm {
        0%   { transform: scale(1); box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.55); }
        45%  { transform: scale(1.03); box-shadow: 0 0 0 8px rgba(34, 197, 94, 0); }
        100% { transform: scale(1); box-shadow: 0 0 0 0 rgba(34, 197, 94, 0); }
      }
      .jc-pulse-confirm {
        animation: jcPulseConfirm 0.42s cubic-bezier(0.34, 1.56, 0.64, 1);
      }

      /* Efeito elástico suave em checkboxes e switches */
      input[type="checkbox"], .switch, .toggle {
        transition: transform 0.22s cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      input[type="checkbox"]:active { transform: scale(0.88); }

      /* Escurecer e desfocar o fundo em modais/diálogos para foco */
      dialog::backdrop, .modalBackdrop, .jcPeakEndBackdrop {
        background: rgba(4, 8, 18, 0.76) !important;
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
      }

      /* Entrada em sequência discreta nos cards da aba ativa */
      @keyframes jcCardRise {
        from { opacity: 0; transform: translateY(8px); }
        to   { opacity: 1; transform: translateY(0); }
      }
      .view.active .jc-stagger-in {
        animation: jcCardRise 0.24s cubic-bezier(0.22, 1, 0.36, 1) both;
      }

      /* Uso frequente: abas e menus principais abrem instantaneamente (< 40ms) */
      .tabs .tab, #campaignBtn, #notificationBtn {
        transition: color 0.04s linear, background-color 0.04s linear, border-color 0.04s linear !important;
      }

      /* Modal Pico-Fim (Conclusão de Simulado / Revisão) */
      .jcPeakEndBackdrop {
        position: fixed;
        inset: 0;
        z-index: 9999;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        animation: jcFadeInFast 0.18s ease-out;
      }
      @keyframes jcFadeInFast { from { opacity: 0; } to { opacity: 1; } }
      .jcPeakEndCard {
        width: min(460px, 100%);
        background: linear-gradient(165deg, rgba(16, 26, 48, 0.98), rgba(9, 15, 30, 0.99));
        border: 1px solid rgba(89, 230, 255, 0.32);
        border-radius: 20px;
        padding: 24px 22px;
        box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
        color: #eef5ff;
        text-align: center;
        animation: jcPeakPop 0.32s cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      @keyframes jcPeakPop {
        from { opacity: 0; transform: scale(0.92) translateY(12px); }
        to   { opacity: 1; transform: scale(1) translateY(0); }
      }
      .jcPeakEndIcon {
        width: 60px; height: 60px; margin: 0 auto 12px;
        border-radius: 16px;
        display: grid; place-items: center;
        font-size: 1.8rem;
        background: rgba(34, 197, 94, 0.14);
        border: 1px solid rgba(34, 197, 94, 0.4);
      }
      .jcPeakEndStats {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 8px;
        margin: 16px 0 18px;
      }
      .jcPeakEndStat {
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 12px;
        padding: 10px 6px;
      }
      .jcPeakEndStat strong { display: block; font-size: 1.2rem; color: #7eeeff; }
      .jcPeakEndStat span { font-size: 0.74rem; color: #9fb2cc; }
      .jcPeakEndActions { display: flex; flex-direction: column; gap: 8px; }
      .jcPeakEndActions .action { min-height: 46px; width: 100%; }
    `;
    document.head.appendChild(st);
  }

  // 2. Login: etiqueta "Último usado"
  const AUTH_METHOD_KEY = 'jc_last_auth_method';
  function syncLastAuthBadge() {
    let last = '';
    try { last = localStorage.getItem(AUTH_METHOD_KEY) || ''; } catch (_) {}
    const bEmail = document.getElementById('jcBadgeEmail');
    const bGuest = document.getElementById('jcBadgeGuest');
    if (bEmail) bEmail.hidden = last !== 'email';
    if (bGuest) bGuest.hidden = last !== 'guest';
  }
  syncLastAuthBadge();

  document.addEventListener('submit', (ev) => {
    if (ev.target && ev.target.id === 'gateAuthForm') {
      try { localStorage.setItem(AUTH_METHOD_KEY, 'email'); } catch (_) {}
      syncLastAuthBadge();
    }
  }, true);

  document.addEventListener('click', (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
    if (!btn) return;
    if (btn.id === 'guestAccess') {
      try { localStorage.setItem(AUTH_METHOD_KEY, 'guest'); } catch (_) {}
      syncLastAuthBadge();
    }
    // 3. Pulsar para confirmar em botões de ação principais
    if (btn.classList.contains('action') && !btn.disabled) {
      btn.classList.remove('jc-pulse-confirm');
      void btn.offsetWidth;
      btn.classList.add('jc-pulse-confirm');
    }
  }, true);

  // 4. Números rolando para KPIs numéricos
  function animateValue(el, target, suffix) {
    if (!el || el.dataset.jcAnimVal === String(target)) return;
    el.dataset.jcAnimVal = String(target);
    const start = 0;
    const dur = 360;
    const t0 = performance.now();
    function step(now) {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      const val = Math.round(start + (target - start) * eased);
      el.textContent = val + (suffix || '');
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function enhanceVisibleCards() {
    const active = document.querySelector('.view.active');
    if (!active) return;
    const cards = active.querySelectorAll(':scope > .card, :scope > .grid > .card');
    cards.forEach((c, idx) => {
      if (idx < 8 && !c.classList.contains('jc-stagger-in')) {
        c.style.animationDelay = `${idx * 28}ms`;
        c.classList.add('jc-stagger-in');
      }
    });
    active.querySelectorAll('[data-kpi-num]').forEach(el => {
      const raw = Number(el.getAttribute('data-kpi-num'));
      if (Number.isFinite(raw) && raw >= 0) animateValue(el, raw, el.getAttribute('data-kpi-suffix') || '');
    });
  }

  // 5. Regra do Pico-Fim: tela de conclusão para sessões de estudo/revisão/simulado
  window.jcShowPeakEndModal = function jcShowPeakEndModal(opts = {}) {
    const prev = document.getElementById('jcPeakEndModal');
    if (prev) prev.remove();

    const title = opts.title || 'Bloco concluído!';
    const subtitle = opts.subtitle || 'Você fechou mais uma etapa da sua jornada.';
    const icon = opts.icon || '🏆';
    const stat1 = opts.stat1 || { value: '100%', label: 'Concluído' };
    const stat2 = opts.stat2 || { value: '+25 XP', label: 'Progresso' };
    const stat3 = opts.stat3 || { value: 'Ativa', label: 'Ofensiva' };
    const primaryLabel = opts.primaryLabel || 'Continuar jornada';
    const secondaryLabel = opts.secondaryLabel || 'Fechar';

    const wrap = document.createElement('div');
    wrap.id = 'jcPeakEndModal';
    wrap.className = 'jcPeakEndBackdrop';
    wrap.innerHTML = `
      <div class="jcPeakEndCard" role="dialog" aria-modal="true" aria-labelledby="jcPeakTitle">
        <div class="jcPeakEndIcon">${icon}</div>
        <h2 id="jcPeakTitle" style="margin:0 0 6px;font-size:1.35rem">${title}</h2>
        <p class="muted" style="margin:0;font-size:0.92rem">${subtitle}</p>
        <div class="jcPeakEndStats">
          <div class="jcPeakEndStat"><strong>${stat1.value}</strong><span>${stat1.label}</span></div>
          <div class="jcPeakEndStat"><strong>${stat2.value}</strong><span>${stat2.label}</span></div>
          <div class="jcPeakEndStat"><strong>${stat3.value}</strong><span>${stat3.label}</span></div>
        </div>
        <div class="jcPeakEndActions">
          <button type="button" class="action" id="jcPeakPrimaryBtn">${primaryLabel}</button>
          <button type="button" class="ghost" id="jcPeakCloseBtn">${secondaryLabel}</button>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);

    const close = () => wrap.remove();
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
    wrap.querySelector('#jcPeakCloseBtn').addEventListener('click', close);
    wrap.querySelector('#jcPeakPrimaryBtn').addEventListener('click', () => {
      close();
      if (typeof opts.onPrimary === 'function') opts.onPrimary();
    });
  };

  // Observa conclusão de revisões na aba Hoje (#reviewList) para disparar Pico-Fim quando zerar após responder
  let hadReviewsBefore = false;
  let peakEndShownThisSession = false;
  let _revObsRaf = 0;
  const reviewObs = new MutationObserver(() => { if (_revObsRaf) return; _revObsRaf = requestAnimationFrame(() => { _revObsRaf = 0;
    const rev = document.getElementById('reviewList');
    if (!rev) return;
    const cards = rev.querySelectorAll('.reviewItem, .questionCard, button[data-review-id]');
    if (cards.length > 0) {
      hadReviewsBefore = true;
      peakEndShownThisSession = false;
    } else if (hadReviewsBefore && !peakEndShownThisSession && /nenhuma revis[ãa]o|em dia|conclu[íi]d/i.test(rev.textContent || '')) {
      peakEndShownThisSession = true;
      hadReviewsBefore = false;
      window.jcShowPeakEndModal({
        icon: '🔥',
        title: 'Revisões do dia em dia!',
        subtitle: 'Você zerou a fila de revisões pendentes de hoje.',
        stat1: { value: '0', label: 'Pendências' },
        stat2: { value: '1-3-7d', label: 'Ciclo ativo' },
        stat3: { value: 'Firme', label: 'Constância' },
        primaryLabel: 'Ir para Questões',
        onPrimary: () => {
          const tab = document.querySelector('.tab[data-view="report"], .tab[data-tab="report"]');
          if (tab) tab.click();
        }
      });
    }
  }); });
  const revRoot = document.getElementById('reviewList');
  if (revRoot) reviewObs.observe(revRoot, { childList: true, subtree: true });

  const prevOnView = window.MissaoElite && window.MissaoElite.onViewEnhanced;
  if (typeof prevOnView === 'function') {
    window.MissaoElite.onViewEnhanced = function (viewId) {
      prevOnView(viewId);
      enhanceVisibleCards();
    };
  }
  enhanceVisibleCards();
})();


/* ==================== r206: Velocidade de Clique (<40ms), KPIs Rolando, Pílula Mobile, Von Restorff & Pico-Fim Completo ==================== */
(function initR206SpeedAndPolish() {
  if (window.__jcR206Loaded) return;
  window.__jcR206Loaded = true;

  const styleId = 'jc-r206-styles';
  if (!document.getElementById(styleId)) {
    const st = document.createElement('style');
    st.id = styleId;
    st.textContent = `
      /* 1. Velocidade de clique e zero atraso de toque no mobile */
      button, a, [role="button"], .tab, .planItem, input, select, summary {
        touch-action: manipulation;
        -webkit-tap-highlight-color: transparent;
      }
      button:active, [role="button"]:active, .tab:active {
        transform: scale(0.97);
        transition: transform 0.04s linear !important;
      }

      /* 2. Desfoque suave ao trocar estado de ícone */
      @keyframes jcIconBlurSwap {
        0%   { filter: blur(3px); opacity: 0.45; transform: scale(0.85); }
        100% { filter: blur(0); opacity: 1; transform: scale(1); }
      }
      .jc-icon-blur-swap {
        animation: jcIconBlurSwap 0.22s ease-out;
      }

      /* 3. Destaque Von Restorff na primeira missão pendente do dia */
      .jc-von-restorff {
        border-color: rgba(89, 230, 255, 0.48) !important;
        box-shadow: 0 0 0 1px rgba(89, 230, 255, 0.18), 0 8px 24px rgba(14, 165, 233, 0.12);
        position: relative;
      }
      .jc-von-restorff::after {
        content: 'Prioridade';
        position: absolute;
        top: 8px;
        right: 10px;
        font-size: 0.68rem;
        font-weight: 700;
        letter-spacing: 0.03em;
        padding: 2px 7px;
        border-radius: 999px;
        background: rgba(89, 230, 255, 0.16);
        color: #7eeeff;
        border: 1px solid rgba(89, 230, 255, 0.35);
        pointer-events: none;
      }

      /* 4. Barra de navegação mobile estilo pílula flutuante que encolhe ao rolar */
      @media (max-width: 768px) {
        nav.tabs {
          position: sticky;
          top: 8px;
          z-index: 60;
          margin: 8px 10px 12px;
          padding: 6px 8px;
          border-radius: 999px;
          background: rgba(11, 18, 34, 0.86);
          border: 1px solid rgba(126, 238, 255, 0.18);
          backdrop-filter: blur(12px);
          -webkit-backdrop-filter: blur(12px);
          box-shadow: 0 10px 30px rgba(0, 0, 0, 0.38);
          transition: padding 0.18s ease, transform 0.18s ease, background-color 0.18s ease;
        }
        nav.tabs.jc-tabs-compact {
          padding: 4px 6px;
          transform: scale(0.97);
          background: rgba(11, 18, 34, 0.94);
        }
        nav.tabs .tab.active {
          animation: jcIconBlurSwap 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
        }
      }
    `;
    document.head.appendChild(st);
  }

  // 2. Barra mobile encolhe ao rolar para baixo e expande ao rolar para cima
  let lastScrollY = window.scrollY || 0;
  let scrollTicking = false;
  window.addEventListener('scroll', () => {
    if (scrollTicking) return;
    scrollTicking = true;
    requestAnimationFrame(() => {
      const y = window.scrollY || 0;
      const tabs = document.querySelector('nav.tabs');
      if (tabs) {
        if (y > 90 && y > lastScrollY + 4) {
          tabs.classList.add('jc-tabs-compact');
        } else if (y < lastScrollY - 4 || y <= 50) {
          tabs.classList.remove('jc-tabs-compact');
        }
      }
      lastScrollY = y;
      scrollTicking = false;
    });
  }, { passive: true });

  // 3. Números rolando nos KPIs reais (#xp, #streak, #accuracy, #learningXP, #streakCardCount)
  const kpiIds = ['xp', 'streak', 'accuracy', 'learningXP', 'streakCardCount'];
  const kpiAnimating = new Set();

  function rollKpiElement(el) {
    if (!el || kpiAnimating.has(el.id)) return;
    const raw = (el.textContent || '').trim();
    const m = raw.match(/^(-?\d+(?:[.,]\d+)?)(.*)$/);
    if (!m) return;
    const target = Number(m[1].replace(',', '.'));
    const suffix = m[2] || '';
    if (!Number.isFinite(target) || target <= 0) return;

    const prev = Number(el.dataset.jcLastKpiVal || '0');
    if (prev === target) return;
    el.dataset.jcLastKpiVal = String(target);

    const isFloat = m[1].includes('.') || m[1].includes(',');
    const useComma = m[1].includes(',');
    const dur = 320;
    const t0 = performance.now();
    kpiAnimating.add(el.id);

    function step(now) {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      const cur = prev + (target - prev) * eased;
      const formatted = isFloat ? cur.toFixed(1) : String(Math.round(cur));
      el.textContent = (useComma ? formatted.replace('.', ',') : formatted) + suffix;
      if (p < 1) {
        requestAnimationFrame(step);
      } else {
        el.textContent = raw;
        kpiAnimating.delete(el.id);
      }
    }
    requestAnimationFrame(step);
  }

  for (const id of kpiIds) {
    const el = document.getElementById(id);
    if (!el) continue;
    rollKpiElement(el);
    let kpiRaf = 0; new MutationObserver(() => { if (kpiRaf) return; kpiRaf = requestAnimationFrame(() => { kpiRaf = 0; rollKpiElement(el); }); }).observe(el, { childList: true, characterData: true, subtree: true });
  }

  // 4. Destaque Von Restorff na primeira missão pendente + Pico-Fim ao concluir 100% das missões de hoje
  function decorateDailyPlanAndCheckPeakEnd() {
    const plan = document.getElementById('dailyPlan');
    if (plan) {
      const items = plan.querySelectorAll('.planItem');
      let marked = false;
      items.forEach(item => {
        item.classList.remove('jc-von-restorff');
        const cb = item.querySelector('input[type="checkbox"]');
        if (!marked && cb && !cb.checked) {
          item.classList.add('jc-von-restorff');
          marked = true;
        }
      });
    }

    const prog = document.getElementById('todayProgress');
    if (prog && typeof window.jcShowPeakEndModal === 'function') {
      const txt = (prog.textContent || '').trim();
      const frac = txt.match(/^(\d+)\s*\/\s*(\d+)$/);
      const isFull = txt === '100%' || (frac && Number(frac[2]) > 0 && Number(frac[1]) >= Number(frac[2]));
      if (isFull) {
        const dayKey = 'jc_peak_today_' + new Date().toISOString().slice(0, 10);
        let already = false;
        try { already = localStorage.getItem(dayKey) === '1'; } catch (_) {}
        if (!already && document.querySelector('#dailyPlan input[type="checkbox"]:checked')) {
          try { localStorage.setItem(dayKey, '1'); } catch (_) {}
          window.jcShowPeakEndModal({
            icon: '🎯',
            title: 'Missões de hoje 100% concluídas!',
            subtitle: 'Você bateu a meta diária do seu plano de estudos.',
            stat1: { value: txt, label: 'Missões' },
            stat2: { value: document.getElementById('streak')?.textContent || 'Ativa', label: 'Ofensiva' },
            stat3: { value: document.getElementById('xp')?.textContent || '+XP', label: 'Experiência' },
            primaryLabel: 'Treinar Questões agora',
            onPrimary: () => {
              const tab = document.querySelector('.tab[data-view="report"], .tab[data-tab="report"]');
              if (tab) tab.click();
            }
          });
        }
      }
    }
  }

  const dailyPlanEl = document.getElementById('dailyPlan');
  if (dailyPlanEl) {
    let planRaf = 0; new MutationObserver(() => { if (planRaf) return; planRaf = requestAnimationFrame(() => { planRaf = 0; decorateDailyPlanAndCheckPeakEnd(); }); }).observe(dailyPlanEl, { childList: true, subtree: true });
    dailyPlanEl.addEventListener('change', (ev) => {
      const cb = ev.target;
      if (cb && cb.type === 'checkbox') {
        const row = cb.closest('.planItem');
        if (row) {
          row.classList.remove('jc-icon-blur-swap');
          void row.offsetWidth;
          row.classList.add('jc-icon-blur-swap');
        }
        setTimeout(decorateDailyPlanAndCheckPeakEnd, 80);
      }
    });
    decorateDailyPlanAndCheckPeakEnd();
  }

  // 5. Pico-Fim ao sair/concluir um bloco de Simulado ou Questões após responder pelo menos 1 questão
  let sessionAnswered = 0;
  document.addEventListener('click', (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
    if (!btn) return;
    if (btn.closest('#questionOptions')) {
      sessionAnswered++;
    }
    if (btn.id === 'confirmExitSimuladoBtn' && sessionAnswered > 0 && typeof window.jcShowPeakEndModal === 'function') {
      const answeredCount = sessionAnswered;
      sessionAnswered = 0;
      setTimeout(() => {
        window.jcShowPeakEndModal({
          icon: '📝',
          title: 'Bloco de questões concluído!',
          subtitle: `Você respondeu ${answeredCount} ${answeredCount === 1 ? 'questão' : 'questões'} nesta sessão.`,
          stat1: { value: String(answeredCount), label: 'Respondidas' },
          stat2: { value: document.getElementById('accuracy')?.textContent || '—', label: 'Precisão' },
          stat3: { value: document.getElementById('xp')?.textContent || '+XP', label: 'XP Total' },
          primaryLabel: 'Ver Caderno de Erros',
          onPrimary: () => {
            const tab = document.querySelector('.tab[data-view="report"], .tab[data-tab="report"]');
            if (tab) tab.click();
          }
        });
      }, 120);
    }
  }, true);
})();

  setTimeout(() => { try { if (document.querySelector('#map.active') && typeof window.renderAdaptiveScheduleAndHeatmap === 'function') window.renderAdaptiveScheduleAndHeatmap(); } catch (_e) {} }, 180);
