import { describe, expect, it } from "vitest";
import { codeItems, codeProductIds, codeQuantity, isMixedOrder, itemHasCode, noCodeQuantity, orderHasCodes } from "./order-codes";

const nfc = { product_id: "ig", quantity: 10, products: { is_blank: false, has_qr: false, is_supply: true } };
const nfc2 = { product_id: "wa", quantity: 10, products: { is_blank: false, has_qr: false, is_supply: true } };
const google = { product_id: "g", quantity: 40, products: { is_blank: false, has_qr: true, is_supply: false } };
const blank = { product_id: "b", quantity: 5, products: { is_blank: true, has_qr: true } };
const pvc = { product_id: "pvc", quantity: 3, products: { is_blank: false, has_qr: false } };

describe("itens com código", () => {
  it("pedido do #139: Instagram e WhatsApp só NFC + Google com QR", () => {
    const items = [nfc, nfc2, google];
    expect(orderHasCodes(items)).toBe(true);
    expect(codeQuantity(items)).toBe(40);
    expect(noCodeQuantity(items)).toBe(20);
    expect(codeProductIds(items)).toEqual(["g"]);
    expect(isMixedOrder(items)).toBe(true);
  });

  it("pedido só com placa com QR não é misto", () => {
    expect(isMixedOrder([google])).toBe(false);
    expect(codeQuantity([google])).toBe(40);
  });

  it("pedido só NFC, acrílico liso ou cartão não tem lote", () => {
    expect(orderHasCodes([nfc, nfc2])).toBe(false);
    expect(orderHasCodes([blank])).toBe(false);
    expect(orderHasCodes([pvc])).toBe(false);
    expect(codeQuantity([nfc, blank, pvc])).toBe(0);
    expect(isMixedOrder([nfc, nfc2])).toBe(false);
  });

  it("item sem produto carregado não conta como código", () => {
    expect(itemHasCode({ products: null })).toBe(false);
    expect(codeItems([{ quantity: 2, products: null }])).toEqual([]);
  });

  it("dois produtos com código aparecem separados", () => {
    const outro = { product_id: "g2", quantity: 5, products: { is_blank: false, has_qr: true } };
    expect(codeProductIds([google, outro, nfc])).toEqual(["g", "g2"]);
    expect(codeQuantity([google, outro, nfc])).toBe(45);
  });
});
