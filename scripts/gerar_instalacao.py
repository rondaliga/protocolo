#!/usr/bin/env python3
"""
Gera supabase/instalacao_completa.sql: schema.sql + 02 + 03 + 04 + 05, na ordem certa, num único arquivo.
Cole esse arquivo inteiro no SQL Editor do Supabase (instalação nova OU atualização: é idempotente).

  python3 scripts/gerar_instalacao.py            grava o arquivo
  python3 scripts/gerar_instalacao.py --check    só confere se o arquivo está atualizado (usado no CI)
"""
import sys
from pathlib import Path

SQL = Path(__file__).resolve().parent.parent / "supabase"
ARQUIVOS = ["schema.sql", "02_prazos_alertas.sql", "03_painel_gestor.sql", "04_logo_horas_exclusoes.sql", "05_melhorias.sql", "06_inatividade.sql", "07_mfa.sql", "08_fluxo.sql", "09_alertas_imediatos.sql", "10_relatorios_push_diagnostico.sql", "11_boas_vindas.sql", "12_qr_excluir_usuario.sql", "13_ambiente_teste.sql", "14_melhorias_teste_assinatura_email.sql", "15_corrigir_detalhe_teste.sql", "16_delegacao_produtividade.sql", "17_campos_estruturados.sql", "18_avisos_chaves_no_banco.sql", "19_delegacao_adm.sql", "20_emails_formais.sql", "21_tipos_documento.sql", "22_espaco_avisos_entrega_adm.sql"]
SAIDA = SQL / "instalacao_completa.sql"


def montar() -> str:
    partes = ["-- =====================================================================\n"
              "-- INSTALAÇÃO COMPLETA (gerado por scripts/gerar_instalacao.py — não edite à mão)\n"
              f"-- Ordem: {' → '.join(ARQUIVOS)}\n"
              "-- =====================================================================\n"]
    for nome in ARQUIVOS:
        partes.append(f"\n-- >>>>>>>>>> {nome} >>>>>>>>>>\n{(SQL / nome).read_text(encoding='utf-8').rstrip()}\n")
    return "".join(partes)


if __name__ == "__main__":
    novo = montar()
    if "--check" in sys.argv:
        if not SAIDA.exists() or SAIDA.read_text(encoding="utf-8") != novo:
            print("ERRO: supabase/instalacao_completa.sql está desatualizado. Rode: python3 scripts/gerar_instalacao.py", file=sys.stderr)
            sys.exit(1)
        print("instalacao_completa.sql está atualizado.")
    else:
        SAIDA.write_text(novo, encoding="utf-8")
        print(f"gerado: {SAIDA} ({len(novo.splitlines())} linhas)")
