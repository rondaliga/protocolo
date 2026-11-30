#!/usr/bin/env bash
# Cria o banco do teste E2E (stubs do Supabase + schema.sql + usuários de teste). Rode com acesso ao psql.
set -euo pipefail
cd "$(dirname "$0")/../../supabase"
DB=${1:-protocolo_e2e}
psql -v ON_ERROR_STOP=1 -qc "drop database if exists $DB" postgres
psql -v ON_ERROR_STOP=1 -qc "create database $DB" postgres
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f tests/00_stubs_supabase.sql
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f schema.sql >/dev/null 2>&1
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 02_prazos_alertas.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 03_painel_gestor.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 04_logo_horas_exclusoes.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 05_melhorias.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 06_inatividade.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 07_mfa.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 08_fluxo.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 09_alertas_imediatos.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 10_relatorios_push_diagnostico.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 11_boas_vindas.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 12_qr_excluir_usuario.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 13_ambiente_teste.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 14_melhorias_teste_assinatura_email.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 15_corrigir_detalhe_teste.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 16_delegacao_produtividade.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 17_campos_estruturados.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 18_avisos_chaves_no_banco.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 19_delegacao_adm.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 20_emails_formais.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 21_tipos_documento.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f 22_espaco_avisos_entrega_adm.sql >/dev/null 2>&1
psql -v ON_ERROR_STOP=1 -q -d "$DB" >/dev/null <<'SQL'
insert into auth.users (email) values ('portaria@teste.local'),('adm@teste.local'),('juridico@teste.local'),('farmacia@teste.local'),('gestor@teste.local');
select public.admin_cadastrar_perfil('portaria@teste.local','Maria (Portaria)','portaria',null,'1111');
select public.admin_cadastrar_perfil('adm@teste.local','João (Administração)','adm',null,'2222');
select public.admin_cadastrar_perfil('juridico@teste.local','Ana (Jurídico)','super_setor','Jurídico','3333');
select public.admin_cadastrar_perfil('farmacia@teste.local','Carlos (Farmácia)','super_setor','Farmácia','4444');
select public.admin_cadastrar_perfil('gestor@teste.local','Paula (Gestão)','gestor',null,'5555');
SQL
psql -v ON_ERROR_STOP=1 -q -d "$DB" -c "update auth.users set encrypted_password = extensions.crypt('Trocar@123', extensions.gen_salt('bf'))"
echo "banco $DB pronto"
