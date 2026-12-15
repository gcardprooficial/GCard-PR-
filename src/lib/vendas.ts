// Chave geral das vendas do GCard-PRÓ. true = loja aberta (reaberta em 15/12/2026, pedido do Leonardo).
// false = loja fechada: produtos aparecem cinzas com "Esgotado", o botão de comprar fica travado e o servidor recusa pedido novo.
// Painéis de quem já comprou, ativação das placas e o GCard Plus não dependem desta chave.
export const VENDAS_ABERTAS = true;
export const MSG_VENDAS_FECHADAS = "As vendas do GCard-PRÓ estão encerradas por enquanto. Produtos esgotados.";
/** Estilo para imagem de produto esgotado (cinza e esmaecida). */
export const IMG_ESGOTADO = { filter: "grayscale(1)", opacity: 0.55 } as const;
