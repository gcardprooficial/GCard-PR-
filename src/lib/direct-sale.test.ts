import { describe, expect, it } from "vitest";
import { FALLBACK_RULES, checkDestination } from "./destination";
import { parseGoogleReviewLink } from "./checkout.functions";
import { ndefRecordText, parsePlateLookup } from "./plate-code";
import {
  centsToInput,
  coerceReviewInput,
  parseAmountToCents,
  parseSoldOn,
  readPlate,
  todayInSaoPaulo,
  type PlateFacts,
} from "./direct-sale";

const livre: PlateFacts = {
  status: "nao_ativada",
  batchId: null,
  orderId: null,
  directSale: false,
  batchCode: null,
  batchLabel: null,
  ownerEmail: null,
  orderNumber: null,
  businessName: null,
};

describe("parsePlateLookup", () => {
  it("lê URL, código curto e token", () => {
    expect(parsePlateLookup("https://www.gcardpro.com.br/r/abc123def456?s=n")).toBe("abc123def456");
    expect(parsePlateLookup("gcard-00061")).toBe("GCARD-00061");
    expect(parsePlateLookup("a".repeat(32))).toBe("a".repeat(32));
    expect(parsePlateLookup("a placa é GCARD-00061, obrigado")).toBe("GCARD-00061");
  });
  it("ignora código que não é de placa", () => {
    expect(parsePlateLookup("BR123456789BR")).toBeNull();
    expect(parsePlateLookup("oi")).toBeNull();
  });
});

describe("coerceReviewInput", () => {
  it("transforma Place ID no link de avaliação", () => {
    const id = "ChIJabcdefghijklmnopqrstuv";
    const url = coerceReviewInput(id);
    expect(url).toBe(`https://search.google.com/local/writereview?placeid=${id}`);
    expect(checkDestination(url, FALLBACK_RULES).ok).toBe(true);
  });
  it("casa com o normalizador do checkout nos links do Google", () => {
    const raw = "https://search.google.com/local/writereview?placeid=ChIJxyz1234567890";
    expect(coerceReviewInput(raw)).toBe(parseGoogleReviewLink(raw)?.reviewUrl);
  });
  it("deixa passar um link que não é do Google para a validação de destino", () => {
    expect(coerceReviewInput("https://toqy.com.br/loja")).toBe("https://toqy.com.br/loja");
  });
});

describe("parseAmountToCents", () => {
  it("aceita reais com vírgula, ponto e vazio", () => {
    expect(parseAmountToCents("")).toBeNull();
    expect(parseAmountToCents("49,90")).toBe(4990);
    expect(parseAmountToCents("R$ 1.234,56")).toBe(123456);
    expect(parseAmountToCents("49.90")).toBe(4990);
    expect(parseAmountToCents("49")).toBe(4900);
  });
  it("recusa lixo e valor alto demais", () => {
    expect(parseAmountToCents("abc")).toBe("invalid");
    expect(parseAmountToCents("-1")).toBe("invalid");
    expect(parseAmountToCents("100000,01")).toBe("invalid");
  });
});

describe("parseSoldOn", () => {
  const today = "2026-12-14";
  it("aceita vazio e hoje", () => {
    expect(parseSoldOn("", today)).toBeNull();
    expect(parseSoldOn("2026-12-14", today)).toBe("2026-12-14");
    expect(parseSoldOn("2024-01-02", today)).toBe("2024-01-02");
  });
  it("recusa futuro, data impossível e formato estranho", () => {
    expect(parseSoldOn("2026-12-15", today)).toBe("invalid");
    expect(parseSoldOn("2026-02-31", today)).toBe("invalid");
    expect(parseSoldOn("14/12/2026", today)).toBe("invalid");
  });
});

describe("todayInSaoPaulo", () => {
  it("usa o calendário de São Paulo", () => {
    expect(todayInSaoPaulo(new Date("2026-12-14T02:30:00Z"))).toBe("2026-12-13");
    expect(todayInSaoPaulo(new Date("2026-12-14T15:00:00Z"))).toBe("2026-12-14");
  });
});

describe("readPlate", () => {
  it("libera só placa sem lote e sem pedido", () => {
    const read = readPlate(livre);
    expect(read.headline).toBe("Sem lote");
    expect(read.canActivate).toBe(true);
    expect(read.canEdit).toBe(false);
  });
  it("não tira placa de lote de revendedor, mesmo sem e-mail de dono", () => {
    const read = readPlate({
      ...livre,
      batchId: "b1",
      batchCode: "L-261201-ab12c",
      ownerEmail: "loja@exemplo.com",
    });
    expect(read.canActivate).toBe(false);
    expect(read.canEdit).toBe(false);
    expect(read.headline).toContain("L-261201-ab12c");
    expect(read.detail).toContain("loja@exemplo.com");
  });
  it("mostra placa já ativada dentro do lote", () => {
    const read = readPlate({
      ...livre,
      status: "ativada",
      batchId: "b1",
      batchLabel: "Barbearia",
      ownerEmail: "a@b.com",
    });
    expect(read.headline).toBe("Já ativada");
    expect(read.detail).toContain("Barbearia");
    expect(read.canActivate).toBe(false);
  });
  it("deixa editar venda avulsa e recusa pedido, bloqueio e ativada sem lote", () => {
    expect(
      readPlate({
        ...livre,
        status: "ativada",
        batchId: "b",
        directSale: true,
        businessName: "Padaria",
      }).canEdit,
    ).toBe(true);
    expect(readPlate({ ...livre, orderId: "o", orderNumber: 42 }).canActivate).toBe(false);
    expect(readPlate({ ...livre, status: "bloqueada" }).headline).toBe("Bloqueada");
    expect(readPlate({ ...livre, status: "ativada" }).canActivate).toBe(false);
  });
});

describe("centsToInput", () => {
  it("formata para o campo", () => {
    expect(centsToInput(null)).toBe("");
    expect(centsToInput(4990)).toBe("49,90");
  });
});

describe("ndefRecordText", () => {
  it("lê URL https com prefixo do NFC Forum e texto puro", () => {
    const url = new Uint8Array([
      0x04,
      ...new TextEncoder().encode("gcardpro.com.br/r/abc123def456"),
    ]);
    expect(ndefRecordText("url", url)).toBe("https://gcardpro.com.br/r/abc123def456");
    const plain = new TextEncoder().encode("https://gcardpro.com.br/r/abc123def456?s=n");
    expect(ndefRecordText("url", plain)).toContain("/r/abc123def456");
    const text = new Uint8Array([2, 0x70, 0x74, ...new TextEncoder().encode("GCARD-00061")]);
    expect(ndefRecordText("text", text)).toBe("GCARD-00061");
  });
});
