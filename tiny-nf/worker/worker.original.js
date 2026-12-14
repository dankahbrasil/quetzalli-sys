// src/tiny.ts
var API_BASE = "https://api.tiny.com.br/public-api/v3";
var AUTH_URL = "https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect/auth";
var TOKEN_URL = "https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect/token";
var TOKEN_KEY = "oauth:tokens";
var REFRESH_MARGIN_MS = 5 * 60 * 1e3;
var TinyError = class extends Error {
  status;
  data;
  constructor(status, data, message) {
    super(message ?? `Tiny respondeu ${status}`);
    this.status = status;
    this.data = data;
  }
};
async function loadTokens(env) {
  const raw = await env.TINY_KV.get(TOKEN_KEY);
  return raw ? JSON.parse(raw) : null;
}
async function saveTokens(env, t) {
  const now = Date.now();
  const ts = {
    access_token: String(t.access_token),
    refresh_token: String(t.refresh_token),
    expires_at: now + Number(t.expires_in ?? 14400) * 1e3,
    refresh_expires_at: now + Number(t.refresh_expires_in ?? 86400) * 1e3,
    updated_at: now
  };
  await env.TINY_KV.put(TOKEN_KEY, JSON.stringify(ts));
  return ts;
}
async function tokenRequest(env, params) {
  const body = new URLSearchParams({
    client_id: env.TINY_CLIENT_ID,
    client_secret: env.TINY_CLIENT_SECRET,
    ...params
  });
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new TinyError(res.status, data, `Falha ao obter token do Tiny (${res.status})`);
  }
  return saveTokens(env, data);
}
function exchangeCode(env, code, redirectUri) {
  return tokenRequest(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri });
}
async function refreshTokens(env) {
  const current = await loadTokens(env);
  if (!current) throw new TinyError(401, null, "Tiny n\xE3o autorizado. Abra /oauth/start para conectar.");
  return tokenRequest(env, { grant_type: "refresh_token", refresh_token: current.refresh_token });
}
async function accessToken(env) {
  let t = await loadTokens(env);
  if (!t) throw new TinyError(401, null, "Tiny n\xE3o autorizado. Abra /oauth/start para conectar.");
  if (t.expires_at - Date.now() < REFRESH_MARGIN_MS) t = await refreshTokens(env);
  return t.access_token;
}
async function tiny(env, method, path, req = {}) {
  if (!path.startsWith("/")) throw new Error("O caminho precisa come\xE7ar com /");
  const url = new URL(API_BASE + path);
  for (const [k, v] of Object.entries(req.query ?? {})) {
    if (v === void 0 || v === null || v === "") continue;
    if (Array.isArray(v)) v.forEach((item) => url.searchParams.append(k, String(item)));
    else url.searchParams.set(k, String(v));
  }
  let retriedAuth = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    const token = await accessToken(env);
    const res = await fetch(url.toString(), {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...req.body !== void 0 ? { "Content-Type": "application/json" } : {}
      },
      body: req.body !== void 0 ? JSON.stringify(req.body) : void 0
    });
    if (res.status === 401 && !retriedAuth) {
      retriedAuth = true;
      await refreshTokens(env);
      continue;
    }
    if (res.status === 429 || res.status === 503) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    if (res.status === 204) return { ok: true };
    const text = await res.text();
    let data = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
    }
    if (!res.ok) throw new TinyError(res.status, data, describeError(res.status, data));
    return data;
  }
  throw new TinyError(429, null, "Tiny limitou as requisi\xE7\xF5es. Tente novamente em instantes.");
}
function describeError(status, data) {
  const d = data;
  const detalhes = d?.detalhes?.map((x) => `${x.campo ?? ""}: ${x.mensagem ?? ""}`).join("; ");
  return `Tiny ${status}: ${d?.mensagem ?? "erro"}${detalhes ? ` (${detalhes})` : ""}`;
}

// src/tools.ts
var ALIQUOTA_IPI = 0.195;
var DEPOSITO_PADRAO = /grupo\s*k/i;
var SITUACAO_PEDIDO = {
  0: "Aberta",
  1: "Faturada",
  2: "Cancelada",
  3: "Aprovada",
  4: "Preparando envio",
  5: "Enviada",
  6: "Entregue",
  7: "Pronto para envio",
  8: "Dados incompletos",
  9: "N\xE3o entregue",
  10: "Em devolu\xE7\xE3o"
};
var paginacao = {
  limit: { type: "integer", description: "Itens por p\xE1gina (padr\xE3o 50, m\xE1x. 100)" },
  offset: { type: "integer", description: "Deslocamento para paginar" }
};
var confirmar = {
  type: "boolean",
  description: "true para executar de fato. Sem true, a ferramenta s\xF3 mostra a pr\xE9via do que seria enviado."
};
function lim(args) {
  return Math.min(Number(args.limit ?? 50), 100);
}
function num(v) {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const s = v.trim();
    const n = s.includes(",") ? Number(s.replace(/\./g, "").replace(",", ".")) : Number(s);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}
function norm(s) {
  return String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}
function round2(n) {
  return Math.round(n * 100) / 100;
}
async function audit(env, tool, args, result) {
  const key = `audit:${(/* @__PURE__ */ new Date()).toISOString()}:${tool}`;
  await env.TINY_KV.put(key, JSON.stringify({ tool, args, result }), { expirationTtl: 60 * 60 * 24 * 180 });
}
async function writeOrPreview(env, tool, args, preview, exec) {
  if (args.confirmar !== true) {
    return { modo: "pr\xE9via", nada_foi_alterado: true, enviaria: preview, para_executar: "repita com confirmar: true" };
  }
  const result = await exec();
  await audit(env, tool, args, result);
  return { modo: "executado", resultado: result };
}
function auditarPedido(p, valorEsperado) {
  const alertas = [];
  const total = num(p.valorTotalPedido);
  const produtos = num(p.valorTotalProdutos);
  const frete = num(p.valorFrete);
  const desconto = num(p.valorDesconto);
  const outras = num(p.valorOutrasDespesas);
  const base = produtos + frete + outras - desconto;
  const ipiImplicito = round2(total - base);
  const aliquota = base > 0 ? ipiImplicito / base : null;
  if (valorEsperado !== void 0 && Math.abs(round2(total) - round2(valorEsperado)) > 0.01) {
    alertas.push(`Total do Tiny ${total.toFixed(2)} diferente do esperado ${valorEsperado.toFixed(2)} (pedido do Shopify). Ajuste o pre\xE7o l\xEDquido (\xF71,195).`);
  }
  if (aliquota !== null && Math.abs(aliquota - ALIQUOTA_IPI) > 3e-3) {
    alertas.push(`IPI impl\xEDcito de ${(aliquota * 100).toFixed(2)}% (esperado 19,5%). Confira pre\xE7o l\xEDquido e desconto.`);
  }
  const cliente = p.cliente ?? {};
  const end = cliente.endereco ?? {};
  if (end.complemento && end.bairro && norm(end.complemento).includes(norm(end.bairro))) {
    alertas.push(`Bairro repetido no complemento ("${end.complemento}").`);
  }
  if (cliente.endereco && !end.numero) alertas.push("Endere\xE7o do cliente sem n\xFAmero.");
  const transp = p.transportador ?? {};
  const formaEnvio = transp.formaEnvio ?? {};
  if (!formaEnvio.id) alertas.push("Forma de envio em branco.");
  const deposito = p.deposito ?? {};
  if (deposito.nome && !DEPOSITO_PADRAO.test(String(deposito.nome))) {
    alertas.push(`Dep\xF3sito "${deposito.nome}" (padr\xE3o da opera\xE7\xE3o: Grupo K).`);
  }
  const pag = p.pagamento ?? {};
  const categoria = norm((pag.categoria ?? {}).nome);
  const forma = norm((pag.formaRecebimento ?? {}).nome);
  const pj = cliente.tipoPessoa === "J";
  if ((pj || categoria === "evento") && forma && !forma.includes("boleto")) {
    alertas.push(`Pedido B2B com recebimento "${(pag.formaRecebimento ?? {}).nome}" (padr\xE3o B2B: boleto 15 dias).`);
  }
  const parcelas = Array.isArray(pag.parcelas) ? pag.parcelas : [];
  if (parcelas.length) {
    const soma = round2(parcelas.reduce((s, x) => s + num(x.valor), 0));
    if (Math.abs(soma - total) > 0.01) alertas.push(`Parcelas somam ${soma.toFixed(2)} e o pedido ${total.toFixed(2)}.`);
  }
  const itens = Array.isArray(p.itens) ? p.itens : [];
  return {
    id: p.id,
    numero: p.numeroPedido,
    pedido_ecommerce: (p.ecommerce ?? {}).numeroPedidoEcommerce ?? null,
    situacao: SITUACAO_PEDIDO[Number(p.situacao)] ?? p.situacao,
    cliente: { nome: cliente.nome, cpfCnpj: cliente.cpfCnpj, tipoPessoa: cliente.tipoPessoa },
    natureza: (p.naturezaOperacao ?? {}).nome ?? null,
    lista_preco: (p.listaPreco ?? {}).nome ?? null,
    totais: { produtos, frete, desconto, outras, ipi_implicito: ipiImplicito, total },
    aliquota_ipi_implicita: aliquota === null ? null : round2(aliquota * 100),
    itens: itens.map((i) => {
      const prod = i.produto ?? {};
      return { sku: prod.sku, descricao: prod.descricao, quantidade: num(i.quantidade), valorUnitario: num(i.valorUnitario) };
    }),
    deposito: deposito.nome ?? null,
    forma_envio: formaEnvio.nome ?? null,
    pagamento: { forma: (pag.formaRecebimento ?? {}).nome ?? null, categoria: (pag.categoria ?? {}).nome ?? null },
    alertas,
    ok: alertas.length === 0
  };
}
async function buscarPedidoEcommerce(env, numero) {
  const lista = await tiny(env, "GET", "/pedidos", { query: { numeroPedidoEcommerce: numero, limit: 5 } });
  const itens = lista.itens ?? [];
  if (!itens.length) return null;
  return await tiny(env, "GET", `/pedidos/${itens[0].id}`);
}
var TOOLS = [
  {
    name: "tiny_listar_pedidos",
    description: "Lista pedidos de venda do Tiny. Situa\xE7\xE3o: 0 Aberta, 1 Faturada, 2 Cancelada, 3 Aprovada, 4 Preparando envio, 5 Enviada, 6 Entregue, 7 Pronto para envio, 8 Dados incompletos, 9 N\xE3o entregue, 10 Em devolu\xE7\xE3o. Datas no formato AAAA-MM-DD.",
    inputSchema: {
      type: "object",
      properties: {
        situacao: { type: "integer" },
        numero: { type: "integer", description: "N\xFAmero do pedido no Tiny" },
        numeroPedidoEcommerce: { type: "string", description: "N\xFAmero do pedido no Shopify, sem #" },
        nomeCliente: { type: "string" },
        cpfCnpj: { type: "string" },
        dataInicial: { type: "string" },
        dataFinal: { type: "string" },
        ...paginacao
      }
    },
    run: (env, a) => tiny(env, "GET", "/pedidos", {
      query: {
        situacao: a.situacao,
        numero: a.numero,
        numeroPedidoEcommerce: a.numeroPedidoEcommerce,
        nomeCliente: a.nomeCliente,
        cpfCnpj: a.cpfCnpj,
        dataInicial: a.dataInicial,
        dataFinal: a.dataFinal,
        orderBy: "desc",
        limit: lim(a),
        offset: a.offset
      }
    })
  },
  {
    name: "tiny_obter_pedido",
    description: "Detalhe completo de um pedido do Tiny pelo id interno (itens, valores, cliente, pagamento, transporte, dep\xF3sito, NF).",
    inputSchema: { type: "object", properties: { idPedido: { type: "integer" } }, required: ["idPedido"] },
    run: (env, a) => tiny(env, "GET", `/pedidos/${a.idPedido}`)
  },
  {
    name: "tiny_pedido_por_numero_shopify",
    description: "Encontra o pedido do Tiny a partir do n\xFAmero do pedido no Shopify (ex.: 10926) e devolve o detalhe completo.",
    inputSchema: { type: "object", properties: { numeroShopify: { type: "string" } }, required: ["numeroShopify"] },
    run: async (env, a) => await buscarPedidoEcommerce(env, String(a.numeroShopify).replace("#", "")) ?? { encontrado: false }
  },
  {
    name: "tiny_auditar_pedido",
    description: "Confere um pedido contra as regras da Quetzalli antes de faturar: total igual ao do Shopify (informe valorShopify), IPI impl\xEDcito de 19,5%, bairro no complemento, endere\xE7o sem n\xFAmero, forma de envio em branco, dep\xF3sito diferente de Grupo K, B2B sem boleto e parcelas que n\xE3o fecham com o total. Aceite idPedido ou numeroShopify.",
    inputSchema: {
      type: "object",
      properties: {
        idPedido: { type: "integer" },
        numeroShopify: { type: "string" },
        valorShopify: { type: "number", description: "Total pago no Shopify, para comparar com o total do Tiny" }
      }
    },
    run: async (env, a) => {
      const p = a.idPedido ? await tiny(env, "GET", `/pedidos/${a.idPedido}`) : await buscarPedidoEcommerce(env, String(a.numeroShopify ?? "").replace("#", ""));
      if (!p) return { encontrado: false };
      return auditarPedido(p, a.valorShopify === void 0 ? void 0 : Number(a.valorShopify));
    }
  },
  {
    name: "tiny_auditar_pedidos_pendentes",
    description: "Audita de uma vez os pedidos ainda n\xE3o faturados (situa\xE7\xF5es Aberta e Aprovada, por padr\xE3o) e devolve s\xF3 o resumo e os alertas de cada um. Use antes de emitir notas.",
    inputSchema: {
      type: "object",
      properties: {
        situacoes: { type: "array", items: { type: "integer" }, description: "Padr\xE3o [0, 3]" },
        limite: { type: "integer", description: "M\xE1ximo de pedidos auditados (padr\xE3o 20, m\xE1x. 40)" }
      }
    },
    run: async (env, a) => {
      const situacoes = a.situacoes ?? [0, 3];
      const limite = Math.min(Number(a.limite ?? 20), 40);
      const resultado = [];
      for (const s of situacoes) {
        const lista = await tiny(env, "GET", "/pedidos", { query: { situacao: s, limit: limite, orderBy: "desc" } });
        for (const item of lista.itens ?? []) {
          if (resultado.length >= limite) break;
          const p = await tiny(env, "GET", `/pedidos/${item.id}`);
          resultado.push(auditarPedido(p));
        }
      }
      return {
        auditados: resultado.length,
        com_alerta: resultado.filter((r) => !r.ok).length,
        pedidos: resultado
      };
    }
  },
  {
    name: "tiny_listar_notas",
    description: "Lista notas fiscais. tipo S (sa\xEDda) ou E (entrada). Situa\xE7\xE3o: 1 Pendente, 2 Emitida, 3 Cancelada, 4 Aguardando recibo, 5 Rejeitada, 6 Autorizada, 7 Emitida DANFE, 8 Registrada, 9 Aguardando protocolo, 10 Denegada.",
    inputSchema: {
      type: "object",
      properties: {
        tipo: { type: "string", enum: ["S", "E"] },
        situacao: { type: "integer" },
        numero: { type: "integer" },
        numeroPedidoEcommerce: { type: "string" },
        cpfCnpj: { type: "string" },
        dataInicial: { type: "string" },
        dataFinal: { type: "string" },
        ...paginacao
      }
    },
    run: (env, a) => tiny(env, "GET", "/notas", {
      query: {
        tipo: a.tipo,
        situacao: a.situacao,
        numero: a.numero,
        numeroPedidoEcommerce: a.numeroPedidoEcommerce,
        cpfCnpj: a.cpfCnpj,
        dataInicial: a.dataInicial,
        dataFinal: a.dataFinal,
        orderBy: "desc",
        limit: lim(a),
        offset: a.offset
      }
    })
  },
  {
    name: "tiny_obter_nota",
    description: "Detalhe de uma nota fiscal pelo id interno.",
    inputSchema: { type: "object", properties: { idNota: { type: "integer" } }, required: ["idNota"] },
    run: (env, a) => tiny(env, "GET", `/notas/${a.idNota}`)
  },
  {
    name: "tiny_listar_produtos",
    description: "Lista produtos. Filtre por codigo (SKU), nome ou situa\xE7\xE3o (A ativo, I inativo, E exclu\xEDdo).",
    inputSchema: {
      type: "object",
      properties: {
        codigo: { type: "string" },
        nome: { type: "string" },
        situacao: { type: "string", enum: ["A", "I", "E"] },
        ...paginacao
      }
    },
    run: (env, a) => tiny(env, "GET", "/produtos", {
      query: { codigo: a.codigo, nome: a.nome, situacao: a.situacao, limit: lim(a), offset: a.offset }
    })
  },
  {
    name: "tiny_obter_produto",
    description: "Detalhe de um produto pelo id interno (pre\xE7os, tributa\xE7\xE3o, dimens\xF5es).",
    inputSchema: { type: "object", properties: { idProduto: { type: "integer" } }, required: ["idProduto"] },
    run: (env, a) => tiny(env, "GET", `/produtos/${a.idProduto}`)
  },
  {
    name: "tiny_obter_estoque",
    description: "Saldo, reservado e dispon\xEDvel de um produto, total e por dep\xF3sito.",
    inputSchema: { type: "object", properties: { idProduto: { type: "integer" } }, required: ["idProduto"] },
    run: (env, a) => tiny(env, "GET", `/estoque/${a.idProduto}`)
  },
  {
    name: "tiny_listar_contatos",
    description: "Busca clientes e fornecedores por nome ou CPF/CNPJ.",
    inputSchema: {
      type: "object",
      properties: { nome: { type: "string" }, cpfCnpj: { type: "string" }, ...paginacao }
    },
    run: (env, a) => tiny(env, "GET", "/contatos", {
      query: { nome: a.nome, cpfCnpj: a.cpfCnpj, limit: lim(a), offset: a.offset }
    })
  },
  {
    name: "tiny_listar_formas_envio",
    description: "Lista as formas de envio cadastradas (Correios, Lalamove, Olist Envios etc.) com seus ids.",
    inputSchema: { type: "object", properties: { nome: { type: "string" }, ...paginacao } },
    run: (env, a) => tiny(env, "GET", "/formas-envio", { query: { nome: a.nome, limit: lim(a), offset: a.offset } })
  },
  {
    name: "tiny_consulta",
    description: "Consulta de leitura (GET) a qualquer endpoint da API v3 do Tiny que n\xE3o tenha ferramenta pr\xF3pria. Ex.: path '/depositos'. N\xE3o altera dados.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Caminho come\xE7ando com /, ex. /depositos" },
        query: { type: "object", description: "Par\xE2metros de consulta" }
      },
      required: ["path"]
    },
    run: (env, a) => tiny(env, "GET", String(a.path), { query: a.query ?? {} })
  },
  // ---------- Escrita (exigem confirmar: true) ----------
  {
    name: "tiny_atualizar_situacao_pedido",
    write: true,
    description: "ESCRITA. Muda a situa\xE7\xE3o de um pedido (ex.: 3 Aprovada). Sem confirmar: true, s\xF3 mostra a pr\xE9via.",
    inputSchema: {
      type: "object",
      properties: { idPedido: { type: "integer" }, situacao: { type: "integer" }, confirmar },
      required: ["idPedido", "situacao"]
    },
    run: (env, a) => writeOrPreview(
      env,
      "tiny_atualizar_situacao_pedido",
      a,
      { metodo: "PUT", path: `/pedidos/${a.idPedido}/situacao`, body: { situacao: a.situacao }, situacao_nova: SITUACAO_PEDIDO[Number(a.situacao)] },
      () => tiny(env, "PUT", `/pedidos/${a.idPedido}/situacao`, { body: { situacao: a.situacao } })
    )
  },
  {
    name: "tiny_atualizar_pedido",
    write: true,
    description: "ESCRITA. Atualiza observa\xE7\xF5es, datas e pagamento (parcelas, forma de recebimento, categoria) de um pedido. A API n\xE3o permite alterar itens, pre\xE7os, cliente, transporte ou dep\xF3sito por aqui. Sem confirmar: true, s\xF3 mostra a pr\xE9via.",
    inputSchema: {
      type: "object",
      properties: {
        idPedido: { type: "integer" },
        dados: {
          type: "object",
          description: "Campos do PUT /pedidos/{id}: dataPrevista, dataEnvio, observacoes, observacoesInternas, pagamento { parcelas: [{dias, data, valor, observacoes, formaRecebimento:{id}, meioPagamento:{id}}], categoria:{id} }"
        },
        confirmar
      },
      required: ["idPedido", "dados"]
    },
    run: (env, a) => writeOrPreview(
      env,
      "tiny_atualizar_pedido",
      a,
      { metodo: "PUT", path: `/pedidos/${a.idPedido}`, body: a.dados },
      () => tiny(env, "PUT", `/pedidos/${a.idPedido}`, { body: a.dados })
    )
  },
  {
    name: "tiny_gerar_nota_do_pedido",
    write: true,
    description: "ESCRITA. Gera a nota fiscal (ainda n\xE3o transmitida) a partir de um pedido. Roda a auditoria antes e bloqueia se houver alerta, a menos que ignorarAlertas seja true. Modelo 55 (NF-e) por padr\xE3o. Sem confirmar: true, s\xF3 mostra a pr\xE9via.",
    inputSchema: {
      type: "object",
      properties: {
        idPedido: { type: "integer" },
        modelo: { type: "integer", enum: [55, 65] },
        valorShopify: { type: "number", description: "Total pago no Shopify; se informado, bloqueia quando o Tiny divergir" },
        ignorarAlertas: { type: "boolean" },
        confirmar
      },
      required: ["idPedido"]
    },
    run: async (env, a) => {
      const p = await tiny(env, "GET", `/pedidos/${a.idPedido}`);
      const auditoria = auditarPedido(p, a.valorShopify === void 0 ? void 0 : Number(a.valorShopify));
      const alertas = auditoria.alertas;
      if (alertas.length && a.ignorarAlertas !== true) {
        return { bloqueado: true, motivo: "Pedido com alertas. Corrija ou repita com ignorarAlertas: true.", auditoria };
      }
      const body = { modelo: Number(a.modelo ?? 55) };
      return writeOrPreview(
        env,
        "tiny_gerar_nota_do_pedido",
        a,
        { metodo: "POST", path: `/pedidos/${a.idPedido}/gerar-nota-fiscal`, body, auditoria },
        () => tiny(env, "POST", `/pedidos/${a.idPedido}/gerar-nota-fiscal`, { body })
      );
    }
  },
  {
    name: "tiny_emitir_nota",
    write: true,
    description: "ESCRITA E IRREVERS\xCDVEL NA SEFAZ. Transmite (autoriza) uma nota fiscal j\xE1 gerada. Para desfazer ser\xE1 preciso cancelar a NF. Sem confirmar: true, s\xF3 mostra a pr\xE9via com os dados da nota.",
    inputSchema: {
      type: "object",
      properties: { idNota: { type: "integer" }, enviarEmail: { type: "boolean" }, confirmar },
      required: ["idNota"]
    },
    run: async (env, a) => {
      const nota = await tiny(env, "GET", `/notas/${a.idNota}`);
      const resumo = {
        numero: nota.numero,
        serie: nota.serie,
        situacao: nota.situacao,
        valor: nota.valor,
        cliente: (nota.cliente ?? {}).nome,
        cpfCnpj: (nota.cliente ?? {}).cpfCnpj
      };
      const body = { enviarEmail: a.enviarEmail === true };
      return writeOrPreview(
        env,
        "tiny_emitir_nota",
        a,
        { metodo: "POST", path: `/notas/${a.idNota}/emitir`, body, nota: resumo },
        () => tiny(env, "POST", `/notas/${a.idNota}/emitir`, { body })
      );
    }
  },
  {
    name: "tiny_atualizar_preco_produto",
    write: true,
    description: "ESCRITA. Atualiza o pre\xE7o de venda (e opcionalmente o promocional) do cadastro do produto. Na Quetzalli o pre\xE7o do Tiny \xE9 o pre\xE7o do site dividido por 1,195 (IPI 19,5% por fora). N\xE3o altera listas de pre\xE7o. Sem confirmar: true, s\xF3 mostra a pr\xE9via.",
    inputSchema: {
      type: "object",
      properties: {
        idProduto: { type: "integer" },
        preco: { type: "number" },
        precoPromocional: { type: ["number", "null"] },
        confirmar
      },
      required: ["idProduto", "preco"]
    },
    run: async (env, a) => {
      const atual = await tiny(env, "GET", `/produtos/${a.idProduto}`);
      const body = { preco: a.preco };
      if (a.precoPromocional !== void 0) body.precoPromocional = a.precoPromocional;
      return writeOrPreview(
        env,
        "tiny_atualizar_preco_produto",
        a,
        { metodo: "PUT", path: `/produtos/${a.idProduto}/preco`, body, produto: atual.descricao, sku: atual.sku, precos_atuais: atual.precos, com_ipi: round2(Number(a.preco) * (1 + ALIQUOTA_IPI)) },
        () => tiny(env, "PUT", `/produtos/${a.idProduto}/preco`, { body })
      );
    }
  },
  {
    name: "tiny_historico_alteracoes",
    description: "Mostra as \xFAltimas altera\xE7\xF5es feitas por este conector (auditoria guardada por 180 dias).",
    inputSchema: { type: "object", properties: { limite: { type: "integer" } } },
    run: async (env, a) => {
      const list = await env.TINY_KV.list({ prefix: "audit:" });
      const keys = list.keys.map((k) => k.name).sort().reverse().slice(0, Math.min(Number(a.limite ?? 20), 100));
      const itens = await Promise.all(keys.map(async (k) => ({ quando: k.split(":").slice(1, -1).join(":"), ...JSON.parse(await env.TINY_KV.get(k) ?? "{}") })));
      return { total: list.keys.length, itens };
    }
  }
];
function toolByName(name) {
  return TOOLS.find((t) => t.name === name);
}

// src/index.ts
var SERVER_INFO = { name: "quetzalli-tiny", version: "1.0.0" };
var SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
var INSTRUCTIONS = [
  "Conector do Tiny ERP da Dankah/Quetzalli.",
  "Regras: pre\xE7o no Tiny = pre\xE7o do Shopify \xF7 1,195 (IPI 19,5% por fora); estoque sai do dep\xF3sito Grupo K; B2B paga por boleto a 15 dias; frete B2B por Lalamove.",
  "Ferramentas marcadas ESCRITA s\xF3 executam com confirmar: true. Sempre mostre a pr\xE9via ao usu\xE1rio e pe\xE7a aprova\xE7\xE3o antes de confirmar.",
  "Antes de gerar ou emitir nota, rode tiny_auditar_pedido."
].join(" ");
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}
function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}
async function handleMessage(msg, env) {
  if (msg.id === void 0 || msg.id === null) return null;
  switch (msg.method) {
    case "initialize": {
      const requested = String(msg.params?.protocolVersion ?? "");
      return rpcResult(msg.id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : "2025-03-26",
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS
      });
    }
    case "ping":
      return rpcResult(msg.id, {});
    case "tools/list":
      return rpcResult(msg.id, {
        tools: TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: t.write ? { readOnlyHint: false, destructiveHint: t.name === "tiny_emitir_nota", idempotentHint: false } : { readOnlyHint: true }
        }))
      });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const tool = toolByName(name);
      if (!tool) return rpcError(msg.id, -32602, `Ferramenta desconhecida: ${name}`);
      try {
        const out = await tool.run(env, msg.params?.arguments ?? {});
        return rpcResult(msg.id, { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] });
      } catch (e) {
        const err = e;
        const detail = e instanceof TinyError && e.data ? `
${JSON.stringify(e.data)}` : "";
        return rpcResult(msg.id, { content: [{ type: "text", text: `${err.message}${detail}` }], isError: true });
      }
    }
    default:
      return rpcError(msg.id, -32601, `M\xE9todo n\xE3o suportado: ${msg.method}`);
  }
}
async function handleMcp(req, env) {
  if (req.method === "DELETE") return new Response(null, { status: 204 });
  if (req.method !== "POST") return new Response("Use POST", { status: 405, headers: { Allow: "POST, DELETE" } });
  let body;
  try {
    body = await req.json();
  } catch {
    return json(rpcError(null, -32700, "JSON inv\xE1lido"), 400);
  }
  const batch = Array.isArray(body);
  const messages = batch ? body : [body];
  const responses = [];
  for (const m of messages) {
    const r = await handleMessage(m, env);
    if (r) responses.push(r);
  }
  if (!responses.length) return new Response(null, { status: 202 });
  return json(batch ? responses : responses[0]);
}
function html(title, message, status = 200) {
  const page = `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:system-ui;max-width:560px;margin:48px auto;padding:0 16px;color:#262626"><h2 style="color:#E8912D">${title}</h2><p>${message}</p></body></html>`;
  return new Response(page, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
var index_default = {
  async fetch(req, env) {
    const url = new URL(req.url);
    const redirectUri = `${url.origin}/oauth/callback`;
    if (url.pathname.startsWith("/mcp/")) {
      const key = url.pathname.slice("/mcp/".length);
      if (!env.MCP_SECRET || !timingSafeEqual(key, env.MCP_SECRET)) return new Response("Not found", { status: 404 });
      return handleMcp(req, env);
    }
    if (url.pathname === "/oauth/start") {
      if (!timingSafeEqual(url.searchParams.get("key") ?? "", env.MCP_SECRET)) return new Response("Not found", { status: 404 });
      const state = crypto.randomUUID();
      await env.TINY_KV.put(`oauth:state:${state}`, "1", { expirationTtl: 600 });
      const auth = new URL(AUTH_URL);
      auth.searchParams.set("client_id", env.TINY_CLIENT_ID);
      auth.searchParams.set("redirect_uri", redirectUri);
      auth.searchParams.set("scope", "openid");
      auth.searchParams.set("response_type", "code");
      auth.searchParams.set("state", state);
      return Response.redirect(auth.toString(), 302);
    }
    if (url.pathname === "/oauth/callback") {
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state") ?? "";
      if (!code) return html("Falha na conex\xE3o", "O Tiny n\xE3o devolveu o c\xF3digo de autoriza\xE7\xE3o.", 400);
      if (!await env.TINY_KV.get(`oauth:state:${state}`)) {
        return html("Link expirado", "Abra /oauth/start de novo para reconectar.", 400);
      }
      await env.TINY_KV.delete(`oauth:state:${state}`);
      try {
        const t = await exchangeCode(env, code, redirectUri);
        return html("Tiny conectado \u2714", `Token v\xE1lido at\xE9 ${new Date(t.expires_at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}. A renova\xE7\xE3o autom\xE1tica roda a cada 3 horas. Pode fechar esta aba.`);
      } catch (e) {
        return html("Falha na conex\xE3o", e.message, 500);
      }
    }
    if (url.pathname === "/status") {
      if (!timingSafeEqual(url.searchParams.get("key") ?? "", env.MCP_SECRET)) return new Response("Not found", { status: 404 });
      const t = await loadTokens(env);
      return json(
        t ? { conectado: true, access_expira: new Date(t.expires_at).toISOString(), refresh_expira: new Date(t.refresh_expires_at).toISOString(), renovado_em: new Date(t.updated_at).toISOString() } : { conectado: false, acao: "abra /oauth/start?key=..." }
      );
    }
    return new Response("Not found", { status: 404 });
  },
  async scheduled(_event, env) {
    if (await loadTokens(env)) await refreshTokens(env);
  }
};
export {
  index_default as default
};