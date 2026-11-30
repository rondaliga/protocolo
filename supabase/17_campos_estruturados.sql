-- =====================================================================
-- MIGRAÇÃO 17 — Dados do documento (campos estruturados, todos OPCIONAIS)
-- Rode DEPOIS da 16 (ou use instalacao_completa.sql). Pode ser executada mais de uma vez.
--
-- O que entra:
--  1) Quatro campos opcionais no registro da Portaria, além da descrição (que continua obrigatória):
--       • Remetente / órgão de origem   (ex.: 2ª Vara Cível de Natal)
--       • Nº do ofício / documento      (ex.: Ofício nº 123/2026)
--       • Nº do processo                (padrão CNJ conferido pelo dígito verificador e formatado;
--                                        outros formatos, como SEI, são aceitos como texto)
--       • Código de rastreio            (ex.: AA123456789BR, dos Correios)
--  2) Busca do Livro também por esses campos (o nº do processo é achado com ou sem pontuação).
--  3) Correção dos dados do documento (descrição + os quatro campos) com justificativa e PIN, no mesmo
--     espírito da correção de descrição: nada é apagado; cada alteração fica no histórico e na trilha.
--  4) Backup JSON do painel passa a trazer também o histórico de correções desses campos.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. ESTRUTURA
-- ---------------------------------------------------------------------
alter table public.protocolos
  add column if not exists remetente     text check (remetente     is null or length(remetente)     between 2 and 120),
  add column if not exists num_documento text check (num_documento is null or length(num_documento) between 1 and 60),
  add column if not exists num_processo  text check (num_processo  is null or length(num_processo)  between 3 and 40),
  add column if not exists rastreio      text check (rastreio      is null or rastreio ~ '^[A-Z0-9-]{5,40}$');

-- Histórico das correções dos quatro campos (a descrição continua em correcoes_descricao)
create table if not exists public.correcoes_dados (
  id            bigint generated always as identity primary key,
  protocolo_id  bigint not null references public.protocolos(id) on delete cascade,
  campo         text not null check (campo in ('remetente','num_documento','num_processo','rastreio')),
  valor_anterior text,
  valor_novo     text,
  justificativa text not null check (length(justificativa) between 10 and 500),
  usuario_id    uuid not null references auth.users(id),
  usuario_nome  text not null,
  corrigido_em  timestamptz not null default now()
);
create index if not exists ix_correcoes_dados_protocolo on public.correcoes_dados(protocolo_id);
alter table public.correcoes_dados enable row level security;

do $$
declare t text := 'correcoes_dados';
begin
  -- imutável como as demais tabelas de histórico (a exclusão de protocolo pelo gestor continua possível:
  -- _bloquear_alteracao libera o DELETE só dentro de excluir_protocolo)
  execute format('drop trigger if exists trg_%1$s_imutavel on public.%1$s', t);
  execute format('create trigger trg_%1$s_imutavel before update or delete on public.%1$s
                  for each row execute function public._bloquear_alteracao()', t);
  execute format('drop trigger if exists trg_%1$s_sem_truncate on public.%1$s', t);
  execute format('create trigger trg_%1$s_sem_truncate before truncate on public.%1$s
                  for each statement execute function public._bloquear_alteracao()', t);
end $$;

drop policy if exists p_correcoes_dados_select on public.correcoes_dados;
create policy p_correcoes_dados_select on public.correcoes_dados for select to authenticated
  using (public.pode_ver_protocolo(protocolo_id));
revoke all on public.correcoes_dados from anon, authenticated;
grant select on public.correcoes_dados to authenticated;

-- Os quatro campos só mudam pela função de correção (defesa em profundidade, como os demais campos originais)
create or replace function public._protocolos_guarda() returns trigger
language plpgsql as $$
begin
  if new.id is distinct from old.id or new.numero is distinct from old.numero
     or new.descricao is distinct from old.descricao or new.created_at is distinct from old.created_at
     or new.created_by is distinct from old.created_by
     or new.tipo is distinct from old.tipo
     or (new.urgente is distinct from old.urgente and coalesce(current_setting('app.alteracao_autorizada', true), '') <> 'URGENCIA') then
    raise exception 'Campos originais do protocolo são imutáveis. Use a correção com justificativa.'
      using errcode = '42501';
  end if;
  if (new.remetente is distinct from old.remetente or new.num_documento is distinct from old.num_documento
      or new.num_processo is distinct from old.num_processo or new.rastreio is distinct from old.rastreio)
     and coalesce(current_setting('app.alteracao_autorizada', true), '') <> 'DADOS_DOCUMENTO' then
    raise exception 'Os dados do documento só podem ser alterados pela correção com justificativa.' using errcode = '42501';
  end if;
  if old.setor_destino_id is not null and new.setor_destino_id is distinct from old.setor_destino_id
     and coalesce(current_setting('app.alteracao_autorizada', true), '') <> 'REDIRECIONAR' then
    raise exception 'O setor de destino só pode ser alterado por reencaminhamento ou devolução, com justificativa.' using errcode = '42501';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'pendente_adm'   and new.status = 'pendente_setor') or
       (old.status = 'pendente_setor' and new.status = 'concluido')) then
    raise exception 'Transição de status inválida.' using errcode = '42501';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------
-- 2. VALIDAÇÃO E NORMALIZAÇÃO (vazio = NULL; nunca obrigatórios)
-- ---------------------------------------------------------------------
create or replace function public._campo_texto(p text, p_min int, p_max int, p_rotulo text) returns text
language plpgsql immutable as $$
declare v text := regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g');
begin
  if v = '' then return null; end if;
  if length(v) < p_min or length(v) > p_max then
    raise exception '% deve ter entre % e % caracteres.', p_rotulo, p_min, p_max;
  end if;
  -- confere também com os espaços entre números removidos (ex.: "123 456 789 09")
  if v ~ '(?<!\d)\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?!\d)'
     or regexp_replace(v, '(\d)[\s.\-]+(?=\d)', '\1', 'g') ~ '(?<!\d)\d{11}(?!\d)' then
    raise exception '% parece conter um CPF. Informe apenas o necessário para identificar o documento.', p_rotulo;
  end if;
  return v;
end $$;

-- Nº do processo: com 20 dígitos é tratado como padrão CNJ (NNNNNNN-DD.AAAA.J.TR.OOOO): confere o dígito
-- verificador (módulo 97, Resolução CNJ 65/2008) e grava formatado. Outros formatos (ex.: SEI) ficam como texto.
create or replace function public._normalizar_processo(p text) returns text
language plpgsql immutable as $$
declare v text := regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g'); d text; dv int;
begin
  if v = '' then return null; end if;
  d := regexp_replace(v, '\D', '', 'g');
  if length(d) = 20 and v ~ '^[0-9.\-/ ]+$' then
    dv := 98 - ((substr(d, 1, 7) || substr(d, 10, 11) || '00')::numeric % 97)::int;
    if dv <> substr(d, 8, 2)::int then
      raise exception 'Nº do processo inválido: o dígito verificador não confere. Confira os números (padrão CNJ 0000000-00.0000.0.00.0000).';
    end if;
    return substr(d, 1, 7) || '-' || substr(d, 8, 2) || '.' || substr(d, 10, 4) || '.' || substr(d, 14, 1)
           || '.' || substr(d, 15, 2) || '.' || substr(d, 17, 4);
  end if;
  -- outros formatos: só tamanho e o CPF no formato usual (processos antigos podem ter 11 dígitos seguidos)
  if length(v) < 3 or length(v) > 40 then raise exception 'O nº do processo deve ter entre 3 e 40 caracteres.'; end if;
  if v ~ '(?<!\d)\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)' then
    raise exception 'O nº do processo parece conter um CPF. Informe apenas o número do processo.';
  end if;
  return v;
end $$;

create or replace function public._normalizar_rastreio(p text) returns text
language plpgsql immutable as $$
declare v text := upper(regexp_replace(coalesce(p, ''), '\s+', '', 'g'));
begin
  if v = '' then return null; end if;
  if v !~ '^[A-Z0-9-]{5,40}$' then
    raise exception 'Código de rastreio inválido: use só letras e números (ex.: AA123456789BR).';
  end if;
  if regexp_replace(v, '-', '', 'g') ~ '^\d{11}$' then
    raise exception 'O código de rastreio parece um CPF. Confira o código no envelope (ex.: AA123456789BR).';
  end if;
  return v;
end $$;

-- ---------------------------------------------------------------------
-- 3. REGISTRO (Portaria) — mesma função, com os quatro campos opcionais a mais
-- ---------------------------------------------------------------------
drop function if exists public.registrar_protocolo(text, text, text, text, boolean, text, text);
create or replace function public.registrar_protocolo(
  p_descricao text, p_pin text, p_assinatura text default null,
  p_tipo text default 'correspondencia', p_urgente boolean default false, p_foto_caminho text default null,
  p_assinatura_modo text default null,
  p_remetente text default null, p_num_documento text default null,
  p_num_processo text default null, p_rastreio text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid(); v_perfil public.perfis%rowtype; v_desc text; v_png text; v_msg text; v_modo text;
  v_agora timestamptz := now(); v_ano int; v_n int; v_num text; v_id bigint;
  v_tipo text := coalesce(p_tipo, 'correspondencia'); v_urg boolean; v_ambiente text;
  v_foto text := nullif(btrim(coalesce(p_foto_caminho, '')), ''); v_tam int;
  v_dias int; v_prazo date; v_sla timestamptz;
  v_rem text; v_doc text; v_proc text; v_rast text;
begin
  select * into v_perfil from public.perfis where user_id = v_uid and ativo;
  if not found or v_perfil.papel not in ('portaria', 'gestor') then
    raise exception 'Seu perfil não tem permissão para registrar protocolos.' using errcode = '42501';
  end if;
  if v_tipo not in ('judicial', 'correspondencia') then raise exception 'Tipo de documento inválido.'; end if;
  v_urg := (v_tipo = 'judicial');          -- toda demanda judicial é urgente; o parâmetro p_urgente é ignorado
  v_ambiente := case when v_perfil.conta_teste then 'teste' else 'producao' end;
  v_desc := public._validar_descricao(p_descricao);
  v_rem  := public._campo_texto(p_remetente, 2, 120, 'O remetente');
  v_doc  := public._campo_texto(p_num_documento, 1, 60, 'O nº do ofício/documento');
  v_proc := public._normalizar_processo(p_num_processo);
  v_rast := public._normalizar_rastreio(p_rastreio);
  v_png  := public._validar_assinatura(p_assinatura);
  v_modo := public._modo_assinatura(v_png, p_assinatura_modo);

  if v_foto is null then
    if v_tipo = 'judicial' and public._param_text('foto_obrigatoria_judicial', 'true') = 'true' then
      raise exception 'Demandas judiciais exigem a foto do envelope ou da capa do documento.';
    end if;
  else
    if v_foto !~ ('^' || v_uid::text || '/[0-9a-f-]{36}\.jpg$') then raise exception 'Caminho da foto inválido.'; end if;
    select (metadata ->> 'size')::int into v_tam from storage.objects
     where bucket_id = 'protocolo-fotos' and name = v_foto;
    if not found then raise exception 'A foto enviada não foi encontrada. Envie novamente.'; end if;
    if exists (select 1 from public.protocolo_fotos where caminho = v_foto) then
      raise exception 'Esta foto já foi usada em outro protocolo.';
    end if;
  end if;

  v_msg := public._checar_pin(v_uid, p_pin);
  if v_msg is not null then return jsonb_build_object('ok', false, 'erro', v_msg); end if;

  v_ano := extract(year from v_agora at time zone public._fuso())::int;
  insert into public.sequencias (ano, ultimo) values (v_ano, 1)
    on conflict (ano) do update set ultimo = public.sequencias.ultimo + 1
    returning ultimo into v_n;
  v_num := v_ano::text || '-' || lpad(v_n::text, 4, '0');

  v_dias := case v_tipo when 'judicial' then public._param_int('prazo_judicial_dias', 5)
                        else public._param_int('prazo_correspondencia_dias', 0) end;
  v_prazo := case when v_dias > 0 then public._somar_dias_uteis((v_agora at time zone public._fuso())::date, v_dias) end;
  v_sla := public._somar_horas_uteis(v_agora, case when v_urg then (public._param_min('sla_adm_urgente_min', 120) / 60.0)
                                                   else (public._param_min('sla_adm_min', 240) / 60.0) end);

  insert into public.protocolos (numero, descricao, status, created_at, created_by, tipo, urgente, prazo_data, sla_limite, ambiente,
                                 remetente, num_documento, num_processo, rastreio)
  values (v_num, v_desc, 'pendente_adm', v_agora, v_uid, v_tipo, v_urg, v_prazo, v_sla, v_ambiente,
          v_rem, v_doc, v_proc, v_rast) returning id into v_id;
  perform public._inserir_tramite(v_id, v_num, 1, v_uid, v_perfil.nome, null, null, v_png, v_agora, p_assinatura_modo);
  if v_foto is not null then
    insert into public.protocolo_fotos (protocolo_id, caminho, tamanho, enviado_por, enviado_em)
    values (v_id, v_foto, v_tam, v_uid, v_agora);
  end if;
  perform public._auditar(v_uid, v_perfil.nome, 'PROTOCOLO_CRIADO', v_id,
            jsonb_strip_nulls(jsonb_build_object('numero', v_num, 'descricao', v_desc, 'tipo', v_tipo, 'urgente', v_urg,
                               'prazo', v_prazo, 'foto', v_foto is not null, 'assinatura', v_modo,
                               'ambiente', v_ambiente, 'remetente', v_rem, 'num_documento', v_doc,
                               'num_processo', v_proc, 'rastreio', v_rast)));
  -- protocolo de teste não dispara e-mail real para o ADM: evita avisar a equipe de um registro fictício
  -- (os e-mails nunca trazem a descrição nem os dados do documento — LGPD)
  if v_ambiente = 'producao' then
    perform public._enfileirar_email('chegada:' || v_id, 'CHEGADA', v_id, public._emails(array['adm']),
              '[Protocolo' || case when v_urg then ' URGENTE' else '' end || '] ' || v_num || ' aguardando o ADM',
              public._texto_email(v_num, v_tipo, v_urg, v_prazo, v_sla, 'Chegou uma nova demanda na Portaria e aguarda o recebimento do ADM.'));
  end if;
  return jsonb_build_object('ok', true, 'id', v_id, 'numero', v_num, 'ambiente', v_ambiente);
end $$;

-- ---------------------------------------------------------------------
-- 4. CORREÇÃO DOS DADOS DO DOCUMENTO (descrição + quatro campos), com justificativa e PIN
-- ---------------------------------------------------------------------
create or replace function public.corrigir_dados_documento(
  p_protocolo_id bigint, p_descricao text, p_remetente text, p_num_documento text,
  p_num_processo text, p_rastreio text, p_justificativa text, p_pin text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid(); v_perfil public.perfis%rowtype; v_p public.protocolos%rowtype;
  v_just text; v_msg text; v_agora timestamptz := now();
  v_desc_atual text; v_desc text; v_novo jsonb; v_antes jsonb; v_mudou jsonb := '{}'::jsonb; c text;
begin
  select * into v_perfil from public.perfis where user_id = v_uid and ativo;
  if not found or v_perfil.papel not in ('portaria', 'adm', 'gestor') then
    raise exception 'Seu perfil não tem permissão para corrigir os dados do documento.' using errcode = '42501';
  end if;
  v_just := regexp_replace(btrim(coalesce(p_justificativa, '')), '\s+', ' ', 'g');
  if length(v_just) not between 10 and 500 then
    raise exception 'Informe uma justificativa de 10 a 500 caracteres.';
  end if;
  select * into v_p from public.protocolos where id = p_protocolo_id for update;
  if not found then raise exception 'Protocolo não encontrado.'; end if;
  -- conta técnica de teste só mexe em protocolo de teste (mesma regra de visibilidade das telas)
  if v_perfil.conta_teste and v_p.ambiente <> 'teste' then raise exception 'Protocolo não encontrado.'; end if;

  v_desc := public._validar_descricao(p_descricao);
  v_novo := jsonb_build_object(
    'remetente',     public._campo_texto(p_remetente, 2, 120, 'O remetente'),
    'num_documento', public._campo_texto(p_num_documento, 1, 60, 'O nº do ofício/documento'),
    'num_processo',  public._normalizar_processo(p_num_processo),
    'rastreio',      public._normalizar_rastreio(p_rastreio));
  v_antes := jsonb_build_object('remetente', v_p.remetente, 'num_documento', v_p.num_documento,
                                'num_processo', v_p.num_processo, 'rastreio', v_p.rastreio);
  select coalesce((select descricao_nova from public.correcoes_descricao
                    where protocolo_id = v_p.id order by id desc limit 1), v_p.descricao) into v_desc_atual;

  foreach c in array array['remetente','num_documento','num_processo','rastreio'] loop
    if (v_novo ->> c) is distinct from (v_antes ->> c) then
      v_mudou := v_mudou || jsonb_build_object(c, jsonb_build_object('anterior', v_antes -> c, 'novo', v_novo -> c));
    end if;
  end loop;
  if v_desc = v_desc_atual and v_mudou = '{}'::jsonb then
    raise exception 'Nenhum dado foi alterado.';
  end if;

  v_msg := public._checar_pin(v_uid, p_pin);
  if v_msg is not null then return jsonb_build_object('ok', false, 'erro', v_msg); end if;

  if v_desc <> v_desc_atual then
    insert into public.correcoes_descricao (protocolo_id, descricao_anterior, descricao_nova, justificativa,
                                            usuario_id, usuario_nome, corrigido_em)
    values (v_p.id, v_desc_atual, v_desc, v_just, v_uid, v_perfil.nome, v_agora);
    perform public._auditar(v_uid, v_perfil.nome, 'DESCRICAO_CORRIGIDA', v_p.id,
              jsonb_build_object('anterior', v_desc_atual, 'nova', v_desc, 'justificativa', v_just));
  end if;

  if v_mudou <> '{}'::jsonb then
    foreach c in array array['remetente','num_documento','num_processo','rastreio'] loop
      continue when not (v_mudou ? c);
      insert into public.correcoes_dados (protocolo_id, campo, valor_anterior, valor_novo, justificativa,
                                          usuario_id, usuario_nome, corrigido_em)
      values (v_p.id, c, v_antes ->> c, v_novo ->> c, v_just, v_uid, v_perfil.nome, v_agora);
    end loop;
    perform set_config('app.alteracao_autorizada', 'DADOS_DOCUMENTO', true);
    update public.protocolos
       set remetente = v_novo ->> 'remetente', num_documento = v_novo ->> 'num_documento',
           num_processo = v_novo ->> 'num_processo', rastreio = v_novo ->> 'rastreio'
     where id = v_p.id;
    perform set_config('app.alteracao_autorizada', '', true);
    perform public._auditar(v_uid, v_perfil.nome, 'DADOS_DOCUMENTO_CORRIGIDOS', v_p.id,
              jsonb_build_object('numero', v_p.numero, 'alteracoes', v_mudou, 'justificativa', v_just));
  end if;
  return jsonb_build_object('ok', true, 'id', v_p.id);
end $$;

-- a nova ação entra na categoria "correção" da trilha (demais categorias como na migração 08)
create or replace function public._categoria_auditoria(p_acao text) returns text
language sql immutable as $$
  select case
    when p_acao in ('LOGIN', 'LOGOUT', 'LOGOUT_INATIVIDADE', 'FALHA_PIN', 'USUARIO_BLOQUEADO') then 'acesso'
    when p_acao = 'PROTOCOLO_CRIADO' then 'protocolo'
    when p_acao in ('RECEBIMENTO_ADM', 'RECEBIMENTO_SETOR', 'PROTOCOLO_REENCAMINHADO', 'PROTOCOLO_DEVOLVIDO') then 'tramitacao'
    when p_acao in ('DESCRICAO_CORRIGIDA', 'DADOS_DOCUMENTO_CORRIGIDOS') then 'correcao'
    when p_acao = 'PRAZO_AJUSTADO' or p_acao like 'ALERTA\_%' then 'prazo'
    when p_acao like 'IMPRESSAO\_%' then 'impressao'
    when p_acao in ('PIN_ALTERADO', 'SENHA_ALTERADA') then 'seguranca'
    else 'administracao' end
$$;

-- ---------------------------------------------------------------------
-- 5. LEITURA: visões (mesmas colunas da migração 15 + os quatro campos no fim), detalhe e busca
-- ---------------------------------------------------------------------
drop view if exists public.v_livro;
drop view if exists public.v_livro_detalhe;

create view public.v_livro_detalhe with (security_invoker = true) as
select p.id, p.numero, p.status, p.created_at,
       coalesce((select c.descricao_nova from public.correcoes_descricao c
                  where c.protocolo_id = p.id order by c.id desc limit 1), p.descricao) as descricao,
       (select count(*) from public.correcoes_descricao c where c.protocolo_id = p.id)::int as n_correcoes,
       t1.recebido_em as e1_em, t1.usuario_nome as e1_usuario, t1.assinatura_tipo as e1_tipo,
       (t1.assinatura_png is not null) as e1_png,
       t2.recebido_em as e2_em, t2.usuario_nome as e2_usuario, t2.assinatura_tipo as e2_tipo,
       (t2.assinatura_png is not null) as e2_png,
       t3.recebido_em as e3_em, t3.usuario_nome as e3_usuario, t3.assinatura_tipo as e3_tipo,
       (t3.assinatura_png is not null) as e3_png, t3.setor_nome as e3_setor,
       p.tipo, p.urgente, p.prazo_data,
       public._dias_restantes(p.prazo_data, p.status) as dias_restantes,
       public._semaforo(p.prazo_data, p.status) as semaforo,
       p.setor_destino_id, sd.nome as setor_destino_nome, p.sla_limite,
       (p.status <> 'concluido' and p.sla_limite is not null and now() > p.sla_limite) as sla_estourado,
       case p.status when 'pendente_adm' then t1.recebido_em
                     when 'pendente_setor' then coalesce((select max(m.em) from public.movimentacoes m where m.protocolo_id = p.id), t2.recebido_em)
       end as aguardando_desde,
       (select count(*) from public.protocolo_fotos f where f.protocolo_id = p.id)::int as n_fotos,
       p.devolvido,
       (select m.de_setor_nome from public.movimentacoes m where m.protocolo_id = p.id and p.devolvido order by m.id desc limit 1) as devolvido_por,
       (select count(*) from public.movimentacoes m where m.protocolo_id = p.id)::int as n_movimentacoes,
       p.ambiente,
       p.remetente, p.num_documento, p.num_processo, p.rastreio
  from public.protocolos p
  left join public.tramites t1 on t1.protocolo_id = p.id and t1.etapa = 1
  left join public.tramites t2 on t2.protocolo_id = p.id and t2.etapa = 2
  left join public.tramites t3 on t3.protocolo_id = p.id and t3.etapa = 3
  left join public.setores sd on sd.id = p.setor_destino_id;
grant select on public.v_livro_detalhe to authenticated;

create view public.v_livro with (security_invoker = true) as
select * from public.v_livro_detalhe b
 where case public._visibilidade_teste()
         when 'teste' then b.ambiente = 'teste'
         when 'todos' then true
         else b.ambiente = 'producao'
       end;
grant select on public.v_livro to authenticated;

create or replace function public.detalhe_protocolo(p_id bigint) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare v jsonb;
begin
  select to_jsonb(x) into v from public.v_livro_detalhe x where x.id = p_id;
  if v is null then return null; end if;
  return v || jsonb_build_object(
    'descricao_original', (select descricao from public.protocolos where id = p_id),
    'etapas', coalesce((select jsonb_agg(jsonb_build_object(
                'etapa', t.etapa, 'recebido_em', t.recebido_em, 'usuario', t.usuario_nome,
                'setor', t.setor_nome, 'assinatura_tipo', t.assinatura_tipo,
                'assinatura_png', t.assinatura_png, 'selo', t.selo) order by t.etapa)
                from public.tramites t where t.protocolo_id = p_id), '[]'::jsonb),
    'correcoes', coalesce((select jsonb_agg(jsonb_build_object(
                'corrigido_em', c.corrigido_em, 'usuario', c.usuario_nome, 'anterior', c.descricao_anterior,
                'nova', c.descricao_nova, 'justificativa', c.justificativa) order by c.id)
                from public.correcoes_descricao c where c.protocolo_id = p_id), '[]'::jsonb),
    'correcoes_dados', coalesce((select jsonb_agg(jsonb_build_object(
                'corrigido_em', c.corrigido_em, 'usuario', c.usuario_nome, 'campo', c.campo,
                'anterior', c.valor_anterior, 'novo', c.valor_novo, 'justificativa', c.justificativa) order by c.id)
                from public.correcoes_dados c where c.protocolo_id = p_id), '[]'::jsonb),
    'prazos', coalesce((select jsonb_agg(jsonb_build_object(
                'ajustado_em', h.ajustado_em, 'usuario', h.usuario_nome, 'anterior', h.prazo_anterior,
                'novo', h.prazo_novo, 'justificativa', h.justificativa) order by h.id)
                from public.prazo_historico h where h.protocolo_id = p_id), '[]'::jsonb),
    'movimentacoes', coalesce((select jsonb_agg(jsonb_build_object(
                'tipo', m.tipo, 'em', m.em, 'usuario', m.usuario_nome, 'de', m.de_setor_nome, 'para', m.para_setor_nome,
                'justificativa', m.justificativa) order by m.id)
                from public.movimentacoes m where m.protocolo_id = p_id), '[]'::jsonb),
    'fotos', coalesce((select jsonb_agg(jsonb_build_object('caminho', f.caminho, 'enviado_em', f.enviado_em) order by f.id)
                from public.protocolo_fotos f where f.protocolo_id = p_id), '[]'::jsonb));
end $$;

-- Busca do Livro: nº do protocolo, descrição e os quatro campos; nº do processo também só pelos dígitos
create or replace function public.listar_livro(
  p_q text default null, p_status text default null,
  p_data_ini date default null, p_data_fim date default null,
  p_limite int default 25, p_offset int default 0,
  p_alerta text default null, p_ordem text default 'recentes', p_incluir_teste boolean default false)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare v_like text; v_total bigint; v_itens jsonb; v_hoje date := (now() at time zone public._fuso())::date;
  v_so_producao boolean; v_dig text;
begin
  p_limite := least(greatest(coalesce(p_limite, 25), 1), 500);
  p_offset := greatest(coalesce(p_offset, 0), 0);
  v_like := case when nullif(btrim(p_q), '') is null then null
                 else '%' || replace(replace(replace(left(btrim(p_q), 100), '\', '\\'), '%', '\%'), '_', '\_') || '%' end;
  -- busca "só pelos dígitos" do processo: quando o texto buscado é um número (com ou sem pontuação), de 7 dígitos ou mais
  v_dig := case when btrim(coalesce(p_q, '')) ~ '^[0-9.\-/ ]+$' then nullif(regexp_replace(p_q, '\D', '', 'g'), '') end;
  if v_dig is not null and length(v_dig) < 7 then v_dig := null; end if;
  v_so_producao := public._visibilidade_teste() = 'todos' and not coalesce(p_incluir_teste, false);

  with f as (
    select v.* from public.v_livro v
     where (v_like is null or v.numero ilike v_like or v.descricao ilike v_like
            or v.remetente ilike v_like or v.num_documento ilike v_like or v.num_processo ilike v_like
            or v.rastreio ilike v_like
            or (v_dig is not null and regexp_replace(coalesce(v.num_processo, ''), '\D', '', 'g') like '%' || v_dig || '%'))
       and (p_status is null or v.status = p_status)
       and (p_data_ini is null or (v.created_at at time zone public._fuso())::date >= p_data_ini)
       and (p_data_fim is null or (v.created_at at time zone public._fuso())::date <= p_data_fim)
       and (not v_so_producao or v.ambiente = 'producao')
       and (p_alerta is null
            or (p_alerta = 'abertos'    and v.status <> 'concluido')
            or (p_alerta = 'vencidos'   and v.semaforo = 'vencido')
            or (p_alerta = 'criticos'   and v.semaforo = 'critico')
            or (p_alerta = 'sla'        and v.sla_estourado)
            or (p_alerta = 'urgentes'   and v.urgente and v.status <> 'concluido')
            or (p_alerta = 'semana'     and v.status <> 'concluido' and v.prazo_data between v_hoje and v_hoje + 7)
            or (p_alerta = 'devolvidos' and v.devolvido and v.status <> 'concluido')
            or (p_alerta = 'meus'       and public._sou_responsavel(v.status, v.devolvido, v.semaforo, v.sla_estourado)))
  ), o as (
    select f.*, row_number() over (
             order by case when p_ordem = 'prazo' then (f.status = 'concluido') end,
                      case when p_ordem = 'prazo' then f.prazo_data end nulls last,
                      case when p_ordem = 'prazo' then f.urgente end desc,
                      f.id desc) as rn
      from f
  )
  select (select count(*) from f),
         coalesce((select jsonb_agg(to_jsonb(o) - 'rn' order by o.rn) from o where o.rn > p_offset and o.rn <= p_offset + p_limite), '[]'::jsonb)
    into v_total, v_itens;
  return jsonb_build_object('total', v_total, 'itens', v_itens, 'pode_ver_teste', public._meu_pode_ver_teste());
end $$;

-- Backup JSON do painel: inclui o histórico de correções dos dados do documento
create or replace function public.exportar_backup() returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_perfil public.perfis%rowtype; v_prot jsonb; v_tram jsonb; v_aud jsonb; v_mov jsonb; v_corr jsonb;
begin
  select * into v_perfil from public.perfis where user_id = public._uid() and ativo;
  if not found or v_perfil.papel <> 'gestor' then
    raise exception 'Apenas o gestor pode exportar o backup.' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]'::jsonb) into v_prot from public.protocolos p;
  select coalesce(jsonb_agg((to_jsonb(t) - 'assinatura_png') order by t.id), '[]'::jsonb) into v_tram from public.tramites t;
  select coalesce(jsonb_agg(to_jsonb(m) order by m.id), '[]'::jsonb) into v_mov from public.movimentacoes m;
  select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]'::jsonb) into v_corr from public.correcoes_dados c;
  select coalesce(jsonb_agg(to_jsonb(a) order by a.id), '[]'::jsonb) into v_aud from public.auditoria a;
  perform public._auditar(public._uid(), v_perfil.nome, 'BACKUP_EXPORTADO', null,
            jsonb_build_object('protocolos', jsonb_array_length(v_prot), 'tramites', jsonb_array_length(v_tram),
                               'eventos', jsonb_array_length(v_aud)));
  return jsonb_build_object('gerado_em', now(), 'versao_schema', public.versao_schema(),
                            'protocolos', v_prot, 'tramites', v_tram, 'movimentacoes', v_mov,
                            'correcoes_dados', v_corr, 'auditoria', v_aud);
end $$;

-- ---------------------------------------------------------------------
-- 6. VERSÃO DO BANCO
--    A verificação da instalação passa a perguntar a versão esperada a _versao_esperada(): as próximas
--    migrações só redefinem essa função, sem copiar o painel_diagnostico inteiro.
-- ---------------------------------------------------------------------
create or replace function public._versao_esperada() returns int language sql immutable as $$ select 17 $$;
do $$
declare d text := pg_get_functiondef('public.painel_diagnostico()'::regprocedure);
begin
  if d ~ 'v_arquivos int := \d+;' then
    execute regexp_replace(d, 'v_arquivos int := \d+;', 'v_arquivos int := public._versao_esperada();');
  end if;
end $$;

insert into public.schema_versao (versao, arquivo) values (17, '17_campos_estruturados.sql') on conflict (versao) do nothing;

-- ---------------------------------------------------------------------
-- 7. PERMISSÕES
-- ---------------------------------------------------------------------
revoke all on function public._campo_texto(text, int, int, text), public._normalizar_processo(text),
  public._normalizar_rastreio(text), public._versao_esperada(),
  public.registrar_protocolo(text, text, text, text, boolean, text, text, text, text, text, text),
  public.corrigir_dados_documento(bigint, text, text, text, text, text, text, text),
  public.detalhe_protocolo(bigint), public.exportar_backup(),
  public.listar_livro(text, text, date, date, int, int, text, text, boolean)
  from public, anon, authenticated;
grant execute on function
  public.registrar_protocolo(text, text, text, text, boolean, text, text, text, text, text, text),
  public.corrigir_dados_documento(bigint, text, text, text, text, text, text, text),
  public.detalhe_protocolo(bigint), public.exportar_backup(),
  public.listar_livro(text, text, date, date, int, int, text, text, boolean)
  to authenticated;
