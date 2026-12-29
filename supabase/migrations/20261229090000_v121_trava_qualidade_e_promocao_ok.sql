-- v121 (revisada — pronta para colar manualmente no SQL Editor do Supabase; NÃO executada automaticamente)
-- Trigger único em public.exam_questions (roda entre trg_exam_questions_a_block_client_writes e trg_exam_questions_z_content_hash):
--   1) Qualidade de enunciado/alternativas:
--      - char_length(statement) >= 4000 ou char_length(options::text) >= 4000
--      - vazamento /•\s*alternativa/i (aceita também ● e ▪) no enunciado ou nas alternativas
--      - demais vazamentos estruturais ("alternativa B/C/D/E:", "gabarito comentado", copyright/módulo/@prof)
--      - enunciado truncado (< 20 chars)
--      Comportamento seguro:
--        • INSERT -> BLOQUEIA (RAISE EXCEPTION errcode 22023)
--        • UPDATE (quando statement ou options mudam) -> ISOLA como quality_status = 'alternative_leak'
--          e share_with_community = false, sem derrubar revalidações de status/gabarito/fundamento.
--   2) Promoção automática: quality_status = 'pending_key' -> 'ok'
--      quando status_validacao = 'verificada' e answer_unknown = false.
--   3) Policy comunitária: endurece exam_questions_community_select para exigir
--      answer_unknown = false e coalesce(quality_status, '') <> 'alternative_leak'.
--
-- Não destrutivo: não apaga linhas existentes.

create or replace function public.exam_questions_enforce_quality_guard()
returns trigger
language plpgsql
set search_path = public
as $fn$
declare
  v_stmt text := coalesce(new.statement, '');
  v_opts text := coalesce(new.options::text, '');
  v_combined text := v_stmt || E'\n' || v_opts;
  v_leak_reason text := null;
  v_check_content boolean := (
    tg_op = 'INSERT'
    or new.statement is distinct from old.statement
    or new.options is distinct from old.options
  );
begin
  if v_check_content then
    if char_length(v_stmt) >= 4000 then
      v_leak_reason := 'enunciado >= 4000 caracteres';
    elsif char_length(v_opts) >= 4000 then
      v_leak_reason := 'alternativas >= 4000 caracteres';
    elsif char_length(btrim(v_stmt)) < 20 then
      v_leak_reason := 'enunciado truncado (< 20 caracteres)';
    elsif v_combined ~* '[•●▪]\s*alternativa' then
      v_leak_reason := 'vazamento de marcador • ALTERNATIVA';
    elsif v_combined ~* '\malternativa\s+[B-E]\s*[:)\-–—.]' then
      v_leak_reason := 'vazamento de alternativa embutida (B-E)';
    elsif v_combined ~* '\mgabarito\s+comentado\M' then
      v_leak_reason := 'vazamento de gabarito comentado';
    elsif v_combined ~* '(todos\s+os\s+direitos\s+reservados|©|\mcopyright\M|\mm[óo]dulo\s+\d+\s*[-–—:]|@prof[\w.]*)' then
      v_leak_reason := 'vazamento de cabeçalho/módulo/copyright';
    end if;

    if v_leak_reason is not null then
      if tg_op = 'INSERT' then
        raise exception 'Questão bloqueada na importação (%). Revise o texto antes de inserir.', v_leak_reason
          using errcode = '22023';
      else
        -- Em UPDATE, isola sem derrubar fluxos de revalidação/reclassificação
        new.quality_status := 'alternative_leak';
        new.share_with_community := false;
      end if;
    end if;
  end if;

  -- Promoção automática de pending_key -> ok somente se verificada, com gabarito e sem vazamento
  if coalesce(new.quality_status, '') = 'pending_key'
     and coalesce(new.status_validacao, '') = 'verificada'
     and coalesce(new.answer_unknown, false) = false then
    new.quality_status := 'ok';
  end if;

  return new;
end
$fn$;

-- Trigger único (sem duplicar regras): remove qualquer versão anterior e recria
drop trigger if exists trg_exam_questions_m_quality_guard on public.exam_questions;
create trigger trg_exam_questions_m_quality_guard
  before insert or update on public.exam_questions
  for each row execute function public.exam_questions_enforce_quality_guard();

-- Policy comunitária endurecida (compatível com v118)
drop policy if exists exam_questions_community_select on public.exam_questions;
create policy exam_questions_community_select on public.exam_questions
  for select to authenticated
  using (
    share_with_community = true
    and superseded_at is null
    and answer_unknown = false
    and coalesce(quality_status, '') <> 'alternative_leak'
    and (
      (document_id is not null and public.exam_document_community_visible(document_id))
      or (document_id is null and source_table = 'shared_question_bank')
    )
  );

-- ── Conferência pós-aplicação (somente leitura) ──
-- select
--   count(*) filter (where superseded_at is null) as total_ativas,
--   count(*) filter (where superseded_at is null and answer_unknown = false and coalesce(quality_status,'') <> 'alternative_leak') as ativas_ok,
--   count(*) filter (where superseded_at is null and quality_status = 'alternative_leak') as isoladas_leak,
--   count(*) filter (where superseded_at is null and quality_status = 'pending_key') as pending_key
-- from public.exam_questions;

-- ── Snippet de reversão (caso precise desfazer a v121) ──
-- drop trigger if exists trg_exam_questions_m_quality_guard on public.exam_questions;
-- drop function if exists public.exam_questions_enforce_quality_guard();
-- drop policy if exists exam_questions_community_select on public.exam_questions;
-- create policy exam_questions_community_select on public.exam_questions
--   for select to authenticated
--   using (
--     share_with_community = true
--     and superseded_at is null
--     and (
--       (document_id is not null and public.exam_document_community_visible(document_id))
--       or (document_id is null and source_table = 'shared_question_bank')
--     )
--   );
