import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AvulsasView, type SaleInput } from "@/components/avulsas/AvulsasView";
import { nfcSupported, readNfcTag } from "@/lib/nfc-read";
import { beep } from "@/lib/beep";
import {
  listDirectSales,
  lookupDirectSalePlate,
  saveDirectSale,
  type DirectSalePlate,
  type DirectSaleRow,
} from "@/lib/direct-sale.functions";
import { usePanel } from "@/lib/panelContext";

export const Route = createFileRoute("/painel/avulsas")({
  head: () => ({
    meta: [
      { title: "Placas vendidas avulsas | GCard-PRÓ" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: AvulsasPage,
});

function AvulsasPage() {
  const { isAdmin } = usePanel();
  if (!isAdmin) {
    return (
      <>
        <div className="mb">
          <div className="eyebrow">Vendas</div>
          <h1>Placas vendidas avulsas</h1>
        </div>
        <div className="card">
          <p className="sm" style={{ margin: 0 }}>
            Só a conta com papel de admin pode vender placa avulsa.
          </p>
        </div>
      </>
    );
  }
  return <AvulsasAdmin />;
}

function AvulsasAdmin() {
  const lookupFn = useServerFn(lookupDirectSalePlate);
  const saveFn = useServerFn(saveDirectSale);
  const listFn = useServerFn(listDirectSales);
  const [mode, setMode] = useState<"scan" | "list">("scan");
  const [manual, setManual] = useState("");
  const [looking, setLooking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [plate, setPlate] = useState<DirectSalePlate | null>(null);
  const [sales, setSales] = useState<DirectSaleRow[] | null>(null);
  const [query, setQuery] = useState("");
  const [camera, setCamera] = useState(false);
  const [nfcWaiting, setNfcWaiting] = useState(false);
  const nfcAbort = useRef<AbortController | null>(null);
  const scanLock = useRef(false);

  const loadList = useCallback(async () => {
    try {
      setSales(await listFn());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Não consegui carregar as vendas.");
      setSales([]);
    }
  }, [listFn]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  async function lookup(raw: string) {
    const text = raw.trim();
    if (text.length < 4) {
      toast.error("Cole o código ou a URL da placa.");
      return;
    }
    setLooking(true);
    setMode("scan");
    try {
      const result = await lookupFn({ data: { raw: text } });
      if (!result.ok) {
        setPlate(null);
        toast.error(result.error);
        return;
      }
      setPlate(result.plate);
      if (result.plate.canActivate || result.plate.canEdit) beep("ok");
      else beep("erro");
    } catch (err) {
      setPlate(null);
      toast.error(err instanceof Error ? err.message : "Não consegui buscar a placa.");
    } finally {
      setLooking(false);
    }
  }

  function onCameraCode(raw: string) {
    if (scanLock.current) return;
    scanLock.current = true;
    setCamera(false);
    void lookup(raw).finally(() => {
      scanLock.current = false;
    });
  }

  async function onNfc() {
    if (!nfcSupported()) {
      toast.message("Aproximar a placa só funciona no Chrome do Android.");
      return;
    }
    const ctrl = new AbortController();
    nfcAbort.current = ctrl;
    setNfcWaiting(true);
    try {
      const raw = await readNfcTag(ctrl.signal);
      setNfcWaiting(false);
      void lookup(raw);
    } catch (err) {
      setNfcWaiting(false);
      if (ctrl.signal.aborted) return;
      const msg = err instanceof Error ? err.message : "";
      if (msg === "unsupported")
        toast.message("Aproximar a placa só funciona no Chrome do Android.");
      else toast.error("Não consegui ler o NFC. Use o QR ou cole o código.");
    }
  }

  function onOpenSale(row: DirectSaleRow) {
    setPlate({
      id: row.plateId,
      shortCode: row.shortCode,
      token: "",
      status: row.status,
      businessName: row.businessName,
      destinationUrl: row.destinationUrl,
      headline: "Já ativada",
      detail: "Venda avulsa. Dá para editar o destino.",
      canActivate: false,
      canEdit: true,
      sale: {
        buyerName: row.buyerName,
        buyerContact: row.buyerContact,
        amountCents: row.amountCents,
        soldOn: row.soldOn,
      },
    });
    setMode("scan");
    window.scrollTo({ top: 0 });
  }

  async function onSave(input: SaleInput) {
    if (!plate) return;
    if (input.businessName.trim().length < 2) return void toast.error("Informe o nome do negócio.");
    if (input.buyerName.trim().length < 2) return void toast.error("Informe para quem vendeu.");
    if (input.reviewUrl.trim().length < 4)
      return void toast.error("Cole o link ou o ID do Google.");
    setSaving(true);
    try {
      const result = await saveFn({ data: { plateId: plate.id, ...input } });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      if (result.upgradedToHttps) toast.message("Trocamos o link para https (mais seguro).");
      toast.success(
        plate.canActivate
          ? `Placa ${result.shortCode} ativada.`
          : `Destino de ${result.shortCode} atualizado.`,
      );
      setPlate(null);
      setManual("");
      setMode("list");
      void loadList();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Não consegui salvar.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <AvulsasView
      mode={mode}
      onMode={setMode}
      manual={manual}
      onManual={setManual}
      looking={looking}
      onLookup={() => void lookup(manual)}
      onOpenCamera={() => setCamera(true)}
      nfcWaiting={nfcWaiting}
      onNfc={() => void onNfc()}
      onCancelNfc={() => {
        nfcAbort.current?.abort();
        setNfcWaiting(false);
      }}
      plate={plate}
      onClearPlate={() => setPlate(null)}
      saving={saving}
      onSave={(input) => void onSave(input)}
      sales={sales}
      query={query}
      onQuery={setQuery}
      onOpenSale={onOpenSale}
      camera={camera}
      onCameraCode={onCameraCode}
      onCameraClose={() => setCamera(false)}
    />
  );
}
