import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { untyped, type UntypedDb } from "@/lib/db-untyped";
import { checkDestination, type DestinationRule } from "@/lib/destination";
import {
  coerceReviewInput,
  parseAmountToCents,
  parsePlateLookup,
  parseSoldOn,
  readPlate,
  todayInSaoPaulo,
  type PlateFacts,
} from "@/lib/direct-sale";
import { rateLimitShared } from "@/lib/rateLimit";

async function db(): Promise<UntypedDb> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return untyped(supabaseAdmin);
}

function actorEmail(claims: unknown): string {
  return String((claims as { email?: string } | null)?.email ?? "").toLowerCase();
}

function schemaHint(error: { message?: string } | null | undefined): string {
  const msg = error?.message ?? "";
  if (/direct_sale/i.test(msg) || /schema cache/i.test(msg) || /does not exist/i.test(msg)) {
    return "A venda avulsa ainda não está no banco. Rode a migração de vendas avulsas antes de usar.";
  }
  return msg || "Não consegui concluir agora.";
}

const PLATE_SELECT =
  "id, token, short_code, status, destination_url, business_name, batch_id, order_id, activated_at, batches(code, label, owner_email, direct_sale), orders(order_number)";

type PlateRow = {
  id: string;
  token: string;
  short_code: string;
  status: string;
  destination_url: string | null;
  business_name: string | null;
  batch_id: string | null;
  order_id: string | null;
  activated_at: string | null;
  batches: {
    code: string;
    label: string | null;
    owner_email: string | null;
    direct_sale: boolean;
  } | null;
  orders: { order_number: number } | null;
};

export type DirectSaleInfo = {
  buyerName: string;
  buyerContact: string | null;
  amountCents: number | null;
  soldOn: string | null;
};

export type DirectSalePlate = {
  id: string;
  shortCode: string;
  token: string;
  status: string;
  businessName: string | null;
  destinationUrl: string | null;
  headline: string;
  detail: string;
  canActivate: boolean;
  canEdit: boolean;
  sale: DirectSaleInfo | null;
};

export type DirectSaleRow = {
  id: string;
  plateId: string;
  shortCode: string;
  businessName: string | null;
  destinationUrl: string | null;
  status: string;
  buyerName: string;
  buyerContact: string | null;
  amountCents: number | null;
  soldOn: string | null;
  createdAt: string;
};

function factsOf(row: PlateRow): PlateFacts {
  return {
    status: row.status,
    batchId: row.batch_id,
    orderId: row.order_id,
    directSale: row.batches?.direct_sale === true,
    batchCode: row.batches?.code ?? null,
    batchLabel: row.batches?.label ?? null,
    ownerEmail: row.batches?.owner_email ?? null,
    orderNumber: row.orders?.order_number ?? null,
    businessName: row.business_name,
  };
}

async function loadPlate(
  database: UntypedDb,
  code: string,
): Promise<{ row: PlateRow | null; error: string | null }> {
  const query = database.from("plates").select(PLATE_SELECT);
  const res = code.startsWith("GCARD-")
    ? await query.eq("short_code", code).maybeSingle()
    : await query.eq("token", code).maybeSingle();
  if (res.error) return { row: null, error: schemaHint(res.error) };
  return { row: (res.data ?? null) as PlateRow | null, error: null };
}

async function loadSale(database: UntypedDb, plateId: string): Promise<DirectSaleInfo | null> {
  const { data, error } = await database
    .from("direct_sales")
    .select("buyer_name, buyer_contact, amount_cents, sold_on")
    .eq("plate_id", plateId)
    .maybeSingle();
  if (error || !data) return null;
  return {
    buyerName: data.buyer_name as string,
    buyerContact: (data.buyer_contact as string | null) ?? null,
    amountCents: (data.amount_cents as number | null) ?? null,
    soldOn: (data.sold_on as string | null) ?? null,
  };
}

function toPlate(row: PlateRow, sale: DirectSaleInfo | null): DirectSalePlate {
  const read = readPlate(factsOf(row));
  return {
    id: row.id,
    shortCode: row.short_code,
    token: row.token,
    status: row.status,
    businessName: row.business_name,
    destinationUrl: row.destination_url,
    headline: read.headline,
    detail: read.detail,
    canActivate: read.canActivate,
    canEdit: read.canEdit,
    sale,
  };
}

export const lookupDirectSalePlate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ raw: z.string().trim().min(4).max(2000) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { assertAdmin } = await import("@/lib/team.server");
    await assertAdmin(context.userId);
    if (!(await rateLimitShared(`avulsa-ler:${context.userId}`, 60, 600_000))) {
      return { ok: false as const, error: "Muitas leituras seguidas. Aguarde um pouco." };
    }
    const code = parsePlateLookup(data.raw);
    if (!code)
      return {
        ok: false as const,
        error:
          "Não reconheci. Aponte para o QR, aproxime o NFC ou cole o código GCARD / a URL da placa.",
      };
    const database = await db();
    const { row, error } = await loadPlate(database, code);
    if (error) return { ok: false as const, error };
    if (!row) return { ok: false as const, error: "Não achei uma placa com esse código." };
    const sale = row.batches?.direct_sale ? await loadSale(database, row.id) : null;
    return { ok: true as const, plate: toPlate(row, sale) };
  });

const saleInput = z.object({
  plateId: z.string().uuid(),
  businessName: z.string().trim().min(2, "Informe o nome do negócio.").max(160),
  reviewUrl: z.string().trim().min(4).max(2000),
  buyerName: z.string().trim().min(2, "Informe para quem vendeu.").max(160),
  buyerContact: z.string().trim().max(160).optional().default(""),
  amount: z.string().trim().max(24).optional().default(""),
  soldOn: z.string().trim().max(10).optional().default(""),
});

async function destinationRules(
  database: UntypedDb,
): Promise<{ rules: DestinationRule[]; urls: string[] }> {
  const [{ data: rules }, { data: urls }] = await Promise.all([
    database.from("allowed_destination_hosts").select("host, include_subdomains"),
    database.from("allowed_destination_urls").select("url"),
  ]);
  return {
    rules: (rules ?? []) as DestinationRule[],
    urls: ((urls ?? []) as { url: string }[]).map((u) => u.url),
  };
}

async function ensureDirectBatch(
  database: UntypedDb,
  userId: string,
  email: string,
): Promise<{ id: string }> {
  const existing = await database
    .from("batches")
    .select("id")
    .eq("owner_user_id", userId)
    .eq("direct_sale", true)
    .maybeSingle();
  if (existing.error) throw new Error(schemaHint(existing.error));
  if (existing.data?.id) return { id: existing.data.id as string };
  const code = `AVULSO-${userId.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  const created = await database
    .from("batches")
    .insert({
      code,
      label: "Vendas avulsas",
      quantity: 0,
      status: "vendido",
      owner_user_id: userId,
      owner_email: email || null,
      direct_sale: true,
      notes: "Lote automático das placas vendidas avulsas pelo admin.",
    })
    .select("id")
    .maybeSingle();
  if (created.data?.id) return { id: created.data.id as string };
  const again = await database
    .from("batches")
    .select("id")
    .eq("owner_user_id", userId)
    .eq("direct_sale", true)
    .maybeSingle();
  if (again.data?.id) return { id: again.data.id as string };
  throw new Error(schemaHint(created.error));
}

/** Ativa uma placa sem lote no lote avulso do admin, ou atualiza o destino de uma venda avulsa. */
export const saveDirectSale = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => saleInput.parse(input))
  .handler(async ({ data, context }) => {
    const { assertAdmin } = await import("@/lib/team.server");
    await assertAdmin(context.userId);
    if (!(await rateLimitShared(`avulsa-salvar:${context.userId}`, 30, 600_000))) {
      return { ok: false as const, error: "Muitas gravações seguidas. Aguarde um pouco." };
    }
    const amount = parseAmountToCents(data.amount);
    if (amount === "invalid")
      return { ok: false as const, error: "Valor inválido. Use algo como 49,90." };
    const soldOn = parseSoldOn(data.soldOn, todayInSaoPaulo());
    if (soldOn === "invalid")
      return { ok: false as const, error: "Data inválida. Use hoje ou uma data anterior." };

    const database = await db();
    const { rules, urls } = await destinationRules(database);
    const checked = checkDestination(coerceReviewInput(data.reviewUrl), rules, urls);
    if (!checked.ok) return { ok: false as const, error: checked.reason };
    const allowed = await database.rpc("is_allowed_destination", { _url: checked.url });
    if (allowed.error || allowed.data !== true) {
      return {
        ok: false as const,
        error: "Esse endereço ainda não está liberado para este código.",
      };
    }

    const loaded = await database
      .from("plates")
      .select(PLATE_SELECT)
      .eq("id", data.plateId)
      .maybeSingle();
    if (loaded.error) return { ok: false as const, error: schemaHint(loaded.error) };
    const row = loaded.data as PlateRow | null;
    if (!row) return { ok: false as const, error: "Placa não encontrada." };
    const read = readPlate(factsOf(row));
    if (!read.canActivate && !read.canEdit) return { ok: false as const, error: read.detail };

    const email = actorEmail(context.claims);
    const batchId = read.canActivate
      ? (await ensureDirectBatch(database, context.userId, email)).id
      : row.batch_id;
    if (!batchId) return { ok: false as const, error: "Não achei o lote avulso." };

    const patch: Record<string, unknown> = {
      status: "ativada",
      destination_url: checked.url,
      business_name: data.businessName,
      sold_to: data.buyerName,
      activated_by: context.userId,
    };
    if (!row.activated_at) patch.activated_at = new Date().toISOString();
    if (read.canActivate) patch.batch_id = batchId;

    let update = database.from("plates").update(patch).eq("id", row.id);
    update = read.canActivate
      ? update.is("batch_id", null).is("order_id", null).eq("status", "nao_ativada")
      : update.eq("batch_id", row.batch_id);
    const saved = await update.select("id").maybeSingle();
    if (saved.error) return { ok: false as const, error: schemaHint(saved.error) };
    if (!saved.data)
      return { ok: false as const, error: "A placa mudou enquanto você vendia. Escaneie de novo." };

    if (read.canActivate) {
      const counted = await database
        .from("plates")
        .select("id", { count: "exact", head: true })
        .eq("batch_id", batchId);
      if (!counted.error) {
        await database
          .from("batches")
          .update({ quantity: counted.count ?? 0 })
          .eq("id", batchId);
      }
    }

    const sale = {
      plate_id: row.id,
      batch_id: batchId,
      buyer_name: data.buyerName,
      buyer_contact: data.buyerContact || null,
      amount_cents: amount,
      sold_on: soldOn,
    };
    const previous = await database
      .from("direct_sales")
      .select("id")
      .eq("plate_id", row.id)
      .maybeSingle();
    const written = previous.data?.id
      ? await database.from("direct_sales").update(sale).eq("id", previous.data.id)
      : await database.from("direct_sales").insert({ ...sale, created_by: context.userId });
    if (written.error) return { ok: false as const, error: schemaHint(written.error) };

    await database.from("audit_log").insert({
      actor_id: context.userId,
      actor_email: email || null,
      action: read.canActivate ? "venda_avulsa" : "venda_avulsa_editar",
      entity: "plates",
      entity_id: row.id,
      details: { short_code: row.short_code, buyer_name: data.buyerName, amount_cents: amount },
    });
    return {
      ok: true as const,
      shortCode: row.short_code,
      upgradedToHttps: checked.upgradedToHttps === true,
    };
  });

export const listDirectSales = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { assertAdmin } = await import("@/lib/team.server");
    await assertAdmin(context.userId);
    const database = await db();
    const { data, error } = await database
      .from("direct_sales")
      .select(
        "id, plate_id, buyer_name, buyer_contact, amount_cents, sold_on, created_at, plates(short_code, business_name, destination_url, status)",
      )
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) throw new Error(schemaHint(error));
    return (
      (data ?? []) as {
        id: string;
        plate_id: string;
        buyer_name: string;
        buyer_contact: string | null;
        amount_cents: number | null;
        sold_on: string | null;
        created_at: string;
        plates: {
          short_code: string;
          business_name: string | null;
          destination_url: string | null;
          status: string;
        } | null;
      }[]
    ).map((row) => ({
      id: row.id,
      plateId: row.plate_id,
      shortCode: row.plates?.short_code ?? "",
      businessName: row.plates?.business_name ?? null,
      destinationUrl: row.plates?.destination_url ?? null,
      status: row.plates?.status ?? "",
      buyerName: row.buyer_name,
      buyerContact: row.buyer_contact,
      amountCents: row.amount_cents,
      soldOn: row.sold_on,
      createdAt: row.created_at,
    })) satisfies DirectSaleRow[];
  });
