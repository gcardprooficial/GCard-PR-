import { useState, type FormEvent } from "react";
import { Nfc, ScanLine } from "lucide-react";
import { ReviewLinkPicker } from "@/components/ReviewLinkPicker";
import { PlateCamera } from "@/components/avulsas/PlateCapture";
import { centsToInput, todayInSaoPaulo } from "@/lib/direct-sale";
import type { DirectSalePlate, DirectSaleRow } from "@/lib/direct-sale.functions";
import { money } from "@/lib/pricing";

export type SaleInput = {
  businessName: string;
  reviewUrl: string;
  buyerName: string;
  buyerContact: string;
  amount: string;
  soldOn: string;
};

export function AvulsasView({
  mode,
  onMode,
  manual,
  onManual,
  looking,
  onLookup,
  onOpenCamera,
  nfcWaiting,
  onNfc,
  onCancelNfc,
  plate,
  onClearPlate,
  saving,
  onSave,
  sales,
  query,
  onQuery,
  onOpenSale,
  camera,
  onCameraCode,
  onCameraClose,
}: {
  mode: "scan" | "list";
  onMode: (mode: "scan" | "list") => void;
  manual: string;
  onManual: (value: string) => void;
  looking: boolean;
  onLookup: () => void;
  onOpenCamera: () => void;
  nfcWaiting: boolean;
  onNfc: () => void;
  onCancelNfc: () => void;
  plate: DirectSalePlate | null;
  onClearPlate: () => void;
  saving: boolean;
  onSave: (input: SaleInput) => void;
  sales: DirectSaleRow[] | null;
  query: string;
  onQuery: (value: string) => void;
  onOpenSale: (row: DirectSaleRow) => void;
  camera: boolean;
  onCameraCode: (raw: string) => void;
  onCameraClose: () => void;
}) {
  const soldCount = sales?.length ?? 0;
  const q = query.trim().toLowerCase();
  const filtered = (sales ?? []).filter((row) => {
    if (!q) return true;
    return [
      row.shortCode,
      row.businessName,
      row.buyerName,
      row.buyerContact,
      row.destinationUrl,
    ].some((value) => (value ?? "").toLowerCase().includes(q));
  });

  return (
    <>
      <div className="mb">
        <div className="eyebrow">Vendas</div>
        <h1>Placas vendidas avulsas</h1>
        <p className="muted sm" style={{ marginTop: 4 }}>
          Placa em casa, sem lote. Escaneie, ative e ela fica na sua conta.
        </p>
      </div>

      <div className="seg" style={{ marginBottom: 16 }}>
        <button
          type="button"
          className={`chip ${mode === "scan" ? "on" : ""}`}
          onClick={() => onMode("scan")}
        >
          Escanear
        </button>
        <button
          type="button"
          className={`chip ${mode === "list" ? "on" : ""}`}
          onClick={() => onMode("list")}
        >
          Vendidas{sales ? ` · ${soldCount}` : ""}
        </button>
      </div>

      {mode === "scan" ? (
        <div className="col" style={{ gap: 14 }}>
          <button
            type="button"
            className="btn primary block"
            style={{ minHeight: 60, fontSize: 18 }}
            onClick={onOpenCamera}
          >
            <ScanLine size={22} /> Escanear QR
          </button>
          <button
            type="button"
            className="btn block"
            style={{ minHeight: 60, fontSize: 18 }}
            onClick={onNfc}
            disabled={nfcWaiting}
          >
            <Nfc size={22} /> {nfcWaiting ? "Aproxime a placa…" : "Aproximar o celular"}
          </button>
          <p className="xs muted">
            Aproximar só funciona no Chrome do Android. No iPhone, use o QR ou cole o código.
          </p>
          {nfcWaiting ? (
            <button
              type="button"
              className="btn block"
              style={{ minHeight: 52 }}
              onClick={onCancelNfc}
            >
              Cancelar aproximação
            </button>
          ) : null}

          <form
            className="col"
            style={{ gap: 10 }}
            onSubmit={(e) => {
              e.preventDefault();
              onLookup();
            }}
          >
            <label className="field" htmlFor="codigo-placa">
              Código ou URL da placa
              <input
                id="codigo-placa"
                className="input"
                style={{ fontSize: 16, minHeight: 52 }}
                value={manual}
                onChange={(e) => onManual(e.target.value)}
                placeholder="GCARD-00061 ou https://…/r/…"
                autoCapitalize="characters"
                autoCorrect="off"
                enterKeyHint="search"
              />
            </label>
            <button
              type="submit"
              className="btn primary block"
              style={{ minHeight: 56, fontSize: 17 }}
              disabled={looking || manual.trim().length < 4}
            >
              {looking ? "Buscando…" : "Buscar placa"}
            </button>
          </form>

          {plate ? (
            <article className="card col" style={{ gap: 12 }} aria-live="polite">
              <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
                <b style={{ fontFamily: "monospace", fontSize: 20 }}>{plate.shortCode}</b>
                <span className={`badge ${badgeOf(plate.headline)}`}>{plate.headline}</span>
              </div>
              <p className="sm" style={{ margin: 0 }}>
                {plate.detail}
              </p>
              {plate.canActivate || plate.canEdit ? (
                <SaleForm key={plate.id} plate={plate} saving={saving} onSave={onSave} />
              ) : (
                <button
                  type="button"
                  className="btn block"
                  style={{ minHeight: 52 }}
                  onClick={onClearPlate}
                >
                  Escanear outra
                </button>
              )}
            </article>
          ) : null}
        </div>
      ) : (
        <div className="col" style={{ gap: 12 }}>
          <label className="field" htmlFor="busca-avulsa">
            Buscar
            <input
              id="busca-avulsa"
              className="input"
              style={{ fontSize: 16, minHeight: 52 }}
              value={query}
              onChange={(e) => onQuery(e.target.value)}
              placeholder="Código, negócio ou comprador"
            />
          </label>
          {sales === null ? <p className="sm muted">Carregando…</p> : null}
          {sales !== null && filtered.length === 0 ? (
            <div className="card panel center sm muted" style={{ padding: 22 }}>
              {soldCount === 0 ? "Nenhuma placa vendida avulsa ainda." : "Nada encontrado."}
            </div>
          ) : null}
          {filtered.map((row) => (
            <article key={row.id} className="card col" style={{ gap: 6 }}>
              <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
                <b style={{ fontFamily: "monospace" }}>{row.shortCode}</b>
                <span className={`badge ${row.status === "ativada" ? "green" : "warn"}`}>
                  {row.status === "ativada" ? "Ativada" : row.status}
                </span>
              </div>
              <b>{row.businessName || "Sem nome"}</b>
              <p className="sm" style={{ margin: 0 }}>
                {row.buyerName}
                {row.buyerContact ? ` · ${row.buyerContact}` : ""}
              </p>
              <p className="xs muted" style={{ margin: 0 }}>
                {row.amountCents != null ? money(row.amountCents) : "Sem valor"}
                {row.soldOn ? ` · ${formatDay(row.soldOn)}` : ""}
              </p>
              {row.destinationUrl ? (
                <p className="xs muted" style={{ margin: 0, overflowWrap: "anywhere" }}>
                  {row.destinationUrl}
                </p>
              ) : null}
              <button
                type="button"
                className="btn block"
                style={{ minHeight: 52, marginTop: 6 }}
                onClick={() => onOpenSale(row)}
              >
                Editar destino
              </button>
            </article>
          ))}
        </div>
      )}

      {camera ? <PlateCamera onCode={onCameraCode} onClose={onCameraClose} /> : null}
    </>
  );
}

function badgeOf(headline: string): string {
  if (headline === "Sem lote" || headline === "Venda avulsa") return "warn";
  if (headline === "Já ativada") return "green";
  return "danger";
}

function formatDay(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  if (!y || !m || !d) return iso;
  return `${d}/${m}/${y}`;
}

function SaleForm({
  plate,
  saving,
  onSave,
}: {
  plate: DirectSalePlate;
  saving: boolean;
  onSave: (input: SaleInput) => void;
}) {
  const [businessName, setBusinessName] = useState(plate.businessName ?? "");
  const [reviewUrl, setReviewUrl] = useState(plate.destinationUrl ?? "");
  const [buyerName, setBuyerName] = useState(plate.sale?.buyerName ?? "");
  const [buyerContact, setBuyerContact] = useState(plate.sale?.buyerContact ?? "");
  const [amount, setAmount] = useState(centsToInput(plate.sale?.amountCents ?? null));
  const [soldOn, setSoldOn] = useState(
    plate.sale?.soldOn?.slice(0, 10) ?? (plate.canActivate ? todayInSaoPaulo() : ""),
  );
  const [picking, setPicking] = useState(false);

  function submit(e: FormEvent) {
    e.preventDefault();
    onSave({ businessName, reviewUrl, buyerName, buyerContact, amount, soldOn });
  }

  return (
    <form className="col" style={{ gap: 12 }} onSubmit={submit}>
      <label className="field" htmlFor="nome-negocio">
        Nome do estabelecimento
        <input
          id="nome-negocio"
          className="input"
          style={{ fontSize: 16, minHeight: 52 }}
          value={businessName}
          onChange={(e) => setBusinessName(e.target.value)}
          placeholder="Ex.: Padaria do João"
          required
        />
      </label>
      <label className="field" htmlFor="link-google">
        Link ou ID do Google
        <input
          id="link-google"
          className="input"
          style={{ fontSize: 16, minHeight: 52 }}
          value={reviewUrl}
          onChange={(e) => setReviewUrl(e.target.value)}
          placeholder="https://… ou ChIJ…"
          inputMode="url"
          required
        />
      </label>
      <button
        type="button"
        className="btn block"
        style={{ minHeight: 52 }}
        onClick={() => setPicking(true)}
      >
        Não tem o link? Buscar pelo nome
      </button>
      {picking ? (
        <ReviewLinkPicker
          open
          onOpenChange={setPicking}
          initialTerm={businessName}
          onPick={(r) => {
            setReviewUrl(r.reviewUrl);
            if (!businessName.trim()) setBusinessName(r.name);
          }}
        />
      ) : null}
      <label className="field" htmlFor="comprador">
        Para quem vendeu
        <input
          id="comprador"
          className="input"
          style={{ fontSize: 16, minHeight: 52 }}
          value={buyerName}
          onChange={(e) => setBuyerName(e.target.value)}
          placeholder="Nome de quem comprou"
          required
        />
      </label>
      <label className="field" htmlFor="contato">
        Contato (opcional)
        <input
          id="contato"
          className="input"
          style={{ fontSize: 16, minHeight: 52 }}
          value={buyerContact}
          onChange={(e) => setBuyerContact(e.target.value)}
          placeholder="Telefone ou e-mail"
          inputMode="tel"
        />
      </label>
      <label className="field" htmlFor="valor">
        Valor (opcional)
        <input
          id="valor"
          className="input"
          style={{ fontSize: 16, minHeight: 52 }}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="49,90"
          inputMode="decimal"
        />
      </label>
      <label className="field" htmlFor="data-venda">
        Data da venda (opcional)
        <input
          id="data-venda"
          className="input"
          type="date"
          style={{ fontSize: 16, minHeight: 52 }}
          value={soldOn}
          onChange={(e) => setSoldOn(e.target.value)}
        />
      </label>
      {soldOn ? (
        <button type="button" className="btn ghost" onClick={() => setSoldOn("")}>
          Limpar data
        </button>
      ) : null}
      <button
        type="submit"
        className="btn primary block"
        style={{ minHeight: 60, fontSize: 18 }}
        disabled={saving}
      >
        {saving
          ? "Salvando…"
          : plate.canEdit && plate.status === "ativada"
            ? "Salvar destino"
            : "Ativar placa"}
      </button>
    </form>
  );
}
