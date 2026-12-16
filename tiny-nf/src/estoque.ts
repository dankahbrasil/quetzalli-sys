// Entrada de NF, cadastro e custo de produtos da Quetzalli.
// Mesmo padrão das outras ferramentas: sem `confirmar: true` só mostram a prévia.
//
//   tiny_lancar_nf_entrada  lança no estoque uma NF de compra, ou um lote de industrialização
//                           (NF de retorno 1902 + NF de industrialização 1124): baixa o consumo do
//                           depósito BB, dá entrada no produto acabado com o custo do lote e
//                           registra o custo. Alerta desvio de custo acima de 10%.
//   tiny_criar_produto      cria produto com SKU no padrão TIPO-MARCA-FAMILIA-VOLUME-SEQ
//   tiny_atualizar_produto  muda SKU, descrição, categoria ou unidade de um produto
//   tiny_auditar_cadastro   aponta SKU fora do padrão, sem categoria, duplicado e custo zerado

import { r2, r4 } from './regras.ts';
import type { Tiny } from './tiny.ts';
import type { Ferramenta } from './ferramentas.ts';
import { CATEGORIAS, DEPOSITOS, FORNECEDORES, soDigitos } from './depara.ts';

export const LIMITE_DESVIO = 0.10;

// ---------------------------------------------------------------------------
// Regras puras

export type ClasseCfop = 'compra' | 'compra_entrega_industrializador' | 'retorno_consumo' | 'retorno_nao_aplicado' | 'industrializacao' | 'outra';

export function classificarCfop(cfop: unknown): ClasseCfop {
  const c = soDigitos(cfop);
  const fim = c.slice(1);
  if (!['1', '2', '3'].includes(c[0] ?? '')) return 'outra';
  if (fim === '122') return 'compra_entrega_industrializador';
  if (['101', '102', '403', '401'].includes(fim)) return 'compra';
  if (fim === '902') return 'retorno_consumo';
  if (fim === '903') return 'retorno_nao_aplicado';
  if (['124', '125'].includes(fim)) return 'industrializacao';
  return 'outra';
}

/** Prefixos de SKU: tipo do produto no Tiny e categoria padrão. */
export const PREFIXOS: Record<string, { tipo: 'M' | 'F' | 'S' | 'K'; categoria?: number; nome: string }> = {
  MPA: { tipo: 'M', categoria: CATEGORIAS.MATERIA_PRIMA, nome: 'matéria-prima' },
  EMB: { tipo: 'M', categoria: CATEGORIAS.EMBALAGEM, nome: 'embalagem' },
  PRD: { tipo: 'F', categoria: CATEGORIAS.QUETZALLI, nome: 'produto acabado' },
  PDT: { tipo: 'S', categoria: CATEGORIAS.OUTROS_QTZ, nome: 'revenda / brinde' },
  ATV: { tipo: 'S', nome: 'ativação' },
  IND: { tipo: 'M', nome: 'serviço de industrialização' },
};

const RE_SKU = /^([A-Z]{3})-([A-Z]{3})-([A-Z]{3})-(\d{5})-(\d{3})(?:-\d+)?$/;
const RE_KIT = /^PRD-KIT-[A-Z]{3}-\d{5}-\d{3}(?:-\d+)?$/;

export function skuValido(sku: unknown): boolean {
  const s = String(sku ?? '');
  if (RE_KIT.test(s)) return true;
  const m = RE_SKU.exec(s);
  return !!m && m[1] in PREFIXOS;
}

export function montarSku(prefixo: string, marca: string, familia: string, volume: number, seq: number): string {
  return `${prefixo}-${marca}-${familia}-${String(Math.round(volume)).padStart(5, '0')}-${String(seq).padStart(3, '0')}`;
}

/** Próxima sequência livre (001, 002...) para prefixo-marca-familia-volume. */
export function proximaSequencia(base: string, existentes: string[]): number {
  let max = 0;
  for (const s of existentes) {
    if (!s?.startsWith(base + '-')) continue;
    const n = Number(s.slice(base.length + 1, base.length + 4));
    if (Number.isFinite(n) && n > max && n < 100) max = n; // 1xx, 2xx... são séries de sabor/versão
  }
  return max + 1;
}

/** Desvio relativo; null quando a referência é zero (custo sem histórico). */
export function desvio(novo: number, referencia: number): number | null {
  if (!(referencia > 0)) return null;
  return (novo - referencia) / referencia;
}

const UNIDADES: Record<string, string> = { L: 'LT', LT: 'LT', LTS: 'LT', KG: 'KG', UN: 'UN', UND: 'UN', UNI: 'UN', UNID: 'UN', CX: 'CX', PC: 'PC', PT: 'PT' };
export function mesmaUnidade(a: unknown, b: unknown): boolean {
  const n = (v: unknown) => { const s = String(v ?? '').trim().toUpperCase(); return UNIDADES[s] ?? s; };
  return n(a) === n(b);
}

export interface ItemNF {
  indice: number;
  codigo: string;
  descricao: string;
  cfop: string;
  quantidade: number;
  unidade: string;
  valorTotal: number;
  idProduto: number;
}

export function itensDaNota(n: any): ItemNF[] {
  return (n?.itens ?? []).map((i: any, k: number) => ({
    indice: k + 1,
    codigo: String(i.codigo ?? ''),
    descricao: String(i.descricao ?? ''),
    cfop: soDigitos(i.cfop),
    quantidade: Number(i.quantidade ?? 0),
    unidade: String(i.unidade ?? ''),
    valorTotal: r2(Number(i.valorTotal ?? Number(i.quantidade) * Number(i.valorUnitario))),
    idProduto: Number(i.idProduto ?? i.produto?.id ?? 0),
  }));
}

export interface Vinculo { indice?: number; codigo?: string; idProduto: number }

/** Resolve o produto de cada item: vínculo informado > vínculo da NF > de/para do fornecedor. */
export function resolverItem(item: ItemNF, cnpjFornecedor: string, vinculos: Vinculo[] = []):
  { idProduto: number; origem: string } | { pendente: string; opcoes?: number[] } {
  const v = vinculos.find(x => (x.indice !== undefined && x.indice === item.indice) || (x.codigo && x.codigo === item.codigo));
  if (v) return { idProduto: Number(v.idProduto), origem: 'vínculo informado' };
  if (item.idProduto > 0) return { idProduto: item.idProduto, origem: 'vínculo da NF' };
  const dp = FORNECEDORES[cnpjFornecedor]?.codigos[item.codigo];
  if (Array.isArray(dp)) return { pendente: `código ${item.codigo} é ambíguo: escolha o produto em vinculos`, opcoes: dp };
  if (dp) return { idProduto: dp, origem: 'de/para do fornecedor' };
  return { pendente: `código ${item.codigo} sem produto: vincule (vinculos) ou crie com tiny_criar_produto` };
}

/** Custo do lote: tudo do retorno (1902) + tudo da industrialização (1124), menos o ICMS recuperável. */
export function custoDoLote(retorno: ItemNF[], industrializacao: ItemNF[], icmsRecuperavel: number, quantidade: number) {
  const insumos = r2(retorno.reduce((s, i) => s + i.valorTotal, 0));
  const servico = r2(industrializacao.reduce((s, i) => s + i.valorTotal, 0));
  const total = r2(insumos + servico - icmsRecuperavel);
  return { insumos, industrializacao: servico, icmsRecuperavel: r2(icmsRecuperavel), total, unitario: quantidade > 0 ? r4(total / quantidade) : 0 };
}

// ---------------------------------------------------------------------------
// Apoio com o Tiny

const TAG = (n: any) => `[QTZ-ENTRADA NF ${n.numero}/${n.serie} ${soDigitos(n.cliente?.cpfCnpj)}]`;

async function jaLancado(tiny: Tiny, idProduto: number, nota: any): Promise<string | null> {
  const ini = String(nota.dataEmissao ?? '').slice(0, 10) || '2019-01-01';
  const hoje = new Date().toISOString().slice(0, 10);
  let r: any;
  try { r = await tiny.logsEstoque(idProduto, { dataInicio: ini, dataFim: hoje, limit: 100 }); }
  catch { return null; }
  const tag = TAG(nota);
  const achou = (r?.itens ?? []).find((l: any) =>
    String(l.observacao ?? '').includes(tag) || (Number(l.idOrigem) === Number(nota.id) && l.objOrigem === 'notafiscal'));
  return achou ? `já tem lançamento desta NF (movimento ${achou.id} de ${achou.data})` : null;
}

async function produtoResumo(tiny: Tiny, id: number) {
  const p: any = await tiny.obterProduto(id);
  return {
    id, sku: p.sku ?? p.codigo, descricao: p.descricao, tipo: p.tipo, unidade: p.unidade, situacao: p.situacao,
    precoCusto: Number(p.precos?.precoCusto ?? 0), custoMedio: Number(p.precos?.precoCustoMedio ?? 0),
  };
}

function saldoDeposito(est: any, idDeposito: number): number {
  return Number((est?.depositos ?? []).find((d: any) => Number(d.id) === idDeposito)?.saldo ?? 0);
}

// ---------------------------------------------------------------------------
// tiny_lancar_nf_entrada

interface Movimento {
  idProduto: number; sku: string; descricao: string; tipo: 'E' | 'S'; deposito: number;
  quantidade: number; precoUnitario: number; origem: string; item?: number; alerta?: string; bloqueio?: string;
}

async function lancarNfEntrada(args: any, tiny: Tiny) {
  const confirmar = args?.confirmar === true;
  const vinculos: Vinculo[] = Array.isArray(args?.vinculos) ? args.vinculos : [];
  const lote = !!(args?.idNotaRetorno || args?.idNotaIndustrializacao);
  if (lote && !(args?.idNotaRetorno && args?.idNotaIndustrializacao)) {
    return { erro: 'Lote de industrialização precisa das duas NFs: idNotaRetorno (1902) e idNotaIndustrializacao (1124).' };
  }
  if (!lote && !args?.idNota) return { erro: 'Informe idNota (compra) ou idNotaRetorno + idNotaIndustrializacao (lote).' };

  const notas: any[] = lote
    ? [await tiny.obterNota(Number(args.idNotaRetorno)), await tiny.obterNota(Number(args.idNotaIndustrializacao))]
    : [await tiny.obterNota(Number(args.idNota))];
  for (const n of notas) if (n?.tipo !== 'E') return { erro: `NF ${n?.numero} não é de entrada` };

  const movimentos: Movimento[] = [];
  const pendencias: any[] = [];
  const alertas: string[] = [];
  const cache = new Map<number, any>();
  const prod = async (id: number) => { if (!cache.has(id)) cache.set(id, await produtoResumo(tiny, id)); return cache.get(id); };

  const resolver = async (item: ItemNF, nota: any) => {
    const r = resolverItem(item, soDigitos(nota.cliente?.cpfCnpj), vinculos);
    if ('pendente' in r) {
      const opcoes = r.opcoes ? await Promise.all(r.opcoes.map(async id => { const p = await prod(id); return { idProduto: id, sku: p.sku, descricao: p.descricao }; })) : undefined;
      pendencias.push({ nf: nota.numero, item: item.indice, codigo: item.codigo, descricao: item.descricao, motivo: r.pendente, opcoes });
      return null;
    }
    const p = await prod(r.idProduto);
    if (!mesmaUnidade(item.unidade, p.unidade)) {
      pendencias.push({ nf: nota.numero, item: item.indice, codigo: item.codigo, descricao: item.descricao,
        motivo: `unidade da NF (${item.unidade}) diferente do cadastro de ${p.sku} (${p.unidade})` });
      return null;
    }
    return { p, origem: r.origem };
  };

  let resumoLote: any = null;

  if (!lote) {
    const nota = notas[0];
    for (const item of itensDaNota(nota)) {
      const classe = classificarCfop(item.cfop);
      if (classe !== 'compra' && classe !== 'compra_entrega_industrializador') {
        pendencias.push({ nf: nota.numero, item: item.indice, descricao: item.descricao, motivo: `CFOP ${item.cfop} (${classe}) não é compra: lançar por outro caminho` });
        continue;
      }
      const r = await resolver(item, nota);
      if (!r) continue;
      const deposito = Number(args?.idDeposito) || (classe === 'compra_entrega_industrializador' ? DEPOSITOS.BB_FABRICA : DEPOSITOS.CONSOLACAO);
      const preco = r4(item.valorTotal / item.quantidade);
      const d = desvio(preco, r.p.custoMedio);
      const mov: Movimento = { idProduto: r.p.id, sku: r.p.sku, descricao: r.p.descricao, tipo: 'E', deposito,
        quantidade: item.quantidade, precoUnitario: preco, origem: r.origem, item: item.indice };
      if (d !== null && Math.abs(d) > LIMITE_DESVIO) mov.alerta = `preço ${preco.toFixed(4)} está ${(d * 100).toFixed(0)}% do custo médio ${r.p.custoMedio.toFixed(4)}`;
      movimentos.push(mov);
    }
  } else {
    const [nRet, nInd] = notas;
    const itensRet = itensDaNota(nRet);
    const itensInd = itensDaNota(nInd);
    if (itensRet.some(i => classificarCfop(i.cfop) !== 'retorno_consumo')) {
      return { erro: `NF ${nRet.numero} tem item que não é retorno de industrialização (1902/2902)` };
    }
    if (itensInd.some(i => classificarCfop(i.cfop) !== 'industrializacao')) {
      return { erro: `NF ${nInd.numero} tem item que não é industrialização (1124/2124)` };
    }
    // consumo: sai do depósito BB pelo valor do retorno
    for (const item of itensRet) {
      const r = await resolver(item, nRet);
      if (!r) continue;
      const preco = r4(item.valorTotal / item.quantidade);
      const mov: Movimento = { idProduto: r.p.id, sku: r.p.sku, descricao: r.p.descricao, tipo: 'S', deposito: DEPOSITOS.BB_FABRICA,
        quantidade: item.quantidade, precoUnitario: preco, origem: r.origem, item: item.indice };
      const d = desvio(preco, r.p.custoMedio);
      if (d !== null && Math.abs(d) > LIMITE_DESVIO) mov.alerta = `valor no retorno ${preco.toFixed(4)} está ${(d * 100).toFixed(0)}% do custo médio ${r.p.custoMedio.toFixed(4)}`;
      movimentos.push(mov);
    }
    // industrialização: o item do produto acabado dá entrada; o resto (selo, lacre, pallet) só entra no custo
    const acabados: { item: ItemNF; p: any; origem: string }[] = [];
    const custos: ItemNF[] = [];
    for (const item of itensInd) {
      // aqui item sem produto não é pendência: selo, lacre, pallet etc. só entram no custo
      const r = resolverItem(item, soDigitos(nInd.cliente?.cpfCnpj), vinculos);
      if ('pendente' in r) { custos.push(item); continue; }
      const p = await prod(r.idProduto);
      if (p.tipo === 'F' || String(p.sku).startsWith('PRD-')) acabados.push({ item, p, origem: r.origem });
      else custos.push(item);
    }
    if (acabados.length !== 1) {
      return { erro: `NF ${nInd.numero} precisa ter exatamente 1 produto acabado vinculado (achei ${acabados.length}). Lote com mais de um sabor: rateio manual.`, pendencias };
    }
    const ac = acabados[0];
    const icms = args?.descontarIcms === false ? 0 : Number(nInd.valorIcms ?? 0);
    const custo = custoDoLote(itensRet, itensInd, icms, ac.item.quantidade);
    const depositoAcabado = Number(args?.idDepositoAcabado) || DEPOSITOS.GRUPO_K;
    const mov: Movimento = { idProduto: ac.p.id, sku: ac.p.sku, descricao: ac.p.descricao, tipo: 'E', deposito: depositoAcabado,
      quantidade: ac.item.quantidade, precoUnitario: custo.unitario, origem: ac.origem, item: ac.item.indice };
    const d = desvio(custo.unitario, ac.p.custoMedio);
    if (d !== null && Math.abs(d) > LIMITE_DESVIO) mov.alerta = `custo do lote ${custo.unitario.toFixed(4)} está ${(d * 100).toFixed(0)}% do custo médio atual ${ac.p.custoMedio.toFixed(4)}`;
    movimentos.push(mov);

    // custo médio novo
    const est: any = await tiny.obterEstoque(ac.p.id);
    const saldo = Number(est?.saldo ?? 0);
    const ponderado = saldo > 0 ? r4((saldo * ac.p.custoMedio + ac.item.quantidade * custo.unitario) / (saldo + ac.item.quantidade)) : custo.unitario;
    const modo = args?.custoMedio === 'lote' ? 'lote' : 'ponderado';
    resumoLote = {
      produto: `${ac.p.sku} ${ac.p.descricao}`, quantidade: ac.item.quantidade, ...custo,
      soCusto: custos.map(i => ({ item: i.indice, descricao: i.descricao, valor: i.valorTotal })),
      custoMedioAtual: ac.p.custoMedio, saldoAtual: saldo, custoMedioPonderado: ponderado,
      custoMedioNovo: modo === 'lote' ? custo.unitario : ponderado, modoCustoMedio: modo,
      depositoAcabado,
    };
    // faltas no BB (o depósito não soma no saldo, mas a baixa deixaria negativo)
    for (const m of movimentos.filter(x => x.tipo === 'S')) {
      const e: any = await tiny.obterEstoque(m.idProduto);
      const s = saldoDeposito(e, DEPOSITOS.BB_FABRICA);
      if (s < m.quantidade) m.alerta = [m.alerta, `saldo no BB ${s} menor que o consumo ${m.quantidade} (fica negativo)`].filter(Boolean).join('; ');
    }
  }

  // já lançado?
  for (const m of movimentos) {
    const nota = notas.length === 1 ? notas[0] : (m.tipo === 'S' ? notas[0] : notas[1]);
    const ja = await jaLancado(tiny, m.idProduto, nota);
    if (ja) m.bloqueio = ja;
  }
  for (const m of movimentos) if (m.alerta) alertas.push(`${m.sku}: ${m.alerta}`);

  const bloqueados = movimentos.filter(m => m.bloqueio);
  const prontoParaLancar = !pendencias.length && !bloqueados.length;
  const resumo = {
    notas: notas.map(n => ({ id: n.id, numero: n.numero, fornecedor: n.cliente?.nome, emissao: n.dataEmissao, valor: n.valor })),
    movimentos, pendencias, alertas, lote: resumoLote,
  };

  if (!confirmar) {
    return {
      previa: true, ...resumo, prontoParaLancar,
      aviso: prontoParaLancar
        ? (alertas.length ? 'Há desvios acima de 10%: para lançar, confirme com aceitarAlertas: true depois de conferir.' : 'Nada foi gravado. Para lançar, chame de novo com confirmar: true.')
        : 'Nada foi gravado. Resolva as pendências e os bloqueios antes de lançar (a NF entra inteira ou não entra).',
    };
  }
  if (!prontoParaLancar) return { executado: false, ...resumo, erro: 'Há pendências ou bloqueios: nada foi lançado.' };
  if (alertas.length && args?.aceitarAlertas !== true) return { executado: false, ...resumo, erro: 'Há desvios acima de 10%: confirme com aceitarAlertas: true.' };

  // execução
  const feitos: any[] = [];
  for (const m of movimentos) {
    const nota = notas.length === 1 ? notas[0] : (m.tipo === 'S' ? notas[0] : notas[1]);
    const antes: any = await tiny.obterEstoque(m.idProduto);
    const saldoAntes = saldoDeposito(antes, m.deposito);
    try {
      const r = await tiny.lancarEstoque(m.idProduto, {
        tipo: m.tipo, quantidade: m.quantidade, precoUnitario: m.precoUnitario, deposito: { id: m.deposito },
        data: String(nota.dataEmissao ?? '').slice(0, 10) || undefined,
        observacoes: `${TAG(nota)} item ${m.item}${lote ? ` lote ${notas[1].numero}` : ''}`,
      });
      const depois: any = await tiny.obterEstoque(m.idProduto);
      const saldoDepois = saldoDeposito(depois, m.deposito);
      const esperado = r4(saldoAntes + (m.tipo === 'E' ? m.quantidade : -m.quantidade));
      feitos.push({ ...m, idLancamento: r?.idLancamento, saldoAntes, saldoDepois,
        verificacao: Math.abs(saldoDepois - esperado) < 0.001 ? 'ok' : `conferir: esperado ${esperado}` });
    } catch (e: any) {
      feitos.push({ ...m, erro: String(e?.message ?? e) });
      return { executado: feitos.some(f => f.idLancamento), parcial: true, feitos,
        erro: `Parou no ${m.sku}. Os lançamentos acima já foram gravados (estão com a marca ${TAG(nota)}); rodar de novo pula os que já existem.` };
    }
  }

  let custoRegistrado: any = null;
  if (resumoLote) {
    const ac = movimentos.find(m => m.tipo === 'E')!;
    try {
      await tiny.incluirCusto(ac.idProduto, [{
        data: String(notas[1].dataEmissao ?? '').slice(0, 10) || undefined,
        precoCusto: resumoLote.unitario, custoMedio: resumoLote.custoMedioNovo,
        impostosRecuperaveis: r4(resumoLote.icmsRecuperavel / resumoLote.quantidade),
      }]);
      const depois = await produtoResumo(tiny, ac.idProduto);
      custoRegistrado = { precoCusto: depois.precoCusto, custoMedio: depois.custoMedio };
    } catch (e: any) { custoRegistrado = { erro: `estoque lançado, mas o custo não foi gravado: ${e?.message ?? e}` }; }
  }
  for (const n of notas) { try { await tiny.marcarNota(n.id, ['Estoque lançado']); } catch { /* marcador é só conveniência */ } }

  return { executado: true, ...resumo, feitos, custoRegistrado };
}

// ---------------------------------------------------------------------------
// Cadastro

async function todosProdutos(tiny: Tiny, situacao = 'A'): Promise<any[]> {
  const out: any[] = [];
  for (let offset = 0; offset < 5000; offset += 100) {
    const r: any = await tiny.listarProdutos({ situacao, limit: 100, offset });
    const itens = r?.itens ?? [];
    out.push(...itens);
    if (itens.length < 100) break;
  }
  return out;
}

async function criarProduto(args: any, tiny: Tiny) {
  const prefixo = String(args?.prefixo ?? '').toUpperCase();
  const marca = String(args?.marca ?? 'QTZ').toUpperCase();
  const familia = String(args?.familia ?? '').toUpperCase();
  const volume = Number(args?.volume);
  const erros: string[] = [];
  if (!(prefixo in PREFIXOS)) erros.push(`prefixo deve ser um de ${Object.keys(PREFIXOS).join(', ')}`);
  if (!/^[A-Z]{3}$/.test(marca)) erros.push('marca: 3 letras (QTZ, HRP, GRL...)');
  if (!/^[A-Z]{3}$/.test(familia)) erros.push('familia: 3 letras (ex.: LMO, ROT, CXT)');
  if (!(volume >= 0 && volume < 100000)) erros.push('volume: número de 0 a 99999 (ml, kg ou unidades por embalagem)');
  if (!args?.descricao) erros.push('falta descricao');
  if (!args?.unidade) erros.push('falta unidade (UN, KG, LT, CX...)');
  if (erros.length) return { erro: erros.join('; ') };

  const ativos = await todosProdutos(tiny, 'A');
  const skus = ativos.map(p => String(p.sku ?? ''));
  const base = `${prefixo}-${marca}-${familia}-${String(Math.round(volume)).padStart(5, '0')}`;
  const seq = args?.sequencia ? Number(args.sequencia) : proximaSequencia(base, skus);
  const sku = montarSku(prefixo, marca, familia, volume, seq);
  if (skus.includes(sku)) return { erro: `SKU ${sku} já existe` };
  const parecidos = ativos.filter(p => normal(p.descricao) === normal(args.descricao)).map(p => ({ id: p.id, sku: p.sku, descricao: p.descricao }));

  const def = PREFIXOS[prefixo];
  const corpo: any = {
    sku, descricao: String(args.descricao), tipo: def.tipo, unidade: String(args.unidade).toUpperCase(),
    ...(args?.ncm ? { ncm: String(args.ncm) } : {}),
    ...((args?.idCategoria ?? def.categoria) ? { categoria: { id: Number(args?.idCategoria ?? def.categoria) } } : {}),
    ...(args?.precoCusto ? { precos: { precoCusto: Number(args.precoCusto) } } : {}),
    estoque: { controlar: true },
    ...(args?.idFornecedor ? { fornecedores: [{ id: Number(args.idFornecedor), codigoProdutoNoFornecedor: args?.codigoNoFornecedor ?? null, padrao: true }] } : {}),
  };
  if (!args?.confirmar) {
    return { previa: true, produto: corpo, mesmaDescricao: parecidos,
      aviso: parecidos.length ? 'Já existe produto ativo com a mesma descrição: confira antes de criar.' : 'Nada foi gravado. Para criar, chame de novo com confirmar: true.' };
  }
  const r = await tiny.criarProduto(corpo);
  const lido: any = await tiny.obterProduto(r.id);
  return { executado: true, id: r.id, sku: lido.sku ?? lido.codigo, descricao: lido.descricao, tipo: lido.tipo, categoria: lido.categoria?.caminhoCompleto ?? lido.categoria?.nome ?? null };
}

async function atualizarProduto(args: any, tiny: Tiny) {
  const id = Number(args?.idProduto);
  if (!id) return { erro: 'Informe idProduto' };
  const p: any = await tiny.obterProduto(id);
  const skuAtual = String(p.sku ?? p.codigo ?? '');
  const mud: any[] = [];
  const corpo: any = { sku: skuAtual, descricao: p.descricao };
  if (args?.sku && args.sku !== skuAtual) {
    if (!skuValido(args.sku)) return { erro: `SKU ${args.sku} fora do padrão TIPO-MARCA-FAMILIA-VOLUME(5)-SEQ(3)` };
    if (skuAtual.startsWith('PRD-') && args?.forcarProdutoVenda !== true) {
      return { erro: 'SKU de produto de venda (PRD) é usado no Shopify e no Mercado Livre: troque só com forcarProdutoVenda: true e ajuste os canais.' };
    }
    const iguais: any = await tiny.listarProdutos({ codigo: String(args.sku), limit: 5 });
    if ((iguais?.itens ?? []).some((x: any) => x.id !== id && x.sku === args.sku && x.situacao !== 'E')) return { erro: `SKU ${args.sku} já está em uso` };
    corpo.sku = String(args.sku); mud.push({ campo: 'sku', de: skuAtual, para: corpo.sku });
  }
  if (args?.descricao && args.descricao !== p.descricao) { corpo.descricao = String(args.descricao); mud.push({ campo: 'descricao', de: p.descricao, para: corpo.descricao }); }
  if (args?.idCategoria && Number(args.idCategoria) !== Number(p.categoria?.id)) { corpo.categoria = { id: Number(args.idCategoria) }; mud.push({ campo: 'categoria', de: p.categoria?.nome ?? null, para: Number(args.idCategoria) }); }
  if (args?.unidade && String(args.unidade).toUpperCase() !== p.unidade) { corpo.unidade = String(args.unidade).toUpperCase(); mud.push({ campo: 'unidade', de: p.unidade, para: corpo.unidade }); }
  if (!mud.length) return { nadaAFazer: true, sku: skuAtual };
  if (!args?.confirmar) return { previa: true, idProduto: id, mudancas: mud, aviso: 'Nada foi gravado. Para gravar, chame de novo com confirmar: true.' };
  await tiny.atualizarProduto(id, corpo);
  const d: any = await tiny.obterProduto(id);
  const confere = (d.sku ?? d.codigo) === corpo.sku && d.descricao === corpo.descricao &&
    (!corpo.categoria || Number(d.categoria?.id) === corpo.categoria.id) && (!corpo.unidade || d.unidade === corpo.unidade);
  return { executado: true, idProduto: id, mudancas: mud, verificacao: confere ? 'ok' : 'conferir no Tiny' };
}

async function auditarCadastro(_args: any, tiny: Tiny) {
  const ativos = await todosProdutos(tiny, 'A');
  const porSku = new Map<string, any[]>();
  for (const p of ativos) { const s = String(p.sku ?? ''); if (s) porSku.set(s, [...(porSku.get(s) ?? []), p]); }
  const r = (p: any) => ({ id: p.id, sku: p.sku || null, descricao: p.descricao, tipo: p.tipo });
  const semSku = ativos.filter(p => !p.sku).map(r);
  const foraPadrao = ativos.filter(p => p.sku && !skuValido(p.sku)).map(r);
  const prefixoAntigo = ativos.filter(p => String(p.sku ?? '').startsWith('MAP-')).map(p => ({ ...r(p), sugestao: String(p.sku).replace(/^MAP-/, 'MPA-') }));
  const duplicados = [...porSku.entries()].filter(([, v]) => v.length > 1).map(([sku, v]) => ({ sku, produtos: v.map(r) }));
  const semCategoria = ativos.filter(p => !p.categoria?.id && p.tipo !== 'V').map(r);
  const custoZero = ativos.filter(p => ['M', 'F'].includes(p.tipo) && !(Number(p.precos?.precoCustoMedio) > 0)).map(r);
  return {
    ativos: ativos.length,
    contagem: { semSku: semSku.length, foraPadrao: foraPadrao.length, prefixoAntigo: prefixoAntigo.length, duplicados: duplicados.length, semCategoria: semCategoria.length, custoZero: custoZero.length },
    semSku, foraPadrao, prefixoAntigo, duplicados, semCategoria, custoZero,
  };
}

const normal = (v: unknown) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------------------

export const ferramentasEstoque: Ferramenta[] = [
  {
    name: 'tiny_lancar_nf_entrada',
    description:
      'ESCRITA. Lança no estoque uma NF de entrada já registrada no Tiny, por movimentos manuais marcados com a NF (rodar de novo pula o que já foi lançado; também reconhece lançamento feito pela própria NF). ' +
      'Compra (idNota; CFOP 1101/1102/2101/2102/1403/2403): entrada na Consolação (ou idDeposito); CFOP 1122/2122 (entregue direto na Brunholi) entra no depósito BB. ' +
      'Lote de industrialização (idNotaRetorno = NF 1902 + idNotaIndustrializacao = NF 1124): baixa o consumo do depósito BB, dá entrada no produto acabado (Grupo K, ou idDepositoAcabado) com custo do lote = retorno + industrialização (selo, lacre e pallet inclusos) menos ICMS da 1124, e registra o custo (custoMedio: ponderado ou lote). ' +
      'Itens sem produto usam o de/para do fornecedor; código ambíguo ou sem cadastro vira pendência (resolva com vinculos [{indice ou codigo, idProduto}]). A NF entra inteira ou não entra. ' +
      'Desvio de custo acima de 10% exige aceitarAlertas: true. Sem confirmar: true, só mostra a prévia.',
    inputSchema: {
      type: 'object',
      properties: {
        idNota: { type: 'integer', description: 'NF de compra (id interno do Tiny)' },
        idNotaRetorno: { type: 'integer', description: 'Lote: NF de retorno de industrialização (1902)' },
        idNotaIndustrializacao: { type: 'integer', description: 'Lote: NF de cobrança da industrialização (1124)' },
        vinculos: { type: 'array', items: { type: 'object', properties: { indice: { type: 'integer' }, codigo: { type: 'string' }, idProduto: { type: 'integer' } }, required: ['idProduto'] } },
        idDeposito: { type: 'integer', description: 'Compra: depósito de destino (padrão Consolação; 1122/2122 vão para o BB)' },
        idDepositoAcabado: { type: 'integer', description: 'Lote: depósito do produto acabado (padrão Grupo K)' },
        descontarIcms: { type: 'boolean', description: 'Lote: tira o ICMS da NF 1124 do custo (padrão true)' },
        custoMedio: { type: 'string', enum: ['ponderado', 'lote'], description: 'Lote: novo custo médio ponderado com o saldo (padrão) ou igual ao custo do lote (quando o custo antigo está errado)' },
        aceitarAlertas: { type: 'boolean' },
        confirmar: { type: 'boolean' },
      },
    },
    handler: lancarNfEntrada,
  },
  {
    name: 'tiny_criar_produto',
    description:
      'ESCRITA. Cria produto no padrão de SKU TIPO-MARCA-FAMILIA-VOLUME(5)-SEQ(3) com a próxima sequência livre. Prefixos: MPA matéria-prima, EMB embalagem, PRD produto acabado, PDT revenda/brinde, ATV ativação, IND industrialização. ' +
      'Tipo e categoria saem do prefixo (MPA: Insumos > Matéria-Prima; EMB: Insumos > Embalagem; PRD: Produto Final > Quetzalli; PDT: Outros Produtos QTZ). Avisa se já existe produto com a mesma descrição. Sem confirmar: true, só mostra a prévia.',
    inputSchema: {
      type: 'object',
      properties: {
        prefixo: { type: 'string', enum: Object.keys(PREFIXOS) },
        marca: { type: 'string', description: '3 letras: QTZ (padrão), HRP, GRL...' },
        familia: { type: 'string', description: '3 letras do item: LMO, MCJ, ROT, CXT, GDV...' },
        volume: { type: 'number', description: 'ml, kg ou unidades por embalagem (vira 5 dígitos)' },
        sequencia: { type: 'integer', description: 'Opcional: força a sequência (ex.: 101 para outra versão)' },
        descricao: { type: 'string' }, unidade: { type: 'string' }, ncm: { type: 'string' },
        idCategoria: { type: 'integer' }, precoCusto: { type: 'number' },
        idFornecedor: { type: 'integer' }, codigoNoFornecedor: { type: 'string' },
        confirmar: { type: 'boolean' },
      },
      required: ['prefixo', 'familia', 'volume', 'descricao', 'unidade'],
    },
    handler: criarProduto,
  },
  {
    name: 'tiny_atualizar_produto',
    description:
      'ESCRITA. Altera SKU, descrição, categoria ou unidade de um produto e relê para conferir. SKU novo precisa estar no padrão e livre. SKU de produto de venda (PRD) só com forcarProdutoVenda: true. Não mexe em preço, estoque nem tributação. Sem confirmar: true, só mostra a prévia.',
    inputSchema: {
      type: 'object',
      properties: {
        idProduto: { type: 'integer' }, sku: { type: 'string' }, descricao: { type: 'string' },
        idCategoria: { type: 'integer' }, unidade: { type: 'string' }, forcarProdutoVenda: { type: 'boolean' }, confirmar: { type: 'boolean' },
      },
      required: ['idProduto'],
    },
    handler: atualizarProduto,
  },
  {
    name: 'tiny_auditar_cadastro',
    description: 'Leitura. Revisa os produtos ativos: sem SKU, SKU fora do padrão, prefixo MAP antigo (sugere MPA), SKU duplicado, sem categoria e matéria-prima ou fabricado com custo médio zero.',
    inputSchema: { type: 'object', properties: {} },
    handler: auditarCadastro,
  },
];
