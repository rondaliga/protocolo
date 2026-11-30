-- =====================================================================
-- MIGRAÇÃO 21 — Tipos de documento configuráveis
-- Rode DEPOIS da 20 (ou use instalacao_completa.sql). Pode ser executada mais de uma vez.
--
-- Antes: só "Demanda judicial" e "Correspondência", com prazo e foto obrigatória em parâmetros soltos.
-- Agora: o gestor cadastra os tipos (ex.: Ofício, Intimação, Nota fiscal, Exames, Encomenda) em
-- Painel → Setores e feriados → Tipos de documento, cada um com:
--   • prazo padrão em dias úteis (0 = sem prazo);   • se é sempre URGENTE;
--   • se exige a foto do envelope;                   • ordem na lista e ativo/inativo (tipos nunca são apagados).
-- Os dois tipos existentes continuam com o mesmo código ('judicial' e 'correspondencia') e herdam os
-- valores que estavam nos parâmetros. O relatório ganha a contagem por tipo.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. TABELA
-- ---------------------------------------------------------------------
create table if not exists public.tipos_documento (
  codigo            text primary key check (codigo ~ '^[a-z0-9_]{2,40}$'),
  nome              text not null unique check (length(btrim(nome)) between 2 and 60),
  prazo_dias        int  not null default 0 check (prazo_dias between 0 and 365),
  urgente           boolean not null default false,
  foto_obrigatoria  boolean not null default false,
  ativo             boolean not null default true,
  ordem             int  not null default 100 check (ordem between 0 and 9999),
  atualizado_em     timestamptz not null default now()
);
alter table public.tipos_documento enable row level security;
revoke all on public.tipos_documento from public, anon, authenticated;
grant select on public.tipos_documento to authenticated;
drop policy if exists p_tipos_select on public.tipos_documento;
create policy p_tipos_select on public.tipos_documento for select to authenticated using (public.meu_papel() is not null);

-- os dois tipos de sempre, com os valores que estavam nos parâmetros (só na primeira vez)
insert into public.tipos_documento (codigo, nome, prazo_dias, urgente, foto_obrigatoria, ordem)
values ('correspondencia', 'Correspondência', public._param_int('prazo_correspondencia_dias', 0), false, false, 10),
       ('judicial', 'Demanda judicial', public._param_int('prazo_judicial_dias', 5), true,
        public._param_text('foto_obrigatoria_judicial', 'true') = 'true', 20)
on conflict (codigo) do nothing;

-- protocolos.tipo passa a apontar para a tabela (em vez da lista fixa)
alter table public.protocolos drop constraint if exists protocolos_tipo_check;
alter table public.protocolos drop constraint if exists protocolos_tipo_fk;
alter table public.protocolos add constraint protocolos_tipo_fk foreign key (tipo) references public.tipos_documento(codigo);

-- ---------------------------------------------------------------------
-- 2. REGRAS QUE VINHAM DO TIPO FIXO
-- ---------------------------------------------------------------------
create or replace function public._tipo_nome(p_codigo text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select nome from public.tipos_documento where codigo = p_codigo), p_codigo)
$$;

-- urgência vem do tipo (antes: "toda demanda judicial é urgente")
create or replace function public._trg_protocolos_urgencia() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.urgente := coalesce((select t.urgente from public.tipos_documento t where t.codigo = new.tipo), false);
  return new;
end $$;

-- registrar_protocolo e o texto dos e-mails: só as linhas que dependiam do tipo fixo mudam (troca conferida)
select public._ajustar_funcao('public.registrar_protocolo(text,text,text,text,boolean,text,text,text,text,text,text)'::regprocedure,
  $a$if v_tipo not in ('judicial', 'correspondencia') then raise exception 'Tipo de documento inválido.'; end if;$a$,
  $a$if not exists (select 1 from public.tipos_documento where codigo = v_tipo and ativo) then raise exception 'Tipo de documento inválido ou inativo.'; end if;$a$);
select public._ajustar_funcao('public.registrar_protocolo(text,text,text,text,boolean,text,text,text,text,text,text)'::regprocedure,
  $a$v_urg := (v_tipo = 'judicial');$a$,
  $a$v_urg := coalesce((select urgente from public.tipos_documento where codigo = v_tipo), false);$a$);
select public._ajustar_funcao('public.registrar_protocolo(text,text,text,text,boolean,text,text,text,text,text,text)'::regprocedure,
  $a$if v_tipo = 'judicial' and public._param_text('foto_obrigatoria_judicial', 'true') = 'true' then$a$,
  $a$if coalesce((select foto_obrigatoria from public.tipos_documento where codigo = v_tipo), false) then$a$);
select public._ajustar_funcao('public.registrar_protocolo(text,text,text,text,boolean,text,text,text,text,text,text)'::regprocedure,
  $a$raise exception 'Demandas judiciais exigem a foto do envelope ou da capa do documento.';$a$,
  $a$raise exception '% exige a foto do envelope ou da capa do documento.', public._tipo_nome(v_tipo);$a$);
select public._ajustar_funcao('public.registrar_protocolo(text,text,text,text,boolean,text,text,text,text,text,text)'::regprocedure,
  $a$v_dias := case v_tipo when 'judicial' then public._param_int('prazo_judicial_dias', 5)
                        else public._param_int('prazo_correspondencia_dias', 0) end;$a$,
  $a$v_dias := coalesce((select prazo_dias from public.tipos_documento where codigo = v_tipo), 0);$a$);
select public._ajustar_funcao('public._texto_email(text,text,boolean,date,timestamp with time zone,text)'::regprocedure,
  $a$case p_tipo when 'judicial' then 'Demanda judicial' else 'Correspondência' end$a$,
  $a$public._tipo_nome(p_tipo)$a$);

-- ---------------------------------------------------------------------
-- 3. LEITURA: as visões ganham o nome do tipo (colunas da migração 17 + tipo_nome no fim)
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
       p.remetente, p.num_documento, p.num_processo, p.rastreio,
       td.nome as tipo_nome
  from public.protocolos p
  left join public.tramites t1 on t1.protocolo_id = p.id and t1.etapa = 1
  left join public.tramites t2 on t2.protocolo_id = p.id and t2.etapa = 2
  left join public.tramites t3 on t3.protocolo_id = p.id and t3.etapa = 3
  left join public.setores sd on sd.id = p.setor_destino_id
  left join public.tipos_documento td on td.codigo = p.tipo;
grant select on public.v_livro_detalhe to authenticated;

create view public.v_livro with (security_invoker = true) as
select * from public.v_livro_detalhe b
 where case public._visibilidade_teste()
         when 'teste' then b.ambiente = 'teste'
         when 'todos' then true
         else b.ambiente = 'producao'
       end;
grant select on public.v_livro to authenticated;

-- ---------------------------------------------------------------------
-- 4. PAINEL DO GESTOR: listar e salvar tipos; relatório por tipo
-- ---------------------------------------------------------------------
create or replace function public.painel_listar_tipos() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._exigir_gestor();
  return coalesce((select jsonb_agg(jsonb_build_object(
      'codigo', t.codigo, 'nome', t.nome, 'prazo_dias', t.prazo_dias, 'urgente', t.urgente,
      'foto_obrigatoria', t.foto_obrigatoria, 'ativo', t.ativo, 'ordem', t.ordem,
      'protocolos', (select count(*) from public.protocolos p where p.tipo = t.codigo)) order by t.ativo desc, t.ordem, t.nome)
    from public.tipos_documento t), '[]'::jsonb);
end $$;

create or replace function public.painel_salvar_tipo(
  p_codigo text, p_nome text, p_prazo_dias int, p_urgente boolean, p_foto_obrigatoria boolean, p_ativo boolean, p_ordem int default 100)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  g public.perfis%rowtype := public._exigir_gestor();
  v_nome text := regexp_replace(btrim(coalesce(p_nome, '')), '\s+', ' ', 'g');
  v_cod text := nullif(btrim(coalesce(p_codigo, '')), ''); v_novo boolean := false; v_antes jsonb;
begin
  if length(v_nome) not between 2 and 60 then raise exception 'O nome do tipo deve ter de 2 a 60 caracteres.'; end if;
  if p_prazo_dias is null or p_prazo_dias not between 0 and 365 then raise exception 'O prazo deve ser de 0 a 365 dias úteis (0 = sem prazo).'; end if;
  if exists (select 1 from public.tipos_documento where lower(nome) = lower(v_nome) and codigo is distinct from v_cod) then
    raise exception 'Já existe um tipo com este nome.';
  end if;
  if v_cod is null then                                   -- novo: código gerado a partir do nome
    v_novo := true;
    v_cod := left(btrim(regexp_replace(lower(translate(v_nome,
               'áàâãäéèêëíìîïóòôõöúùûüçÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ', 'aaaaaeeeeiiiiooooouuuucaaaaaeeeeiiiiooooouuuuc')),
               '[^a-z0-9]+', '_', 'g'), '_'), 34);
    if length(v_cod) < 2 then v_cod := 'tipo'; end if;
    while exists (select 1 from public.tipos_documento where codigo = v_cod) loop
      v_cod := left(v_cod, 34) || '_' || (floor(random() * 9000) + 1000)::int;
    end loop;
    insert into public.tipos_documento (codigo, nome, prazo_dias, urgente, foto_obrigatoria, ativo, ordem)
    values (v_cod, v_nome, p_prazo_dias, coalesce(p_urgente, false), coalesce(p_foto_obrigatoria, false), coalesce(p_ativo, true),
            least(greatest(coalesce(p_ordem, 100), 0), 9999));
  else
    select to_jsonb(t) into v_antes from public.tipos_documento t where codigo = v_cod;
    if v_antes is null then raise exception 'Tipo de documento não encontrado.'; end if;
    if not coalesce(p_ativo, true) and not exists (select 1 from public.tipos_documento where ativo and codigo <> v_cod) then
      raise exception 'Mantenha ao menos um tipo de documento ativo.';
    end if;
    update public.tipos_documento
       set nome = v_nome, prazo_dias = p_prazo_dias, urgente = coalesce(p_urgente, false),
           foto_obrigatoria = coalesce(p_foto_obrigatoria, false), ativo = coalesce(p_ativo, true),
           ordem = least(greatest(coalesce(p_ordem, 100), 0), 9999), atualizado_em = now()
     where codigo = v_cod;
  end if;
  perform public._auditar(g.user_id, g.nome, 'TIPO_DOCUMENTO_SALVO', null,
            jsonb_strip_nulls(jsonb_build_object('codigo', v_cod, 'nome', v_nome, 'prazo_dias', p_prazo_dias, 'urgente', coalesce(p_urgente, false),
                               'foto_obrigatoria', coalesce(p_foto_obrigatoria, false), 'ativo', coalesce(p_ativo, true),
                               'novo', v_novo, 'antes', v_antes)));
  return jsonb_build_object('ok', true, 'codigo', v_cod);
end $$;

-- contagem por tipo no período (mesma regra de ambiente do relatório gerencial)
create or replace function public.painel_relatorio_tipos(p_inicio date, p_fim date, p_incluir_teste boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare g public.perfis%rowtype := public._exigir_gestor();
  v_teste boolean := coalesce(p_incluir_teste, false) and public._pode_ver_teste(g);
begin
  return coalesce((select jsonb_agg(x order by x.registrados desc, x.nome) from (
    select t.codigo, t.nome,
           count(p.id) filter (where p.id is not null)::int as registrados,
           count(p.id) filter (where p.status = 'concluido')::int as concluidos,
           count(p.id) filter (where p.status <> 'concluido')::int as em_andamento
      from public.tipos_documento t
      left join public.protocolos p on p.tipo = t.codigo
           and (p.created_at at time zone public._fuso())::date between p_inicio and p_fim
           and (v_teste or p.ambiente = 'producao')
     group by t.codigo, t.nome
    having count(p.id) > 0 or bool_or(t.ativo)) x), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- 5. VERSÃO E PERMISSÕES
-- ---------------------------------------------------------------------
create or replace function public._versao_esperada() returns int language sql immutable as $$ select 21 $$;
insert into public.schema_versao (versao, arquivo) values (21, '21_tipos_documento.sql') on conflict (versao) do nothing;

revoke all on function public._tipo_nome(text), public.painel_listar_tipos(),
  public.painel_salvar_tipo(text, text, int, boolean, boolean, boolean, int), public.painel_relatorio_tipos(date, date, boolean)
  from public, anon, authenticated;
grant execute on function public.painel_listar_tipos(), public.painel_salvar_tipo(text, text, int, boolean, boolean, boolean, int),
  public.painel_relatorio_tipos(date, date, boolean) to authenticated;
