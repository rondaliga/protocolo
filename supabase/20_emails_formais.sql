-- =====================================================================
-- MIGRAÇÃO 20 — E-mails com aparência institucional e boas-vindas formal
-- Rode DEPOIS da 19 (ou use instalacao_completa.sql). Pode ser executada mais de uma vez.
--
--  1) Avisos (chegada, encaminhado, reencaminhado, devolvido, prazo próximo/vencido e teste):
--     a versão visual deixa de ser "texto corrido numa caixa" e passa a ter cabeçalho com o logotipo,
--     selo de URGENTE/PRAZO VENCIDO, quadro com Protocolo/Tipo/Prazo e o botão "Abrir o protocolo",
--     que leva direto ao protocolo (mesmo link do QR Code). O texto simples continua igual (reserva).
--  2) Boas-vindas ao novo usuário: mensagem formal, com o papel da pessoa explicado, os dados de acesso
--     num quadro fácil de copiar, o passo a passo do primeiro acesso e as orientações de segurança.
--  3) O e-mail de teste do painel passa a ter também a versão visual.
-- Continua valendo: nenhum e-mail traz a descrição nem os dados do documento (LGPD).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. PEÇAS COMUNS
-- ---------------------------------------------------------------------
-- endereço do logotipo publicado junto com o site (só se o endereço do sistema estiver configurado)
create or replace function public._email_logo_url() returns text
language sql stable security definer set search_path = public as $$
  select case when public._param_text('url_sistema', '') ~ '^https://[^\s"''<>]+$'
              then regexp_replace(public._param_text('url_sistema', ''), '/+$', '') || '/assets/logo.png' end
$$;

-- moldura comum: cabeçalho azul com logotipo, conteúdo e rodapé (tabelas e estilos em linha: Outlook/Gmail)
create or replace function public._email_moldura(
  p_titulo_pagina text, p_previa text, p_cabecalho_sub text, p_conteudo text, p_rodape text, p_logo text default null)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  f constant text := 'font-family:Segoe UI,Helvetica,Arial,sans-serif;';
  v_logo text := coalesce(nullif(btrim(coalesce(p_logo, '')), ''), public._email_logo_url());
begin
  if v_logo is not null and (v_logo !~ '^https?://[^\s"''<>]+\.(png|jpe?g|gif)$' or length(v_logo) > 300) then v_logo := null; end if;
  return '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    || '<meta name="color-scheme" content="light"><title>' || public._html_esc(p_titulo_pagina) || '</title></head>'
    || '<body style="margin:0;padding:0;background:#eef2f6;">'
    || '<div style="display:none;max-height:0;overflow:hidden;opacity:0;">' || public._html_esc(coalesce(p_previa, '')) || '</div>'
    || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#eef2f6"><tr><td align="center" style="padding:28px 12px;">'
    || '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #d3dce5;">'
    -- faixa superior fina (detalhe de acabamento)
    || '<tr><td height="5" bgcolor="#2e7aa8" style="height:5px;line-height:5px;font-size:0;background:#2e7aa8;">&nbsp;</td></tr>'
    -- cabeçalho
    || '<tr><td bgcolor="#1f4e6e" style="padding:22px 30px;background:#1f4e6e;">'
    || '<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="left"><tr>'
    || case when v_logo is not null then
         '<td valign="middle" style="padding-right:16px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
         || '<td align="center" valign="middle" width="56" height="56" bgcolor="#ffffff" style="width:56px;height:56px;background:#ffffff;border-radius:12px;">'
         || '<img src="' || public._html_esc(v_logo) || '" alt="" width="40" height="40" style="display:block;margin:0 auto;border:0;width:40px;height:40px;"></td></tr></table></td>'
       else '' end
    || '<td valign="middle" align="left">'
    || '<div style="' || f || 'font-size:20px;font-weight:600;color:#ffffff;letter-spacing:.3px;line-height:1.25;">Livro de Protocolo Eletrônico</div>'
    || case when coalesce(p_cabecalho_sub, '') <> '' then
         '<div style="' || f || 'font-size:12px;color:#cfe0ee;margin-top:4px;letter-spacing:1.2px;">' || public._html_esc(upper(p_cabecalho_sub)) || '</div>'
       else '' end
    || '</td></tr></table></td></tr>'
    || p_conteudo
    -- rodapé
    || '<tr><td bgcolor="#f4f7fa" style="padding:16px 36px;background:#f4f7fa;border-top:1px solid #e1e8ef;' || f
    ||   'font-size:11.5px;line-height:1.5;color:#7a8896;text-align:center;">' || public._html_esc(coalesce(p_rodape, '')) || '</td></tr>'
    || '</table></td></tr></table></body></html>';
end $$;

-- ---------------------------------------------------------------------
-- 2. AVISOS: versão visual montada a partir do texto padrão de _texto_email()
--    (introdução, linhas "Protocolo: / Tipo: / Prazo:", linha "Acesse o sistema..." e nota final)
-- ---------------------------------------------------------------------
create or replace function public._texto_para_html_email(p_assunto text, p_corpo text) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  f constant text := 'font-family:Segoe UI,Helvetica,Arial,sans-serif;';
  l text; m text[]; v_fase int := 0;
  v_intro text := ''; v_linhas text := ''; v_notas text := ''; v_num text;
  v_url text := regexp_replace(public._param_text('url_sistema', ''), '/+$', '');
  v_titulo text := regexp_replace(coalesce(p_assunto, ''), '^\[[^]]*\]\s*', '');
  v_selo text := ''; v_botao text := ''; v_link text;
begin
  for l in select btrim(x) from unnest(string_to_array(coalesce(p_corpo, ''), E'\n')) x loop
    continue when l = '';
    m := regexp_match(l, '^(Protocolo|Tipo|Prazo|Setor|Destino): (.+)$');
    if m is not null then
      v_fase := 1;
      if m[1] = 'Protocolo' then v_num := m[2]; end if;
      v_linhas := v_linhas
        || '<tr><td style="padding:11px 0;border-bottom:1px solid #e1e8ef;' || f || 'font-size:11.5px;letter-spacing:1px;text-transform:uppercase;color:#6b7c8c;width:34%;">'
        || public._html_esc(m[1]) || '</td><td style="padding:11px 0;border-bottom:1px solid #e1e8ef;' || f
        || case when m[1] = 'Protocolo' then 'font-size:18px;font-weight:700;letter-spacing:.5px;color:#1f4e6e;'
                else 'font-size:15px;font-weight:600;color:#1b2733;' end
        || '">' || public._html_esc(m[2]) || '</td></tr>';
      continue;
    end if;
    continue when l ~* '^acesse o sistema';                      -- vira o botão
    if v_fase = 0 then
      v_intro := v_intro || '<p style="margin:0 0 12px;">' || public._html_esc(l) || '</p>';
    else
      v_notas := v_notas || '<p style="margin:0 0 6px;">' || public._html_esc(l) || '</p>';
    end if;
  end loop;

  if p_assunto ~* 'vencido' then
    v_selo := 'PRAZO VENCIDO';
  elsif p_assunto ~* 'urgente' then
    v_selo := 'URGENTE';
  end if;
  if v_url ~ '^https://[^\s"''<>]+$' then
    v_link := v_url || '/' || case when v_num ~ '^[0-9A-Za-z-]{3,30}$' then '#p=' || v_num else '' end;
    v_botao := '<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:26px auto 4px;"><tr>'
      || '<td align="center" bgcolor="#1f4e6e" style="border-radius:6px;"><a href="' || public._html_esc(v_link) || '" style="display:inline-block;padding:13px 36px;'
      || f || 'font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:6px;letter-spacing:.3px;">'
      || case when v_num is not null then 'Abrir o protocolo ' || public._html_esc(v_num) else 'Acessar o sistema' end || '</a></td></tr></table>';
  end if;

  return public._email_moldura(
    coalesce(nullif(v_titulo, ''), 'Aviso'), v_titulo, 'Aviso automático',
    -- título, selo e introdução
    '<tr><td style="padding:30px 36px 6px;' || f || 'color:#1b2733;font-size:15px;line-height:1.65;">'
    || case when v_selo <> '' then '<div style="margin:0 0 12px;"><span style="display:inline-block;background:#fde8e8;color:#b42318;border:1px solid #f5b5b0;'
         || 'border-radius:999px;padding:4px 12px;' || f || 'font-size:11.5px;font-weight:700;letter-spacing:1.2px;">' || v_selo || '</span></div>' else '' end
    || '<div style="font-size:19px;font-weight:600;color:#1f4e6e;margin:0 0 14px;line-height:1.35;">' || public._html_esc(v_titulo) || '</div>'
    || v_intro || '</td></tr>'
    -- quadro com os dados
    || case when v_linhas <> '' then
         '<tr><td style="padding:6px 36px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f5f8fb" '
         || 'style="background:#f5f8fb;border:1px solid #d3dce5;border-top:4px solid #1f4e6e;border-radius:6px;"><tr><td style="padding:4px 22px 8px;">'
         || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">' || v_linhas || '</table></td></tr></table>'
         || v_botao || '</td></tr>'
       else '<tr><td style="padding:0 36px;">' || v_botao || '</td></tr>' end
    -- nota final
    || '<tr><td style="padding:22px 36px 28px;' || f || 'font-size:12.5px;line-height:1.6;color:#6b7c8c;">' || v_notas || '</td></tr>',
    'Mensagem automática do Livro de Protocolo Eletrônico. Não responda a este e-mail.');
end $$;

-- ---------------------------------------------------------------------
-- 3. E-MAIL DE TESTE (painel): agora com a versão visual
-- ---------------------------------------------------------------------
create or replace function public.painel_email_teste() returns jsonb
language plpgsql security definer set search_path = public as $$
declare g public.perfis%rowtype := public._exigir_gestor(); v_id bigint; v_ok boolean; v_corpo text;
begin
  if g.email is null then raise exception 'Seu usuário não tem e-mail cadastrado.'; end if;
  perform public._conciliar_envios();
  v_corpo := 'Este é um e-mail de teste do Livro de Protocolo. Se você o recebeu, o envio de avisos está funcionando.'
          || E'\n\nAviso automático do Livro de Protocolo.';
  insert into public.fila_email (chave, evento, destinatarios, assunto, corpo, corpo_html)
  values ('teste:' || g.user_id || ':' || extract(epoch from clock_timestamp())::bigint, 'TESTE', array[lower(g.email)],
          '[Protocolo] E-mail de teste', v_corpo, public._texto_para_html_email('[Protocolo] E-mail de teste', v_corpo))
  returning id into v_id;
  perform public._auditar(g.user_id, g.nome, 'EMAIL_TESTE', null, jsonb_build_object('destino', lower(g.email)));
  select (status = 'enviando') into v_ok from public.fila_email where id = v_id;
  return jsonb_build_object('ok', true, 'imediato', coalesce(v_ok, false), 'destino', lower(g.email));
end $$;

-- ---------------------------------------------------------------------
-- 4. BOAS-VINDAS AO NOVO USUÁRIO (mesmas regras de segurança da migração 11: confere que senha e PIN são os
--    provisórios e o texto com as credenciais é apagado do banco assim que o e-mail sai)
-- ---------------------------------------------------------------------
create or replace function public.painel_enviar_acesso(
  p_user_id uuid, p_senha text, p_pin text, p_url text, p_unidade text default null, p_logo_url text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  g public.perfis%rowtype := public._exigir_gestor(); u public.perfis%rowtype; v_enc text;
  v_url text := btrim(coalesce(p_url, '')); v_un text := regexp_replace(btrim(coalesce(p_unidade, '')), '\s+', ' ', 'g');
  v_corpo text; v_html text; v_id bigint; v_senha text; v_setor text;
  v_quando text; v_acesso text; v_dados text; v_papel text; v_missao text; v_passo text;
  f constant text := 'font-family:Segoe UI,Helvetica,Arial,sans-serif;'; c_azul constant text := '#1f4e6e';
begin
  perform public._limpar_boas_vindas();
  select * into u from public.perfis where user_id = p_user_id;
  if not found or u.email is null then raise exception 'Usuário não encontrado ou sem e-mail.'; end if;
  if not u.deve_trocar_pin then raise exception 'Este usuário já concluiu o primeiro acesso. Use "Redefinir" para gerar novos dados.'; end if;
  if p_pin is null or u.pin_hash is null or crypt(p_pin, u.pin_hash) <> u.pin_hash then
    raise exception 'O PIN informado não é o PIN provisório deste usuário.';
  end if;
  if coalesce(u.deve_trocar_senha, false) then
    select encrypted_password into v_enc from auth.users where id = p_user_id;
    if p_senha is null or v_enc is null or crypt(p_senha, v_enc) <> v_enc then
      raise exception 'A senha informada não é a senha provisória deste usuário.';
    end if;
  end if;
  if v_url !~ '^https?://[^\s"''<>]+$' or length(v_url) > 200 then v_url := ''; end if;
  if length(v_un) > 120 or v_un ~ '[\r\n]' then v_un := ''; end if;
  select nome into v_setor from public.setores where id = u.setor_id;

  v_senha := case when coalesce(u.deve_trocar_senha, false) then p_senha else 'a mesma que você já utiliza' end;
  v_quando := to_char(now() at time zone public._fuso(), 'DD/MM/YYYY "às" HH24:MI');
  v_papel := case u.papel when 'portaria' then 'Portaria' when 'adm' then 'Administração (ADM)'
                          when 'super_setor' then 'Responsável pelo setor ' || coalesce(v_setor, '') else 'Gestão' end;
  v_missao := case u.papel
    when 'portaria' then 'Caberá a você registrar a chegada de cada documento, o primeiro passo da cadeia de custódia, que garante a rastreabilidade de tudo o que entra na instituição.'
    when 'adm' then 'Caberá a você receber os documentos registrados pela Portaria e encaminhá-los ao setor responsável, acompanhando os prazos até a entrega.'
    when 'super_setor' then 'Caberá a você confirmar o recebimento dos documentos destinados ao setor ' || coalesce(v_setor, '') || ', concluindo a tramitação com a sua assinatura.'
    else 'Caberá a você acompanhar todo o fluxo, gerir usuários, setores e prazos e zelar pela trilha de auditoria do sistema.' end;

  -- ---------- versão em texto simples (reserva) ----------
  v_corpo := 'Prezado(a) ' || u.nome || ',' || E'\n\n'
    || 'É com satisfação que lhe damos as boas-vindas ao Livro de Protocolo Eletrônico'
    || case when v_un <> '' then ' da ' || v_un else '' end || '.' || E'\n\n'
    || 'Seu perfil: ' || v_papel || '. ' || v_missao || E'\n\n'
    || 'DADOS DE ACESSO' || E'\n'
    || 'Usuário: ' || u.email || E'\n'
    || 'Senha provisória: ' || v_senha || E'\n'
    || 'PIN provisório: ' || p_pin || E'\n'
    || case when v_url <> '' then 'Endereço: ' || v_url || E'\n' else '' end || E'\n'
    || 'PRIMEIRO ACESSO' || E'\n'
    || '1. Entre com o seu e-mail e a senha provisória.' || E'\n'
    || '2. Defina uma nova senha (10 a 72 caracteres, com letras e números) e um novo PIN (4 a 6 dígitos).' || E'\n'
    || '3. Pronto: o PIN passa a ser a sua assinatura em cada recebimento.' || E'\n\n'
    || 'O acesso é pessoal e intransferível. Não compartilhe sua senha nem seu PIN e exclua esta mensagem após o primeiro acesso.' || E'\n\n'
    || 'Atenciosamente,' || E'\n' || g.nome || E'\n' || 'Gestão do Livro de Protocolo' || case when v_un <> '' then ' · ' || v_un else '' end || E'\n\n'
    || 'Mensagem automática. Não responda a este e-mail.';

  -- ---------- versão visual ----------
  -- cada dado fica sozinho na sua célula: um duplo clique seleciona só o valor
  -- nome do campo em cima e valor embaixo, na largura toda: no celular a senha não quebra no meio
  v_acesso := '<tr><td style="padding:13px 0 3px;' || f || 'font-size:11px;letter-spacing:1.2px;text-transform:uppercase;color:#6b7c8c;">%L</td></tr>'
           || '<tr><td style="padding:0 0 13px;border-bottom:1px solid #dbe5ee;' || f || 'font-size:17px;color:#1b2733;font-weight:600;overflow-wrap:anywhere;">'
           || '<span style="user-select:all;-webkit-user-select:all;">%V</span></td></tr>';
  v_dados := replace(replace(v_acesso, '%L', 'Usuário'), '%V', public._html_esc(u.email))
    || replace(replace(v_acesso, '%L', 'Senha provisória'), '%V',
         case when coalesce(u.deve_trocar_senha, false)
              then '<span style="font-family:Consolas,Menlo,monospace;font-size:17px;letter-spacing:.5px;">' || public._html_esc(p_senha) || '</span>'
              else public._html_esc(v_senha) end)
    || replace(replace(v_acesso, '%L', 'PIN provisório'), '%V',
         '<span style="font-family:Consolas,Menlo,monospace;font-size:18px;letter-spacing:4px;">' || public._html_esc(p_pin) || '</span>');
  -- passo numerado (círculo azul + texto)
  v_passo := '<tr><td valign="top" width="40" style="padding:0 0 14px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
    || '<td align="center" valign="middle" width="28" height="28" bgcolor="' || c_azul || '" style="width:28px;height:28px;border-radius:14px;background:' || c_azul || ';'
    || f || 'font-size:13px;font-weight:700;color:#ffffff;">%N</td></tr></table></td>'
    || '<td valign="top" style="padding:3px 0 14px;' || f || 'font-size:14px;line-height:1.6;color:#1b2733;">%T</td></tr>';

  v_html := public._email_moldura('Boas-vindas ao Livro de Protocolo', 'Seja bem-vindo(a) ao Livro de Protocolo Eletrônico. Seus dados de acesso estão aqui.',
    v_un,
    -- destaque de boas-vindas
    '<tr><td bgcolor="#f0f6fb" style="padding:34px 40px 28px;background:#f0f6fb;border-bottom:1px solid #dbe5ee;' || f || '">'
    || '<div style="font-size:12px;font-weight:700;letter-spacing:2px;color:#2e7aa8;margin:0 0 8px;">BOAS-VINDAS</div>'
    || '<div style="font-size:24px;font-weight:600;color:' || c_azul || ';line-height:1.3;margin:0 0 14px;">Prezado(a) ' || public._html_esc(u.nome) || ',</div>'
    || '<div style="font-size:15px;line-height:1.7;color:#2c3e50;">É com satisfação que lhe damos as boas-vindas ao <strong>Livro de Protocolo Eletrônico</strong>'
    || case when v_un <> '' then ' da <strong>' || public._html_esc(v_un) || '</strong>' else '' end
    || ', o sistema que registra, com data, hora e assinatura, cada etapa do caminho de um documento dentro da instituição.</div>'
    || '</td></tr>'
    -- papel da pessoa
    || '<tr><td style="padding:28px 40px 4px;' || f || '">'
    || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-left:4px solid #2e7aa8;"><tr><td style="padding:2px 0 2px 16px;">'
    || '<div style="font-size:11.5px;font-weight:700;letter-spacing:1.4px;color:#6b7c8c;margin:0 0 4px;">SEU PERFIL</div>'
    || '<div style="font-size:17px;font-weight:600;color:' || c_azul || ';margin:0 0 6px;">' || public._html_esc(v_papel) || '</div>'
    || '<div style="font-size:14px;line-height:1.65;color:#2c3e50;">' || public._html_esc(v_missao) || '</div>'
    || '</td></tr></table></td></tr>'
    -- dados de acesso
    || '<tr><td style="padding:26px 40px 4px;' || f || '">'
    || '<div style="font-size:12px;font-weight:700;letter-spacing:1.4px;color:' || c_azul || ';margin:0 0 10px;">SEUS DADOS DE ACESSO</div>'
    || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f5f8fb" style="background:#f5f8fb;border:1px solid #d3dce5;border-top:4px solid ' || c_azul || ';border-radius:6px;">'
    || '<tr><td style="padding:4px 22px 6px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">' || v_dados || '</table></td></tr></table>'
    || case when v_url <> '' then
         '<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:26px auto 2px;"><tr>'
         || '<td align="center" bgcolor="' || c_azul || '" style="border-radius:6px;"><a href="' || public._html_esc(v_url) || '" style="display:inline-block;padding:15px 44px;'
         || f || 'font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:6px;letter-spacing:.4px;">Acessar o sistema</a></td></tr></table>'
       else '' end
    || '</td></tr>'
    -- primeiro acesso
    || '<tr><td style="padding:28px 40px 6px;' || f || '">'
    || '<div style="font-size:12px;font-weight:700;letter-spacing:1.4px;color:' || c_azul || ';margin:0 0 14px;">PRIMEIRO ACESSO EM TRÊS PASSOS</div>'
    || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">'
    || replace(replace(v_passo, '%N', '1'), '%T', 'Entre com o seu e-mail e a <strong>senha provisória</strong>.')
    || replace(replace(v_passo, '%N', '2'), '%T', 'Defina uma <strong>nova senha</strong> (10 a 72 caracteres, com letras e números) e um <strong>novo PIN</strong> (4 a 6 dígitos).')
    || replace(replace(v_passo, '%N', '3'), '%T', 'Pronto. A partir daí, o seu PIN é a sua <strong>assinatura</strong> em cada recebimento registrado.')
    || '</table></td></tr>'
    -- segurança
    || '<tr><td style="padding:8px 40px 4px;' || f || '">'
    || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#fff8e6" style="background:#fff8e6;border-left:4px solid #e0b43c;border-radius:4px;"><tr>'
    || '<td style="padding:13px 16px;font-size:13px;line-height:1.6;color:#6b4e00;">'
    || '<strong>Acesso pessoal e intransferível.</strong> Não compartilhe sua senha nem seu PIN e exclua esta mensagem após o primeiro acesso.'
    || '</td></tr></table></td></tr>'
    -- assinatura
    || '<tr><td style="padding:28px 40px 34px;' || f || 'font-size:14px;line-height:1.65;color:#1b2733;">'
    || 'Desejamos um excelente trabalho.<br><br>Atenciosamente,<br><strong>' || public._html_esc(g.nome) || '</strong><br>'
    || '<span style="color:#6b7c8c;">Gestão do Livro de Protocolo' || case when v_un <> '' then ' · ' || public._html_esc(v_un) else '' end || '</span></td></tr>',
    'Mensagem automática enviada em ' || v_quando || '. Não responda a este e-mail.',
    p_logo_url);

  insert into public.fila_email (chave, evento, destinatarios, assunto, corpo, corpo_html)
  values ('boasvindas:' || p_user_id || ':' || extract(epoch from clock_timestamp())::bigint, 'BOAS_VINDAS', array[lower(u.email)],
          'Boas-vindas ao Livro de Protocolo Eletrônico: seus dados de acesso', v_corpo, v_html)
  returning id into v_id;
  perform public._auditar(g.user_id, g.nome, 'ACESSO_ENVIADO_POR_EMAIL', null, jsonb_build_object('usuario', u.nome, 'email', lower(u.email)));
  return jsonb_build_object('ok', true, 'email', lower(u.email),
           'imediato', coalesce((select status = 'enviando' from public.fila_email where id = v_id), false));
end $$;

-- ---------------------------------------------------------------------
-- 5. VERSÃO E PERMISSÕES
-- ---------------------------------------------------------------------
create or replace function public._versao_esperada() returns int language sql immutable as $$ select 20 $$;
insert into public.schema_versao (versao, arquivo) values (20, '20_emails_formais.sql') on conflict (versao) do nothing;

revoke all on function public._email_logo_url(), public._email_moldura(text, text, text, text, text, text),
  public._texto_para_html_email(text, text) from public, anon, authenticated;
grant execute on function public.painel_enviar_acesso(uuid, text, text, text, text, text), public.painel_email_teste() to authenticated;
