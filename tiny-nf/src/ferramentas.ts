// Três ferramentas novas para o conector Tiny_Quetzalli, no mesmo padrão das existentes:
// sem `confirmar: true` só devolvem a prévia; com `confirmar: true` executam, releem o
// pedido ou a nota pela API e devolvem a verificação campo a campo.
//
//   tiny_corrigir_pedido_b2c  preço, frete e desconto ÷ 1,195, depósito Grupo K e endereço
//   tiny_desmembrar_pedido    pedido Correios acima de 6 garrafas em partes de até 6 (uma NF por caixa);
//                             Olist Envios não separa (uma NF, vários volumes)
//   tiny_criar_expedicao      agrupamento de expedição com a caixa certa em cada NF (sem concluir)
//   tiny_baixar_contas_receber baixa de contas a receber já recebidas (src/financeiro.ts)
//   tiny_lancar_nf_entrada, tiny_criar_produto, tiny_atualizar_produto, tiny_auditar_cadastro (src/estoque.ts)

import {
  CORREIOS_SEDEX, DEPOSITO_PADRAO, EMBALAGENS, caixaPara, contarGarrafas, diagnosticarTotal, modoEnvio, r4, FATOR_IPI,
  montarCorrecao, montarCorrecaoPreco, planoDesmembramento, r2, somaConfere, volumesOlist, type ItemValor, type Parte, type ValoresPedido,
} from './regras.ts';
import { Tiny } from './tiny.ts';
import { ferramentasFinanceiro } from './financeiro.ts';
import { ferramentasEstoque } from './estoque.ts';

export interface Mudanca { campo: string; de: unknown; para: unknown }

export interface Ferramenta {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: any, tiny: Tiny) => Promise<unknown>;
}

// ---------------------------------------------------------------------------
// Utilitários

function valoresDoPedido(p: any): ValoresPedido {
  return {
    itens: (p.itens ?? []).map((i: any): ItemValor => ({
      idProduto: i.produto?.id,
      sku: i.produto?.sku ?? i.produto?.codigo ?? '',
      descricao: i.produto?.descricao ?? '',
      quantidade: Number(i.quantidade),
      valorUnitario: Number(i.valorUnitario),
    })),
    frete: Number(p.valorFrete ?? 0),
    desconto: Number(p.valorDesconto ?? 0),
    outras: Number(p.valorOutrasDespesas ?? 0),
  };
}

/** Motivos para a ferramenta não mexer no pedido (B2B, já faturado, outro canal...). */
function bloqueiosB2C(p: any): string[] {
  const b: string[] = [];
  if (![0, 3].includes(Number(p.situacao))) b.push(`situação ${p.situacao} (só Aberta 0 ou Aprovada 3)`);
  if (p.idNotaFiscal && Number(p.idNotaFiscal) !== 0) b.push(`pedido já tem NF (id ${p.idNotaFiscal})`);
  if (p.cliente?.tipoPessoa !== 'F') b.push('cliente não é pessoa física (B2B é manual)');
  if ((p.ecommerce?.nome ?? '') !== 'Shopify') b.push(`canal "${p.ecommerce?.nome ?? ''}" não é Shopify`);
  return b;
}

function ddmmaaaa(iso: string): string {
  const [a, m, d] = (iso || '').slice(0, 10).split('-');
  return a && m && d ? `${d}/${m}/${a}` : '';
}

const num = (v: number) => r2(v).toFixed(2);

/** Endereço que vale para a NF: entrega, se houver, senão o do cliente no pedido. */
function enderecoDoPedido(p: any): any {
  return p.enderecoEntrega ?? p.cliente?.endereco ?? {};
}

/**
 * Monta o pedido completo no formato da API v2 (pedido.alterar substitui tudo).
 * Campos que a v3 não expõe com o código da v2 (forma de envio, frete, pagamento, situação)
 * vêm do próprio pedido lido pela v2, para não se perderem.
 */
function montarPedidoV2(p: any, v2: any, valores: ValoresPedido, extra: {
  endereco?: { numero?: string; complemento?: string; bairro?: string };
  observacoes?: string;
  sedex?: boolean; // troca o envio para Correios / SEDEX
}): any {
  const c = p.cliente ?? {};
  const end = { ...(c.endereco ?? {}) };
  const entrega = p.enderecoEntrega ? { ...p.enderecoEntrega } : null;
  const alvo = entrega ?? end;
  if (extra.endereco) {
    if (extra.endereco.numero !== undefined) alvo.numero = extra.endereco.numero;
    if (extra.endereco.complemento !== undefined) alvo.complemento = extra.endereco.complemento;
    if (extra.endereco.bairro !== undefined) alvo.bairro = extra.endereco.bairro;
  }
  const pedido: any = {
    data_pedido: ddmmaaaa(p.data),
    cliente: {
      codigo: c.codigo, nome: c.nome, nome_fantasia: c.fantasia, tipo_pessoa: c.tipoPessoa,
      cpf_cnpj: c.cpfCnpj, ie: c.inscricaoEstadual, rg: c.rg,
      endereco: end.endereco, numero: end.numero, complemento: end.complemento, bairro: end.bairro,
      cep: end.cep, cidade: end.municipio, uf: end.uf, fone: c.telefone, email: c.email,
      atualizar_cliente: 'N', // nunca altera o cadastro do cliente
    },
    itens: valores.itens.map(i => ({
      item: { id_produto: i.idProduto, codigo: i.sku, descricao: i.descricao, unidade: 'UN',
        quantidade: String(i.quantidade), valor_unitario: num(i.valorUnitario) },
    })),
    marcadores: (p.marcadores ?? []).map((m: any) => ({ marcador: { descricao: m.descricao } })),
    forma_pagamento: v2?.forma_pagamento,
    meio_pagamento: v2?.meio_pagamento,
    nome_transportador: v2?.nome_transportador,
    frete_por_conta: v2?.frete_por_conta,
    forma_envio: v2?.forma_envio,
    forma_frete: v2?.forma_frete,
    valor_frete: num(valores.frete),
    valor_desconto: num(valores.desconto),
    outras_despesas: num(valores.outras),
    obs: extra.observacoes ?? p.observacoes ?? '',
    obs_internas: p.observacoesInternas ?? '',
    numero_ordem_compra: p.numeroOrdemCompra ?? '',
    numero_pedido_ecommerce: p.ecommerce?.numeroPedidoEcommerce,
    id_ecommerce: p.ecommerce?.id,
    id_natureza_operacao: p.naturezaOperacao?.id ? String(p.naturezaOperacao.id) : undefined,
    nome_deposito: DEPOSITO_PADRAO,
    situacao: v2?.situacao,
  };
  if (entrega) {
    pedido.endereco_entrega = {
      tipo_pessoa: entrega.tipoPessoa, cpf_cnpj: entrega.cpfCnpj, endereco: entrega.endereco,
      numero: entrega.numero, complemento: entrega.complemento, bairro: entrega.bairro, cep: entrega.cep,
      cidade: entrega.municipio, uf: entrega.uf, fone: entrega.telefone, nome_destinatario: entrega.nomeDestinatario,
    };
  }
  if (extra.sedex) {
    pedido.nome_transportador = CORREIOS_SEDEX.transportador.nome;
    pedido.forma_envio = CORREIOS_SEDEX.formaEnvio.codigoV2;
    pedido.forma_frete = CORREIOS_SEDEX.formaFrete.nome;
  }
  if (p.vendedor?.id) pedido.id_vendedor = p.vendedor.id;
  return pedido;
}

/** Deixa uma parcela única com o total que o Tiny calculou, mantendo forma e meio de recebimento. */
async function acertarParcelas(tiny: Tiny, p: any): Promise<Mudanca | null> {
  const total = Number(p.valorTotalPedido);
  const parcelas = p.pagamento?.parcelas ?? [];
  const soma = r2(parcelas.reduce((s: number, x: any) => s + Number(x.valor), 0));
  if (parcelas.length === 1 && soma === total) return null;
  const base = parcelas[0] ?? {};
  await tiny.atualizarPedido(p.id, {
    pagamento: {
      parcelas: [{
        dias: base.dias ?? 0,
        valor: total,
        formaRecebimento: { id: base.formaRecebimento?.id ?? p.pagamento?.formaRecebimento?.id },
        meioPagamento: { id: base.meioPagamento?.id ?? p.pagamento?.meioPagamento?.id },
      }],
    },
  });
  return { campo: 'parcelas', de: soma, para: total };
}

/** Confere, depois de salvar, que só mudou o que devia. */
function verificarPedido(antes: any, depois: any, esperado: ValoresPedido, endereco?: any, sedex?: boolean): string[] {
  const erros: string[] = [];
  const igual = (a: unknown, b: unknown) => String(a ?? '') === String(b ?? '');
  if (!igual(depois.ecommerce?.numeroPedidoEcommerce, antes.ecommerce?.numeroPedidoEcommerce)) erros.push('vínculo com o Shopify mudou');
  if (!igual(depois.cliente?.cpfCnpj, antes.cliente?.cpfCnpj)) erros.push('CPF do cliente mudou');
  if (!igual(depois.cliente?.nome, antes.cliente?.nome)) erros.push('nome do cliente mudou');
  if (!igual(depois.naturezaOperacao?.id, antes.naturezaOperacao?.id)) erros.push('natureza de operação mudou');
  if (sedex) {
    if (!igual(depois.transportador?.formaEnvio?.id, CORREIOS_SEDEX.formaEnvio.id)) erros.push(`forma de envio ficou "${depois.transportador?.formaEnvio?.nome}" (esperado Correios)`);
    if (!igual(depois.transportador?.formaFrete?.id, CORREIOS_SEDEX.formaFrete.id)) erros.push(`forma de frete ficou "${depois.transportador?.formaFrete?.nome}" (esperado SEDEX)`);
  } else if (!igual(depois.transportador?.formaEnvio?.id, antes.transportador?.formaEnvio?.id)) erros.push('forma de envio mudou');
  if (depois.deposito?.nome !== DEPOSITO_PADRAO) erros.push(`depósito ficou "${depois.deposito?.nome}"`);
  if (![0, 3].includes(Number(depois.situacao))) erros.push(`situação ficou ${depois.situacao}`);
  const itensDepois = valoresDoPedido(depois);
  const chave = (i: ItemValor) => `${i.sku}|${i.quantidade}|${r4(i.valorUnitario).toFixed(4)}`;
  const a = esperado.itens.map(chave).sort().join(',');
  const b = itensDepois.itens.map(chave).sort().join(',');
  if (a !== b) erros.push(`itens diferentes do esperado (esperado ${a}; ficou ${b})`);
  if (r2(itensDepois.desconto) !== r2(esperado.desconto)) erros.push(`desconto ${itensDepois.desconto} (esperado ${esperado.desconto})`);
  if (r2(itensDepois.frete) !== r2(esperado.frete)) erros.push(`frete ${itensDepois.frete} (esperado ${esperado.frete})`);
  if (endereco) {
    const e = enderecoDoPedido(depois);
    for (const k of ['numero', 'complemento', 'bairro'] as const) {
      if (endereco[k] !== undefined && !igual(e[k], endereco[k])) erros.push(`${k} do endereço ficou "${e[k]}"`);
    }
  }
  return erros;
}

// ---------------------------------------------------------------------------
// 1. Corrigir pedido B2C importado do Shopify

async function corrigirPedidoB2C(args: any, tiny: Tiny) {
  const id = Number(args.idPedido);
  const S = Number(args.valorShopify);
  if (!id || !(S > 0)) return { ok: false, erro: 'Informe idPedido e valorShopify (total pago no Shopify).' };

  const p = await tiny.obterPedido(id);
  const bloqueios = bloqueiosB2C(p);
  if (args.trocarParaSedex === true) bloqueios.push('trocarParaSedex não é possível pela API (v3 não altera envio); trocar à mão');
  if (p.deposito?.nome !== DEPOSITO_PADRAO) bloqueios.push(`depósito "${p.deposito?.nome}" (esperado ${DEPOSITO_PADRAO}); a API não altera depósito, corrigir à mão`);
  // Endereço: diferença só de forma (acento, maiúscula, pontuação, bairro cortado pelo Tiny) é aceita.
  // Diferença real: corrige o cadastro do cliente (PUT /contatos) e confere se o pedido recebeu.
  const difs: Record<string, { de: string; para: string }> = {};
  if (args.endereco) {
    const e = enderecoDoPedido(p);
    for (const k of ['numero', 'complemento', 'bairro'] as const) {
      const novo = args.endereco[k];
      if (novo !== undefined && !mesmoCampoEndereco(k, e[k], novo)) difs[k] = { de: String(e[k] ?? ''), para: String(novo) };
    }
    if (Object.keys(difs).length && p.enderecoEntrega) {
      bloqueios.push('endereço de entrega separado do cadastro: a API não altera, corrigir à mão');
    }
  }
  if (bloqueios.length) return { ok: false, executado: false, bloqueios };

  const atual = valoresDoPedido(p);
  const resumo = {
    pedido: p.numeroPedido, shopify: p.ecommerce?.numeroPedidoEcommerce, cliente: p.cliente?.nome,
    totalAtual: Number(p.valorTotalPedido), totalShopify: S,
  };
  const diag = diagnosticarTotal(Number(p.valorTotalPedido), S);
  if (diag === 'correto' && !Object.keys(difs).length) return { ok: true, executado: false, nadaAFazer: true, ...resumo, totalEstimado: Number(p.valorTotalPedido) };
  // Já corrigido antes e a poucos centavos do Shopify (arredondamento do Tiny): só ajuste fino.
  const ajusteFino = diag === 'nao_reconhecido' && Math.abs(Number(p.valorTotalPedido) - S) <= 0.1;
  if (diag === 'nao_reconhecido' && !ajusteFino) {
    return { ok: false, executado: false, erro: `Total do Tiny ${p.valorTotalPedido} não é o Shopify ${S} nem o Shopify com IPI por cima. Conferir itens e valores à mão.` };
  }
  const c = montarCorrecaoPreco(atual, S);
  if ('erro' in c) return { ok: false, executado: false, ...resumo, erro: c.erro };
  let novos: ValoresPedido = { ...atual, itens: c.itens };
  const soEndereco = diag === 'correto';
  const mudancas: Mudanca[] = soEndereco ? [] : atual.itens.map((it, k) => ({ campo: `preço ${it.sku}`, de: it.valorUnitario, para: c.itens[k].valorUnitario }));
  const mantidos = { desconto: atual.desconto, frete: atual.frete, outrasDespesas: atual.outras };
  const obs = 'Desconto, frete e outras despesas ficam como vieram (a API não altera); o preço compensa para o total da NF bater com o Shopify.';
  for (const [k, d] of Object.entries(difs)) mudancas.unshift({ campo: `endereço ${k} (cadastro do cliente)`, de: d.de, para: d.para });
  if (args.confirmar !== true) {
    return { ok: true, executado: false, previa: true, ...resumo, totalEstimado: c.totalEstimado, mudancas, mantidos, observacao: obs };
  }
  if (Object.keys(difs).length) {
    const cli = p.cliente ?? {};
    const end = { ...(cli.endereco ?? {}) };
    for (const [k, d] of Object.entries(difs)) end[k] = d.para;
    await tiny.atualizarContato(cli.id, {
      nome: cli.nome, tipoPessoa: cli.tipoPessoa, cpfCnpj: cli.cpfCnpj,
      endereco: { endereco: end.endereco, numero: end.numero, complemento: end.complemento, bairro: end.bairro,
        municipio: end.municipio, cep: end.cep, uf: end.uf, pais: end.pais },
    });
    const p2 = await tiny.obterPedido(id);
    const e2 = enderecoDoPedido(p2);
    const faltou = Object.entries(difs).filter(([k, d]) => !mesmoCampoEndereco(k, e2[k], d.para)).map(([k]) => k);
    if (faltou.length) {
      return { ok: false, executado: 'parcial', ...resumo, mudancas: mudancas.filter(m => m.campo.startsWith('endereço')),
        erro: `Cadastro do cliente atualizado, mas o pedido manteve o endereço antigo (${faltou.join(', ')}). Corrigir o endereço no pedido à mão; preço NÃO foi alterado.` };
    }
    if (soEndereco) {
      return { ok: true, executado: true, ...resumo, totalFinal: Number(p2.valorTotalPedido), mudancas, verificacao: 'ok' };
    }
  }

  const gravar = (itens: ItemValor[]) => tiny.atualizarItensPedido(id, (p.itens ?? []).map((i: any, k: number) => ({
    produto: { id: i.produto?.id, tipo: i.produto?.tipo ?? 'P' },
    quantidade: Number(i.quantidade),
    valorUnitario: itens[k].valorUnitario,
    infoAdicional: i.infoAdicional ?? '',
  })));
  await gravar(novos.itens);
  let depois = await tiny.obterPedido(id);
  // O Tiny arredonda o IPI por item; se o total gravado escapou da tolerância, ajusta o preço
  // de uma linha pela diferença real e grava de novo (até 4 vezes).
  // Se uma tentativa não mexer no total (o rateio do desconto absorve), troca de linha e aumenta o passo.
  let j = Math.max(0, novos.itens.findIndex(i => i.quantidade === Math.max(...novos.itens.map(x => x.quantidade))));
  let fator = 1;
  let ultimoT = Number(depois.valorTotalPedido);
  for (let t = 0; t < 6 && diagnosticarTotal(Number(depois.valorTotalPedido), S) !== 'correto'; t++) {
    const T = Number(depois.valorTotalPedido);
    if (t > 0 && T === ultimoT) { j = (j + 1) % novos.itens.length; fator++; }
    ultimoT = T;
    const it = novos.itens[j];
    const base = ((S - 0.004) - T) / FATOR_IPI / it.quantidade;
    const passo = r4(Math.sign(base || (T > S ? -1 : 1)) * Math.max(Math.abs(base), 0.01 / it.quantidade) * fator);
    const itens = novos.itens.map((x, n) => n === j ? { ...x, valorUnitario: r4(x.valorUnitario + passo) } : x);
    mudancas.push({ campo: `ajuste fino ${it.sku}`, de: it.valorUnitario, para: itens[j].valorUnitario });
    novos = { ...novos, itens };
    await gravar(itens);
    depois = await tiny.obterPedido(id);
  }
  const parcelas = await acertarParcelas(tiny, depois);
  if (parcelas) { mudancas.push(parcelas); depois = await tiny.obterPedido(id); }

  const erros = verificarPedido(p, depois, novos);
  const diagDepois = diagnosticarTotal(Number(depois.valorTotalPedido), S);
  if (diagDepois !== 'correto') erros.push(`total ficou ${depois.valorTotalPedido} (Shopify ${S})`);
  return {
    ok: erros.length === 0, executado: true, ...resumo, totalEstimado: c.totalEstimado, totalFinal: Number(depois.valorTotalPedido),
    mudancas, mantidos, verificacao: erros.length ? erros : 'ok',
    ...(erros.length ? { atencao: 'Pedido alterado mas a verificação falhou: NÃO gerar NF; pendência para o Ken.' } : {}),
  };
}

// ---------------------------------------------------------------------------
// 2. Separar pedido acima de 6 garrafas

async function desmembrarPedido(args: any, tiny: Tiny) {
  const id = Number(args.idPedido);
  const S = Number(args.valorShopify);
  if (!id || !(S > 0)) return { ok: false, erro: 'Informe idPedido e valorShopify (total pago no Shopify).' };

  const p = await tiny.obterPedido(id);
  const bloqueios = bloqueiosB2C(p);
  if (bloqueios.length) return { ok: false, executado: false, bloqueios };
  if (diagnosticarTotal(Number(p.valorTotalPedido), S) !== 'correto') {
    return { ok: false, executado: false, erro: 'Total do pedido ainda não bate com o Shopify: rode tiny_corrigir_pedido_b2c antes.' };
  }
  const valores = valoresDoPedido(p);
  const { garrafas, desconhecidos } = contarGarrafas(valores.itens);
  if (desconhecidos.length) return { ok: false, executado: false, erro: `SKU sem composição conhecida: ${desconhecidos.join(', ')}` };
  if (garrafas <= 6) return { ok: true, executado: false, nadaAFazer: true, garrafas, caixa: caixaPara(garrafas) };
  const modo = modoEnvio(p.transportador?.formaEnvio?.id);
  if (modo === 'olist') {
    const v = volumesOlist(garrafas);
    return 'erro' in v
      ? { ok: false, executado: false, garrafas, envio: 'Olist Envios', erro: `Olist Envios não separa o pedido, mas ${v.erro}` }
      : { ok: true, executado: false, nadaAFazer: true, garrafas, envio: 'Olist Envios',
          observacao: `Olist Envios não separa: uma NF só, expedição com ${v.quantidade} volumes (caixa de ${v.caixa}).` };
  }
  if (modo !== 'correios') {
    return { ok: false, executado: false, garrafas, erro: `Forma de envio "${p.transportador?.formaEnvio?.nome ?? 'vazia'}": separação só é automática nos Correios; decidir à mão.` };
  }

  let partes: Parte[];
  try { partes = planoDesmembramento(valores, S); } catch (e: any) { return { ok: false, executado: false, erro: e.message }; }
  const n = partes.length;
  const shopify = p.ecommerce?.numeroPedidoEcommerce;
  const confere = somaConfere(partes.map(x => x.totalEstimado), S);
  const previa = partes.map(x => ({
    parte: `${x.indice}/${n}`, garrafas: x.garrafas, caixa: `caixa de ${x.caixa}`,
    itens: x.itens.map(i => `${i.quantidade}x ${i.sku}`), frete: x.frete, desconto: x.desconto, totalEstimado: x.totalEstimado,
  }));
  if (!confere) return { ok: false, executado: false, erro: 'Soma das partes não fecha com o Shopify', partes: previa };
  if (args.confirmar !== true) {
    return { ok: true, executado: false, previa: true, pedido: p.numeroPedido, shopify, garrafas, partes: previa, confere };
  }

  const feitos: any[] = [];
  try {
    // Parte 1 fica no pedido original (com o vínculo do Shopify, frete e resto do desconto).
    const p1 = partes[0];
    const obs1 = `${p.observacoes ?? ''} - Parte 1/${n} do pedido Shopify #${shopify}`.trim();
    const v2 = await tiny.obterPedidoV2(id);
    await tiny.alterarPedidoV2(id, montarPedidoV2(p, v2, p1, { observacoes: obs1 }));
    let d1 = await tiny.obterPedido(id);
    await acertarParcelas(tiny, d1);
    d1 = await tiny.obterPedido(id);
    feitos.push({ parte: `1/${n}`, idPedido: id, numero: d1.numeroPedido, total: Number(d1.valorTotalPedido), caixa: `caixa de ${p1.caixa}` });

    const end = enderecoDoPedido(p);
    for (const x of partes.slice(1)) {
      const corpo = {
        data: p.data,
        situacao: Number(p.situacao),
        idContato: p.cliente?.id,
        naturezaOperacao: { id: p.naturezaOperacao?.id },
        deposito: { id: p.deposito?.id },
        transportador: {
          id: p.transportador?.id, fretePorConta: p.transportador?.fretePorConta,
          formaEnvio: { id: p.transportador?.formaEnvio?.id }, formaFrete: { id: p.transportador?.formaFrete?.id },
        },
        enderecoEntrega: {
          endereco: end.endereco, numero: end.numero, complemento: end.complemento, bairro: end.bairro,
          municipio: end.municipio, cep: end.cep, uf: end.uf, pais: end.pais,
          nomeDestinatario: p.cliente?.nome, cpfCnpj: p.cliente?.cpfCnpj, tipoPessoa: p.cliente?.tipoPessoa,
        },
        itens: x.itens.map(i => ({ produto: { id: i.idProduto, tipo: 'P' }, quantidade: i.quantidade, valorUnitario: i.valorUnitario })),
        valorDesconto: x.desconto, valorFrete: 0, valorOutrasDespesas: 0,
        numeroOrdemCompra: p.numeroOrdemCompra,
        observacoes: `${p.observacoes ?? ''} - Parte ${x.indice}/${n} do pedido Shopify #${shopify}`.trim(),
        observacoesInternas: `Parte ${x.indice}/${n} do pedido ${p.numeroPedido}, criada pelo faturamento automático.`,
        pagamento: {
          formaRecebimento: { id: p.pagamento?.formaRecebimento?.id },
          meioPagamento: { id: p.pagamento?.meioPagamento?.id },
          categoria: p.pagamento?.categoria?.id ? { id: p.pagamento.categoria.id } : undefined,
          parcelas: [{ dias: 0, valor: x.totalEstimado,
            formaRecebimento: { id: p.pagamento?.formaRecebimento?.id }, meioPagamento: { id: p.pagamento?.meioPagamento?.id } }],
        },
      };
      const criado = await tiny.criarPedido(corpo);
      let dk = await tiny.obterPedido(criado.id);
      await acertarParcelas(tiny, dk);
      dk = await tiny.obterPedido(criado.id);
      feitos.push({ parte: `${x.indice}/${n}`, idPedido: criado.id, numero: dk.numeroPedido, total: Number(dk.valorTotalPedido), caixa: `caixa de ${x.caixa}` });
    }
  } catch (e: any) {
    return { ok: false, executado: 'parcial', erro: e.message, feitos,
      atencao: 'Separação interrompida no meio: NÃO gerar NF; conferir o pedido original e as partes criadas.' };
  }

  const somaOk = somaConfere(feitos.map(f => f.total), S);
  return {
    ok: somaOk, executado: true, pedido: p.numeroPedido, shopify, partes: feitos,
    somaPartes: r2(feitos.reduce((s, f) => s + f.total, 0)), totalShopify: S,
    verificacao: somaOk ? 'ok' : 'soma das partes diferente do Shopify: NÃO gerar NF',
  };
}

// ---------------------------------------------------------------------------
// 3. Criar expedição com a caixa certa

function logisticaCom(atual: any, idFormaFrete: number) {
  const l = atual ?? {};
  return {
    ...(idFormaFrete ? { formaFrete: { id: idFormaFrete } } : l.formaFrete?.id ? { formaFrete: { id: l.formaFrete.id } } : {}),
    codigoRastreio: l.codigoRastreio ?? '', urlRastreio: l.urlRastreio ?? '',
    possuiValorDeclarado: l.possuiValorDeclarado, valorDeclarado: l.valorDeclarado, possuiAvisoRecebimento: l.possuiAvisoRecebimento,
  };
}

/** Repara agrupamentos já criados: devolve a forma de frete da NF às expedições que ficaram sem, mantendo o volume. */
async function repararAgrupamentos(idsAg: number[], confirmar: boolean, tiny: Tiny, troca?: { formaFrete: number; notas: number[] }) {
  const linhas: any[] = [];
  for (const idAg of idsAg) {
    const ag = await tiny.obterAgrupamento(idAg);
    for (const exp of ag.expedicoes ?? []) {
      const idNota = Number(exp.notaFiscal?.id ?? exp.idObjeto);
      const base = { agrupamento: ag.identificacao, nf: exp.notaFiscal?.numero, idNota };
      let ff: number;
      if (troca) {
        // Troca explícita de serviço (ex.: SEDEX 12 -> SEDEX) só nas NFs pedidas, mesma transportadora.
        if (!troca.notas.includes(idNota)) continue;
        if (Number(exp.logistica?.formaFrete?.id) === troca.formaFrete) { linhas.push({ ...base, ok: 'já está nessa forma de frete' }); continue; }
        ff = troca.formaFrete;
        (base as any).de = exp.logistica?.formaFrete?.nome ?? '(vazio)';
      } else {
        if (exp.logistica?.formaFrete?.id) { linhas.push({ ...base, ok: 'já tem forma de frete' }); continue; }
        const nf = await tiny.obterNota(idNota);
        ff = Number(nf.idFormaFrete) || 0;
      }
      if (!ff) { linhas.push({ ...base, erro: 'NF sem forma de frete' }); continue; }
      if (!confirmar) { linhas.push({ ...base, formaFrete: ff, previa: true }); continue; }
      const v = exp.volume ?? {};
      try {
        await tiny.alterarExpedicao(idAg, exp.id, {
          volume: { embalagem: v.embalagem?.id ? { id: v.embalagem.id, tipo: v.embalagem.tipo ?? 2 } : undefined, largura: v.largura, altura: v.altura,
            comprimento: v.comprimento, diametro: v.diametro, pesoBruto: v.pesoBruto, quantidadeVolumes: v.quantidadeVolumes },
          logistica: logisticaCom(exp.logistica, ff),
        });
        linhas.push({ ...base, formaFrete: ff, corrigido: true });
      } catch (e: any) { linhas.push({ ...base, erro: e.message }); }
    }
    if (confirmar) {
      const conf = await tiny.obterAgrupamento(idAg);
      for (const exp of conf.expedicoes ?? []) {
        const l = linhas.find(x => x.idNota === Number(exp.notaFiscal?.id ?? exp.idObjeto) && x.corrigido);
        if (l && Number(exp.logistica?.formaFrete?.id) !== l.formaFrete) { l.corrigido = false; l.erro = `forma de frete ficou "${exp.logistica?.formaFrete?.nome ?? 'vazia'}"`; }
        else if (l) l.para = exp.logistica?.formaFrete?.nome;
        if (l && !exp.volume?.embalagem?.id) { l.erro = (l.erro ? l.erro + '; ' : '') + 'embalagem sumiu'; }
      }
    }
  }
  return { ok: linhas.every(l => !l.erro), executado: confirmar, previa: !confirmar, reparo: linhas };
}


/**
 * Junta agrupamentos: adiciona as NFs dos agrupamentos de origem ao agrupamento destino
 * (POST /expedicao/{destino}/origens), copia caixa, volumes e forma de frete para a expedição nova
 * e informa se a NF saiu da origem (movida) ou ficou nos dois (duplicada).
 */
async function juntarAgrupamentos(destino: number, origens: number[], confirmar: boolean, tiny: Tiny) {
  const dest0 = await tiny.obterAgrupamento(destino);
  const transpDest = dest0.expedicoes?.[0]?.logistica?.transportador?.id;
  const linhas: any[] = [];
  for (const idOrig of origens) {
    if (idOrig === destino) continue;
    const orig = await tiny.obterAgrupamento(idOrig);
    const exps = (orig.expedicoes ?? []).filter((e: any) => (e.tipoObjeto ?? 'notafiscal') === 'notafiscal');
    const transpOrig = exps[0]?.logistica?.transportador?.id;
    if (transpDest && transpOrig && transpDest !== transpOrig) {
      linhas.push({ origem: orig.identificacao, erro: `transportadora diferente (${exps[0]?.logistica?.transportador?.nome})` });
      continue;
    }
    const ids = exps.map((e: any) => Number(e.notaFiscal?.id ?? e.idObjeto));
    if (!confirmar) { linhas.push({ origem: orig.identificacao, nfs: exps.map((e: any) => e.notaFiscal?.numero), previa: true }); continue; }
    try { await tiny.adicionarAoAgrupamento(destino, ids); }
    catch (e: any) { linhas.push({ origem: orig.identificacao, erro: e.message }); continue; }
    const dest = await tiny.obterAgrupamento(destino);
    for (const e of exps) {
      const idNota = Number(e.notaFiscal?.id ?? e.idObjeto);
      const novo = (dest.expedicoes ?? []).find((x: any) => Number(x.notaFiscal?.id ?? x.idObjeto) === idNota);
      const l: any = { origem: orig.identificacao, nf: e.notaFiscal?.numero };
      if (!novo) { l.erro = 'NF não apareceu no destino'; linhas.push(l); continue; }
      if (!novo.volume?.embalagem?.id || !novo.logistica?.formaFrete?.id) {
        const v = e.volume ?? {};
        try {
          await tiny.alterarExpedicao(destino, novo.id, {
            volume: { embalagem: v.embalagem?.id ? { id: v.embalagem.id, tipo: v.embalagem.tipo ?? 2 } : undefined, largura: v.largura, altura: v.altura,
              comprimento: v.comprimento, diametro: v.diametro, pesoBruto: v.pesoBruto, quantidadeVolumes: v.quantidadeVolumes },
            logistica: logisticaCom(e.logistica, Number(e.logistica?.formaFrete?.id) || 0),
          });
        } catch (err: any) { l.erro = `caixa/frete não copiados: ${err.message}`; }
      }
      linhas.push(l);
    }
    let restante: any = null;
    try { restante = await tiny.obterAgrupamento(idOrig); } catch { restante = { expedicoes: [] }; }
    const ficaram = new Set((restante.expedicoes ?? []).map((x: any) => Number(x.notaFiscal?.id ?? x.idObjeto)));
    for (const l of linhas.filter(x => x.origem === orig.identificacao && x.nf)) {
      const e = exps.find((x: any) => x.notaFiscal?.numero === l.nf);
      l.situacao = ficaram.has(Number(e?.notaFiscal?.id ?? e?.idObjeto)) ? 'DUPLICADA (continua na origem)' : 'movida';
    }
  }
  return { ok: linhas.every(l => !l.erro), executado: confirmar, previa: !confirmar, destino: dest0.identificacao, juntar: linhas };
}

async function criarExpedicao(args: any, tiny: Tiny) {
  const listaNum = (v: any): number[] => {
    if (v == null || v === '') return [];
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = v.split(/[^0-9]+/); } }
    return (Array.isArray(v) ? v : [v]).map(Number).filter(Boolean);
  };
  const idsAg = listaNum(args.idsAgrupamentos);
  const destino = Number(args.juntarEm) || 0;
  if (destino && idsAg.length) return juntarAgrupamentos(destino, idsAg, args.confirmar === true, tiny);
  if (idsAg.length) {
    const ffTroca = Number(args.formaFrete) || 0;
    return repararAgrupamentos(idsAg, args.confirmar === true, tiny, ffTroca ? { formaFrete: ffTroca, notas: listaNum(args.idsNotas) } : undefined);
  }
  const ids: number[] = (args.idsNotas ?? []).map(Number).filter(Boolean);
  if (!ids.length) return { ok: false, erro: 'Informe idsNotas.' };

  const prontas: { id: number; numero: string; cliente: string; garrafas: number; caixa: 1 | 2 | 4 | 6; volumes: number; formaEnvio: number; formaFrete: number; transportador: string }[] = [];
  const recusadas: { id: number; motivo: string }[] = [];
  for (const id of ids) {
    const nf = await tiny.obterNota(id);
    const motivo =
      nf.tipo !== 'S' ? 'não é NF de saída'
      : !['6', '7'].includes(String(nf.situacao)) ? `situação ${nf.situacao} (precisa estar autorizada)`
      : nf.cliente?.tipoPessoa !== 'F' ? 'cliente não é pessoa física'
      : !nf.idFormaEnvio ? 'NF sem forma de envio'
      : null;
    if (motivo) { recusadas.push({ id, motivo }); continue; }
    const { garrafas, desconhecidos } = contarGarrafas((nf.itens ?? []).map((i: any) => ({ sku: i.codigo, quantidade: Number(i.quantidade) })));
    if (desconhecidos.length) { recusadas.push({ id, motivo: `itens que não são garrafa: ${desconhecidos.join(', ')}` }); continue; }
    if (garrafas < 1) { recusadas.push({ id, motivo: 'NF sem garrafas' }); continue; }
    const modo = modoEnvio(nf.idFormaEnvio);
    const base = { id, numero: nf.numero, cliente: nf.cliente?.nome, garrafas, formaEnvio: Number(nf.idFormaEnvio), formaFrete: Number(nf.idFormaFrete) || 0, transportador: String(nf.transportador?.nome ?? '') };
    if (garrafas <= 6) {
      // Uma caixa: vale para Correios, Olist e outras formas.
      if (Number(nf.qtdVolumes) !== 1) { recusadas.push({ id, motivo: `NF com ${nf.qtdVolumes} volumes para ${garrafas} garrafas` }); continue; }
      prontas.push({ ...base, caixa: caixaPara(garrafas), volumes: 1 });
    } else if (modo === 'olist') {
      // Olist Envios: NF única, uma etiqueta por volume da expedição.
      const v = volumesOlist(garrafas);
      if ('erro' in v) { recusadas.push({ id, motivo: v.erro }); continue; }
      if (![1, v.quantidade].includes(Number(nf.qtdVolumes))) { recusadas.push({ id, motivo: `NF com ${nf.qtdVolumes} volumes (esperado ${v.quantidade})` }); continue; }
      prontas.push({ ...base, caixa: v.caixa, volumes: v.quantidade });
    } else {
      recusadas.push({ id, motivo: modo === 'correios'
        ? `${garrafas} garrafas numa NF dos Correios: o pedido devia ter sido separado (uma etiqueta por NF)`
        : `${garrafas} garrafas com forma de envio que não é Olist nem Correios` });
    }
  }

  // O Tiny só agrupa NFs com a mesma transportadora (na Olist: Pax, Jadlog, J&T... são separadas).
  const grupos = new Map<string, typeof prontas>();
  for (const n of prontas) { const k = `${n.formaEnvio}|${n.transportador}`; grupos.set(k, [...(grupos.get(k) ?? []), n]); }
  const previa = [...grupos.entries()].map(([k, notas]) => ({
    idFormaEnvio: Number(k.split('|')[0]), transportador: notas[0].transportador, notas: notas.map(n => ({ nf: n.numero, cliente: n.cliente, garrafas: n.garrafas, embalagem: EMBALAGENS[n.caixa].nome, volumes: n.volumes })),
  }));
  if (!prontas.length) return { ok: false, executado: false, recusadas };
  if (args.confirmar !== true) return { ok: true, executado: false, previa: true, agrupamentos: previa, recusadas };

  const resultado: any[] = [];
  for (const [k, notas] of grupos) {
    const forma = Number(k.split('|')[0]);
    const porNota = new Map(notas.map(n => [n.id, n]));
    let ag: any;
    try { ag = await tiny.criarAgrupamento({ idsNotasFiscais: notas.map(n => n.id) }); }
    catch (e: any) {
      resultado.push({ idFormaEnvio: forma, transportador: notas[0].transportador, erro: e.message, notas: notas.map(n => ({ nf: n.numero, erro: 'agrupamento não criado' })) });
      continue;
    }
    const det = await tiny.obterAgrupamento(ag.id);
    const linhas: any[] = [];
    for (const exp of det.expedicoes ?? []) {
      const idNota = Number(exp.notaFiscal?.id ?? exp.idObjeto);
      const n = porNota.get(idNota);
      if (!n) continue;
      const e = EMBALAGENS[n.caixa];
      try {
        // O PUT substitui a expedição inteira: sem "logistica" o Tiny apaga a forma de frete.
        await tiny.alterarExpedicao(ag.id, exp.id, {
          volume: { embalagem: { id: e.id, tipo: 2 }, largura: e.largura, altura: e.altura, comprimento: e.comprimento,
            pesoBruto: e.pesoBruto, quantidadeVolumes: n.volumes },
          logistica: logisticaCom(exp.logistica, n.formaFrete),
        });
        linhas.push({ nf: n.numero, embalagem: e.nome, volumes: n.volumes });
      } catch (err: any) {
        linhas.push({ nf: n.numero, erro: `embalagem não definida: ${err.message}` });
      }
    }
    // Relê para confirmar a embalagem gravada.
    const conf = await tiny.obterAgrupamento(ag.id);
    for (const exp of conf.expedicoes ?? []) {
      const n = porNota.get(Number(exp.notaFiscal?.id ?? exp.idObjeto));
      const linha = n && linhas.find(l => l.nf === n.numero);
      if (n && linha && !linha.erro && Number(exp.volume?.embalagem?.id) !== EMBALAGENS[n.caixa].id) {
        linha.erro = `embalagem gravada "${exp.volume?.embalagem?.descricao}" diferente da esperada`;
      }
      if (n && linha && !linha.erro && n.formaFrete && !exp.logistica?.formaFrete) {
        linha.erro = 'forma de frete ficou vazia na expedição';
      }
    }
    resultado.push({ agrupamento: det.identificacao ?? ag.id, idAgrupamento: ag.id, idFormaEnvio: forma, transportador: notas[0].transportador, notas: linhas });
  }
  const comErro = resultado.flatMap(r => r.notas.filter((l: any) => l.erro));
  return {
    ok: comErro.length === 0, executado: true, agrupamentos: resultado, recusadas,
    observacao: 'Agrupamentos criados e pendentes. Concluir expedição, etiquetas e coleta ficam com o Ken.',
  };
}

// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// 4. Marcar pedidos (marcador do Tiny) para correção manual

async function marcarPedidos(args: any, tiny: Tiny) {
  const lista: { idPedido: number; marcador: string }[] = (args.pedidos ?? []).map((x: any) => ({
    idPedido: Number(x.idPedido), marcador: String(x.marcador ?? args.marcador ?? 'Corrigir').slice(0, 50),
  }));
  if (!lista.length || lista.some(x => !x.idPedido)) return { ok: false, erro: 'Informe pedidos: [{ idPedido, marcador? }].' };
  const linhas: any[] = [];
  for (const x of lista) {
    const p = await tiny.obterPedido(x.idPedido);
    const ja = (p.marcadores ?? []).some((m: any) => String(m.descricao).toLowerCase() === x.marcador.toLowerCase());
    linhas.push({ idPedido: x.idPedido, pedido: p.numeroPedido, shopify: p.ecommerce?.numeroPedidoEcommerce, marcador: x.marcador, jaTinha: ja });
  }
  if (args.confirmar !== true) return { ok: true, executado: false, previa: true, pedidos: linhas };
  for (const l of linhas) {
    if (l.jaTinha) continue;
    try { await tiny.criarMarcadores(l.idPedido, [l.marcador]); l.marcado = true; }
    catch (e: any) { l.erro = e.message; }
  }
  return { ok: linhas.every(l => !l.erro), executado: true, pedidos: linhas };
}

export const ferramentas: Ferramenta[] = [
  {
    name: 'tiny_marcar_pedidos',
    description: 'ESCRITA. Põe um marcador (tag) do Tiny em um ou mais pedidos, ex. "Corrigir - endereço", para a correção manual. Não altera mais nada no pedido; não repete marcador que o pedido já tem. Sem confirmar: true, só mostra a prévia.',
    inputSchema: {
      type: 'object',
      properties: {
        pedidos: { type: 'array', items: { type: 'object', properties: { idPedido: { type: 'integer' }, marcador: { type: 'string' } }, required: ['idPedido'] } },
        marcador: { type: 'string', description: 'Marcador padrão quando o pedido não traz o seu (padrão "Corrigir")' },
        confirmar: { type: 'boolean' },
      },
      required: ['pedidos'],
    },
    handler: marcarPedidos,
  },
  {
    name: 'tiny_corrigir_pedido_b2c',
    description:
      'ESCRITA. Corrige pedido B2C (pessoa física) importado do Shopify, situação 0 ou 3 e sem NF, pela API v3: ajusta só o preço unitário dos itens para o total da NF ficar igual ao Shopify ou até R$ 0,01 abaixo. Desconto, frete e outras despesas ficam como vieram (a API não altera); o preço compensa, então pode não ser Shopify ÷ 1,195. Endereço (endereco), depósito diferente de Grupo K e trocarParaSedex não são alterados: viram bloqueio para corrigir à mão. Não mexe em cliente, SKU, quantidades nem no cadastro. Relê e verifica depois de salvar. Sem confirmar: true, só mostra a prévia.',
    inputSchema: {
      type: 'object',
      properties: {
        idPedido: { type: 'integer' },
        valorShopify: { type: 'number', description: 'Total pago no Shopify' },
        endereco: {
          type: 'object', description: 'Opcional: valores certos vindos do Shopify',
          properties: { numero: { type: 'string' }, complemento: { type: 'string' }, bairro: { type: 'string' } },
        },
        trocarParaSedex: { type: 'boolean', description: 'Uso pontual, só com pedido do Ken: troca o envio para Correios / SEDEX' },
        confirmar: { type: 'boolean' },
      },
      required: ['idPedido', 'valorShopify'],
    },
    handler: corrigirPedidoB2C,
  },
  {
    name: 'tiny_desmembrar_pedido',
    description:
      'ESCRITA. Separa pedido B2C do Shopify com mais de 6 garrafas enviado pelos Correios (uma etiqueta por NF) em partes de até 6 (6 + 6 + resto), uma NF por caixa. Olist Envios não separa: devolve nadaAFazer e a quantidade de volumes da expedição. Outras formas de envio: recusa (manual). A parte 1 fica no pedido original (vínculo com o Shopify, frete e resto do desconto); as demais viram pedidos novos com a observação "Parte k/n do pedido Shopify #X". O pedido precisa estar com o total igual ao Shopify (rode tiny_corrigir_pedido_b2c antes). Sem confirmar: true, só mostra a prévia.',
    inputSchema: {
      type: 'object',
      properties: { idPedido: { type: 'integer' }, valorShopify: { type: 'number' }, confirmar: { type: 'boolean' } },
      required: ['idPedido', 'valorShopify'],
    },
    handler: desmembrarPedido,
  },
  {
    name: 'tiny_criar_expedicao',
    description:
      'ESCRITA. Cria agrupamentos de expedição (um por forma de envio) com NFs B2C autorizadas e define em cada uma a Caixa de Transporte QTZ 750 de 1, 2, 4 ou 6 garrafas. NF até 6 garrafas: 1 volume. Olist Envios acima de 6: NF única com um volume por caixa (só se as caixas forem do mesmo tamanho). Correios acima de 6: recusa (devia ter sido separado). Não conclui a expedição nem gera etiqueta. Sem confirmar: true, só mostra a prévia.',
    inputSchema: {
      type: 'object',
      properties: { idsAgrupamentos: { type: 'array', items: { type: 'integer' }, description: 'Reparo: ids de agrupamentos já criados cujas expedições ficaram sem forma de frete' },
        idsNotas: { type: 'array', items: { type: 'integer' } }, confirmar: { type: 'boolean' } },
      required: [],
    },
    handler: criarExpedicao,
  },
  ...ferramentasFinanceiro,
  ...ferramentasEstoque,
];

/** Compara campo de endereço ignorando acento, maiúscula e pontuação; bairro cortado pelo Tiny (30 caracteres) vale. */
export function mesmoCampoEndereco(campo: string, tiny: unknown, shopify: unknown): boolean {
  const n = (v: unknown) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const a = n(tiny), b = n(shopify);
  if (a === b) return true;
  if (campo === 'bairro' && String(tiny ?? '').length >= 29 && b.startsWith(a)) return true;
  return false;
}
