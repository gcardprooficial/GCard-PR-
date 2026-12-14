-- Venda avulsa do admin: placa que está em casa, sem lote, vendida na rua.
-- Não mexe na regra do revendedor (placa sem lote continua sem poder ser ativada por ele).
-- Na ativação, a placa entra num lote marcado direct_sale, dono = a conta com papel admin.
-- Só o papel admin (user_roles.role = 'admin') lê e grava. Equipe (staff) não.
--
-- REVERTER:
--   DROP TRIGGER IF EXISTS direct_sales_guard_trg ON public.direct_sales;
--   DROP TRIGGER IF EXISTS direct_sales_updated_at ON public.direct_sales;
--   DROP TRIGGER IF EXISTS plates_direct_sale_guard_trg ON public.plates;
--   DROP FUNCTION IF EXISTS public.direct_sales_guard();
--   DROP FUNCTION IF EXISTS public.guard_direct_sale_plate();
--   DROP TABLE IF EXISTS public.direct_sales;
--   DROP INDEX IF EXISTS public.batches_one_direct_sale_per_owner;
--   ALTER TABLE public.batches DROP COLUMN IF EXISTS direct_sale;

ALTER TABLE public.batches
  ADD COLUMN IF NOT EXISTS direct_sale BOOLEAN NOT NULL DEFAULT false;

-- Um lote avulso por conta admin. O índice parcial não afeta os lotes de revenda.
CREATE UNIQUE INDEX IF NOT EXISTS batches_one_direct_sale_per_owner
  ON public.batches (owner_user_id)
  WHERE direct_sale AND owner_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.direct_sales (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plate_id       UUID NOT NULL UNIQUE REFERENCES public.plates ON DELETE CASCADE,
  batch_id       UUID NOT NULL REFERENCES public.batches ON DELETE RESTRICT,
  buyer_name     TEXT NOT NULL CHECK (char_length(btrim(buyer_name)) BETWEEN 2 AND 160),
  buyer_contact  TEXT CHECK (buyer_contact IS NULL OR char_length(buyer_contact) <= 160),
  amount_cents   INTEGER CHECK (amount_cents IS NULL OR (amount_cents >= 0 AND amount_cents <= 10000000)),
  sold_on        DATE CHECK (
    sold_on IS NULL
    OR (sold_on >= DATE '2020-01-01' AND sold_on <= (timezone('America/Sao_Paulo', now()))::date)
  ),
  created_by     UUID NOT NULL REFERENCES auth.users ON DELETE RESTRICT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS direct_sales_created_idx ON public.direct_sales (created_at DESC);

COMMENT ON TABLE public.direct_sales IS 'Placa de estoque vendida avulsa pelo admin (sem passar por revendedor).';
COMMENT ON COLUMN public.batches.direct_sale IS 'Lote automático da conta admin para placas vendidas fora de pedido.';

ALTER TABLE public.direct_sales ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.direct_sales FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON public.direct_sales TO authenticated;
GRANT ALL ON public.direct_sales TO service_role;

DROP POLICY IF EXISTS "direct sales admin select" ON public.direct_sales;
CREATE POLICY "direct sales admin select" ON public.direct_sales
  FOR SELECT TO authenticated
  USING (app_private.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "direct sales admin insert" ON public.direct_sales;
CREATE POLICY "direct sales admin insert" ON public.direct_sales
  FOR INSERT TO authenticated
  WITH CHECK (app_private.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "direct sales admin update" ON public.direct_sales;
CREATE POLICY "direct sales admin update" ON public.direct_sales
  FOR UPDATE TO authenticated
  USING (app_private.has_role(auth.uid(), 'admin'))
  WITH CHECK (app_private.has_role(auth.uid(), 'admin'));

DROP TRIGGER IF EXISTS direct_sales_updated_at ON public.direct_sales;
CREATE TRIGGER direct_sales_updated_at BEFORE UPDATE ON public.direct_sales
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- A linha de venda só existe se a placa já está no lote avulso apontado.
CREATE OR REPLACE FUNCTION public.direct_sales_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.plates p
    JOIN public.batches b ON b.id = p.batch_id
    WHERE p.id = NEW.plate_id
      AND b.id = NEW.batch_id
      AND b.direct_sale
  ) THEN
    RAISE EXCEPTION 'A venda avulsa precisa de uma placa no lote avulso do admin.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.direct_sales_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS direct_sales_guard_trg ON public.direct_sales;
CREATE TRIGGER direct_sales_guard_trg BEFORE INSERT OR UPDATE ON public.direct_sales
  FOR EACH ROW EXECUTE FUNCTION public.direct_sales_guard();

-- Staff (e revendedor) não entra no lote avulso nem edita placa que já está nele.
-- service_role passa: a função do servidor já conferiu o papel admin.
-- Não dispara em leitura de scan (scan_count), para não pesar o /r.
CREATE OR REPLACE FUNCTION public.guard_direct_sale_plate()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  new_direct BOOLEAN := false;
  old_direct BOOLEAN := false;
BEGIN
  IF NEW.batch_id IS NOT NULL THEN
    SELECT COALESCE(b.direct_sale, false) INTO new_direct FROM public.batches b WHERE b.id = NEW.batch_id;
    IF NOT FOUND THEN new_direct := false; END IF;
  END IF;
  IF OLD.batch_id IS NOT NULL THEN
    SELECT COALESCE(b.direct_sale, false) INTO old_direct FROM public.batches b WHERE b.id = OLD.batch_id;
    IF NOT FOUND THEN old_direct := false; END IF;
  END IF;
  IF NOT new_direct AND NOT old_direct THEN
    RETURN NEW;
  END IF;
  IF auth.role() IN ('service_role', 'supabase_admin') OR auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT app_private.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Só o admin pode mexer em placa de venda avulsa.';
  END IF;
  IF NEW.batch_id IS DISTINCT FROM OLD.batch_id AND new_direct THEN
    IF OLD.batch_id IS NOT NULL OR OLD.order_id IS NOT NULL THEN
      RAISE EXCEPTION 'Essa placa já está em um lote ou pedido.';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.batches b
      WHERE b.id = NEW.batch_id AND b.direct_sale AND b.owner_user_id = auth.uid()
    ) THEN
      RAISE EXCEPTION 'Esse lote avulso não é da sua conta.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_direct_sale_plate() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS plates_direct_sale_guard_trg ON public.plates;
CREATE TRIGGER plates_direct_sale_guard_trg
  BEFORE UPDATE OF batch_id, status, destination_url, business_name, sold_to, order_id, activated_at
  ON public.plates
  FOR EACH ROW EXECUTE FUNCTION public.guard_direct_sale_plate();
