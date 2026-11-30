-- =====================================================================
-- MIGRAÇÃO 18 — Avisos no aparelho (Web Push) sem segredos manuais
-- Rode DEPOIS da 17 (ou use instalacao_completa.sql). Pode ser executada mais de uma vez.
--
-- Antes: a Edge Function "enviar-push" precisava de 4 segredos digitados no painel do Supabase
-- (VAPID_PUBLIC, VAPID_PRIVATE, PUSH_SECRET, VAPID_SUBJECT), e o banco guardava cópia de dois deles.
-- Agora: o banco guarda tudo (tabela sem nenhum acesso pelo navegador) e a própria função gera o par
-- de chaves VAPID na primeira chamada. A função lê a configuração por push_config_servico(), que só a
-- service_role (chave secreta que o Supabase injeta automaticamente nas Edge Functions) pode executar.
--
-- Ativar (gestor, uma vez, no SQL Editor):
--   select public.admin_preparar_push('https://<projeto>.supabase.co/functions/v1/enviar-push');
-- O banco gera o segredo, chama a função e ela cria e grava as chaves. Os aparelhos são reativados por
-- cada usuário em Minha conta → Avisos neste aparelho (chaves novas invalidam as inscrições antigas).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. ESTRUTURA: chave privada guardada no banco; chave pública pode ficar vazia até ser gerada
-- ---------------------------------------------------------------------
alter table public.push_config add column if not exists vapid_privada text;
alter table public.push_config alter column vapid_publica drop not null;
alter table public.push_config drop constraint if exists push_config_vapid_publica_check;
alter table public.push_config add constraint push_config_vapid_publica_check
  check (vapid_publica is null or length(vapid_publica) between 80 and 100);
alter table public.push_config drop constraint if exists push_config_vapid_privada_check;
alter table public.push_config add constraint push_config_vapid_privada_check
  check (vapid_privada is null or length(vapid_privada) between 40 and 50);
revoke all on public.push_config from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. LEITURA E GRAVAÇÃO PELA EDGE FUNCTION (somente service_role)
-- ---------------------------------------------------------------------
create or replace function public.push_config_servico() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'segredo', c.segredo, 'vapid_publica', c.vapid_publica, 'vapid_privada', c.vapid_privada,
    'assunto', 'mailto:' || coalesce((select b.remetente_email from public.email_brevo b where b.ativo limit 1), 'avisos@example.org'))
  from public.push_config c where c.id = 1
$$;

-- grava o par de chaves só se ainda não existir (nunca troca chaves em uso por engano)
create or replace function public.push_salvar_chaves(p_publica text, p_privada text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(length(p_publica), 0) not between 80 and 100 or coalesce(length(p_privada), 0) not between 40 and 50 then
    raise exception 'Chaves VAPID inválidas.';
  end if;
  update public.push_config set vapid_publica = p_publica, vapid_privada = p_privada, ativo = true, atualizado_em = now()
   where id = 1 and vapid_privada is null;
  if not found then return 'IGNORADO: as chaves já existem.'; end if;
  perform public._auditar(null, 'Sistema', 'PUSH_CHAVES_GERADAS', null, '{}'::jsonb);
  return 'OK';
end $$;

-- ---------------------------------------------------------------------
-- 3. PREPARAR / TROCAR A FUNÇÃO DE ENVIO (gestor, pelo SQL Editor)
--    Gera um segredo novo, apaga as chaves e as inscrições antigas e pede à função que gere as chaves.
-- ---------------------------------------------------------------------
create or replace function public.admin_preparar_push(p_url text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare v_segredo text := encode(gen_random_bytes(24), 'hex'); v_insc int;
begin
  if p_url is null or p_url !~ '^https://[^ ]+/functions/v1/[a-z0-9_-]+$' then
    return 'ERRO: informe o endereço da função, ex.: https://xxxx.supabase.co/functions/v1/enviar-push';
  end if;
  if not exists (select 1 from pg_extension where extname = 'pg_net') then
    return 'ERRO: ative a extensão pg_net (Database > Extensions) e rode de novo.';
  end if;
  insert into public.push_config (id, url, segredo, vapid_publica, vapid_privada, ativo, atualizado_em)
  values (1, p_url, v_segredo, null, null, false, now())
  on conflict (id) do update set url = excluded.url, segredo = excluded.segredo, vapid_publica = null,
    vapid_privada = null, ativo = false, atualizado_em = now();
  delete from public.push_inscricoes;            -- feitas com as chaves antigas: não funcionariam mais
  get diagnostics v_insc = row_count;
  perform public._auditar(null, 'Sistema', 'PUSH_PREPARADO', null,
            jsonb_build_object('url', p_url, 'inscricoes_removidas', v_insc));
  execute 'select net.http_post(url := $1, body := $2, headers := $3)' using
    p_url, jsonb_build_object('acao', 'gerar_chaves'),
    jsonb_build_object('x-push-secret', v_segredo, 'content-type', 'application/json');
  return 'OK: pedido enviado. Em alguns segundos confira com: select ativo, vapid_publica is not null from public.push_config;'
         || ' (' || v_insc || ' aparelho(s) precisarão reativar os avisos em Minha conta.)';
end $$;

-- ---------------------------------------------------------------------
-- 4. VERSÃO E PERMISSÕES
-- ---------------------------------------------------------------------
create or replace function public._versao_esperada() returns int language sql immutable as $$ select 18 $$;
insert into public.schema_versao (versao, arquivo) values (18, '18_avisos_chaves_no_banco.sql') on conflict (versao) do nothing;

revoke all on function public.push_config_servico(), public.push_salvar_chaves(text, text), public.admin_preparar_push(text)
  from public, anon, authenticated;
grant execute on function public.push_config_servico(), public.push_salvar_chaves(text, text) to service_role;
