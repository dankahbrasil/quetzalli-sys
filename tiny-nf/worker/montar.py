"""Monta o worker.js para publicar: worker original + ferramentas de tiny-nf.

Uso: python3 -I worker/montar.py   (rodar dentro de tiny-nf, depois de npm install)
Saída: worker/dist/worker.js
"""
import pathlib, subprocess, sys

raiz = pathlib.Path(__file__).resolve().parent
original = (raiz / 'worker.original.js').read_text()
dist = raiz / 'dist'
dist.mkdir(exist_ok=True)
pacote = dist / 'tiny-nf.iife.js'
subprocess.run([str(raiz.parent / 'node_modules/.bin/esbuild'), str(raiz / 'integracao.ts'), '--bundle',
                '--format=iife', '--global-name=QTZ_NF', '--target=es2022', f'--outfile={pacote}'], check=True)

registro = '''
// ---- tiny-nf: faturamento sem navegador (tiny_corrigir_pedido_b2c, tiny_desmembrar_pedido, tiny_criar_expedicao, tiny_baixar_contas_receber, tiny_lancar_nf_entrada, tiny_criar_produto, tiny_atualizar_produto, tiny_auditar_cadastro)
''' + pacote.read_text() + '''
for (const t of QTZ_NF.ferramentasDoWorker(() => ({ tiny, audit }))) {
  if (!TOOLS.some((x) => x.name === t.name)) TOOLS.push(t);
}
// tiny_atualizar_pedido também aceita dados.marcadores ([{descricao}]): POST /pedidos/{id}/marcadores,
// sem repetir marcador que o pedido já tem. Usado para marcar pedidos a corrigir à mão.
{
  const tAtual = TOOLS.find((x) => x.name === "tiny_atualizar_pedido");
  if (tAtual) {
    const runOrig = tAtual.run;
    tAtual.description += " Também aceita dados.marcadores: [{descricao}] para pôr marcadores (tags) no pedido, sem repetir os que ele já tem (só marcadores, sem outros campos).";
    tAtual.run = async (env, a) => {
      const m = a?.dados?.marcadores;
      if (!Array.isArray(m)) return runOrig(env, a);
      if (Object.keys(a.dados).length !== 1) return { ok: false, erro: "Com marcadores, não envie outros campos em dados." };
      const p = await tiny(env, "GET", `/pedidos/${a.idPedido}`, {});
      const tem = new Set((p?.marcadores ?? []).map((x) => String(x.descricao).toLowerCase()));
      const novos = m.map((x) => ({ descricao: String(x.descricao ?? "").slice(0, 50) })).filter((x) => x.descricao && !tem.has(x.descricao.toLowerCase()));
      const resumo = { pedido: p?.numeroPedido, shopify: p?.ecommerce?.numeroPedidoEcommerce, jaTinha: [...tem], novos };
      if (a.confirmar !== true) return { previa: true, ...resumo };
      if (novos.length) await tiny(env, "POST", `/pedidos/${a.idPedido}/marcadores`, { body: novos });
      const out = { executado: true, ...resumo };
      await audit(env, "tiny_atualizar_pedido", a, out);
      return out;
    };
  }
}
'''
marca = '\n// src/index.ts\n'
if original.count(marca) != 1:
    sys.exit('worker original mudou: marcador "// src/index.ts" não encontrado')
saida = original.replace(marca, registro + marca)
(dist / 'worker.js').write_text(saida)
print('ok', dist / 'worker.js', len(saida), 'bytes')
