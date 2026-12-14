# tiny-nf: faturamento sem navegador

> **Status (14/12/2026): `tiny_corrigir_pedido_b2c` e `tiny_desmembrar_pedido` NÃO funcionam.** No primeiro uso real (pedido 9737 / Shopify #11148), o `pedido.alterar.php` da API v2 recusou todos os formatos testados (JSON e XML em `pedido`, `dados` com `{"dados_pedido": ...}`) com `codigo_erro 31, "Dados do pedido não informados", campo "dados_pedido"`. A documentação da Olist (`api-docs.erp.olist.com/api-v2/pedidos/alterar-pedido`) não bate com o comportamento real. Até haver um formato confirmado, a correção de preço/desconto continua pelo navegador (skill antiga com Claude in Chrome). A leitura pela v2 (`pedido.obter.php`) funciona.

Três ferramentas novas para o conector do Tiny (worker `quetzalli-tiny`). Com elas, a skill `emissao-nf-quetzalli` roda inteira pela API, sem usar o Claude in Chrome.

| Ferramenta | O que faz |
|---|---|
| `tiny_corrigir_pedido_b2c` | Corrige um pedido B2C que veio do Shopify com o IPI somado por cima: divide preços, frete, outras despesas e desconto por 1,195 e ajusta o desconto em centavos para o total ficar igual ao Shopify ou até R$ 0,01 abaixo. Também acerta o depósito Grupo K, o número, o complemento e o bairro do endereço, e a parcela. A opção `trocarParaSedex` (troca o envio para Correios / SEDEX) é de uso pontual, só quando o Ken pedir; a rotina não usa. Mantém o mesmo pedido e o vínculo com o Shopify. |
| `tiny_desmembrar_pedido` | Divide um pedido dos **Correios** com mais de 6 garrafas em partes de até 6, porque os Correios emitem uma etiqueta por NF. A parte 1 fica no pedido original; as outras viram pedidos novos com a observação "Parte k/n do pedido Shopify #X". A soma das partes fecha com o Shopify. **Olist Envios não separa**: a Olist gera uma etiqueta por volume, então o pedido vira uma NF só com um volume por caixa. |
| `tiny_criar_expedicao` | Cria a expedição das NFs autorizadas, agrupadas por forma de envio, com a caixa certa (1, 2, 4 ou 6 garrafas). Até 6 garrafas: 1 volume. Olist acima de 6: um volume por caixa, quando as caixas são do mesmo tamanho (12 = 2 de 6); com tamanhos diferentes, fica para o Ken. Não conclui a expedição e não gera etiqueta. |

Todas devolvem uma prévia. Só gravam no Tiny com `confirmar: true`. As três recusam pedidos B2B (cliente PJ), pedidos que já têm NF e kits de composição desconhecida.

## Estrutura

- `src/regras.ts`: cálculos puros (sem IPI, caixa, plano de partes, endereço, diagnóstico do total).
- `src/tiny.ts`: cliente da API do Tiny (v3 com OAuth e v2 com token).
- `src/ferramentas.ts`: as três ferramentas no formato `{name, description, inputSchema, handler}`.
- `skill/SKILL.md`: nova versão da skill `emissao-nf-quetzalli`, sem navegador.
- `test/`: 24 testes, inclusive com totais reais (#11147, #11141, #11140, #11134, #11126).

## Por que a API v2

A API v3 não altera desconto, frete, depósito nem endereço de um pedido já importado. O `pedido.alterar.php` da API v2 altera, desde que o pedido esteja aberto ou aprovado. Ele regrava o pedido inteiro, por isso a ferramenta lê o pedido completo antes e manda tudo de volta. Vão junto o vínculo com o Shopify, a forma de envio, o pagamento e a situação, e o cadastro do cliente fica intacto (`atualizar_cliente: N`).

## Ligar no worker

1. Copiar `src/` para o projeto do worker `quetzalli-tiny`.
2. Registrar cada item de `ferramentas` no servidor MCP do worker, passando uma instância de `Tiny`:
   ```ts
   import { Tiny } from './tiny.ts';
   import { ferramentas } from './ferramentas.ts';
   const tiny = new Tiny({ tokenV3: () => obterTokenOAuth(env), tokenV2: env.TINY_API2_TOKEN });
   for (const f of ferramentas) servidor.tool(f.name, f.description, f.inputSchema, (args) => f.handler(args, tiny));
   ```
   Use a mesma função que o worker já tem para renovar o token OAuth no lugar de `obterTokenOAuth`.
3. Criar o segredo `TINY_API2_TOKEN` no worker (`wrangler secret put TINY_API2_TOKEN`). O token sai do Tiny em Configurações > Integrações > API (token da API 2.0). Nunca cole o token em chat nem no código.
4. Publicar o worker e reconectar o conector no Claude.

## Baixa de contas a receber

`tiny_baixar_contas_receber` (`src/financeiro.ts`) dá baixa em contas a receber já recebidas
(`POST /contas-receber/{id}/baixar`). Por conta: `id`, `data` do recebimento (dd/mm/aaaa, a do
extrato; não aceita data futura), `valorPago` opcional (sem ele baixa o saldo inteiro) e `historico`.
Só aceita contas em aberto, parcial ou atrasadas e nunca acima do saldo; até 50 por chamada.
Conta destino e categoria, se omitidas, ficam as da própria conta. Sem `confirmar: true` só mostra a
prévia; com ele baixa uma por vez, relê e confere a situação (pago ou parcial) e o saldo.
Não estorna nem exclui: estorno é à mão no Tiny.

## Testes

```bash
cd tiny-nf && npm test
```

Precisa do Node 22.6 ou mais novo (roda TypeScript direto com `--experimental-strip-types`).

## Implantação

1. **Um pedido real, só prévia.** Escolher um pedido B2C aberto e rodar `tiny_corrigir_pedido_b2c` sem confirmar. Conferir as mudanças contra o Shopify.
2. **Confirmar nesse pedido** e conferir no Tiny: total, vínculo com o Shopify, forma de envio, endereço e parcela. Pontos que só dá para confirmar ao vivo:
   - a API v2 aceitar o JSON enviado;
   - o arredondamento do Tiny;
   - os nomes dos campos de endereço no POST da v3, que valem para as partes do desmembramento;
   - o formato do PUT da expedição;
   - o código da forma de envio Correios na API v2 (`C`) e o nome da forma de frete `SEDEX`, usados na troca do Sedex 12.
3. **Modo sombra por alguns dias.** Rodar a skill nova só com prévias e comparar com o que é feito hoje.
4. **Ligar a rotina**, de hora em hora numa sessão na nuvem ou nos horários atuais (06:30 e 21:00).

## Limites

- Volumes errados na NF não se corrigem pela API. NF com volume diferente de 1 vira pendência.
- Pedido B2B continua manual (skill `nf-b2b-quetzalli`).
- Nome ou CPF do cliente, SKU e quantidade nunca são alterados; divergência vira pendência.
