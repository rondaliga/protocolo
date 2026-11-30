-- =====================================================================
-- MIGRAÇÃO 19 — Delegação temporária também para o ADM (2ª etapa)
-- Rode DEPOIS da 18 (ou use instalacao_completa.sql). Pode ser executada mais de uma vez.
--
-- Antes: só o responsável por um setor (super_setor) podia delegar o recebimento (migração 16).
-- Agora: quem é ADM também pode, em Minha conta → "Delegar recebimento", indicar outra pessoa ativa
-- para substituí-lo por um período (ex.: férias). Enquanto a delegação valer, essa pessoa:
--   • enxerga o Livro como o ADM e recebe os documentos na 2ª etapa (escolhendo o setor de destino);
--   • pode reencaminhar, ajustar prazo e corrigir os dados do documento, como o ADM;
--   • vê as pendências do ADM ("Meus pendentes" e o sino) e recebe os e-mails/avisos de chegada.
-- A pessoa age sempre com o PRÓPRIO PIN e assinatura; a trilha marca "via_delegacao". A segregação de
-- funções continua valendo (quem registrou um protocolo na Portaria não o recebe como ADM).
-- Delegante, delegado ou qualquer gestor podem encerrar a delegação a qualquer momento.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. ESTRUTURA: tipo da delegação ('setor' ou 'adm'); delegação de ADM não tem setor
-- ---------------------------------------------------------------------
alter table public.delegacoes add column if not exists tipo text not null default 'setor';
alter table public.delegacoes drop constraint if exists delegacoes_tipo_check;
alter table public.delegacoes add constraint delegacoes_tipo_check check (tipo in ('setor', 'adm'));
alter table public.delegacoes alter column setor_id drop not null;
alter table public.delegacoes drop constraint if exists delegacoes_tipo_setor_check;
alter table public.delegacoes add constraint delegacoes_tipo_setor_check check ((tipo = 'adm') = (setor_id is null));

-- ---------------------------------------------------------------------
-- 2. QUEM ESTÁ SUBSTITUINDO O ADM AGORA
-- ---------------------------------------------------------------------
create or replace function public._tenho_delegacao_adm() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.delegacoes d join public.perfis p on p.user_id = d.delegado_user_id and p.ativo
     where d.tipo = 'adm' and d.delegado_user_id = public._uid() and d.ativa
       and current_date between d.inicio and d.fim)
$$;

-- delegação de SETOR (a da migração 16) não pode ser confundida com a de ADM
create or replace function public._tenho_delegacao_ativa() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.delegacoes d
     where d.tipo = 'setor' and d.delegado_user_id = public._uid() and d.ativa
       and current_date between d.inicio and d.fim)
$$;

-- para a tela: o que a pessoa logada está substituindo hoje
create or replace function public.minhas_delegacoes() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'adm', public._tenho_delegacao_adm(),
    'adm_de', (select string_agg(d.delegante_nome, ', ') from public.delegacoes d
                where d.tipo = 'adm' and d.delegado_user_id = public._uid() and d.ativa
                  and current_date between d.inicio and d.fim))
$$;

-- ---------------------------------------------------------------------
-- 3. VISIBILIDADE, PENDÊNCIAS E E-MAILS
-- ---------------------------------------------------------------------
create or replace function public.pode_ver_protocolo(p_id bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select public._tenho_delegacao_adm() or case public.meu_papel()
    when 'gestor'   then true
    when 'portaria' then true
    when 'adm'      then true
    when 'super_setor' then exists (
      select 1 from public.protocolos p
       where p.id = p_id
         and ((p.status = 'pendente_setor'
               and (p.setor_destino_id = public.meu_setor() or public._setor_delegado_para_mim(p.setor_destino_id)))
              or exists (select 1 from public.tramites t
                          where t.protocolo_id = p.id and t.etapa = 3
                            and (t.setor_id = public.meu_setor() or public._setor_delegado_para_mim(t.setor_id)))))
    else false
  end
$$;

create or replace function public._sou_responsavel(p_status text, p_devolvido boolean, p_semaforo text, p_sla boolean) returns boolean
language sql stable security definer set search_path = public as $$
  select (public._tenho_delegacao_adm() and (p_status = 'pendente_adm' or (p_status = 'pendente_setor' and p_devolvido)))
      or case public.meu_papel()
           when 'adm' then p_status = 'pendente_adm' or (p_status = 'pendente_setor' and p_devolvido)
           when 'super_setor' then p_status = 'pendente_setor' and not p_devolvido
           when 'gestor' then p_status <> 'concluido' and (p_semaforo in ('vencido', 'critico') or p_sla)
           else false end
$$;

create or replace function public.minhas_pendencias() returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare v_papel text := public.meu_papel(); v_itens jsonb; v_adm boolean := public._tenho_delegacao_adm();
begin
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_itens from (
    select v.id, v.numero, v.tipo, v.urgente, v.status, v.prazo_data, v.dias_restantes, v.semaforo,
           v.aguardando_desde, v.sla_limite, v.sla_estourado, v.setor_destino_nome, v.devolvido
      from public.v_livro v
     where v.status <> 'concluido'
       and (v.ambiente = 'producao' or public._visibilidade_teste() = 'teste')
       and (((v_papel = 'adm' or v_adm) and (v.status = 'pendente_adm' or v.devolvido))
         or (v_papel = 'super_setor' and v.status = 'pendente_setor' and not v.devolvido)
         or (v_papel = 'gestor' and (v.semaforo in ('vencido', 'critico') or v.sla_estourado)))
     order by v.sla_estourado desc, (v.semaforo = 'vencido') desc, v.urgente desc, v.dias_restantes nulls last, v.id
  ) x;
  return jsonb_build_object('papel', v_papel, 'total', jsonb_array_length(v_itens), 'itens', v_itens,
    'urgentes', (select count(*) from jsonb_array_elements(v_itens) e
                  where (e ->> 'sla_estourado')::boolean or e ->> 'semaforo' = 'vencido'));
end $$;

-- e-mails "para o ADM" passam a incluir quem o substitui hoje
create or replace function public._emails(p_papeis text[], p_setor bigint default null) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct e), '{}') from (
    select lower(email) e from public.perfis
     where ativo and email is not null and papel = any(p_papeis)
       and (papel <> 'super_setor' or p_setor is null or setor_id = p_setor)
    union
    select lower(p.email) from public.delegacoes d join public.perfis p on p.user_id = d.delegado_user_id
     where 'adm' = any(p_papeis) and d.tipo = 'adm' and d.ativa and p.ativo and p.email is not null
       and current_date between d.inicio and d.fim
  ) x
$$;

-- ---------------------------------------------------------------------
-- 4. AÇÕES DO ADM ACEITAM QUEM O SUBSTITUI
--    As funções abaixo são longas e já testadas; em vez de copiá-las inteiras, só a linha da permissão é
--    ajustada (a troca é conferida: se o trecho esperado não existir, a migração para com erro).
-- ---------------------------------------------------------------------
create or replace function public._ajustar_funcao(p_func regprocedure, p_de text, p_para text) returns void
language plpgsql as $$
declare d text := pg_get_functiondef(p_func);
begin
  if position(p_para in d) > 0 then return; end if;                -- já ajustada (migração reexecutada)
  if position(p_de in d) = 0 then
    raise exception 'Migração 19: trecho esperado não encontrado em %', p_func;
  end if;
  execute replace(d, p_de, p_para);
end $$;

select public._ajustar_funcao('public.confirmar_etapa(bigint,integer,text,text,bigint,text)'::regprocedure,
  $a$or v_perfil.papel = case p_etapa when 2 then 'adm' else 'super_setor' end) then$a$,
  $a$or v_perfil.papel = case p_etapa when 2 then 'adm' else 'super_setor' end
                       or (p_etapa = 2 and public._tenho_delegacao_adm())) then$a$);
select public._ajustar_funcao('public.confirmar_etapa(bigint,integer,text,text,bigint,text)'::regprocedure,
  $a$'via_delegacao', (p_etapa = 3 and not v_gestor and v_setor_id is distinct from v_perfil.setor_id)$a$,
  $a$'via_delegacao', ((p_etapa = 3 and not v_gestor and v_setor_id is distinct from v_perfil.setor_id)
                                 or (p_etapa = 2 and v_perfil.papel not in ('adm', 'gestor')))$a$);
select public._ajustar_funcao('public.reencaminhar_protocolo(bigint,bigint,text,text)'::regprocedure,
  $a$if not found or v_perfil.papel not in ('adm', 'gestor') then$a$,
  $a$if not found or (v_perfil.papel not in ('adm', 'gestor') and not public._tenho_delegacao_adm()) then$a$);
select public._ajustar_funcao('public.ajustar_prazo(bigint,date,text,text)'::regprocedure,
  $a$if not found or v_perfil.papel not in ('adm', 'gestor') then$a$,
  $a$if not found or (v_perfil.papel not in ('adm', 'gestor') and not public._tenho_delegacao_adm()) then$a$);
select public._ajustar_funcao('public.corrigir_dados_documento(bigint,text,text,text,text,text,text,text)'::regprocedure,
  $a$if not found or v_perfil.papel not in ('portaria', 'adm', 'gestor') then$a$,
  $a$if not found or (v_perfil.papel not in ('portaria', 'adm', 'gestor') and not public._tenho_delegacao_adm()) then$a$);

-- ---------------------------------------------------------------------
-- 5. CRIAR, LISTAR E ESCOLHER A PESSOA (setor ou ADM)
-- ---------------------------------------------------------------------
create or replace function public.usuarios_para_delegar() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := public._uid(); v_papel text;
begin
  select papel into v_papel from public.perfis where user_id = v_uid and ativo;
  if v_papel is null or v_papel not in ('super_setor', 'adm', 'gestor') then
    raise exception 'Seu perfil não pode delegar recebimento.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'user_id', p.user_id, 'nome', p.nome, 'papel', p.papel, 'setor_nome', s.nome) order by p.nome)
    from public.perfis p left join public.setores s on s.id = p.setor_id
   where p.ativo and p.user_id <> v_uid), '[]'::jsonb);
end $$;

create or replace function public.painel_delegar_recebimento(
  p_delegado_user_id uuid, p_inicio date, p_fim date, p_justificativa text, p_pin text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid(); v_perfil public.perfis%rowtype; v_delegado public.perfis%rowtype;
  v_just text; v_msg text; v_id bigint; v_tipo text; v_setor bigint;
begin
  select * into v_perfil from public.perfis where user_id = v_uid and ativo and papel in ('super_setor', 'adm');
  if not found then
    raise exception 'Apenas o ADM ou o responsável por um setor podem delegar o próprio recebimento.' using errcode = '42501';
  end if;
  v_tipo := case v_perfil.papel when 'adm' then 'adm' else 'setor' end;
  v_setor := case v_tipo when 'setor' then v_perfil.setor_id end;
  select * into v_delegado from public.perfis where user_id = p_delegado_user_id and ativo;
  if not found then raise exception 'A pessoa escolhida não está ativa no sistema.'; end if;
  if v_delegado.user_id = v_uid then raise exception 'Escolha outra pessoa para receber a delegação.'; end if;
  if p_inicio is null or p_fim is null then raise exception 'Informe o período da delegação.'; end if;
  if p_fim < p_inicio then raise exception 'A data final não pode ser anterior à inicial.'; end if;
  if p_fim < current_date then raise exception 'O período da delegação já passou; escolha datas atuais ou futuras.'; end if;
  if p_fim - p_inicio > 180 then raise exception 'O período máximo de uma delegação é de 180 dias.'; end if;
  v_just := regexp_replace(btrim(coalesce(p_justificativa, '')), '\s+', ' ', 'g');
  if length(v_just) not between 10 and 500 then raise exception 'Informe a justificativa (de 10 a 500 caracteres).'; end if;
  v_msg := public._checar_pin(v_uid, p_pin);
  if v_msg is not null then return jsonb_build_object('ok', false, 'erro', v_msg); end if;

  -- uma nova delegação desta pessoa (do mesmo tipo) substitui qualquer anterior ainda ativa
  update public.delegacoes set ativa = false, revogado_em = now(), revogado_por_nome = v_perfil.nome
   where delegante_user_id = v_uid and tipo = v_tipo and ativa;

  insert into public.delegacoes (tipo, setor_id, delegante_user_id, delegante_nome, delegado_user_id, delegado_nome,
                                 inicio, fim, justificativa)
  values (v_tipo, v_setor, v_uid, v_perfil.nome, v_delegado.user_id, v_delegado.nome, p_inicio, p_fim, v_just)
  returning id into v_id;
  perform public._auditar(v_uid, v_perfil.nome, 'DELEGACAO_CRIADA', null,
            jsonb_build_object('tipo', v_tipo, 'setor_id', v_setor, 'delegado', v_delegado.nome,
                               'inicio', p_inicio, 'fim', p_fim, 'justificativa', v_just));
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

create or replace function public.painel_listar_delegacoes() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := public._uid(); v_perfil public.perfis%rowtype;
begin
  select * into v_perfil from public.perfis where user_id = v_uid and ativo;
  if not found then raise exception 'Sessão inválida.' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', d.id, 'tipo', d.tipo, 'setor_nome', coalesce(s.nome, 'ADM (2ª etapa)'),
      'delegante_nome', d.delegante_nome, 'delegado_nome', d.delegado_nome,
      'inicio', d.inicio, 'fim', d.fim, 'justificativa', d.justificativa, 'ativa', d.ativa,
      'vigente', d.ativa and current_date between d.inicio and d.fim,
      'minha', d.delegante_user_id = v_uid,
      'pode_revogar', d.ativa and (v_perfil.papel = 'gestor' or v_uid in (d.delegante_user_id, d.delegado_user_id)),
      'criado_em', d.criado_em, 'revogado_em', d.revogado_em) order by d.ativa desc, d.criado_em desc)
    from public.delegacoes d left join public.setores s on s.id = d.setor_id
   where v_perfil.papel = 'gestor' or v_uid in (d.delegante_user_id, d.delegado_user_id)
      or (v_perfil.papel = 'super_setor' and d.setor_id = v_perfil.setor_id)
      or (v_perfil.papel = 'adm' and d.tipo = 'adm')), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- 6. VERSÃO E PERMISSÕES
-- ---------------------------------------------------------------------
create or replace function public._versao_esperada() returns int language sql immutable as $$ select 19 $$;
insert into public.schema_versao (versao, arquivo) values (19, '19_delegacao_adm.sql') on conflict (versao) do nothing;

revoke all on function public._tenho_delegacao_adm(), public._ajustar_funcao(regprocedure, text, text), public.minhas_delegacoes()
  from public, anon, authenticated;
grant execute on function public._tenho_delegacao_adm(), public.minhas_delegacoes() to authenticated;
