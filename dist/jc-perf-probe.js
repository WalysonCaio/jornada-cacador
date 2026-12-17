/* jc-perf-probe.js — diagnóstico leve de travamentos. Não altera o app.
   Registra tarefas longas (>200 ms) com a tela ativa e a última ação (só id/classe, nunca texto).
   Para ver o resultado no console: jcPerfReport() */
(function(){
  var LIMIT = 200, MAX = 200;
  window.__jcLongTasks = window.__jcLongTasks || [];
  var lastAction = '';
  function describe(el){
    if(!el || !el.tagName) return '';
    var id = el.id ? '#' + el.id : '';
    var cls = (typeof el.className === 'string' && el.className.trim()) ? '.' + el.className.trim().split(/\s+/).slice(0,2).join('.') : '';
    return el.tagName.toLowerCase() + id + cls;
  }
  document.addEventListener('click', function(ev){ lastAction = 'click ' + describe(ev.target).slice(0,120); }, true);
  document.addEventListener('keydown', function(ev){ lastAction = 'tecla ' + String(ev.key||'').slice(0,12); }, true);
  function activeView(){ var v = document.querySelector('.view.active'); return v ? (v.id || 'sem-id') : ''; }
  if (typeof PerformanceObserver === 'function') {
    try {
      new PerformanceObserver(function(list){
        list.getEntries().forEach(function(e){
          if (e.duration < LIMIT) return;
          var rec = { t: Math.round(e.startTime), ms: Math.round(e.duration), tela: activeView(), acao: lastAction };
          window.__jcLongTasks.push(rec);
          if (window.__jcLongTasks.length > MAX) window.__jcLongTasks.shift();
          console.warn('[jc-perf] tarefa longa ' + rec.ms + ' ms | tela: ' + rec.tela + ' | ação: ' + rec.acao);
        });
      }).observe({ type: 'longtask', buffered: true });
    } catch (_) {}
  }
  window.jcPerfReport = function(){
    var top = window.__jcLongTasks.slice().sort(function(a,b){ return b.ms - a.ms; }).slice(0, 15);
    if (console.table) console.table(top);
    return top;
  };
})();
