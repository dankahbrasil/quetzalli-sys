// Regras fiscais e de embalagem da Quetzalli, sem chamadas de rede.
// Tudo aqui é puro e testável; as ferramentas em ferramentas.ts usam estas funções.

export const FATOR_IPI = 1.195; // IPI 19,5% por fora

// SKU -> garrafas por unidade vendida. Kits entram aqui com a composição.
export const GARRAFAS_POR_SKU: Record<string, number> = {
  'PRD-QTZ-RTD-00750-001': 1, // Tequila & Maracujá
  'PRD-QTZ-RTD-00750-101': 1, // Vodka, Caju & Acerola
  'PRD-QTZ-RTD-00750-201': 1, // Gin, Morango & Graviola
  'PRD-QTZ-RTD-00750-301': 1, // Cachaça, Cambuci & Abacaxi
};

export type TamanhoCaixa = 1 | 2 | 4 | 6;

// Embalagens cadastradas no Tiny (ids lidos do agrupamento 3381, dez/2026).
export const EMBALAGENS: Record<TamanhoCaixa, {
  id: number; nome: string; largura: number; altura: number; comprimento: number; pesoBruto: number;
}> = {
  1: { id: 539037978, nome: 'Caixa de Transporte - 1 UN - QTZ 750', largura: 15, altura: 15, comprimento: 35, pesoBruto: 1.5 },
  2: { id: 605753534, nome: 'Caixa de Transporte - 2 UN - QTZ 750', largura: 24, altura: 35, comprimento: 15, pesoBruto: 3 },
  4: { id: 736760904, nome: 'Caixa de Transporte - 4 UN - QTZ 750', largura: 20, altura: 37, comprimento: 20, pesoBruto: 6 },
  6: { id: 539037979, nome: 'Caixa de Transporte - 6 UN - QTZ 750', largura: 25, altura: 35, comprimento: 18, pesoBruto: 9 },
};

export const DEPOSITO_PADRAO = 'Grupo K';
export const MAX_GARRAFAS_POR_CAIXA = 6;

// Formas de envio no Tiny (dez/2026).
export const FORMA_ENVIO = { OLIST: 751664044, CORREIOS: 538981228 } as const;
// Correios / SEDEX no Tiny, para pedidos que entraram com "Sedex 12" e vieram como Olist sem forma de frete.
export const CORREIOS_SEDEX = {
  transportador: { id: 543699600, nome: 'EMPRESA BRASILEIRA DE CORREIOS E TELEGRAFOS' },
  formaEnvio: { id: FORMA_ENVIO.CORREIOS, codigoV2: 'C' },
  formaFrete: { id: 756670844, nome: 'SEDEX' },
} as const;

/**
 * Correios emite uma etiqueta por NF: pedido acima de 6 garrafas é separado em várias NFs.
 * Olist Envios gera as etiquetas pela quantidade de volumes da expedição: NF única, vários volumes.
 * Outras formas de envio: decisão manual.
 */
export type ModoEnvio = 'correios' | 'olist' | 'outro';
export function modoEnvio(idFormaEnvio: unknown): ModoEnvio {
  const id = Number(idFormaEnvio);
  if (id === FORMA_ENVIO.CORREIOS) return 'correios';
  if (id === FORMA_ENVIO.OLIST) return 'olist';
  return 'outro';
}

/** Caixas de um envio Olist com várias caixas: 13 -> [6, 6, 1]; 12 -> [6, 6]. */
export function caixasDoEnvio(garrafas: number): TamanhoCaixa[] {
  return planoPartes(garrafas).map(caixaPara);
}

/** Envio Olist com mais de 6 garrafas só vai automático se todas as caixas forem do mesmo tamanho. */
/**
 * Olist Envios acima de 6 garrafas: NF única com caixas todas do mesmo tamanho (uma etiqueta por volume).
 * Usa o menor número de caixas (6 por caixa) e, nesse número, a menor caixa que comporte tudo:
 * 7 ou 8 = 2 de 4; 9 a 12 = 2 de 6; 13 a 18 = 3 de 6.
 */
export function volumesOlist(garrafas: number): { caixa: TamanhoCaixa; quantidade: number } | { erro: string } {
  if (!Number.isInteger(garrafas) || garrafas < 1) return { erro: `quantidade de garrafas inválida: ${garrafas}` };
  const quantidade = Math.ceil(garrafas / 6);
  const caixa = ([1, 2, 4, 6] as TamanhoCaixa[]).find(c => c * quantidade >= garrafas)!;
  return { caixa, quantidade };
}

/** Arredonda para centavos sem o erro de ponto flutuante (1.005 -> 1.01). */
export function r4(v: number): number {
  return Math.round((v + Number.EPSILON) * 10000) / 10000;
}

export function r2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

/** Valor do Shopify (com IPI embutido) para o valor do Tiny (sem IPI). */
export function semIpi(v: number): number {
  return r2(v / FATOR_IPI);
}

/** Total da NF que o Tiny calcula: (produtos + frete + outras - desconto) x 1,195. */
export function totalComIpi(p: { produtos: number; frete: number; outras: number; desconto: number }): number {
  return r2((p.produtos + p.frete + p.outras - p.desconto) * FATOR_IPI);
}

export function caixaPara(garrafas: number): TamanhoCaixa {
  if (!Number.isInteger(garrafas) || garrafas < 1) throw new Error(`Quantidade de garrafas inválida: ${garrafas}`);
  if (garrafas === 1) return 1;
  if (garrafas === 2) return 2;
  if (garrafas <= 4) return 4;
  if (garrafas <= 6) return 6;
  throw new Error(`${garrafas} garrafas não cabem numa caixa; separe o pedido`);
}

/** 13 -> [6, 6, 1]; 8 -> [6, 2]; 6 -> [6]. */
export function planoPartes(garrafas: number): number[] {
  if (!Number.isInteger(garrafas) || garrafas < 1) throw new Error(`Quantidade de garrafas inválida: ${garrafas}`);
  const partes: number[] = [];
  let resto = garrafas;
  while (resto > MAX_GARRAFAS_POR_CAIXA) {
    partes.push(MAX_GARRAFAS_POR_CAIXA);
    resto -= MAX_GARRAFAS_POR_CAIXA;
  }
  partes.push(resto);
  return partes;
}

export interface ItemValor {
  idProduto: number;
  sku: string;
  descricao: string;
  quantidade: number;
  valorUnitario: number;
}

export function contarGarrafas(itens: { sku: string; quantidade: number }[]): { garrafas: number; desconhecidos: string[] } {
  let garrafas = 0;
  const desconhecidos: string[] = [];
  for (const it of itens) {
    const n = GARRAFAS_POR_SKU[it.sku];
    if (n === undefined) desconhecidos.push(it.sku);
    else garrafas += n * it.quantidade;
  }
  return { garrafas, desconhecidos };
}

export function somaProdutos(itens: { quantidade: number; valorUnitario: number }[]): number {
  return r2(itens.reduce((s, i) => s + r2(i.quantidade * i.valorUnitario), 0));
}

// ---------------------------------------------------------------------------
// Endereço do Shopify -> campos do Tiny

export interface EnderecoSeparado { logradouro: string; numero: string; complemento: string; bairro: string }

const RE_NUMERO = /^(s\/?n|\d+[a-z]?(-\d+)?)$/i;

/**
 * address1 "Rua Tiradentes, 95" -> logradouro e número.
 * address2 "apto 11, Santa Terezinha" -> complemento (primeiro trecho) e bairro (último trecho).
 * Um address2 com um trecho só vira bairro (o checkout do Shopify da Quetzalli pede o bairro ali).
 */
export function separarEndereco(address1: string, address2: string | null | undefined): EnderecoSeparado {
  const a1 = (address1 || '').trim();
  let logradouro = a1;
  let numero = '';
  const virgula = a1.lastIndexOf(',');
  if (virgula >= 0 && RE_NUMERO.test(a1.slice(virgula + 1).trim())) {
    logradouro = a1.slice(0, virgula).trim();
    numero = a1.slice(virgula + 1).trim();
  } else {
    const m = a1.match(/^(.*?)[\s,]+(\d+[a-z]?)$/i);
    if (m) { logradouro = m[1].trim(); numero = m[2]; }
  }
  const trechos = (address2 || '').split(',').map(t => t.trim()).filter(Boolean);
  let complemento = '';
  let bairro = '';
  if (trechos.length === 1) bairro = trechos[0];
  if (trechos.length >= 2) {
    bairro = trechos[trechos.length - 1];
    complemento = trechos.slice(0, -1).join(', ');
  }
  // Bairro repetido dentro do complemento sai do complemento.
  if (bairro && complemento.toLowerCase().includes(bairro.toLowerCase())) {
    complemento = complemento.replace(new RegExp(escapar(bairro), 'i'), '').replace(/[\s,-]+$/, '').replace(/^[\s,-]+/, '').trim();
  }
  return { logradouro, numero: numero.toUpperCase() === 'SN' ? 'S/N' : numero, complemento, bairro };
}

function escapar(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Correção de preços (IPI somado por cima)

export type DiagnosticoTotal = 'correto' | 'ipi_por_cima' | 'nao_reconhecido';

/** Compara o total do Tiny com o pago no Shopify. */
export function diagnosticarTotal(totalTiny: number, valorShopify: number): DiagnosticoTotal {
  const dif = r2(valorShopify - totalTiny);
  if (dif >= 0 && dif <= 0.01) return 'correto';
  if (Math.abs(r2(totalTiny - valorShopify * FATOR_IPI)) <= 0.05) return 'ipi_por_cima';
  return 'nao_reconhecido';
}

export interface ValoresPedido {
  itens: ItemValor[];
  frete: number;
  desconto: number;
  outras: number;
}

export interface Correcao extends ValoresPedido {
  totalEstimado: number;
  ajusteCentavos: number; // quanto o desconto foi mexido para o total não passar do Shopify
}

/**
 * O pedido importado traz preço, frete, desconto e outras despesas com o IPI embutido
 * (valores do Shopify) e o Tiny soma 19,5% por cima. Divide tudo por 1,195 e acerta
 * os centavos no desconto para o total ficar igual ao Shopify ou até R$ 0,01 abaixo.
 */
export function montarCorrecao(atual: ValoresPedido, valorShopify: number): Correcao {
  const itens = atual.itens.map(i => ({ ...i, valorUnitario: semIpi(i.valorUnitario) }));
  const produtos = somaProdutos(itens);
  const frete = semIpi(atual.frete);
  const outras = semIpi(atual.outras);
  let desconto = semIpi(atual.desconto);
  const original = desconto;
  let total = totalComIpi({ produtos, frete, outras, desconto });
  for (let i = 0; i < 20 && total > valorShopify; i++) {
    desconto = r2(desconto + 0.01);
    total = totalComIpi({ produtos, frete, outras, desconto });
  }
  for (let i = 0; i < 20 && r2(valorShopify - total) > 0.01 && desconto >= 0.01; i++) {
    const tentativa = r2(desconto - 0.01);
    const t = totalComIpi({ produtos, frete, outras, desconto: tentativa });
    if (t > valorShopify) break;
    desconto = tentativa;
    total = t;
  }
  return { itens, frete, outras, desconto, totalEstimado: total, ajusteCentavos: r2(desconto - original) };
}

// ---------------------------------------------------------------------------
// Separação de pedidos acima de 6 garrafas

export interface Parte {
  indice: number; // 1..n
  garrafas: number;
  caixa: TamanhoCaixa;
  itens: ItemValor[];
  frete: number;
  outras: number;
  desconto: number;
  totalEstimado: number;
}

/**
 * Divide os itens em partes de até 6 garrafas (6 + 6 + ... + resto), mantendo o mesmo sabor
 * junto sempre que possível. Frete e outras despesas ficam na parte 1; o desconto é rateado
 * pelo valor dos produtos e o resíduo de centavos vai para a parte 1.
 * Só aceita itens de garrafa avulsa (1 garrafa por unidade).
 */
export function planoDesmembramento(v: ValoresPedido, valorShopify?: number): Parte[] {
  for (const it of v.itens) {
    if (GARRAFAS_POR_SKU[it.sku] !== 1) throw new Error(`SKU ${it.sku} não é garrafa avulsa; separação manual`);
  }
  const total = v.itens.reduce((s, i) => s + i.quantidade, 0);
  const tamanhos = planoPartes(total);
  // Fila de unidades, sabores com mais garrafas primeiro, para encher caixas com o mesmo sabor.
  const fila = [...v.itens].sort((a, b) => b.quantidade - a.quantidade);
  const restante = new Map(fila.map(i => [i.sku, i.quantidade]));
  const partes: Parte[] = tamanhos.map((g, k) => ({
    indice: k + 1, garrafas: g, caixa: caixaPara(g), itens: [], frete: 0, outras: 0, desconto: 0, totalEstimado: 0,
  }));
  for (const parte of partes) {
    let falta = parte.garrafas;
    // Primeiro um sabor que preencha a caixa inteira, depois o que sobrar em ordem.
    const inteiro = fila.find(i => (restante.get(i.sku) ?? 0) >= falta);
    const ordem = inteiro ? [inteiro, ...fila.filter(i => i !== inteiro)] : fila;
    for (const it of ordem) {
      if (falta === 0) break;
      const disp = restante.get(it.sku) ?? 0;
      if (disp === 0) continue;
      const q = Math.min(disp, falta);
      parte.itens.push({ ...it, quantidade: q });
      restante.set(it.sku, disp - q);
      falta -= q;
    }
  }
  const produtosTotal = somaProdutos(v.itens);
  let descontoDistribuido = 0;
  for (const p of partes) {
    if (p.indice === 1) continue;
    p.desconto = produtosTotal > 0 ? r2(v.desconto * somaProdutos(p.itens) / produtosTotal) : 0;
    descontoDistribuido = r2(descontoDistribuido + p.desconto);
  }
  partes[0].desconto = r2(v.desconto - descontoDistribuido);
  partes[0].frete = v.frete;
  partes[0].outras = v.outras;
  const recalcular = () => {
    for (const p of partes) {
      p.totalEstimado = totalComIpi({ produtos: somaProdutos(p.itens), frete: p.frete, outras: p.outras, desconto: p.desconto });
    }
  };
  recalcular();
  // O arredondamento por parte pode somar 1 ou 2 centavos acima do Shopify: tira da parte 1.
  if (valorShopify !== undefined) {
    for (let i = 0; i < 10; i++) {
      const soma = r2(partes.reduce((s, p) => s + p.totalEstimado, 0));
      if (soma <= valorShopify) break;
      partes[0].desconto = r2(partes[0].desconto + 0.01);
      recalcular();
    }
  }
  return partes;
}

/** Soma das partes deve ser igual ao Shopify ou até R$ 0,01 abaixo. */
export function somaConfere(totais: number[], valorShopify: number): boolean {
  const soma = r2(totais.reduce((s, t) => s + t, 0));
  const dif = r2(valorShopify - soma);
  return dif >= 0 && dif <= 0.01;
}

// ---------------------------------------------------------------------------
// Correção só pelo preço (API v3)

export interface CorrecaoPreco {
  itens: ItemValor[];
  totalEstimado: number;
}

/**
 * A API v3 só altera os itens do pedido (PUT /pedidos/{id}/itens); desconto, frete e outras
 * despesas ficam como vieram do Shopify. Então o preço absorve tudo: escala os preços para que
 * (produtos + frete + outras - desconto) x 1,195 dê o Shopify ou até R$ 0,01 abaixo. O que importa
 * é o valor da NF; o preço unitário deixa de ser Shopify / 1,195 quando há desconto ou frete.
 * Acerta os centavos em uma linha só; se não fechar, devolve erro (corrigir à mão).
 */
export function montarCorrecaoPreco(atual: ValoresPedido, valorShopify: number): CorrecaoPreco | { erro: string } {
  const { frete, outras, desconto } = atual;
  const somaAtual = somaProdutos(atual.itens);
  if (!(somaAtual > 0)) return { erro: 'pedido sem valor de produtos' };
  const total = (itens: ItemValor[]) => totalComIpi({ produtos: somaProdutos(itens), frete, outras, desconto });
  const ok = (t: number) => t <= valorShopify && r2(valorShopify - t) <= 0.01;
  const alvo = valorShopify / FATOR_IPI + desconto - frete - outras;
  if (!(alvo > 0)) return { erro: `desconto ${desconto} maior que o valor sem IPI; corrigir à mão` };
  const k = alvo / somaAtual;
  // Tenta preço com 2 casas; se não fechar, 4 casas (como no B2B): o total da linha
  // (qtd x preço, arredondado em centavos) fica ajustável de centavo em centavo.
  for (const [arred, passo, passos] of [[r2, 0.01, 50], [r4, 0.0001, 2000]] as const) {
    const base = atual.itens.map(i => ({ ...i, valorUnitario: arred(i.valorUnitario * k) }));
    if (ok(total(base))) return { itens: base, totalEstimado: total(base) };
    for (let d = 1; d <= passos; d++) {
      for (const sinal of [-1, 1]) {
        for (let j = 0; j < base.length; j++) {
          const it = base.map((x, n) => n === j ? { ...x, valorUnitario: arred(x.valorUnitario + sinal * d * passo) } : x);
          if (it[j].valorUnitario > 0 && ok(total(it))) return { itens: it, totalEstimado: total(it) };
        }
      }
    }
  }
  return { erro: 'preço não fecha com o Shopify em centavos; corrigir à mão' };
}
