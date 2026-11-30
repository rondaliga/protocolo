/* Trilha de auditoria organizada + Painel de controle do gestor.
 * Carregado antes de app.js; app.js chama window.criarPainel(LP) com as funções que este módulo precisa.
 * Todo texto vindo do banco passa por esc() antes de virar HTML.
 */
(() => {
  'use strict';

  window.criarPainel = (LP) => {
    const { $, $$, esc, data, hora, rpc, toast, erroForm, enviar, recarregarSessao } = LP;

    // ================================================================== TRILHA DE AUDITORIA
    const CATEGORIAS = {
      acesso: 'Acesso', protocolo: 'Protocolo', tramitacao: 'Tramitação', correcao: 'Correção',
      prazo: 'Prazo e aviso', impressao: 'Impressão', seguranca: 'Segurança', administracao: 'Administração',
    };
    const ACOES = {
      LOGIN: 'Entrou no sistema', LOGOUT: 'Saiu do sistema', LOGOUT_INATIVIDADE: 'Sessão encerrada por inatividade',
      FALHA_PIN: 'PIN incorreto', USUARIO_BLOQUEADO: 'PIN bloqueado',
      PROTOCOLO_CRIADO: 'Protocolo registrado (1ª etapa)', RECEBIMENTO_ADM: 'Recebimento do ADM (2ª etapa)',
      RECEBIMENTO_SETOR: 'Recebimento do setor (3ª etapa)', DESCRICAO_CORRIGIDA: 'Descrição corrigida',
      PRAZO_AJUSTADO: 'Prazo ajustado', PROTOCOLO_REENCAMINHADO: 'Protocolo reencaminhado', PROTOCOLO_DEVOLVIDO: 'Protocolo devolvido ao ADM', ALERTA_SLA: 'Aviso: tempo máximo excedido', ALERTA_PRAZO_VENCIDO: 'Aviso: prazo vencido',
      ALERTA_PRAZO_PROXIMO: 'Aviso: prazo próximo', IMPRESSAO_FICHA: 'Ficha de tramitação impressa', IMPRESSAO_FOLHA: 'Folha de identificação impressa', IMPRESSAO_LIVRO: 'Livro impresso',
      IMPRESSAO_TRILHA: 'Trilha impressa ou exportada', PIN_ALTERADO: 'PIN alterado pelo próprio usuário',
      SENHA_ALTERADA: 'Senha alterada pelo próprio usuário', PIN_REDEFINIDO: 'PIN redefinido pelo gestor',
      PIN_DESBLOQUEADO: 'PIN desbloqueado', SENHA_REDEFINIDA: 'Senha redefinida pelo gestor', USUARIO_CRIADO: 'Usuário criado',
      USUARIO_ATUALIZADO: 'Usuário atualizado', USUARIO_ATIVADO: 'Usuário reativado', USUARIO_DESATIVADO: 'Usuário desativado',
      SETOR_SALVO: 'Setor salvo', PARAMETRO_ALTERADO: 'Regra alterada', FERIADO_SALVO: 'Feriado cadastrado',
      FERIADO_REMOVIDO: 'Feriado removido', PARAMETROS_ALTERADOS: 'Regras e prazos alterados', LOGO_ALTERADO: 'Logotipo do sistema alterado',
      BACKUP_EXPORTADO: 'Backup exportado', MFA_ATIVADO: 'Verificação em 2 etapas ativada', MFA_DESATIVADO: 'Verificação em 2 etapas desativada', MFA_REDEFINIDO: 'Verificação em 2 etapas redefinida', PROTOCOLO_EXCLUIDO: 'Protocolo excluído', TRILHA_EXCLUIDA: 'Registros da trilha excluídos', PERFIL_CADASTRADO: 'Perfil cadastrado (SQL)', PERFIL_DESATIVADO: 'Perfil desativado (SQL)',
      PERFIL_REATIVADO: 'Perfil reativado (SQL)', SEGREDO_INTEGRACAO_DEFINIDO: 'Segredo dos e-mails definido', EMAIL_TESTE: 'E-mail de teste enviado', USUARIO_EXCLUIDO: 'Usuário excluído', ACESSO_ENVIADO_POR_EMAIL: 'Dados de acesso enviados por e-mail', RELATORIO_GERADO: 'Relatório gerado',
      DELEGACAO_CRIADA: 'Delegação de recebimento criada', DELEGACAO_REVOGADA: 'Delegação de recebimento revogada',
    };

    // ---------- parâmetros: rótulos, formatos de hora e de duração (espelham as regras do banco)
    const ROTULO_PARAM = {
      prazo_judicial_dias: 'Prazo das demandas judiciais', prazo_correspondencia_dias: 'Prazo das correspondências',
      expediente_inicio: 'Início do expediente', expediente_fim: 'Fim do expediente', alerta_prazo_dias: 'Avisar com antecedência (dias)',
      foto_obrigatoria_judicial: 'Foto obrigatória nas demandas judiciais', gestor_ignora_segregacao: 'Gestor assina mais de uma etapa',
      url_sistema: 'Endereço do sistema', sessao_inatividade_min: 'Encerrar sessão por inatividade após', mfa_gestor_obrigatorio: 'Verificação em duas etapas obrigatória para o gestor',
    };
    const ehDur = (k) => /^sessao_inatividade_min$/.test(k);
    // "H:MM" (como o banco guarda) → minutos
    const minDeHM = (v) => { const m = /^(\d{1,3}):(\d{2})$/.exec(String(v)); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
    // minutos → "4h30", "2h", "45min"
    const fmtDur = (min) => { const h = Math.floor(min / 60), m = min % 60; return h && m ? `${h}h${String(m).padStart(2, '0')}` : h ? `${h}h` : `${m}min`; };
    // interpreta o que o usuário digitou: 4h30 · 4:30 · 90min · 1,5 (horas) · 2 horas · 1d (jornada)
    function lerDuracao(txt, jornada) {
      const v = String(txt || '').trim().toLowerCase().replace(',', '.'); let m;
      if ((m = /^(\d{1,3}):(\d{2})$/.exec(v))) return Number(m[2]) > 59 ? null : Number(m[1]) * 60 + Number(m[2]);
      if ((m = /^(\d{1,3}(?:\.\d{1,2})?)$/.exec(v))) return Math.round(parseFloat(m[1]) * 60);
      if ((m = /^(\d{1,3})\s*(?:h|hr|hrs|hora|horas)(?:\s*(\d{1,2})\s*(?:m|min|minutos?)?)?$/.exec(v))) return Number(m[2] || 0) > 59 ? null : Number(m[1]) * 60 + Number(m[2] || 0);
      if ((m = /^(\d{1,5})\s*(?:m|min|minuto|minutos)$/.exec(v))) return Number(m[1]);
      if ((m = /^(\d{1,2}(?:\.\d)?)\s*(?:d|dia|dias)$/.exec(v))) return Math.round(parseFloat(m[1]) * jornada);
      return null;
    }
    const valorParam = (chave, v) => {
      if (ehDur(chave)) { const m = minDeHM(v); return m == null ? String(v) : fmtDur(m); }
      if (['foto_obrigatoria_judicial', 'gestor_ignora_segregacao', 'mfa_gestor_obrigatorio'].includes(chave)) return v === 'true' ? 'sim' : 'não';
      return String(v);
    };
    const PAPEIS = { portaria: 'Portaria', adm: 'ADM', super_setor: 'Setor de destino', gestor: 'Gestor' };
    const ASSIN = { pin: 'PIN (sem assinatura visual)', pin_digitada: 'assinatura digitada', pin_canvas: 'assinatura desenhada', digitada: 'assinatura digitada', desenhada: 'assinatura desenhada' };
    const dia = (v) => (v ? data(`${String(v).slice(0, 10)}T12:00:00`) : 'sem prazo');
    const aspas = (v) => `“${v}”`;

    // texto legível (sem HTML) a partir do JSON gravado
    function resumo(acao, d = {}) {
      const L = [];
      const add = (x) => { if (x) L.push(x); };
      switch (acao) {
        case 'PROTOCOLO_CRIADO':
          add(`${LP.tipoNome ? LP.tipoNome(d.tipo) : d.tipo}${d.urgente ? ' URGENTE' : ''}`);
          add(`Descrição: ${aspas(d.descricao || '')}`);
          add(`Prazo: ${dia(d.prazo)}`); add(d.foto ? 'Com foto' : 'Sem foto'); add(ASSIN[d.assinatura]);
          break;
        case 'RECEBIMENTO_ADM': add(`Destino: ${d.setor || '—'}`); add(ASSIN[d.assinatura]); if (d.como_gestor) add('Feito pelo gestor'); break;
        case 'RECEBIMENTO_SETOR': add(`Setor: ${d.setor || '—'}`); add(ASSIN[d.assinatura]); if (d.como_gestor) add('Feito pelo gestor'); break;
        case 'DESCRICAO_CORRIGIDA': add(`de ${aspas(d.anterior)} para ${aspas(d.nova)}`); add(`Justificativa: ${d.justificativa}`); break;
        case 'PRAZO_AJUSTADO': add(`de ${dia(d.anterior)} para ${dia(d.novo)}`); add(`Justificativa: ${d.justificativa}`); break;
        case 'ALERTA_SLA': add(`Etapa ${d.etapa === 2 ? 'do ADM' : 'do setor'} sem recebimento no tempo máximo`);
          add(d.nivel === 2 ? '2º aviso ao responsável' : d.nivel === 3 ? 'Escalado ao gestor' : d.nivel === 1 ? '1º aviso ao responsável' : ''); break;
        case 'PROTOCOLO_REENCAMINHADO': add(`Protocolo ${d.numero}`); add(`${d.de ? `de ${d.de} ` : ''}para ${d.para}`); add(`Justificativa: ${d.justificativa}`); break;
        case 'PROTOCOLO_DEVOLVIDO': add(`Protocolo ${d.numero}`); add(`Devolvido pelo setor ${d.de || '—'}`); add(`Justificativa: ${d.justificativa}`); break;
        case 'ALERTA_PRAZO_PROXIMO': add(`${d.dias === 1 ? 'Falta 1 dia' : `Faltam ${d.dias} dias`} para o prazo`); break;
        case 'ALERTA_PRAZO_VENCIDO': add('Prazo vencido sem conclusão'); break;
        case 'IMPRESSAO_FICHA': add(d.numero ? `Protocolo ${d.numero}` : ''); break;
        case 'IMPRESSAO_LIVRO': case 'IMPRESSAO_TRILHA': {
          let f = String(d.filtros || ''); const m = acao === 'IMPRESSAO_TRILHA' && f.match(/^(impressão|CSV|Excel)\s·\s(.*)$/);
          if (m) { add(`Formato: ${m[1]}`); f = m[2]; }
          add(!f || /^(sem filtros|nenhum)$/i.test(f) ? 'Sem filtros' : `Filtros: ${f}`); break; }
        case 'USUARIO_BLOQUEADO': add('5 PINs incorretos seguidos: bloqueio de 5 minutos'); break;
        case 'USUARIO_CRIADO': add(`${d.nome} (${d.email})`); add(`Perfil: ${PAPEIS[d.papel] || d.papel}${d.setor ? ` — ${d.setor}` : ''}`); add(d.conta_nova === false ? 'Conta já existia no Auth' : ''); break;
        case 'USUARIO_ATUALIZADO':
          add(`${d.nome_anterior || ''}${d.nome_anterior !== d.nome ? ` → ${d.nome}` : ''} (${d.email || ''})`);
          add(`Perfil: ${PAPEIS[d.papel_anterior] || d.papel_anterior} → ${PAPEIS[d.papel] || d.papel}${d.setor ? ` — ${d.setor}` : ''}`); break;
        case 'USUARIO_ATIVADO': case 'USUARIO_DESATIVADO': case 'USUARIO_EXCLUIDO': case 'SENHA_REDEFINIDA': case 'PIN_REDEFINIDO': case 'PIN_DESBLOQUEADO':
          add(`${d.nome || ''} (${d.email || ''})`); break;
        case 'SETOR_SALVO': add(`${d.setor} — ${d.ativo ? 'ativo' : 'inativo'}${d.novo ? ' (novo)' : ''}`); break;
        case 'PARAMETRO_ALTERADO': add(`${ROTULO_PARAM[d.chave] || d.chave}: ${d.anterior != null ? `${valorParam(d.chave, d.anterior)} → ` : ''}${valorParam(d.chave, d.valor)}`); break;
        case 'PARAMETROS_ALTERADOS':
          Object.entries(d.alteracoes || {}).forEach(([k, v]) => add(`${(ROTULO_PARAM[k] || k)}: ${v.anterior != null ? `${valorParam(k, v.anterior)} → ` : ''}${valorParam(k, v.valor)}`)); break;
        case 'LOGO_ALTERADO': add(d.acao || ''); break;
        case 'MFA_REDEFINIDO': add(`${d.nome || d.email || ''}${d.fatores != null ? ` (${d.fatores} cadastro${d.fatores === 1 ? '' : 's'} removido${d.fatores === 1 ? '' : 's'})` : ''}`); break;
        case 'BACKUP_EXPORTADO': add(`${d.protocolos ?? 0} protocolos, ${d.eventos ?? 0} eventos`); break;
        case 'PROTOCOLO_EXCLUIDO':
          add(`Protocolo ${d.numero || ''}`); add(`${LP.tipoNome ? LP.tipoNome(d.tipo) : d.tipo}, ${pl(d.etapas_registradas ?? 0, 'etapa', 'etapas')}${d.fotos ? ', com foto' : ''}`);
          if (d.trilha_removida) add(`${pl(d.trilha_removida, 'evento removido', 'eventos removidos')} da trilha`); add(`Justificativa: ${d.justificativa}`); break;
        case 'TRILHA_EXCLUIDA':
          add(`${pl(d.removidos, 'evento removido', 'eventos removidos')} (${d.modo === 'tudo' ? 'toda a trilha' : `período de ${dia(d.de)} a ${dia(d.ate)}`})`); add(`Justificativa: ${d.justificativa}`); break;
        case 'FERIADO_SALVO': case 'FERIADO_REMOVIDO': add(`${dia(d.data)} — ${d.descricao}`); break;
        case 'PERFIL_CADASTRADO': add(`${d.email} (${PAPEIS[d.papel] || d.papel}${d.setor ? ` — ${d.setor}` : ''})`); break;
        case 'PERFIL_DESATIVADO': case 'PERFIL_REATIVADO': add(d.email); break;
        case 'CONTA_MARCADA_TESTE': add(`${d.nome || ''} (${d.email || ''}) passou a ser conta de teste`); break;
        case 'CONTA_DESMARCADA_TESTE': add(`${d.nome || ''} (${d.email || ''}) deixou de ser conta de teste`); break;
        case 'RELATORIO_GERADO': add(`Período: ${dia(d.inicio)} a ${dia(d.fim)}`); add(d.incluiu_teste ? 'Incluindo registros de teste' : ''); break;
        case 'EMAIL_TESTE': add(`Enviado para ${d.destino || ''}`); break;
        case 'ACESSO_ENVIADO_POR_EMAIL': add(`Para ${d.usuario || ''} (${d.email || ''})`); break;
        case 'MFA_ATIVADO': case 'MFA_DESATIVADO': case 'SEGREDO_INTEGRACAO_DEFINIDO':
        case 'LOGIN': case 'LOGOUT': case 'LOGOUT_INATIVIDADE': case 'FALHA_PIN': case 'USUARIO_BLOQUEADO':
          break;
        default:
          Object.entries(d || {}).forEach(([k, v]) => add(`${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`));
      }
      return L.filter(Boolean).map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join(' · ');
    }

    // número do protocolo; se ele foi excluído, o número vem do registro da exclusão ou aparece "(excluído)"
    const textoProt = (x, vazio = '—') => {
      const n = x.numero || (x.detalhes && x.detalhes.numero);
      if (x.numero) return x.numero;
      return n ? `${n} (excluído)` : (x.protocolo_id ? '(excluído)' : vazio);
    };
    const aud = { pagina: 1, por: 50, total: 0, seq: 0 };
    const filtrosAud = () => {
      const f = $('#form-aud'), v = (n) => (f[n].value || '').trim() || null;
      return { p_q: v('q'), p_categoria: v('categoria'), p_usuario: v('usuario'), p_data_ini: v('data_ini'), p_data_fim: v('data_fim') };
    };
    const descFiltrosAud = () => {
      const f = filtrosAud();
      return [f.p_q && `busca “${f.p_q}”`, f.p_categoria && `tipo: ${CATEGORIAS[f.p_categoria]}`, f.p_usuario && `usuário: ${f.p_usuario}`,
        f.p_data_ini && `de ${dia(f.p_data_ini)}`, f.p_data_fim && `até ${dia(f.p_data_fim)}`].filter(Boolean).join('; ');
    };

    async function carregarAuditoria() {
      const seq = ++aud.seq;
      try {
        const r = await rpc('listar_auditoria', { ...filtrosAud(), p_limite: aud.por, p_offset: (aud.pagina - 1) * aud.por });
        if (seq !== aud.seq) return;
        aud.total = r.total;
        $('#tbody-audit').innerHTML = r.itens.map((x) => `<tr>
          <td class="nw">${data(x.ocorrido_em)}<br><small>${hora(x.ocorrido_em, true)}</small></td>
          <td><span class="cat cat-${esc(x.categoria)}">${esc(CATEGORIAS[x.categoria] || x.categoria)}</span></td>
          <td>${esc(x.usuario_nome || 'Sistema')}</td>
          <td><strong>${esc(ACOES[x.acao] || x.acao)}</strong></td>
          <td>${x.numero ? `<button type="button" class="link" data-prot="${esc(x.protocolo_id)}">${esc(x.numero)}</button>` : esc(textoProt(x)) }</td>
          <td class="detalhes">${esc(resumo(x.acao, x.detalhes))}</td></tr>`).join('')
          || '<tr><td colspan="6" class="vazio">Nenhum evento encontrado com estes filtros.</td></tr>';
        const paginas = Math.max(1, Math.ceil(r.total / aud.por));
        $('#aud-contagem').textContent = pl(r.total, 'evento', 'eventos');
        $('#aud-pg').textContent = `Página ${aud.pagina} de ${paginas}`;
        $('#aud-ant').disabled = aud.pagina <= 1; $('#aud-prox').disabled = aud.pagina >= paginas;
      } catch (e) { toast(e.message, true); }
    }
    function abrirAuditoria() {
      $('#resultado-verificacao').textContent = ''; $('#resultado-verificacao').className = 'verificacao'; carregarAuditoria();
      verificarSelo();
    }
    // selo de integridade: confere a cadeia de hashes ao abrir a trilha (o botão continua disponível para refazer)
    async function verificarSelo() {
      const out = $('#resultado-verificacao');
      try {
        const r = await rpc('verificar_auditoria');
        if (out.textContent && !out.dataset.selo) return;            // o gestor já pediu a verificação manual
        out.dataset.selo = '1'; out.className = `verificacao ${r.ok ? 'ok' : 'falha'}`;
        out.innerHTML = r.ok ? `${window.ico('ok')} Trilha íntegra (${r.total} eventos verificados).` : `${window.ico('alerta')} ADULTERAÇÃO DETECTADA a partir do evento nº ${Number(r.primeira_falha_id)}.`;
      } catch { /* a verificação manual mostra o erro */ }
    }

    async function todosEventos(max) {
      const out = []; const f = filtrosAud();
      for (let off = 0; off < max; off += 1000) {
        const r = await rpc('listar_auditoria', { ...f, p_limite: Math.min(1000, max - off), p_offset: off });
        out.push(...r.itens); if (out.length >= r.total) break;
      }
      return out;
    }
    const celulaCsv = (v) => {                       // aspas + proteção contra "injeção de fórmula" em planilhas
      let t = String(v ?? '').replace(/\r?\n/g, ' ');
      if (/^[=+\-@\t]/.test(t)) t = `'${t}`;
      return `"${t.replace(/"/g, '""')}"`;
    };
    async function exportarCsv() {
      const btn = $('#aud-csv'); btn.disabled = true;
      try {
        const itens = await todosEventos(5000);
        await rpc('registrar_exportacao', { p_tipo: 'TRILHA', p_filtros: `CSV · ${descFiltrosAud() || 'sem filtros'}` });
        const linhas = [['Data', 'Hora', 'Tipo', 'Usuário', 'Ação', 'Protocolo', 'Detalhes'].map(celulaCsv).join(';')]
          .concat(itens.map((x) => [data(x.ocorrido_em), hora(x.ocorrido_em, true), CATEGORIAS[x.categoria] || x.categoria, x.usuario_nome || 'Sistema',
            ACOES[x.acao] || x.acao, textoProt(x, ''), resumo(x.acao, x.detalhes)].map(celulaCsv).join(';')));
        const blob = new Blob([`﻿${linhas.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
        a.download = `trilha-auditoria-${new Date().toISOString().slice(0, 10)}.csv`; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        toast(`${pl(itens.length, 'evento exportado', 'eventos exportados')}${aud.total > itens.length ? ` de ${aud.total} (limite de 5000)` : ''}.`);
      } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
    }
    const partesLocais = (iso) => {                  // data/hora local da unidade, como números (para a planilha)
      const f = new Intl.DateTimeFormat('en-CA', { timeZone: (window.APP_CONFIG && window.APP_CONFIG.TIMEZONE) || 'America/Fortaleza', hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const o = {}; f.formatToParts(new Date(iso)).forEach((q) => { o[q.type] = Number(q.value); });
      return { y: o.year, m: o.month, d: o.day, h: o.hour, mi: o.minute, s: o.second };
    };
    async function exportarXlsx() {
      const btn = $('#aud-xlsx'); btn.disabled = true;
      try {
        if (typeof window.criarXlsx !== 'function') throw new Error('Não foi possível gerar a planilha. Atualize a página e tente novamente.');
        const itens = await todosEventos(5000);
        await rpc('registrar_exportacao', { p_tipo: 'TRILHA', p_filtros: `Excel · ${descFiltrosAud() || 'sem filtros'}` });
        const bytes = window.criarXlsx({
          nome: 'Trilha de auditoria',
          colunas: [{ titulo: 'Data', largura: 12, tipo: 'data' }, { titulo: 'Hora', largura: 10, tipo: 'hora' }, { titulo: 'Tipo', largura: 18 },
            { titulo: 'Usuário', largura: 26 }, { titulo: 'Ação', largura: 32 }, { titulo: 'Protocolo', largura: 16 }, { titulo: 'Detalhes', largura: 90, tipo: 'texto-longo' }],
          linhas: itens.map((x) => { const t = partesLocais(x.ocorrido_em); return [t, t, CATEGORIAS[x.categoria] || x.categoria, x.usuario_nome || 'Sistema',
            ACOES[x.acao] || x.acao, textoProt(x, ''), resumo(x.acao, x.detalhes)]; }),
        });
        const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
        a.download = `trilha-auditoria-${new Date().toISOString().slice(0, 10)}.xlsx`; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        toast(`${pl(itens.length, 'evento exportado', 'eventos exportados')}${aud.total > itens.length ? ` de ${aud.total} (limite de 5000)` : ''}.`);
      } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
    }
    async function imprimirTrilha() {
      const btn = $('#aud-imprimir'); btn.disabled = true;
      try {
        const itens = await todosEventos(500);
        const desc = descFiltrosAud();
        await rpc('registrar_exportacao', { p_tipo: 'TRILHA', p_filtros: `impressão · ${desc || 'sem filtros'}` });
        const agora = new Date().toISOString();
        const linhas = itens.map((x) => `<tr><td>${data(x.ocorrido_em)}<br>${hora(x.ocorrido_em, true)}</td><td>${esc(CATEGORIAS[x.categoria] || x.categoria)}</td>
          <td>${esc(x.usuario_nome || 'Sistema')}</td><td><b>${esc(ACOES[x.acao] || x.acao)}</b></td><td>${esc(textoProt(x))}</td>
          <td class="d">${esc(resumo(x.acao, x.detalhes))}</td></tr>`).join('');
        LP.imprimir('livro', `${LP.cabecalhoImpressao('TRILHA DE AUDITORIA')}
          <p class="p-meta">Filtros: ${esc(desc || 'nenhum')} · Eventos: ${aud.total}${aud.total > itens.length ? ` (impressos os ${itens.length} mais recentes)` : ''}
            · Emitido por ${esc(LP.estado().perfil.nome)} em ${data(agora)} ${hora(agora)}</p>
          <table class="p-tab"><colgroup>${[0, 1, 2, 3, 4, 5].map((i) => `<col class="t${i}">`).join('')}</colgroup>
            <thead><tr><th>Data e hora</th><th>Tipo</th><th>Usuário</th><th>Ação</th><th>Protocolo</th><th>O que aconteceu</th></tr></thead>
            <tbody>${linhas || '<tr><td colspan="6">Nenhum evento.</td></tr>'}</tbody></table>${LP.rodapeImpressao()}`);
      } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
    }

    // ================================================================== PAINEL DE CONTROLE
    const painel = { sub: 'usuarios', usuarios: [], setores: [], delegacoes: [] };
    const SUBS = ['usuarios', 'relatorios', 'sistema', 'cadastros', 'backup'];

    // lembra a sub-aba do Painel (Usuários/Relatórios/Sistema/…) só nesta aba do navegador, pelo mesmo
    // motivo da aba principal: atualizar a página não deve jogar o gestor de volta para "Usuários".
    const chaveSub = () => `protocolo.painel.sub.${(LP.estado().sessao && LP.estado().sessao.uid) || ''}`;
    const salvarSub = (n) => { try { sessionStorage.setItem(chaveSub(), n); } catch { /* sem armazenamento */ } };
    const lerSubSalva = () => { try { const v = sessionStorage.getItem(chaveSub()); return SUBS.includes(v) ? v : null; } catch { return null; } };
    function abrirPainel() { trocarSub(lerSubSalva() || painel.sub); }
    function trocarSub(n) {
      painel.sub = n;
      salvarSub(n);
      $$('.subaba').forEach((b) => b.classList.toggle('ativa', b.dataset.sub === n));
      SUBS.forEach((s) => { $(`#sub-${s}`).hidden = s !== n; });
      if (n === 'usuarios') { carregarUsuarios(); carregarDelegacoes(); }
      else if (n === 'relatorios') iniciarRelatorio();
      else if (n === 'sistema') { carregarParametros(); carregarSistema(); }
      else if (n === 'cadastros') { carregarTipos(); carregarSetores(); carregarFeriados(); }
      else carregarBackup();
    }
    const falha = (e) => toast(e.message, true);
    const pl = (n, um, varios) => `${n} ${Number(n) === 1 ? um : varios}`;

    // ---------- geração de credenciais provisórias (aleatórias, no navegador)
    const sorteio = (n) => { const b = new Uint32Array(1); crypto.getRandomValues(b); return b[0] % n; };
    function gerarSenha() {
      const L = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ', N = '23456789', S = L + N, out = [L[sorteio(L.length)], N[sorteio(N.length)]];
      while (out.length < 12) out.push(S[sorteio(S.length)]);
      for (let i = out.length - 1; i > 0; i -= 1) { const j = sorteio(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
      return out.join('');
    }
    function gerarPin() {
      for (;;) {
        const p = Array.from({ length: 6 }, () => sorteio(10)).join('');
        if (!/^(\d)\1+$/.test(p) && !/012345|123456|234567|345678|456789|987654/.test(p)) return p;
      }
    }

    // ---------- usuários
    const usuarioPorId = (id) => painel.usuarios.find((u) => u.user_id === id);
    async function carregarUsuarios() {
      try {
        painel.usuarios = await rpc('painel_listar_usuarios');
        try { painel.mfa = new Set(await rpc('painel_mfa_usuarios')); } catch { painel.mfa = new Set(); }     // 07 ainda não aplicado: sem selo
        if (painel.podeVerTeste === undefined) {
          try { painel.podeVerTeste = !!(await rpc('resumo_livro')).pode_ver_teste; } catch { painel.podeVerTeste = false; }
        }
        renderUsuarios();
      } catch (e) { falha(e); }
    }
    function situacao(u) {
      const b = [u.ativo ? '<span class="sit ok">Ativo</span>' : '<span class="sit off">Inativo</span>'];
      if (u.pin_bloqueado) b.push('<span class="sit alerta">PIN bloqueado</span>');
      if (u.deve_trocar_senha || u.deve_trocar_pin) b.push('<span class="sit atencao">Primeiro acesso pendente</span>');
      if (u.sem_pin) b.push('<span class="sit alerta">Sem PIN</span>');
      return b.join(' ');
    }
    function renderUsuarios() {
      const q = $('#usr-busca').value.trim().toLowerCase(), papel = $('#usr-filtro-papel').value, at = $('#usr-filtro-ativo').value;
      const l = painel.usuarios.filter((u) => (!q || `${u.nome} ${u.email}`.toLowerCase().includes(q)) && (!papel || u.papel === papel)
        && (at === '' || (at === 'ativos' ? u.ativo : !u.ativo)));
      const eu = LP.estado().sessao.uid;
      $('#usr-contagem').textContent = pl(l.length, 'usuário', 'usuários');
      $('#tbody-usr').innerHTML = l.map((u) => `<tr class="${u.ativo ? '' : 'inativo'}">
        <td><strong>${esc(u.nome)}</strong>${u.user_id === eu ? ' <span class="tag">você</span>' : ''}${painel.mfa && painel.mfa.has(u.user_id) ? ' <span class="tag" title="Verificação em duas etapas ativa">2 etapas</span>' : ''}${u.conta_teste ? ' <span class="tag teste" title="Os protocolos registrados por esta conta ficam fora do Livro e dos relatórios de produção">conta de teste</span>' : ''}<small class="et-sub">${esc(u.email || '')}</small></td>
        <td>${esc(PAPEIS[u.papel] || u.papel)}${u.setor_nome ? `<small class="et-sub">${esc(u.setor_nome)}</small>` : ''}</td>
        <td>${situacao(u)}</td>
        <td class="nw" data-rot="Último acesso">${u.ultimo_acesso ? `${data(u.ultimo_acesso)} ${hora(u.ultimo_acesso)}` : 'nunca entrou'}</td>
        <td class="acoes" data-uid="${esc(u.user_id)}">
          <button type="button" class="btn mini sec" data-uacao="editar" data-ico="editar">Editar</button>
          ${u.user_id === eu ? '' : `<button type="button" class="btn mini sec" data-uacao="senha" data-ico="chave">Nova senha</button>
          <button type="button" class="btn mini sec" data-uacao="pin" data-ico="pin">Novo PIN</button>`}
          ${u.pin_bloqueado ? '<button type="button" class="btn mini sec" data-uacao="desbloquear" data-ico="cadeado">Desbloquear PIN</button>' : ''}
          ${u.user_id !== eu && painel.mfa && painel.mfa.has(u.user_id) ? '<button type="button" class="btn mini sec" data-uacao="mfa" data-ico="escudo">Redefinir 2 etapas</button>' : ''}
          ${painel.podeVerTeste && u.user_id !== eu ? `<button type="button" class="btn mini sec" data-uacao="teste" aria-pressed="${u.conta_teste ? 'true' : 'false'}" title="${u.conta_teste ? 'Remover marcação de conta de teste' : 'Marcar como conta de teste (uso técnico interno)'}">Teste</button>` : ''}
          ${u.user_id === eu ? '' : `<button type="button" class="btn mini ${u.ativo ? 'perigo' : 'sec'}" data-uacao="ativo">${u.ativo ? 'Desativar' : 'Reativar'}</button>`}
          ${u.user_id !== eu && !u.ativo ? '<button type="button" class="btn mini perigo" data-uacao="excluir" data-ico="lixeira">Excluir</button>' : ''}
        </td></tr>`).join('') || '<tr><td colspan="5" class="vazio">Nenhum usuário encontrado.</td></tr>';
    }
    async function setoresAtivos() {
      if (!painel.setores.length) painel.setores = await rpc('painel_listar_setores');
      return painel.setores.filter((s) => s.ativo);
    }
    async function abrirUsuario(u) {
      const f = $('#form-usuario'); f.reset(); erroForm(f, '');
      f.dataset.uid = u ? u.user_id : '';
      $('#usr-titulo').textContent = u ? `Editar usuário — ${u.nome}` : 'Novo usuário';
      f.email.value = u ? u.email || '' : ''; f.email.disabled = !!u; f.nome.value = u ? u.nome : '';
      f.papel.value = u ? u.papel : 'portaria';
      $('#bloco-credenciais').hidden = !!u; f.senha.value = u ? '' : gerarSenha(); f.pin_novo.value = u ? '' : gerarPin();
      try {
        painel.setores = await rpc('painel_listar_setores');
        f.setor.innerHTML = painel.setores.filter((s) => s.ativo || (u && s.id === u.setor_id))
          .map((s) => `<option value="${esc(s.id)}">${esc(s.nome)}</option>`).join('');
        if (u && u.setor_id) f.setor.value = String(u.setor_id);
      } catch (e) { falha(e); return; }
      ajustarSetor(); $('#dlg-usuario').showModal(); (u ? f.nome : f.email).focus();
    }
    const ajustarSetor = () => { const f = $('#form-usuario'); $('#lbl-usr-setor').hidden = f.papel.value !== 'super_setor'; };

    // "MARIA JOSE DE PAIVA" / "maria josé" -> "Maria Jose de Paiva" / "Maria José" (mesma regra do banco)
    const PARTICULAS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'di', 'du']);
    function nomePadrao(t) {
      return String(t || '').trim().replace(/\s+/g, ' ').split(' ').map((p, i) => {
        const m = p.toLocaleLowerCase('pt-BR');
        if (i > 0 && PARTICULAS.has(m)) return m;
        return m.replace(/(^|[^\p{L}\p{N}])(\p{L})/gu, (_, a, l) => a + l.toLocaleUpperCase('pt-BR'));
      }).join(' ');
    }
    function mostrarCredenciais(linhas, nome, titulo, copiarTudo) {
      // copiarTudo (criação do acesso): lista simples + um único botão "Copiar tudo" (rótulo: valor, sem recuos).
      // nos demais casos (nova senha/PIN): um botão Copiar por dado, que copia exatamente o valor.
      $('#cred-titulo').textContent = titulo || 'Dados de acesso';
      $('#cred-quem').textContent = nome || '';
      const dl = $('#cred-dados'); dl.classList.toggle('cred-lista', !!copiarTudo);
      dl.innerHTML = linhas.map(([k, v, copiavel]) => {
        const val = String(v).trim();
        const bt = copiarTudo || copiavel === false ? '' : `<button type="button" class="btn mini sec cred-cp" data-ico="copiar" data-copia="${esc(val)}" aria-label="Copiar: ${esc(k)}">Copiar</button>`;
        return `<div class="cred-item"><div class="cred-info"><span class="cred-rot">${esc(k)}</span><span class="cred-val${copiavel === false ? ' cred-texto' : ''}">${esc(val)}</span></div>${bt}</div>`;
      }).join('');
      const tudo = $('#cred-copiar-tudo'); tudo.hidden = !copiarTudo;
      tudo.dataset.copia = copiarTudo ? linhas.map(([k, v]) => `${k}: ${String(v).trim()}`).join('\n') : '';
      $('#dlg-credencial').showModal();
    }
    async function copiarTexto(texto) {
      try { await navigator.clipboard.writeText(texto); return true; } catch { /* alternativa abaixo */ }
      try { const t = document.createElement('textarea'); t.value = texto; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
        document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); return ok; } catch { return false; }
    }

    function abrirReset(u, tipo) {
      const f = $('#form-reset'); f.reset(); erroForm(f, ''); f.dataset.uid = u.user_id; f.dataset.tipo = tipo;
      $('#reset-titulo').textContent = tipo === 'senha' ? `Nova senha provisória — ${u.nome}` : `Novo PIN provisório — ${u.nome}`;
      $('#reset-info').textContent = tipo === 'senha'
        ? 'As sessões abertas deste usuário serão encerradas e ele será obrigado a trocar a senha no próximo acesso.'
        : 'O usuário será obrigado a trocar o PIN no próximo acesso. O PIN bloqueado (se houver) é liberado.';
      $('#reset-rotulo').textContent = tipo === 'senha' ? 'Senha provisória' : 'PIN provisório (4 a 6 dígitos)';
      f.valor.value = tipo === 'senha' ? gerarSenha() : gerarPin(); f.valor.maxLength = tipo === 'senha' ? 72 : 6;
      $('#dlg-reset').showModal(); f.pin.focus();
    }
    function abrirResetMfa(u) {
      const f = $('#form-ativo'); f.reset(); erroForm(f, ''); f.dataset.uid = u.user_id; f.dataset.modo = 'mfa';
      $('#ativo-titulo').textContent = `Redefinir a verificação em duas etapas de ${u.nome}?`;
      $('#ativo-info').textContent = 'Use quando a pessoa perdeu ou trocou o celular. O cadastro atual é apagado, as sessões abertas são encerradas e ela entra só com a senha para cadastrar de novo (obrigatório se a exigência estiver ligada).';
      $('#dlg-ativo').showModal(); f.pin.focus();
    }
    function abrirExcluir(u) {
      const f = $('#form-ativo'); f.reset(); erroForm(f, ''); f.dataset.uid = u.user_id; f.dataset.modo = 'excluir';
      $('#ativo-titulo').textContent = `Excluir o usuário ${u.nome}?`;
      $('#ativo-info').textContent = 'A exclusão é definitiva: o cadastro e o login são apagados e o e-mail pode ser usado de novo. Só é possível para quem nunca participou de um protocolo; se houver histórico, o sistema recusa e o usuário permanece desativado. A exclusão fica registrada na auditoria.';
      $('#dlg-ativo').showModal(); f.pin.focus();
    }
    function abrirAtivo(u) {
      const f = $('#form-ativo'); f.reset(); erroForm(f, ''); f.dataset.uid = u.user_id; f.dataset.modo = ''; f.dataset.ativar = u.ativo ? '0' : '1';
      $('#ativo-titulo').textContent = u.ativo ? `Desativar ${u.nome}?` : `Reativar ${u.nome}?`;
      $('#ativo-info').textContent = u.ativo
        ? 'O usuário perde o acesso imediatamente (sessões encerradas). Todo o histórico é mantido; nada é apagado.'
        : 'O usuário volta a poder entrar com a senha e o PIN atuais.';
      $('#dlg-ativo').showModal(); f.pin.focus();
    }
    // conta técnica de teste: os protocolos que ela registrar ficam marcados "ambiente = teste" e somem do
    // Livro/relatórios de todo mundo (nada é apagado; nenhum ato some da trilha de auditoria para ninguém)
    function abrirContaTeste(u) {
      const f = $('#form-ativo'); f.reset(); erroForm(f, ''); f.dataset.uid = u.user_id; f.dataset.modo = 'conta_teste'; f.dataset.teste = u.conta_teste ? '0' : '1';
      $('#ativo-titulo').textContent = u.conta_teste ? `Desmarcar ${u.nome} como conta de teste?` : `Marcar ${u.nome} como conta de teste?`;
      $('#ativo-info').textContent = u.conta_teste
        ? 'Os próximos protocolos que esse usuário registrar voltam a valer como produção normalmente.'
        : 'Os protocolos registrados por esse usuário passam a ficar marcados como teste: somem do Livro e dos relatórios de todos os outros perfis, mas continuam aparecendo, identificados, na trilha de auditoria.';
      $('#dlg-ativo').showModal(); f.pin.focus();
    }

    // ---------- setores
    // ---------- tipos de documento (migração 21)
    async function carregarTipos() {
      try { painel.tipos = await rpc('painel_listar_tipos'); renderTipos(); }
      catch (e) { $('#tbody-tipos').innerHTML = '<tr><td colspan="7" class="vazio">Atualize o banco (migração 21) para cadastrar tipos.</td></tr>'; }
    }
    function renderTipos() {
      const sim = (v) => (v ? '<span class="sit ok">Sim</span>' : '<span class="dica">Não</span>');
      $('#tbody-tipos').innerHTML = (painel.tipos || []).map((t) => `<tr class="${t.ativo ? '' : 'inativo'}">
        <td data-rot="Tipo"><strong>${esc(t.nome)}</strong></td>
        <td data-rot="Prazo padrão">${t.prazo_dias ? `${t.prazo_dias} ${t.prazo_dias === 1 ? 'dia útil' : 'dias úteis'}` : 'Sem prazo'}</td>
        <td data-rot="Urgente">${sim(t.urgente)}</td><td data-rot="Foto obrigatória">${sim(t.foto_obrigatoria)}</td>
        <td data-rot="Protocolos" class="num">${esc(t.protocolos)}</td>
        <td>${t.ativo ? '<span class="sit ok">Ativo</span>' : '<span class="sit off">Inativo</span>'}</td>
        <td class="acoes"><button type="button" class="btn mini sec" data-tcod="${esc(t.codigo)}" data-ico="editar">Editar</button></td></tr>`).join('')
        || '<tr><td colspan="7" class="vazio">Nenhum tipo cadastrado.</td></tr>';
    }
    function abrirTipo(t) {
      const f = $('#form-tipo'); f.reset(); erroForm(f, ''); f.dataset.codigo = t ? t.codigo : '';
      $('#tipo-titulo').textContent = t ? `Editar tipo: ${t.nome}` : 'Novo tipo de documento';
      f.nome.value = t ? t.nome : ''; f.prazo.value = t ? t.prazo_dias : 0; f.ordem.value = t ? t.ordem : 100;
      f.urgente.checked = !!(t && t.urgente); f.foto.checked = !!(t && t.foto_obrigatoria); f.ativo.checked = t ? t.ativo : true;
      $('#dlg-tipo').showModal(); f.nome.focus();
    }
    async function carregarSetores() {
      try { painel.setores = await rpc('painel_listar_setores'); renderSetores(); } catch (e) { falha(e); }
    }
    function renderSetores() {
      $('#tbody-set').innerHTML = painel.setores.map((s) => `<tr class="${s.ativo ? '' : 'inativo'}"><td><strong>${esc(s.nome)}</strong></td><td>${esc(s.usuarios)}</td>
        <td>${s.ativo ? '<span class="sit ok">Ativo</span>' : '<span class="sit off">Inativo</span>'}</td>
        <td class="acoes"><button type="button" class="btn mini sec" data-sid="${esc(s.id)}" data-ico="editar">Editar</button></td></tr>`).join('')
        || '<tr><td colspan="4" class="vazio">Nenhum setor cadastrado.</td></tr>';
    }
    function abrirSetor(s) {
      const f = $('#form-setor'); f.reset(); erroForm(f, ''); f.dataset.id = s ? s.id : '';
      $('#setor-titulo').textContent = s ? 'Editar setor' : 'Novo setor'; f.nome.value = s ? s.nome : ''; f.ativo.checked = s ? s.ativo : true;
      $('#dlg-setor').showModal(); f.nome.focus();
    }

    // ---------- delegações de recebimento (visão do gestor: enxerga e pode revogar todas)
    async function carregarDelegacoes() {
      try { painel.delegacoes = await rpc('painel_listar_delegacoes'); renderDelegacoes(); } catch (e) { falha(e); }
    }
    function renderDelegacoes() {
      $('#tbody-deleg').innerHTML = painel.delegacoes.map((d) => `<tr class="${d.vigente ? '' : 'inativo'}">
        <td data-rot="Função / setor"><strong>${esc(d.setor_nome)}</strong></td><td data-rot="Delegado por">${esc(d.delegante_nome)}</td>
        <td data-rot="Para">${esc(d.delegado_nome)}</td>
        <td data-rot="Período">${data(`${d.inicio}T12:00:00`)} – ${data(`${d.fim}T12:00:00`)}</td>
        <td>${d.vigente ? '<span class="sit ok">Em vigor</span>' : d.ativa ? '<span class="sit">Agendada</span>' : '<span class="sit off">Encerrada</span>'}</td>
        <td class="acoes">${d.ativa && d.pode_revogar ? `<button type="button" class="btn mini sec" data-did="${esc(d.id)}" data-ico="fechar">Revogar</button>` : ''}</td></tr>`).join('')
        || '<tr><td colspan="6" class="vazio">Nenhuma delegação registrada.</td></tr>';
    }
    function abrirRevogarDelegacao(d) {
      const f = $('#form-ativo'); f.reset(); erroForm(f, ''); f.dataset.did = String(d.id); f.dataset.modo = 'revogar_delegacao';
      $('#ativo-titulo').textContent = `Revogar a delegação de ${d.setor_nome} para ${d.delegado_nome}?`;
      $('#ativo-info').textContent = `Delegada por ${d.delegante_nome}, de ${data(`${d.inicio}T12:00:00`)} a ${data(`${d.fim}T12:00:00`)}. A pessoa delegada perde o acesso imediatamente.`;
      $('#dlg-ativo').showModal(); f.pin.focus();
    }

    // ---------- parâmetros (um único formulário, um único botão Salvar)
    const prm = { valores: {}, jornada: 540 };
    const campoDur = (chave, max = 14400) => `<div class="dur"><input type="text" name="${chave}" data-dur data-max="${max}" maxlength="14" inputmode="text" autocomplete="off" aria-describedby="p-${chave}">
      <small id="p-${chave}" class="dur-previa"></small></div>`;
    function montarParametros() {
      $('#param-corpo').innerHTML = `
        <div class="param-grade">
          <section class="cartao-cfg"><h3 data-ico="relogio">Expediente</h3>
            <p class="dica">As horas úteis contam somente neste horário, de segunda a sexta, exceto feriados.</p>
            <div class="param-linhas two">
              <label>Início <input type="time" name="expediente_inicio" required></label>
              <label>Fim <input type="time" name="expediente_fim" required></label>
            </div><p class="param-aviso" id="p-exped" hidden></p></section>
          <section class="cartao-cfg"><h3 data-ico="cronometro">Prazos</h3>
            <p class="dica">O prazo padrão, a urgência e a foto obrigatória de cada tipo de documento ficam em
              <strong>Cadastros → Tipos de documento</strong>.</p>
            <div class="param-linhas">
              <label>Avisar com antecedência de <span class="un-in"><input type="number" name="alerta_prazo_dias" min="0" max="365" step="1" required><i>dias</i></span></label>
            </div></section>
          <section class="cartao-cfg"><h3 data-ico="cadeado">Segurança da sessão</h3>
            <p class="dica">Sem usar o sistema por este tempo, o usuário é desconectado. Aceita 6h, 6:00, 90min ou 1,5 (horas); de 5 min a 24 h.</p>
            <div class="param-linhas"><label>Encerrar após ${campoDur('sessao_inatividade_min', 1440)}</label></div></section>
          <section class="cartao-cfg larga"><h3 data-ico="escudo">Regras gerais</h3>
            <div class="param-linhas">
              <label class="chk neutro"><input type="checkbox" name="gestor_ignora_segregacao"> <span class="chk-txt">Permitir que o gestor assine mais de uma etapa do mesmo protocolo</span></label>
              <label class="chk neutro"><input type="checkbox" name="mfa_gestor_obrigatorio"> <span class="chk-txt">Exigir verificação em duas etapas (aplicativo autenticador) de todo gestor
                <small class="dica">Ao ligar, cada gestor será obrigado a cadastrar o aplicativo no próximo acesso. Sem o código, o servidor recusa o acesso.</small></span></label>
              <label>Endereço do sistema (usado nos e-mails) <input type="url" name="url_sistema" maxlength="200" placeholder="https://…"></label>
            </div></section>
        </div>`;
    }
    const valoresForm = () => {
      const f = $('#form-param'), o = {};
      Object.keys(ROTULO_PARAM).forEach((k) => {
        const el = f.elements[k]; if (!el) return;
        o[k] = el.type === 'checkbox' ? String(el.checked) : String(el.value).trim();
      });
      return o;
    };
    function preencherParametros(lista) {
      const f = $('#form-param'); prm.valores = {};
      lista.forEach((p) => { prm.valores[p.chave] = p.valor; });
      prm.jornada = Math.max(1, (hmEmMin(prm.valores.expediente_fim) - hmEmMin(prm.valores.expediente_inicio)) || 540);
      lista.forEach((p) => {
        const el = f.elements[p.chave]; if (!el) return;
        if (el.type === 'checkbox') el.checked = p.valor === 'true';
        else if (ehDur(p.chave)) { const m = minDeHM(p.valor); el.value = m == null ? p.valor : fmtDur(m); }
        else el.value = p.valor;
      });
      atualizarParametros();
    }
    const hmEmMin = (v) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN; };
    function atualizarParametros() {
      const f = $('#form-param'); let invalido = false;
      const jornada = Math.max(1, (hmEmMin(f.elements.expediente_fim.value) - hmEmMin(f.elements.expediente_inicio.value)) || prm.jornada);
      $$('[data-dur]', f).forEach((el) => {
        const m = lerDuracao(el.value, jornada), prev = $(`#p-${el.name}`);
        const max = Number(el.dataset.max || 14400), ok = m != null && m >= 5 && m <= max && !(el.name === 'sessao_inatividade_min' && /d/.test(el.value.toLowerCase())); el.classList.toggle('invalido', !ok);
        if (!ok) { invalido = true; prev.textContent = el.value.trim() ? `Formato inválido (de 5 min a ${max >= 1440 ? '24 h' : '240 h'})` : 'Informe o tempo'; prev.className = 'dur-previa ruim'; }
        else { prev.textContent = `= ${fmtDur(m)} · ${m} min${m >= jornada && el.name !== 'sessao_inatividade_min' ? ` · ${(m / jornada).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ${m / jornada === 1 ? 'dia útil' : 'dias úteis'}` : ''}`; prev.className = 'dur-previa'; }
      });
      const i = hmEmMin(f.elements.expediente_inicio.value), fim = hmEmMin(f.elements.expediente_fim.value), av = $('#p-exped');
      const exped = !(i < fim); av.hidden = !exped; av.textContent = exped ? 'O fim do expediente deve ser depois do início.' : ''; if (exped) invalido = true;
      const mudou = Object.entries(valoresForm()).some(([k, v]) => paramMudou(k, v));
      $('#param-salvar').disabled = !mudou || invalido; $('#param-descartar').disabled = !mudou;
      $('#param-estado').textContent = invalido ? 'Corrija os campos destacados para salvar.' : mudou ? 'Há alterações não salvas.' : 'Nenhuma alteração pendente.';
      $('#param-estado').classList.toggle('pendente', mudou && !invalido);
    }
    const paramMudou = (k, atual) => {
      const orig = prm.valores[k]; if (orig === undefined) return false;
      if (ehDur(k)) { const j = lerDuracao(atual, prm.jornada); return j !== minDeHM(orig); }
      return atual !== String(orig);
    };
    async function carregarParametros() {
      try {
        if (!$('#form-param').elements.expediente_inicio) montarParametros();
        preencherParametros(await rpc('painel_listar_parametros'));
        $('#param-erro').hidden = true;
      } catch (e) { falha(e); }
    }

    // ---------- feriados
    async function carregarFeriados() {
      try {
        const l = await rpc('painel_listar_feriados');
        $('#tbody-fer').innerHTML = l.map((x) => `<tr><td>${dia(x.data)}</td><td>${esc(x.descricao)}</td>
          <td class="acoes"><button type="button" class="btn mini sec" data-fdata="${esc(x.data)}" data-ico="lixeira">Remover</button></td></tr>`).join('')
          || '<tr><td colspan="3" class="vazio">Nenhum feriado cadastrado.</td></tr>';
      } catch (e) { falha(e); }
    }

    // ---------- logo do sistema
    const logoEst = { novo: null };
    function mostrarLogoPrevia(src) {
      const im = $('#logo-previa'), ok = !!src;
      im.hidden = !ok; if (ok) im.src = src; else im.removeAttribute('src');
      $('#logo-padrao').hidden = ok;
    }
    // reduz a imagem escolhida (máx. 480×200) e a regrava como PNG/WebP/JPEG dentro do limite do banco
    async function prepararLogo(arq) {
      if (!/^image\/(png|jpeg|webp)$/.test(arq.type)) throw new Error('Use uma imagem PNG, JPEG ou WebP.');
      if (arq.size > 10 * 1024 * 1024) throw new Error('Imagem muito grande (máximo de 10 MB).');
      const bmp = await createImageBitmap(arq);
      const k = Math.min(1, 480 / bmp.width, 200 / bmp.height);
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
      const x = c.getContext('2d'); x.drawImage(bmp, 0, 0, c.width, c.height);
      const cabe = (u) => u && u.length <= 380000 && /^data:image\/(png|jpeg|webp);base64,/.test(u);
      let u = c.toDataURL('image/png'); if (cabe(u)) return u;
      for (const q of [0.92, 0.8, 0.65]) { u = c.toDataURL('image/webp', q); if (cabe(u) && u.startsWith('data:image/webp')) return u; }
      const b = document.createElement('canvas'); b.width = c.width; b.height = c.height;       // JPEG não tem transparência: fundo branco
      const y = b.getContext('2d'); y.fillStyle = '#fff'; y.fillRect(0, 0, b.width, b.height); y.drawImage(c, 0, 0);
      for (const q of [0.9, 0.75, 0.6]) { u = b.toDataURL('image/jpeg', q); if (cabe(u)) return u; }
      throw new Error('Não foi possível reduzir a imagem o bastante. Escolha uma imagem mais simples.');
    }

    // ---------- sistema
    function carregarBackup() {
      rpc('versao_schema').then((v) => { $('#versao-schema').textContent = `Versão do banco de dados: ${v} de 16${v < 16 ? ' — rode o arquivo supabase/instalacao_completa.sql.' : ' (atualizado).'}`; }).catch(() => {});
    }
    async function carregarSistema() {
      try {
        logoEst.novo = null; $('#logo-salvar').disabled = true; $('#logo-pin').value = ''; mostrarLogoPrevia(LP.estado().logoSrc);
        carregarEspaco();
        const r = await rpc('painel_resumo');
        const k = (rot, v, sub, ico, cls = '') => `<div class="kpi estatico${cls ? ` ${cls}` : ''}"><span class="kpi-ico" data-ico="${ico}"></span><span class="kpi-rot">${esc(rot)}</span><strong>${esc(v)}</strong><small>${esc(sub) || '&nbsp;'}</small></div>`;
        const grupo = (tit, ico, miolo) => `<div class="kpis-grupo"><h4 class="kpis-grupo-tit" data-ico="${ico}">${esc(tit)}</h4><div class="kpis">${miolo}</div></div>`;
        $('#sistema-kpis').innerHTML =
          grupo('Pessoas e segurança', 'pessoas',
            k('Usuários ativos', r.usuarios_ativos, pl(r.usuarios_inativos, 'inativo', 'inativos'), 'pessoas')
            + k('PIN bloqueado', r.pin_bloqueado, 'aguardam desbloqueio', 'cadeado', r.pin_bloqueado > 0 ? 'k-venc' : 'k-ok')
            + k('Sem e-mail no perfil', r.sem_email, 'não recebem avisos', 'email', r.sem_email > 0 ? 'k-adm' : 'k-ok'))
          + grupo('Envio de avisos por e-mail', 'email',
            k('Envio imediato (Brevo)', r.brevo_configurado ? 'Ativo' : 'Inativo', r.brevo_configurado ? 'avisos saem na hora' : 'veja o guia do Brevo', 'raio', r.brevo_configurado ? 'k-ok' : 'k-adm')
            + k('E-mails na fila', r.email_pendente, 'aguardando envio', 'nuvem', r.email_pendente > 5 ? 'k-adm' : '')
            + k('E-mails com erro', r.email_erro, r.ultimo_erro_email || 'nenhum erro', 'alerta', r.email_erro > 0 ? 'k-venc' : 'k-ok')
            + k('E-mails enviados', r.email_enviado, 'total entregue', 'verificar', 'k-setor'));
        const visao = $('#sistema-visao');
        const criticos = [], atencoes = [];
        if (r.pin_bloqueado > 0) criticos.push(pl(r.pin_bloqueado, 'PIN bloqueado', 'PINs bloqueados'));
        if (r.email_erro > 0) criticos.push(pl(r.email_erro, 'e-mail com erro de envio', 'e-mails com erro de envio'));
        if (r.sem_email > 0) atencoes.push(pl(r.sem_email, 'usuário sem e-mail cadastrado', 'usuários sem e-mail cadastrado'));
        if (!r.brevo_configurado) atencoes.push('envio imediato de e-mail (Brevo) inativo');
        if (!r.push_configurado) atencoes.push('avisos no celular ainda não ativados');
        let estado = 'ok', vIco = 'ok', titulo = 'Tudo operando normalmente', detalhe = 'Nenhuma pendência encontrada nos usuários e nos avisos.';
        if (criticos.length) { estado = 'critico'; vIco = 'alerta'; titulo = 'Atenção necessária'; detalhe = criticos.concat(atencoes).join(' · '); }
        else if (atencoes.length) { estado = 'atencao'; vIco = 'info'; titulo = 'Em ordem, com pontos de melhoria'; detalhe = atencoes.join(' · '); }
        visao.hidden = false; visao.className = `sis-visao ${estado}`;
        visao.innerHTML = `<span class="sis-visao-ico" data-ico="${vIco}"></span><span class="sis-visao-txt"><strong>${esc(titulo)}</strong><span>${esc(detalhe)}</span></span>`;
        $('#push-estado').textContent = r.push_configurado
          ? `Envio ativo. ${pl(r.push_aparelhos, 'aparelho ativado', 'aparelhos ativados')}. Cada usuário ativa em Minha conta > Avisos neste aparelho.`
          : 'Ainda não ativado. É opcional: sem ele, os avisos chegam pelo sino e por e-mail.';
        $('#sistema-aviso').textContent = r.brevo_configurado
          ? 'Envio imediato pelo Brevo ativo: o ADM e os setores recebem o e-mail no instante do registro ou do encaminhamento. Use o botão abaixo para conferir.'
          : r.integracao_configurada
            ? 'Sem envio imediato: os e-mails saem pela rotina do GitHub Actions (a cada ~15 min). Para enviar na hora, configure o Brevo (GUIA_BREVO.md).'
            : 'E-mail ainda não configurado: os avisos ficam só no sistema (sino). Siga o GUIA_BREVO.md para ativar o envio imediato.';
      } catch (e) { falha(e); }
    }


    // ================================================================== RELATÓRIOS GERENCIAIS
    const rel = { dados: null };
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const horasTxt = (h) => {
      if (h === null || h === undefined) return '—';
      const m = Math.round(Number(h) * 60);
      if (m < 60) return `${m} min`;
      if (m < 1440) return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
      const d = Math.floor(m / 1440), hh = Math.round((m % 1440) / 60);
      return `${d} d${hh ? ` ${hh} h` : ''}`;
    };
    const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
    function periodoRapido(tipo) {
      const f = $('#form-rel'), hoje = new Date();
      const ini = new Date(hoje);
      if (tipo === 'ano') ini.setMonth(0, 1); else ini.setDate(ini.getDate() - (Number(tipo) - 1));
      f.inicio.value = iso(ini); f.fim.value = iso(hoje);
    }
    function iniciarRelatorio() {
      const f = $('#form-rel');
      if (!f.inicio.value) { periodoRapido('30'); gerarRelatorio(); }
    }
    function graficoDias(dias) {
      const max = Math.max(1, ...dias.map((d) => Math.max(d.registrados, d.concluidos))), N = dias.length, L = 12, A = 100, bw = (L - 3) / 2;
      const barras = dias.map((d, i) => {
        const x0 = i * L + 1, hr = Math.round((d.registrados / max) * A), hc = Math.round((d.concluidos / max) * A), dd = esc(data(`${d.dia}T12:00:00`));
        const rr = d.registrados ? `<rect class="g-barra" x="${x0}" y="${A - hr}" width="${bw}" height="${hr}"><title>${dd}: ${d.registrados} registrado(s)</title></rect>` : '';
        const rc = d.concluidos ? `<rect class="g-barra2" x="${x0 + bw + 1}" y="${A - hc}" width="${bw}" height="${hc}"><title>${dd}: ${d.concluidos} concluído(s)</title></rect>` : '';
        return rr + rc;
      }).join('');
      return `<svg class="grafico" viewBox="0 0 ${N * L} ${A}" preserveAspectRatio="none" role="img" aria-label="Protocolos registrados e concluídos por dia"><line class="g-eixo" x1="0" y1="${A}" x2="${N * L}" y2="${A}"/>${barras}</svg>
        <div class="grafico-legenda"><span class="leg-item"><i class="leg-cor g-barra"></i>Registrados</span><span class="leg-item"><i class="leg-cor g-barra2"></i>Concluídos</span></div>
        <div class="grafico-eixo"><span>${esc(data(`${dias[0].dia}T12:00:00`))}</span><span>pico: ${max} por dia</span><span>${esc(data(`${dias[N - 1].dia}T12:00:00`))}</span></div>`;
    }
    function renderRelatorio(r) {
      const T = r.totais, tp = r.tempo_horas, k = (rot, v, sub = '') => `<div class="kpi estatico"><span class="kpi-rot">${esc(rot)}</span><strong>${esc(v)}</strong><small>${esc(sub) || '&nbsp;'}</small></div>`;
      const conc = T.concluidos, noPrazo = T.concluidos_no_prazo;
      const maxSetor = Math.max(1, ...r.por_setor.map((s) => s.total));
      $('#rel-saida').innerHTML = `
        <p class="dica">Período: <strong>${esc(data(r.periodo.inicio + 'T12:00:00'))}</strong> a <strong>${esc(data(r.periodo.fim + 'T12:00:00'))}</strong> · tempos em horas corridas.</p>
        <div class="kpis-rel">
          ${k('Registrados', T.registrados, r.por_tipo ? r.por_tipo.filter((t) => t.registrados).slice(0, 2).map((t) => `${t.registrados} ${t.nome.toLowerCase()}`).join(' · ')
            : `${pl(T.judiciais, 'judicial', 'judiciais')} · ${pl(T.correspondencias, 'correspondência', 'correspondências')}`)}
          ${k('Concluídos', conc, pct(conc, T.registrados) + ' do período')}
          ${k('Em andamento', T.em_andamento, `${T.aguardando_adm} no ADM · ${T.aguardando_setor} no setor`)}
          ${k('Prazo vencido', T.vencidos, 'ainda sem conclusão')}
          ${k('Concluídos no prazo', pct(noPrazo, conc), `${noPrazo} de ${conc}`)}
          ${k('Urgentes', T.urgentes, `${pl(r.movimentacoes.reencaminhados, 'reencaminhado', 'reencaminhados')} · ${pl(r.movimentacoes.devolvidos, 'devolvido', 'devolvidos')}`)}
        </div>
        <h3>Tempo entre as etapas</h3>
        <div class="kpis-rel">
          ${k('Portaria → ADM', horasTxt(tp.portaria_adm.media), `média · máx. ${horasTxt(tp.portaria_adm.maximo)} · ${tp.portaria_adm.n} protocolos`)}
          ${k('ADM → setor', horasTxt(tp.adm_setor.media), `média · máx. ${horasTxt(tp.adm_setor.maximo)} · ${tp.adm_setor.n} protocolos`)}
          ${k('Registro → conclusão', horasTxt(tp.total.media), `média · máx. ${horasTxt(tp.total.maximo)} · ${tp.total.n} protocolos`)}
        </div>
        <h3>Registros por dia</h3>
        ${graficoDias(r.por_dia)}
        ${r.por_tipo ? `<h3>Por tipo de documento</h3>
        <div class="tabela-rolagem"><table class="tab-rel"><thead><tr><th>Tipo</th><th class="num">Registrados</th><th class="num">Concluídos</th><th class="num">Em andamento</th></tr></thead><tbody>
          ${r.por_tipo.filter((t) => t.registrados).map((t) => `<tr><td>${esc(t.nome)}</td><td class="num">${t.registrados}</td><td class="num">${t.concluidos}</td><td class="num">${t.em_andamento}</td></tr>`).join('')
            || '<tr><td colspan="4">Nenhum protocolo registrado neste período.</td></tr>'}
        </tbody></table></div>` : ''}
        <h3>Por setor de destino</h3>
        <div class="tabela-rolagem"><table class="tab-rel"><thead><tr><th>Setor</th><th>Volume</th><th class="num">Total</th><th class="num">Concluídos</th><th class="num">Aguardando</th><th class="num">Vencidos</th><th class="num">ADM → setor (média)</th></tr></thead><tbody>
          ${r.por_setor.length ? r.por_setor.map((s) => `<tr><td>${esc(s.setor)}</td><td><svg class="g-h" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="g-barra" x="0" y="0" width="${Math.max(2, Math.round((s.total / maxSetor) * 100))}" height="8"/></svg></td>
            <td class="num">${s.total}</td><td class="num">${s.concluidos}</td><td class="num">${s.aguardando}</td><td class="num ${s.vencidos ? 'alerta' : ''}">${s.vencidos}</td><td class="num">${horasTxt(s.horas_medias)}</td></tr>`).join('')
            : '<tr><td colspan="7">Nenhum protocolo encaminhado a setores neste período.</td></tr>'}
        </tbody></table></div>
        <h3>Produtividade por usuário</h3>
        <div class="tabela-rolagem"><table class="tab-rel"><thead><tr><th>Usuário</th><th>Perfil / setor</th><th class="num">Etapas</th><th class="num">1ª (registro)</th><th class="num">2ª (ADM)</th><th class="num">3ª (setor)</th><th class="num">Tempo médio de resposta</th></tr></thead><tbody>
          ${r.por_usuario.length ? r.por_usuario.map((u) => `<tr><td>${esc(u.usuario)}</td><td>${esc(PAPEIS[u.papel] || u.papel)}${u.setor_nome ? ` · ${esc(u.setor_nome)}` : ''}</td>
            <td class="num">${u.etapas}</td><td class="num">${u.etapa1}</td><td class="num">${u.etapa2}</td><td class="num">${u.etapa3}</td><td class="num">${horasTxt(u.tempo_medio_horas)}</td></tr>`).join('')
            : '<tr><td colspan="7">Nenhuma atuação registrada neste período.</td></tr>'}
        </tbody></table></div>
        <h3>Maiores atrasos (até 10)</h3>
        <div class="tabela-rolagem"><table class="tab-rel"><thead><tr><th>Protocolo</th><th>Está com</th><th>Tipo</th><th class="num">Dias de atraso</th></tr></thead><tbody>
          ${r.atrasados.length ? r.atrasados.map((a) => `<tr><td><button type="button" class="link" data-prot-rel="${esc(a.numero)}">${esc(a.numero)}</button>${a.urgente ? ' <span class="tag">urgente</span>' : ''}</td><td>${esc(a.setor)}</td><td>${esc(LP.tipoNome ? LP.tipoNome(a.tipo) : a.tipo)}</td><td class="num alerta">${a.dias_atraso}</td></tr>`).join('')
            : '<tr><td colspan="4">Nenhum protocolo com prazo vencido.</td></tr>'}
        </tbody></table></div>`;
      $('#rel-acoes').hidden = false;
    }
    async function gerarRelatorio() {
      const f = $('#form-rel'), er = $('#rel-erro'); er.hidden = true;
      const btn = f.querySelector('[type=submit]'); btn.disabled = true;
      try {
        const r = await rpc('painel_relatorio', { p_inicio: f.inicio.value || null, p_fim: f.fim.value || null });
        try { r.por_tipo = await rpc('painel_relatorio_tipos', { p_inicio: r.periodo.inicio, p_fim: r.periodo.fim }); } catch { r.por_tipo = null; }
        rel.dados = r; renderRelatorio(r);
      } catch (e) { er.textContent = e.message; er.hidden = false; } finally { btn.disabled = false; }
    }
    function linhasPlanilha(r) {
      const T = r.totais, tp = r.tempo_horas, L = [];
      const add = (sec, item, valor, det = '') => L.push([sec, item, valor, det]);
      [['Registrados', T.registrados], ['Concluídos', T.concluidos], ['Em andamento', T.em_andamento], ['Aguardando o ADM', T.aguardando_adm], ['Aguardando o setor', T.aguardando_setor],
        ['Prazo vencido (sem conclusão)', T.vencidos], ['Concluídos no prazo', T.concluidos_no_prazo], ['Concluídos fora do prazo', T.concluidos_fora_do_prazo], ['Urgentes', T.urgentes],
        ['Judiciais', T.judiciais], ['Correspondências', T.correspondencias], ['Reencaminhamentos', r.movimentacoes.reencaminhados], ['Devoluções', r.movimentacoes.devolvidos]].forEach(([i, v]) => add('Totais', i, v));
      [['Portaria → ADM', tp.portaria_adm], ['ADM → setor', tp.adm_setor], ['Registro → conclusão', tp.total]].forEach(([i, o]) => add('Tempo médio (horas)', i, o.media, `máximo ${o.maximo === null ? '—' : o.maximo} h · ${o.n} protocolos`));
      (r.por_tipo || []).filter((t) => t.registrados).forEach((t) => add('Por tipo de documento', t.nome, t.registrados, `concluídos ${t.concluidos} · em andamento ${t.em_andamento}`));
      r.por_setor.forEach((s) => add('Por setor', s.setor, s.total, `concluídos ${s.concluidos} · aguardando ${s.aguardando} · vencidos ${s.vencidos} · ADM→setor ${s.horas_medias === null ? '—' : s.horas_medias + ' h'}`));
      r.atrasados.forEach((a) => add('Maiores atrasos', a.numero, a.dias_atraso, `${a.setor} · ${(LP.tipoNome ? LP.tipoNome(a.tipo) : a.tipo).toLowerCase()}${a.urgente ? ' · urgente' : ''}`));
      r.por_dia.forEach((d) => add('Registros por dia', data(d.dia + 'T12:00:00'), d.registrados, `concluídos ${d.concluidos}`));
      r.por_usuario.forEach((u) => add('Produtividade por usuário', u.usuario, u.etapas,
        `1ª ${u.etapa1} · 2ª ${u.etapa2} · 3ª ${u.etapa3} · tempo médio ${u.tempo_medio_horas === null ? '—' : `${u.tempo_medio_horas} h`}${u.setor_nome ? ` · ${u.setor_nome}` : ''}`));
      return L;
    }
    async function exportarRelatorioXlsx() {
      if (!rel.dados) return;
      try {
        const r = rel.dados;
        const bytes = window.criarXlsx({ nome: 'Relatório gerencial',
          colunas: [{ titulo: 'Seção', largura: 24 }, { titulo: 'Item', largura: 36 }, { titulo: 'Valor', largura: 14, tipo: 'numero' }, { titulo: 'Detalhe', largura: 70, tipo: 'texto-longo' }],
          linhas: linhasPlanilha(r) });
        const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
        a.download = `relatorio-${r.periodo.inicio}-a-${r.periodo.fim}.xlsx`; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        toast('Relatório exportado.');
      } catch (e) { toast(e.message, true); }
    }
    function imprimirRelatorio() {
      if (!rel.dados) return;
      const r = rel.dados, agora = new Date().toISOString();
      LP.imprimir('livro', `${LP.cabecalhoImpressao('RELATÓRIO GERENCIAL')}
        <p class="p-meta">Período: ${esc(data(r.periodo.inicio + 'T12:00:00'))} a ${esc(data(r.periodo.fim + 'T12:00:00'))} · Emitido por ${esc(LP.estado().perfil.nome)} em ${data(agora)} ${hora(agora)}</p>
        ${$('#rel-saida').innerHTML.replace(/<p class="dica">.*?<\/p>/s, '').replace(/<button[^>]*>([^<]*)<\/button>/g, '$1')}${LP.rodapeImpressao()}`);
    }

    // ================================================================== USO DO ESPAÇO GRATUITO (migração 22)
    const mb = (b) => (b >= 1073741824 ? `${(b / 1073741824).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} GB`
      : `${(b / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: b < 10485760 ? 1 : 0 })} MB`);
    async function carregarEspaco() {
      const box = $('#espaco-saida'); if (!box) return;
      try {
        const u = await rpc('painel_uso_espaco');
        const barra = (rot, usado, limite, pct, extra) => { const p = Number(pct) || 0, cls = p >= 95 ? 'ruim' : p >= 80 ? 'atencao' : 'bom';
          return `<div class="espaco-item"><div class="espaco-cab"><strong>${esc(rot)}</strong><span>${esc(mb(usado))} de ${esc(mb(limite))} · ${esc(String(p).replace('.', ','))}%</span></div>
            <svg class="espaco-barra" viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label="${esc(rot)}: ${p}% usado"><rect class="espaco-fundo" x="0" y="0" width="100" height="8"/><rect class="espaco-uso ${cls}" x="0" y="0" width="${Math.min(100, Math.max(1, p))}" height="8"/></svg>
            ${extra ? `<small class="dica">${extra}</small>` : ''}</div>`; };
        const meses = u.meses_restantes == null ? '' : u.meses_restantes > 120 ? ' · no ritmo atual, sobra espaço por mais de 10 anos'
          : ` · no ritmo atual, dura cerca de ${pl(u.meses_restantes, 'mês', 'meses')}`;
        box.innerHTML = barra('Banco de dados', u.banco_bytes, u.banco_limite, u.banco_pct, 'Protocolos, etapas, assinaturas e trilha.')
          + barra('Fotos e arquivos', u.arquivos_bytes, u.arquivos_limite, u.arquivos_pct,
            `${pl(u.fotos_qtd, 'foto', 'fotos')} de envelopes${u.fotos_30_dias_bytes ? ` · ${esc(mb(u.fotos_30_dias_bytes))} nos últimos 30 dias` : ''}${meses}.`);
      } catch (e) { box.innerHTML = '<p class="dica">Atualize o banco (migração 22) para ver o uso do espaço.</p>'; }
    }

    // ================================================================== VERIFICAR INSTALAÇÃO E CHAVES DE AVISO
    async function verificarInstalacao() {
      const btn = $('#btn-diag'), ul = $('#diag-saida'); btn.disabled = true; ul.innerHTML = '<li>Verificando…</li>';
      try {
        const r = await rpc('painel_diagnostico');
        const ic = { ok: 'ok', aviso: 'alerta', erro: 'fechar' };
        let grupo = '';
        ul.innerHTML = `<li class="diag-resumo ${r.ok ? 'diag-ok' : 'diag-erro'}">${r.ok ? 'Instalação em ordem' : pl(r.erros, 'problema precisa de correção', 'problemas precisam de correção')}${r.avisos ? ` · ${pl(r.avisos, 'aviso', 'avisos')}` : ''}</li>`
          + r.itens.map((i) => { const cab = i.grupo !== grupo ? `<li class="diag-grupo">${esc(i.grupo)}</li>` : ''; grupo = i.grupo;
            return `${cab}<li class="diag-${esc(i.nivel)}"><span class="diag-ico" data-ico="${ic[i.nivel] || 'info'}"></span><div><strong>${esc(i.item)}</strong><small>${esc(i.detalhe)}</small></div></li>`; }).join('');
      } catch (e) { ul.innerHTML = ''; falha(e); } finally { btn.disabled = false; }
    }
    const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    async function gerarChavesPush() {
      try {
        const par = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
        const jwk = await crypto.subtle.exportKey('jwk', par.privateKey);
        const raw = await crypto.subtle.exportKey('raw', par.publicKey);
        $('#push-pub').value = b64url(raw); $('#push-priv').value = jwk.d;
        const s = new Uint8Array(24); crypto.getRandomValues(s); $('#push-seg').value = b64url(s);
        $('#push-chaves').hidden = false; $('#push-priv').select();
        toast('Chaves geradas. Copie e guarde: a privada não será mostrada de novo.');
      } catch { toast('Este navegador não consegue gerar as chaves. Use o Chrome ou o Edge atualizado.', true); }
    }

    // ================================================================== EVENTOS
    function ligar() {
      // trilha
      const f = $('#form-aud'); let t;
      const aplicar = () => { aud.pagina = 1; carregarAuditoria(); };
      f.addEventListener('submit', (ev) => ev.preventDefault());
      ['q', 'usuario'].forEach((n) => f[n].addEventListener('input', () => { clearTimeout(t); t = setTimeout(aplicar, 350); }));
      ['categoria', 'data_ini', 'data_fim'].forEach((n) => f[n].addEventListener('change', aplicar));
      $('#aud-limpar').addEventListener('click', () => { f.reset(); aplicar(); });
      $('#aud-ant').addEventListener('click', () => { aud.pagina -= 1; carregarAuditoria(); });
      $('#aud-prox').addEventListener('click', () => { aud.pagina += 1; carregarAuditoria(); });
      $('#aud-csv').addEventListener('click', exportarCsv);
      $('#aud-xlsx').addEventListener('click', exportarXlsx);
      $('#aud-imprimir').addEventListener('click', imprimirTrilha);
      $('#tbody-audit').addEventListener('click', (ev) => { const b = ev.target.closest('[data-prot]'); if (b) LP.abrirDetalhe(b.dataset.prot); });

      // relatórios, verificação e chaves de aviso
      $('#form-rel').addEventListener('submit', (ev) => { ev.preventDefault(); gerarRelatorio(); });
      $$('[data-rel]').forEach((b) => b.addEventListener('click', () => { periodoRapido(b.dataset.rel); gerarRelatorio(); }));
      $('#rel-xlsx').addEventListener('click', exportarRelatorioXlsx);
      $('#rel-imprimir').addEventListener('click', imprimirRelatorio);
      $('#rel-saida').addEventListener('click', async (ev) => { const b = ev.target.closest('[data-prot-rel]'); if (!b) return;
        try { const r = await rpc('listar_livro', { p_q: b.dataset.protRel, p_limite: 1, p_offset: 0 }); const id = r.itens && r.itens[0] && r.itens[0].id; if (id) LP.abrirDetalhe(id); } catch (e) { falha(e); } });
      $('#btn-diag').addEventListener('click', verificarInstalacao);
      $('#btn-chaves-push').addEventListener('click', gerarChavesPush);

      // dados, backup e retenção
      $('#btn-email-teste').addEventListener('click', async () => {
        const btn = $('#btn-email-teste'), msg = $('#email-teste-msg'); btn.disabled = true; msg.textContent = 'Enviando…';
        try {
          const r = await rpc('painel_email_teste');
          msg.textContent = r.imediato ? `E-mail enviado para ${r.destino}. Confira a caixa de entrada (e o spam).` : `E-mail de teste na fila para ${r.destino}: sem o Brevo ativo, ele sai na próxima rodada do GitHub Actions.`;
          toast('E-mail de teste solicitado.'); carregarSistema();
        } catch (e) { msg.textContent = ''; toast(e.message, true); } finally { btn.disabled = false; }
      });
      $('#btn-backup').addEventListener('click', async () => {
        const btn = $('#btn-backup'); btn.disabled = true;
        try {
          const b = await rpc('exportar_backup');
          const blob = new Blob([JSON.stringify(b, null, 1)], { type: 'application/json' });
          const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
          a.download = `backup-protocolo-${new Date().toISOString().slice(0, 10)}.json`; document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 4000);
          toast(`Backup gerado: ${pl(b.protocolos.length, 'protocolo', 'protocolos')} e ${pl(b.auditoria.length, 'evento', 'eventos')} da trilha.`);
        } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
      });
      $('#btn-retencao').addEventListener('click', async () => {
        const out = $('#ret-resultado');
        try {
          const r = await rpc('retencao_resumo', { p_meses: Number($('#ret-meses').value) });
          out.className = `verificacao ${r.protocolos ? 'falha' : 'ok'}`;
          out.textContent = r.protocolos
            ? `${pl(r.protocolos, 'protocolo concluído passou', 'protocolos concluídos passaram')} de ${pl(r.meses, 'mês', 'meses')} de guarda (mais antigo: ${data(r.mais_antigo)}), com ${pl(r.fotos, 'foto', 'fotos')}.`
            : `Nenhum protocolo concluído com mais de ${pl(r.meses, 'mês', 'meses')}.`;
        } catch (e) { out.className = 'verificacao falha'; out.textContent = e.message; }
      });

      // painel
      $('#sis-indice').addEventListener('click', (ev) => { const b = ev.target.closest('[data-ir]'); if (!b) return;
        const s = $(`#${b.dataset.ir}`); s.scrollIntoView({ behavior: 'smooth', block: 'start' }); s.querySelector('h2').focus({ preventScroll: true }); });
      $('#subabas').addEventListener('click', (ev) => { const b = ev.target.closest('.subaba'); if (b) trocarSub(b.dataset.sub); });
      ['#usr-busca', '#usr-filtro-papel', '#usr-filtro-ativo'].forEach((s) => $(s).addEventListener('input', renderUsuarios));
      $('#usr-novo').addEventListener('click', () => abrirUsuario(null));
      $('#tbody-usr').addEventListener('click', async (ev) => {
        const b = ev.target.closest('[data-uacao]'); if (!b) return;
        const u = usuarioPorId(b.closest('[data-uid]').dataset.uid); if (!u) return;
        if (b.dataset.uacao === 'editar') abrirUsuario(u);
        else if (b.dataset.uacao === 'senha') abrirReset(u, 'senha');
        else if (b.dataset.uacao === 'pin') abrirReset(u, 'pin');
        else if (b.dataset.uacao === 'ativo') abrirAtivo(u);
        else if (b.dataset.uacao === 'mfa') abrirResetMfa(u);
        else if (b.dataset.uacao === 'excluir') abrirExcluir(u);
        else if (b.dataset.uacao === 'teste') abrirContaTeste(u);
        else if (b.dataset.uacao === 'desbloquear') {
          try { await rpc('painel_desbloquear_pin', { p_user_id: u.user_id }); toast(`PIN de ${u.nome} desbloqueado.`); carregarUsuarios(); } catch (e) { falha(e); }
        }
      });
      $('#form-usuario').papel.addEventListener('change', ajustarSetor);
      $('#form-usuario').nome.addEventListener('blur', (ev) => { ev.target.value = nomePadrao(ev.target.value); });
      $('#form-usuario').addEventListener('click', (ev) => {
        const g = ev.target.closest('[data-gerar]'); if (!g) return;
        const form = $('#form-usuario'); if (g.dataset.gerar === 'senha') form.senha.value = gerarSenha(); else form.pin_novo.value = gerarPin();
      });
      $('#form-usuario').addEventListener('submit', (ev) => {
        ev.preventDefault(); const form = ev.target, uid = form.dataset.uid;
        if (form.papel.value === 'super_setor' && !form.setor.value) { erroForm(form, 'Escolha o setor do usuário.'); return; }
        form.nome.value = nomePadrao(form.nome.value);
        const setor = form.papel.value === 'super_setor' ? Number(form.setor.value) : null;
        if (uid) {
          enviar(form, () => rpc('painel_atualizar_usuario', { p_user_id: uid, p_nome: form.nome.value, p_papel: form.papel.value, p_setor_id: setor, p_pin_gestor: form.pin.value }),
            async () => { $('#dlg-usuario').close(); toast('Usuário atualizado.'); await carregarUsuarios(); });
          return;
        }
        const senha = form.senha.value, pin = form.pin_novo.value, email = form.email.value.trim(), nome = form.nome.value.trim();
        enviar(form, () => rpc('painel_criar_usuario', { p_email: email, p_nome: form.nome.value, p_papel: form.papel.value, p_setor_id: setor,
          p_senha: senha || null, p_pin: pin, p_pin_gestor: form.pin.value }), async (r) => {
          $('#dlg-usuario').close(); await carregarUsuarios();
          const linhas = [['Endereço do site', LP.enderecoSistema()], ['Usuário', email]];
          linhas.push(r.conta_nova ? ['Senha provisória', senha] : ['Senha', 'a mesma que o usuário já utiliza', false]);
          linhas.push(['PIN provisório', pin]);
          mostrarCredenciais(linhas, nome, 'Acesso criado', true);
          toast(`Usuário ${nome} criado.`);
          // e-mail formal com os dados de acesso (o texto é apagado do banco depois do envio)
          const msg = $('#cred-email-msg'); msg.textContent = 'Enviando os dados de acesso por e-mail…'; msg.hidden = false;
          try {
            const env = await rpc('painel_enviar_acesso', { p_user_id: r.user_id, p_senha: r.conta_nova ? senha : null, p_pin: pin, p_url: LP.enderecoSistema(), p_unidade: LP.unidade(), p_logo_url: new URL('assets/logo.png', LP.enderecoSistema()).href });
            msg.textContent = env.imediato ? `Os dados de acesso foram enviados para ${env.email}.` : `E-mail com os dados de acesso na fila para ${env.email}: sem o Brevo ativo, sai na próxima rodada do GitHub Actions.`;
          } catch (e) { msg.textContent = `Não foi possível enviar o e-mail (${e.message}). Entregue os dados acima pessoalmente.`; }
        });
      });
      $('#form-reset').addEventListener('click', (ev) => {
        if (ev.target.closest('#reset-gerar')) { const form = $('#form-reset'); form.valor.value = form.dataset.tipo === 'senha' ? gerarSenha() : gerarPin(); }
      });
      $('#form-reset').addEventListener('submit', (ev) => {
        ev.preventDefault(); const form = ev.target, tipo = form.dataset.tipo, u = usuarioPorId(form.dataset.uid), valor = form.valor.value;
        enviar(form, () => (tipo === 'senha'
          ? rpc('painel_redefinir_senha', { p_user_id: u.user_id, p_senha: valor, p_pin_gestor: form.pin.value })
          : rpc('painel_redefinir_pin', { p_user_id: u.user_id, p_pin: valor, p_pin_gestor: form.pin.value })), async () => {
          $('#dlg-reset').close(); await carregarUsuarios();
          mostrarCredenciais([['Usuário', u.email], [tipo === 'senha' ? 'Nova senha provisória' : 'Novo PIN provisório', valor]], u.nome, tipo === 'senha' ? 'Nova senha provisória' : 'Novo PIN provisório');
        });
      });
      $('#form-ativo').addEventListener('submit', (ev) => {
        ev.preventDefault(); const form = ev.target, ativar = form.dataset.ativar === '1';
        if (form.dataset.modo === 'mfa') {
          enviar(form, () => rpc('painel_resetar_mfa', { p_user_id: form.dataset.uid, p_pin_gestor: form.pin.value }),
            async () => { $('#dlg-ativo').close(); toast('Verificação em duas etapas redefinida.'); await carregarUsuarios(); });
          return;
        }
        if (form.dataset.modo === 'excluir') {
          enviar(form, () => rpc('painel_excluir_usuario', { p_user_id: form.dataset.uid, p_pin_gestor: form.pin.value }),
            async () => { $('#dlg-ativo').close(); toast('Usuário excluído.'); await carregarUsuarios(); });
          return;
        }
        if (form.dataset.modo === 'conta_teste') {
          const marcar = form.dataset.teste === '1';
          enviar(form, () => rpc('painel_definir_conta_teste', { p_user_id: form.dataset.uid, p_teste: marcar, p_pin_gestor: form.pin.value }),
            async () => { $('#dlg-ativo').close(); toast(marcar ? 'Conta marcada como teste.' : 'Conta desmarcada como teste.'); await carregarUsuarios(); });
          return;
        }
        if (form.dataset.modo === 'revogar_delegacao') {
          enviar(form, () => rpc('painel_revogar_delegacao', { p_id: Number(form.dataset.did), p_pin: form.pin.value }),
            async () => { $('#dlg-ativo').close(); toast('Delegação revogada.'); await carregarDelegacoes(); });
          return;
        }
        enviar(form, () => rpc('painel_definir_ativo', { p_user_id: form.dataset.uid, p_ativo: ativar, p_pin_gestor: form.pin.value }),
          async () => { $('#dlg-ativo').close(); toast(ativar ? 'Usuário reativado.' : 'Usuário desativado.'); await carregarUsuarios(); });
      });
      $('#dlg-credencial').addEventListener('click', async (ev) => {
        const b = ev.target.closest('[data-copia]'); if (!b || !b.dataset.copia) return;
        const no = [...b.childNodes].reverse().find((n) => n.nodeType === 3); const antes = no ? no.textContent : '';   // só o texto; o ícone permanece
        if (await copiarTexto(b.dataset.copia)) { if (no) no.textContent = 'Copiado!'; b.classList.add('copiado'); setTimeout(() => { if (no) no.textContent = antes; b.classList.remove('copiado'); }, 1600); }
        else toast('Não foi possível copiar. Selecione o texto e copie manualmente.', true);
      });
      $('#dlg-credencial').addEventListener('close', () => { $('#cred-email-msg').hidden = true; $('#cred-dados').innerHTML = ''; });

      // setores
      $('#set-novo').addEventListener('click', () => abrirSetor(null));
      $('#tipo-novo').addEventListener('click', () => abrirTipo(null));
      $('#tbody-tipos').addEventListener('click', (ev) => { const b = ev.target.closest('[data-tcod]'); if (b) abrirTipo((painel.tipos || []).find((t) => t.codigo === b.dataset.tcod)); });
      $('#form-tipo').addEventListener('submit', (ev) => {
        ev.preventDefault(); const form = ev.target;
        enviar(form, () => rpc('painel_salvar_tipo', { p_codigo: form.dataset.codigo || null, p_nome: form.nome.value, p_prazo_dias: Number(form.prazo.value || 0),
          p_urgente: form.urgente.checked, p_foto_obrigatoria: form.foto.checked, p_ativo: form.ativo.checked, p_ordem: Number(form.ordem.value || 100) }),
        async () => { $('#dlg-tipo').close(); toast('Tipo de documento salvo.'); await carregarTipos(); if (LP.recarregarTipos) await LP.recarregarTipos(); });
      });

      $('#tbody-set').addEventListener('click', (ev) => { const b = ev.target.closest('[data-sid]'); if (b) abrirSetor(painel.setores.find((s) => String(s.id) === b.dataset.sid)); });
      $('#form-setor').addEventListener('submit', (ev) => {
        ev.preventDefault(); const form = ev.target;
        enviar(form, () => rpc('painel_salvar_setor', { p_id: form.dataset.id ? Number(form.dataset.id) : null, p_nome: form.nome.value, p_ativo: form.ativo.checked }),
          async () => { $('#dlg-setor').close(); toast('Setor salvo.'); painel.setores = []; LP.limparSetores(); await carregarSetores(); });
      });

      // delegações de recebimento
      $('#tbody-deleg').addEventListener('click', (ev) => {
        const b = ev.target.closest('[data-did]'); if (b) abrirRevogarDelegacao(painel.delegacoes.find((d) => String(d.id) === b.dataset.did));
      });

      // parâmetros: um só botão "Salvar alterações"
      const fp = $('#form-param');
      fp.addEventListener('input', atualizarParametros); fp.addEventListener('change', atualizarParametros);
      $('#param-descartar').addEventListener('click', () => { carregarParametros(); });
      fp.addEventListener('submit', async (ev) => {
        ev.preventDefault(); const btn = $('#param-salvar'), er = $('#param-erro'); btn.disabled = true; er.hidden = true;
        try {
          const env = {}; Object.entries(valoresForm()).forEach(([k, v]) => {
            if (!paramMudou(k, v)) return;
            env[k] = ehDur(k) ? `${lerDuracao(v, prm.jornada)}min` : v;
          });
          const r = await rpc('painel_salvar_parametros', { p_valores: env });
          toast(r.alterados ? 'Alterações salvas. Valem para os próximos protocolos.' : 'Nada mudou.');
          if (r.alterados) recarregarSessao();
          await carregarParametros();
        } catch (e) { er.textContent = e.message; er.hidden = false; atualizarParametros(); }
      });

      // logo
      $('#logo-escolher').addEventListener('click', () => $('#logo-arquivo').click());
      $('#logo-arquivo').addEventListener('change', async (ev) => {
        const form = $('#form-logo'), arq = ev.target.files[0]; ev.target.value = ''; if (!arq) return;
        try { erroForm(form, ''); logoEst.novo = await prepararLogo(arq); mostrarLogoPrevia(logoEst.novo); $('#logo-salvar').disabled = false; }
        catch (e) { erroForm(form, e.message); }
      });
      $('#form-logo').addEventListener('submit', (ev) => {
        ev.preventDefault(); const form = ev.target;
        if (!logoEst.novo) { erroForm(form, 'Escolha uma imagem.'); return; }
        if (!form.pin.value) { erroForm(form, 'Informe o seu PIN de gestor.'); return; }
        enviar(form, () => rpc('painel_definir_logo', { p_logo: logoEst.novo, p_pin_gestor: form.pin.value }), () => {
          LP.aplicarLogo(logoEst.novo); logoEst.novo = null; $('#logo-salvar').disabled = true; form.pin.value = ''; toast('Logotipo atualizado em todo o sistema.');
        });
      });
      $('#logo-restaurar').addEventListener('click', () => {
        const form = $('#form-logo'); if (!form.pin.value) { erroForm(form, 'Informe o seu PIN de gestor para restaurar o padrão.'); return; }
        enviar(form, () => rpc('painel_remover_logo', { p_pin_gestor: form.pin.value }), () => {
          LP.aplicarLogo(null); logoEst.novo = null; mostrarLogoPrevia(null); $('#logo-salvar').disabled = true; form.pin.value = ''; toast('Logotipo padrão restaurado.');
        });
      });

      // excluir registros da trilha
      $('#aud-excluir').addEventListener('click', () => {
        const f = $('#form-limpar-trilha'); f.reset(); erroForm(f, ''); f.data_ini.disabled = false; f.data_fim.disabled = false; $('#dlg-limpar-trilha').showModal();
      });
      $('#form-limpar-trilha').addEventListener('change', (ev) => {
        if (ev.target.name !== 'modo') return; const f = ev.currentTarget, tudo = f.modo.value === 'tudo';
        f.data_ini.disabled = tudo; f.data_fim.disabled = tudo;
      });
      $('#form-limpar-trilha').addEventListener('submit', (ev) => {
        ev.preventDefault(); const f = ev.target, modo = f.modo.value;
        if (modo === 'periodo' && (!f.data_ini.value || !f.data_fim.value)) { erroForm(f, 'Informe a data inicial e a final.'); return; }
        enviar(f, () => rpc('limpar_trilha', { p_modo: modo, p_data_ini: modo === 'periodo' ? f.data_ini.value : null,
            p_data_fim: modo === 'periodo' ? f.data_fim.value : null, p_justificativa: f.justificativa.value, p_pin_gestor: f.pin.value }),
          async (r) => {
            $('#dlg-limpar-trilha').close(); aud.pagina = 1;
            toast(r.removidos ? `${pl(r.removidos, 'registro excluído', 'registros excluídos')} da trilha.` : 'Nenhum registro encontrado nesse período.');
            $('#resultado-verificacao').textContent = ''; await carregarAuditoria();
          });
      });

      // feriados
      $('#form-feriado').addEventListener('submit', async (ev) => {
        ev.preventDefault(); const form = ev.target;
        try { await rpc('painel_salvar_feriado', { p_data: form.data.value, p_descricao: form.descricao.value }); form.reset(); toast('Feriado cadastrado.'); await carregarFeriados(); } catch (e) { falha(e); }
      });
      $('#tbody-fer').addEventListener('click', async (ev) => {
        const b = ev.target.closest('[data-fdata]'); if (!b) return;
        try { await rpc('painel_remover_feriado', { p_data: b.dataset.fdata }); toast('Feriado removido.'); await carregarFeriados(); } catch (e) { falha(e); }
      });
    }

    return { ligar, abrirAuditoria, abrirPainel };
  };
})();
