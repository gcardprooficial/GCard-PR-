/** Aceita o que a placa guarda: URL /r/<token>, GCARD-00001 ou o token em hex. Outra coisa (código de barras de rastreio, etc.) é ignorada. */
export function extractPlateCode(raw: string): string | null {
  const text = raw.trim();
  const m = text.match(/\/r\/([A-Za-z0-9_-]{4,64})/);
  if (m) return m[1]!.toLowerCase();
  if (/^GCARD-\d{5}$/i.test(text)) return text.toUpperCase();
  if (/^[0-9a-f]{32}$/i.test(text)) return text.toLowerCase();
  return null;
}

/** Igual ao extrator do bipador, e também acha o GCARD no meio de um texto colado. */
export function parsePlateLookup(raw: string): string | null {
  const direct = extractPlateCode(raw);
  if (direct) return direct;
  const short = raw.match(/GCARD-\d{5}/i);
  if (short) return short[0]!.toUpperCase();
  return null;
}

/** Prefixos do registro URI do NFC Forum. A placa usa https. */
const URI_PREFIX = ["", "http://www.", "https://www.", "http://", "https://"];

function bytesOf(data: BufferSource): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function looksLikePlate(text: string): boolean {
  return text.includes("/r/") || /GCARD-\d{5}/i.test(text) || /^[0-9a-f]{32}$/i.test(text.trim());
}

/**
 * Texto gravado num registro NDEF (URL ou texto). O Chrome entrega a URL já pronta;
 * alguns aparelhos ainda mandam o byte de prefixo do NFC Forum.
 */
export function ndefRecordText(recordType: string, data: BufferSource | undefined): string | null {
  if (
    !data ||
    (recordType !== "url" &&
      recordType !== "text" &&
      recordType !== "absolute-url" &&
      recordType !== "plain")
  )
    return null;
  const bytes = bytesOf(data);
  if (bytes.length === 0) return null;
  if (recordType === "text" || recordType === "plain") {
    const langLen = recordType === "text" ? bytes[0]! & 0x3f : 0;
    const start = recordType === "text" ? 1 + langLen : 0;
    if (start > bytes.length) return null;
    const text = new TextDecoder().decode(bytes.slice(start)).trim();
    return text || null;
  }
  let asText = new TextDecoder().decode(bytes).trim();
  while (asText && asText.charCodeAt(0) <= 31) asText = asText.slice(1).trim();
  if (/^https?:\/\//i.test(asText)) return asText;
  const prefix = URI_PREFIX[bytes[0]!] ?? "";
  if (prefix) {
    const rest = new TextDecoder().decode(bytes.slice(1)).trim();
    if (rest) return prefix + rest;
  }
  return looksLikePlate(asText) ? asText : null;
}
