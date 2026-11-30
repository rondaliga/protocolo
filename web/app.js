/* Livro de Protocolo Eletrônico — frontend estático (GitHub Pages + Supabase).
 *
 * Sem bibliotecas de terceiros: fala direto com a API do Supabase (Auth e PostgREST) por fetch.
 *
 * Segurança:
 *  - só a chave "anon" (pública) está no navegador; os dados são protegidos por login + RLS no banco;
 *  - toda gravação passa por funções RPC do banco (validam perfil, sequência, PIN e gravam auditoria);
 *  - data e hora nunca são enviados pelo cliente — vêm do relógio do servidor (now());
 *  - todo texto vindo do banco passa por esc() antes de virar HTML; a CSP bloqueia scripts inline;
 *  - sessão em sessionStorage (some ao fechar a aba) + logout automático por inatividade.
 */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const pl = (n, um, varios) => `${n} ${Number(n) === 1 ? um : varios}`;
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // O GoTrue do Supabase devolve totp.qr_code já como "data:image/svg+xml,<svg...>" em algumas versões,
  // mas em outras devolve só o SVG puro (começando em "<svg" ou "<?xml"), sem o prefixo — sem este
  // tratamento, o <img> fica com src vazio e o QR Code nunca aparece (só o texto alternativo).
  const qrParaSrc = (qr) => {
    const s = String(qr || '').trim();
    if (/^data:image\/svg\+xml/i.test(s)) return s;
    if (/^(<\?xml|<svg)/i.test(s)) return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`;
    return '';
  };

  // ------------------------------------------------------------------ configuração
  const CFG = Object.assign({ UNIDADE: 'CECAN – LNRCC', TIMEZONE: 'America/Fortaleza', IDLE_MINUTES: 360,
                              ASSINATURA_OBRIGATORIA: false }, window.APP_CONFIG || {});
  CFG.UNIDADE = String(CFG.UNIDADE).trim().replace(/\s+[-–—]\s+/g, ' – ');
  const BASE = String(CFG.SUPABASE_URL || '').replace(/\/+$/, '');
  const KEY = String(CFG.SUPABASE_ANON_KEY || '');
  const CONFIG_OK = /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/]?)/.test(BASE) && KEY.length > 20 && !/SEU-PROJETO|SUA_CHAVE/.test(BASE + KEY);

  const ORIENTACAO = 'Preencher um registro por documento. Informar data e hora em cada etapa e colher a assinatura de '
    + 'quem recebe. Evitar registrar informações pessoais ou sigilosas além do necessário para identificar o documento.';
  const FINALIDADE = 'Registrar o recebimento e o encaminhamento de demandas judiciais e correspondências recebidas pelos '
    + 'Correios, mantendo o histórico de entrega entre os setores responsáveis.';

  const STATUS = { pendente_adm: 'Aguardando ADM', pendente_setor: 'Aguardando setor de destino', concluido: 'Concluído / Entregue' };
  const PAPEL = { portaria: 'Portaria', adm: 'Administração (ADM)', super_setor: 'Setor de destino', gestor: 'Gestor (acesso total)' };
  const ASSIN_ROTULO = { pin: 'Ciência por PIN', pin_canvas: 'Assinatura desenhada', pin_digitada: 'Assinatura digitada' };
  const ETAPA_NOME = { 1: '1ª Etapa — Portaria', 2: '2ª Etapa — ADM', 3: '3ª Etapa — Setor de destino' };
  const LIMITE_LIVRO_IMPRESSO = 300;

  // ------------------------------------------------------------------ datas (sempre no fuso da unidade)
  const FD = new Intl.DateTimeFormat('pt-BR', { timeZone: CFG.TIMEZONE, day: '2-digit', month: '2-digit', year: 'numeric' });
  const FH = new Intl.DateTimeFormat('pt-BR', { timeZone: CFG.TIMEZONE, hour: '2-digit', minute: '2-digit', hour12: false });
  const FHS = new Intl.DateTimeFormat('pt-BR', { timeZone: CFG.TIMEZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const data = (iso) => (iso ? FD.format(new Date(iso)) : '');
  const hora = (iso, seg = false) => (iso ? (seg ? FHS : FH).format(new Date(iso)) : '');

  // tempo decorrido legível ("há 11h54") — compacto (não quebra linha nas listas) mas sem parecer
  // um horário do relógio, que é o problema do formato "11:54" (poderia ser confundido com 11:54 da manhã/tarde)
  const ha = (iso) => {
    if (!iso) return '';
    const m = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
    if (m < 1) return 'agora mesmo';
    if (m < 60) return `há ${m} min`;
    const h = Math.floor(m / 60);
    if (h < 48) return `há ${h}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`;
    return `há ${Math.floor(h / 24)} dias`;
  };
  const SEM = { ok: 'No prazo', atencao: 'Atenção', critico: 'Vence em breve', vencido: 'VENCIDO', sem_prazo: 'Sem prazo', concluido: 'Concluído' };
  const diasTxt = (x) => (x.status === 'concluido' ? '' : x.dias_restantes == null ? '' : x.dias_restantes < 0
    ? `${pl(-x.dias_restantes, 'dia', 'dias')} de atraso` : x.dias_restantes === 0 ? 'vence hoje' : pl(x.dias_restantes, 'dia', 'dias'));
  const prazoHtml = (x) => (x.status === 'concluido' ? '<span class="sem concluido">Concluído</span>'
    : `<span class="sem ${esc(x.semaforo)}">${esc(SEM[x.semaforo] || x.semaforo)}</span>${x.prazo_data ? `<small class="et-sub">${data(x.prazo_data + 'T12:00:00')} · ${esc(diasTxt(x))}</small>` : ''}`);
  // tipos de documento (migração 21): vêm do banco; sem ela, os dois de sempre
  const TIPOS_PADRAO = [{ codigo: 'correspondencia', nome: 'Correspondência', prazo_dias: 0, urgente: false, foto_obrigatoria: false, ativo: true },
    { codigo: 'judicial', nome: 'Demanda judicial', prazo_dias: 5, urgente: true, foto_obrigatoria: true, ativo: true }];
  const tipoDe = (codigo) => (estado.tipos || TIPOS_PADRAO).find((t) => t.codigo === codigo);
  const tipoNome = (x) => x.tipo_nome || (tipoDe(x.tipo) || {}).nome || x.tipo;
  const tipoSelo = (x) => (x.tipo === 'correspondencia' ? '' : x.tipo === 'judicial' ? 'JUDICIAL' : tipoNome(x).toUpperCase());
  const tipoHtml = (x) => (tipoSelo(x) ? `<span class="tipo-jud">${esc(tipoSelo(x))}</span>` : '') + (x.urgente ? '<span class="tipo-urg">URGENTE</span>' : '');
  // ---- dados do documento (campos opcionais) --------------------------------------------------------
  const DOC_CAMPOS = [['remetente', 'Remetente'], ['num_documento', 'Nº do ofício/documento'],
    ['num_processo', 'Nº do processo'], ['rastreio', 'Código de rastreio']];
  const DOC_ROTULO = Object.fromEntries(DOC_CAMPOS);
  // Nº do processo: 20 dígitos = padrão CNJ (confere o dígito verificador, módulo 97, e formata); outro formato vale como texto
  function conferirProcesso(valor) {
    const v = String(valor || '').trim().replace(/\s+/g, ' ');
    if (!v) return { ok: true, valor: '' };
    const d = v.replace(/\D/g, '');
    if (d.length === 20 && /^[0-9.\-/ ]+$/.test(v)) {
      const resto = Number(BigInt(d.slice(0, 7) + d.slice(9) + '00') % 97n);
      if (98 - resto !== Number(d.slice(7, 9))) return { ok: false, valor: v, erro: 'O dígito verificador não confere. Confira os números do processo.' };
      return { ok: true, valor: `${d.slice(0, 7)}-${d.slice(7, 9)}.${d.slice(9, 13)}.${d.slice(13, 14)}.${d.slice(14, 16)}.${d.slice(16)}` };
    }
    return { ok: true, valor: v };       // outros formatos (SEI, processos antigos…) valem como texto
  }
  const normalizarRastreio = (v) => String(v || '').replace(/\s+/g, '').toUpperCase();
  function erroCampo(input, msg) {
    let el = input.parentElement.querySelector('.campo-erro');
    if (!msg) { if (el) el.remove(); input.removeAttribute('aria-invalid'); return; }
    if (!el) { el = document.createElement('span'); el.className = 'campo-erro'; el.setAttribute('role', 'alert'); input.insertAdjacentElement('afterend', el); }
    el.textContent = msg; input.setAttribute('aria-invalid', 'true');
  }
  // mesmas regras do banco (_campo_texto/_normalizar_rastreio): conferidas ANTES de enviar a foto, para não sobrar foto solta
  const pareceCpf = (v) => /(^|\D)\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?!\d)/.test(v) || /(^|\D)\d{11}(?!\d)/.test(String(v).replace(/(\d)[\s.-]+(?=\d)/g, '$1'));
  function conferirCamposDoc(form) {      // formata e valida antes de enviar; devolve false (e foca) se houver erro
    const falhar = (input, msg) => { erroCampo(input, msg); input.focus(); return false; };
    limparErrosDoc(form);
    const proc = form.num_processo, r = conferirProcesso(proc.value);
    if (!r.ok) return falhar(proc, r.erro);
    if (/(^|\D)\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)/.test(proc.value)) return falhar(proc, 'Isto parece um CPF. Informe só o número do processo.');
    proc.value = r.valor;
    form.rastreio.value = normalizarRastreio(form.rastreio.value);
    const rast = form.rastreio.value;
    if (rast && !/^[A-Z0-9-]{5,40}$/.test(rast)) return falhar(form.rastreio, 'Use só letras e números (ex.: AA123456789BR).');
    if (rast && /^\d{11}$/.test(rast.replace(/-/g, ''))) return falhar(form.rastreio, 'Isto parece um CPF. Confira o código no envelope.');
    for (const [c, min] of [['remetente', 2], ['num_documento', 1], ['num_processo', 3]]) {
      const v = form[c].value.trim().replace(/\s+/g, ' ');
      if (v && v.length < min) return falhar(form[c], `Informe ao menos ${min} caracteres ou deixe em branco.`);
      if (v && c !== 'num_processo' && pareceCpf(v)) return falhar(form[c], 'Isto parece um CPF. Informe só o necessário para identificar o documento.');
    }
    return true;
  }
  function ligarCamposDoc(form) {
    form.num_processo.addEventListener('blur', () => { const r = conferirProcesso(form.num_processo.value); if (r.ok) form.num_processo.value = r.valor; erroCampo(form.num_processo, r.ok ? '' : r.erro); });
    form.num_processo.addEventListener('input', () => erroCampo(form.num_processo, ''));
    form.rastreio.addEventListener('blur', () => { form.rastreio.value = normalizarRastreio(form.rastreio.value); });
  }
  const limparErrosDoc = (form) => DOC_CAMPOS.forEach(([c]) => erroCampo(form[c], ''));
  // no registro só vão os campos preenchidos (assim o registro sem esses dados funciona mesmo antes da migração 17);
  // na correção vão todos, porque campo vazio significa "apagar"
  const argsDoc = (form, todos = false) => Object.fromEntries(DOC_CAMPOS.map(([c]) => [`p_${c}`, form[c].value.trim()])
    .filter(([, v]) => todos || v));
  // linha discreta sob a descrição (lista e livro impresso)
  const docMetaPartes = (x) => [x.remetente, x.num_documento, x.num_processo && `Proc. ${x.num_processo}`, x.rastreio && `Rastreio ${x.rastreio}`].filter(Boolean);
  // lista: remetente numa linha; nº do ofício, processo e rastreio na de baixo (cada um sem quebrar no meio)
  const docMetaHtml = (x) => {
    const ids = [x.num_documento, x.num_processo && `Proc. ${x.num_processo}`, x.rastreio && `Rastreio ${x.rastreio}`].filter(Boolean);
    if (!x.remetente && !ids.length) return '';
    return `<span class="doc-meta">${x.remetente ? `<span class="rem">${esc(x.remetente)}</span>` : ''}${ids.length
      ? `<span class="ids">${ids.map((t) => `<span>${esc(t)}</span>`).join(' ')}</span>` : ''}</span>`;
  };

  const ondeHtml = (x) => {
    if (x.status === 'concluido') return `${chip(x.status)}<small>Entregue a ${esc(x.e3_setor || '')}</small>`;
    if (x.devolvido) return `<span class="chip devolvido">Devolvido ao ADM</span><small>Devolvido por ${esc(x.devolvido_por || 'o setor')} · ${esc(ha(x.aguardando_desde))}</small>`;
    // o rótulo do chip já diz "Aguardando ADM"; aqui só repetimos o setor quando ele é específico (evita duplicar o texto e estourar a coluna)
    const quem = x.status === 'pendente_adm' ? '' : `Aguardando ${esc(x.setor_destino_nome || 'o setor')} · `;
    return `${chip(x.status)}<small>${quem}${esc(ha(x.aguardando_desde))}</small>`;
  };

  const estado = { sessao: null, perfil: null, aba: 'protocolos', pagina: 1, porPagina: 25, total: 0,
                   aberto: null, logo: false, logoSrc: null, setores: null, alertasVistos: null, fotoBlob: null, fotoUrl: null, ultimaAtividade: Date.now(), reqSeq: 0 };

  // ------------------------------------------------------------------ cliente Supabase (Auth + REST)
  const SK = 'lp.sessao';
  const salvarSessao = (s) => { estado.sessao = s; try { s ? sessionStorage.setItem(SK, JSON.stringify(s)) : sessionStorage.removeItem(SK); } catch { /* modo privado */ } };
  const lerSessao = () => { try { return JSON.parse(sessionStorage.getItem(SK) || 'null'); } catch { return null; } };

  class ErroApi extends Error { constructor(msg, status) { super(msg); this.status = status; } }

  async function lerResposta(resp) {
    const txt = await resp.text();
    let corpo = null;
    if (txt) { try { corpo = JSON.parse(txt); } catch { corpo = { message: txt.slice(0, 200) }; } }
    return corpo;
  }

  async function tokenGrant(grant, corpo) {
    const resp = await fetch(`${BASE}/auth/v1/token?grant_type=${grant}`, {
      method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
    const j = await lerResposta(resp);
    if (!resp.ok) {
      const cod = (j && (j.error_code || j.error)) || '';
      const msg = resp.status === 429 ? 'Muitas tentativas. Aguarde alguns minutos e tente novamente.'
        : /invalid_credentials|invalid_grant/.test(cod) ? 'E-mail ou senha inválidos.'
        : (j && (j.msg || j.message || j.error_description)) || `Falha na autenticação (${resp.status}).`;
      throw new ErroApi(msg, resp.status);
    }
    salvarSessao({ access_token: j.access_token, refresh_token: j.refresh_token,
                   expires_at: Math.floor(Date.now() / 1000) + (j.expires_in || 3600), uid: j.user && j.user.id });
    return j;
  }

  async function garantirToken() {
    const s = estado.sessao;
    if (!s) throw new ErroApi('Entre no sistema para continuar.', 401);
    if (s.expires_at - 60 > Date.now() / 1000) return s.access_token;
    try { await tokenGrant('refresh_token', { refresh_token: s.refresh_token }); } catch { encerrarSessao('Sessão expirada. Entre novamente.'); throw new ErroApi('Sessão expirada.', 401); }
    return estado.sessao.access_token;
  }

  async function rest(caminho, { metodo = 'GET', corpo, repetir = true } = {}) {
    const token = await garantirToken();
    const headers = { apikey: KEY, Authorization: `Bearer ${token}`, Accept: 'application/json' };
    if (corpo !== undefined) headers['Content-Type'] = 'application/json';
    const resp = await fetch(`${BASE}/rest/v1/${caminho}`, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    const j = await lerResposta(resp);
    if (resp.status === 401 && repetir) { estado.sessao.expires_at = 0; return rest(caminho, { metodo, corpo, repetir: false }); }
    if (!resp.ok) {
      if (resp.status === 401) { encerrarSessao('Sessão expirada. Entre novamente.'); }
      throw new ErroApi((j && (j.message || j.hint)) || `Erro ${resp.status}`, resp.status);
    }
    return j;
  }
  const rpc = (nome, args = {}) => rest(`rpc/${nome}`, { metodo: 'POST', corpo: args });

  // ------------------------------------------------------------------ utilidades de interface
  let tToast;
  function toast(msg, erro = false) {
    const t = $('#toast'); t.textContent = msg; t.className = erro ? 'erro' : ''; t.hidden = false;
    clearTimeout(tToast); tToast = setTimeout(() => { t.hidden = true; }, 5000);
  }
  function erroForm(form, msg) { const p = $('.erro', form); p.textContent = msg || ''; p.hidden = !msg; }
  const chip = (s) => `<span class="chip ${esc(s)}">${esc(STATUS[s] || s)}</span>`;
  const pngSeguro = (s) => (typeof s === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s) ? s : null);

  // ------------------------------------------------------------------ assinatura (digitada / desenhada / só PIN)
  const assinaturas = {};            // 'novo' e 'conf' (ver assinatura.js)
  let avisosMod = null;             // avisos no aparelho (avisos.js)
  let painelMod = null;              // trilha + painel de controle (painel.js)

  // ------------------------------------------------------------------ sessão / telas
  function mostrar(qual) {
    ['config', 'login', 'app'].forEach((n) => { $(`#view-${n}`).hidden = n !== qual; });
  }

  function encerrarSessao(aviso) {
    salvarSessao(null); estado.perfil = null;
    $$('dialog[open]').forEach((d) => d.close());
    $('#print-root').innerHTML = '';
    mostrar('login');
    const f = $('#form-login'); f.reset();
    const e = $('#login-erro'); e.textContent = aviso || ''; e.hidden = !aviso;
  }

  async function sair(evento = 'LOGOUT') {
    if (evento === 'LOGOUT') { clearTimeout(rascunhoTimer); limparRascunho(); }      // saída voluntária: nada fica; por inatividade o rascunho é mantido
    if (avisosMod) { try { await avisosMod.aoSair(); } catch { /* segue */ } }
    try { await rpc('registrar_acesso', { p_evento: evento }); } catch { /* segue */ }
    try { await fetch(`${BASE}/auth/v1/logout`, { method: 'POST', headers: { apikey: KEY, Authorization: `Bearer ${estado.sessao.access_token}` } }); } catch { /* segue */ }
    encerrarSessao(evento === 'LOGOUT_INATIVIDADE' ? 'Sessão encerrada por inatividade.' : '');
  }

  async function carregarPerfil() {
    const linhas = await rest(`perfis?select=nome,papel,setor_id,deve_trocar_senha,deve_trocar_pin,setores(nome)&user_id=eq.${encodeURIComponent(estado.sessao.uid)}`);
    if (!linhas || !linhas.length) throw new ErroApi('Seu usuário não possui perfil ativo neste sistema. Procure o administrador.', 403);
    const p = linhas[0];
    estado.perfil = { nome: p.nome, papel: p.papel, setor_id: p.setor_id, setor: p.setores && p.setores.nome,
                      deveTrocarSenha: !!p.deve_trocar_senha, deveTrocarPin: !!p.deve_trocar_pin, admDelegado: false, admDe: '' };
    try {        // substituindo o ADM por delegação (migração 19)? sem a migração, segue como antes
      const d = await rpc('minhas_delegacoes');
      estado.perfil.admDelegado = !!(d && d.adm); estado.perfil.admDe = (d && d.adm_de) || '';
    } catch { /* banco anterior à migração 19 */ }
  }
  async function carregarTipos() {
    try {
      const l = await rest('tipos_documento?select=codigo,nome,prazo_dias,urgente,foto_obrigatoria,ativo,ordem&order=ordem,nome');
      estado.tipos = Array.isArray(l) && l.length ? l : TIPOS_PADRAO;
    } catch { estado.tipos = TIPOS_PADRAO; }      // banco anterior à migração 21
    const sel = $('#form-novo').tipo, atual = sel.value;
    sel.innerHTML = estado.tipos.filter((t) => t.ativo).map((t) => `<option value="${esc(t.codigo)}">${esc(t.nome)}</option>`).join('');
    if (tipoDe(atual) && tipoDe(atual).ativo) sel.value = atual;
  }
  // quem age como ADM: o próprio ADM ou quem o substitui por delegação
  const atuaComoAdm = () => !!estado.perfil && (estado.perfil.papel === 'adm' || estado.perfil.admDelegado);

  // tempo de inatividade vem do banco (ajustável em "Prazos e regras"); IDLE_MINUTES do config.js só vale se o banco não responder
  async function carregarSessaoConfig() {
    try { const c = await rpc('sessao_config'); const m = Number(c && c.inatividade_min); if (m >= 5 && m <= 1440) { estado.idleMin = m; return; } } catch { /* usa o padrão do config.js */ }
    estado.idleMin = CFG.IDLE_MINUTES;
  }
  const idleMs = () => (estado.idleMin || CFG.IDLE_MINUTES) * 60000;
  const AVISO_MS = 60000;                       // o aviso aparece no último minuto
  // chamada a cada segundo (e ao voltar de suspensão): avisa no último minuto e encerra ao estourar o tempo
  function checarInatividade() {
    const dlg = $('#dlg-inatividade');
    if (!estado.perfil || estado.saindo) return false;
    const restante = idleMs() - (Date.now() - estado.ultimaAtividade);
    if (restante <= 0) {
      estado.saindo = true; if (dlg.open) dlg.close();
      sair('LOGOUT_INATIVIDADE').finally(() => { estado.saindo = false; });
      return true;
    }
    if (restante <= AVISO_MS && idleMs() > 2 * AVISO_MS) {
      $('#inat-seg').textContent = String(Math.ceil(restante / 1000));
      if (!dlg.open) { dlg.showModal(); $('#inat-continuar').focus(); }
    } else if (dlg.open) dlg.close();
    return false;
  }

  // ------------------------------------------------------------------ verificação em duas etapas (TOTP do Supabase Auth)
  // O servidor recusa qualquer dado de quem tem o fator ativo e ainda não digitou o código (public._uid()); aqui só conduzimos a tela.
  class ErroApiMfa extends ErroApi {}
  async function gotrue(metodo, caminho, corpo) {
    const token = await garantirToken();
    const resp = await fetch(`${BASE}/auth/v1${caminho}`, { method: metodo, headers: { apikey: KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    const j = await lerResposta(resp);
    if (!resp.ok) {
      const cod = (j && (j.error_code || j.code)) || '';
      const msg = /mfa_verification_failed|invalid.*(totp|code)/i.test(cod + ((j && (j.msg || j.message)) || '')) ? 'Código inválido ou vencido. Confira o relógio do celular e tente o código seguinte.'
        : resp.status === 429 ? 'Muitas tentativas. Aguarde alguns minutos.' : (j && (j.msg || j.message)) || `Falha na verificação (${resp.status}).`;
      throw new ErroApiMfa(msg, resp.status);
    }
    return j;
  }
  const fatoresTotp = async () => ((await gotrue('GET', '/user')).factors || []).filter((f) => f.factor_type === 'totp');
  async function verificarFator(fatorId, codigo) {      // desafio + código → sessão nova já no nível aal2
    const ch = await gotrue('POST', `/factors/${fatorId}/challenge`, {});
    const j = await gotrue('POST', `/factors/${fatorId}/verify`, { challenge_id: ch.id, code: codigo });
    salvarSessao({ access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Math.floor(Date.now() / 1000) + (j.expires_in || 3600), uid: estado.sessao.uid });
  }
  const sairDoGoTrue = () => { try { fetch(`${BASE}/auth/v1/logout`, { method: 'POST', headers: { apikey: KEY, Authorization: `Bearer ${estado.sessao.access_token}` } }).catch(() => {}); } catch { /* ok */ } };

  // pede o código no login (ou ao recarregar a página numa sessão ainda sem o código)
  function pedirCodigo() {
    return new Promise((ok, falha) => {
      const dlg = $('#dlg-mfa'), f = $('#form-mfa'); f.reset(); erroForm(f, '');
      estado.mfaEspera = { ok, falha }; dlg.showModal(); f.codigo.focus();
    });
  }
  function ligarMfaLogin() {
    const dlg = $('#dlg-mfa'), f = $('#form-mfa');
    const encerrar = (erro) => { const w = estado.mfaEspera; estado.mfaEspera = null; if (dlg.open) dlg.close(); if (w) { if (erro) { sairDoGoTrue(); w.falha(erro); } else w.ok(); } };
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault(); const btn = $('button[type=submit]', f); btn.disabled = true; erroForm(f, '');
      try {
        const fatores = (await fatoresTotp()).filter((x) => x.status === 'verified'); if (!fatores.length) throw new ErroApi('Nenhum aplicativo autenticador cadastrado.', 400);
        await verificarFator(fatores[0].id, f.codigo.value.trim()); encerrar(null);
      } catch (e) { erroForm(f, e.message); f.codigo.value = ''; f.codigo.focus(); } finally { btn.disabled = false; }
    });
    $('#mfa-cancelar').addEventListener('click', () => encerrar(new ErroApi('Verificação em duas etapas cancelada.', 401)));
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); encerrar(new ErroApi('Verificação em duas etapas cancelada.', 401)); });
  }

  // cadastro / gerenciamento (obrigatorio = gestor sob exigência, sem poder fechar)
  function abrirCadastroMfa(obrigatorio) {
    return new Promise((ok, falha) => {
      const dlg = $('#dlg-mfa-cad'), f = $('#form-mfa-cad'); f.reset(); erroForm(f, '');
      estado.mfaCad = { ok, falha, obrigatorio, fatorNovo: null };
      $('#mfa-cad-qr').hidden = true; $('#mfa-ativar').hidden = true; $('#mfa-cad-ativo').hidden = true; $('#mfa-cad-novo').hidden = true;
      $('#mfa-cad-fechar').textContent = obrigatorio ? 'Sair' : 'Fechar';
      $('#mfa-cad-info').textContent = obrigatorio
        ? 'O gestor precisa usar a verificação em duas etapas. Cadastre o aplicativo autenticador para continuar.'
        : 'Além da senha, será pedido um código do celular a cada entrada. Protege a conta mesmo que a senha vaze.';
      fatoresTotp().then((l) => {
        const ativo = l.some((x) => x.status === 'verified');
        $('#mfa-cad-ativo').hidden = !ativo; $('#mfa-cad-novo').hidden = ativo;
        $('#mfa-desativar').hidden = !!estado.mfa.exigido;                     // exigida pelo gestor: não pode desativar
        if (ativo && estado.mfa.exigido) $('#mfa-cad-info').textContent = 'Exigida para o gestor nesta unidade; não pode ser desativada.';
        estado.mfaCad.fatores = l;
      }).catch((e) => erroForm(f, e.message));
      dlg.showModal();
    });
  }
  async function fecharCadastroMfa(resultado) {
    const c = estado.mfaCad; estado.mfaCad = null; if (!c) return;
    if (c.fatorNovo) { try { await gotrue('DELETE', `/factors/${c.fatorNovo}`); } catch { /* sobra de cadastro não concluído */ } }
    const dlg = $('#dlg-mfa-cad'); if (dlg.open) dlg.close();
    if (resultado === 'ok') c.ok(); else c.falha(new ErroApi('Cadastro da verificação em duas etapas não concluído.', 401));
  }
  function ligarMfaCadastro() {
    const f = $('#form-mfa-cad');
    $('#mfa-gerar').addEventListener('click', async () => {
      const btn = $('#mfa-gerar'); btn.disabled = true; erroForm(f, '');
      try {
        // fatores não concluídos de tentativas antigas são removidos antes de gerar um novo
        for (const x of (estado.mfaCad.fatores || []).filter((y) => y.status !== 'verified')) { try { await gotrue('DELETE', `/factors/${x.id}`); } catch { /* ok */ } }
        const j = await gotrue('POST', '/factors', { factor_type: 'totp', friendly_name: `Livro de Protocolo ${new Date().toISOString().slice(0, 16)}`, issuer: 'Livro de Protocolo' });
        estado.mfaCad.fatorNovo = j.id;
        const qr = j.totp && j.totp.qr_code; $('#mfa-qr').src = qrParaSrc(qr);
        $('#mfa-chave').textContent = (j.totp && j.totp.secret || '').replace(/(.{4})/g, '$1 ').trim();
        btn.hidden = true; $('#mfa-cad-qr').hidden = false; $('#mfa-ativar').hidden = false; f.codigo.focus();
      } catch (e) { erroForm(f, e.message); } finally { btn.disabled = false; }
    });
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault(); const c = estado.mfaCad; if (!c || !c.fatorNovo) return;
      const btn = $('#mfa-ativar'); btn.disabled = true; erroForm(f, '');
      try {
        await verificarFator(c.fatorNovo, f.codigo.value.trim()); c.fatorNovo = null;
        try { await rpc('mfa_registrar_evento', { p_evento: 'MFA_ATIVADO' }); } catch { /* a trilha é registrada na próxima ação */ }
        estado.mfa.tem_fator = true; toast('Verificação em duas etapas ativada.'); await fecharCadastroMfa('ok');
      } catch (e) { erroForm(f, e.message); f.codigo.value = ''; } finally { btn.disabled = false; }
    });
    $('#mfa-desativar').addEventListener('click', async () => {
      if (!window.confirm('Desativar a verificação em duas etapas desta conta?')) return;
      erroForm(f, '');
      try {
        for (const x of (estado.mfaCad.fatores || []).filter((y) => y.status === 'verified')) await gotrue('DELETE', `/factors/${x.id}`);
        try { await rpc('mfa_registrar_evento', { p_evento: 'MFA_DESATIVADO' }); } catch { /* ok */ }
        estado.mfa.tem_fator = false; toast('Verificação em duas etapas desativada.'); await fecharCadastroMfa('ok');
      } catch (e) { erroForm(f, e.message); }
    });
    $('#mfa-cad-fechar').addEventListener('click', () => {
      if (estado.mfaCad && estado.mfaCad.obrigatorio) { fecharCadastroMfa('cancelado').catch(() => {}); return; }
      fecharCadastroMfa('ok');
    });
    $('#dlg-mfa-cad').addEventListener('cancel', (ev) => { ev.preventDefault(); $('#mfa-cad-fechar').click(); });
  }

  // ------------------------------------------------------------------ delegação temporária de recebimento (super_setor)
  async function abrirDelegar() {
    const f = $('#form-delegar'), fr = $('#form-deleg-revogar');
    f.reset(); erroForm(f, ''); fr.reset(); erroForm(fr, '');
    f.inicio.min = f.fim.min = new Date().toISOString().slice(0, 10);
    const ehAdm = estado.perfil.papel === 'adm';
    $('#deleg-explica').textContent = ehAdm
      ? 'Em férias ou afastamento, outra pessoa ativa no sistema pode substituir você como ADM por um período definido: receber os documentos, escolher o setor de destino, reencaminhar e ajustar prazos, sem precisar do seu PIN. Tudo fica registrado na trilha de auditoria.'
      : 'Em férias ou afastamento, outra pessoa ativa no sistema pode receber e tramitar os documentos do seu setor por um período definido, sem precisar do seu PIN. A troca fica registrada na trilha de auditoria normalmente.';
    $('#deleg-atual').innerHTML = 'Carregando…'; fr.hidden = true;
    $('#dlg-delegacao').showModal();
    try {
      const [candidatos, lista] = await Promise.all([rpc('usuarios_para_delegar'), rpc('painel_listar_delegacoes')]);
      f.delegado.innerHTML = '<option value="">Selecione…</option>'
        + candidatos.map((u) => `<option value="${esc(u.user_id)}">${esc(u.nome)} (${esc(PAPEL[u.papel] || u.papel)}${u.setor_nome ? ` · ${esc(u.setor_nome)}` : ''})</option>`).join('');
      const minha = lista.find((d) => d.ativa && (d.minha ?? d.delegante_nome === estado.perfil.nome));
      if (minha) {
        const quando = minha.vigente ? 'Ativa agora' : `Agendada a partir de ${data(`${minha.inicio}T12:00:00`)}`;
        $('#deleg-atual').innerHTML = `<p class="dica">${quando}: <strong>${esc(minha.delegado_nome)}</strong> ${ehAdm ? 'substitui você como ADM' : 'recebe pelo seu setor'} até ${data(`${minha.fim}T12:00:00`)}.</p>`;
        fr.dataset.id = String(minha.id); fr.hidden = false;
      } else { $('#deleg-atual').innerHTML = ''; }
    } catch (e) { erroForm(f, e.message); }
  }

  // chamada no começo de iniciarApp: decide se pede o código, exige o cadastro ou segue direto
  async function garantirMfa() {
    const e = await rpc('mfa_estado');
    estado.mfa = e;
    if (e.tem_fator && e.aal !== 'aal2') { await pedirCodigo(); estado.mfa = await rpc('mfa_estado'); }
    else if (e.exigido && !e.tem_fator) {
      try { await abrirCadastroMfa(true); } catch (err) { sairDoGoTrue(); throw err; }
      estado.mfa = await rpc('mfa_estado');
    }
  }

  async function iniciarApp(registrarLogin) {
    await garantirMfa();
    await carregarPerfil();
    await carregarSessaoConfig();
    await carregarTipos();
    purgarRascunhosAlheios();
    if (registrarLogin) { try { await rpc('registrar_acesso', { p_evento: 'LOGIN' }); } catch { /* não bloqueia */ } }
    const { perfil } = estado;
    $('#usr-nome').textContent = perfil.nome;
    $('#usr-papel').textContent = PAPEL[perfil.papel] + (perfil.setor ? ` · ${perfil.setor}` : '')
      + (perfil.admDelegado ? ` · substituindo o ADM${perfil.admDe ? ` (${perfil.admDe})` : ''}` : '');
    $('#btn-novo').hidden = !['portaria', 'gestor'].includes(perfil.papel);
    $('#atalho-meus').hidden = perfil.papel === 'portaria' && !perfil.admDelegado;
    $('#btn-aba-auditoria').hidden = perfil.papel !== 'gestor';
    $('#btn-aba-painel').hidden = perfil.papel !== 'gestor';
    $('#btn-delegar').hidden = !['super_setor', 'adm'].includes(perfil.papel);
    $$('.eu').forEach((e) => { e.textContent = perfil.nome; });
    $('.sino-wrap').hidden = perfil.papel === 'portaria' && !perfil.admDelegado; estado.alertasVistos = null; estado.setores = null;
    estado.ultimaAtividade = Date.now();
    mostrar('app');
    restaurarFiltros();
    const abaSalva = ['protocolos', 'auditoria', 'painel'].includes(lerAbaSalva()) ? lerAbaSalva() : null;
    const btnAbaSalva = abaSalva && $(`.aba[data-aba="${abaSalva}"]`);
    trocarAba(btnAbaSalva && !btnAbaSalva.hidden ? abaSalva : 'protocolos');
    await recarregar();
    await verificarAlertas(false);
    if (avisosMod) avisosMod.sincronizar();
    if (perfil.deveTrocarSenha || perfil.deveTrocarPin) abrirConta(true); else await abrirPendenteQr();
  }

  // lembra em qual aba o usuário estava (só nesta aba do navegador): atualizar a página não deve
  // chutá-lo de volta para "Protocolos" se ele estava na Trilha de auditoria ou no Painel de controle
  const chaveAba = () => `protocolo.aba.${estado.sessao ? estado.sessao.uid : ''}`;
  const salvarAba = (n) => { try { sessionStorage.setItem(chaveAba(), n); } catch { /* sem armazenamento */ } };
  const lerAbaSalva = () => { try { return sessionStorage.getItem(chaveAba()); } catch { return null; } };
  function trocarAba(n) {
    estado.aba = n;
    salvarAba(n);
    $$('.aba').forEach((b) => b.classList.toggle('ativa', b.dataset.aba === n));
    $('#painel-protocolos').hidden = n !== 'protocolos';
    $('#painel-auditoria').hidden = n !== 'auditoria';
    $('#painel-controle').hidden = n !== 'painel';
    if (n === 'auditoria') painelMod.abrirAuditoria();
    if (n === 'painel') painelMod.abrirPainel();
  }

  // ------------------------------------------------------------------ dashboard e tabela
  // filtros de conveniência lembrados por usuário neste navegador (só status, alerta e ordem; nunca busca livre nem datas)
  const chaveFiltros = () => `protocolo.filtros.${estado.sessao ? estado.sessao.uid : ''}`;
  const FILTROS_SALVOS = ['status', 'alerta', 'ordem'];
  function salvarFiltros() {
    const f = $('#form-filtros'); const o = {}; FILTROS_SALVOS.forEach((n) => { o[n] = f[n].value; });
    try { localStorage.setItem(chaveFiltros(), JSON.stringify(o)); } catch { /* sem armazenamento */ }
  }
  function restaurarFiltros() {
    const f = $('#form-filtros');
    try {
      const o = JSON.parse(localStorage.getItem(chaveFiltros()) || 'null'); if (!o) return;
      FILTROS_SALVOS.forEach((n) => { const op = [...f[n].options].find((x) => x.value === o[n]); if (op) f[n].value = op.value; });
    } catch { /* ignora */ }
  }
  function filtros() {
    const f = $('#form-filtros');
    const v = (n) => (f[n].value || '').trim() || null;
    return { p_q: v('q'), p_status: v('status'), p_data_ini: v('data_ini'), p_data_fim: v('data_fim'),
             p_alerta: v('alerta'), p_ordem: f.ordem.value || 'recentes', p_incluir_teste: !!f.incluir_teste.checked };
  }

  async function carregarResumo() {
    const r = await rpc('resumo_livro', { p_incluir_teste: !!$('#form-filtros').incluir_teste.checked });
    $('#f-incluir-teste').hidden = !r.pode_ver_teste;
    $('#k-total').textContent = r.total; $('#k-adm').textContent = r.pendente_adm;
    $('#k-setor').textContent = r.pendente_setor; $('#k-ok').textContent = r.concluido;
    $('#k-hoje').textContent = `${r.hoje} ${r.hoje === 1 ? 'registrado' : 'registrados'} hoje`;
    $('#k-venc').textContent = r.vencidos; const dias = Number(r.alerta_dias ?? 2);
    $('#k-crit').textContent = `${r.criticos} vencem em até ${dias} ${dias === 1 ? 'dia' : 'dias'}`;
    const opc = $('select[name="alerta"] option[value="criticos"]'); if (opc) opc.textContent = `Vence em até ${dias} ${dias === 1 ? 'dia' : 'dias'}`;
    const bd = $('#atalhos [data-alerta="devolvidos"] .n'); if (bd) bd.textContent = r.devolvidos ? ` (${r.devolvidos})` : '';
    const fx = $('#faixa-alertas');
    fx.hidden = !r.vencidos || (estado.perfil.papel === 'portaria' && !estado.perfil.admDelegado);
    fx.innerHTML = `${window.ico('alerta')}<span>Atenção: ${r.vencidos === 1 ? '1 demanda com prazo vencido' : `${r.vencidos} demandas com prazo vencido`}.</span>`;
  }

  function celulaEtapa(em, user, setor) {
    if (!em) return '<div class="et pend">—</div>';
    return `<div class="et"><strong>${data(em)} ${hora(em)}</strong><span>${esc(user)}${setor ? ` · ${esc(setor)}` : ''}</span></div>`;
  }

  async function carregarTabela() {
    const seq = ++estado.reqSeq;
    const r = await rpc('listar_livro', { ...filtros(), p_limite: estado.porPagina, p_offset: (estado.pagina - 1) * estado.porPagina });
    if (seq !== estado.reqSeq) return;                    // resposta antiga: ignora
    estado.total = r.total;
    $('#tbody').innerHTML = r.itens.map((x) => `
      <tr data-id="${esc(x.id)}" tabindex="0" class="${x.semaforo === 'vencido' && x.status !== 'concluido' ? 'linha-vencida' : ''}">
        <td class="num">${esc(x.numero)}</td>
        <td class="desc">${tipoHtml(x)}${esc(x.descricao)}${x.ambiente === 'teste' ? ' <span class="tag teste" title="Registro de teste técnico: não entra nos relatórios nem no histórico operacional">TESTE</span>' : ''}${x.n_correcoes ? ' <span class="tag">corrigida</span>' : ''}${x.n_fotos ? ' <span class="tag" data-ico="camera" title="Com foto" aria-label="Com foto"></span>' : ''}${docMetaHtml(x)}</td>
        <td class="onde">${ondeHtml(x)}</td>
        <td class="prazo">${prazoHtml(x)}</td>
        <td>${celulaEtapa(x.e1_em, x.e1_usuario)}</td>
        <td>${celulaEtapa(x.e2_em, x.e2_usuario)}</td>
        <td>${celulaEtapa(x.e3_em, x.e3_usuario, x.e3_setor)}</td>
      </tr>`).join('');
    $('#vazio').hidden = r.itens.length > 0;
    const paginas = Math.max(1, Math.ceil(r.total / estado.porPagina));
    $('#pg-info').textContent = `Página ${estado.pagina} de ${paginas}`;
    $('#pg-ant').disabled = estado.pagina <= 1; $('#pg-prox').disabled = estado.pagina >= paginas;
    $('#contagem').textContent = pl(r.total, 'registro', 'registros');
    const ff = $('#form-filtros');
    $$('#atalhos .atalho').forEach((b) => b.classList.toggle('sel', (b.dataset.alerta || '') === ff.alerta.value && ff.status.value === '' && !ff.q.value && !ff.data_ini.value && !ff.data_fim.value));
    $$('.kpi').forEach((k) => k.classList.toggle('sel', k.dataset.alerta
      ? ff.alerta.value === k.dataset.alerta : (k.dataset.status === ff.status.value && ff.alerta.value === '' && ff.status.value !== '')));
  }

  async function recarregar() {
    try { await Promise.all([carregarResumo(), carregarTabela()]); } catch (e) { if (e.status !== 401) toast(e.message, true); }
  }

  // ------------------------------------------------------------------ detalhe / tramitação
  // ---- QR Code da ficha: o link leva direto ao protocolo (e à tela de recebimento, se o usuário puder receber)
  const QR_CHAVE = 'protocolo.qr';
  const enderecoBase = () => (CFG.URL_SISTEMA || `${location.origin}${location.pathname.replace(/[^/]*$/, '')}`).replace(/#.*$/, '');
  const linkProtocolo = (numero) => `${enderecoBase()}#p=${encodeURIComponent(numero)}`;
  function guardarQr() {      // lê #p=AAAA-NNNN do endereço, guarda para depois do login e limpa a barra de endereço
    const m = /^#p=([0-9A-Za-z-]{3,30})$/.exec(location.hash || ''); if (!m) return;
    try { sessionStorage.setItem(QR_CHAVE, m[1]); } catch { /* ok */ }
    try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ok */ }
  }
  async function abrirPendenteQr() {
    let num = null; try { num = sessionStorage.getItem(QR_CHAVE); sessionStorage.removeItem(QR_CHAVE); } catch { /* ok */ }
    if (!num || !estado.perfil) return;
    try {
      const id = await rpc('protocolo_por_numero', { p_numero: num });
      if (!id) { toast(`Protocolo ${num} não encontrado ou sem permissão de acesso para o seu perfil.`, true); return; }
      await abrirDetalhe(id);
      const p = estado.aberto; if (!p || p.id !== id) return;
      const receber = $(`#detalhe-corpo [data-acao="${p.status === 'pendente_adm' ? 'adm' : 'setor'}"]`);
      if (receber) receber.click();             // abre direto a confirmação do recebimento (PIN e assinatura)
    } catch (e) { toast(e.message, true); }
  }

  async function abrirDetalhe(id) {
    try {
      const p = await rpc('detalhe_protocolo', { p_id: Number(id) });
      if (!p) { toast('Protocolo não encontrado.', true); return; }
      estado.aberto = p; renderDetalhe(p);
      const d = $('#dlg-detalhe'); if (!d.open) d.showModal();
    } catch (e) { toast(e.message, true); }
  }

  function etapasCompletas(p) {
    return [1, 2, 3].map((n) => {
      const t = (p.etapas || []).find((e) => e.etapa === n);
      return { n, nome: ETAPA_NOME[n], feito: !!t, ...(t || {}) };
    });
  }

  function renderDetalhe(p) {
    const papel = estado.perfil.papel;
    const adm = papel === 'gestor' || atuaComoAdm();
    const podeAdm = adm && p.status === 'pendente_adm';
    const podeSetor = ['super_setor', 'gestor'].includes(papel) && p.status === 'pendente_setor' && !p.devolvido;
    const podeReenc = adm && p.status === 'pendente_setor';
    const podeDevolver = ['super_setor', 'gestor'].includes(papel) && p.status === 'pendente_setor' && !p.devolvido;
    const podeCorrigir = papel === 'portaria' || adm;
    const podePrazo = adm && p.status !== 'concluido';
    const linhas = etapasCompletas(p).map((e) => {
      if (!e.feito) return `<li class="pendente"><span class="no">${e.n}</span><div class="et-corpo">
        <div class="et-cab"><b>${esc(e.nome)}</b><span class="et-st aguarda">Aguardando</span></div>
        <p class="et-vazio">Ainda não recebido nesta etapa.</p></div></li>`;
      const png = pngSeguro(e.assinatura_png);
      const ass = png
        ? `<img class="ass-img" src="${png}" alt="Assinatura de ${esc(e.usuario)}"><span class="et-sub">${esc(ASSIN_ROTULO[e.assinatura_tipo] || 'Assinatura')}</span>`
        : '<span class="pin-ok" data-ico="ok">Ciência confirmada por PIN</span><span class="et-sub">sem imagem de assinatura</span>';
      return `<li class="feito"><span class="no">${e.n}</span><div class="et-corpo">
        <div class="et-cab"><b>${esc(e.nome)}</b><span class="et-st" data-ico="ok">Concluída</span></div>
        <dl class="et-meta">
          <div><dt>Data e hora</dt><dd>${data(e.recebido_em)} às ${hora(e.recebido_em, true)}</dd></div>
          <div><dt>Responsável</dt><dd>${esc(e.usuario)}</dd></div>
          ${e.setor ? `<div><dt>Setor final</dt><dd>${esc(e.setor)}</dd></div>` : ''}
          <div><dt>Selo de integridade</dt><dd><code title="${esc(String(e.selo))}">${esc(String(e.selo).slice(0, 16))}…</code></dd></div>
        </dl>
        <div class="et-ass"><span class="et-ass-rot">Assinatura</span><div class="et-ass-caixa">${ass}</div></div></div></li>`;
    }).join('');
    const hist = [];
    (p.correcoes || []).forEach((c) => hist.push({ em: c.corrigido_em, tit: 'Descrição corrigida', usr: c.usuario,
      txt: `de “${c.anterior}” para “${c.nova}”`, just: c.justificativa }));
    const grupos = {};      // uma correção (mesmo ato) altera vários campos: mostra junto
    (p.correcoes_dados || []).forEach((c) => {
      const k = `${c.corrigido_em}|${c.usuario}`;
      (grupos[k] = grupos[k] || { em: c.corrigido_em, tit: 'Dados do documento corrigidos', usr: c.usuario, linhas: [], just: c.justificativa })
        .linhas.push(`${DOC_ROTULO[c.campo] || c.campo}: ${c.anterior ? `“${c.anterior}”` : '(vazio)'} → ${c.novo ? `“${c.novo}”` : '(vazio)'}`);
    });
    const ordemCampo = (l) => DOC_CAMPOS.findIndex(([, rot]) => l.startsWith(`${rot}:`));
    Object.values(grupos).forEach((g) => hist.push({ em: g.em, tit: g.tit, usr: g.usr, txt: g.linhas.sort((a, b) => ordemCampo(a) - ordemCampo(b)).join('\n'), just: g.just }));
    (p.prazos || []).forEach((h) => hist.push({ em: h.ajustado_em, tit: 'Prazo ajustado', usr: h.usuario,
      txt: `${h.anterior ? data(`${h.anterior}T12:00:00`) : 'sem prazo'} → ${data(`${h.novo}T12:00:00`)}`, just: h.justificativa }));
    (p.movimentacoes || []).forEach((m) => hist.push({ em: m.em, tit: m.tipo === 'devolvido' ? 'Devolvido ao ADM' : 'Reencaminhado', usr: m.usuario,
      txt: m.tipo === 'devolvido' ? `devolvido pelo setor ${m.de || '—'}` : `${m.de ? `de ${m.de} ` : ''}para ${m.para}`, just: m.justificativa }));
    hist.sort((x, y) => String(x.em).localeCompare(String(y.em)));
    const histHtml = hist.length ? `<section class="det-sec"><h3>Histórico de alterações</h3><ul class="hist">
      ${hist.map((h) => `<li><div class="hist-cab"><b>${esc(h.tit)}</b><span>${data(h.em)} ${hora(h.em)} · ${esc(h.usr)}</span></div>
        <div class="hist-txt">${esc(h.txt)}</div><div class="hist-just">Justificativa: ${esc(h.just)}</div></li>`).join('')}</ul></section>` : '';
    const tipoTxt = `${tipoNome(p)}${p.urgente ? ' · URGENTE' : ''}`;
    $('#detalhe-corpo').innerHTML = `
      <div class="det-topo"><div><span class="det-rot">Protocolo</span><h2>${esc(p.numero)}</h2>
        <div class="det-chips">${p.devolvido ? '<span class="chip devolvido">Devolvido ao ADM</span>' : chip(p.status)}${p.urgente ? '<span class="chip urg">URGENTE</span>' : ''}</div></div>
        <button class="btn mini sec" type="button" data-fechar data-ico="fechar">Fechar</button></div>
      <section class="det-sec"><h3>Documento</h3>
        <div class="resumo-doc"><span>${esc(p.descricao)}</span>
          ${p.n_correcoes ? `<div class="original">Descrição original: ${esc(p.descricao_original)}</div>` : ''}</div>
        <dl class="det-grade">
          ${DOC_CAMPOS.filter(([c]) => p[c]).map(([c, rot]) => `<div><dt>${esc(rot)}</dt><dd class="${c === 'num_processo' || c === 'rastreio' ? 'dd-mono' : ''}">${esc(p[c])}</dd></div>`).join('')}
          <div><dt>Tipo</dt><dd>${esc(tipoTxt)}</dd></div>
          <div><dt>Prazo</dt><dd>${p.prazo_data ? `${p.status === 'concluido' ? `${data(`${p.prazo_data}T12:00:00`)} ` : ''}${prazoHtml(p)}` : 'Sem prazo informado'}</dd></div>
          <div><dt>Onde está agora</dt><dd>${p.status === 'concluido' ? `Entregue (${esc(p.e3_setor || '')})` : ondeHtml(p)}</dd></div>
          <div><dt>Setor de destino</dt><dd>${esc(p.setor_destino_nome || (p.status === 'pendente_adm' ? 'Será definido pelo ADM' : p.devolvido ? 'A definir pelo ADM' : '—'))}</dd></div>
          <div><dt>Registrado em</dt><dd>${data(p.created_at)} às ${hora(p.created_at, true)}</dd></div>
          <div><dt>Registrado por</dt><dd>${esc(p.e1_usuario || '—')}</dd></div>
        </dl></section>
      ${p.devolvido ? `<div class="aviso-devolvido" role="status">Devolvido ao ADM${p.devolvido_por ? ` pelo setor ${esc(p.devolvido_por)}` : ''}. Aguarda novo encaminhamento.</div>` : ''}
      ${(p.fotos || []).length ? '<section class="det-sec"><h3>Foto do envelope ou da capa</h3><div id="det-fotos"></div></section>' : ''}
      <section class="det-sec"><h3>Tramitação</h3><ol class="linha-tempo">${linhas}</ol></section>
      ${histHtml}
      <div class="det-rodape">
        <div class="det-rodape-sec">
          ${podeCorrigir ? '<button class="btn sec" type="button" data-acao="corrigir" data-ico="editar">Corrigir dados</button>' : ''}
          ${podePrazo ? '<button class="btn sec" type="button" data-acao="prazo" data-ico="cronometro">Ajustar prazo</button>' : ''}
          ${podeReenc ? `<button class="btn sec" type="button" data-acao="reencaminhar" data-ico="encaminhar">${p.devolvido ? 'Reencaminhar a um setor' : 'Reencaminhar'}</button>` : ''}
          ${podeDevolver ? '<button class="btn sec" type="button" data-acao="devolver" data-ico="devolver">Devolver ao ADM</button>' : ''}
          <button class="btn sec" type="button" data-acao="folha" data-ico="imprimir" title="Folha com o QR Code, para anexar ao documento físico">Imprimir folha de identificação</button>
          <button class="btn sec" type="button" data-acao="imprimir" data-ico="imprimir" title="Histórico completo da tramitação, com assinaturas. Imprima só se necessário">Imprimir ficha de tramitação</button>
          ${papel === 'gestor' ? '<button class="btn perigo" type="button" data-acao="excluir" data-ico="lixeira">Excluir protocolo</button>' : ''}
        </div>
        <div class="det-rodape-pri">
          ${podeAdm ? '<button class="btn primario" type="button" data-acao="adm" data-ico="ok">Confirmar recebimento — ADM</button>' : ''}
          ${podeSetor ? `<button class="btn primario" type="button" data-acao="setor" data-ico="ok">Confirmar recebimento — ${papel === 'gestor' ? esc(p.setor_destino_nome || 'Setor') : 'Setor'}</button>` : ''}
        </div>
      </div>`;
    carregarFotos(p);
  }

  // fotos: bucket privado, baixadas com o token do usuário e exibidas como blob (nunca há link público)
  async function baixarFoto(caminho) {
    const token = await garantirToken();
    const resp = await fetch(`${BASE}/storage/v1/object/authenticated/protocolo-fotos/${caminho.split('/').map(encodeURIComponent).join('/')}`,
      { headers: { apikey: KEY, Authorization: `Bearer ${token}` } });
    if (!resp.ok) throw new ErroApi('Não foi possível carregar a foto.', resp.status);
    return URL.createObjectURL(await resp.blob());
  }
  async function carregarFotos(p) {
    const alvo = $('#det-fotos'); if (!alvo || !(p.fotos || []).length) return;
    for (const f of p.fotos) {
      try {
        const url = await baixarFoto(f.caminho);
        if (estado.aberto !== p) { URL.revokeObjectURL(url); return; }
        const fig = document.createElement('figure'); fig.className = 'foto-fig';
        const img = document.createElement('img'); img.className = 'foto-det'; img.alt = 'Foto do envelope ou da capa'; img.src = url;
        img.title = 'Clique para ampliar'; img.addEventListener('click', () => window.open(url, '_blank', 'noopener'));
        const leg = document.createElement('figcaption'); leg.textContent = `Registrada na chegada, em ${data(f.enviado_em)} às ${hora(f.enviado_em)}. Clique para ampliar.`;
        fig.append(img, leg); alvo.appendChild(fig);
      } catch { alvo.textContent = 'Foto indisponível.'; }
    }
  }

  // ------------------------------------------------------------------ modais de ação
  function montarAssinaturas() {
    $$('[data-assinatura]').forEach((fs) => {
      assinaturas[fs.dataset.assinatura] = window.Assinatura.montar(fs, { obrigatoria: !!CFG.ASSINATURA_OBRIGATORIA });
    });
  }
  const prepararAssinatura = (chave) => assinaturas[chave].reiniciar(estado.perfil.nome);
  const assinaturaDe = (chave) => assinaturas[chave].obter();      // { png, modo } — lança Error se faltar

  async function enviar(form, acao, aoSucesso) {
    const btn = $('button[type=submit]', form); btn.disabled = true; erroForm(form, '');
    try {
      const r = await acao();
      if (r && r.ok === false) throw new Error(r.erro || 'Operação não autorizada.');
      await aoSucesso(r);
    } catch (e) { erroForm(form, e.message); }
    finally { btn.disabled = false; $$('input.pin', form).forEach((i) => { i.value = ''; }); }
  }

  // ---- rascunho do novo protocolo: sessionStorage (some ao fechar a aba), por usuário, validade de 24 h.
  // Guarda tipo, urgência, descrição e foto. NUNCA guarda assinatura nem PIN.
  const RASCUNHO = 'protocolo.rascunho.';
  const chaveRascunho = () => `${RASCUNHO}${estado.sessao ? estado.sessao.uid : ''}`;
  function limparRascunho() { try { sessionStorage.removeItem(chaveRascunho()); } catch { /* ok */ } }
  function purgarRascunhosAlheios() {   // outro usuário entrou neste navegador: o rascunho do anterior é apagado
    try { Object.keys(sessionStorage).filter((k) => k.startsWith(RASCUNHO) && k !== chaveRascunho()).forEach((k) => sessionStorage.removeItem(k)); } catch { /* ok */ }
  }
  const blobParaDataUrl = (blob) => new Promise((ok, falha) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = falha; r.readAsDataURL(blob); });
  function dataUrlParaBlob(url) {
    const m = /^data:(image\/jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(url || ''); if (!m) return null;
    const bin = atob(m[2]), b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i += 1) b[i] = bin.charCodeAt(i);
    return new Blob([b], { type: m[1] });
  }
  let rascunhoTimer = null;
  function agendarRascunho() { clearTimeout(rascunhoTimer); rascunhoTimer = setTimeout(salvarRascunho, 500); }
  async function salvarRascunho() {
    const f = $('#form-novo'); if (!estado.sessao || !$('#dlg-novo').open) return;
    if (!f.descricao.value.trim() && !estado.fotoBlob && !DOC_CAMPOS.some(([c]) => f[c].value.trim())) { limparRascunho(); return; }
    const r = { tipo: f.tipo.value, descricao: f.descricao.value, salvoEm: Date.now(), foto: null };
    DOC_CAMPOS.forEach(([c]) => { r[c] = f[c].value; });
    try { if (estado.fotoBlob) r.foto = await blobParaDataUrl(estado.fotoBlob); } catch { /* sem foto no rascunho */ }
    try { sessionStorage.setItem(chaveRascunho(), JSON.stringify(r)); }
    catch { try { r.foto = null; sessionStorage.setItem(chaveRascunho(), JSON.stringify(r)); } catch { /* armazenamento cheio ou bloqueado */ } }
  }
  function restaurarRascunho() {
    const f = $('#form-novo'), aviso = $('#rascunho-aviso'); aviso.hidden = true;
    let r = null; try { r = JSON.parse(sessionStorage.getItem(chaveRascunho()) || 'null'); } catch { /* ok */ }
    if (!r || Date.now() - Number(r.salvoEm) > 24 * 3600 * 1000) { if (r) limparRascunho(); return; }
    if (tipoDe(r.tipo) && tipoDe(r.tipo).ativo) f.tipo.value = r.tipo;
    ajustarTipo(); if (!f.tipo.value) return;
    f.descricao.value = String(r.descricao || '').slice(0, 300); $('#cont-desc').textContent = String(f.descricao.value.length);
    DOC_CAMPOS.forEach(([c]) => { f[c].value = String(r[c] || '').slice(0, Number(f[c].maxLength) || 120); });
    const blob = dataUrlParaBlob(r.foto);
    if (blob) {
      estado.fotoBlob = blob; estado.fotoUrl = URL.createObjectURL(blob);
      const im = $('#foto-previa'); im.src = estado.fotoUrl; im.hidden = false; $('#btn-foto-remover').hidden = false;
    }
    $('#rascunho-quando').textContent = `${data(new Date(r.salvoEm).toISOString())} ${hora(new Date(r.salvoEm).toISOString())}`;
    aviso.hidden = false;
  }

  function abrirNovo() {
    const f = $('#form-novo'); f.reset(); $('#cont-desc').textContent = '0'; erroForm(f, ''); limparErrosDoc(f);
    limparFoto(); ajustarTipo(); restaurarRascunho();
    prepararAssinatura('novo'); $('#dlg-novo').showModal(); f.descricao.focus();
  }
  const fotoObrigatoria = () => !!(tipoDe($('#form-novo').tipo.value) || {}).foto_obrigatoria;
  function ajustarTipo() {
    const f = $('#form-novo'), t = tipoDe(f.tipo.value) || TIPOS_PADRAO[0], foto = !!t.foto_obrigatoria;
    $('#foto-obrig').textContent = foto ? `(obrigatória para ${t.nome.toLowerCase()})` : '(opcional)';
    $('#foto-obrig').classList.toggle('obrig', foto);
    const prazo = t.prazo_dias > 0 ? `prazo padrão de ${pl(t.prazo_dias, 'dia útil', 'dias úteis')}, que o ADM pode ajustar depois` : 'sem prazo';
    $('#dica-tipo').textContent = `${t.nome}: ${t.urgente ? 'sempre URGENTE, ' : ''}${prazo}. O ADM é avisado da chegada na hora.`;
  }
  function limparFoto() {
    if (estado.fotoUrl) URL.revokeObjectURL(estado.fotoUrl);
    estado.fotoBlob = null; estado.fotoUrl = null;
    const im = $('#foto-previa'); im.hidden = true; im.removeAttribute('src'); $('#btn-foto-remover').hidden = true;
    ['#inp-foto', '#inp-foto-camera'].forEach((q) => { const i = $(q); if (i) i.value = ''; });
  }
  // reduz a foto no navegador (máx. 1280 px, JPEG ~350 KB) para poupar o 1 GB do Storage gratuito
  // (≈ 2.500 fotos/ano cabem por vários anos); o banco aceita até 1,5 MB e só image/jpeg
  async function prepararFoto(arquivo) {
    if (!arquivo.type.startsWith('image/')) throw new Error('Escolha um arquivo de imagem.');
    let origem, larg, alt, liberar = () => {};
    try {
      origem = await createImageBitmap(arquivo, { imageOrientation: 'from-image' }); larg = origem.width; alt = origem.height; liberar = () => origem.close && origem.close();
    } catch {                                           // aparelhos com pouca memória: decodifica pelo elemento <img>
      const url = URL.createObjectURL(arquivo);
      try {
        origem = await new Promise((ok, err) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => err(new Error('Não foi possível ler a foto. Tente novamente ou escolha outra imagem.')); im.src = url; });
        larg = origem.naturalWidth; alt = origem.naturalHeight;
      } finally { URL.revokeObjectURL(url); }
    }
    const esc1 = Math.min(1, 1280 / Math.max(larg, alt));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(larg * esc1)); c.height = Math.max(1, Math.round(alt * esc1));
    c.getContext('2d').drawImage(origem, 0, 0, c.width, c.height); liberar();
    let menor = null;
    for (const q of [0.72, 0.6, 0.5, 0.4]) {          // para na 1ª qualidade que fica abaixo de ~350 KB
      const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', q));
      if (blob && blob.size <= 350000) return blob;
      if (blob && (!menor || blob.size < menor.size)) menor = blob;
    }
    if (menor && menor.size <= 1500000) return menor;
    throw new Error('A foto ficou grande demais. Aproxime-se do documento e tente novamente.');
  }
  async function enviarFoto(blob) {
    const token = await garantirToken();
    const caminho = `${estado.sessao.uid}/${crypto.randomUUID()}.jpg`;
    const resp = await fetch(`${BASE}/storage/v1/object/protocolo-fotos/${caminho}`, { method: 'POST',
      headers: { apikey: KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg', 'x-upsert': 'false' }, body: blob });
    if (!resp.ok) throw new ErroApi('Não foi possível enviar a foto. Verifique a conexão e tente novamente.', resp.status);
    return caminho;
  }

  // ------------------------------------------------------------------ setores (destino do ADM)
  async function carregarSetores() {
    if (!estado.setores) estado.setores = await rest('setores?select=id,nome&ativo=eq.true&order=nome');
    return estado.setores;
  }

  function abrirConfirmar(etapa) {
    const p = estado.aberto, f = $('#form-confirmar');
    f.reset(); erroForm(f, ''); f.dataset.etapa = String(etapa); f.dataset.id = String(p.id);
    $('#conf-titulo').textContent = etapa === 2 ? '2º recebimento — Administração (ADM)' : '3º recebimento — Setor de destino';
    $('#conf-numero').textContent = p.numero; $('#conf-desc').textContent = p.descricao;
    const info = $('#conf-setor-info'); info.hidden = etapa !== 3;
    if (etapa === 3) {
      info.textContent = estado.perfil.papel === 'gestor'
        ? `Você está confirmando em nome do setor de destino: ${p.setor_destino_nome || '—'} (acesso total do gestor; fica registrado na trilha).`
        : `Setor final de destino: ${estado.perfil.setor} (definido pelo seu perfil).`;
    }
    const lbl = $('#lbl-destino'); lbl.hidden = etapa !== 2;
    const paraMim = $('#lbl-para-mim'); paraMim.hidden = etapa !== 2; f.para_mim.checked = false;
    if (etapa === 2) {
      carregarSetores().then((l) => {
        f.destino.innerHTML = '<option value="">Selecione o setor…</option>' + l.map((x) => `<option value="${esc(x.id)}">${esc(x.nome)}</option>`).join('');
      }).catch((e) => erroForm(f, e.message));
    }
    prepararAssinatura('conf'); $('#dlg-confirmar').showModal(); f.pin.focus();
  }

  const MOV = {
    reencaminhar: { titulo: 'Reencaminhar protocolo', ajuda: 'Use quando o documento foi encaminhado ao setor errado. O novo setor é avisado na hora (no sistema e por e-mail) e a justificativa fica registrada no histórico.',
      botao: 'Reencaminhar', ok: (r) => `${r.numero}: reencaminhado e novo setor avisado.`, lugar: 'Ex.: documento é da Farmácia, não do Jurídico' },
    devolver: { titulo: 'Devolver ao ADM', ajuda: 'Use quando o documento não é do seu setor. O ADM é avisado para reencaminhá-lo ao setor correto. A justificativa e o responsável ficam registrados.',
      botao: 'Devolver ao ADM', ok: (r) => `${r.numero}: devolvido ao ADM.`, lugar: 'Ex.: assunto é da Farmácia, não do nosso setor' },
  };
  function abrirMover(modo) {
    const p = estado.aberto, f = $('#form-mov'), m = MOV[modo];
    f.reset(); erroForm(f, ''); f.dataset.id = String(p.id); f.dataset.modo = modo;
    $('#mov-titulo').textContent = m.titulo; $('#mov-ajuda').textContent = m.ajuda; $('#mov-ok').textContent = m.botao;
    f.justificativa.placeholder = m.lugar; $('#mov-numero').textContent = p.numero;
    $('#mov-atual').textContent = p.devolvido ? `Devolvido por ${p.devolvido_por || 'o setor'}.` : `Setor atual: ${p.setor_destino_nome || '—'}.`;
    const lbl = $('#lbl-mov-setor'); lbl.hidden = modo !== 'reencaminhar'; f.setor.required = modo === 'reencaminhar';
    if (modo === 'reencaminhar') {
      carregarSetores().then((l) => {
        f.setor.innerHTML = '<option value="">Selecione o setor…</option>' + l.filter((x) => x.id !== p.setor_destino_id).map((x) => `<option value="${esc(x.id)}">${esc(x.nome)}</option>`).join('');
      }).catch((e) => erroForm(f, e.message));
    }
    $('#dlg-mov').showModal(); (modo === 'reencaminhar' ? f.setor : f.justificativa).focus();
  }

  function abrirPrazo() {
    const p = estado.aberto, f = $('#form-prazo');
    f.reset(); erroForm(f, ''); f.dataset.id = String(p.id);
    $('#prazo-numero').textContent = p.numero;
    $('#prazo-atual').textContent = p.prazo_data ? `Prazo atual: ${data(p.prazo_data + 'T12:00:00')}` : 'Sem prazo definido.';
    if (p.prazo_data) f.data.value = p.prazo_data;
    $('#dlg-prazo').showModal(); f.data.focus();
  }

  function abrirCorrecao() {
    const p = estado.aberto, f = $('#form-correcao');
    f.reset(); erroForm(f, ''); f.dataset.id = String(p.id);
    $('#corr-numero').textContent = p.numero; $('#corr-atual').textContent = p.descricao;
    f.descricao_nova.value = p.descricao; DOC_CAMPOS.forEach(([c]) => { f[c].value = p[c] || ''; }); limparErrosDoc(f);
    $('#dlg-correcao').showModal(); f.descricao_nova.focus();
  }


  // ------------------------------------------------------------------ exclusão de protocolo (gestor)
  function abrirExclusao() {
    const p = estado.aberto, f = $('#form-excluir');
    f.reset(); erroForm(f, ''); f.dataset.id = String(p.id); $('#exc-numero').textContent = p.numero;
    $('#dlg-excluir').showModal(); f.justificativa.focus();
  }
  async function apagarFotosDoBucket(caminhos) {
    let falhas = 0; const token = await garantirToken();
    for (const c of caminhos) {
      try {
        const r = await fetch(`${BASE}/storage/v1/object/protocolo-fotos/${c.split('/').map(encodeURIComponent).join('/')}`,
          { method: 'DELETE', headers: { apikey: KEY, Authorization: `Bearer ${token}` } });
        if (!r.ok && r.status !== 404) falhas += 1;
      } catch { falhas += 1; }
    }
    return falhas;
  }

  // ------------------------------------------------------------------ logo do sistema (cabeçalho, login, impressões, aba do navegador)
  const LOGO_OK = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
  function aplicarLogo(src) {
    const ok = typeof src === 'string' && (LOGO_OK.test(src) || src === 'assets/logo.png');
    estado.logo = ok; estado.logoSrc = ok ? src : null;
    $$('img.logo').forEach((i) => { if (ok) { i.src = src; i.hidden = false; } else { i.hidden = true; i.removeAttribute('src'); } });
    const fav = $('link[rel=icon]'); if (fav) { fav.href = ok ? src : 'assets/favicon.png'; fav.type = ok && src.startsWith('data:') ? '' : 'image/png'; }
  }
  const LOGO_CACHE = 'protocolo.logo';
  async function carregarIdentidade() {
    try { const c = sessionStorage.getItem(LOGO_CACHE); if (c && LOGO_OK.test(c)) aplicarLogo(c); } catch { /* sem cache */ }
    try {
      const resp = await fetch(`${BASE}/rest/v1/rpc/identidade_publica`, { method: 'POST',
        headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: '{}' });
      if (resp.ok) { const j = await resp.json(); if (j && j.logo) { aplicarLogo(j.logo); try { sessionStorage.setItem(LOGO_CACHE, j.logo); } catch { /* cheio */ } return; }
        try { sessionStorage.removeItem(LOGO_CACHE); } catch { /* ok */ } }
    } catch { /* segue para o arquivo opcional */ }
    const img = new Image();                              // alternativa: web/assets/logo.png (se existir)
    img.onload = () => aplicarLogo('assets/logo.png');
    img.src = 'assets/logo.png';
  }

  // ------------------------------------------------------------------ IMPRESSÃO (livro e ficha)
  function cabecalhoImpressao(subtitulo) {
    const marca = estado.logoSrc ? `<img src="${estado.logoSrc}" alt="">` : '<img src="assets/logo.png" alt="">';
    return `<div class="p-cab"><div>${marca}</div>
      <div class="p-tit"><h1>LIVRO DE PROTOCOLO</h1>
        <div class="s">RECEBIMENTO E TRAMITAÇÃO DE DEMANDAS JUDICIAIS E CORRESPONDÊNCIAS</div>
        <div class="u">Unidade/Instituição: ${esc(CFG.UNIDADE)}</div>${subtitulo ? `<div class="s">${esc(subtitulo)}</div>` : ''}</div><div></div></div>`;
  }
  const rodapeImpressao = () => '';   // o rodapé impresso vem do @page (style.css), igual em todas as páginas

  function celulaAssinatura(tipo, png, nome, setor) {
    const img = pngSeguro(png);
    return `<div class="p-ass">${img ? `<img src="${img}" alt="">` : (tipo ? '<small><i>Ciência digital (PIN)</i></small>' : '')}
      ${nome ? `<small>${esc(nome)}</small>` : ''}${setor ? `<small><b>${esc(setor)}</b></small>` : ''}</div>`;
  }

  function imprimir(classe, html) {
    const raiz = $('#print-root');
    raiz.className = classe; raiz.innerHTML = html;
    const limpar = () => { raiz.innerHTML = ''; raiz.className = ''; window.removeEventListener('afterprint', limpar); };
    window.addEventListener('afterprint', limpar);
    window.print();
  }

  async function imprimirLivro() {
    const btn = $('#btn-imprimir-livro'); btn.disabled = true;
    try {
      const f = filtros();
      const r = await rpc('listar_livro', { ...f, p_limite: LIMITE_LIVRO_IMPRESSO, p_offset: 0 });
      const descr = [f.p_q && `busca “${f.p_q}”`, f.p_status && `situação: ${STATUS[f.p_status]}`,
        f.p_data_ini && `a partir de ${data(f.p_data_ini + 'T12:00:00')}`, f.p_data_fim && `até ${data(f.p_data_fim + 'T12:00:00')}`].filter(Boolean).join('; ');
      await rpc('registrar_exportacao', { p_tipo: 'LIVRO', p_filtros: descr || 'sem filtros' });
      // imagens das assinaturas (uma consulta só)
      const ids = r.itens.map((x) => x.id);
      const sig = {};
      if (ids.length) {
        const rows = await rest(`tramites?select=protocolo_id,etapa,assinatura_png&assinatura_png=not.is.null&protocolo_id=in.(${ids.join(',')})`);
        rows.forEach((x) => { sig[`${x.protocolo_id}:${x.etapa}`] = x.assinatura_png; });
      }
      const largura = new Array(11).fill(0);
      const cab = `<tr><th rowspan="2">Nº</th><th colspan="2">1º Recebimento<br>Portaria</th><th rowspan="2">Descrição do documento</th><th rowspan="2">Assinatura<br>Portaria</th>
        <th colspan="2">2º Recebimento<br>ADM</th><th rowspan="2">Assinatura<br>ADM</th><th colspan="2">3º Recebimento<br>Setor de destino</th><th rowspan="2">Assinatura<br>Setor de destino</th></tr>
        <tr><th>Data</th><th>Hora</th><th>Data</th><th>Hora</th><th>Data</th><th>Hora</th></tr>`;
      const linhas = r.itens.map((x) => `<tr>
        <td><b>${esc(x.numero)}</b></td><td>${data(x.e1_em)}</td><td>${hora(x.e1_em)}</td>
        <td class="d">${tipoSelo(x) ? `<b>[${esc(tipoSelo(x))}${x.urgente ? ' URGENTE' : ''}]</b> ` : (x.urgente ? '<b>[URGENTE]</b> ' : '')}${esc(x.descricao)}${x.n_correcoes ? ' <i>(descrição corrigida)</i>' : ''}${docMetaPartes(x).length ? `<br><small>${docMetaPartes(x).map(esc).join(' · ')}</small>` : ''}${x.prazo_data ? `<br><small>Prazo: ${data(x.prazo_data + 'T12:00:00')}</small>` : ''}</td>
        <td>${celulaAssinatura(x.e1_tipo, sig[`${x.id}:1`], x.e1_usuario)}</td>
        <td>${data(x.e2_em)}</td><td>${hora(x.e2_em)}</td><td>${celulaAssinatura(x.e2_tipo, sig[`${x.id}:2`], x.e2_usuario)}</td>
        <td>${data(x.e3_em)}</td><td>${hora(x.e3_em)}</td><td>${celulaAssinatura(x.e3_tipo, sig[`${x.id}:3`], x.e3_usuario, x.e3_setor)}</td></tr>`).join('');
      const agora = new Date().toISOString();
      imprimir('livro', `${cabecalhoImpressao('')}
        <p class="p-txt"><b>Finalidade:</b> ${esc(FINALIDADE)}</p>
        <p class="p-txt"><b>Orientação de preenchimento:</b> ${esc(ORIENTACAO)}</p>
        <p class="p-meta">Filtros: ${esc(descr || 'nenhum')} · Registros: ${r.total}${r.total > r.itens.length ? ` (impressos os ${r.itens.length} mais recentes)` : ''}
          · Emitido por ${esc(estado.perfil.nome)} em ${data(agora)} ${hora(agora)}</p>
        <table class="p-tab"><colgroup>${largura.map((w, i) => `<col class="w${i}">`).join('')}</colgroup>
          <thead>${cab}</thead>
          <tbody>${linhas || '<tr><td colspan="11">Nenhum registro.</td></tr>'}</tbody></table>${rodapeImpressao()}`);
      if (r.total > r.itens.length) toast(`Foram impressos os ${r.itens.length} registros mais recentes de ${r.total}. Use filtros para os demais.`);
    } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
  }

  const linhasDocImpressao = (p) => DOC_CAMPOS.filter(([c]) => p[c]).map(([c, rot]) => `<tr><th>${esc(rot)}</th><td>${esc(p[c])}</td></tr>`).join('');
  const e3Setor = (p) => ((p.etapas || []).find((e) => e.etapa === 3) || {}).setor;

  // Folha de identificação: vai anexada ao documento físico; traz o QR Code grande e só os dados da solicitação
  async function imprimirFolha(p) {
    try {
      if (!p) return;
      await rpc('registrar_exportacao', { p_tipo: 'FOLHA', p_protocolo_id: p.id });
      imprimir('folha', `${cabecalhoImpressao('FOLHA DE IDENTIFICAÇÃO DO PROTOCOLO')}
        <p class="p-folha-uso"><b>Anexe esta folha ao documento.</b> Quem receber o documento (ADM ou setor) lê o QR Code com a câmera do celular
          e o sistema abre este protocolo, pronto para registrar o recebimento.</p>
        ${p.urgente ? '<div class="p-folha-urg">URGENTE — DEMANDA JUDICIAL</div>' : ''}
        <div class="p-folha-qr">${window.QR.svg(linkProtocolo(p.numero), { tamanho: 100, rotulo: `QR Code do protocolo ${p.numero}` })}</div>
        <div class="p-folha-num">${esc(p.numero)}</div>
        <table class="p-ficha-tab"><tbody>
          <tr><th>Tipo</th><td>${esc(tipoNome(p))}</td></tr>
          <tr><th>Registrado em</th><td>${data(p.created_at)} às ${hora(p.created_at, true)}</td></tr>
          <tr><th>Registrado por</th><td>${esc(((p.etapas || []).find((e) => e.etapa === 1) || {}).usuario || '—')}</td></tr>
          <tr><th>Descrição do documento</th><td>${esc(p.descricao)}</td></tr>${linhasDocImpressao(p)}</tbody></table>
        <ol class="p-folha-passos"><li>Abra a câmera do celular e aponte para o QR Code.</li><li>Toque no endereço que aparecer e entre no sistema.</li>
          <li>Confira o número, informe o seu PIN e assine para registrar o recebimento.</li></ol>
        <p class="p-meta">Se o QR Code não abrir, entre no sistema e procure o protocolo ${esc(p.numero)}. Esta folha não substitui a ficha de tramitação.</p>${rodapeImpressao()}`);
    } catch (e) { toast(e.message, true); }
  }

  async function imprimirFicha() {
    const p = estado.aberto;
    try {
      await rpc('registrar_exportacao', { p_tipo: 'FICHA', p_protocolo_id: p.id });
      const linhas = etapasCompletas(p).map((e) => e.feito
        ? `<tr><td class="n"><b>${esc(e.nome)}</b>${e.setor ? `<br>Destino: ${esc(e.setor)}` : ''}</td><td>${data(e.recebido_em)}</td><td>${hora(e.recebido_em, true)}</td>
           <td>${esc(e.usuario)}</td><td class="p-ass">${celulaAssinatura(e.assinatura_tipo, e.assinatura_png, null)}</td></tr>`
        : `<tr><td class="n"><b>${esc(e.nome)}</b></td><td>—</td><td>—</td><td><i>Pendente</i></td><td></td></tr>`).join('');
      const corr = (p.correcoes || []).length ? `<div class="p-sec">Correções de descrição (original preservada)</div>
        <table class="p-ficha-tab"><tbody>${p.correcoes.map((c) => `<tr><th>${data(c.corrigido_em)} ${hora(c.corrigido_em)}<br>${esc(c.usuario)}</th>
          <td><i>${esc(c.anterior)}</i> → ${esc(c.nova)}<br><small>Justificativa: ${esc(c.justificativa)}</small></td></tr>`).join('')}</tbody></table>` : '';
      const corrDados = (p.correcoes_dados || []).length ? `<div class="p-sec">Correções dos dados do documento (valores anteriores preservados)</div>
        <table class="p-ficha-tab"><tbody>${p.correcoes_dados.map((c) => `<tr><th>${data(c.corrigido_em)} ${hora(c.corrigido_em)}<br>${esc(c.usuario)}</th>
          <td>${esc(DOC_ROTULO[c.campo] || c.campo)}: <i>${esc(c.anterior || '(vazio)')}</i> → ${esc(c.novo || '(vazio)')}<br><small>Justificativa: ${esc(c.justificativa)}</small></td></tr>`).join('')}</tbody></table>` : '';
      const selos = etapasCompletas(p).filter((e) => e.feito).map((e) => `<div class="p-selo">Etapa ${e.n}: ${esc(e.selo)}</div>`).join('');
      const agora = new Date().toISOString();
      imprimir('ficha', `${cabecalhoImpressao('FICHA DE TRAMITAÇÃO — HISTÓRICO COMPLETO')}
        <p class="p-txt"><b>Orientação de preenchimento:</b> ${esc(ORIENTACAO)}</p>
        <table class="p-ficha-tab"><tbody>
          <tr><th>Nº do protocolo</th><td><b class="p-num">${esc(p.numero)}</b></td></tr>
          <tr><th>Situação</th><td>${esc(STATUS[p.status])}${p.status !== 'concluido' ? ` — ${esc(p.status === 'pendente_adm' ? 'aguardando o ADM' : 'aguardando ' + (p.setor_destino_nome || 'o setor'))}` : ''}</td></tr>
          <tr><th>Tipo / prazo</th><td>${esc(tipoNome(p))}${p.urgente ? ' (URGENTE)' : ''} · Prazo: ${p.prazo_data ? data(p.prazo_data + 'T12:00:00') : 'sem prazo informado'}</td></tr>
          <tr><th>Setor de destino</th><td>${esc(p.setor_destino_nome || e3Setor(p) || '—')}</td></tr>
          <tr><th>Descrição do documento</th><td>${esc(p.descricao)}</td></tr>${linhasDocImpressao(p)}</tbody></table>
        <div class="p-sec">Tramitação (3 etapas)</div>
        <table class="p-ficha-tab p-etapas"><thead><tr><th class="n">Etapa</th><th>Data</th><th>Hora</th><th>Responsável</th><th>Assinatura</th></tr></thead>
          <tbody>${linhas}</tbody></table>${corr}${corrDados}
        <div class="p-sec">Selos de integridade (SHA-256)</div>${selos}
        <p class="p-meta">Registrado em ${data(p.created_at)} às ${hora(p.created_at, true)} (hora do servidor). Datas, horas e responsáveis são gerados pelo
          sistema e não podem ser editados. Emitido por ${esc(estado.perfil.nome)} em ${data(agora)} ${hora(agora)}.</p>${rodapeImpressao()}`);
    } catch (e) { toast(e.message, true); }
  }

  // ------------------------------------------------------------------ conta: troca de senha / primeiro acesso
  function abrirConta(obrigatoria) {
    const f = $('#form-conta'), p = estado.perfil;
    estado.contaObrigatoria = obrigatoria; f.reset(); erroForm(f, '');
    const senha = !obrigatoria || p.deveTrocarSenha, pin = obrigatoria && p.deveTrocarPin;
    $('#conta-bloco-senha').hidden = !senha; $('#conta-bloco-pin').hidden = !pin;
    $('#conta-titulo').textContent = obrigatoria ? 'Primeiro acesso: defina suas credenciais' : 'Alterar minha senha';
    $('#conta-info').textContent = obrigatoria
      ? 'O gestor lhe entregou uma senha e um PIN provisórios. Por segurança, escolha agora os seus próprios.' : 'Escolha uma nova senha de acesso.';
    $('#conta-cancelar').hidden = obrigatoria;
    $('#dlg-conta').showModal();
  }
  async function enviarConta(ev) {
    ev.preventDefault();
    const f = ev.target, p = estado.perfil, obrigatoria = estado.contaObrigatoria;
    const querSenha = !$('#conta-bloco-senha').hidden, querPin = !$('#conta-bloco-pin').hidden;
    if (querSenha) {
      if (f.senha.value !== f.senha2.value) { erroForm(f, 'As senhas não conferem.'); return; }
      if (f.senha.value.length < 10 || !/[A-Za-z]/.test(f.senha.value) || !/\d/.test(f.senha.value)) { erroForm(f, 'A senha deve ter 10 caracteres ou mais, com letras e números.'); return; }
    }
    if (querPin) {
      if (!/^\d{4,6}$/.test(f.pin_novo.value)) { erroForm(f, 'O novo PIN deve ter de 4 a 6 dígitos numéricos.'); return; }
      if (f.pin_novo.value !== f.pin_novo2.value) { erroForm(f, 'Os PINs não conferem.'); return; }
    }
    await enviar(f, async () => {
      if (querSenha) {
        const token = await garantirToken();
        const resp = await fetch(`${BASE}/auth/v1/user`, { method: 'PUT', headers: { apikey: KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: f.senha.value }) });
        if (!resp.ok) {
          const j = await resp.json().catch(() => ({}));
          throw new Error(/same|diferente/i.test(j.msg || j.message || '') ? 'A nova senha deve ser diferente da atual.' : (j.msg || j.message || 'Não foi possível alterar a senha.'));
        }
        await rpc('confirmar_troca_senha'); p.deveTrocarSenha = false;
        $('#conta-bloco-senha').hidden = true;                   // se o PIN falhar, só ele é pedido de novo
      }
      if (querPin) {
        const r = await rpc('alterar_meu_pin', { p_atual: f.pin_atual.value, p_novo: f.pin_novo.value });
        if (r && r.ok === false) throw new Error(r.erro || 'PIN provisório incorreto.');
        p.deveTrocarPin = false;
      }
      return { ok: true };
    }, async () => {
      estado.contaObrigatoria = false; $('#dlg-conta').close();
      toast(obrigatoria ? 'Credenciais definidas. Bem-vindo(a)!' : 'Senha alterada com sucesso.');
      if (obrigatoria) await abrirPendenteQr();
    });
  }

  // ------------------------------------------------------------------ alertas (sino, som, aviso do navegador)
  // Importante: só funcionam com o sistema aberto no navegador. Fora dele, valem os e-mails.
  let audioCtx = null;
  function iniciarAudio() { try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === 'suspended') audioCtx.resume(); } catch { /* sem áudio */ } }
  function bipe() {
    if (!audioCtx || !$('#chk-som').checked) return;
    [0, 0.25, 0.5].forEach((t) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'sine'; o.frequency.value = t === 0.5 ? 1175 : 880; g.gain.value = 0.15;
      o.connect(g); g.connect(audioCtx.destination); o.start(audioCtx.currentTime + t); o.stop(audioCtx.currentTime + t + 0.18);
    });
  }
  const TXT_SINO = { adm: 'aguardando o seu recebimento', super_setor: 'encaminhado ao seu setor', gestor: 'em atraso' };

  async function verificarAlertas(avisar) {
    if (!estado.perfil || (estado.perfil.papel === 'portaria' && !estado.perfil.admDelegado)) return;
    let r; try { r = await rpc('minhas_pendencias'); } catch { return; }
    const itens = r.itens || [];
    // texto pela situação de cada protocolo (quem substitui o ADM pode ter pendências de ADM e do próprio setor)
    const txtSino = (x) => (r.papel === 'gestor' ? TXT_SINO.gestor
      : (x.status === 'pendente_adm' || x.devolvido ? TXT_SINO.adm : TXT_SINO.super_setor));
    const n = $('#sino-n'); n.textContent = itens.length; n.hidden = itens.length === 0;
    document.title = `${itens.length ? `(${itens.length}) ` : ''}Livro de Protocolo · ${CFG.UNIDADE}`;
    $('#vazio-sino').hidden = itens.length > 0;
    $('#lista-sino').innerHTML = itens.map((x) => `<li data-id="${esc(x.id)}" class="${x.semaforo === 'vencido' ? 'alerta' : ''}">
      <strong>${esc(x.numero)}</strong> ${tipoHtml(x)} ${esc(txtSino(x))}
      <small>${x.aguardando_desde ? esc(ha(x.aguardando_desde)) : ''}${x.prazo_data ? ` · prazo ${data(x.prazo_data + 'T12:00:00')} (${esc(diasTxt(x))})` : ''}</small></li>`).join('');
    const ids = new Set(itens.map((x) => `${x.id}:${x.status}`));
    if (avisar && estado.alertasVistos) {
      const novos = itens.filter((x) => !estado.alertasVistos.has(`${x.id}:${x.status}`));
      if (novos.length) {
        bipe(); $('#btn-sino').classList.add('toca'); setTimeout(() => $('#btn-sino').classList.remove('toca'), 2000);
        const txt = novos.length === 1 ? `Protocolo ${novos[0].numero}${novos[0].urgente ? ' URGENTE' : ''} ${txtSino(novos[0])}.`
          : `${novos.length} protocolos novos precisam da sua atenção.`;
        toast(txt);
        try { if ('Notification' in window && Notification.permission === 'granted' && document.hidden && !(avisosMod && avisosMod.ativoNesteAparelho())) new Notification('Livro de Protocolo', { body: txt, tag: 'protocolo' }); } catch { /* ignora */ }
      }
    }
    estado.alertasVistos = ids;
  }

  // ------------------------------------------------------------------ eventos
  function ligarEventos() {
    ligarCamposDoc($('#form-novo')); ligarCamposDoc($('#form-correcao'));
    // login
    // freio de tentativas no próprio navegador (o Supabase também limita no servidor): 5 erros → espera de 60 s
    const freio = { erros: 0, ate: 0 };
    $('#form-login').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = ev.target, btn = $('button[type=submit]', f), erro = $('#login-erro');
      const espera = Math.ceil((freio.ate - Date.now()) / 1000);
      if (espera > 0) { erro.textContent = `Muitas tentativas. Aguarde ${espera} s e tente novamente.`; erro.hidden = false; return; }
      btn.disabled = true; erro.hidden = true;
      try {
        await tokenGrant('password', { email: f.email.value.trim(), password: f.senha.value });
        freio.erros = 0;
        f.reset();
        await iniciarApp(true);
      } catch (e) {
        if (estado.sessao) salvarSessao(null);
        freio.erros += 1; if (freio.erros >= 5) { freio.erros = 0; freio.ate = Date.now() + 60000; }
        erro.textContent = e.message; erro.hidden = false; f.senha.value = '';
      } finally { btn.disabled = false; }
    });
    $('#btn-sair').addEventListener('click', () => sair('LOGOUT'));

    $('#abas').addEventListener('click', (ev) => { const b = ev.target.closest('.aba'); if (b) trocarAba(b.dataset.aba); });

    // busca instantânea + filtros
    const f = $('#form-filtros');
    let t;
    const aplicar = () => { estado.pagina = 1; salvarFiltros(); recarregar(); };
    f.addEventListener('submit', (ev) => ev.preventDefault());
    f.q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(aplicar, 300); });
    ['status', 'alerta', 'ordem', 'data_ini', 'data_fim', 'incluir_teste'].forEach((n) => f[n].addEventListener('change', aplicar));
    $('#atalhos').addEventListener('click', (ev) => {
      const b = ev.target.closest('.atalho'); if (!b) return;
      f.reset(); f.alerta.value = b.dataset.alerta || ''; f.ordem.value = f.alerta.value === 'semana' ? 'prazo' : 'recentes'; aplicar();
    });
    $('#btn-limpar').addEventListener('click', () => { f.reset(); aplicar(); });
    $('#kpis').addEventListener('click', (ev) => { const k = ev.target.closest('.kpi');
      if (k) { f.status.value = k.dataset.status || ''; f.alerta.value = k.dataset.alerta || ''; aplicar(); } });
    $('#pg-ant').addEventListener('click', () => { estado.pagina -= 1; carregarTabela().catch((e) => toast(e.message, true)); });
    $('#pg-prox').addEventListener('click', () => { estado.pagina += 1; carregarTabela().catch((e) => toast(e.message, true)); });

    const abrirLinha = (ev) => { const tr = ev.target.closest('tr[data-id]'); if (tr) abrirDetalhe(tr.dataset.id); };
    $('#tbody').addEventListener('click', abrirLinha);
    $('#tbody').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') abrirLinha(ev); });

    $('#detalhe-corpo').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-acao]'); if (!b) return;
      ({ imprimir: imprimirFicha, folha: () => imprimirFolha(estado.aberto), corrigir: abrirCorrecao, prazo: abrirPrazo, reencaminhar: () => abrirMover('reencaminhar'), devolver: () => abrirMover('devolver'), excluir: abrirExclusao, adm: () => abrirConfirmar(2), setor: () => abrirConfirmar(3) })[b.dataset.acao]();
    });
    document.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-fechar]')) ev.target.closest('dialog').close();
    });
    $$('dialog').forEach((d) => d.addEventListener('close', () => { $$('form', d).forEach((x) => x.reset()); }));

    $('#btn-imprimir-livro').addEventListener('click', imprimirLivro);
    $('#btn-novo').addEventListener('click', abrirNovo);
    $('#form-novo').tipo.addEventListener('change', ajustarTipo);
    ['input', 'change'].forEach((ev) => $('#form-novo').addEventListener(ev, agendarRascunho));
    $('#rascunho-descartar').addEventListener('click', () => {
      limparRascunho(); limparFoto(); const f = $('#form-novo'); f.descricao.value = ''; $('#cont-desc').textContent = '0';
      $('#rascunho-aviso').hidden = true; toast('Rascunho descartado.'); f.descricao.focus();
    });
    const usarFoto = async (arq, entrada) => {
      const form = $('#form-novo');
      estado.fotoBlob = null; $('#foto-previa').hidden = true; $('#btn-foto-remover').hidden = true; if (!arq) return;
      try {
        erroForm(form, ''); const blob = await prepararFoto(arq);
        if (estado.fotoUrl) URL.revokeObjectURL(estado.fotoUrl);
        estado.fotoBlob = blob; estado.fotoUrl = URL.createObjectURL(blob);
        const im = $('#foto-previa'); im.src = estado.fotoUrl; im.hidden = false; $('#btn-foto-remover').hidden = false;
        agendarRascunho();
      } catch (e) { erroForm(form, e.message); }
      if (entrada) entrada.value = '';
    };
    $('#inp-foto').addEventListener('change', (ev) => usarFoto(ev.target.files[0], ev.target));
    $('#inp-foto-camera').addEventListener('change', (ev) => usarFoto(ev.target.files[0], ev.target));
    $('#btn-foto-arquivo').addEventListener('click', () => $('#inp-foto').click());
    $('#btn-foto-remover').addEventListener('click', () => { limparFoto(); agendarRascunho(); });
    // "Tirar foto": a câmera abre DENTRO do sistema (celular e computador), sem trocar de aplicativo.
    // Isso evita o erro de alguns Androids, que fecham o navegador ao abrir o app de câmera e perdem a foto.
    // Se o navegador negar a câmera, usa a câmera do aparelho (campo de arquivo) como plano B.
    let fluxo = null, lado = 'environment';
    const pararCamera = () => { if (fluxo) fluxo.getTracks().forEach((t) => t.stop()); fluxo = null; const v = $('#cam-video'); v.srcObject = null; };
    const abrirFluxo = async () => {
      const tentativas = [
        { video: { facingMode: { ideal: lado }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
        { video: { facingMode: { ideal: lado } }, audio: false },
        { video: true, audio: false },
      ];
      let ultimo;
      for (const c of tentativas) { try { return await navigator.mediaDevices.getUserMedia(c); } catch (e) { ultimo = e; if (e && e.name === 'NotAllowedError') break; } }
      throw ultimo;
    };
    const ligarCamera = async () => {
      const er = $('#cam-erro'); er.hidden = true; $('#btn-capturar').disabled = true; pararCamera();
      try {
        fluxo = await abrirFluxo();
        const v = $('#cam-video'); v.srcObject = fluxo;
        await new Promise((ok) => { if (v.readyState >= 1) ok(); else v.addEventListener('loadedmetadata', ok, { once: true }); setTimeout(ok, 4000); });
        await v.play().catch(() => {});
        $('#btn-capturar').disabled = false;
        const trilhas = fluxo.getVideoTracks(); const cfg = trilhas[0] && trilhas[0].getSettings ? trilhas[0].getSettings() : {};
        if (cfg.facingMode) lado = cfg.facingMode;
        return true;
      } catch (e) {
        pararCamera(); return e;
      }
    };
    $('#btn-foto-camera').addEventListener('click', async () => {
      if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) { $('#inp-foto-camera').click(); return; }
      const dlg = $('#dlg-camera'); dlg.showModal();
      const r = await ligarCamera();
      if (r !== true) {
        dlg.close();
        toast(r && r.name === 'NotAllowedError' ? 'A câmera está bloqueada neste navegador. Libere o acesso no cadeado do endereço ou escolha a foto da galeria.' : 'Não foi possível abrir a câmera. Use a câmera do aparelho ou escolha da galeria.', true);
        if (!(r && r.name === 'NotAllowedError')) $('#inp-foto-camera').click();
      }
    });
    $('#btn-cam-trocar').addEventListener('click', async () => { lado = lado === 'environment' ? 'user' : 'environment'; const r = await ligarCamera(); if (r !== true) { $('#cam-erro').textContent = 'Esta câmera não está disponível neste aparelho.'; $('#cam-erro').hidden = false; lado = lado === 'environment' ? 'user' : 'environment'; await ligarCamera(); } });
    $('#btn-capturar').addEventListener('click', async () => {
      const v = $('#cam-video'); if (!v.videoWidth) return;
      const esc1 = Math.min(1, 1600 / Math.max(v.videoWidth, v.videoHeight));
      const c = document.createElement('canvas'); c.width = Math.round(v.videoWidth * esc1); c.height = Math.round(v.videoHeight * esc1);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
      $('#dlg-camera').close();
      if (blob) await usarFoto(blob, null);
    });
    $('#dlg-camera').addEventListener('close', pararCamera);
    $('#form-novo').descricao.addEventListener('input', (ev) => { $('#cont-desc').textContent = ev.target.value.length; });

    $('#form-novo').addEventListener('submit', (ev) => {
      ev.preventDefault(); const form = ev.target;
      let ass; try { ass = assinaturaDe('novo'); } catch (e) { erroForm(form, e.message); return; }
      if (fotoObrigatoria() && !estado.fotoBlob) { erroForm(form, 'Demandas judiciais exigem a foto do envelope ou da capa.'); return; }
      if (!conferirCamposDoc(form)) return;
      enviar(form, async () => {
        const caminho = estado.fotoBlob ? await enviarFoto(estado.fotoBlob) : null;
        return rpc('registrar_protocolo', { p_descricao: form.descricao.value, p_pin: form.pin.value, p_assinatura: ass.png, p_assinatura_modo: ass.modo,
          p_tipo: form.tipo.value, p_foto_caminho: caminho, ...argsDoc(form) });
      }, async (r) => {
        clearTimeout(rascunhoTimer); limparRascunho(); $('#dlg-novo').close(); limparFoto();
        toast(`Protocolo ${r.numero} registrado — o ADM foi avisado.`); estado.pagina = 1; await recarregar();
        estado.folhaId = r.id; $('#folha-numero').textContent = r.numero; $('#folha-desc').textContent = form.descricao.value;
        $('#dlg-folha').showModal(); $('#folha-imprimir').focus();      // aviso: imprimir a folha de identificação
      });
    });


    $('#folha-depois').addEventListener('click', () => { $('#dlg-folha').close(); estado.folhaId = null; });
    $('#folha-imprimir').addEventListener('click', async () => {
      const id = estado.folhaId; if (!id) return;
      try { const p = await rpc('detalhe_protocolo', { p_id: Number(id) }); $('#dlg-folha').close(); estado.folhaId = null; await imprimirFolha(p); } catch (e) { toast(e.message, true); }
    });

    $('#form-excluir').addEventListener('submit', (ev) => {
      ev.preventDefault(); const form = ev.target;
      enviar(form, () => rpc('excluir_protocolo', { p_protocolo_id: Number(form.dataset.id), p_justificativa: form.justificativa.value,
          p_pin_gestor: form.pin.value, p_excluir_trilha: form.trilha.checked }),
        async (r) => {
          const falhas = await apagarFotosDoBucket(r.fotos || []);
          $('#dlg-excluir').close(); $('#dlg-detalhe').close(); estado.aberto = null;
          toast(`Protocolo ${r.numero} excluído.${falhas ? ' A foto não pôde ser removida do armazenamento: remova-a no painel do Supabase.' : ''}`, !!falhas);
          await recarregar();
        });
    });

    $('#form-confirmar').para_mim.addEventListener('change', (ev) => { $('#lbl-destino').hidden = ev.target.checked; });
    $('#form-confirmar').addEventListener('submit', (ev) => {
      ev.preventDefault(); const form = ev.target, etapa = Number(form.dataset.etapa);
      let ass; try { ass = assinaturaDe('conf'); } catch (e) { erroForm(form, e.message); return; }
      if (etapa === 2 && form.para_mim.checked) {      // documento destinado ao próprio ADM: recebe e conclui num ato só
        enviar(form, () => rpc('receber_para_mim', { p_protocolo_id: Number(form.dataset.id), p_pin: form.pin.value, p_assinatura: ass.png,
          p_assinatura_modo: ass.modo }), async (r) => {
          $('#dlg-confirmar').close(); toast(`${r.numero}: recebido e entregue a você. Protocolo concluído.`);
          await abrirDetalhe(form.dataset.id); await recarregar();
        });
        return;
      }
      if (etapa === 2 && !form.destino.value) { erroForm(form, 'Selecione o setor de destino.'); return; }
      enviar(form, () => rpc('confirmar_etapa', { p_protocolo_id: Number(form.dataset.id), p_etapa: etapa, p_pin: form.pin.value, p_assinatura: ass.png,
        p_assinatura_modo: ass.modo, p_setor_destino_id: etapa === 2 ? Number(form.destino.value) : null }), async (r) => {
        $('#dlg-confirmar').close();
        toast(etapa === 2 ? `${r.numero}: recebimento do ADM registrado e setor de destino avisado.` : `${r.numero}: entrega concluída no setor.`);
        await abrirDetalhe(form.dataset.id); await recarregar();
      });
    });

    $('#form-correcao').addEventListener('submit', (ev) => {
      ev.preventDefault(); const form = ev.target;
      if (!conferirCamposDoc(form)) return;
      enviar(form, () => rpc('corrigir_dados_documento', { p_protocolo_id: Number(form.dataset.id), p_descricao: form.descricao_nova.value,
        ...argsDoc(form, true), p_justificativa: form.justificativa.value, p_pin: form.pin.value }), async () => {
        $('#dlg-correcao').close(); toast('Correção registrada. Os valores anteriores foram preservados no histórico.');
        await abrirDetalhe(form.dataset.id); await recarregar();
      });
    });

    $('#form-prazo').addEventListener('submit', (ev) => {
      ev.preventDefault(); const form = ev.target;
      enviar(form, () => rpc('ajustar_prazo', { p_protocolo_id: Number(form.dataset.id), p_nova_data: form.data.value,
        p_justificativa: form.justificativa.value, p_pin: form.pin.value }), async () => {
        $('#dlg-prazo').close(); toast('Prazo ajustado e registrado no histórico.');
        await abrirDetalhe(form.dataset.id); await recarregar(); await verificarAlertas(false);
      });
    });

    $('#form-mov').addEventListener('submit', (ev) => {
      ev.preventDefault(); const form = ev.target, modo = form.dataset.modo, m = MOV[modo];
      enviar(form, () => (modo === 'reencaminhar'
        ? rpc('reencaminhar_protocolo', { p_protocolo_id: Number(form.dataset.id), p_setor_id: Number(form.setor.value), p_justificativa: form.justificativa.value, p_pin: form.pin.value })
        : rpc('devolver_protocolo', { p_protocolo_id: Number(form.dataset.id), p_justificativa: form.justificativa.value, p_pin: form.pin.value })), async (r) => {
        $('#dlg-mov').close(); toast(m.ok(r));
        if (modo === 'devolver' && estado.perfil.papel === 'super_setor') { $('#dlg-detalhe').close(); estado.aberto = null; } else await abrirDetalhe(form.dataset.id);
        await recarregar(); await verificarAlertas(false);
      });
    });

    // sino de pendências
    $('#btn-sino').addEventListener('click', () => {
      const p = $('#painel-sino'); p.hidden = !p.hidden; $('#btn-sino').setAttribute('aria-expanded', String(!p.hidden)); iniciarAudio();
    });
    document.addEventListener('click', (ev) => { if (!ev.target.closest('.sino-wrap')) $('#painel-sino').hidden = true; });
    $('#lista-sino').addEventListener('click', (ev) => {
      const li = ev.target.closest('li[data-id]'); if (li) { $('#painel-sino').hidden = true; abrirDetalhe(li.dataset.id); }
    });
    $('#btn-notif').addEventListener('click', () => { $('#painel-sino').hidden = true; avisosMod.abrir(); });
    $('#btn-avisos').addEventListener('click', () => { fecharMenuConta(false); avisosMod.abrir(); });
    document.addEventListener('pointerdown', iniciarAudio, { once: true });

    // menu "Minha conta"
    const menuConta = $('#menu-conta'), btnConta = $('#btn-conta');
    const fecharMenuConta = (foco) => { menuConta.hidden = true; btnConta.setAttribute('aria-expanded', 'false'); if (foco) btnConta.focus(); };
    btnConta.addEventListener('click', (ev) => {
      ev.stopPropagation(); const abrir = menuConta.hidden; menuConta.hidden = !abrir; btnConta.setAttribute('aria-expanded', String(abrir));
      if (abrir) menuConta.querySelector('button').focus();
    });
    menuConta.addEventListener('click', (ev) => { if (ev.target.closest('button') && !ev.target.closest('[data-tema-btn]')) fecharMenuConta(false); });
    menuConta.addEventListener('keydown', (ev) => {
      const itens = [...menuConta.querySelectorAll('button')], i = itens.indexOf(document.activeElement);
      if (ev.key === 'Escape') { ev.preventDefault(); fecharMenuConta(true); }
      else if (ev.key === 'ArrowDown') { ev.preventDefault(); itens[(i + 1) % itens.length].focus(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); itens[(i - 1 + itens.length) % itens.length].focus(); }
    });
    document.addEventListener('click', (ev) => { if (!menuConta.hidden && !ev.target.closest('.conta-wrap')) fecharMenuConta(false); });
    $('#btn-senha').addEventListener('click', () => abrirConta(false));
    $('#btn-delegar').addEventListener('click', () => { fecharMenuConta(false); abrirDelegar(); });
    $('#form-delegar').addEventListener('submit', (ev) => {
      ev.preventDefault(); const f = ev.target;
      if (f.fim.value < f.inicio.value) { erroForm(f, 'A data final não pode ser anterior à inicial.'); return; }
      enviar(f, () => rpc('painel_delegar_recebimento', {
        p_delegado_user_id: f.delegado.value, p_inicio: f.inicio.value, p_fim: f.fim.value, p_justificativa: f.justificativa.value, p_pin: f.pin.value,
      }), async () => { toast('Delegação registrada.'); await abrirDelegar(); });
    });
    $('#form-deleg-revogar').addEventListener('submit', (ev) => {
      ev.preventDefault(); const f = ev.target;
      enviar(f, () => rpc('painel_revogar_delegacao', { p_id: Number(f.dataset.id), p_pin: f.pin.value }),
        async () => { toast('Delegação encerrada.'); await abrirDelegar(); });
    });
    ligarMfaLogin(); ligarMfaCadastro();
    $('#btn-mfa').addEventListener('click', () => { abrirCadastroMfa(false).catch(() => {}); });
    $('#dlg-conta').addEventListener('cancel', (ev) => { if (estado.contaObrigatoria) ev.preventDefault(); });   // Esc não pula o primeiro acesso
    $('#form-conta').addEventListener('submit', enviarConta);
    $('#btn-pin').addEventListener('click', () => { const form = $('#form-pin'); form.reset(); erroForm(form, ''); $('#dlg-pin').showModal(); form.atual.focus(); });
    $('#form-pin').addEventListener('submit', (ev) => {
      ev.preventDefault(); const form = ev.target;
      enviar(form, () => rpc('alterar_meu_pin', { p_atual: form.atual.value, p_novo: form.novo.value }), async () => {
        $('#dlg-pin').close(); toast('PIN alterado com sucesso.');
      });
    });

    $('#btn-verificar').addEventListener('click', async () => {
      const out = $('#resultado-verificacao');
      try {
        const r = await rpc('verificar_auditoria');
        out.className = `verificacao ${r.ok ? 'ok' : 'falha'}`;
        out.innerHTML = r.ok ? `${window.ico('ok')} Trilha íntegra (${r.total} eventos verificados).` : `${window.ico('alerta')} ADULTERAÇÃO DETECTADA a partir do evento nº ${Number(r.primeira_falha_id)}.`;
      } catch (e) { toast(e.message, true); }
    });

    // inatividade + atualização automática
    ['pointerdown', 'keydown', 'scroll'].forEach((n) => document.addEventListener(n, () => { estado.ultimaAtividade = Date.now(); }, { passive: true }));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) checarInatividade(); });   // ao voltar de suspensão/aba parada
    setInterval(checarInatividade, 1000);
    $('#inat-continuar').addEventListener('click', () => { estado.ultimaAtividade = Date.now(); $('#dlg-inatividade').close(); });
    $('#inat-sair').addEventListener('click', () => { $('#dlg-inatividade').close(); sair(); });
    // Avisos imediatos: confere as pendências a cada 10 s; a lista recarrega a cada 30 s.
    let ciclo = 0;
    setInterval(() => {
      if (!estado.perfil) return;
      verificarAlertas(true);
      ciclo += 1;
      if (ciclo % 3 === 0 && estado.aba === 'protocolos' && !$('dialog[open]') && !document.hidden) recarregar();
    }, 10000);
  }

  // ------------------------------------------------------------------ inicialização
  async function iniciar() {
    $$('[data-unidade]').forEach((e) => { e.textContent = `Unidade/Instituição: ${CFG.UNIDADE}`; });
    if (!CONFIG_OK) { mostrar('config'); return; }
    guardarQr(); window.addEventListener('hashchange', () => { guardarQr(); if (estado.perfil && !estado.contaObrigatoria && $('#view-app') && !$('#view-app').hidden) abrirPendenteQr(); });
    montarAssinaturas();
    painelMod = window.criarPainel(Object.freeze({
      recarregarSessao: carregarSessaoConfig,
      $, $$, esc, data, hora, rpc, toast, erroForm, enviar, abrirDetalhe, imprimir, cabecalhoImpressao, rodapeImpressao,
      estado: () => estado, aplicarLogo, limparSetores: () => { estado.setores = null; },
      unidade: () => CFG.UNIDADE, tipoNome: (codigo) => tipoNome({ tipo: codigo }), recarregarTipos: carregarTipos,
      enderecoSistema: () => (CFG.URL_SISTEMA || `${location.origin}${location.pathname.replace(/[^/]*$/, '')}`),
    }));
    avisosMod = window.criarAvisos({ $, rpc, toast }); avisosMod.ligar();
    ligarEventos(); painelMod.ligar();
    carregarIdentidade();
    const s = lerSessao();
    if (s) {
      estado.sessao = s;
      try { await iniciarApp(false); return; } catch { salvarSessao(null); }
    }
    mostrar('login');
  }
  iniciar();
})();
