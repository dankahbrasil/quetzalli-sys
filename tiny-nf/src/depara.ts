// De/para de códigos de fornecedor para produtos do Tiny (por id, que não muda quando o SKU é renomeado).
// Um código com mais de um id é ambíguo: o item fica pendente até alguém escolher (argumento vinculos).
// Decisões do Ken (16/12/2026):
//   - limão: os dois SKUs continuam (fornecedores e qualidades diferentes); o retorno da Brunholi
//     segue a remessa de origem, por isso 1624-1 é ambíguo.
//   - rótulo 490-1 (MAPA 61) = EMB-QTZ-ROT-00750-006 (rótulo novo com prêmio, TM).
//   - selo IPI, lacre e pallet cobrados na NF de industrialização entram no custo do lote.

export interface Fornecedor {
  nome: string;
  /** código do item na NF do fornecedor -> id do produto no Tiny (ou lista, se ambíguo) */
  codigos: Record<string, number | number[]>;
}

export const BRUNHOLI_CNPJ = '64121551000196';

export const FORNECEDORES: Record<string, Fornecedor> = {
  [BRUNHOLI_CNPJ]: {
    nome: 'Brunholi Brands',
    codigos: {
      '1624-1': [757562701, 722269278], // suco de limão: MPA-QTZ-LMO-00005-101 (Ricaeli) ou MPA-QTZ-LMO-00001-001
      '1653-0': 750039573, // açúcar invertido
      '1683-0': 668436332, // álcool etílico 96%
      '414-1': 753982655, // garrafa Lumiere Ultra 750
      '490-1': 738989841, // rótulo 750 ml MAPA 61 = EMB-QTZ-ROT-00750-006
      '517-1': 647400691, // tequila granel 54%
      '521-1': 596265938, // polpa de maracujá sem semente
      '705-1': 629824599, // caixa p/ 6 un 750 ml
      '520-1': 539004560, // industrialização Quetzalli maracujá -> PRD-QTZ-RTD-00750-001
      '226-0': 722269262, // pallet
    },
  },
};

export const DEPOSITOS = {
  BB_FABRICA: 647404673, // estoque em poder da Brunholi (não soma no saldo)
  GRUPO_K: 758516154,
  CONSOLACAO: 612594744,
} as const;

export const CATEGORIAS = {
  QUETZALLI: 602370737,
  OUTROS_QTZ: 602370738,
  MATERIA_PRIMA: 602371301,
  EMBALAGEM: 602371302,
} as const;

export function soDigitos(v: unknown): string {
  return String(v ?? '').replace(/\D/g, '');
}
