import { parsePlateLookup } from "@/lib/plate-code";

export { parsePlateLookup };

/** Mesmos hosts de parseGoogleReviewLink (checkout): um link do Google vira o endereço de avaliação. */
const GOOGLE_HOSTS = new Set([
  "search.google.com",
  "www.google.com",
  "google.com",
  "maps.google.com",
  "g.page",
]);

/**
 * O que a pessoa cola no destino: URL, ou só o Place ID (ChIJ…).
 * Place ID vira o link de avaliação que a ativação normal já grava.
 */
export function coerceReviewInput(raw: string): string {
  const text = raw.trim();
  if (!text) return text;
  if (/^ChI[A-Za-z0-9_-]{8,200}$/.test(text)) {
    return `https://search.google.com/local/writereview?placeid=${encodeURIComponent(text)}`;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return text;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return text;
  if (!GOOGLE_HOSTS.has(url.hostname.toLowerCase())) return text;
  const placeId = url.searchParams.get("placeid") ?? url.searchParams.get("place_id");
  if (placeId)
    return `https://search.google.com/local/writereview?placeid=${encodeURIComponent(placeId)}`;
  if (url.protocol === "http:") {
    url.protocol = "https:";
    return url.toString();
  }
  return url.toString();
}

/** Reais digitados (49,90 / R$ 1.234,56 / 49.90). Vazio = não informado. */
export function parseAmountToCents(raw: string): number | null | "invalid" {
  const cleaned = raw.trim().replace(/\s/g, "").replace(/^R\$/i, "");
  if (!cleaned) return null;
  const normalized = cleaned.includes(",") ? cleaned.replace(/\./g, "").replace(",", ".") : cleaned;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return "invalid";
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0 || value > 100_000) return "invalid";
  return Math.round(value * 100);
}

export function todayInSaoPaulo(now = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** Data da venda, opcional. Não aceita futuro nem data anterior a 2020. */
export function parseSoldOn(raw: string, today: string): string | null | "invalid" {
  const text = raw.trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "invalid";
  const [y, m, d] = text.split("-").map(Number);
  const utc = new Date(Date.UTC(y!, m! - 1, d));
  if (utc.getUTCFullYear() !== y || utc.getUTCMonth() !== m! - 1 || utc.getUTCDate() !== d)
    return "invalid";
  if (text < "2020-01-01" || text > today) return "invalid";
  return text;
}

export type PlateFacts = {
  status: string;
  batchId: string | null;
  orderId: string | null;
  directSale: boolean;
  batchCode: string | null;
  batchLabel: string | null;
  ownerEmail: string | null;
  orderNumber: number | null;
  businessName: string | null;
};

export type PlateRead = {
  headline: string;
  detail: string;
  canActivate: boolean;
  canEdit: boolean;
};

/** O que a tela mostra e se dá para ativar ou só editar. Placa em lote de revendedor nunca libera. */
export function readPlate(p: PlateFacts): PlateRead {
  const lote = p.batchLabel || p.batchCode || "um lote";
  const dono = p.ownerEmail ? ` (${p.ownerEmail})` : "";
  if (p.status === "bloqueada") {
    return {
      headline: "Bloqueada",
      detail: p.batchId ? `Está no lote ${lote}${dono}.` : "Esta placa está bloqueada.",
      canActivate: false,
      canEdit: false,
    };
  }
  if (p.directSale && p.batchId) {
    const ativa = p.status === "ativada";
    return {
      headline: ativa ? "Já ativada" : "Venda avulsa",
      detail: ativa
        ? `Venda avulsa${p.businessName ? ` · ${p.businessName}` : ""}. Dá para editar o destino.`
        : "Já está no lote avulso do admin, ainda sem destino. Dá para completar a ativação.",
      canActivate: false,
      canEdit: true,
    };
  }
  if (p.orderId) {
    const pedido = p.orderNumber != null ? `pedido #${p.orderNumber}` : "um pedido";
    return {
      headline: p.status === "ativada" ? "Já ativada" : "Em pedido",
      detail: `Vinculada ao ${pedido}. Não dá para vender avulso.`,
      canActivate: false,
      canEdit: false,
    };
  }
  if (p.batchId) {
    return {
      headline: p.status === "ativada" ? "Já ativada" : `Em lote de ${lote}`,
      detail:
        p.status === "ativada"
          ? `Em lote de ${lote}${dono}.`
          : p.ownerEmail
            ? `Em lote de ${lote}${dono}. Essa placa já tem dono.`
            : `Em lote de ${lote}. Ainda não é uma venda avulsa.`,
      canActivate: false,
      canEdit: false,
    };
  }
  if (p.status === "ativada") {
    return {
      headline: "Já ativada",
      detail: "Está ativada sem lote. Não vou vincular de novo por aqui.",
      canActivate: false,
      canEdit: false,
    };
  }
  if (p.status !== "nao_ativada") {
    return {
      headline: "Indisponível",
      detail: "O estado desta placa não permite venda avulsa.",
      canActivate: false,
      canEdit: false,
    };
  }
  return {
    headline: "Sem lote",
    detail: "Livre no estoque. Dá para vender e ativar agora.",
    canActivate: true,
    canEdit: false,
  };
}

export function centsToInput(cents: number | null): string {
  if (cents == null) return "";
  return (cents / 100).toFixed(2).replace(".", ",");
}
