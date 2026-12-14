// Testa o fluxo das ferramentas contra um Tiny simulado em memória.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ferramentas } from '../src/ferramentas.ts';
import { r2 } from '../src/regras.ts';

const TEQ = 'PRD-QTZ-RTD-00750-001';
const CAC = 'PRD-QTZ-RTD-00750-301';
const ferramenta = (n: string) => ferramentas.find(f => f.name === n)!;

function totalTiny(p: any) {
  const prod = p.itens.reduce((s: number, i: any) => s + r2(i.quantidade * i.valorUnitario), 0);
  return r2((prod + p.valorFrete + p.valorOutrasDespesas - p.valorDesconto) * 1.195);
}

function pedidoBase(over: any = {}) {
  const p: any = {
    id: 1, numeroPedido: 9736, idNotaFiscal: 0, situacao: 3, data: '2026-12-13',
    cliente: { id: 77, nome: 'Cliente Teste', codigo: '1', tipoPessoa: 'F', cpfCnpj: '000.000.000-00',
      endereco: { endereco: 'Rua A', numero: '25', complemento: '', bairro: 'Centro', municipio: 'São Paulo', cep: '01.000-000', uf: 'SP', pais: 'Brasil' } },
    enderecoEntrega: null,
    ecommerce: { id: 5213, nome: 'Shopify', numeroPedidoEcommerce: '11147' },
    transportador: { id: 9, fretePorConta: 'R', formaEnvio: { id: 751664044, nome: 'Olist Envios' }, formaFrete: { id: 751664057 } },
    deposito: { id: 758516154, nome: 'Grupo K' },
    naturezaOperacao: { id: 754821532 },
    pagamento: { formaRecebimento: { id: 538981222 }, meioPagamento: { id: 719080836 }, categoria: { id: 539001233 },
      parcelas: [{ dias: 0, valor: 0, formaRecebimento: { id: 538981222 }, meioPagamento: { id: 719080836 } }] },
    itens: [
      { produto: { id: 539004560, sku: TEQ, descricao: 'Tequila' }, quantidade: 1, valorUnitario: 89.9 },
      { produto: { id: 747142402, sku: CAC, descricao: 'Cachaça' }, quantidade: 1, valorUnitario: 64.9 },
    ],
    valorDesconto: 15.48, valorFrete: 0, valorOutrasDespesas: 0,
    observacoes: 'Ref. ao pedido número 11147', observacoesInternas: '', numeroOrdemCompra: '11147', marcadores: [],
    ...over,
  };
  p.valorTotalPedido = totalTiny(p);
  p.pagamento.parcelas[0].valor = p.valorTotalPedido;
  return p;
}

class FakeTiny {
  pedidos = new Map<number, any>();
  notas = new Map<number, any>();
  ags = new Map<number, any>();
  chamadasV2: any[] = [];
  proximoId = 100;
  constructor(...ps: any[]) { for (const p of ps) this.pedidos.set(p.id, p); }
  async obterPedido(id: number) { return structuredClone(this.pedidos.get(id)); }
  async obterPedidoV2(_id: number) { return { forma_envio: 'X', forma_frete: 'Pax - Expresso', nome_transportador: 'Olist', frete_por_conta: 'R', situacao: 'aprovado' }; }
  async alterarPedidoV2(id: number, v2: any) {
    this.chamadasV2.push(v2);
    const p = this.pedidos.get(id);
    p.itens = v2.itens.map((x: any) => ({ produto: { id: x.item.id_produto, sku: x.item.codigo, descricao: x.item.descricao },
      quantidade: Number(x.item.quantidade), valorUnitario: Number(x.item.valor_unitario) }));
    p.valorFrete = Number(v2.valor_frete); p.valorDesconto = Number(v2.valor_desconto); p.valorOutrasDespesas = Number(v2.outras_despesas);
    p.deposito = { id: 758516154, nome: v2.nome_deposito };
    p.cliente.endereco = { ...p.cliente.endereco, numero: v2.cliente.numero, complemento: v2.cliente.complemento, bairro: v2.cliente.bairro };
    p.observacoes = v2.obs;
    p.valorTotalPedido = totalTiny(p);
  }
  async atualizarPedido(id: number, corpo: any) {
    this.pedidos.get(id).pagamento.parcelas = corpo.pagamento.parcelas;
  }
  async criarPedido(c: any) {
    const id = this.proximoId++;
    const p = pedidoBase({ id, numeroPedido: id, observacoes: c.observacoes,
      itens: c.itens.map((i: any) => ({ produto: { id: i.produto.id, sku: i.produto.id === 539004560 ? TEQ : CAC }, quantidade: i.quantidade, valorUnitario: i.valorUnitario })),
      valorDesconto: c.valorDesconto, valorFrete: c.valorFrete });
    p.ecommerce = { id: 0, nome: '', numeroPedidoEcommerce: '' };
    this.pedidos.set(id, p);
    return { id, numeroPedido: String(id) };
  }
  async obterNota(id: number) { return structuredClone(this.notas.get(id)); }
  async criarAgrupamento(c: any) {
    const id = 5000 + this.ags.size;
    this.ags.set(id, { id, identificacao: String(3400 + this.ags.size), expedicoes: c.idsNotasFiscais.map((n: number, k: number) =>
      ({ id: id * 10 + k, idObjeto: n, notaFiscal: { id: n }, volume: { embalagem: { id: 0 } } })) });
    return { id, idsExpedicao: [] };
  }
  async obterAgrupamento(id: number) { return structuredClone(this.ags.get(id)); }
  async alterarExpedicao(ag: number, exp: number, corpo: any) {
    const e = this.ags.get(ag).expedicoes.find((x: any) => x.id === exp);
    e.volume = { ...corpo.volume, embalagem: { id: corpo.volume.embalagem.id } };
  }
}

test('corrigir: prévia não altera nada', async () => {
  const t = new FakeTiny(pedidoBase());
  const r: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 139.32 }, t as any);
  assert.equal(r.executado, false);
  assert.equal(r.previa, true);
  assert.equal(t.chamadasV2.length, 0);
  assert.ok(r.mudancas.some((m: any) => m.campo === 'desconto' && (m.para === 12.95 || m.para === 12.96)));
});

test('corrigir: confirma, fecha com o Shopify e acerta parcela', async () => {
  const t = new FakeTiny(pedidoBase());
  const r: any = await ferramenta('tiny_corrigir_pedido_b2c').handler(
    { idPedido: 1, valorShopify: 139.32, endereco: { complemento: 'apto 3' }, confirmar: true }, t as any);
  assert.equal(r.ok, true, JSON.stringify(r));
  const p = t.pedidos.get(1);
  assert.ok(p.valorTotalPedido <= 139.32 && p.valorTotalPedido >= 139.31);
  assert.equal(p.pagamento.parcelas[0].valor, p.valorTotalPedido);
  assert.equal(p.cliente.endereco.complemento, 'apto 3');
  assert.equal(t.chamadasV2[0].cliente.atualizar_cliente, 'N');
  assert.equal(t.chamadasV2[0].numero_pedido_ecommerce, '11147');
  assert.equal(t.chamadasV2[0].forma_envio, 'X');
});

test('corrigir: pedido já certo não faz nada', async () => {
  const t = new FakeTiny(pedidoBase({ itens: [{ produto: { id: 539004560, sku: TEQ }, quantidade: 1, valorUnitario: 75.23 }], valorDesconto: 0 }));
  const r: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 89.9, confirmar: true }, t as any);
  assert.equal(r.nadaAFazer, true);
  assert.equal(t.chamadasV2.length, 0);
});

test('corrigir: recusa B2B e pedido com NF', async () => {
  const b2b = pedidoBase(); b2b.cliente.tipoPessoa = 'J';
  const r1: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 139.32, confirmar: true }, new FakeTiny(b2b) as any);
  assert.equal(r1.ok, false);
  const comNf = pedidoBase({ idNotaFiscal: 55 });
  const r2_: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 139.32, confirmar: true }, new FakeTiny(comNf) as any);
  assert.equal(r2_.ok, false);
});

test('desmembrar: 8 garrafas viram 6 + 2 e a soma fecha', async () => {
  const p = pedidoBase({ itens: [
    { produto: { id: 539004560, sku: TEQ, descricao: 'Tequila' }, quantidade: 6, valorUnitario: 75.23 },
    { produto: { id: 747142402, sku: CAC, descricao: 'Cachaça' }, quantidade: 2, valorUnitario: 54.31 },
  ], valorDesconto: 50, valorFrete: 20 });
  const S = p.valorTotalPedido;
  const t = new FakeTiny(p);
  const prev: any = await ferramenta('tiny_desmembrar_pedido').handler({ idPedido: 1, valorShopify: S }, t as any);
  assert.equal(prev.previa, true);
  assert.deepEqual(prev.partes.map((x: any) => x.caixa), ['caixa de 6', 'caixa de 2']);
  const r: any = await ferramenta('tiny_desmembrar_pedido').handler({ idPedido: 1, valorShopify: S, confirmar: true }, t as any);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.partes.length, 2);
  assert.match(t.pedidos.get(1).observacoes, /Parte 1\/2 do pedido Shopify #11147/);
});

test('desmembrar: exige total já corrigido', async () => {
  const t = new FakeTiny(pedidoBase());
  const r: any = await ferramenta('tiny_desmembrar_pedido').handler({ idPedido: 1, valorShopify: 139.32 }, t as any);
  assert.equal(r.ok, false);
});

test('expedição: caixa certa por NF e recusa NF com 2 volumes', async () => {
  const t = new FakeTiny();
  const nf = (id: number, q: number, vol = 1) => ({ id, numero: String(id), tipo: 'S', situacao: '6', qtdVolumes: vol, idFormaEnvio: 751664044,
    cliente: { nome: 'X', tipoPessoa: 'F' }, itens: [{ codigo: TEQ, quantidade: q }] });
  t.notas.set(1, nf(1, 3));
  t.notas.set(2, nf(2, 1));
  t.notas.set(3, nf(3, 2, 2));
  const r: any = await ferramenta('tiny_criar_expedicao').handler({ idsNotas: [1, 2, 3], confirmar: true }, t as any);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.agrupamentos[0].notas.map((n: any) => n.embalagem),
    ['Caixa de Transporte - 4 UN - QTZ 750', 'Caixa de Transporte - 1 UN - QTZ 750']);
  assert.equal(r.recusadas[0].id, 3);
});
