// Quais itens de um pedido levam código (QR para vincular a um lote) e quais são só NFC ou acrílico liso.
// Pedido misto (ex.: Instagram e WhatsApp só NFC + Avaliação Google com QR) só monta lote com os itens que têm código.

export type OrderItemForCodes = {
  product_id?: string | null;
  product_name?: string;
  quantity: number;
  products: { is_blank?: boolean; has_qr?: boolean; is_supply?: boolean } | null;
};

/** O item sai com código de placa (QR)? Acrílico liso, produto NFC de revenda e cartão PVC não levam. */
export function itemHasCode(it: Pick<OrderItemForCodes, "products">): boolean {
  const p = it.products;
  if (!p) return false;
  return !p.is_blank && !p.is_supply && p.has_qr !== false;
}

/** Só os itens que levam código. */
export function codeItems<T extends OrderItemForCodes>(items: T[]): T[] {
  return items.filter(itemHasCode);
}

/** Quantas placas com código o pedido tem (é o número que o lote precisa ter). */
export function codeQuantity(items: OrderItemForCodes[]): number {
  return codeItems(items).reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
}

/** Quantas unidades vão sem código (só NFC, acrílico liso, cartão): só enviar. */
export function noCodeQuantity(items: OrderItemForCodes[]): number {
  return items.filter((it) => !itemHasCode(it)).reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
}

/** Produtos diferentes com código no pedido. O lote é de um produto só. */
export function codeProductIds(items: OrderItemForCodes[]): string[] {
  return [...new Set(codeItems(items).map((it) => it.product_id).filter((id): id is string => !!id))];
}

/** O pedido tem pelo menos um item com código, ou seja, dá para vincular lote? */
export function orderHasCodes(items: OrderItemForCodes[]): boolean {
  return codeItems(items).length > 0;
}

/** Pedido com itens com código e itens sem código ao mesmo tempo. */
export function isMixedOrder(items: OrderItemForCodes[]): boolean {
  return orderHasCodes(items) && items.some((it) => !itemHasCode(it));
}
