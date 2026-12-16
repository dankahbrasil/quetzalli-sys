// Cliente mínimo das APIs do Tiny (Olist ERP) usado pelas ferramentas de faturamento.
// v3 (OAuth, a mesma do conector atual) para ler e para itens, pedidos novos e expedição.
// v2 (token fixo) só para pedido.obter/pedido.alterar: é o único jeito de mudar desconto,
// frete, depósito e endereço de um pedido já importado.

export const URL_V3 = 'https://api.tiny.com.br/public-api/v3';
export const URL_V2 = 'https://api.tiny.com.br/api2';

export interface TinyConfig {
  /** Devolve o access token OAuth da v3 (o conector atual já faz isso). */
  tokenV3?: () => Promise<string>;
  /**
   * Alternativa a tokenV3: usa a função de chamada da v3 que o worker já tem
   * (renova o token em 401 e espera em 429). Deve devolver o JSON ou lançar erro.
   */
  chamarV3?: (metodo: string, caminho: string, corpo?: unknown) => Promise<any>;
  /** Token da API v2 (Configurações > Integrações > API no Tiny). Guardar como secret do worker. */
  tokenV2?: string;
  fetch?: typeof fetch;
}

export class TinyErro extends Error {
  status?: number;
  corpo?: unknown;
  constructor(msg: string, status?: number, corpo?: unknown) {
    super(msg);
    this.status = status;
    this.corpo = corpo;
  }
}

export class Tiny {
  private f: typeof fetch;
  private cfg: TinyConfig;
  constructor(cfg: TinyConfig) {
    this.cfg = cfg;
    // fetch solto como método perde o "this" no Cloudflare Workers (Illegal invocation)
    this.f = cfg.fetch ?? ((input, init) => fetch(input, init));
  }

  async v3<T = any>(metodo: 'GET' | 'POST' | 'PUT', caminho: string, corpo?: unknown): Promise<T> {
    if (this.cfg.chamarV3) return this.cfg.chamarV3(metodo, caminho, corpo);
    if (!this.cfg.tokenV3) throw new TinyErro('Tiny v3 sem token configurado');
    const token = await this.cfg.tokenV3();
    const r = await this.f(URL_V3 + caminho, {
      method: metodo,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const texto = await r.text();
    const json = texto ? safeJson(texto) : null;
    if (!r.ok) {
      throw new TinyErro(`Tiny v3 ${metodo} ${caminho}: HTTP ${r.status} ${resumoErro(json) ?? texto.slice(0, 300)}`, r.status, json);
    }
    return json as T;
  }

  async v2<T = any>(servico: string, params: Record<string, string>): Promise<T> {
    if (!this.cfg.tokenV2) {
      throw new TinyErro('Falta o token da API 2.0 do Tiny: cadastrar o segredo TINY_API2_TOKEN no worker quetzalli-tiny.');
    }
    const form = new URLSearchParams({ token: this.cfg.tokenV2, formato: 'json', ...params });
    const r = await this.f(`${URL_V2}/${servico}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const json: any = safeJson(await r.text());
    const ret = json?.retorno;
    if (!r.ok || !ret || ret.status !== 'OK') {
      const erros = (ret?.erros ?? []).map((e: any) => e?.erro ?? JSON.stringify(e)).join('; ');
      throw new TinyErro(`Tiny v2 ${servico}: ${erros || `HTTP ${r.status}`}`, r.status, json);
    }
    return ret as T;
  }

  obterPedido(id: number) { return this.v3('GET', `/pedidos/${id}`); }
  obterNota(id: number) { return this.v3('GET', `/notas/${id}`); }
  criarPedido(corpo: unknown) { return this.v3<{ id: number; numeroPedido: string }>('POST', '/pedidos', corpo); }
  atualizarPedido(id: number, corpo: unknown) { return this.v3('PUT', `/pedidos/${id}`, corpo); }
  /** Substitui a grade de itens; o Tiny recalcula totais, impostos e parcelas. */
  criarMarcadores(id: number, descricoes: string[]) { return this.v3('POST', `/pedidos/${id}/marcadores`, descricoes.map(descricao => ({ descricao }))); }
  atualizarContato(id: number, corpo: unknown) { return this.v3('PUT', `/contatos/${id}`, corpo); }
  atualizarItensPedido(id: number, itens: unknown[]) { return this.v3('PUT', `/pedidos/${id}/itens`, { itens }); }
  criarAgrupamento(corpo: unknown) { return this.v3<{ id: number; idsExpedicao: number[] }>('POST', '/expedicao', corpo); }
  adicionarAoAgrupamento(id: number, idsNotasFiscais: number[]) { return this.v3('POST', `/expedicao/${id}/origens`, { idsNotasFiscais }); }
  obterAgrupamento(id: number) { return this.v3('GET', `/expedicao/${id}`); }
  alterarExpedicao(idAgrupamento: number, idExpedicao: number, corpo: unknown) {
    return this.v3('PUT', `/expedicao/${idAgrupamento}/expedicao/${idExpedicao}`, corpo);
  }

  obterContaReceber(id: number) { return this.v3('GET', `/contas-receber/${id}`); }
  /** POST /contas-receber/{id}/baixar (204). Campos omitidos usam os valores da própria conta. */
  baixarContaReceber(id: number, corpo: unknown) { return this.v3('POST', `/contas-receber/${id}/baixar`, corpo); }

  // Estoque, cadastro e custo (src/estoque.ts)
  listarProdutos(q: Record<string, string | number>) { return this.v3('GET', `/produtos?${qs(q)}`); }
  obterProduto(id: number) { return this.v3('GET', `/produtos/${id}`); }
  criarProduto(corpo: unknown) { return this.v3<{ id: number; codigo: string }>('POST', '/produtos', corpo); }
  atualizarProduto(id: number, corpo: unknown) { return this.v3('PUT', `/produtos/${id}`, corpo); }
  /** POST /produtos/{id}/custos: registra preço de custo e custo médio (histórico de custos). */
  incluirCusto(id: number, custos: unknown[]) { return this.v3('POST', `/produtos/${id}/custos`, custos); }
  obterEstoque(id: number) { return this.v3('GET', `/estoque/${id}`); }
  /** POST /estoque/{id}: tipo E, S ou B, quantidade, precoUnitario, observacoes, deposito {id}. */
  lancarEstoque(id: number, corpo: unknown) { return this.v3<{ idLancamento: number }>('POST', `/estoque/${id}`, corpo); }
  logsEstoque(id: number, q: Record<string, string | number>) { return this.v3('GET', `/estoque/${id}/logs-movimentacao?${qs(q)}`); }
  marcarNota(id: number, descricoes: string[]) { return this.v3('POST', `/notas/${id}/marcadores`, descricoes.map(descricao => ({ descricao }))); }

  async obterPedidoV2(id: number): Promise<any> {
    const ret = await this.v2('pedido.obter.php', { id: String(id) });
    return ret.pedido;
  }

  async alterarPedidoV2(id: number, pedido: unknown): Promise<void> {
    // pedido.alterar só aceita XML (o pedido.incluir aceita XML ou JSON); JSON chega vazio:
    // "Dados do pedido não informados".
    await this.v2('pedido.alterar.php', { id: String(id), pedido: pedidoParaXml(pedido) });
  }
}

const escXml = (v: unknown) => String(v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/**
 * Serializa no XML da API v2. Listas vêm no formato JSON do Tiny ([{ item: {...} }, ...])
 * e viram elementos repetidos (<itens><item>...</item><item>...</item></itens>).
 * Campos undefined ou null são omitidos.
 */
function elementoXml(nome: string, valor: unknown): string {
  if (valor === undefined || valor === null) return '';
  if (Array.isArray(valor)) {
    const filhos = valor.map(x => (x && typeof x === 'object' && !Array.isArray(x))
      ? Object.entries(x).map(([k, v]) => elementoXml(k, v)).join('')
      : '').join('');
    return `<${nome}>${filhos}</${nome}>`;
  }
  if (typeof valor === 'object') {
    return `<${nome}>${Object.entries(valor as object).map(([k, v]) => elementoXml(k, v)).join('')}</${nome}>`;
  }
  return `<${nome}>${escXml(valor)}</${nome}>`;
}

export function pedidoParaXml(pedido: unknown): string {
  return '<?xml version="1.0" encoding="UTF-8"?>' + elementoXml('pedido', pedido);
}

function qs(q: Record<string, string | number>): string {
  return new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)])).toString();
}

function safeJson(t: string): any {
  try { return JSON.parse(t); } catch { return null; }
}

function resumoErro(j: any): string | null {
  if (!j) return null;
  const det = Array.isArray(j.detalhes) ? j.detalhes.map((d: any) => `${d.campo}: ${d.mensagem}`).join('; ') : '';
  return [j.mensagem, det].filter(Boolean).join(' | ') || null;
}
