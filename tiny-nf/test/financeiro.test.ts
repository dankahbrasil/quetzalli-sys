// Testa tiny_baixar_contas_receber contra um Tiny simulado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ferramentas } from '../src/ferramentas.ts';
import { dataBaixa } from '../src/financeiro.ts';

const baixar = ferramentas.find(f => f.name === 'tiny_baixar_contas_receber')!;

class FakeTiny {
  contas = new Map<number, any>();
  posts: any[] = [];
  falharPost = new Set<number>();
  constructor(...cs: any[]) { for (const c of cs) this.contas.set(c.id, c); }
  async obterContaReceber(id: number) {
    const c = this.contas.get(id);
    if (!c) throw new Error('HTTP 404');
    return structuredClone(c);
  }
  async baixarContaReceber(id: number, corpo: any) {
    if (this.falharPost.has(id)) throw new Error('Tiny v3 POST: HTTP 400 período fechado');
    this.posts.push({ id, corpo });
    const c = this.contas.get(id);
    c.saldo = Math.round((c.saldo - corpo.valorPago) * 100) / 100;
    c.situacao = c.saldo <= 0 ? 'pago' : 'parcial';
    c.dataLiquidacao = '2026-11-19';
    return { ok: true };
  }
}

const conta = (id: number, valor: number, over: any = {}) => ({
  id, situacao: 'aberto', valor, saldo: valor, dataVencimento: '2026-11-30', numeroDocumento: `0${id}/01`,
  historico: `Ref. a NF nº ${id}`, cliente: { nome: 'Cliente PJ' }, ...over,
});

test('dataBaixa aceita dd/mm/aaaa e aaaa-mm-dd, recusa inválida e futura', () => {
  const hoje = new Date('2026-12-14T12:00:00Z');
  assert.deepEqual(dataBaixa('19/11/2026', hoje), { data: '19/11/2026' });
  assert.deepEqual(dataBaixa('2026-11-19', hoje), { data: '19/11/2026' });
  assert.ok('erro' in dataBaixa('31/11/2026', hoje));
  assert.ok('erro' in dataBaixa('20/12/2026', hoje));
  assert.ok('erro' in dataBaixa('19-11-2026', hoje));
});

test('prévia não grava e bloqueia conta paga, sem data e valor acima do saldo', async () => {
  const t = new FakeTiny(conta(1, 12600), conta(2, 500, { situacao: 'pago', saldo: 0 }), conta(3, 100), conta(4, 200));
  const out: any = await baixar.handler({
    contas: [{ id: 1, data: '19/11/2026' }, { id: 2, data: '19/11/2026' }, { id: 3 }, { id: 4, data: '01/12/2026', valorPago: 250 }],
  }, t as any);
  assert.equal(out.previa, true);
  assert.equal(t.posts.length, 0);
  assert.equal(out.resumo.prontas, 1);
  assert.equal(out.resumo.totalBaixa, 12600);
  assert.match(out.contas[1].bloqueio, /situação "pago"/);
  assert.match(out.contas[2].bloqueio, /falta a data/);
  assert.match(out.contas[3].bloqueio, /maior que o saldo/);
  assert.equal(out.contas[0]._corpo, undefined);
});

test('confirmar baixa total e parcial, relê e confere; erro de uma não para as outras', async () => {
  const t = new FakeTiny(conta(1, 3608.9), conta(2, 1000), conta(3, 50));
  t.falharPost.add(3);
  const out: any = await baixar.handler({
    data: '2026-11-19', historico: 'Recebido via PIX',
    contas: [{ id: 1 }, { id: 2, valorPago: 400, data: '20/11/2026' }, { id: 3 }],
    idContaDestino: 99, confirmar: true,
  }, t as any);
  assert.equal(out.executado, true);
  assert.deepEqual(t.posts[0], { id: 1, corpo: { data: '19/11/2026', valorPago: 3608.9, historico: 'Recebido via PIX', contaDestino: { id: 99 } } });
  assert.equal(t.posts[1].corpo.data, '20/11/2026');
  assert.equal(out.contas[0].verificacao, 'ok');
  assert.equal(out.contas[0].depois.situacao, 'pago');
  assert.equal(out.contas[1].baixa.tipo, 'parcial');
  assert.equal(out.contas[1].verificacao, 'ok');
  assert.equal(out.contas[2].executado, false);
  assert.match(out.contas[2].erro, /período fechado/);
  assert.deepEqual(out.resumo, { baixadas: 2, comDivergencia: 0, naoBaixadas: 1, totalBaixado: 4008.9 });
});

test('recusa lista vazia, id repetido e mais de 50', async () => {
  const t = new FakeTiny();
  assert.ok(((await baixar.handler({ contas: [] }, t as any)) as any).erro);
  assert.ok(((await baixar.handler({ contas: [{ id: 1 }, { id: 1 }] }, t as any)) as any).erro);
  const muitas = Array.from({ length: 51 }, (_, i) => ({ id: i + 1 }));
  assert.ok(((await baixar.handler({ contas: muitas }, t as any)) as any).erro);
});
