// tiny_baixar_contas_receber: dá baixa (recebimento) em contas a receber do Tiny.
// Mesmo padrão das outras ferramentas: sem `confirmar: true` só mostra a prévia; com
// `confirmar: true` baixa uma conta por vez, relê cada uma e confere a situação.

import { r2 } from './regras.ts';
import type { Tiny } from './tiny.ts';
import type { Ferramenta } from './ferramentas.ts';

const MAX_CONTAS = 50;
/** Situações que ainda aceitam baixa. */
const BAIXAVEIS = new Set(['aberto', 'parcial', 'atrasadas']);

export interface ContaParaBaixar {
  id: number;
  /** Data do recebimento (dd/mm/aaaa ou aaaa-mm-dd). Sem ela, usa a data geral. */
  data?: string;
  /** Valor recebido. Sem ele, usa o saldo da conta (baixa total). */
  valorPago?: number;
  historico?: string;
}

/** Aceita dd/mm/aaaa ou aaaa-mm-dd; devolve dd/mm/aaaa ou um erro. */
export function dataBaixa(v: unknown, hoje = new Date()): { data: string } | { erro: string } {
  const s = String(v ?? '').trim();
  let d: number, m: number, a: number;
  let x = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (x) { d = +x[1]; m = +x[2]; a = +x[3]; }
  else if ((x = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s))) { a = +x[1]; m = +x[2]; d = +x[3]; }
  else return { erro: `data "${s}" inválida: use dd/mm/aaaa` };
  const dt = new Date(Date.UTC(a, m - 1, d));
  if (dt.getUTCFullYear() !== a || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return { erro: `data "${s}" não existe` };
  const limite = Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate()) + 86400000; // tolera fuso
  if (dt.getTime() > limite) return { erro: `data ${s} está no futuro` };
  if (a < 2019) return { erro: `data ${s} anterior a 2019` };
  const p2 = (n: number) => String(n).padStart(2, '0');
  return { data: `${p2(d)}/${p2(m)}/${a}` };
}

function resumoConta(c: any) {
  return {
    id: c.id,
    cliente: c.cliente?.nome ?? null,
    documento: c.numeroDocumento ?? null,
    historico: c.historico ?? null,
    vencimento: c.dataVencimento ?? null,
    valor: c.valor ?? null,
    saldo: c.saldo ?? null,
    situacao: c.situacao ?? null,
  };
}

async function baixarContasReceber(args: any, tiny: Tiny) {
  const confirmar = args?.confirmar === true;
  const lista: ContaParaBaixar[] = Array.isArray(args?.contas) ? args.contas : [];
  if (!lista.length) return { erro: 'Informe contas: [{ id, data?, valorPago?, historico? }]' };
  if (lista.length > MAX_CONTAS) return { erro: `No máximo ${MAX_CONTAS} contas por chamada (vieram ${lista.length})` };
  const ids = lista.map(c => Number(c?.id));
  if (ids.some(id => !Number.isInteger(id) || id <= 0)) return { erro: 'Todo item de contas precisa de um id inteiro' };
  if (new Set(ids).size !== ids.length) return { erro: 'Há id repetido em contas' };

  const contaDestino = args?.idContaDestino ? { id: Number(args.idContaDestino) } : undefined;
  const categoria = args?.idCategoria ? { id: Number(args.idCategoria) } : undefined;

  // 1. Prévia: lê cada conta e monta o corpo da baixa.
  const planos: any[] = [];
  for (const item of lista) {
    const linha: any = { id: Number(item.id) };
    planos.push(linha);
    let conta: any;
    try { conta = await tiny.obterContaReceber(linha.id); }
    catch (e: any) { linha.bloqueio = `não consegui ler a conta: ${e?.message ?? e}`; continue; }
    Object.assign(linha, resumoConta(conta));

    const bloqueios: string[] = [];
    if (!BAIXAVEIS.has(String(conta?.situacao))) bloqueios.push(`situação "${conta?.situacao}" não aceita baixa`);
    const saldo = r2(Number(conta?.saldo ?? conta?.valor ?? 0));
    if (!(saldo > 0)) bloqueios.push('saldo zerado');

    const dataInformada = item.data ?? args?.data;
    let data: string | undefined;
    if (dataInformada === undefined || dataInformada === '') bloqueios.push('falta a data do recebimento (data geral ou por conta)');
    else {
      const d = dataBaixa(dataInformada);
      if ('erro' in d) bloqueios.push(d.erro); else data = d.data;
    }

    let valorPago = saldo;
    if (item.valorPago !== undefined) {
      valorPago = r2(Number(item.valorPago));
      if (!(valorPago > 0)) bloqueios.push(`valorPago ${item.valorPago} inválido`);
      else if (valorPago > saldo + 0.005) bloqueios.push(`valorPago ${valorPago.toFixed(2)} maior que o saldo ${saldo.toFixed(2)}`);
    }

    const corpo: any = { data, valorPago };
    const historico = item.historico ?? args?.historico;
    if (historico) corpo.historico = String(historico);
    if (contaDestino) corpo.contaDestino = contaDestino;
    if (categoria) corpo.categoria = categoria;

    linha.baixa = { ...corpo, tipo: valorPago < saldo - 0.005 ? 'parcial' : 'total' };
    linha._corpo = corpo;
    if (bloqueios.length) linha.bloqueio = bloqueios.join('; ');
  }

  const prontas = planos.filter(p => !p.bloqueio);
  const totalBaixa = r2(prontas.reduce((s, p) => s + p._corpo.valorPago, 0));
  const limpar = (p: any) => { const { _corpo, ...resto } = p; return resto; };

  if (!confirmar) {
    return {
      previa: true,
      contas: planos.map(limpar),
      resumo: { prontas: prontas.length, bloqueadas: planos.length - prontas.length, totalBaixa },
      aviso: 'Nada foi gravado. As bloqueadas ficam de fora. Para baixar as prontas, chame de novo com confirmar: true.',
    };
  }

  // 2. Execução: uma conta por vez; relê e confere.
  const resultado: any[] = [];
  for (const p of planos) {
    if (p.bloqueio) { resultado.push({ ...limpar(p), executado: false }); continue; }
    try {
      await tiny.baixarContaReceber(p.id, p._corpo);
    } catch (e: any) {
      resultado.push({ ...limpar(p), executado: false, erro: String(e?.message ?? e) });
      continue;
    }
    let depois: any = null;
    try { depois = await tiny.obterContaReceber(p.id); } catch { /* conferência abaixo acusa */ }
    const esperado = p.baixa.tipo === 'total' ? 'pago' : 'parcial';
    const saldoDepois = depois ? r2(Number(depois.saldo ?? 0)) : null;
    const saldoEsperado = r2(Number(p.saldo) - p._corpo.valorPago);
    const confere = !!depois && depois.situacao === esperado &&
      (saldoDepois === null || Math.abs(saldoDepois - saldoEsperado) < 0.01);
    resultado.push({
      ...limpar(p), executado: true,
      depois: depois ? { situacao: depois.situacao, saldo: saldoDepois, dataLiquidacao: depois.dataLiquidacao ?? null } : null,
      verificacao: confere ? 'ok' : `conferir no Tiny: esperado ${esperado} com saldo ${saldoEsperado.toFixed(2)}`,
    });
  }
  const baixadas = resultado.filter(r => r.executado);
  return {
    executado: baixadas.length > 0,
    contas: resultado,
    resumo: {
      baixadas: baixadas.length,
      comDivergencia: baixadas.filter(r => r.verificacao !== 'ok').length,
      naoBaixadas: resultado.length - baixadas.length,
      totalBaixado: r2(baixadas.reduce((s, r) => s + r.baixa.valorPago, 0)),
    },
  };
}

export const ferramentasFinanceiro: Ferramenta[] = [
  {
    name: 'tiny_baixar_contas_receber',
    description:
      'ESCRITA. Dá baixa (recebimento) em contas a receber do Tiny, uma por vez, e relê cada uma para conferir a situação. ' +
      'Para cada conta: id, data do recebimento (dd/mm/aaaa, a do extrato bancário; não aceita data futura), valorPago opcional ' +
      '(sem ele, baixa o saldo inteiro) e histórico opcional. Só baixa contas em aberto, parcial ou atrasadas e nunca acima do saldo. ' +
      'Conta destino e categoria: se omitidas, o Tiny usa as da própria conta. Até 50 contas por chamada. Não estorna nem exclui. ' +
      'Sem confirmar: true, só mostra a prévia.',
    inputSchema: {
      type: 'object',
      properties: {
        contas: {
          type: 'array', maxItems: MAX_CONTAS,
          items: {
            type: 'object',
            properties: {
              id: { type: 'integer', description: 'id da conta a receber no Tiny' },
              data: { type: 'string', description: 'Data do recebimento dd/mm/aaaa (sobrepõe a data geral)' },
              valorPago: { type: 'number', description: 'Opcional; sem ele baixa o saldo inteiro' },
              historico: { type: 'string' },
            },
            required: ['id'],
          },
        },
        data: { type: 'string', description: 'Data do recebimento para todas as contas sem data própria (dd/mm/aaaa)' },
        historico: { type: 'string', description: 'Histórico para todas as contas sem histórico próprio' },
        idContaDestino: { type: 'integer', description: 'Opcional: conta financeira que recebeu' },
        idCategoria: { type: 'integer', description: 'Opcional: categoria de receita' },
        confirmar: { type: 'boolean' },
      },
      required: ['contas'],
    },
    handler: baixarContasReceber,
  },
];
