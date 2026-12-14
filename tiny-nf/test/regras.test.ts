import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  caixaPara, contarGarrafas, modoEnvio, volumesOlist, diagnosticarTotal, montarCorrecao, planoDesmembramento, planoPartes,
  r2, separarEndereco, semIpi, somaConfere, somaProdutos, type ItemValor,
} from '../src/regras.ts';

const TEQ = 'PRD-QTZ-RTD-00750-001';
const VOD = 'PRD-QTZ-RTD-00750-101';
const GIN = 'PRD-QTZ-RTD-00750-201';
const CAC = 'PRD-QTZ-RTD-00750-301';
const item = (sku: string, quantidade: number, valorUnitario: number): ItemValor =>
  ({ idProduto: 1, sku, descricao: sku, quantidade, valorUnitario });

test('preço do site para o Tiny', () => {
  assert.equal(semIpi(89.9), 75.23);
  assert.equal(semIpi(64.9), 54.31);
  assert.equal(semIpi(112.35), 94.02);
});

test('caixas e partes', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(caixaPara), [1, 2, 4, 4, 6, 6]);
  assert.throws(() => caixaPara(7));
  assert.deepEqual(planoPartes(8), [6, 2]);
  assert.deepEqual(planoPartes(10), [6, 4]);
  assert.deepEqual(planoPartes(13), [6, 6, 1]);
  assert.deepEqual(planoPartes(16), [6, 6, 4]);
  assert.deepEqual(planoPartes(6), [6]);
});

test('diagnóstico do total', () => {
  assert.equal(diagnosticarTotal(166.49, 139.32), 'ipi_por_cima'); // pedido 9736 / #11147
  assert.equal(diagnosticarTotal(139.32, 139.32), 'correto');
  assert.equal(diagnosticarTotal(139.31, 139.32), 'correto');
  assert.equal(diagnosticarTotal(139.33, 139.32), 'nao_reconhecido');
  assert.equal(diagnosticarTotal(150, 139.32), 'nao_reconhecido');
});

// Casos reais do Tiny em 13/12/2026 (total Tiny com IPI por cima x total pago no Shopify).
const casos = [
  { nome: '#11147', itens: [item(TEQ, 1, 89.9), item(CAC, 1, 64.9)], frete: 0, desconto: 15.48, tiny: 166.49, shopify: 139.32 },
  { nome: '#11141', itens: [item(TEQ, 1, 89.9), item(CAC, 1, 64.9)], frete: 32.44, desconto: 56.46, tiny: 156.28, shopify: 130.78 },
  { nome: '#11140', itens: [item(TEQ, 6, 89.9)], frete: 0, desconto: 161.82, tiny: 451.21, shopify: 377.58 },
  { nome: '#11134', itens: [item(TEQ, 4, 89.9), item(VOD, 1, 64.9), item(CAC, 1, 64.9)], frete: 0, desconto: 146.82, tiny: 409.39, shopify: 342.58 },
  { nome: '#11126', itens: [item(TEQ, 2, 89.9)], frete: 48.87, desconto: 72.03, tiny: 187.18, shopify: 156.64 },
];

for (const c of casos) {
  test(`correção ${c.nome} fecha com o Shopify`, () => {
    assert.equal(diagnosticarTotal(c.tiny, c.shopify), 'ipi_por_cima');
    const k = montarCorrecao({ itens: c.itens, frete: c.frete, desconto: c.desconto, outras: 0 }, c.shopify);
    const dif = r2(c.shopify - k.totalEstimado);
    assert.ok(dif >= 0 && dif <= 0.01, `total ${k.totalEstimado} x Shopify ${c.shopify}`);
    assert.ok(Math.abs(k.ajusteCentavos) <= 0.02, `ajuste ${k.ajusteCentavos}`);
    for (const it of k.itens) assert.ok([75.23, 54.31].includes(it.valorUnitario));
  });
}

test('endereço do Shopify', () => {
  assert.deepEqual(separarEndereco('Rua Tiradentes, 95', 'apto 11, Santa Terezinha'),
    { logradouro: 'Rua Tiradentes', numero: '95', complemento: 'apto 11', bairro: 'Santa Terezinha' });
  assert.deepEqual(separarEndereco('Avenida Wallace Simonsen 1714', 'casa 85, Nova Petrópolis'),
    { logradouro: 'Avenida Wallace Simonsen', numero: '1714', complemento: 'casa 85', bairro: 'Nova Petrópolis' });
  assert.deepEqual(separarEndereco('Rua Ordenações, 25', 'Vila Carrão'),
    { logradouro: 'Rua Ordenações', numero: '25', complemento: '', bairro: 'Vila Carrão' });
  assert.deepEqual(separarEndereco('Rua X, s/n', 'bloco b apto 252 Cidade Mãe do Céu, Cidade Mãe do Céu'),
    { logradouro: 'Rua X', numero: 's/n', complemento: 'bloco b apto 252', bairro: 'Cidade Mãe do Céu' });
});

test('garrafas e SKU desconhecido', () => {
  assert.deepEqual(contarGarrafas([{ sku: TEQ, quantidade: 4 }, { sku: CAC, quantidade: 2 }]), { garrafas: 6, desconhecidos: [] });
  assert.deepEqual(contarGarrafas([{ sku: 'KIT-X', quantidade: 1 }]).desconhecidos, ['KIT-X']);
});

test('separação de 13 garrafas: 6 + 6 + 1, mesmo sabor junto e soma fecha', () => {
  const itens = [item(TEQ, 8, 75.23), item(GIN, 4, 54.31), item(CAC, 1, 54.31)];
  const frete = 20.1, desconto = 120.55;
  const shopify = r2((somaProdutos(itens) + frete - desconto) * 1.195);
  const partes = planoDesmembramento({ itens, frete, desconto, outras: 0 }, shopify);
  assert.deepEqual(partes.map(p => p.garrafas), [6, 6, 1]);
  assert.deepEqual(partes.map(p => p.caixa), [6, 6, 1]);
  assert.deepEqual(partes[0].itens.map(i => [i.sku, i.quantidade]), [[TEQ, 6]]);
  assert.equal(partes[0].frete, frete);
  assert.equal(partes[1].frete, 0);
  // O desconto total pode subir 1 ou 2 centavos para a soma das partes não passar do Shopify.
  const descontoPartes = r2(partes.reduce((s, p) => s + p.desconto, 0));
  assert.ok(descontoPartes >= desconto && descontoPartes <= r2(desconto + 0.02), `desconto ${descontoPartes}`);
  assert.ok(somaConfere(partes.map(p => p.totalEstimado), shopify));
  for (const p of partes) assert.ok(p.itens.reduce((s, i) => s + i.quantidade, 0) <= 6);
});

test('separação recusa kit', () => {
  assert.throws(() => planoDesmembramento({ itens: [item('KIT-X', 2, 10)], frete: 0, desconto: 0, outras: 0 }));
});

test('modo de envio e volumes Olist', () => {
  assert.equal(modoEnvio(538981228), 'correios');
  assert.equal(modoEnvio('751664044'), 'olist');
  assert.equal(modoEnvio(716251699), 'outro');
  assert.deepEqual(volumesOlist(12), { caixa: 6, quantidade: 2 });
  assert.deepEqual(volumesOlist(18), { caixa: 6, quantidade: 3 });
  assert.deepEqual(volumesOlist(7), { caixa: 4, quantidade: 2 });
  assert.deepEqual(volumesOlist(8), { caixa: 4, quantidade: 2 });
  assert.deepEqual(volumesOlist(9), { caixa: 6, quantidade: 2 });
  assert.deepEqual(volumesOlist(10), { caixa: 6, quantidade: 2 });
  assert.deepEqual(volumesOlist(13), { caixa: 6, quantidade: 3 });
  assert.deepEqual(volumesOlist(4), { caixa: 4, quantidade: 1 });
});

import { montarCorrecaoPreco, totalComIpi as _tot, somaProdutos as _soma } from '../src/regras.ts';
test('correção por preço com 4 casas fecha em centavos com quantidades 2 a 6 (varredura)', () => {
  let falhas = 0, casos = 0;
  for (const q1 of [1, 2, 3, 4, 5, 6]) for (const q2 of [0, 1, 2, 3]) for (const desc of [0, 9.9, 15.48, 31.17, 93.65]) for (const frete of [0, 8.68, 15]) {
    const itens = [{ idProduto: 1, sku: 'A', descricao: '', quantidade: q1, valorUnitario: 89.9 }];
    if (q2) itens.push({ idProduto: 2, sku: 'B', descricao: '', quantidade: q2, valorUnitario: 64.9 });
    const bruto = _soma(itens) + frete - desc;
    for (const S of [Math.round(bruto * 100) / 100, Math.round((bruto - 0.37) * 100) / 100]) {
      casos++;
      const r: any = montarCorrecaoPreco({ itens, frete, outras: 0, desconto: desc }, S);
      if ('erro' in r) { falhas++; continue; }
      const t = _tot({ produtos: _soma(r.itens), frete, outras: 0, desconto: desc });
      assert.ok(t <= S && Math.round((S - t) * 100) <= 1, `S=${S} t=${t}`);
      assert.equal(r.totalEstimado, t);
    }
  }
  assert.equal(falhas, 0, `${falhas} de ${casos} não fecharam`);
});
