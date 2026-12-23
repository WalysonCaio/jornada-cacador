/* Marca-texto (grifar e apagar) — Jornada do Caçador (r238) */
(function(){
  'use strict';
  if(window.__jcHighlighterLoaded)return;
  window.__jcHighlighterLoaded=true;

  const STORAGE_KEY='jc_highlights_v1';
  const COLORS=[
    {id:'yellow',label:'Amarelo',bg:'rgba(250,204,21,0.42)',fg:'#fefce8',dot:'#facc15'},
    {id:'green',label:'Verde',bg:'rgba(74,222,128,0.34)',fg:'#f0fdf4',dot:'#4ade80'},
    {id:'pink',label:'Rosa',bg:'rgba(244,114,182,0.38)',fg:'#fdf2f8',dot:'#f472b6'},
  ];

  function loadStore(){
    try{const raw=localStorage.getItem(STORAGE_KEY);const d=raw?JSON.parse(raw):{};return d&&typeof d==='object'?d:{};}
    catch(_){return {};}
  }
  function saveStore(store){
    try{localStorage.setItem(STORAGE_KEY,JSON.stringify(store));}catch(_){}
  }

  function hashText(str){
    let h=2166136261;
    for(let i=0,n=str.length;i<n;i++){h^=str.charCodeAt(i);h=Math.imul(h,16777619);}
    return (h>>>0).toString(36);
  }

  function isAllowedContainer(node){
    const el=node?.nodeType===1?node:node?.parentElement;
    if(!el||el.closest('input,textarea,select,.jc-hl-bar,#accountDialog'))return null;
    if(el.closest('button')&&!el.closest('#questionOptions'))return null;
    const scope=el.closest(
      '#laws,#study,.lawBlock,.law-card,.law-article,.lawReader,.questionCard,.question-card,.qCard,#questionDialog,#questionText,#questionOptions,.qStatementCard,#questionBody,#questionPanel,#qStatement,#qOptions,[data-law-block],[data-question-id],#report'
    );
    if(!scope)return null;
    // Ignora barras de filtro/navegação
    if(el.closest('.studyTab,.jc-comm-filter-bar,.localDbBar,nav,.jcSideNav,.topbar,header,footer,.qModalTopHeader,.qModalFooterBar'))return null;
    return scope;
  }

  function findHighlightHost(node){
    const el=node?.nodeType===1?node:node?.parentElement;
    if(!el)return null;
    return el.closest('p,li,article,div,.lawBlock,.qText,.qStatement')||el;
  }

  function getScopeKey(text){
    const clean=String(text||'').replace(/\s+/g,' ').trim();
    if(clean.length<2)return '';
    return clean.slice(0,80)+'#'+hashText(clean);
  }

  function injectStyles(){
    if(document.getElementById('jc-hl-styles'))return;
    const st=document.createElement('style');
    st.id='jc-hl-styles';
    st.textContent=[
      'mark.jc-hl{border-radius:3px;padding:0 2px;cursor:pointer;transition:opacity .15s,box-shadow .15s;color:inherit}',
      'mark.jc-hl:hover{box-shadow:0 0 0 1px rgba(255,255,255,.55);opacity:.88}',
      'mark.jc-hl[data-hl-color="yellow"]{background:rgba(250,204,21,0.42)}',
      'mark.jc-hl[data-hl-color="green"]{background:rgba(74,222,128,0.34)}',
      'mark.jc-hl[data-hl-color="pink"]{background:rgba(244,114,182,0.38)}',
      '.jc-hl-bar{position:fixed;z-index:99999;display:none;align-items:center;gap:6px;padding:6px 8px;border-radius:999px;background:#0f172a;border:1px solid rgba(56,189,248,.45);box-shadow:0 8px 24px rgba(0,0,0,.45);backdrop-filter:blur(8px)}',
      '.jc-hl-bar.open{display:flex}',
      '.jc-hl-dot{width:20px;height:20px;border-radius:50%;border:2px solid rgba(255,255,255,.7);cursor:pointer;padding:0;transition:transform .12s}',
      '.jc-hl-dot:hover{transform:scale(1.18)}',
      '.jc-hl-del{background:rgba(239,68,68,.18);color:#fecaca;border:1px solid rgba(239,68,68,.45);border-radius:999px;padding:2px 8px;font-size:11px;font-weight:600;cursor:pointer}',
      '.jc-hl-del:hover{background:rgba(239,68,68,.35)}',
      '.jc-hl-hint{font-size:10px;color:#cbd5e1;padding-left:2px;user-select:none}'
    ].join('\n');
    document.head.appendChild(st);
  }

  let bar=null,activeMark=null,activeRange=null,activeText='';

  function ensureBar(){
    if(bar)return bar;
    bar=document.createElement('div');
    bar.className='jc-hl-bar';
    bar.setAttribute('role','toolbar');
    bar.setAttribute('aria-label','Marca-texto');

    for(const c of COLORS){
      const b=document.createElement('button');
      b.type='button';
      b.className='jc-hl-dot';
      b.title='Grifar ('+c.label+')';
      b.style.background=c.dot;
      b.onmousedown=(e)=>e.preventDefault();
      b.onclick=(e)=>{e.stopPropagation();applyHighlight(c.id);};
      bar.appendChild(b);
    }

    const del=document.createElement('button');
    del.type='button';
    del.className='jc-hl-del';
    del.textContent='Apagar';
    del.onmousedown=(e)=>e.preventDefault();
    del.onclick=(e)=>{e.stopPropagation();removeActiveHighlight();};
    bar.appendChild(del);

    document.body.appendChild(bar);
    return bar;
  }

  function showBarAt(rect,showDeleteOnly,anchorNode){
    const b=ensureBar();
    // Garante que a barra apareça acima de <dialog> aberto no top-layer (ex.: #questionDialog)
    const openDialog=anchorNode?.nodeType===1?anchorNode.closest('dialog[open]'):anchorNode?.parentElement?.closest?.('dialog[open]');
    const targetParent=openDialog||document.body;
    if(b.parentNode!==targetParent)targetParent.appendChild(b);
    const del=b.querySelector('.jc-hl-del');
    const dots=b.querySelectorAll('.jc-hl-dot');
    dots.forEach((d)=>d.style.display=showDeleteOnly?'none':'inline-block');
    del.style.display=showDeleteOnly?'inline-block':'none';
    b.classList.add('open');
    const bw=b.offsetWidth||110;
    const bh=b.offsetHeight||34;
    let left=rect.left+(rect.width/2)-(bw/2);
    let top=rect.top-bh-8;
    if(top<8)top=rect.bottom+8;
    left=Math.max(8,Math.min(window.innerWidth-bw-8,left));
    b.style.left=left+'px';
    b.style.top=top+'px';
  }

  function hideBar(){
    if(bar)bar.classList.remove('open');
    activeMark=null;
    activeRange=null;
    activeText='';
  }

  function unwrapMark(mark){
    const parent=mark.parentNode;
    if(!parent)return;
    const txt=mark.textContent||'';
    const key=mark.dataset.hlKey||'';
    while(mark.firstChild)parent.insertBefore(mark.firstChild,mark);
    parent.removeChild(mark);
    parent.normalize();
    if(key){
      const store=loadStore();
      if(store[key]){delete store[key];saveStore(store);}
    }else if(txt){
      const store=loadStore();
      const k=getScopeKey(txt);
      if(store[k]){delete store[k];saveStore(store);}
    }
  }

  function applyHighlight(colorId){
    if(!activeRange||!activeText)return hideBar();
    try{
      const key=getScopeKey(activeText);
      const mark=document.createElement('mark');
      mark.className='jc-hl';
      mark.dataset.hlColor=colorId;
      mark.dataset.hlKey=key;
      mark.title='Clique para apagar este grifo';
      const frag=activeRange.extractContents();
      mark.appendChild(frag);
      activeRange.insertNode(mark);

      const store=loadStore();
      store[key]={text:activeText.replace(/\s+/g,' ').trim().slice(0,500),color:colorId,ts:Date.now()};
      // Limita tamanho no localStorage
      const keys=Object.keys(store);
      if(keys.length>400){
        keys.sort((a,b)=>(store[a].ts||0)-(store[b].ts||0)).slice(0,keys.length-400).forEach((k)=>delete store[k]);
      }
      saveStore(store);

      const sel=window.getSelection();
      if(sel)sel.removeAllRanges();
    }catch(_){
      // Seleção cruzando tags complexas: ignora silenciosamente sem quebrar a página
    }
    hideBar();
  }

  function removeActiveHighlight(){
    if(activeMark)unwrapMark(activeMark);
    hideBar();
  }

  function restoreHighlightsIn(root){
    const store=loadStore();
    const entries=Object.entries(store);
    if(!entries.length||!root)return;
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,null);
    const nodes=[];
    let cur;
    while((cur=walker.nextNode())){
      if(!cur.nodeValue||cur.nodeValue.trim().length<2)continue;
      const p=cur.parentElement;
      if(!p||p.closest('mark.jc-hl,script,style,input,textarea,select,button,.jc-hl-bar'))continue;
      nodes.push(cur);
    }
    for(const node of nodes){
      const val=node.nodeValue;
      for(const [key,item] of entries){
        const needle=item?.text;
        if(!needle||needle.length<3)continue;
        const idx=val.indexOf(needle);
        if(idx===-1)continue;
        try{
          const range=document.createRange();
          range.setStart(node,idx);
          range.setEnd(node,idx+needle.length);
          const mark=document.createElement('mark');
          mark.className='jc-hl';
          mark.dataset.hlColor=item.color||'yellow';
          mark.dataset.hlKey=key;
          mark.title='Clique para apagar este grifo';
          range.surroundContents(mark);
          break;
        }catch(_){}
      }
    }
  }

  let _restoreTimer=null;
  function scheduleRestore(){
    if(_restoreTimer)clearTimeout(_restoreTimer);
    _restoreTimer=setTimeout(()=>{
      const targets=document.querySelectorAll('#laws.active,#study.active,#report.active,#questionDialog[open]');
      targets.forEach((t)=>restoreHighlightsIn(t));
    },320);
  }

  function init(){
    injectStyles();
    document.addEventListener('mouseup',()=>{
      setTimeout(()=>{
        const sel=window.getSelection();
        if(!sel||sel.isCollapsed||!sel.rangeCount)return;
        const text=sel.toString().trim();
        if(text.length<2||text.length>500)return hideBar();
        const range=sel.getRangeAt(0);
        if(!isAllowedContainer(range.commonAncestorContainer))return hideBar();
        const rect=range.getBoundingClientRect();
        if(!rect||(!rect.width&&!rect.height))return;
        activeMark=null;
        activeRange=range.cloneRange();
        activeText=text;
        showBarAt(rect,false,range.commonAncestorContainer);
      },20);
    });

    document.addEventListener('touchend',()=>{
      setTimeout(()=>{
        const sel=window.getSelection();
        if(!sel||sel.isCollapsed||!sel.rangeCount)return;
        const text=sel.toString().trim();
        if(text.length<2||text.length>500)return;
        const range=sel.getRangeAt(0);
        if(!isAllowedContainer(range.commonAncestorContainer))return;
        const rect=range.getBoundingClientRect();
        if(!rect||(!rect.width&&!rect.height))return;
        activeMark=null;
        activeRange=range.cloneRange();
        activeText=text;
        showBarAt(rect,false,range.commonAncestorContainer);
      },120);
    });

    document.addEventListener('click',(e)=>{
      const mark=e.target?.closest?.('mark.jc-hl');
      if(mark){
        e.stopPropagation();
        activeMark=mark;
        showBarAt(mark.getBoundingClientRect(),true,mark);
        return;
      }
      if(bar&&!bar.contains(e.target)){
        const sel=window.getSelection();
        if(!sel||sel.isCollapsed)hideBar();
      }
    });

    document.addEventListener('keydown',(e)=>{if(e.key==='Escape')hideBar();});
    window.addEventListener('hashchange',scheduleRestore);
    document.addEventListener('click',(e)=>{
      if(e.target?.closest?.('.studyTab,.jcSideNavBtn,[data-law-open]'))scheduleRestore();
    });
    scheduleRestore();
  }

  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);
  else init();
})();
