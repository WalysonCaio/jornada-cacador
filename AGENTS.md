# Regras Permanentes — Jornada do Caçador

Siga estas instruções em todas as conversas e tarefas neste repositório:

- Responda sempre em português do Brasil, de forma direta, prática, clara e sem enrolação (como um parceiro técnico objetivo).
- Mensagens de commit, comentários de código novos e textos de UI devem ser em português do Brasil.
- Sempre que alterar algo em `dist/`, atualize o `CACHE` de `dist/sw.js` e execute/lembre `npx wrangler deploy` (no Windows/PowerShell, `npx.cmd wrangler deploy` se a política bloquear `.ps1`), pois o build automático do GitHub na Cloudflare falha.
- Nunca reintroduza fallback `|| 0` ou `?? 0` em `correct_index` (use `-1` / `answer_unknown: true`).
- Preserve os portais existentes (incluindo `PMPE — Soldado`) e nunca faça alterações em massa no banco do Supabase sem aprovação e backup.
- Antes de encerrar mudanças em JS/MJS, valide com `node --check`.
- Commite apenas os arquivos alterados (nunca rode `git add .` sem revisar).
