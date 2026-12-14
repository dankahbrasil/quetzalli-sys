---
name: emissao-nf-quetzalli
description: "Rotina de faturamento dos pedidos de e-commerce da Quetzalli, só pela API (sem navegador): espelhar Shopify x Tiny, corrigir, auditar, separar pedidos acima de 6 garrafas, gerar, revisar e emitir NF e criar a expedição com a caixa certa."
---

# Faturamento automático Quetzalli (Shopify → Tiny), versão sem navegador

Rotina executada sem ninguém olhando (agendada de hora em hora numa sessão na nuvem, sempre com o passo a passo completo). Não faça perguntas: decida pelas regras abaixo e, na dúvida, NÃO emita e coloque o pedido na lista "Pendências para o Ken". Responda sempre em português, conciso, sem travessões nem hífens como pontuação de estilo.

## Ferramentas

* Tiny: conector `Tiny_Quetzalli` (carregue com ToolSearch "Tiny_Quetzalli"). Ferramentas de escrita só executam com `confirmar: true`; sem isso devolvem prévia. Rode sempre a prévia primeiro e confira antes de confirmar.
* Ferramentas de correção (todas pela API): `tiny_corrigir_pedido_b2c`, `tiny_desmembrar_pedido`, `tiny_criar_expedicao`. Se alguma não existir no conector, o passo que depende dela vira pendência com o nome da ferramenta que faltou.
* Shopify: conector `Shopify` (`graphql_query`). Somente leitura nesta rotina. Nunca altere nada no Shopify.
* Não use navegador nesta rotina.
* Se o conector do Tiny não estiver disponível ou o token estiver expirado (erro 401 repetido), PARE, não faça nada e avise: "Reconectar o Tiny pelo /oauth/start do worker quetzalli-tiny" (não escreva o segredo). Erro da API v2 ("token inválido") nas ferramentas de correção: pare as correções e avise "Token da API v2 do Tiny inválido no worker".

## Regras fixas da Quetzalli

* Preço no Tiny = preço do Shopify ÷ 1,195 (IPI 19,5% por fora). Total da NF = (produtos + frete + outras − desconto) × 1,195 e precisa ser igual ao total pago no Shopify ou, no máximo, R$ 0,01 abaixo. Total acima do Shopify, ou mais de R$ 0,01 abaixo, é pendência.
* Estoque sai do depósito **Grupo K**.
* CFOP de produção própria: cliente em SP 5101; cliente não contribuinte em outra UF 6107 (com DIFAL destacado). CFOP 6108 ou 5102 em venda de garrafa é erro de configuração: pendência.
* Garrafas: SKUs `PRD-QTZ-RTD-00750-001` (Tequila & Maracujá), `-101` (Vodka, Caju & Acerola), `-201` (Gin, Morango & Graviola), `-301` (Cachaça, Cambuci & Abacaxi). Kits contam pelo número de garrafas da composição; SKU de composição desconhecida é pendência.
* Observações da NF com linhas "0,00" do modelo de DIFAL são normais em venda dentro de SP.

## Caixas, volumes e separação por forma de envio

* Caixas de **6, 4, 2 e 1 garrafa**: 1 → 1; 2 → 2; 3 ou 4 → 4; 5 ou 6 → 6. Até 6 garrafas: 1 NF com 1 volume, em qualquer forma de envio.
* **Correios** (uma etiqueta por NF): pedido com mais de 6 garrafas é separado em partes de até 6 (8 = 6 + 2; 10 = 6 + 4; 13 = 6 + 6 + 1). Cada parte vira uma NF com 1 volume.
* **Olist Envios** (gera uma etiqueta por volume informado): pedido com mais de 6 garrafas **não** é separado. Vira 1 NF e a expedição leva um volume por caixa (12 = 2 caixas de 6). Se as caixas ficarem de tamanhos diferentes (7 = 6 + 1, 8 = 6 + 2), a expedição dessa NF é pendência para o Ken definir os volumes à mão.
* Outra forma de envio (Lalamove etc.) com mais de 6 garrafas: pendência.

## Escopo

Entram: pedidos de venda do Tiny vindos da integração Shopify, situação Aberta (0) ou Aprovada (3), com o pedido do Shopify pago (`displayFinancialStatus` PAID) nas últimas 72 horas, e as partes "Parte k/n do pedido Shopify #X". Entram também NFs de saída do Shopify em situação Pendente (1), sem chave de acesso.

Ficam de fora (só listar no resumo): B2B (cliente PJ no Tiny, categoria EVENTO, `purchasingEntity` PurchasingCompany, boleto faturado a prazo; boleto pago no checkout pela "Appmax Boleto" é D2C e entra), pedido PF no Shopify que está como PJ no Tiny (pendência), Mercado Livre e outros canais, bonificação, troca, cortesia, total zero, pedido cancelado ou reembolsado no Shopify.

## Passo a passo

1. **Verificar vendas.** Shopify: pedidos pagos nas últimas 72 horas (America/Sao_Paulo). Tiny: pedidos em situação 0 e 3 (`tiny_listar_pedidos`, paginar) e NFs de saída em situação 1 (`tiny_listar_notas`, `tipo: "S"`, `situacao: 1`).
2. **Espelhar Shopify x Tiny** (`tiny_pedido_por_numero_shopify`): itens e quantidades, total, frete, forma de envio, cliente (nome, CPF), endereço (número, complemento, bairro, CEP).
   * Pago há mais de 4 horas e ausente no Tiny: pendência "não importado".
   * Cancelado no Shopify e aberto no Tiny: pendência "cancelar no Tiny" (não cancele).
   * Nome ou CPF do cliente, SKU, quantidade, itens faltando ou sobrando, forma de envio em branco ou diferente do Shopify: nunca corrigir; pendência com a descrição exata. Exceção: frete do Shopify "Sedex 12" (Frenet, código 03140) entra no Tiny como Olist Envios sem forma de frete; esse caso é corrigido no passo 3 para Correios / SEDEX.
3. **Corrigir** com `tiny_corrigir_pedido_b2c`, passando `valorShopify` (total pago) e, quando o endereço do Tiny estiver errado, `endereco` com `numero`, `complemento` e `bairro` tirados do Shopify (número do `address1`; complemento do primeiro trecho do `address2`; bairro do último trecho, sem repetir o bairro no complemento).
   * Frete "Sedex 12" no Shopify: passe também `trocarParaSedex: true`.
   * Rode a prévia. Confira que as mudanças são só preços ÷ 1,195, frete, desconto, outras despesas, depósito, os campos de endereço pedidos e, se pedido, o envio para Correios / SEDEX, e que o `totalEstimado` é igual ao Shopify ou até R$ 0,01 abaixo. Então confirme.
   * Se a resposta vier com `ok: false`, `bloqueios`, `erro` ou `verificacao` diferente de "ok": não siga com o pedido; pendência com o texto devolvido.
   * `nadaAFazer: true`: siga.
   * Observações e parcelas que não fecham: `tiny_atualizar_pedido`.
4. **Avaliar de novo.** `tiny_auditar_pedido` com `valorShopify`. Só segue com **zero alertas**, ou com o único alerta "Total do Tiny X diferente do esperado Y" com X exatamente R$ 0,01 abaixo de Y. Qualquer outro alerta: pendência com o texto.
5. **Separar acima de 6 garrafas (só Correios)** com `tiny_desmembrar_pedido` (`valorShopify`). Olist Envios devolve `nadaAFazer` com a quantidade de volumes: siga para a NF única. Outra forma de envio devolve erro: pendência. Prévia: confira que cada parte tem até 6 garrafas, a caixa de cada parte e `confere: true`; então confirme. A parte 1 fica no pedido original (vínculo com o Shopify e frete); as demais viram pedidos novos "Parte k/n do pedido Shopify #X". Resposta com `ok: false` ou `executado: "parcial"`: não gere NF de nenhuma parte; pendência com o texto, em destaque. Audite cada parte (sem `valorShopify`; confira a soma das partes com o Shopify). Pedido dos Correios acima de 6 garrafas nunca é faturado inteiro.
6. **Gerar a NF** de cada pedido ou parte: `tiny_gerar_nota_do_pedido` com `confirmar: true` (com `valorShopify` quando não foi separado). `ignorarAlertas: true` só na exceção aceita do passo 4.
7. **Revisar a NF** (`tiny_obter_nota`), inclusive as pendentes encontradas no passo 1: valor total = total do pedido (e = Shopify ou até R$ 0,01 abaixo, se não separado); mesmos itens e quantidades; preço unitário = Shopify ÷ 1,195; CFOP 5101 ou 6107 (6108 é pendência); destinatário com nome e CPF do Shopify; endereço com número, complemento e bairro certos; forma de envio preenchida; até 6 garrafas (Olist pode ter mais, numa NF só); **`qtdVolumes` = 1** (Olist acima de 6: 1 ou o número de caixas); situação Pendente (1) e sem chave. Qualquer divergência: não emitir, pendência (NF não se corrige nesta rotina).
8. **Emitir** com `tiny_emitir_nota`, `confirmar: true`, uma por vez. Rejeição da SEFAZ: registre o motivo e PARE as emissões desta execução. Limite de 40 notas por execução.
9. **Criar a expedição** com `tiny_criar_expedicao` passando os ids das NFs autorizadas nesta execução (e as autorizadas antes ainda sem expedição). Prévia: confira um agrupamento por forma de envio e a embalagem de cada NF (Caixa de Transporte QTZ 750 de 1, 2, 4 ou 6). Olist acima de 6 garrafas aparece com `volumes` = número de caixas. Confirme. NFs em `recusadas` ou linhas com `erro`: pendência. A ferramenta não conclui a expedição nem gera etiqueta: isso fica com o Ken.

## Nunca

* Emitir sem auditoria limpa e revisão da NF.
* Emitir NF dos Correios com volumes diferente de 1 ou com mais de 6 garrafas, ou NF de pedido cuja correção ou separação voltou com `ok: false`.
* Cancelar ou inutilizar NF, cancelar ou excluir pedido, alterar preço de produto, lista de preço ou cadastro de cliente.
* Alterar qualquer coisa no Shopify.
* Emitir ou corrigir pedido B2B.
* Concluir expedição, gerar etiqueta, PLP ou coleta.

## Resumo final (sempre)

Mande ao Ken, em até 15 linhas:
* ✅ Emitidas: quantidade, números das NF, pedidos Shopify e caixa usada em cada uma.
* 🔧 Pedidos corrigidos: o que mudou (campo, de, para). ✂️ Pedidos separados (original e partes).
* 📦 Expedições: número do agrupamento (pendente, aguardando o Ken), NFs incluídas e embalagem de cada uma; ou erro.
* ⚠️ Pendências para o Ken: pedido ou NF, motivo em uma linha e o que corrigir. Separação interrompida no meio vem sempre em primeiro.
* B2B e outros canais vistos e não tocados.
Se não houver nada a fazer, diga só "Sem pedidos novos para faturar".
