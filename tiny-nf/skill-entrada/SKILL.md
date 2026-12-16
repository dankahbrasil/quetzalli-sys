---
name: entrada-nf-quetzalli
description: Lançar NF de entrada da Quetzalli no Tiny (compra de insumo, embalagem ou revenda, e lote de industrialização Brunholi 1902 + 1124), criar SKU no padrão e conferir o custo.
---

# Entrada de NF e custo (Quetzalli)

Conector: `Tiny_Quetzalli`. Toda escrita: prévia primeiro, mostrar ao Ken, só depois `confirmar: true`.

1. **Achar a NF.** `tiny_listar_notas` com `tipo: E`. NF que ainda não aparece no Tiny precisa ser manifestada no Tiny (Notas de entrada); a API não manifesta.
2. **Classificar pelo CFOP.** 1101/1102/2101/2102/1403/2403 compra; 1122/2122 compra entregue direto na Brunholi; 1902 retorno (consumo) da industrialização; 1124 industrialização; 1949/1906/1907 e outras: não lançar por aqui.
3. **Lote Brunholi.** Juntar a NF de retorno (1902) com a de cobrança (1124) do mesmo lote (a observação da 1124 cita a 1902). `tiny_lancar_nf_entrada` com `idNotaRetorno` e `idNotaIndustrializacao`. Selo IPI, lacre e pallet entram no custo. Limão 1624-1 é ambíguo: escolher pela remessa de origem citada na 1902 (`vinculos`).
4. **Produto que não existe.** `tiny_criar_produto` (MPA matéria-prima, EMB embalagem, PRD acabado, PDT revenda/brinde). Conferir se não há produto parecido.
5. **Custo.** Desvio acima de 10% aparece em `alertas`: explicar a causa ao Ken e só lançar com `aceitarAlertas: true` se ele aprovar. Em lote, `custoMedio: lote` quando o custo médio atual está errado; senão `ponderado`.
6. **Cadastro.** `tiny_auditar_cadastro` de tempos em tempos; correções com `tiny_atualizar_produto`, sempre com aprovação.

Depósitos: BB - Fábrica 647404673 (estoque na Brunholi), Grupo K 758516154, Consolação 612594744.
Nunca usar o botão "Lançar estoque" do Tiny numa NF já lançada pela ferramenta.
