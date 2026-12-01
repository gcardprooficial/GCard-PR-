import { addToCart, clearStoredCart, getCartItems, removeFromCartAt } from "@/lib/cart";
import { VENDAS_ABERTAS } from "@/lib/vendas";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useSuspenseQuery, queryOptions } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { z } from "zod";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { getCatalog, type CatalogProduct, type ColorVariant } from "@/lib/catalog.functions";
import { searchBusinesses, type BusinessResult } from "@/lib/places.functions";
import { createCartOrder, checkReturningCustomer } from "@/lib/checkout.functions";
import { trackClientEvent } from "@/lib/events.functions";
import { TUTORIAL_VIDEOS } from "@/lib/tutorial-videos";
import { createCheckoutPreference } from "@/lib/payments/createPreference.server";
import { createInfinitePayCheckout } from "@/lib/payments/infinitepay.functions";
import { ProductionNotice } from "@/components/ProductionNotice";
import { nonBusinessDayNotice } from "@/lib/business-hours";
import { suggestEmailDomain } from "@/lib/email-typo";
import { CONSENT_TEXT, MARUSSO_CONSENT_TEXT } from "@/lib/consent";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { createPagarmeCardCheckout, createPagarmeCheckout } from "@/lib/payments/pagarme.functions";
import { gatewayOptions, type Gateway } from "@/lib/gateways";
import { checkCoupon } from "@/lib/affiliates.functions";
import { captureReferralFromUrl, clearReferral, getStoredReferral, storeReferral } from "@/lib/referral";
import { unitPriceForQuantity, money, resolveUnitPrice as resolveUnitPriceShared } from "@/lib/pricing";
import { PIX_DISCOUNT_PCT, PIX_DISCOUNT_UNTIL_LABEL, pixDiscountActive, pixDiscountCents, pixEligible } from "@/lib/promo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SecurityBadges } from "@/components/SecurityBadges";
import produtoCartao from "@/assets/gcard-pro-cartoes-stack.jpeg";
import produtoPlaquinha10x10 from "@/assets/placa 10x10 avaliacao google.png";
import produtoPlaquinhaL from "@/assets/placa 10x15 avaliacao google.png";
import { SiteFooter, SiteHeader } from "@/components/site/SiteChrome";
import acrilico10x10Cristal from "@/assets/acrilico-10x10-cristal.jpg";
import acrilico10x10Branco from "@/assets/acrilico-10x10-branco.jpg";
import acrilico10x10Preto from "@/assets/acrilico-10x10-preto.jpg";
import acrilico10x10Azul from "@/assets/acrilico-10x10-azul.jpg";
import acrilicoLCristal from "@/assets/acrilico-l-cristal.jpg";
import tagNfcAdesiva from "@/assets/tag-nfc-adesiva.webp";
import placaInstagram from "@/assets/placa-instagram-10x10.webp";
import placaPix from "@/assets/placa-pix-10x10.webp";
import placaWhatsapp from "@/assets/placa-whatsapp-10x10.webp";
import acrilicoLBranco from "@/assets/acrilico-l-branco.jpg";
import acrilicoLPreto from "@/assets/acrilico-l-preto.jpg";
import acrilicoLAzul from "@/assets/acrilico-l-azul.jpg";

/** Foto por produto+cor, pra etapa de escolha de cor do acrílico puro. */
const COLOR_IMAGES: Record<string, string> = {
  "acrilico-10x10-sem-arte:cristal": acrilico10x10Cristal,
  "acrilico-10x10-sem-arte:branco": acrilico10x10Branco,
  "acrilico-10x10-sem-arte:preto": acrilico10x10Preto,
  "acrilico-10x10-sem-arte:azul": acrilico10x10Azul,
  "acrilico-15x10-l-sem-arte:cristal": acrilicoLCristal,
  "acrilico-15x10-l-sem-arte:branco": acrilicoLBranco,
  "acrilico-15x10-l-sem-arte:preto": acrilicoLPreto,
  "acrilico-15x10-l-sem-arte:azul": acrilicoLAzul,
};

const catalogQuery = queryOptions({ queryKey: ["catalog"], queryFn: () => getCatalog() });

/** Produto com faixa própria usa ela; senão, plano + adicional fixo. Cor soma por cima. */
function resolveUnitPrice(
  plan: { tiers: { min_quantity: number; unit_price_cents: number; label: string | null }[]; unit_price_cents: number },
  product: CatalogProduct | null,
  quantity: number,
  isResale: boolean,
  color?: ColorVariant | null,
): number {
  return resolveUnitPriceShared(plan, product, quantity, isResale, color?.delta_cents ?? 0);
}

const searchSchema = z.object({
  // Legado: links antigos com ?caminho=lojista|revenda continuam abrindo (o site só vende kit de revenda).
  caminho: z.enum(["lojista", "revenda"]).optional().catch(undefined),
  // Atalho do curso: acrílico liso já com QR = Sim, chip NFC = Sim e 10 unidades (tudo editável).
  kit: z.enum(["personalizar", "personalizar-l"]).optional().catch(undefined),
  // Vindo da página de um produto: já abre com ele escolhido (pula a etapa "estilo").
  produto: z.string().max(80).optional().catch(undefined),
  // Quantidade já escolhida na página do produto: a compra não pergunta de novo.
  qtd: z.coerce.number().int().min(1).max(500).optional().catch(undefined),
  // Opções do acrílico liso escolhidas na página do produto (1 = sim): chip NFC em todas as unidades e QR Code de cada placa.
  chip: z.coerce.number().int().min(0).max(1).optional().catch(undefined),
  qr: z.coerce.number().int().min(0).max(1).optional().catch(undefined),
});

const KIT_SLUGS = { personalizar: "acrilico-10x10-sem-arte", "personalizar-l": "acrilico-15x10-l-sem-arte" } as const;
const KIT_QUANTITY = 10;

export const Route = createFileRoute("/comprar")({
  beforeLoad: () => { if (!VENDAS_ABERTAS) throw redirect({ to: "/produtos" }); },
  validateSearch: searchSchema,
  loader: ({ context }) => context.queryClient.ensureQueryData(catalogQuery),
  head: async () => {
    const catalog = await getCatalog().catch(() => null);
    const revendaPlan = catalog?.plans.find((p) => p.slug === "renda-extra");
    const offered = (catalog?.products ?? []).filter((p) => p.status === "ativo");
    return {
      meta: [
        { title: "Comprar kits para revenda | GCard-PRÓ" },
        {
          name: "description",
          content:
            "Kits de placas e cartões NFC para revenda, a partir de 10 unidades. Preço cai com a quantidade e o frete é grátis para todo o Brasil.",
        },
        { property: "og:title", content: "Kits para revenda | GCard-PRÓ" },
        {
          property: "og:description",
          content: "Kits a partir de 10 unidades com frete grátis. Quanto mais unidades, menor o preço por placa.",
        },
        { property: "og:type", content: "website" },
        { name: "twitter:card", content: "summary_large_image" },
      ],
      links: [{ rel: "canonical", href: "https://www.gcardpro.com.br/comprar" }],
      scripts:
        revendaPlan && offered.length > 0
          ? offered.map((product) => ({
              type: "application/ld+json",
              children: JSON.stringify({
                "@context": "https://schema.org",
                "@type": "Product",
                name: product.name,
                sku: product.slug,
                description: product.tagline ?? product.description ?? undefined,
                image: [absoluteUrl(IMAGES[product.slug] ?? produtoCartao)],
                brand: { "@type": "Brand", name: "GCard-PRÓ" },
                offers: {
                  "@type": "Offer",
                  priceCurrency: "BRL",
                  price: (resolveUnitPrice(revendaPlan, product, product.min_quantity ?? 10, true) / 100).toFixed(2),
                  availability: "https://schema.org/InStock",
                  itemCondition: "https://schema.org/NewCondition",
                  url: "https://www.gcardpro.com.br/comprar",
                  // Frete grátis para todo o Brasil e 7 dias de arrependimento (CDC art. 49):
                  // ambos já estão nos Termos de uso, então o dado estruturado só espelha o site.
                  shippingDetails: {
                    "@type": "OfferShippingDetails",
                    shippingRate: { "@type": "MonetaryAmount", value: 0, currency: "BRL" },
                    shippingDestination: { "@type": "DefinedRegion", addressCountry: "BR" },
                    // Produção 2 dias + postagem 1 dia (real, confirmado 2026-09-24). Trânsito
                    // varia muito por distância/transportadora — faixa larga e honesta.
                    deliveryTime: {
                      "@type": "ShippingDeliveryTime",
                      handlingTime: { "@type": "QuantitativeValue", minValue: 2, maxValue: 4, unitCode: "DAY" },
                      transitTime: { "@type": "QuantitativeValue", minValue: 2, maxValue: 8, unitCode: "DAY" },
                    },
                  },
                  hasMerchantReturnPolicy: {
                    "@type": "MerchantReturnPolicy",
                    applicableCountry: "BR",
                    returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
                    merchantReturnDays: 7,
                    returnMethod: "https://schema.org/ReturnByMail",
                    // CDC art. 49 (arrependimento): comprador não paga o frete de volta.
                    returnFees: "https://schema.org/FreeReturn",
                  },
                },
              }),
            }))
          : [],
    };
  },
  component: Comprar,
});

/** Dado estruturado exige URL absoluta de imagem; os assets vêm do bundler como caminho relativo. */
function absoluteUrl(path: string) {
  if (/^https?:\/\//.test(path)) return path;
  return `https://www.gcardpro.com.br${path.startsWith("/") ? path : `/${path}`}`;
}

const IMAGES: Record<string, string> = {
  "cartao-bolso": produtoCartao,
  "plaquinha-10x10": produtoPlaquinha10x10,
  "plaquinha-10x15-l": produtoPlaquinhaL,
  "acrilico-10x10-sem-arte": acrilico10x10Cristal,
  "acrilico-15x10-l-sem-arte": acrilicoLCristal,
  "tag-nfc-adesiva": tagNfcAdesiva,
  "placa-instagram-10x10": placaInstagram,
  "placa-pix-10x10": placaPix,
  "placa-whatsapp-10x10": placaWhatsapp,
};

const FALLBACK_PRODUCTS: CatalogProduct[] = [
  {
    id: "fallback-cartao",
    slug: "cartao-bolso",
    name: "Cartão de bolso GCard-PRÓ",
    tagline: "NFC pronto para avaliações no Google",
    description: "Cartão de bolso com chip NFC.",
    format: "Cartão NFC 8,5 x 5,4 cm",
    status: "ativo",
    price_delta_cents: 0,
    resale_delta_cents: 0,
    resale_tiers: [],
    has_qr: false,
    has_nfc: true,
    is_blank: false,
    is_supply: false,
    quantity_step: 1,
    min_quantity: 1,
    color_variants: null,
    nfc_addon_price_cents: null,
  },
];

type Customer = {
  firstName: string;
  lastName: string;
  document: string;
  phone: string;
  email: string;
};

type Address = {
  zip: string;
  street: string;
  number: string;
  complement: string;
  district: string;
  city: string;
  state: string;
};

type CartLine = {
  productSlug: string;
  productName: string;
  planSlug: string;
  colorSlug: string | null;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  nfcAddonQty: number;
  /** Códigos de QR pedidos (acrílico liso). 0 = cliente não quis. */
  qrCodeQty: number;
};

/** Vídeo tutorial (opcional): player normal do YouTube, com controles. Não bloqueia nada. */
function TutorialVideo({ videoId, label }: { videoId: string; label: string }) {
  return (
    <div className="rounded-2xl border-2 border-border bg-card p-4">
      <p className="text-sm font-bold">{label}</p>
      <div className="mx-auto mt-3 aspect-[9/16] max-w-[220px] overflow-hidden rounded-xl bg-black">
        <iframe
          className="size-full"
          src={`https://www.youtube-nocookie.com/embed/${videoId}?rel=0&modestbranding=1&playsinline=1`}
          title={label}
          loading="lazy"
          allow="encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
        />
      </div>
    </div>
  );
}

function VideoGate() {
  return (
    <div>
      <h1 className="text-2xl leading-tight sm:text-3xl">
        Quer ver como configurar? <span className="highlight-yellow">2 vídeos rápidos</span>
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
        É opcional. Se quiser, assista para saber configurar o QR Code e o NFC assim que sua placa chegar
        (menos de 2 min no total). Pode pular e continuar para o pagamento quando quiser.
      </p>
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <TutorialVideo videoId={TUTORIAL_VIDEOS.qr} label="Parte 1 — Configurar o QR Code" />
        <TutorialVideo videoId={TUTORIAL_VIDEOS.nfc} label="Parte 2 — Configurar o NFC" />
      </div>
    </div>
  );
}

function Comprar() {
  const { kit, produto, qtd, chip, qr } = Route.useSearch();
  const navigate = useNavigate();
  const { data } = useSuspenseQuery(catalogQuery);
  const runSearch = useServerFn(searchBusinesses);
  const submitCart = useServerFn(createCartOrder);
  const createPref = useServerFn(createCheckoutPreference);
  const createInfinitePay = useServerFn(createInfinitePayCheckout);
  const createPagarme = useServerFn(createPagarmeCheckout);
  const createPagarmeCard = useServerFn(createPagarmeCardCheckout);
  // /comprar?pagarme=1 mostra a opção da Stone só pra teste (ela ainda não está liberada pra todo mundo).
  const testPagarme = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("pagarme");
  const gateways = gatewayOptions(testPagarme);
  const [gateway, setGateway] = useState<Gateway>(gatewayOptions(false)[0]!.key);
  useEffect(() => {
    if (testPagarme) setGateway("pagarme");
  }, [testPagarme]);
  const pixPromoLive = pixDiscountActive();
  const runCheckCoupon = useServerFn(checkCoupon);
  const [coupon, setCoupon] = useState<{ code: string; discountPct: number; partnerFirstName: string } | null>(null);
  const [couponInput, setCouponInput] = useState("");
  const [couponOpen, setCouponOpen] = useState(false);
  const [checkingCoupon, setCheckingCoupon] = useState(false);

  // Cupom do link do parceiro entra sozinho. Lê a URL aqui também: o efeito do layout raiz
  // roda depois deste quando a pessoa cai direto em /comprar?cupom=.
  useEffect(() => {
    const code = captureReferralFromUrl() ?? getStoredReferral();
    if (!code) return;
    runCheckCoupon({ data: { code } })
      .then((res) => {
        if (res.ok) setCoupon({ code: res.code, discountPct: res.discountPct, partnerFirstName: res.partnerFirstName });
        else clearReferral();
      })
      .catch(() => {
        /* sem cupom não bloqueia a compra */
      });
  }, [runCheckCoupon]);

  async function applyCouponInput() {
    const code = couponInput.trim();
    if (!code) return;
    setCheckingCoupon(true);
    try {
      const res = await runCheckCoupon({ data: { code } });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setCoupon({ code: res.code, discountPct: res.discountPct, partnerFirstName: res.partnerFirstName });
      storeReferral(res.code);
      setCouponOpen(false);
      toast.success(`Cupom ${res.code.toUpperCase()} aplicado: ${res.discountPct}% de desconto.`);
    } catch {
      toast.error("Não conseguimos conferir o cupom agora.");
    } finally {
      setCheckingCoupon(false);
    }
  }

  function removeCoupon() {
    setCoupon(null);
    clearReferral();
  }

  // O kit para personalizar é acrílico liso: mesmo fluxo da revenda (conta + QR/lote), mínimo de 10.
  // Todo pedido é de revenda (kit a partir de 10 un.); o fluxo de loja própria foi desligado.
  const isResale = true;
  const plan = data.plans.find((p) => p.slug === "renda-extra") ?? {
    id: "fallback-renda-extra",
    slug: "renda-extra",
    name: "Kit para Revenda",
    audience: "Comprar em quantidade e revender",
    description: null,
    unit_price_cents: 3790,
    min_quantity: 10,
    max_quantity: null,
    is_resale: true,
    tiers: [
      { min_quantity: 10, unit_price_cents: 3790, label: "10 a 24 unidades" },
      { min_quantity: 25, unit_price_cents: 2790, label: "25 a 99 unidades" },
      { min_quantity: 100, unit_price_cents: 1990, label: "100 unidades ou mais" },
    ],
    packages: [],
  };
  const publicPlanName = "Kit para Revenda";
  // Mostra todo produto não oculto (ativo ou em_breve); a etapa "estilo" já desabilita quem não é ativo.
  const catalogProducts = data.products.filter((item) => item.status !== "oculto");
  // O checkout não pode ficar sem opções quando o catálogo ainda não foi publicado.
  const products = catalogProducts.length > 0 ? catalogProducts : FALLBACK_PRODUCTS;

  // Revenda precisa de conta (o mesmo e-mail vai ativar os códigos depois em
  // /ativar). Loja própria segue como convidado — o time configura pelo painel.
  const [session, setSession] = useState<Session | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  useEffect(() => {
    if (!isResale) {
      setSessionReady(true);
      return;
    }
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setSessionReady(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, [isResale]);

  const [stepIndex, setStepIndex] = useState(0);
  // null = ainda não sabemos (mostra o tutorial por padrão, mais seguro que pular à toa).
  const [isReturningCustomer, setIsReturningCustomer] = useState<boolean | null>(null);
  const runCheckReturning = useServerFn(checkReturningCustomer);
  const [product, setProduct] = useState<CatalogProduct | null>(null);
  const [color, setColor] = useState<ColorVariant | null>(null);

  // Acrílico puro pula negócio/Google (não tem link pra gravar) e ganha a etapa
  // de cor no lugar.
  const isBlank = product?.is_blank ?? false;
  // Insumo de revenda (tag NFC): sem negócio, sem cor, sem QR; quantidade só em múltiplos do kit.
  const isSupply = (product as { is_supply?: boolean } | null)?.is_supply ?? false;
  const quantityStep = Math.max(1, (product as { quantity_step?: number } | null)?.quantity_step ?? 1);
  const [cart, setCart] = useState<CartLine[]>([]);
  const cartFromStore = useRef(false);
  // Tutorial de QR/NFC só nas placas com arte do Google (10x10/10x15, has_qr). Acrílico liso
  // e cartão só NFC não têm QR pra configurar. Quem já comprou (pago) antes também pula.
  // Pedido vindo do carrinho: vale se qualquer item tiver QR.
  const cartHasQr = cart.some((l) => products.find((x) => x.slug === l.productSlug)?.has_qr);
  const skipVideos = isReturningCustomer === true || !(product?.has_qr || cartHasQr);
  // Quantidade vinda da página do produto: não pergunta de novo (nos produtos com opções de QR/chip a etapa fica, só com as opções).
  const [qtyLocked, setQtyLocked] = useState(false);
  // Veio do carrinho da loja: a revisão dos itens já aconteceu em /carrinho, então não há passo de carrinho aqui.
  const [fromCart, setFromCart] = useState(false);
  const stepsFull = isSupply
    ? (["estilo", "conta", "quantidade", "dados", "revisao"] as const)
    : isBlank
    ? isResale
      ? (["estilo", "cor", "conta", "quantidade", "dados", "revisao"] as const)
      : (["estilo", "cor", "quantidade", "dados", "revisao"] as const)
    : isResale
      ? (skipVideos
          ? (["estilo", "conta", "quantidade", "carrinho", "dados", "revisao"] as const)
          : (["estilo", "conta", "quantidade", "carrinho", "dados", "videos", "revisao"] as const))
      : skipVideos
        ? (["estilo", "negocio", "confirmar", "quantidade", "carrinho", "dados", "revisao"] as const)
        : (["estilo", "negocio", "confirmar", "quantidade", "carrinho", "dados", "videos", "revisao"] as const);
  const steps = (qtyLocked || fromCart ? (stepsFull as readonly string[]).filter((x) => !(qtyLocked && x === "quantidade") && !(fromCart && x === "carrinho")) : stepsFull) as unknown as typeof stepsFull;
  const step = steps[stepIndex];

  const [term, setTerm] = useState("");
  const [results, setResults] = useState<BusinessResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [manualLink, setManualLink] = useState("");
  const [business, setBusiness] = useState<BusinessResult | null>(null);
  const [quantity, setQuantity] = useState(isResale ? 5 : 1);
  const [customer, setCustomer] = useState<Customer>({
    firstName: "",
    lastName: "",
    document: "",
    phone: "",
    email: "",
  });
  const [emailConfirm, setEmailConfirm] = useState("");
  // Revenda logada usa o e-mail da conta (não digitado): não precisa repetir.
  const emailLocked = isResale && !!session?.user.email;
  const emailsMatch = emailLocked || emailConfirm.trim().toLowerCase() === customer.email.trim().toLowerCase();
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [marussoConsent, setMarussoConsent] = useState(false);

  // Assim que e-mail + CPF ficam válidos, confere se a pessoa já comprou (pago) antes --
  // se já comprou, o tutorial de QR/NFC não precisa aparecer de novo.
  useEffect(() => {
    const email = customer.email.trim();
    const docDigits = customer.document.replace(/\D/g, "");
    if (!/.+@.+\..+/.test(email) || docDigits.length < 11) return;
    let cancelled = false;
    void runCheckReturning({ data: { email, document: customer.document } }).then((res) => {
      if (!cancelled) setIsReturningCustomer(res.returning);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer.email, customer.document]);
  const [address, setAddress] = useState<Address>({
    zip: "",
    street: "",
    number: "",
    complement: "",
    district: "",
    city: "",
    state: "",
  });
  const [saving, setSaving] = useState(false);
  const [orderNumber, setOrderNumber] = useState<number | null>(null);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [lookingUpZip, setLookingUpZip] = useState(false);

  // Trocar de caminho (meu negócio <-> em quantidade) reinicia o passo a passo:
  // os dois fluxos têm etapas diferentes e não devem compartilhar progresso.
  useEffect(() => {
    setStepIndex(0);
    setProduct(null);
    setTerm("");
    setResults([]);
    setManualLink("");
    setBusiness(null);
    setQuantity(KIT_QUANTITY);
  }, [kit]);

  // E-mail do pedido = e-mail da conta em revenda, senão /ativar não acha o lote depois.
  // Precisa ficar junto dos outros hooks, antes de qualquer early return -- senão a
  // contagem de hooks muda entre renders e o React quebra (erro #310).
  useEffect(() => {
    if (isResale && session?.user.email && customer.email !== session.user.email) {
      setCustomer((prev) => ({ ...prev, email: session.user.email! }));
    }
  }, [isResale, session]);

  const unitPrice = useMemo(() => {
    if (!plan) return 0;
    return resolveUnitPrice(plan, product, quantity, isResale, color);
  }, [plan, product, quantity, isResale, color]);
  const maxQuantity = plan?.max_quantity ?? 500;

  // Chip NFC avulso: add-on só pro acrílico liso, R$/un vem do produto (nunca hardcoded aqui).
  const [nfcAddonQty, setNfcAddonQty] = useState(0);
  const nfcAddonUnitCents = product?.nfc_addon_price_cents ?? 0;
  const nfcAddonTotal = nfcAddonQty * nfcAddonUnitCents;
  // Código de QR de cada unidade: escolha do cliente (grátis). Só no acrílico liso.
  const [wantsQr, setWantsQr] = useState(false);
  const qrCodeQty = isBlank && wantsQr ? quantity : 0;
  // Atalho do kit: na primeira vez que o produto do kit é escolhido, já vem com QR = Sim e o chip em todas as unidades.
  const kitPreset = useRef<string | null>(null);
  // Opções (chip e QR) vindas da página do produto, aplicadas quando o produto é escolhido.
  const incomingOpts = useRef<{ chip: boolean; qr: boolean; qty: number } | null>(null);
  useEffect(() => {
    const incoming = incomingOpts.current;
    if (incoming && product) {
      setNfcAddonQty(incoming.chip ? incoming.qty : 0);
      setWantsQr(incoming.qr);
      incomingOpts.current = null;
      return;
    }
    const preset = kitPreset.current !== null && product?.slug === kitPreset.current;
    setNfcAddonQty(preset ? KIT_QUANTITY : 0);
    setWantsQr(preset);
    if (preset) kitPreset.current = null;
  }, [product]);

  const total = unitPrice * quantity + nfcAddonTotal;

  // Carrinho: mais de um produto no mesmo pedido (só dentro do mesmo caminho --
  // lojista com lojista, revenda com revenda; cada tipo tem lógica de preço/lote própria).
  const cartTotal = cart.reduce((s, l) => s + l.totalCents, 0);

  function buildCartItem(): CartLine | null {
    if (!product) return null;
    return {
      productSlug: product.slug,
      productName: color ? `${product.name} — ${color.name}` : product.name,
      planSlug: plan.slug,
      colorSlug: color?.slug ?? null,
      quantity,
      unitPriceCents: unitPrice,
      totalCents: total,
      nfcAddonQty,
      qrCodeQty,
    };
  }

  function addCurrentToCart() {
    const item = buildCartItem();
    if (!item) return;
    setCart((prev) => [...prev, item]);
    setProduct(null);
    setColor(null);
    setQuantity(isResale ? 10 : 1);
    setNfcAddonQty(0);
    // qtyLocked NÃO é liberado aqui: mudar a lista de passos no meio do clique em "Ir para pagamento" fazia o avanço cair no mesmo passo.
  }

  function removeFromCart(index: number) {
    setCart((prev) => prev.filter((_, i) => i !== index));
    // Linhas vindas do carrinho da loja: mantém os dois iguais.
    if (cartFromStore.current) removeFromCartAt(index);
  }

  // Produtos sem passo de carrinho (acrílico sem arte) continuam com 1 item só --
  // trata a seleção atual como "carrinho de 1" pra revisão/pagamento usarem sempre
  // a mesma lógica, sem duplicar código de exibição/total.
  const effectiveLines: CartLine[] =
    cart.length > 0
      ? cart
      : product
        ? [
            {
              productSlug: product.slug,
              productName: color ? `${product.name} — ${color.name}` : product.name,
              planSlug: plan.slug,
              colorSlug: color?.slug ?? null,
              quantity,
              unitPriceCents: unitPrice,
              totalCents: total,
              nfcAddonQty,
              qrCodeQty,
            },
          ]
        : [];
  const grossTotal = effectiveLines.reduce((s, l) => s + l.totalCents, 0);
  // Prévia só pra tela -- o servidor recalcula o desconto do cupom a partir do banco.
  const couponDiscount = coupon ? Math.round((grossTotal * coupon.discountPct) / 100) : 0;
  const effectiveTotal = grossTotal - couponDiscount;
  const effectiveQuantity = effectiveLines.reduce((s, l) => s + l.quantity, 0);
  // Desconto do Pix só nos produtos com arte: parte do pedido que é elegível (0..1).
  const pixEligibleGross = effectiveLines
    .filter((l) => pixEligible(products.find((p) => p.slug === l.productSlug)))
    .reduce((s, l) => s + l.unitPriceCents * l.quantity, 0);
  const pixShare = grossTotal > 0 ? Math.min(1, pixEligibleGross / grossTotal) : 0;
  const pixOffCents = pixPromoLive && gateway === "pagarme" ? pixDiscountCents(effectiveTotal, pixShare) : 0;
  // Acrílico é kit fechado: mínimo vem do produto, não do plano.
  const minQuantity = Math.max(plan?.min_quantity ?? 1, product?.min_quantity ?? 1);

  // Trocar de produto zera a cor e reajusta a quantidade pro mínimo do kit.
  useEffect(() => {
    setColor(product?.color_variants?.[0] ?? null);
    setQuantity((q) => {
      const min = product?.min_quantity ?? 1;
      const step = Math.max(1, (product as { quantity_step?: number } | null)?.quantity_step ?? 1);
      return Math.max(min, Math.ceil(q / step) * step);
    });
  }, [product]);

  // Abre o produto do kit, pula a escolha de modelo (a cor é a próxima etapa) e registra a visita com origem "personalizar".
  const trackVisit = useServerFn(trackClientEvent);
  // A escolha do produto é só na página do produto: quem chega aqui sem produto volta para a lista.
  useEffect(() => {
    if (produto || kit || cartFromStore.current) return;
    const items = getCartItems();
    if (items.length === 0) {
      void navigate({ to: "/produtos", replace: true });
      return;
    }
    // Chegou do carrinho da loja: monta as linhas e começa direto na conta (modelo, cor, quantidade e opções já foram escolhidos).
    const lines: CartLine[] = [];
    for (const it of items) {
      const prod = products.find((x) => x.slug === it.slug && x.status === "ativo");
      if (!prod) continue;
      const variant = prod.color_variants?.find((c) => c.slug === it.color) ?? null;
      const unit = resolveUnitPrice(plan, prod, it.qty, true, variant);
      const chipQty = it.chip && prod.is_blank ? it.qty : 0;
      lines.push({
        productSlug: prod.slug,
        productName: variant ? `${prod.name} — ${variant.name}` : prod.name,
        planSlug: plan.slug,
        colorSlug: variant?.slug ?? null,
        quantity: it.qty,
        unitPriceCents: unit,
        totalCents: unit * it.qty + chipQty * (prod.nfc_addon_price_cents ?? 0),
        nfcAddonQty: chipQty,
        qrCodeQty: it.qr && prod.is_blank ? it.qty : 0,
      });
    }
    if (lines.length === 0) {
      void navigate({ to: "/carrinho", replace: true });
      return;
    }
    cartFromStore.current = true;
    setFromCart(true);
    setCart(lines);
    setQtyLocked(true);
    setStepIndex(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [produto, kit, navigate]);
  const kitApplied = useRef(false);
  useEffect(() => {
    if (!kit || kitApplied.current) return;
    const item = products.find((p) => p.slug === KIT_SLUGS[kit] && p.status === "ativo");
    if (!item) return;
    kitApplied.current = true;
    kitPreset.current = item.slug;
    setProduct(item);
    setQuantity(KIT_QUANTITY);
    setStepIndex(1);
    void trackVisit({ data: { type: "produto_visto", slug: item.slug, origin: "personalizar" } }).catch(() => {});
  }, [kit, products, trackVisit]);

  // Roda só quando ?produto muda (sem ref de "já apliquei": o StrictMode do dev reexecuta os efeitos e o reset acima apagaria a escolha).
  useEffect(() => {
    if (!produto || kit) return;
    const item = products.find((p) => p.slug === produto && p.status === "ativo");
    if (!item) return;
    const step = Math.max(1, (item as { quantity_step?: number }).quantity_step ?? 1);
    const wanted = qtd ? Math.ceil(qtd / step) * step : 0;
    const finalQty = Math.max(KIT_QUANTITY, item.min_quantity ?? 0, wanted);
    if (item.is_blank) incomingOpts.current = { chip: chip === 1, qr: qr === 1, qty: finalQty };
    setProduct(item);
    setQuantity(finalQty);
    setQtyLocked(Boolean(qtd));
    setStepIndex(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [produto, kit, qtd, chip, qr]);

  const go = (delta: number) => {
    if (isTransitioning) return;
    const nextIndex = Math.min(steps.length - 1, Math.max(0, stepIndex + delta));
    if (nextIndex === stepIndex) return;
    // O modelo se escolhe só na página do produto: voltar do primeiro passo leva para lá, não para uma lista de modelos.
    if (delta < 0 && steps[nextIndex] === "estilo") {
      void navigate(product ? { to: "/produtos/$slug", params: { slug: product.slug } } : { to: "/carrinho" });
      return;
    }
    setIsTransitioning(true);
    window.setTimeout(() => {
      setStepIndex(nextIndex);
      setIsTransitioning(false);
    }, 360);
  };

  async function handleSearch() {
    if (term.trim().length < 3) {
      toast.error("Digite pelo menos 3 letras do nome do negócio.");
      return;
    }
    setSearching(true);
    try {
      const res = await runSearch({ data: { query: term.trim() } });
      if (!res.ok) {
        toast.error(res.error);
        setResults([]);
        return;
      }
      setResults(res.results);
      if (res.results.length === 0) toast.info("Nenhum negócio encontrado com esse nome.");
    } catch {
      toast.error("Não conseguimos buscar agora. Tente novamente.");
    } finally {
      setSearching(false);
    }
  }

  async function lookupZip(zip: string) {
    const digits = zip.replace(/\D/g, "");
    if (digits.length !== 8) return;
    setLookingUpZip(true);
    try {
      const res = await fetch(`https://viacep.com.br/ws/${digits}/json/`);
      const json = (await res.json()) as {
        erro?: boolean;
        logradouro?: string;
        bairro?: string;
        localidade?: string;
        uf?: string;
      };
      if (json.erro) return;
      setAddress((prev) => ({
        ...prev,
        street: json.logradouro ?? prev.street,
        district: json.bairro ?? prev.district,
        city: json.localidade ?? prev.city,
        state: json.uf ?? prev.state,
      }));
    } catch {
      /* preenchimento manual continua disponível */
    } finally {
      setLookingUpZip(false);
    }
  }

  // Sábado, domingo ou feriado (Brasília): avisa antes de fechar o pedido que a produção é no próximo dia útil.
  const [productionNotice, setProductionNotice] = useState<{ nextBusinessDay: string } | null>(null);
  function askToFinish() {
    const notice = nonBusinessDayNotice();
    if (notice) setProductionNotice(notice);
    else void finish();
  }

  async function finish() {
    if (!plan || effectiveLines.length === 0) return;
    setSaving(true);
    try {
      const res = await submitCart({
        data: {
          business: business
            ? { name: business.name, placeId: business.placeId, address: business.address }
            : manualLink
              ? { name: term || "Meu negócio", link: manualLink }
              : null,
          planSlug: plan.slug,
          items: effectiveLines.map((l) => ({
            productSlug: l.productSlug,
            colorSlug: l.colorSlug,
            quantity: l.quantity,
            nfcAddonQty: l.nfcAddonQty || undefined,
            qrCodeQty: l.qrCodeQty || undefined,
          })),
          customer,
          marketingConsent,
          marussoConsent,
          couponCode: coupon?.code ?? null,
          address: { ...address, complement: address.complement || null },
        },
      });
      setOrderNumber(res.orderNumber);
      clearStoredCart();
      // Cupom vale só pra compra que veio do clique: recompra precisa do link/cupom de novo.
      if (res.couponCode) clearReferral();
      // Try to create a checkout preference (only works if provider configured)
      try {
        const pref =
          gateway === "pagarme"
            ? await createPagarme({ data: { orderId: res.orderId, pixDiscount: pixPromoLive } })
            : gateway === "pagarmecard"
              ? await createPagarmeCard({ data: { orderId: res.orderId } })
              : gateway === "infinitepay"
              ? await createInfinitePay({ data: { orderId: res.orderId } })
              : await createPref({
                  data: { orderId: res.orderId, pixDiscount: pixPromoLive && gateway === "mercadopago" },
                });
        if (pref?.url) {
          // Redirect the buyer to the hosted checkout
          window.location.href = pref.url;
          return;
        }
        if ((pref as { error?: string } | undefined)?.error === "pix_only") {
          toast.error("Esse pedido tem o desconto do Pix. Pague pelo Pix ou chame a gente no WhatsApp para refazer o pedido no cartão.");
          return;
        }
        if ((pref as { error?: string } | undefined)?.error === "too_many_attempts") {
          toast.error(
            "Muitas tentativas seguidas. Aguarde alguns minutos ou tente outro meio de pagamento, ou chame a gente no WhatsApp.",
          );
          return;
        }
        // Pedido foi criado, mas não tem link de pagamento (provedor não configurado
        // ou erro). Sem isso o comprador fica preso achando que já pagou.
        console.error("create preference sem url", pref);
        toast.error(
          "Pedido registrado, mas não conseguimos abrir o pagamento agora. Chama no WhatsApp (botão verde na tela) que a gente resolve.",
        );
      } catch (e) {
        console.error("create preference failed", e);
        toast.error(
          "Pedido registrado, mas não conseguimos abrir o pagamento agora. Chama no WhatsApp (botão verde na tela) que a gente resolve.",
        );
      }
    } catch (error) {
      console.error(error);
      const message = error instanceof Error ? error.message : "";
      toast.error(
        message && !/supabase|postgres|database|fetch|server/i.test(message)
          ? message
          : "Não conseguimos registrar o pedido agora. Confira os dados e tente novamente.",
      );
    } finally {
      setSaving(false);
    }
  }

  if (!plan) {
    return (
      <div className="flex min-h-screen items-center justify-center px-5">
        <p className="text-muted-foreground">Catálogo indisponível agora.</p>
      </div>
    );
  }

  if (orderNumber) {
    return (
      <div className="relative min-h-screen overflow-hidden bg-background noise-bg">
        <div
          aria-hidden
          className="pointer-events-none absolute -top-20 left-1/2 size-[600px] -translate-x-1/2 rounded-full bg-primary/20 blur-3xl"
        />
        <div className="relative flex min-h-screen items-center justify-center px-5 py-16">
          <div className="w-full max-w-lg animate-pop">
            <div className="relative overflow-hidden rounded-[2rem] border border-border bg-card p-8 sm:p-10 text-center card-soft">
              <div
                aria-hidden
                className="pointer-events-none absolute -top-10 right-0 size-40 rounded-full bg-primary/20 blur-2xl"
              />

              <div className="relative mx-auto mb-5 inline-flex size-20 items-center justify-center rounded-3xl bg-primary/15 text-primary-foreground">
                <div className="absolute inline-flex size-20 animate-ping-slow rounded-3xl bg-primary opacity-40" />
                <svg
                  width="36"
                  height="36"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </div>

              <h1 className="relative text-3xl font-bold leading-tight sm:text-4xl">
                Pedido <span className="highlight-yellow">registrado</span>!
              </h1>
              <p className="relative mx-auto mt-4 max-w-sm text-base leading-relaxed text-muted-foreground sm:text-lg">
                Número{" "}
                <strong className="rounded-xl bg-foreground/5 px-2.5 py-1 font-display text-2xl font-black text-foreground">
                  #{orderNumber}
                </strong>
              </p>
              <p className="relative mx-auto mt-4 max-w-md text-sm leading-relaxed text-muted-foreground sm:text-base">
                Não conseguimos abrir o pagamento agora. Vamos te chamar no WhatsApp para concluir
                e enviar o código de rastreio.
              </p>

              <div className="relative mt-8 grid gap-3">
                <Button
                  asChild
                  size="lg"
                  className="btn-press group animate-rise delay-2 rounded-2xl px-6 py-3"
                >
                  <Link to="/">← Voltar ao início</Link>
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const canAdvance = (() => {
    switch (step) {
      case "estilo":
        return !!product;
      case "conta":
        return !!session;
      case "cor":
        return !!color;
      case "negocio":
        return !!business || manualLink.trim().length > 10;
      case "confirmar":
        return !!business || manualLink.trim().length > 10;
      case "quantidade":
        return quantity >= minQuantity && quantity <= maxQuantity && quantity % quantityStep === 0;
      case "dados":
        return (
          customer.firstName.length >= 2 &&
          customer.lastName.length >= 1 &&
          customer.document.replace(/\D/g, "").length >= 11 &&
          customer.phone.replace(/\D/g, "").length >= 10 &&
          /.+@.+\..+/.test(customer.email) &&
          emailsMatch &&
          address.zip.replace(/\D/g, "").length === 8 &&
          address.street.length >= 3 &&
          address.number.length >= 1 &&
          address.district.length >= 2 &&
          address.city.length >= 2 &&
          address.state.length >= 2
        );
      case "carrinho":
        return cart.length > 0 || !!product;
      default:
        return true;
    }
  })();

  const stepLabels: Record<string, string> = {
    estilo: "Modelo",
    cor: "Cor",
    conta: "Conta",
    negocio: "Negócio",
    confirmar: "Confirmar",
    quantidade: "Qtd.",
    carrinho: "Carrinho",
    dados: "Dados e entrega",
    entrega: "Entrega",
    videos: "Tutorial",
    revisao: "Finalizar",
  };

  return (
    <div className="v2">
    <div className="lp cmp">
      <div className="lp-bg" aria-hidden="true"><i className="b1" /><i className="b2" /><i className="b3" /></div>

      <AlertDialog open={productionNotice !== null} onOpenChange={(o) => !o && setProductionNotice(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>⚠️ Seu pedido será produzido no próximo dia útil</AlertDialogTitle>
            <AlertDialogDescription>
              Hoje não é dia útil (sábado, domingo ou feriado) e não produzimos nem enviamos. Compras feitas agora serão
              produzidas na <strong>{productionNotice?.nextBusinessDay}</strong>, e o código de rastreio só chega depois do
              despacho, em dia útil.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setProductionNotice(null);
                void finish();
              }}
            >
              Entendi, quero finalizar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <SiteHeader />
      <div className="cmp-wrap cmp-top">
        <button
            type="button"
            onClick={() => navigate({ to: product ? "/produtos" : "/carrinho" })}
            className="btn"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="m15 18-6-6 6-6" />
            </svg>
            {product ? "Trocar opção" : "Voltar ao carrinho"}
          </button>
      </div>

      <div className="cmp-wrap cmp-body">
        <div className="cmp-head">
          <span className="lp-label">Revenda / lote · {publicPlanName}</span>
          <div className="cmp-steps" role="list" aria-label={`Etapa ${Math.max(stepIndex, 1)} de ${steps.length - 1}`}>
            {steps.map((st, idx) =>
              st === "estilo" && stepIndex > 0 ? null : (
                <span key={st} role="listitem" aria-current={idx === stepIndex ? "step" : undefined} className={`cmp-step ${idx === stepIndex ? "on" : idx < stepIndex ? "done" : ""}`}>
                  <i>{idx < stepIndex ? "✓" : stepIndex > 0 ? idx : idx + 1}</i>
                  <b>{stepLabels[st] ?? st}</b>
                </span>
              ),
            )}
          </div>
        </div>

        <div
          key={step}
          className="card cmp-card"
        >
          {step === "estilo" && (
            <div>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="text-2xl leading-tight sm:text-3xl">
                    Qual <span className="highlight-yellow">modelo</span> você quer?
                  </h1>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
                    Escolha o formato. Dá para trocar depois antes de finalizar.
                  </p>
                </div>
                <span className="shrink-0 rounded-2xl bg-primary/15 px-3 py-2 text-primary-foreground">
                  <svg
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M4 7V4h16v3" />
                    <path d="M9 20h6" />
                    <path d="M12 4v16" />
                  </svg>
                </span>
              </div>

              <div className="mt-7 grid gap-5 sm:grid-cols-3 md:gap-6">
                {products.map((item, i) => {
                  const disabled = item.status !== "ativo";
                  const selected = product?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => !disabled && setProduct(item)}
                      className={`group relative overflow-hidden rounded-2xl border-2 text-left transition-all duration-300 card-soft card-soft-hover ${
                        selected
                          ? "border-primary ring-4 ring-primary/20 shadow-xl"
                          : "border-border hover:border-primary/50"
                      } ${disabled ? "cursor-not-allowed opacity-60" : ""}`}
                    >
                      {selected && (
                        <div className="absolute right-3 top-3 z-10 inline-flex size-7 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md animate-pop">
                          <svg
                            width="14"
                            height="14"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="3.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        </div>
                      )}

                      <div
                        className={`relative aspect-square overflow-hidden bg-surface transition-all ${!disabled ? "group-hover:scale-[1.02]" : ""}`}
                      >
                        <img
                          src={IMAGES[item.slug] ?? produtoCartao}
                          alt={item.name}
                          className="h-full w-full object-cover transition-transform duration-700 group-hover:scale-110"
                          loading="lazy"
                          draggable={false}
                        />
                        {disabled && (
                          <div className="absolute inset-0 flex items-center justify-center bg-foreground/55 backdrop-blur-[1.5px]">
                            <span className="badge-pill bg-primary text-primary-foreground shadow-lg shadow-primary/20">
                              Em breve
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="p-4 sm:p-5">
                        <p className="text-base font-bold sm:text-lg">{item.name}</p>
                        <p className="mt-1 text-xs text-muted-foreground sm:text-sm">
                          {item.format}
                        </p>
                        {item.slug === "plaquinha-10x10" && (
                          <p className="mt-1 text-[11px] text-muted-foreground">
                            Adesivo retroverso (espelhado, colado por trás do acrílico).
                          </p>
                        )}

                        <div className="mt-3 flex items-center gap-1.5">
                          {[
                            item.has_nfc && {
                              label: "NFC",
                              color: "bg-primary/20 text-primary-foreground",
                            },
                            item.has_qr && {
                              label: "QR",
                              color: "bg-foreground/10 text-foreground",
                            },
                          ]
                            .filter(Boolean)
                            .map((tag) => (
                              <span
                                key={tag!.label}
                                className={`rounded-lg px-2 py-0.5 text-[11px] font-black tracking-wide ${tag!.color}`}
                              >
                                {tag!.label}
                              </span>
                            ))}
                        </div>

                        {!disabled && (
                          <div className="mt-4 border-t border-border/70 pt-3">
                            <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                              Por unidade
                            </p>
                            <p className="mt-1 font-display text-xl font-black leading-tight sm:text-2xl">
                              {money(resolveUnitPrice(plan, item, quantity, isResale))}
                            </p>
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {step === "conta" && <ContaStep session={session} sessionReady={sessionReady} />}

          {step === "cor" && (
            <div>
              <h1 className="text-2xl leading-tight sm:text-3xl">
                Escolha a <span className="highlight-yellow">cor</span> do acrílico
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
                Chega sem impressão nenhuma — acrílico puro, pronto pra você aplicar a sua arte ou
                adesivo. Frete grátis já incluso no preço.
              </p>

              <div className="mt-7 grid gap-4 sm:grid-cols-3">
                {(product?.color_variants ?? []).map((variant) => {
                  const selected = color?.slug === variant.slug;
                  const img = COLOR_IMAGES[`${product?.slug}:${variant.slug}`];
                  return (
                    <button
                      key={variant.slug}
                      type="button"
                      onClick={() => setColor(variant)}
                      className={`overflow-hidden rounded-2xl border-2 text-left transition-all card-soft ${
                        selected
                          ? "border-primary ring-4 ring-primary/15 shadow-xl"
                          : "border-border bg-card hover:border-foreground/20"
                      }`}
                    >
                      {img && (
                        <img
                          src={img}
                          alt={variant.name}
                          className="aspect-square w-full bg-surface object-contain"
                          loading="lazy"
                        />
                      )}
                      <div className="p-4">
                        <p className="font-bold">{variant.name}</p>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {variant.delta_cents === 0
                            ? "Preço base"
                            : `+ ${money(variant.delta_cents)} por unidade`}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {step === "negocio" && (
            <div>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="text-2xl leading-tight sm:text-3xl">
                    Encontre o seu <span className="highlight-yellow">negócio</span>
                  </h1>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
                    Digite o nome igual aparece no Google Maps e escolha na lista. A gente já busca
                    o link de avaliação por você.
                  </p>
                </div>
                <span className="shrink-0 rounded-2xl bg-g-blue/10 px-3 py-2 text-g-blue">
                  <svg
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <circle cx="12" cy="10" r="3" />
                    <path d="M12 2a8 8 0 0 0-8 8c0 5.25 8 12 8 12s8-6.75 8-12a8 8 0 0 0-8-8z" />
                  </svg>
                </span>
              </div>

              <div className="mt-7 flex flex-col gap-2 sm:flex-row">
                <div className="relative flex-1">
                  <svg
                    aria-hidden
                    className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-muted-foreground"
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                  <Input
                    value={term}
                    onChange={(e) => setTerm(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleSearch();
                      }
                    }}
                    placeholder="Ex.: Padaria Estrela, Curitiba"
                    className="h-12 !pl-11 text-base input-soft rounded-2xl"
                  />
                </div>
                <Button
                  onClick={() => void handleSearch()}
                  disabled={searching}
                  className="btn-press btn-primary-shadow h-12 rounded-2xl px-6 text-base font-bold sm:min-w-[140px]"
                >
                  {searching ? (
                    <span className="inline-flex items-center gap-2">
                      <svg
                        className="size-4 animate-spin"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                      >
                        <path d="M21 12a9 9 0 1 1-6.219-8.56" />
                      </svg>
                      Buscando
                    </span>
                  ) : (
                    "Buscar 🔎"
                  )}
                </Button>
              </div>

              {results.length > 0 && (
                <p className="mt-6 text-sm font-bold text-foreground/80">
                  Encontramos {results.length} resultado{results.length > 1 ? "s" : ""} · toque no
                  correto
                </p>
              )}
              <div className="mt-3 space-y-3">
                {results.map((result, index) => (
                  <button
                    key={result.placeId}
                    type="button"
                    onClick={() => {
                      setBusiness(result);
                      go(1);
                    }}
                    style={{ animationDelay: `${index * 55}ms` }}
                    className="group w-full animate-rise-sm rounded-2xl border-2 border-border bg-background p-4 text-left transition-all duration-300 hover:-translate-y-0.5 hover:border-primary/60 hover:bg-primary/5 sm:p-5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-base font-bold text-foreground sm:text-lg">
                          {result.name}
                        </p>
                        <p className="mt-1 truncate text-sm text-muted-foreground">
                          {result.address}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-xl bg-foreground/5 p-2.5 text-foreground/60 transition-all group-hover:bg-primary group-hover:text-primary-foreground group-hover:scale-110">
                        <svg
                          width="18"
                          height="18"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M5 12h14" />
                          <path d="m12 5 7 7-7 7" />
                        </svg>
                      </span>
                    </div>
                    {result.rating !== null && (
                      <div className="mt-3 inline-flex items-center gap-2 rounded-xl bg-surface px-3 py-1.5">
                        <span className="inline-flex gap-0.5">
                          {[0, 1, 2, 3, 4].map((i) => (
                            <svg
                              key={i}
                              viewBox="0 0 24 24"
                              className="size-3.5 fill-primary"
                              aria-hidden
                            >
                              <path d="M12 2l3 6.5 7 .9-5 4.8 1.2 7-6.2-3.4L5.8 21 7 14.2 2 9.4l7-.9L12 2z" />
                            </svg>
                          ))}
                        </span>
                        <span className="text-xs font-bold text-foreground">
                          {result.rating.toFixed(1)}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          ({result.reviews ?? 0} avaliações)
                        </span>
                      </div>
                    )}
                  </button>
                ))}
              </div>

              <details className="group mt-8 rounded-2xl border border-border bg-surface/50 p-5 [&[open]]:bg-primary/5 [&[open]]:border-primary/40 text-sm">
                <summary className="flex cursor-pointer items-center justify-between gap-3 font-bold text-foreground sm:text-base">
                  <span className="inline-flex items-center gap-2">
                    <span className="inline-flex size-6 items-center justify-center rounded-lg bg-foreground/5 text-foreground">
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                      </svg>
                    </span>
                    Não encontrou? Colar link direto de avaliação
                  </span>
                  <svg
                    className="size-4 transition-transform group-open:rotate-180"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </summary>
                <p className="mt-3 text-xs text-muted-foreground sm:text-sm">
                  Abra o Google Maps → encontre sua empresa → botão "Avaliações" → "Escrever uma
                  avaliação" → copie a URL da barra de endereço e cole aqui.
                </p>
                <Input
                  value={manualLink}
                  onChange={(e) => setManualLink(e.target.value)}
                  placeholder="https://search.google.com/local/writereview?placeid=..."
                  className="mt-3 h-12 input-soft rounded-2xl text-sm"
                />
              </details>
            </div>
          )}

          {step === "confirmar" && (
            <div>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="text-2xl leading-tight sm:text-3xl">
                    É <span className="highlight-yellow">este</span> mesmo?
                  </h1>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
                    Confere aí se é o seu negócio que vai ser gravado no chip NFC.
                  </p>
                </div>
                <span className="shrink-0 rounded-2xl bg-g-green/12 px-3 py-2 text-g-green">
                  <svg
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                    <polyline points="22 4 12 14.01 9 11.01" />
                  </svg>
                </span>
              </div>

              <div className="mt-7 overflow-hidden rounded-[1.5rem] border border-foreground/10 bg-gradient-to-br from-primary/15 via-background to-primary/5 p-6 sm:p-7">
                <div className="flex items-start gap-4">
                  <div className="shrink-0 inline-flex size-14 items-center justify-center rounded-2xl bg-card shadow-sm">
                    <svg
                      width="28"
                      height="28"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="text-primary-foreground bg-primary rounded-xl size-11"
                    >
                      <path d="M20 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2z" />
                      <path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" />
                    </svg>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xl font-bold leading-tight text-foreground sm:text-2xl">
                      {business?.name ?? term ?? "Meu negócio"}
                    </p>
                    {business?.address && (
                      <p className="mt-1.5 truncate text-sm text-muted-foreground sm:text-base">
                        {business.address}
                      </p>
                    )}
                    {business?.rating != null && (
                      <div className="mt-3 inline-flex items-center gap-2">
                        <span className="inline-flex gap-0.5">
                          {[0, 1, 2, 3, 4].map((i) => (
                            <svg
                              key={i}
                              viewBox="0 0 24 24"
                              className="size-4.5 fill-primary"
                              aria-hidden
                            >
                              <path d="M12 2l3 6.5 7 .9-5 4.8 1.2 7-6.2-3.4L5.8 21 7 14.2 2 9.4l7-.9L12 2z" />
                            </svg>
                          ))}
                        </span>
                        <span className="text-sm font-black">{business.rating.toFixed(1)}</span>
                        <span className="text-sm text-muted-foreground">
                          · {business.reviews ?? 0} avaliações no Google
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="mt-6 flex items-start gap-3 rounded-2xl bg-card/70 p-4">
                  <span className="mt-0.5 shrink-0 inline-flex size-5 items-center justify-center rounded-full bg-primary/30 text-primary-foreground">
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  </span>
                  <p className="text-sm leading-relaxed text-muted-foreground sm:text-base">
                    {product?.has_qr
                      ? "Vamos gravar o link de avaliação no chip NFC e no QR dinâmico."
                      : "Vamos gravar o link de avaliação no chip NFC do cartão de bolso (sem QR)."}{" "}
                    Se precisar trocar depois, é só mandar mensagem.
                  </p>
                </div>
              </div>

              <Button
                variant="outline"
                onClick={() => go(-1)}
                className="btn-press mt-6 h-12 rounded-2xl border-2 px-5 font-bold hover:bg-card"
              >
                ← Trocar negócio
              </Button>
            </div>
          )}

          {step === "quantidade" && (
            <div>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="text-2xl leading-tight sm:text-3xl">
                    {qtyLocked ? <>Opções do <span className="highlight-yellow">seu kit</span></> : <>Quantas <span className="highlight-yellow">unidades</span>?</>}
                  </h1>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
                    {isResale
                      ? "Quanto mais unidades, menor o preço por placa. Escolha um pacote ou digite outro número."
                      : "Preço único por unidade. Dá pra levar quantas quiser."}
                  </p>
                  <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-g-green sm:text-sm">
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M3 12h2l2-7 10 14 2-7h2" />
                    </svg>
                    Frete grátis já incluso no preço, para todo o Brasil
                  </p>
                </div>
                <span className="shrink-0 rounded-2xl bg-g-green/12 px-3 py-2 text-g-green">
                  <svg
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" />
                    <path d="M3 6h18" />
                    <path d="M16 10a4 4 0 0 1-8 0" />
                  </svg>
                </span>
              </div>

              {qtyLocked ? (
                <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4">
                  <p className="text-sm">
                    <strong>{quantity} unidades</strong> · {money(unitPrice)} por unidade · total {money(unitPrice * quantity)}
                  </p>
                  <button type="button" onClick={() => setQtyLocked(false)} className="text-sm font-semibold underline">
                    Alterar quantidade
                  </button>
                </div>
              ) : (
                <>
              <div className="mt-7 grid gap-4 sm:grid-cols-2 md:gap-5">
                {(isSupply
                  ? (quantityStep > 1
                      ? [0, 1, 2, 3].map((k) => (product?.min_quantity ?? quantityStep) + k * quantityStep)
                      : [10, 20, 50, 100]
                    ).map((q, idx) => ({ id: `kit-${q}`, quantity: q, label: `${q} unidades`, badge: idx === 1 ? "Mais pedido" : null, note: null }))
                  : plan.packages
                ).map((pkg, i) => {
                  const price = resolveUnitPrice(plan, product, pkg.quantity, isResale);
                  const selected = quantity === pkg.quantity;
                  return (
                    <button
                      key={pkg.id}
                      type="button"
                      onClick={() => setQuantity(pkg.quantity)}
                      className={`group relative overflow-hidden rounded-2xl border-2 p-5 sm:p-6 text-left transition-all duration-300 card-soft card-soft-hover ${
                        selected
                          ? "border-primary ring-4 ring-primary/15 shadow-xl bg-primary/[0.04]"
                          : "border-border bg-background"
                      }`}
                    >
                      {selected && (
                        <div className="absolute right-3 top-3 inline-flex size-7 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md animate-pop">
                          <svg
                            width="14"
                            height="14"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="3.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-3 pr-10">
                        <p className="font-display text-2xl font-black leading-tight sm:text-3xl">
                          {pkg.label}
                        </p>
                        {pkg.badge && (
                          <span className="badge-pill bg-primary text-primary-foreground shadow-sm">
                            {pkg.badge}
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 text-sm text-muted-foreground">{pkg.note}</p>

                      <div className="mt-5 flex items-end justify-between gap-3 border-t border-border/70 pt-4">
                        <div>
                          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                            Total
                          </p>
                          <p className="mt-0.5 font-display text-2xl font-black leading-none sm:text-3xl">
                            {money(price * pkg.quantity)}
                          </p>
                        </div>
                        <p className="pb-1 text-xs font-semibold text-muted-foreground sm:text-sm">
                          {money(price)} por unidade
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="mt-7 max-w-xs">
                <Label htmlFor="qtd" className="text-sm font-bold">
                  Ou digite outra quantidade
                </Label>
                <div className="mt-2 flex items-stretch gap-2">
                  <button
                    type="button"
                    onClick={() => setQuantity((q) => Math.max(minQuantity, q - quantityStep))}
                    className="btn-press inline-flex w-12 items-center justify-center rounded-2xl border-2 border-border bg-card text-2xl font-black text-foreground hover:border-primary hover:bg-primary/10"
                    aria-label="Diminuir quantidade"
                  >
                    –
                  </button>
                  <Input
                    id="qtd"
                    type="number"
                    min={minQuantity}
                    max={maxQuantity}
                    step={quantityStep}
                    value={quantity}
                    onChange={(e) =>
                      setQuantity(
                        Math.min(
                          maxQuantity - (maxQuantity % quantityStep),
                          Math.max(minQuantity, Math.ceil((Number(e.target.value) || minQuantity) / quantityStep) * quantityStep),
                        ),
                      )
                    }
                    className="mt-0 h-12 text-center text-xl font-black input-soft rounded-2xl"
                  />
                  <button
                    type="button"
                    onClick={() => setQuantity((q) => Math.min(maxQuantity - (maxQuantity % quantityStep), q + quantityStep))}
                    className="btn-press inline-flex w-12 items-center justify-center rounded-2xl border-2 border-border bg-card text-2xl font-black text-foreground hover:border-primary hover:bg-primary/10"
                    aria-label="Aumentar quantidade"
                  >
                    +
                  </button>
                </div>
              </div>

                </>
              )}

              {isBlank && (
                <div className="mt-6 rounded-2xl border-2 border-border bg-background p-5 sm:p-6">
                  <p className="font-display text-lg font-black">Quer o QR Code de cada placa?</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Grátis. Cada unidade ganha um código de QR: depois você entra em <strong>gcardpro.com.br/ativar</strong>, baixa o QR, coloca na sua arte e escolhe o link que quiser. Se você só quer a placa (e o chip), marque Não.
                  </p>
                  <div className="mt-4 flex items-center gap-3">
                    {([false, true] as const).map((v) => (
                      <button
                        key={String(v)}
                        type="button"
                        onClick={() => setWantsQr(v)}
                        className={`btn-press rounded-xl border-2 px-4 py-2 text-sm font-bold ${
                          wantsQr === v ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground"
                        }`}
                      >
                        {v ? "Sim, quero o QR" : "Não, só a placa"}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {isBlank && nfcAddonUnitCents > 0 && (
                <div className="mt-6 rounded-2xl border-2 border-border bg-background p-5 sm:p-6">
                  <p className="font-display text-lg font-black">Quer chip NFC junto?</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Chip NFC avulso, {money(nfcAddonUnitCents)} por unidade. Enviamos solto, você cola na placa.
                  </p>
                  <div className="mt-4 flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setNfcAddonQty(0)}
                      className={`btn-press rounded-xl border-2 px-4 py-2 text-sm font-bold ${
                        nfcAddonQty === 0
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border text-muted-foreground"
                      }`}
                    >
                      Não
                    </button>
                    <button
                      type="button"
                      onClick={() => setNfcAddonQty((q) => (q === 0 ? quantity : q))}
                      className={`btn-press rounded-xl border-2 px-4 py-2 text-sm font-bold ${
                        nfcAddonQty > 0
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border text-muted-foreground"
                      }`}
                    >
                      Sim
                    </button>
                    {nfcAddonQty > 0 && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setNfcAddonQty((q) => Math.max(1, q - 1))}
                          className="btn-press inline-flex size-10 items-center justify-center rounded-xl border-2 border-border text-xl font-black"
                          aria-label="Diminuir chips"
                        >
                          −
                        </button>
                        <Input
                          type="number"
                          value={nfcAddonQty}
                          onChange={(v) =>
                            setNfcAddonQty(Math.max(1, Math.min(quantity, Number(v.target.value) || 1)))
                          }
                          className="h-10 w-20 text-center font-black input-soft rounded-xl"
                        />
                        <button
                          type="button"
                          onClick={() => setNfcAddonQty((q) => Math.min(quantity, q + 1))}
                          className="btn-press inline-flex size-10 items-center justify-center rounded-xl border-2 border-border text-xl font-black"
                          aria-label="Aumentar chips"
                        >
                          +
                        </button>
                        <span className="text-sm font-semibold text-muted-foreground">
                          = {money(nfcAddonTotal)}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="mt-8 relative overflow-hidden rounded-[1.5rem] border border-foreground/10 bg-gradient-to-br from-primary/20 via-primary/5 to-primary/10 p-6 sm:p-7">
                <div
                  aria-hidden
                  className="pointer-events-none absolute -top-12 -right-10 size-44 rounded-full bg-primary/30 blur-3xl"
                />
                <div className="relative flex flex-wrap items-end justify-between gap-4">
                  <div>
                    <p className="text-xs font-black uppercase tracking-wider text-muted-foreground">
                      Total do pedido
                    </p>
                    <div className="mt-1 flex items-baseline gap-2">
                      <span className="font-display text-xl font-black sm:text-2xl">
                        {quantity} unidade{quantity === 1 ? "" : "s"}
                      </span>
                      <span className="text-sm font-semibold text-muted-foreground">
                        × {money(unitPrice)}
                        {nfcAddonQty > 0 ? ` + ${nfcAddonQty} chip NFC` : ""} · frete grátis
                      </span>
                    </div>
                  </div>
                  <p className="font-display text-4xl font-black leading-none sm:text-5xl">
                    {money(total)}
                  </p>
                </div>
              </div>
            </div>
          )}

          {step === "dados" && (
            <div>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="text-2xl leading-tight sm:text-3xl">
                    Seus <span className="highlight-yellow">dados</span>
                  </h1>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
                    Usamos só pra emitir e entregar o seu pedido — nada de spam.
                  </p>
                </div>
                <span className="shrink-0 rounded-2xl bg-foreground/5 px-3 py-2 text-foreground">
                  <svg
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                    <circle cx="12" cy="7" r="4" />
                  </svg>
                </span>
              </div>

              <div className="mt-7 grid gap-4 sm:grid-cols-2">
                <Field
                  label="Nome"
                  value={customer.firstName}
                  onChange={(v) => setCustomer({ ...customer, firstName: v })}
                  placeholder="João"
                />
                <Field
                  label="Sobrenome"
                  value={customer.lastName}
                  onChange={(v) => setCustomer({ ...customer, lastName: v })}
                  placeholder="Silva"
                />
                <Field
                  label="CPF (só números)"
                  value={customer.document}
                  onChange={(v) => setCustomer({ ...customer, document: v })}
                  placeholder="000.000.000-00"
                />
                <Field
                  label="WhatsApp"
                  value={customer.phone}
                  onChange={(v) => setCustomer({ ...customer, phone: v })}
                  placeholder="(41) 90000-0000"
                />
                <div className="sm:col-span-2">
                  <Field
                    label="E-mail"
                    type="email"
                    value={customer.email}
                    onChange={(v) => setCustomer({ ...customer, email: v })}
                    placeholder="joao@email.com"
                  />
                  {(() => {
                    const fix = suggestEmailDomain(customer.email);
                    return fix ? (
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        Você quis dizer{" "}
                        <button type="button" className="font-semibold text-foreground underline" onClick={() => setCustomer({ ...customer, email: fix })}>
                          {fix}
                        </button>
                        ?
                      </p>
                    ) : null;
                  })()}
                </div>
                {!emailLocked && (
                  <div className="sm:col-span-2">
                    <Label className="text-sm font-bold text-foreground/90">Confirme o e-mail</Label>
                    <Input
                      type="email"
                      value={emailConfirm}
                      onChange={(e) => setEmailConfirm(e.target.value)}
                      onPaste={(e) => e.preventDefault()}
                      placeholder="Digite o e-mail de novo"
                      autoComplete="off"
                      className="mt-1.5 h-12 input-soft rounded-2xl text-base"
                    />
                    {emailConfirm !== "" && !emailsMatch && (
                      <p className="mt-1.5 text-xs text-destructive">Os e-mails não são iguais. É nele que chegam a confirmação e o rastreio.</p>
                    )}
                  </div>
                )}
              </div>
              <div className="mt-6 inline-flex items-start gap-3 rounded-2xl bg-surface/70 p-4">
                <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/25 text-primary-foreground">
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                </span>
                <p className="text-xs leading-relaxed text-muted-foreground sm:text-sm">
                  Dados protegidos pela LGPD. Nós nunca compartilhamos e nem enviamos mensagem sem
                  necessidade do pedido.
                </p>
              </div>
              <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-2xl border border-border bg-background p-4 text-sm">
                <input
                  type="checkbox"
                  checked={marketingConsent}
                  onChange={(event) => setMarketingConsent(event.target.checked)}
                  className="mt-1 size-4 accent-primary"
                />
                <span className="leading-relaxed text-muted-foreground">{CONSENT_TEXT}</span>
              </label>
              <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-2xl border border-border bg-background p-4 text-sm">
                <input
                  type="checkbox"
                  checked={marussoConsent}
                  onChange={(event) => setMarussoConsent(event.target.checked)}
                  className="mt-1 size-4 accent-primary"
                />
                <span className="leading-relaxed text-muted-foreground">{MARUSSO_CONSENT_TEXT}</span>
              </label>
            </div>
          )}

          {step === "dados" && (
            <div style={{ marginTop: 32, paddingTop: 28, borderTop: "1px solid var(--line)" }}>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="text-2xl leading-tight sm:text-3xl">
                    Onde vamos <span className="highlight-yellow">entregar</span>?
                  </h1>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
                    Preenche o CEP que a gente já busca rua, bairro e cidade.
                  </p>
                </div>
                <span className="shrink-0 rounded-2xl bg-g-green/12 px-3 py-2 text-g-green">
                  <svg
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d="M3 7h13v10H3z" />
                    <path d="M16 10h4l2 3v4h-6z" />
                    <circle cx="7" cy="19" r="2" />
                    <circle cx="18" cy="19" r="2" />
                  </svg>
                </span>
              </div>

              <div className="mt-7 grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="cep" className="text-sm font-bold">
                    <span className="inline-flex items-center gap-1.5">
                      CEP
                      <span className="rounded-md bg-primary/20 px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wide text-primary-foreground">
                        {lookingUpZip ? "Buscando" : "Auto"}
                      </span>
                    </span>
                  </Label>
                  <Input
                    id="cep"
                    value={address.zip}
                    onChange={(e) => {
                      setAddress({ ...address, zip: e.target.value });
                      void lookupZip(e.target.value);
                    }}
                    className="mt-1.5 h-12 input-soft rounded-2xl"
                    placeholder="00000-000"
                  />
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {lookingUpZip
                      ? "Localizando seu endereço..."
                      : "Rua, bairro e cidade são preenchidos automaticamente."}
                  </p>
                </div>
                <Field
                  label="Número"
                  value={address.number}
                  onChange={(v) => setAddress({ ...address, number: v })}
                  placeholder="123 ou s/n"
                />
                <div className="sm:col-span-2">
                  <Field
                    label="Rua / Avenida"
                    value={address.street}
                    onChange={(v) => setAddress({ ...address, street: v })}
                    placeholder="Rua das Flores"
                  />
                </div>
                <Field
                  label="Bairro"
                  value={address.district}
                  onChange={(v) => setAddress({ ...address, district: v })}
                  placeholder="Centro"
                />
                <Field
                  label="Complemento"
                  value={address.complement}
                  onChange={(v) => setAddress({ ...address, complement: v })}
                  placeholder="Ap 402, casa de fundo, etc."
                />
                <Field
                  label="Cidade"
                  value={address.city}
                  onChange={(v) => setAddress({ ...address, city: v })}
                  placeholder="Curitiba"
                />
                <Field
                  label="Estado (UF)"
                  value={address.state}
                  onChange={(v) => setAddress({ ...address, state: v })}
                  placeholder="PR"
                />
              </div>
              <div className="mt-6 inline-flex items-start gap-3 rounded-2xl bg-primary/10 p-4">
                <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/40 text-primary-foreground">
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d="M12 22s-8-4.5-8-11.8A8 8 0 0 1 12 2a8 8 0 0 1 8 8.2c0 7.3-8 11.8-8 11.8z" />
                    <circle cx="12" cy="10" r="3" />
                  </svg>
                </span>
                <p className="text-xs leading-relaxed font-semibold text-foreground sm:text-sm">
                  Frete grátis para todo o Brasil. Produção + envio é de 5 a 10 dias úteis.
                </p>
              </div>
              <ProductionNotice className="mt-3" />
            </div>
          )}

          {step === "carrinho" && (
            <div>
              <h1 className="text-2xl leading-tight sm:text-3xl">
                Quer levar <span className="highlight-yellow">mais de um produto</span>?
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
                Dá pra juntar cartão e placa no mesmo pedido, com o mesmo frete grátis.
              </p>

              {cart.length > 0 && (
                <dl className="mt-6 space-y-2">
                  {cart.map((line, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4"
                    >
                      <div>
                        <p className="text-sm font-bold">{line.productName}</p>
                        <p className="text-xs text-muted-foreground">
                          {line.quantity} un. × {money(line.unitPriceCents)}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-display text-lg">{money(line.totalCents)}</span>
                        <button
                          type="button"
                          onClick={() => removeFromCart(i)}
                          className="text-xs font-semibold text-red-700 hover:underline"
                        >
                          remover
                        </button>
                      </div>
                    </div>
                  ))}
                </dl>
              )}

              {product && (
                <div className="mt-4 rounded-2xl border-2 border-primary/30 bg-primary/5 p-4">
                  <p className="text-xs font-black uppercase tracking-wider text-primary-foreground">
                    Adicionado agora
                  </p>
                  <div className="mt-1 flex items-center justify-between gap-3">
                    <p className="text-sm font-bold">
                      {color ? `${product.name} — ${color.name}` : product.name}
                      <span className="ml-2 font-normal text-muted-foreground">
                        {quantity} un. × {money(unitPrice)}
                      </span>
                    </p>
                    <span className="font-display text-lg">{money(total)}</span>
                  </div>
                </div>
              )}

              <Button
                type="button"
                variant="outline"
                className="mt-5 h-12 w-full rounded-2xl font-bold"
                onClick={() => {
                  // O produto novo se escolhe na página dele. O que está em andamento vai para o carrinho da loja.
                  if (product) addToCart({ slug: product.slug, color: color?.slug ?? null, qty: quantity, chip: nfcAddonQty > 0, qr: wantsQr });
                  void navigate({ to: "/produtos" });
                }}
                disabled={!product}
              >
                + Continuar comprando
              </Button>

              {cart.length + (product ? 1 : 0) > 0 && (
                <p className="mt-4 text-right font-display text-xl">
                  Total: {money(cartTotal + (product ? total : 0))}
                </p>
              )}
            </div>
          )}

          {step === "videos" && (
            <VideoGate />
          )}

          {step === "revisao" && (
            <div>
              <p className="mb-4 rounded-2xl border border-border bg-muted/50 p-3 text-xs leading-relaxed text-muted-foreground">
                <strong className="text-foreground">Compra tranquila:</strong> frete grátis e 7 dias para desistir, com devolução pelos Correios sem custo para você.{" "}
                <a href="/trocas-e-devolucoes" target="_blank" rel="noopener noreferrer" className="font-semibold underline">Ver política de trocas</a>.
              </p>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="text-2xl leading-tight sm:text-3xl">
                    Dá uma <span className="highlight-yellow">checada</span> final
                  </h1>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
                    Tudo certo? Clica em finalizar que a gente te chama no WhatsApp pra concluir o
                    pagamento.
                  </p>
                </div>
                <span className="shrink-0 rounded-2xl bg-primary/15 px-3 py-2 text-primary-foreground">
                  <svg
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d="M9 11l3 3L22 4" />
                    <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                  </svg>
                </span>
              </div>

              <dl className="mt-7 overflow-hidden rounded-2xl border border-border divide-y divide-border bg-card">
                <Row label="Produto" value={publicPlanName} />
                {effectiveLines.map((line, i) => (
                  <Row
                    key={i}
                    label={effectiveLines.length > 1 ? `Item ${i + 1}` : "Modelo"}
                    value={`${line.productName} — ${line.quantity} un. × ${money(line.unitPriceCents)} = ${money(line.totalCents)}`}
                  />
                ))}
                <Row
                  label="Frete"
                  value={
                    <span className="inline-flex items-center gap-1 text-g-green font-black">
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      Grátis
                    </span>
                  }
                />
                {coupon && (
                  <Row
                    label="Cupom"
                    value={
                      <span className="inline-flex flex-wrap items-center gap-2">
                        <span className="font-bold text-g-green">
                          {coupon.code.toUpperCase()} · −{coupon.discountPct}% (−{money(couponDiscount)})
                        </span>
                        <button
                          type="button"
                          onClick={removeCoupon}
                          className="text-xs font-semibold text-muted-foreground underline underline-offset-2"
                        >
                          remover
                        </button>
                      </span>
                    }
                  />
                )}
                <Row
                  label="Cliente"
                  value={`${customer.firstName} ${customer.lastName} · ${customer.email}`}
                />
                <Row
                  label="Entrega"
                  value={`${address.street}, ${address.number} — ${address.district}, ${address.city}/${address.state}`}
                />
              </dl>

              <div className="mt-6 relative overflow-hidden rounded-[1.5rem] border border-foreground/10 bg-gradient-to-br from-primary via-primary/90 to-primary/80 p-6 sm:p-7 shadow-xl shadow-primary/20">
                <div
                  aria-hidden
                  className="pointer-events-none absolute -top-16 -right-16 size-56 rounded-full bg-white/20 blur-3xl"
                />
                <div className="relative flex flex-wrap items-end justify-between gap-4">
                  <div className="text-primary-foreground/90">
                    <p className="text-xs font-black uppercase tracking-[0.18em] text-primary-foreground/80">
                      Total a pagar
                    </p>
                    <p className="mt-2 text-sm font-semibold">{effectiveQuantity} un. · frete incluso</p>
                  </div>
                  <p className="font-display text-4xl font-black leading-none text-primary-foreground sm:text-6xl">
                    {money(effectiveTotal - pixOffCents)}
                  </p>
                </div>
              </div>

              {coupon ? (
                <p className="mt-3 rounded-2xl border border-g-green/40 bg-g-green/10 px-4 py-3 text-sm font-semibold">
                  🎟️ Cupom <strong>{coupon.code.toUpperCase()}</strong>
                  {coupon.partnerFirstName ? ` (indicação de ${coupon.partnerFirstName})` : ""} aplicado:{" "}
                  <strong>{coupon.discountPct}% OFF</strong>
                </p>
              ) : couponOpen ? (
                <div className="mt-3 flex gap-2">
                  <Input
                    value={couponInput}
                    onChange={(e) => setCouponInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void applyCouponInput();
                    }}
                    placeholder="Código do cupom"
                    autoCapitalize="characters"
                    className="h-11 uppercase"
                    maxLength={30}
                  />
                  <Button
                    type="button"
                    onClick={() => void applyCouponInput()}
                    disabled={checkingCoupon || !couponInput.trim()}
                    className="h-11 shrink-0 rounded-xl px-5 font-bold"
                  >
                    {checkingCoupon ? "…" : "Aplicar"}
                  </Button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setCouponOpen(true)}
                  className="mt-3 text-sm font-semibold text-muted-foreground underline underline-offset-2"
                >
                  Tem cupom de desconto?
                </button>
              )}

              <ProductionNotice className="mt-4" />

              <fieldset className="mt-4">
                <legend className="text-sm font-black">Como você quer pagar?</legend>
                <div className="mt-2 grid gap-3 sm:grid-cols-2">
                  {gateways.map(({ key: k, title: t, hint: d }) => (
                    <label
                      key={k}
                      className={`flex cursor-pointer items-start gap-3 rounded-2xl border-2 p-4 transition-colors ${
                        gateway === k ? "border-primary bg-primary/10" : "border-border bg-card hover:border-foreground/40"
                      }`}
                    >
                      <input
                        type="radio"
                        name="gateway"
                        checked={gateway === k}
                        onChange={() => setGateway(k)}
                        className="mt-1 size-4 shrink-0 accent-[var(--color-primary)]"
                      />
                      <span>
                        <span className="block text-sm font-black">{t}</span>
                        <span className="block text-xs text-muted-foreground">{d}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>

              {pixPromoLive && (
                <p
                  className={`mt-4 rounded-2xl border-2 p-4 text-sm font-semibold leading-snug ${
                    gateway === "pagarme" ? "border-g-green/40 bg-g-green/10" : "border-border bg-card"
                  }`}
                >
                  💸 <strong>{PIX_DISCOUNT_PCT}% de desconto pagando no Pix</strong> nas placas com arte, até {PIX_DISCOUNT_UNTIL_LABEL}.{" "}
                  <span className="block text-xs font-normal text-muted-foreground">
                    {pixShare === 0
                      ? "Acrílico sem arte e tag NFC não entram no desconto."
                      : gateway === "pagarme"
                        ? "Desconto já aplicado no total acima. Acrílico sem arte e tag NFC não entram."
                        : "Escolha Pix para ter o desconto. No cartão e na InfinitePay o preço é o cheio."}
                  </span>
                </p>
              )}
            </div>
          )}

          {/* Navegação do wizard */}
          <div className="mt-10 flex flex-col-reverse items-stretch justify-between gap-3 border-t border-border/70 pt-6 sm:flex-row sm:items-center">
            <Button
              variant="ghost"
              onClick={() => go(-1)}
              disabled={stepIndex === 0 || isTransitioning}
              className="btn-press h-12 rounded-2xl px-5 font-bold text-muted-foreground hover:bg-surface hover:text-foreground"
            >
              <svg
                className="size-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="m15 18-6-6 6-6" />
              </svg>
              Voltar
            </Button>

            <div className="text-center text-xs font-semibold text-muted-foreground sm:hidden">
              Passo {stepIndex + 1} de {steps.length}
            </div>

            {step === "revisao" ? (
              <Button
                size="lg"
                onClick={askToFinish}
                disabled={saving || isTransitioning}
                className="btn-press btn-primary-shadow shine-border h-14 rounded-2xl px-7 text-base font-black"
              >
                {saving ? (
                  <span className="inline-flex items-center gap-2">
                    <svg
                      className="size-4 animate-spin"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                    >
                      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
                    </svg>
                    Registrando seu pedido...
                  </span>
                ) : (
                  <>
                    Finalizar pedido
                    <svg
                      className="size-4"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden
                    >
                      <path d="M5 12h14" />
                      <path d="m12 5 7 7-7 7" />
                    </svg>
                  </>
                )}
              </Button>
            ) : (
              <Button
                size="lg"
                onClick={() => {
                  // Sair do carrinho pro pagamento: o item que tava sendo configurado
                  // entra na lista automaticamente, sem precisar clicar "Adicionar" antes.
                  if (step === "carrinho" && product) addCurrentToCart();
                  go(1);
                }}
                disabled={!canAdvance || isTransitioning}
                className="btn-press btn-primary-shadow shine-border h-14 rounded-2xl px-7 text-base font-black disabled:opacity-60 disabled:shadow-none"
              >
                {step === "carrinho" ? "Ir para pagamento" : "Continuar"}
                <svg
                  className="size-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M5 12h14" />
                  <path d="m12 5 7 7-7 7" />
                </svg>
              </Button>
            )}
          </div>

          <div className="mt-4 flex items-center gap-3 rounded-2xl border border-g-green/20 bg-g-green/5 px-4 py-3 text-sm">
            <span
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-xl bg-g-green/15 text-g-green"
              aria-hidden
            >
              <svg
                className="size-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="11" width="18" height="11" rx="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
            </span>
            <p className="leading-relaxed text-muted-foreground">
              Pagamento processado com segurança pela{" "}
              <strong className="text-foreground">Stone</strong> (Pix) ou pela{" "}
              <strong className="text-foreground">InfinitePay</strong> (Pix e cartão), à sua escolha. Seus dados de
              cartão não ficam armazenados na GCard-PRÓ.
            </p>
          </div>

          <SecurityBadges className="mt-3" />
        </div>
      </div>

      {isTransitioning && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/75 px-5 backdrop-blur-md">
          <div className="animate-pop rounded-[1.5rem] border border-border bg-card px-7 py-6 text-center shadow-2xl shadow-foreground/10">
            <div className="mx-auto flex size-11 items-center justify-center rounded-2xl bg-primary/15 text-primary-foreground">
              <svg
                className="size-5 animate-spin"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                aria-hidden
              >
                <path d="M21 12a9 9 0 1 1-6.219-8.56" />
              </svg>
            </div>
            <p className="mt-3 text-sm font-bold text-foreground">Preparando a próxima etapa</p>
            <p className="mt-1 text-xs text-muted-foreground">Só mais um instante</p>
          </div>
        </div>
      )}
      <SiteFooter />
    </div>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  placeholder?: string;
}) {
  return (
    <div className="group">
      <Label className="text-sm font-bold text-foreground/90 group-hover:text-foreground transition-colors">
        {label}
      </Label>
      <Input
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1.5 h-12 input-soft rounded-2xl text-base"
      />
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 px-5 py-4 text-sm first:rounded-t-2xl last:rounded-b-2xl">
      <dt className="font-semibold text-muted-foreground">{label}</dt>
      <dd className="max-w-[60%] break-words text-right font-bold text-foreground sm:max-w-md">
        {value}
      </dd>
    </div>
  );
}

/** Passo "conta" — só revenda. O mesmo e-mail/senha entra depois em /ativar. */
function ContaStep({ session, sessionReady }: { session: Session | null; sessionReady: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"login" | "signup">("signup");
  const [busy, setBusy] = useState(false);
  const [signupSent, setSignupSent] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { data, error } =
      mode === "login"
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({
            email,
            password,
            // Volta pra esta mesma tela depois de confirmar (senão o link cai na página inicial).
            options: { emailRedirectTo: `${window.location.origin}/comprar` },
          });
    setBusy(false);
    if (error) {
      if (mode === "login") {
        toast.error(/confirm/i.test(error.message) ? "Esse e-mail ainda não foi confirmado. Abra o link que enviamos." : "E-mail ou senha inválidos.");
      } else {
        toast.error(error.message);
      }
      return;
    }
    // signUp de e-mail que já existe não dá erro: devolve usuário sem identidades.
    if (mode === "signup" && data.user && (data.user.identities?.length ?? 0) === 0) {
      toast.error("Esse e-mail já tem conta. Clique em “Já tenho conta” e entre com a sua senha.");
      setMode("login");
      return;
    }
    // Sem sessão ainda = precisa confirmar o e-mail primeiro. Sem esse aviso o
    // usuário clica de novo achando que falhou, e cada clique reenvia o e-mail.
    if (mode === "signup" && !data.session) setSignupSent(true);
  }

  /** Confirmou o e-mail em outro navegador/app (ex.: Gmail)? Entra aqui com a mesma senha. */
  async function alreadyConfirmed() {
    setBusy(true);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) {
      toast.error(/confirm/i.test(error.message) ? "Ainda não foi confirmado. Abra o link do e-mail e tente de novo." : "Não consegui entrar. Confira o e-mail e a senha.");
      return;
    }
    setSignupSent(false);
  }

  if (!sessionReady) return <p className="text-sm text-muted-foreground">Carregando…</p>;

  if (session) {
    return (
      <div>
        <h1 className="text-2xl leading-tight sm:text-3xl">
          Conta <span className="highlight-yellow">confirmada</span>
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
          Logado como <strong className="text-foreground">{session.user.email}</strong>. Depois da
          compra, ative seus códigos em <code className="rounded bg-muted px-1">/ativar</code> com o
          mesmo e-mail e senha.
        </p>
        <Button variant="outline" size="sm" className="mt-4" onClick={() => supabase.auth.signOut()}>
          Trocar de conta
        </Button>
      </div>
    );
  }

  if (signupSent) {
    return (
      <div>
        <h1 className="text-2xl leading-tight sm:text-3xl">
          Confirme seu <span className="highlight-yellow">e-mail</span>
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
          Mandamos um link de confirmação pra <strong className="text-foreground">{email}</strong>.
          Abre o e-mail e clica no link. Se o link abriu em outro navegador ou no app do e-mail, volte
          aqui e clique em “Já confirmei, entrar”.
        </p>
        <Button className="mt-4 h-12 w-full max-w-sm rounded-2xl font-bold" disabled={busy} onClick={() => void alreadyConfirmed()}>
          {busy ? "Entrando…" : "Já confirmei, entrar"}
        </Button>
        <p className="mt-3 text-xs text-muted-foreground">
          Não chegou? Confere a caixa de spam antes de tentar de novo — pedir de novo reenvia o
          e-mail e pode demorar mais pra chegar.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-4"
          onClick={() => setSignupSent(false)}
        >
          Usar outro e-mail
        </Button>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-2xl leading-tight sm:text-3xl">
        Entre ou crie sua <span className="highlight-yellow">conta</span>
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
        Revenda precisa de conta — é com esse e-mail e senha que você ativa cada código depois, em{" "}
        <code className="rounded bg-muted px-1">/ativar</code>.
      </p>

      <form onSubmit={submit} className="mt-6 max-w-sm space-y-4">
        <Field label="E-mail" type="email" value={email} onChange={setEmail} />
        <Field label="Senha" type="password" value={password} onChange={setPassword} />
        <Button type="submit" className="h-12 w-full rounded-2xl" disabled={busy}>
          {busy ? "Aguarde…" : mode === "login" ? "Entrar" : "Criar conta"}
        </Button>
        <button
          type="button"
          onClick={() => setMode((m) => (m === "login" ? "signup" : "login"))}
          className="h-11 w-full rounded-2xl border-2 border-foreground/30 text-center text-sm font-bold text-foreground transition-colors hover:border-foreground"
        >
          {mode === "login" ? "Primeira vez? Criar conta" : "Já tenho conta — entrar"}
        </button>
      </form>
    </div>
  );
}
