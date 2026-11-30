import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Stripe Checkout con dos cuentas:
 *  - España (STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET): tarjetas de cualquier país, Apple Pay.
 *  - México (STRIPE_SECRET_KEY_MX / STRIPE_WEBHOOK_SECRET_MX): eventos en pesos. Las tarjetas
 *    mexicanas cuentan como nacionales (sin comisión internacional ni cambio de moneda) y se puede OXXO.
 * Si falta la de México, los pesos se cobran con la de España.
 */
export type Acct = "es" | "mx";
const KEYS: Record<Acct, string> = {
  es: process.env.STRIPE_SECRET_KEY?.trim() || "",
  mx: process.env.STRIPE_SECRET_KEY_MX?.trim() || "",
};
/** Qué cuenta cobra en esta moneda. */
export const acctFor = (currency: string): Acct => (currency.toUpperCase() === "MXN" && KEYS.mx ? "mx" : "es");
/** ¿Hay pago con tarjeta para esta moneda? */
export const stripeOnFor = (currency: string) => Boolean(KEYS[acctFor(currency)]);
export const stripeOn = Boolean(KEYS.es || KEYS.mx);
/** Con claves de prueba solo los admins ven el pago con tarjeta (si no, cualquiera sacaría entradas gratis con la tarjeta de prueba). */
export const stripeTestFor = (currency: string) => KEYS[acctFor(currency)].startsWith("sk_test_");

async function api<T>(acct: Acct, method: "GET" | "POST", path: string, params?: Record<string, string | number | undefined>): Promise<T> {
  const SECRET = KEYS[acct];
  const body = params
    ? new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString()
    : undefined;
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${SECRET}`, ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
    body,
    cache: "no-store",
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Stripe ${res.status}: ${data?.error?.message ?? "error"}`);
  return data as T;
}

export type StripeSession = { id: string; url: string; payment_status: "paid" | "unpaid" | "no_payment_required"; status: string; payment_intent: string | null; metadata: Record<string, string> };

export async function createCheckoutSession(o: {
  orderId: string; currency: string; email: string; lang: string;
  lines: { name: string; qty: number; unit: number }[];
  successUrl: string; cancelUrl: string;
}) {
  const p: Record<string, string | number | undefined> = {
    mode: "payment",
    customer_email: o.email,
    success_url: o.successUrl,
    cancel_url: o.cancelUrl,
    locale: o.lang === "es" ? "es" : "en",
    expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
    client_reference_id: o.orderId,
    "metadata[order_id]": o.orderId,
    "metadata[lang]": o.lang,
    "payment_intent_data[metadata][order_id]": o.orderId,
  };
  o.lines.forEach((l, i) => {
    p[`line_items[${i}][quantity]`] = l.qty;
    p[`line_items[${i}][price_data][currency]`] = o.currency.toLowerCase();
    p[`line_items[${i}][price_data][unit_amount]`] = Math.round(l.unit * 100);
    p[`line_items[${i}][price_data][product_data][name]`] = l.name;
  });
  // Los métodos de pago (tarjeta, Apple Pay, OXXO en México…) los decide Stripe según lo activado en cada cuenta.
  return api<StripeSession>(acctFor(o.currency), "POST", "/checkout/sessions", p);
}

export const getCheckoutSession = (id: string, currency: string) =>
  api<StripeSession>(acctFor(currency), "GET", `/checkout/sessions/${encodeURIComponent(id)}`);

/** Devolución completa (p. ej. si se agotaron mientras pagaba). */
export const refundPayment = (paymentIntent: string, currency: string) =>
  api<{ id: string }>(acctFor(currency), "POST", "/refunds", { payment_intent: paymentIntent, reason: "requested_by_customer" });

/** Comprueba la firma del webhook (cabecera Stripe-Signature: t=…,v1=…) con el secreto de España o el de México. */
export function verifyStripeWebhook(raw: string, header: string) {
  return [process.env.STRIPE_WEBHOOK_SECRET, process.env.STRIPE_WEBHOOK_SECRET_MX].some((s) => checkSig(raw, header, s?.trim()));
}

function checkSig(raw: string, header: string, secret?: string) {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=") as [string, string]));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > 600) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
  return header.split(",").filter((kv) => kv.startsWith("v1=")).some((kv) => {
    const a = Buffer.from(expected), b = Buffer.from(kv.slice(3));
    return a.length === b.length && timingSafeEqual(a, b);
  });
}
