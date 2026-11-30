# Livro de Protocolo Eletrônico — instruções para o Claude

Sistema de protocolo (Portaria → ADM → Setor) de um hospital: site estático no GitHub Pages + Supabase.
Volume baixo (até ~10 correspondências/dia) e **plano gratuito** do Supabase e do GitHub: não sugerir nem
adotar nada pago sem o dono pedir. Toda a comunicação com o usuário é em **português do Brasil**.

## Projetos e repositórios
- **Supabase do Protocolo:** projeto `sqjdyfmybtfotqeamsoy` (`https://sqjdyfmybtfotqeamsoy.supabase.co`), PostgreSQL 17,
  criado em 30/11/2026 em substituição ao antigo `pwvxteqbaojllfasjtlq` (não usar mais o antigo).
  - O dono também tem outro projeto Supabase, **"Liga WhatsApp" (Ligazap), que NÃO é deste sistema**. Nunca leia nem altere
    o Ligazap a partir deste repositório. Se o conector do Supabase listar só o Ligazap, avise que ele está na organização
    errada (claude.ai → Configurações → Conectores) em vez de procurar tabelas lá.
- **Repositório do site:** `rondaliga/protocolo` (público, porque o GitHub Pages gratuito exige). Nunca commitar dados reais,
  senhas, PINs ou chaves (a `service_role`/secret jamais vai para o site ou para o repositório).
- **Repositório de backup:** `rondaliga/protocolo-backup` (privado). Roda `.github/workflows/backup.yml` todo dia às 03:17
  (Fortaleza): banco + fotos cifrados, cópia permanente por mês em Releases. Os segredos ficam só lá
  (`SUPABASE_DB_URL`, `SUPABASE_SERVICE_KEY`, `BACKUP_PASSPHRASE`). Ao mudar `backup.yml`, `scripts/backup_pg.sh` ou
  `scripts/backup_fotos.py` aqui, copie a mesma versão para o `protocolo-backup`.

## Regras de segurança (obrigatórias)
1. **Nunca altere o banco em produção sem confirmação explícita do usuário na conversa**, mesmo com o conector do Supabase
   disponível. Consultas só de leitura (listar tabelas, versão, avisos de segurança) podem ser feitas sem perguntar.
2. **Antes de qualquer alteração no banco, rode o backup** (Actions do `protocolo-backup` → "Backup diário" → Run workflow)
   e confira que ficou verde.
3. Atualizar o banco = aplicar `supabase/instalacao_completa.sql` inteiro (é idempotente e não apaga dados). Não aplique
   migrações soltas fora de ordem. Caminho preferido: Actions do `protocolo-backup` → **"Atualizar banco"** → Run workflow
   (campo `confirmar` = `ATUALIZAR`, `ref` = branch do `protocolo` com o SQL): faz backup antes, aplica numa transação
   única e confere a versão. O arquivo tem ~400 KB: não tente aplicá-lo pelo conector do Supabase. Depois confira a versão: `select public.versao_schema();` deve ser igual a
   `public._versao_esperada()`.
4. **Ordem de publicação:** primeiro o banco, depois o merge no `main` (o merge publica o site).
5. Nada de credenciais no chat; peça ao usuário para cadastrá-las no GitHub/Supabase.

## Estrutura
- `web/` — site (HTML/CSS/JS puros, sem build de framework). `scripts/build_site.py` gera `dist/` (não versionado).
- `supabase/schema.sql` + `supabase/NN_*.sql` — migrações em ordem numérica. Toda escrita no banco passa por funções RPC
  `SECURITY DEFINER`; RLS em todas as tabelas; tabelas de histórico são imutáveis por trigger; trilha de auditoria com hash.
- `supabase/instalacao_completa.sql` — **gerado** por `python3 scripts/gerar_instalacao.py` (não editar à mão).
- `legacy/` — versão antiga em Python, só referência.

## Ao criar uma migração nova (`supabase/NN_nome.sql`)
- Idempotente (`if not exists`, `create or replace`, `drop ... if exists` antes de mudar assinatura de função).
- No fim: `insert into public.schema_versao (versao, arquivo) values (NN, 'NN_nome.sql') on conflict (versao) do nothing;`
  e `create or replace function public._versao_esperada() ... select NN` (a verificação da instalação usa essa função).
- Adicione o arquivo em `scripts/gerar_instalacao.py` (lista `ARQUIVOS`), `supabase/tests/run_local.sh` (duas vezes) e
  `tests/e2e/preparar_db.sh`; regenere o `instalacao_completa.sql`; escreva testes em `supabase/tests/02_testes.sql`.
- E-mails nunca levam a descrição nem os dados do documento (LGPD).
- Avisos por e-mail periódicos rodam no próprio banco: `pg_cron` agenda `public._rotina_avisos()` (migração 22). Para acrescentar
  um aviso novo, chame-o dentro de `_rotina_avisos()`; o workflow `notificacoes.yml` do GitHub é só reserva manual.
- Funções longas recebem só a linha alterada por `public._ajustar_funcao(funcao, trecho_antigo, trecho_novo)` (para com erro se o
  trecho não existir); use-a em vez de copiar a função inteira quando a mudança for pontual.
- Avisos no celular (Web Push, migração 18): a Edge Function `enviar-push` (verify_jwt = false) lê a configuração no banco por
  `push_config_servico()` (só service_role) e gera as próprias chaves VAPID; ativar/trocar com
  `select public.admin_preparar_push('https://<projeto>.supabase.co/functions/v1/enviar-push');` (os aparelhos precisam reativar).

## Testes
```bash
# Banco (PostgreSQL 15+ local; banco descartável). Deve terminar com "TODOS OS TESTES DO SCHEMA PASSARAM".
PGHOST=localhost PGUSER=postgres bash supabase/tests/run_local.sh
python3 scripts/gerar_instalacao.py --check
```
Tela: `tests/e2e/preparar_db.sh`, depois `SUPABASE_URL=http://127.0.0.1:5057 SUPABASE_ANON_KEY=<qualquer texto com 21+ caracteres> python3 scripts/build_site.py`
e `python3 tests/e2e/mock_supabase.py 5057 protocolo_e2e` (mini-PostgREST sobre o banco real). Usuários de teste:
`portaria|adm|juridico|farmacia|gestor@teste.local`, senha `Trocar@123`, PINs 1111/2222/3333/4444/5555.
**Toda mudança visual deve ser conferida no computador (1366×900) e no celular (390×844)**: o dono não quer telas
desorganizadas. Campos novos de formulário são opcionais, salvo pedido em contrário.

## Git
- Trabalhe em branch e abra pull request; não faça push direto no `main` do `protocolo`.
- Commits e textos para o usuário em português.
