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
// ---- tiny-nf: faturamento sem navegador (tiny_corrigir_pedido_b2c, tiny_desmembrar_pedido, tiny_criar_expedicao)
''' + pacote.read_text() + '''
for (const t of QTZ_NF.ferramentasDoWorker(() => ({ tiny, audit }))) {
  if (!TOOLS.some((x) => x.name === t.name)) TOOLS.push(t);
}
'''
marca = '\n// src/index.ts\n'
if original.count(marca) != 1:
    sys.exit('worker original mudou: marcador "// src/index.ts" não encontrado')
saida = original.replace(marca, registro + marca)
(dist / 'worker.js').write_text(saida)
print('ok', dist / 'worker.js', len(saida), 'bytes')
