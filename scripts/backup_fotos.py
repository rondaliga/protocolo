#!/usr/bin/env python3
"""Backup (e restauração) das fotos do bucket privado "protocolo-fotos" do Supabase Storage.

O pg_dump leva só o banco; as fotos ficam no Storage. Este script baixa as fotos de um mês
(pela data de envio) para uma pasta, junto com um MANIFESTO.sha256, ou envia de volta as fotos
de uma pasta para o bucket (restauração). Só usa a biblioteca padrão do Python.

  baixar:     python3 scripts/backup_fotos.py baixar AAAA-MM PASTA     (ou "tudo" no lugar do mês)
  restaurar:  python3 scripts/backup_fotos.py restaurar PASTA

Variáveis: SUPABASE_URL e SUPABASE_SERVICE_KEY (chave service_role / secret — SOMENTE em segredo do
GitHub Actions ou no seu computador; nunca no site). Fotos são imutáveis: a restauração não sobrescreve
nada que já exista no bucket.
"""
import hashlib
import json
import os
import pathlib
import sys
import urllib.error
import urllib.parse
import urllib.request

BUCKET = "protocolo-fotos"
BASE = os.environ.get("SUPABASE_URL", "").rstrip("/")
KEY = os.environ.get("SUPABASE_SERVICE_KEY", "")


def cabecalhos(extra=None):
    h = {"apikey": KEY}
    if KEY.startswith("eyJ"):          # chave service_role antiga (JWT); a nova (sb_secret_…) vai só no apikey
        h["Authorization"] = f"Bearer {KEY}"
    h.update(extra or {})
    return h


def pedir(metodo, caminho, corpo=None, tipo="application/json", extra=None):
    dados = corpo if isinstance(corpo, (bytes, type(None))) else json.dumps(corpo).encode()
    req = urllib.request.Request(f"{BASE}/storage/v1/{caminho}", data=dados, method=metodo,
                                 headers=cabecalhos({"Content-Type": tipo, **(extra or {})}))
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def listar(prefixo=""):
    """Lista recursivamente os objetos do bucket: [(nome_completo, created_at)]."""
    saida, offset = [], 0
    while True:
        itens = json.loads(pedir("POST", f"object/list/{BUCKET}", {
            "prefix": prefixo, "limit": 1000, "offset": offset,
            "sortBy": {"column": "name", "order": "asc"}}))
        for it in itens:
            nome = f"{prefixo}{it['name']}"
            if it.get("id") is None:                      # pasta (uma por usuário da Portaria)
                saida.extend(listar(nome + "/"))
            else:
                saida.append((nome, it.get("created_at") or ""))
        if len(itens) < 1000:
            return saida
        offset += 1000


def quote(nome):
    return "/".join(urllib.parse.quote(p) for p in nome.split("/"))


def baixar(mes, pasta):
    destino = pathlib.Path(pasta)
    destino.mkdir(parents=True, exist_ok=True)
    objetos = [(n, c) for n, c in listar() if mes == "tudo" or c.startswith(mes)]
    manifesto = []
    for nome, _ in objetos:
        conteudo = pedir("GET", f"object/{BUCKET}/{quote(nome)}", tipo="application/octet-stream")
        if not conteudo.startswith(b"\xff\xd8"):
            sys.exit(f"ERRO: {nome} não parece um JPEG; backup interrompido.")
        arq = destino / nome
        arq.parent.mkdir(parents=True, exist_ok=True)
        arq.write_bytes(conteudo)
        manifesto.append(f"{hashlib.sha256(conteudo).hexdigest()}  {nome}")
    (destino / "MANIFESTO.sha256").write_text("\n".join(manifesto) + ("\n" if manifesto else ""))
    print(f"fotos de {mes}: {len(objetos)}")


def restaurar(pasta):
    origem = pathlib.Path(pasta)
    linhas = (origem / "MANIFESTO.sha256").read_text().split("\n")
    enviadas = existentes = 0
    for linha in filter(None, linhas):
        sha, nome = linha.split("  ", 1)
        conteudo = (origem / nome).read_bytes()
        if hashlib.sha256(conteudo).hexdigest() != sha:
            sys.exit(f"ERRO: {nome} não confere com o manifesto (arquivo alterado ou corrompido).")
        try:
            pedir("POST", f"object/{BUCKET}/{quote(nome)}", conteudo, tipo="image/jpeg", extra={"x-upsert": "false"})
            enviadas += 1
        except urllib.error.HTTPError as e:
            if e.code in (400, 409) and b"exists" in e.read().lower():
                existentes += 1
            else:
                raise
    print(f"restauradas: {enviadas}; já existiam: {existentes}")


if __name__ == "__main__":
    if not BASE or not KEY:
        sys.exit("Defina SUPABASE_URL e SUPABASE_SERVICE_KEY.")
    if len(sys.argv) == 4 and sys.argv[1] == "baixar" and (len(sys.argv[2]) == 7 or sys.argv[2] == "tudo"):
        baixar(sys.argv[2], sys.argv[3])
    elif len(sys.argv) == 3 and sys.argv[1] == "restaurar":
        restaurar(sys.argv[2])
    else:
        sys.exit(__doc__)
