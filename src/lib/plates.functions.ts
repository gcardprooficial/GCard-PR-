import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { untyped } from "@/lib/db-untyped";

async function admin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return untyped(supabaseAdmin);
}

type OwnedBatch = {
  id: string;
  owner_user_id: string | null;
  quantity: number;
  owner_order_id?: string | null;
  code?: string;
  direct_sale: boolean;
};

/** Lê o lote. Se a migração de venda avulsa ainda não rodou, segue sem a coluna (não quebra o revendedor). */
async function loadBatch(db: ReturnType<typeof untyped>, batchId: string): Promise<OwnedBatch | null> {
  const full = await db
    .from("batches")
    .select("id, owner_user_id, quantity, owner_order_id, code, direct_sale")
    .eq("id", batchId)
    .maybeSingle();
  if (!full.error) return (full.data ?? null) as OwnedBatch | null;
  if (!/direct_sale/i.test(String(full.error.message ?? ""))) throw full.error;
  const plain = await db.from("batches").select("id, owner_user_id, quantity, owner_order_id, code").eq("id", batchId).maybeSingle();
  if (plain.error) throw plain.error;
  return plain.data ? ({ ...plain.data, direct_sale: false } as OwnedBatch) : null;
}

/** Confere que o código está num lote que pertence a quem chamou. Devolve o código e o lote. */
async function ownedPlate(db: ReturnType<typeof untyped>, plateId: string, userId: string) {
  const { data: plate } = await db
    .from("plates")
    .select("id, short_code, batch_id, plus_created")
    .eq("id", plateId)
    .maybeSingle();
  if (!plate?.batch_id) throw new Error("Código não encontrado.");
  const batch = await loadBatch(db, plate.batch_id);
  if (!batch || batch.owner_user_id !== userId) throw new Error("Esse código não é seu.");
  if (batch.direct_sale) throw new Error("Essa placa é uma venda avulsa. Edite em Placas vendidas avulsas, no painel admin.");
  return { plate, batch } as { plate: { id: string; short_code: string; batch_id: string; plus_created: boolean }; batch: { id: string; quantity: number } };
}

/**
 * Tirar um código da minha conta.
 * - Código criado por mim (Plus): é só meu, então some (apaga).
 * - Código que veio da GCard: NUNCA apaga. Volta limpo para o estoque (sem dono, sem destino, sem leituras) para ser usado por outra pessoa.
 */
export const releasePlate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ plateId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const db = await admin();
    const { plate, batch } = await ownedPlate(db, data.plateId, context.userId);

    if (plate.plus_created) {
      const { error } = await db.from("plates").delete().eq("id", plate.id);
      if (error) throw new Error("Não foi possível remover agora.");
    } else {
      const { error } = await db
        .from("plates")
        .update({
          batch_id: null,
          order_id: null,
          status: "nao_ativada",
          destination_url: null,
          business_name: null,
          sold_to: null,
          activated_at: null,
          activated_by: null,
          sold_at: null,
          scan_count: 0,
          bot_scan_count: 0,
          last_scan_at: null,
        })
        .eq("id", plate.id);
      if (error) throw new Error("Não foi possível devolver agora.");
      // As leituras eram do dono anterior: o código recomeça do zero para quem receber.
      await db.from("plate_scan_events").delete().eq("plate_id", plate.id);
    }
    await db.from("batches").update({ quantity: Math.max(0, batch.quantity - 1) }).eq("id", batch.id);
    await db.from("audit_log").insert({
      action: plate.plus_created ? "cliente_apagou_qr" : "cliente_devolveu_placa",
      entity: "plates",
      entity_id: plate.id,
      actor_id: context.userId,
      details: { short_code: plate.short_code },
    });
    return { ok: true as const, apagado: plate.plus_created };
  });

/** Dar um nome ao meu lote (ex.: "Cartões da Barbearia"). Só o dono muda. */
export const renameMyBatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ batchId: z.string().uuid(), label: z.string().trim().max(60) }).parse(input))
  .handler(async ({ data, context }) => {
    const db = await admin();
    const { data: batch } = await db.from("batches").select("id, owner_user_id").eq("id", data.batchId).maybeSingle();
    if (!batch || batch.owner_user_id !== context.userId) throw new Error("Esse lote não é seu.");
    const { error } = await db.from("batches").update({ label: data.label || null }).eq("id", batch.id);
    if (error) throw new Error("Não foi possível salvar o nome.");
    return { ok: true as const };
  });

/**
 * Remover um grupo inteiro de códigos da minha conta.
 * Cada código segue a mesma regra de "Remover": os que vieram da GCard voltam limpos ao estoque (nunca são apagados) e os
 * QR criados no Plus são apagados. No fim, o grupo (já vazio) é apagado.
 */
export const releaseBatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ batchId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const db = await admin();
    const batch = await loadBatch(db, data.batchId);
    if (!batch || batch.owner_user_id !== context.userId) throw new Error("Esse grupo não é seu.");
    if (batch.direct_sale) throw new Error("O grupo de vendas avulsas não se remove por aqui. Use Placas vendidas avulsas no painel admin.");
    // Lote de compra (placas já impressas e enviadas): quem remove é a equipe, nunca o cliente.
    if (batch.owner_order_id) throw new Error("Esse grupo veio de uma compra e não pode ser removido por aqui. Fale com o suporte.");
    const { data: plates } = await db.from("plates").select("id, short_code, plus_created").eq("batch_id", batch.id);
    let devolvidas = 0;
    let apagados = 0;
    for (const p of (plates ?? []) as { id: string; short_code: string; plus_created: boolean }[]) {
      if (p.plus_created) {
        const { error } = await db.from("plates").delete().eq("id", p.id);
        if (error) throw new Error("Não foi possível remover tudo agora.");
        apagados++;
      } else {
        const { error } = await db
          .from("plates")
          .update({
            batch_id: null, order_id: null, status: "nao_ativada", destination_url: null, business_name: null, sold_to: null,
            activated_at: null, activated_by: null, sold_at: null, scan_count: 0, bot_scan_count: 0, last_scan_at: null,
          })
          .eq("id", p.id);
        if (error) throw new Error("Não foi possível devolver tudo agora.");
        await db.from("plate_scan_events").delete().eq("plate_id", p.id);
        devolvidas++;
      }
    }
    const { error: delErr } = await db.from("batches").delete().eq("id", batch.id);
    if (delErr) throw new Error("Os códigos foram liberados, mas não consegui apagar o grupo agora.");
    await db.from("audit_log").insert({
      action: "cliente_removeu_grupo",
      entity: "batches",
      entity_id: batch.id,
      actor_id: context.userId,
      details: { code: batch.code, devolvidas, apagados },
    });
    return { ok: true as const, devolvidas, apagados };
  });
