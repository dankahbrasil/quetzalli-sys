// Testa as ferramentas de estoque contra um Tiny simulado, com os dados reais das NFs 9837/9838 da Brunholi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ferramentas } from '../src/ferramentas.ts';
import { classificarCfop, custoDoLote, desvio, itensDaNota, mesmaUnidade, montarSku, proximaSequencia, resolverItem, skuValido } from '../src/estoque.ts';
import { BRUNHOLI_CNPJ, DEPOSITOS } from '../src/depara.ts';

const lancar = ferramentas.find(f => f.name === 'tiny_lancar_nf_entrada')!;
const criar = ferramentas.find(f => f.name === 'tiny_criar_produto')!;
const atualizar = ferramentas.find(f => f.name === 'tiny_atualizar_produto')!;

const brunholi = { nome: 'BRUNHOLI BRANDS', cpfCnpj: '64.121.551/0001-96' };
const it = (codigo: string, descricao: string, cfop: string, quantidade: number, unidade: string, valorTotal: number, idProduto = 0) =>
  ({ codigo, descricao, cfop, quantidade, unidade, valorTotal, valorUnitario: valorTotal / quantidade, idProduto });

const NF9837 = { id: 760090712, tipo: 'E', numero: '009837', serie: '1', dataEmissao: '2026-12-10', valor: 23399.5, valorIcms: 0, cliente: brunholi, itens: [
  it('1624-1', '(QTZ) SUCO DE LIMAO CONCENTRAD', '1902', 100, 'L', 800),
  it('1653-0', '(QTZ) ACUCAR INVERTIDO', '1902', 96, 'KG', 367.26),
  it('1653-0', '(QTZ) ACUCAR INVERTIDO', '1902', 142, 'KG', 582.2),
  it('1683-0', '(QTZ) ALCOOL ETILICO 96%', '1902', 165, 'L', 978.2),
  it('1683-0', '(QTZ) ALCOOL ETILICO 96%', '1902', 3.5, 'L', 25.2),
  it('414-1', '(QTZ) GARRAFA LUMIERE ULTRA 75', '1902', 1340, 'UN', 2784.06),
  it('490-1', '(QTZ) ROTULO 750ML MAPA 61', '1902', 1074, 'UN', 3348.73),
  it('517-1', '(QTZ) TEQUILA A GRANEL IBC 54%', '1902', 25, 'L', 4628.65),
  it('521-1', '(QTZ) MARACUJA POLPA SEM SEMEN', '1902', 320, 'KG', 7680),
  it('705-1', '(QTZ) CAIXA P/6 UNI 750ML', '1902', 46, 'UN', 362.66),
  it('705-1', '(QTZ) CAIXA P/6 UNI 750ML', '1902', 174, 'UN', 1286.09),
  it('EMB-QTZ-TAP-00750-002', '(QTZ) TAMPA PRATA', '1902', 1370, 'UN', 556.45, 750435498),
] };
const NF9838 = { id: 760090709, tipo: 'E', numero: '009838', serie: '1', dataEmissao: '2026-12-10', valor: 7255.23, valorIcms: 85.5, cliente: brunholi, itens: [
  it('226-0', 'PALLET 1,20 X 1,00 X 0,14', '1124', 3, 'UN', 151.2, 722269262),
  it('520-1', '(QTZ) INDUST QUETZALLI MARACUJ L: 0912/26', '1124', 1314, 'UN', 6780.24),
  it('EMB-QTZ-IPI-00001-001', 'SELO IPI', '1124', 1341, 'UN', 120.69, 668439020),
  it('EMB-QTZ-LCR-00750-001', 'LACRE CRISTAL 35 X 53', '1124', 1354, 'UN', 203.1, 722269270),
] };

const P = (id: number, sku: string, tipo: string, unidade: string, custoMedio: number) => ({ id, sku, descricao: sku, tipo, unidade, precos: { precoCusto: custoMedio, precoCustoMedio: custoMedio } });
const PRODUTOS = [
  P(757562701, 'MPA-QTZ-LMO-00005-101', 'M', 'LT', 8), P(722269278, 'MPA-QTZ-LMO-00001-001', 'M', 'LT', 13.73),
  P(750039573, 'MPA-QTZ-AIN-00001-000270', 'M', 'KG', 3.83), P(668436332, 'MPA-QTZ-AEP-00001-00096', 'M', 'LT', 5.78),
  P(753982655, 'EMB-QTZ-GDV-00750-201', 'M', 'UN', 2.076), P(738989841, 'EMB-QTZ-ROT-00750-006', 'M', 'UN', 2.3036),
  P(647400691, 'MPA-QTZ-TEQ-00054-001', 'M', 'LT', 185.146), P(596265938, 'MAP-QTZ-MCJ-00020-001', 'M', 'KG', 20.51),
  P(629824599, 'EMB-QTZ-CXT-00750-006', 'M', 'UN', 5.69), P(750435498, 'EMB-QTZ-TAP-00750-002', 'M', 'UN', 0.4062),
  P(539004560, 'PRD-QTZ-RTD-00750-001', 'F', 'UN', 5.5638), P(722269262, '226-0', 'S', 'UN', 46.69),
  P(668439020, 'EMB-QTZ-IPI-00001-001', 'M', 'UN', 0.0775), P(722269270, 'EMB-QTZ-LCR-00750-001', 'M', 'UN', 0.129),
];

class FakeTiny {
  notas = new Map<number, any>([[NF9837.id, NF9837], [NF9838.id, NF9838]]);
  produtos = new Map<number, any>(PRODUTOS.map(p => [p.id, structuredClone(p)]));
  saldos = new Map<string, number>(); // `${id}:${dep}`
  logs = new Map<number, any[]>();
  lancamentos: any[] = []; custos: any[] = []; marcadores: any[] = []; criados: any[] = []; puts: any[] = [];
  constructor() { for (const p of PRODUTOS) this.saldos.set(`${p.id}:${DEPOSITOS.BB_FABRICA}`, 2000); this.saldos.set(`539004560:${DEPOSITOS.GRUPO_K}`, 108); }
  async obterNota(id: number) { return structuredClone(this.notas.get(id)); }
  async obterProduto(id: number) { const p = this.produtos.get(id); if (!p) throw new Error('404'); return structuredClone(p); }
  async obterEstoque(id: number) {
    const deps = [DEPOSITOS.BB_FABRICA, DEPOSITOS.GRUPO_K, DEPOSITOS.CONSOLACAO].map(d => ({ id: d, saldo: this.saldos.get(`${id}:${d}`) ?? 0 }));
    return { id, saldo: deps.filter(d => d.id !== DEPOSITOS.BB_FABRICA).reduce((s, d) => s + d.saldo, 0), depositos: deps };
  }
  async logsEstoque(id: number) { return { itens: this.logs.get(id) ?? [] }; }
  async lancarEstoque(id: number, corpo: any) {
    const k = `${id}:${corpo.deposito.id}`;
    this.saldos.set(k, (this.saldos.get(k) ?? 0) + (corpo.tipo === 'E' ? corpo.quantidade : -corpo.quantidade));
    this.lancamentos.push({ id, ...corpo });
    this.logs.set(id, [...(this.logs.get(id) ?? []), { id: 900 + this.lancamentos.length, observacao: corpo.observacoes, data: corpo.data }]);
    return { idLancamento: 900 + this.lancamentos.length };
  }
  async incluirCusto(id: number, c: any[]) { this.custos.push({ id, c }); const p = this.produtos.get(id); p.precos = { precoCusto: c[0].precoCusto, precoCustoMedio: c[0].custoMedio }; return c; }
  async marcarNota(id: number, d: string[]) { this.marcadores.push({ id, d }); }
  async listarProdutos(q: any) {
    const todos = [...this.produtos.values()].map(p => ({ ...p, situacao: 'A' }));
    if (q.codigo) return { itens: todos.filter(p => p.sku === q.codigo) };
    return { itens: Number(q.offset) ? [] : todos };
  }
  async criarProduto(c: any) { const id = 1000 + this.criados.length; this.criados.push(c); this.produtos.set(id, { id, ...c }); return { id, codigo: c.sku }; }
  async atualizarProduto(id: number, c: any) { this.puts.push({ id, c }); Object.assign(this.produtos.get(id), c); }
}

test('classificarCfop', () => {
  assert.equal(classificarCfop('1902'), 'retorno_consumo');
  assert.equal(classificarCfop('1.124'), 'industrializacao');
  assert.equal(classificarCfop('2122'), 'compra_entrega_industrializador');
  assert.equal(classificarCfop('1101'), 'compra');
  assert.equal(classificarCfop('5101'), 'outra');
  assert.equal(classificarCfop('1949'), 'outra');
});

test('SKU: padrão, montagem e próxima sequência', () => {
  assert.ok(skuValido('MPA-QTZ-LMO-00005-101'));
  assert.ok(skuValido('PRD-KIT-QTZ-00750-003-10'));
  assert.ok(!skuValido('MAP-QTZ-MCJ-00020-001'));
  assert.ok(!skuValido('MPA-QTZ-AEP-00001-00096'));
  assert.ok(!skuValido('APB80'));
  assert.equal(montarSku('MPA', 'QTZ', 'AEP', 96, 1), 'MPA-QTZ-AEP-00096-001');
  assert.equal(proximaSequencia('EMB-QTZ-ROT-00750', ['EMB-QTZ-ROT-00750-001', 'EMB-QTZ-ROT-00750-008', 'EMB-QTZ-ROT-00750-101']), 9);
});

test('desvio e unidade', () => {
  assert.equal(desvio(110, 100), 0.1);
  assert.equal(desvio(5, 0), null);
  assert.ok(mesmaUnidade('L', 'LT'));
  assert.ok(!mesmaUnidade('KG', 'UN'));
});

test('resolverItem: de/para da Brunholi, ambíguo e vínculo informado', () => {
  const itens = itensDaNota(NF9837);
  const limao = itens[0];
  assert.ok('pendente' in resolverItem(limao, BRUNHOLI_CNPJ));
  assert.deepEqual(resolverItem(limao, BRUNHOLI_CNPJ, [{ indice: 1, idProduto: 757562701 }]), { idProduto: 757562701, origem: 'vínculo informado' });
  assert.deepEqual(resolverItem(itens[6], BRUNHOLI_CNPJ), { idProduto: 738989841, origem: 'de/para do fornecedor' });
  assert.deepEqual(resolverItem(itens[11], BRUNHOLI_CNPJ), { idProduto: 750435498, origem: 'vínculo da NF' });
});

test('custo do lote 0912/26 bate com a conta aprovada: R$ 30.569,23 e R$ 23,2643 por garrafa', () => {
  const c = custoDoLote(itensDaNota(NF9837), itensDaNota(NF9838), 85.5, 1314);
  assert.equal(c.insumos, 23399.5);
  assert.equal(c.industrializacao, 7255.23);
  assert.equal(c.total, 30569.23);
  assert.equal(c.unitario, 23.2643);
});

test('lote: prévia mostra pendência do limão ambíguo e não grava nada', async () => {
  const t = new FakeTiny();
  const r: any = await lancar.handler({ idNotaRetorno: NF9837.id, idNotaIndustrializacao: NF9838.id }, t as any);
  assert.equal(r.previa, true);
  assert.equal(r.prontoParaLancar, false);
  assert.equal(r.pendencias.length, 1);
  assert.equal(r.pendencias[0].codigo, '1624-1');
  assert.equal(r.pendencias[0].opcoes.length, 2);
  assert.equal(t.lancamentos.length, 0);
});

test('lote: com o limão vinculado, prévia completa e alertas de desvio', async () => {
  const t = new FakeTiny();
  const args = { idNotaRetorno: NF9837.id, idNotaIndustrializacao: NF9838.id, vinculos: [{ codigo: '1624-1', idProduto: 757562701 }], custoMedio: 'lote' };
  const r: any = await lancar.handler(args, t as any);
  assert.equal(r.prontoParaLancar, true);
  const saidas = r.movimentos.filter((m: any) => m.tipo === 'S');
  assert.equal(saidas.length, 12);
  assert.ok(saidas.every((m: any) => m.deposito === DEPOSITOS.BB_FABRICA));
  const entrada = r.movimentos.find((m: any) => m.tipo === 'E');
  assert.equal(entrada.sku, 'PRD-QTZ-RTD-00750-001');
  assert.equal(entrada.quantidade, 1314);
  assert.equal(entrada.precoUnitario, 23.2643);
  assert.equal(entrada.deposito, DEPOSITOS.GRUPO_K);
  assert.ok(r.alertas.some((a: string) => a.startsWith('EMB-QTZ-ROT-00750-006')));
  assert.ok(r.alertas.some((a: string) => a.startsWith('PRD-QTZ-RTD-00750-001')));
  assert.equal(r.lote.custoMedioNovo, 23.2643);
  assert.equal(r.lote.soCusto.length, 3);

  const semAceite: any = await lancar.handler({ ...args, confirmar: true }, t as any);
  assert.equal(semAceite.executado, false);
  assert.equal(t.lancamentos.length, 0);

  const ok: any = await lancar.handler({ ...args, confirmar: true, aceitarAlertas: true }, t as any);
  assert.equal(ok.executado, true);
  assert.equal(t.lancamentos.length, 13);
  assert.ok(ok.feitos.every((f: any) => f.verificacao === 'ok'));
  assert.equal(t.saldos.get(`539004560:${DEPOSITOS.GRUPO_K}`), 108 + 1314);
  assert.equal(t.saldos.get(`738989841:${DEPOSITOS.BB_FABRICA}`), 2000 - 1074);
  assert.equal(t.custos[0].c[0].precoCusto, 23.2643);
  assert.equal(t.marcadores.length, 2);

  // rodar de novo não duplica
  const de_novo: any = await lancar.handler({ ...args, confirmar: true, aceitarAlertas: true }, t as any);
  assert.equal(de_novo.executado, false);
  assert.equal(t.lancamentos.length, 13);
});

test('compra: reconhece lançamento já feito pela NF (idOrigem)', async () => {
  const t = new FakeTiny();
  const compra = { id: 759996105, tipo: 'E', numero: '428231', serie: '1', dataEmissao: '2026-12-09', valor: 8480, cliente: { nome: 'RICAELI', cpfCnpj: '57075400000183' },
    itens: [it('MAP-QTZ-MCJ-00020-001', 'MARACUJA POLPA', '1101', 320, 'KG', 7680, 596265938), it('MPA-QTZ-LMO-00005-101', 'SUCO DE LIMAO', '1101', 100, 'LT', 800, 757562701)] };
  t.notas.set(compra.id, compra);
  t.logs.set(596265938, [{ id: 1, idOrigem: 759996105, objOrigem: 'notafiscal', data: '2026-12-09' }]);
  const r: any = await lancar.handler({ idNota: compra.id }, t as any);
  assert.equal(r.prontoParaLancar, false);
  assert.match(r.movimentos[0].bloqueio, /já tem lançamento/);
  assert.equal(r.movimentos[1].deposito, DEPOSITOS.CONSOLACAO);
});

test('criar produto: próxima sequência, tipo e categoria pelo prefixo', async () => {
  const t = new FakeTiny();
  const r: any = await criar.handler({ prefixo: 'EMB', familia: 'ROT', volume: 750, descricao: 'Rótulo teste', unidade: 'un' }, t as any);
  assert.equal(r.previa, true);
  assert.equal(r.produto.sku, 'EMB-QTZ-ROT-00750-007');
  assert.equal(r.produto.tipo, 'M');
  assert.equal(r.produto.categoria.id, 602371302);
  assert.equal(t.criados.length, 0);
});

test('atualizar produto: troca SKU MAP para MPA e bloqueia PRD sem forçar', async () => {
  const t = new FakeTiny();
  const r: any = await atualizar.handler({ idProduto: 596265938, sku: 'MPA-QTZ-MCJ-00020-001', confirmar: true }, t as any);
  assert.equal(r.executado, true);
  assert.equal(r.verificacao, 'ok');
  const prd: any = await atualizar.handler({ idProduto: 539004560, sku: 'PRD-QTZ-RTD-00750-009' }, t as any);
  assert.match(prd.erro, /forcarProdutoVenda/);
  const ruim: any = await atualizar.handler({ idProduto: 596265938, sku: 'MAP-X' }, t as any);
  assert.match(ruim.erro, /fora do padrão/);
});
