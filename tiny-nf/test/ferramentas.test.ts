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
    if (v2.forma_envio === 'C') {
      p.transportador = { ...p.transportador, id: 543699600, formaEnvio: { id: 538981228, nome: 'Correios' },
        formaFrete: v2.forma_frete === 'SEDEX' ? { id: 756670844, nome: 'SEDEX' } : null };
    }
    p.valorTotalPedido = totalTiny(p);
  }
  chamadasItens: any[] = [];
  async atualizarItensPedido(id: number, itens: any[]) {
    this.chamadasItens.push(itens);
    const p = this.pedidos.get(id);
    p.itens = itens.map((x: any) => {
      const velho = p.itens.find((i: any) => i.produto.id === x.produto.id);
      return { ...velho, quantidade: x.quantidade, valorUnitario: x.valorUnitario };
    });
    p.valorTotalPedido = r2(totalTiny(p) + (this.desvio.shift() ?? 0));
  }
  desvio: number[] = [];
  contatoPropaga = true; chamadasContato: any[] = [];
  async atualizarContato(_id: number, corpo: any) {
    this.chamadasContato.push(corpo);
    if (this.contatoPropaga) for (const p of this.pedidos.values()) p.cliente.endereco = { ...p.cliente.endereco, ...corpo.endereco };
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

test('corrigir: prévia não altera nada e mantém desconto', async () => {
  const t = new FakeTiny(pedidoBase());
  const r: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 139.32 }, t as any);
  assert.equal(r.executado, false);
  assert.equal(r.previa, true);
  assert.equal(t.chamadasItens.length + t.chamadasV2.length, 0);
  assert.equal(r.mantidos.desconto, 15.48);
  assert.ok(r.totalEstimado <= 139.32 && r.totalEstimado >= 139.31, JSON.stringify(r));
});

test('corrigir: confirma pela v3 (itens), fecha com o Shopify e acerta parcela', async () => {
  const t = new FakeTiny(pedidoBase());
  const r: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 139.32, confirmar: true }, t as any);
  assert.equal(r.ok, true, JSON.stringify(r));
  const p = t.pedidos.get(1);
  assert.ok(p.valorTotalPedido <= 139.32 && p.valorTotalPedido >= 139.31);
  assert.equal(p.valorDesconto, 15.48);
  assert.equal(p.pagamento.parcelas[0].valor, p.valorTotalPedido);
  assert.equal(t.chamadasV2.length, 0);
});

test('corrigir: caso real #11148 (4 x 89,90, desconto 93,65) vira 79,05 e total 265,95', async () => {
  const t = new FakeTiny(pedidoBase({ itens: [{ produto: { id: 539004560, sku: TEQ, descricao: 'Tequila' }, quantidade: 4, valorUnitario: 89.9 }], valorDesconto: 93.65 }));
  const r: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 265.95, confirmar: true }, t as any);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.mudancas[0], { campo: `preço ${TEQ}`, de: 89.9, para: 79.05 });
  assert.equal(r.totalFinal, 265.95);
});

test('corrigir: endereço — forma é aceita; diferença real corrige o cadastro; depósito e Sedex bloqueiam', async () => {
  const t = new FakeTiny(pedidoBase());
  const r0: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 139.32, endereco: { numero: '25', bairro: 'CENTRO.' } }, t as any);
  assert.equal(r0.previa, true);
  assert.ok(!r0.mudancas.some((m: any) => m.campo.startsWith('endereço')), 'só forma: sem mudança de endereço');
  const r1: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 139.32, endereco: { complemento: 'apto 3' }, confirmar: true }, t as any);
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(t.chamadasContato[0].endereco.complemento, 'apto 3');
  assert.equal(t.chamadasContato[0].cpfCnpj, '000.000.000-00');
  const r2_: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 139.32, trocarParaSedex: true }, t as any);
  assert.equal(r2_.ok, false);
});

test('corrigir: cadastro atualizado mas pedido não recebe o endereço → parcial, preço intacto', async () => {
  const t = new FakeTiny(pedidoBase()); t.contatoPropaga = false;
  const r: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 139.32, endereco: { numero: '26' }, confirmar: true }, t as any);
  assert.equal(r.ok, false); assert.equal(r.executado, 'parcial');
  assert.equal(t.chamadasItens.length, 0);
});

test('corrigir: só endereço errado com total já certo corrige só o cadastro', async () => {
  const t = new FakeTiny(pedidoBase({ itens: [{ produto: { id: 539004560, sku: TEQ }, quantidade: 1, valorUnitario: 75.23 }], valorDesconto: 0 }));
  const r: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 89.9, endereco: { bairro: 'Vila Nova' }, confirmar: true }, t as any);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(t.chamadasItens.length, 0);
  assert.equal(r.mudancas.length, 1);
});

test('mesmoCampoEndereco: acento, caixa, pontuação e bairro cortado', async () => {
  const { mesmoCampoEndereco } = await import('../src/ferramentas.ts');
  assert.ok(mesmoCampoEndereco('bairro', 'Sumaré', 'Sumare'));
  assert.ok(mesmoCampoEndereco('complemento', 'trade center consultório luciana duran', 'trade center- consultório Luciana Duran'));
  assert.ok(mesmoCampoEndereco('bairro', 'Conjunto Habitacional Padre Ma', 'Conjunto Habitacional Padre Manoel da Nóbrega'));
  assert.ok(!mesmoCampoEndereco('bairro', 'Bom Fim', 'Rio Branco'));
  assert.ok(!mesmoCampoEndereco('numero', '415 121', '415'));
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

const CORREIOS = { id: 543699600, fretePorConta: 'R', formaEnvio: { id: 538981228, nome: 'Correios' }, formaFrete: { id: 756670844, nome: 'SEDEX' } };
const comGarrafas = (teq: number, cac: number, over: any = {}) => pedidoBase({ itens: [
  { produto: { id: 539004560, sku: TEQ, descricao: 'Tequila' }, quantidade: teq, valorUnitario: 75.23 },
  { produto: { id: 747142402, sku: CAC, descricao: 'Cachaça' }, quantidade: cac, valorUnitario: 54.31 },
].filter(i => i.quantidade > 0), valorDesconto: 0, ...over });

test('desmembrar: Olist não separa; 12 garrafas = 2 volumes de 6, 7 garrafas = 2 volumes de 4', async () => {
  const p12 = comGarrafas(12, 0); const t12 = new FakeTiny(p12);
  const r12: any = await ferramenta('tiny_desmembrar_pedido').handler({ idPedido: 1, valorShopify: p12.valorTotalPedido, confirmar: true }, t12 as any);
  assert.equal(r12.nadaAFazer, true, JSON.stringify(r12));
  assert.match(r12.observacao, /2 volumes \(caixa de 6\)/);
  assert.equal(t12.chamadasV2.length, 0);
  const p7 = comGarrafas(5, 2);
  const r7: any = await ferramenta('tiny_desmembrar_pedido').handler({ idPedido: 1, valorShopify: p7.valorTotalPedido }, new FakeTiny(p7) as any);
  assert.equal(r7.nadaAFazer, true, JSON.stringify(r7));
  assert.match(r7.observacao, /2 volumes \(caixa de 4\)/);
});

test('desmembrar: forma de envio que não é Correios nem Olist é manual', async () => {
  const p = comGarrafas(8, 0, { transportador: { id: 1, formaEnvio: { id: 716251699, nome: 'Lalamove' } } });
  const r: any = await ferramenta('tiny_desmembrar_pedido').handler({ idPedido: 1, valorShopify: p.valorTotalPedido }, new FakeTiny(p) as any);
  assert.equal(r.ok, false);
  assert.match(r.erro, /Lalamove/);
});

test('desmembrar: Correios com 8 garrafas viram 6 + 2 e a soma fecha', async () => {
  const p = pedidoBase({ transportador: CORREIOS, itens: [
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

test('expedição: Olist com 12 garrafas = 2 volumes; Correios com 8 garrafas é recusada', async () => {
  const t = new FakeTiny();
  t.notas.set(1, { id: 1, numero: '1', tipo: 'S', situacao: '6', qtdVolumes: 1, idFormaEnvio: 751664044,
    cliente: { nome: 'X', tipoPessoa: 'F' }, itens: [{ codigo: TEQ, quantidade: 12 }] });
  t.notas.set(2, { id: 2, numero: '2', tipo: 'S', situacao: '6', qtdVolumes: 1, idFormaEnvio: 538981228,
    cliente: { nome: 'Y', tipoPessoa: 'F' }, itens: [{ codigo: TEQ, quantidade: 8 }] });
  const r: any = await ferramenta('tiny_criar_expedicao').handler({ idsNotas: [1, 2], confirmar: true }, t as any);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.agrupamentos[0].notas[0], { nf: '1', embalagem: 'Caixa de Transporte - 6 UN - QTZ 750', volumes: 2 });
  assert.equal(t.ags.get(r.agrupamentos[0].idAgrupamento).expedicoes[0].volume.quantidadeVolumes, 2);
  assert.match(r.recusadas[0].motivo, /devia ter sido separado/);
});

import { pedidoParaXml } from '../src/tiny.ts';
test('pedido.alterar recebe XML com listas repetidas, escape e sem campos vazios', () => {
  const xml = pedidoParaXml({
    cliente: { nome: 'A & B <x>', ie: undefined, atualizar_cliente: 'N' },
    itens: [{ item: { codigo: 'S1', valor_unitario: '75.23' } }, { item: { codigo: 'S2', valor_unitario: '1.00' } }],
    marcadores: [],
    valor_desconto: '78.37', obs: '', vendedor: null,
  });
  assert.equal(xml, '<?xml version="1.0" encoding="UTF-8"?><pedido><cliente><nome>A &amp; B &lt;x&gt;</nome>'
    + '<atualizar_cliente>N</atualizar_cliente></cliente><itens><item><codigo>S1</codigo><valor_unitario>75.23</valor_unitario></item>'
    + '<item><codigo>S2</codigo><valor_unitario>1.00</valor_unitario></item></itens><marcadores></marcadores>'
    + '<valor_desconto>78.37</valor_desconto><obs></obs></pedido>');
});

test('corrigir: Tiny arredonda diferente (-0,02) e a ferramenta faz ajuste fino até fechar', async () => {
  const t = new FakeTiny(pedidoBase());
  t.desvio = [-0.02];
  const r: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 139.32, confirmar: true }, t as any);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.mudancas.some((m: any) => m.campo.startsWith('ajuste fino')));
  assert.ok(r.totalFinal <= 139.32 && r.totalFinal >= 139.31);
});

test('corrigir: pedido já corrigido a 0,02 do Shopify (caso #11083) aceita ajuste fino', async () => {
  const p = pedidoBase({ itens: [
    { produto: { id: 539004560, sku: TEQ, descricao: 'T' }, quantidade: 2, valorUnitario: 78.89 },
    { produto: { id: 747142402, sku: CAC, descricao: 'C' }, quantidade: 1, valorUnitario: 56.96 },
  ], valorDesconto: 77.38 });
  const S = r2(p.valorTotalPedido + 0.02);
  const r: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: S, confirmar: true }, new FakeTiny(p) as any);
  assert.equal(r.ok, true, JSON.stringify(r));
});

test('corrigir: ajuste fino troca de linha quando o total não se mexe', async () => {
  const t = new FakeTiny(pedidoBase());
  t.desvio = [-0.02, -0.02 - 0.012, 0];  // 1ª gravação -0,02; 2ª "não mexe"; 3ª normal
  const r: any = await ferramenta('tiny_corrigir_pedido_b2c').handler({ idPedido: 1, valorShopify: 139.32, confirmar: true }, t as any);
  assert.equal(r.ok, true, JSON.stringify(r));
});

test('marcar pedidos: prévia, marca e não repete', async () => {
  const p = pedidoBase(); p.marcadores = [{ descricao: 'Corrigir - volume' }];
  const t: any = new FakeTiny(p); t.marcados = [];
  t.criarMarcadores = async (id: number, d: string[]) => { t.marcados.push([id, ...d]); };
  const f = ferramenta('tiny_marcar_pedidos');
  const prev: any = await f.handler({ pedidos: [{ idPedido: 1, marcador: 'Corrigir - endereço' }] }, t);
  assert.equal(prev.previa, true); assert.equal(t.marcados.length, 0);
  const r: any = await f.handler({ pedidos: [{ idPedido: 1, marcador: 'Corrigir - endereço' }, { idPedido: 1, marcador: 'Corrigir - volume' }], confirmar: true }, t);
  assert.equal(r.ok, true); assert.deepEqual(t.marcados, [[1, 'Corrigir - endereço']]);
});
