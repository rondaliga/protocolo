-- =====================================================================
-- MIGRAÇÃO 22 — Uso do espaço gratuito, avisos automáticos pelo próprio banco e entrega ao próprio ADM
-- Rode DEPOIS da 21 (ou use instalacao_completa.sql). Pode ser executada mais de uma vez.
--
--  1) USO DO ESPAÇO: o painel mostra quanto do banco (500 MB) e do armazenamento de fotos (1 GB) do plano
--     gratuito já foi usado, com a média de crescimento; a verificação da instalação avisa a partir de 80%.
--  2) AVISOS AUTOMÁTICOS: a rotina de avisos passa a rodar no próprio Supabase (pg_cron), a cada 30 min,
--     em dias úteis das 8h às 18h (Fortaleza). Antes dependia do GitHub Actions, que nunca chegou a rodar.
--     Além dos avisos de prazo (próximo e vencido), avisa:
--       • o fim de uma delegação: titular e substituto, no último dia útil antes do fim;
--       • setor ativo sem ninguém para receber (sem responsável ativo nem delegação) e falta de ADM: os gestores,
--         uma vez por semana enquanto durar.
--  3) ENTREGA AO PRÓPRIO ADM: quando a correspondência é destinada ao próprio ADM, ele recebe (2ª etapa) e
--     conclui a entrega a si mesmo (3ª etapa) num ato só, com o PIN dele. O setor final fica registrado como
--     "Próprio ADM" e a trilha registra ENTREGA_AO_PROPRIO_ADM.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. USO DO ESPAÇO
-- ---------------------------------------------------------------------
create or replace function public._uso_espaco() returns jsonb
language plpgsql stable security definer set search_path = public, storage as $$
declare
  c_banco constant bigint := 500 * 1024 * 1024;  c_arq constant bigint := 1024 * 1024 * 1024;
  v_banco bigint := pg_database_size(current_database()); v_fotos bigint := 0; v_qtd bigint := 0; v_arq bigint := 0;
  v_30 bigint := 0;
begin
  begin
    select coalesce(sum((metadata ->> 'size')::bigint), 0), count(*) into v_fotos, v_qtd
      from storage.objects where bucket_id = 'protocolo-fotos';
    select coalesce(sum((metadata ->> 'size')::bigint), 0) into v_arq from storage.objects;
    select coalesce(sum((metadata ->> 'size')::bigint), 0) into v_30
      from storage.objects where bucket_id = 'protocolo-fotos' and created_at > now() - interval '30 days';
  exception when others then null;            -- sem o esquema storage (ex.: testes locais): só o banco
  end;
  return jsonb_build_object(
    'banco_bytes', v_banco, 'banco_limite', c_banco, 'banco_pct', round(100.0 * v_banco / c_banco, 1),
    'arquivos_bytes', v_arq, 'arquivos_limite', c_arq, 'arquivos_pct', round(100.0 * v_arq / c_arq, 1),
    'fotos_bytes', v_fotos, 'fotos_qtd', v_qtd, 'fotos_30_dias_bytes', v_30,
    'meses_restantes', case when v_30 > 0 then round(((c_arq - v_arq)::numeric / v_30), 0) end);
end $$;

create or replace function public.painel_uso_espaco() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._exigir_gestor();
  return public._uso_espaco();
end $$;

-- a verificação da instalação ganha o item "Espaço do plano gratuito" (inserido antes do retorno)
select public._ajustar_funcao('public.painel_diagnostico()'::regprocedure,
  $a$  return jsonb_build_object(
    'ok', not exists$a$,
  $a$  -- espaço do plano gratuito (migração 22)
  declare u jsonb := public._uso_espaco(); m numeric := greatest((u->>'banco_pct')::numeric, (u->>'arquivos_pct')::numeric);
  begin
    v_itens := v_itens || jsonb_build_object('grupo', 'Banco de dados', 'item', 'Espaço do plano gratuito',
       'nivel', case when m >= 95 then 'erro' when m >= 80 then 'aviso' else 'ok' end,
       'detalhe', 'Banco: ' || (u->>'banco_pct') || '% de 500 MB · Fotos e arquivos: ' || (u->>'arquivos_pct') || '% de 1 GB.');
  end;
  return jsonb_build_object(
    'ok', not exists$a$);

-- ---------------------------------------------------------------------
-- 2. AVISOS DE DELEGAÇÃO E DE SETOR SEM NINGUÉM PARA RECEBER
-- ---------------------------------------------------------------------
create or replace function public._verificar_delegacoes() returns int
language plpgsql security definer set search_path = public as $$
declare
  v_hoje date := (now() at time zone public._fuso())::date; v_limite date; v_n int := 0; d record; s record;
  v_semana text := to_char(now() at time zone public._fuso(), 'IYYY-IW'); v_gest text[] := public._emails(array['gestor']);
  v_url text := public._param_text('url_sistema', '');
begin
  -- fim de delegação: avisa no último dia útil antes do fim (o fim pode cair num fim de semana)
  v_limite := public._somar_dias_uteis(v_hoje, 1);
  for d in
    select dl.*, coalesce(st.nome, 'ADM (2ª etapa)') as onde,
           (select array_agg(lower(p.email)) from public.perfis p
             where p.user_id in (dl.delegante_user_id, dl.delegado_user_id) and p.ativo and p.email is not null) as dest
      from public.delegacoes dl left join public.setores st on st.id = dl.setor_id
     where dl.ativa and dl.fim >= v_hoje and dl.fim <= v_limite and dl.inicio <= v_hoje
  loop
    if public._enfileirar_email('deleg_fim:' || d.id, 'DELEGACAO_FIM', null, d.dest,
         '[Protocolo] A delegação de ' || d.onde || ' termina em ' || to_char(d.fim, 'DD/MM/YYYY'),
         'A delegação de recebimento de ' || d.onde || ', de ' || d.delegante_nome || ' para ' || d.delegado_nome
         || ', termina em ' || to_char(d.fim, 'DD/MM/YYYY') || '.' || E'\n\n'
         || 'A partir do dia seguinte, ' || d.delegante_nome || ' volta a receber normalmente. Se for preciso estender, '
         || d.delegante_nome || ' pode criar uma nova delegação em Minha conta > Delegar recebimento.'
         || E'\n\nAcesse o sistema' || case when v_url <> '' then ': ' || v_url else '.' end
         || E'\n\nAviso automático do Livro de Protocolo.') then
      v_n := v_n + 1;
    end if;
  end loop;

  -- setor ativo sem responsável ativo e sem delegação vigente (uma vez por semana, enquanto durar)
  for s in
    select st.id, st.nome from public.setores st
     where st.ativo and st.especial is null
       and not exists (select 1 from public.perfis p where p.ativo and p.papel = 'super_setor' and p.setor_id = st.id)
       and not exists (select 1 from public.delegacoes dl where dl.ativa and dl.tipo = 'setor' and dl.setor_id = st.id
                         and v_hoje between dl.inicio and dl.fim)
  loop
    if public._enfileirar_email('sem_resp:' || s.id || ':' || v_semana, 'SETOR_SEM_RESPONSAVEL', null, v_gest,
         '[Protocolo] O setor ' || s.nome || ' está sem ninguém para receber',
         'O setor ' || s.nome || ' está ativo, mas não tem responsável ativo nem delegação em vigor. '
         || 'Documentos encaminhados a ele ficarão parados.' || E'\n\n'
         || 'No Painel de controle, cadastre ou reative um responsável para o setor, ou desative o setor.'
         || E'\n\nAcesse o sistema' || case when v_url <> '' then ': ' || v_url else '.' end
         || E'\n\nAviso automático do Livro de Protocolo.') then
      v_n := v_n + 1;
    end if;
  end loop;

  -- nenhum ADM ativo e nenhuma delegação de ADM em vigor
  if not exists (select 1 from public.perfis where ativo and papel = 'adm')
     and not exists (select 1 from public.delegacoes dl where dl.ativa and dl.tipo = 'adm' and v_hoje between dl.inicio and dl.fim) then
    if public._enfileirar_email('sem_adm:' || v_semana, 'SEM_ADM', null, v_gest,
         '[Protocolo] Não há ADM ativo para receber documentos',
         'Não há nenhum usuário ADM ativo nem delegação de ADM em vigor. Os documentos registrados pela Portaria ficarão parados '
         || 'até que alguém os receba (o gestor também pode fazer a etapa do ADM).'
         || E'\n\nAcesse o sistema' || case when v_url <> '' then ': ' || v_url else '.' end
         || E'\n\nAviso automático do Livro de Protocolo.') then
      v_n := v_n + 1;
    end if;
  end if;
  return v_n;
end $$;

-- rotina única chamada pelo pg_cron: prazos + delegações (e o que mais vier)
create or replace function public._rotina_avisos() returns int
language plpgsql security definer set search_path = public as $$
declare v_n int := 0;
begin
  v_n := v_n + coalesce(public._verificar_sla(), 0);
  v_n := v_n + coalesce(public._verificar_delegacoes(), 0);
  return v_n;
end $$;

-- agenda no próprio Supabase (pg_cron é gratuito). Em bancos sem pg_cron (ex.: testes locais) só avisa.
do $$
begin
  begin
    create extension if not exists pg_cron;
  exception when others then
    raise notice 'pg_cron indisponível (%): os avisos automáticos não foram agendados.', sqlerrm;
    return;
  end;
  begin
    perform cron.unschedule('protocolo-avisos') where exists (select 1 from cron.job where jobname = 'protocolo-avisos');
    -- a cada 30 min, de segunda a sexta, das 08h às 18h de Fortaleza (11h às 21h UTC)
    perform cron.schedule('protocolo-avisos', '*/30 11-21 * * 1-5', 'select public._rotina_avisos()');
  exception when others then
    raise notice 'Não foi possível agendar os avisos (%).', sqlerrm;
  end;
end $$;

-- ---------------------------------------------------------------------
-- 3. ENTREGA AO PRÓPRIO ADM
-- ---------------------------------------------------------------------
alter table public.setores add column if not exists especial text;
alter table public.setores drop constraint if exists setores_especial_check;
alter table public.setores add constraint setores_especial_check check (especial is null or especial in ('adm_pessoal'));
-- (se já existir um setor reservado, ele é mantido; o nome só é usado na primeira vez)
insert into public.setores (nome, ativo, especial)
select 'Próprio ADM', false, 'adm_pessoal' where not exists (select 1 from public.setores where especial = 'adm_pessoal')
on conflict (nome) do update set especial = 'adm_pessoal', ativo = false;

-- o setor reservado não aparece nem pode ser editado no painel
create or replace function public.painel_listar_setores() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._exigir_gestor();
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'nome', s.nome, 'ativo', s.ativo,
      'usuarios', (select count(*) from public.perfis p where p.setor_id = s.id and p.ativo)) order by s.ativo desc, s.nome)
    from public.setores s where s.especial is null), '[]'::jsonb);
end $$;
select public._ajustar_funcao('public.painel_salvar_setor(bigint,text,boolean)'::regprocedure,
  $a$  if length(v_nome) not between 2 and 80 then raise exception 'O nome do setor deve ter de 2 a 80 caracteres.'; end if;$a$,
  $a$  if p_id is not null and exists (select 1 from public.setores where id = p_id and especial is not null) then
    raise exception 'Este setor é reservado pelo sistema.';
  end if;
  if length(v_nome) not between 2 and 80 then raise exception 'O nome do setor deve ter de 2 a 80 caracteres.'; end if;$a$);

create or replace function public.receber_para_mim(
  p_protocolo_id bigint, p_pin text, p_assinatura text default null, p_assinatura_modo text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid(); v_perfil public.perfis%rowtype; v_p public.protocolos%rowtype;
  v_png text; v_modo text; v_msg text; v_agora timestamptz := now(); v_setor public.setores%rowtype; v_deleg boolean;
begin
  select * into v_perfil from public.perfis where user_id = v_uid and ativo;
  v_deleg := found and v_perfil.papel not in ('adm', 'gestor') and public._tenho_delegacao_adm();
  if not found or not (v_perfil.papel in ('adm', 'gestor') or v_deleg) then
    raise exception 'Só o ADM pode receber um documento destinado a ele mesmo.' using errcode = '42501';
  end if;
  select * into v_p from public.protocolos where id = p_protocolo_id for update;
  if not found then raise exception 'Protocolo não encontrado.'; end if;
  if v_perfil.conta_teste and v_p.ambiente <> 'teste' then raise exception 'Protocolo não encontrado.'; end if;
  if v_p.status <> 'pendente_adm' then raise exception 'Este protocolo não está aguardando o ADM.'; end if;
  -- quem registrou o documento na Portaria não pode recebê-lo (segregação de funções, salvo regra do gestor)
  if not (v_perfil.papel = 'gestor' and public._param_text('gestor_ignora_segregacao', 'true') = 'true')
     and exists (select 1 from public.tramites where protocolo_id = v_p.id and usuario_id = v_uid) then
    raise exception 'Segregação de funções: você já assinou outra etapa deste protocolo.' using errcode = '42501';
  end if;
  select * into v_setor from public.setores where especial = 'adm_pessoal';
  if not found then raise exception 'Setor reservado ausente: rode a instalação novamente.'; end if;

  v_png := public._validar_assinatura(p_assinatura);
  v_modo := public._modo_assinatura(v_png, p_assinatura_modo);
  v_msg := public._checar_pin(v_uid, p_pin);
  if v_msg is not null then return jsonb_build_object('ok', false, 'erro', v_msg); end if;

  -- 2ª etapa (recebimento do ADM) e 3ª etapa (entrega a ele mesmo), no mesmo instante e com a mesma assinatura
  perform public._inserir_tramite(v_p.id, v_p.numero, 2, v_uid, v_perfil.nome, null, null, v_png, v_agora, p_assinatura_modo);
  update public.protocolos set setor_destino_id = v_setor.id, sla_limite = null where id = v_p.id;
  perform public._inserir_tramite(v_p.id, v_p.numero, 3, v_uid, v_perfil.nome, v_setor.id, v_setor.nome, v_png, v_agora, p_assinatura_modo);
  perform public._auditar(v_uid, v_perfil.nome, 'ENTREGA_AO_PROPRIO_ADM', v_p.id,
            jsonb_build_object('numero', v_p.numero, 'assinatura', v_modo, 'via_delegacao', v_deleg,
                               'como_gestor', v_perfil.papel = 'gestor'));
  return jsonb_build_object('ok', true, 'id', v_p.id, 'numero', v_p.numero);
end $$;

-- a nova ação entra na categoria "tramitação" da trilha
select public._ajustar_funcao('public._categoria_auditoria(text)'::regprocedure,
  $a$when p_acao in ('RECEBIMENTO_ADM', 'RECEBIMENTO_SETOR', 'PROTOCOLO_REENCAMINHADO', 'PROTOCOLO_DEVOLVIDO') then 'tramitacao'$a$,
  $a$when p_acao in ('RECEBIMENTO_ADM', 'RECEBIMENTO_SETOR', 'PROTOCOLO_REENCAMINHADO', 'PROTOCOLO_DEVOLVIDO', 'ENTREGA_AO_PROPRIO_ADM') then 'tramitacao'$a$);

-- ---------------------------------------------------------------------
-- 4. VERSÃO E PERMISSÕES
-- ---------------------------------------------------------------------
create or replace function public._versao_esperada() returns int language sql immutable as $$ select 22 $$;
insert into public.schema_versao (versao, arquivo) values (22, '22_espaco_avisos_entrega_adm.sql') on conflict (versao) do nothing;

revoke all on function public._uso_espaco(), public.painel_uso_espaco(), public._verificar_delegacoes(), public._rotina_avisos(),
  public.receber_para_mim(bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.painel_uso_espaco(), public.receber_para_mim(bigint, text, text, text) to authenticated;
