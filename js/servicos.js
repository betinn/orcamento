// Itens comuns de cada serviço, para começar o orçamento já preenchido. Sem preço: o valor é de quem faz o serviço.
// As páginas /orcamento-.../ apontam para #/comecar/<nome>.

export const SERVICOS = {
  'ar-condicionado': [
    'Instalação de ar-condicionado split',
    'Tubulação de cobre com isolamento (metro)',
    'Suporte para a condensadora',
    'Ponto elétrico com disjuntor',
    'Dreno',
  ],
  eletricista: [
    'Instalação de tomada',
    'Instalação de interruptor',
    'Instalação de luminária',
    'Troca de disjuntor',
    'Passagem de fiação (metro)',
  ],
  pintura: [
    'Preparação da parede: massa corrida e lixa (m²)',
    'Pintura de parede, duas demãos (m²)',
    'Pintura de teto (m²)',
    'Pintura de porta',
    'Proteção do piso e limpeza no fim',
  ],
};
