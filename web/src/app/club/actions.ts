"use server";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getUser, isAdmin, requireClub, requireClubManager } from "@/lib/auth";
import { CODE_RE, getPromoterByCode, normalizeCode, rankingForClub } from "@/lib/promoters";
import { tzFor, zonedToUtc } from "@/lib/format";
import { supabaseAdmin, supabaseServer } from "@/lib/supabase/server";
import { getT } from "@/lib/lang";
import { sendTicketEmail } from "@/lib/email";
import { confirmOrder } from "@/lib/confirm";

const str = (f: FormData, k: string, max = 200) => String(f.get(k) ?? "").trim().slice(0, max);
const UUID = /^[0-9a-f-]{36}$/i;

/** Alta de un club u organizador. Queda pendiente de verificar. */
export async function createClub(form: FormData) {
  const c = (await getT()).t.club;
  const user = await getUser();
  if (!user) {
    console.error("[createClub] sin sesión");
    redirect("/club?e=" + encodeURIComponent(c.eSession));
  }
  const name = str(form, "name", 80);
  const city_id = str(form, "city", 40);
  const area = str(form, "area", 80) || null;
  const instagram = str(form, "instagram", 60).replace(/^@/, "") || null;
  const phone = str(form, "phone", 30) || null;
  if (name.length < 2 || !city_id) redirect("/club?e=" + encodeURIComponent(c.eNameCity));

  const admin = supabaseAdmin();
  const { count } = await admin.from("club_members").select("club_id", { count: "exact", head: true }).eq("user_id", user.id).eq("role", "owner");
  if ((count ?? 0) >= 5) redirect("/club?e=" + encodeURIComponent(c.eMax));

  // Doble envío del formulario: si ya tiene un club con ese nombre, entra en él en vez de crear otro.
  const { data: mine } = await admin.from("club_members").select("club:clubs(id, name)").eq("user_id", user.id);
  const same = ((mine as unknown as { club: { id: string; name: string } | null }[]) ?? [])
    .map((m) => m.club).find((k) => k && k.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (same) {
    (await cookies()).set("club", same.id, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
    redirect("/club");
  }

  const { data: club, error } = await admin.from("clubs").insert({ name, city_id, area, instagram, phone }).select("id").single();
  if (error || !club) {
    console.error("[createClub] insert club", error);
    redirect("/club?e=" + encodeURIComponent(c.eRegister(error?.message ?? "?")));
  }
  const { error: memberErr } = await admin.from("club_members").insert({ club_id: club.id, user_id: user.id, role: "owner" });
  if (memberErr) console.error("[createClub] insert member", memberErr);
  (await cookies()).set("club", club.id, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  redirect("/club");
}

export type TierInput = { id?: string; name: string; description: string; price: number; capacity: number; salesEnd: string; prDiscount?: number };
export type EventInput = {
  id?: string; clubId: string; title: string; description: string; lineup: string; type: string;
  startsLocal: string; imageUrl: string; minAge: number; dressCode: string; venue?: string; mapUrl?: string; publish: "keep" | "draft" | "publish"; tiers: TierInput[];
};

/** Crear o editar un evento con sus tipos de entrada. Las reglas de seguridad comprueban que el usuario es del club. */
export async function saveEvent(input: EventInput): Promise<{ ok: true; id: string; note?: string } | { ok: false; error: string }> {
  const c = (await getT()).t.club;
  const user = await getUser();
  if (!user) return { ok: false, error: c.eSession };
  if (!UUID.test(input.clubId) || (input.id && !UUID.test(input.id))) return { ok: false, error: c.eData };

  const sb = await supabaseServer();
  const { data: club } = await sb.from("clubs").select("id, city_id, verified").eq("id", input.clubId).maybeSingle();
  if (!club) return { ok: false, error: c.eClub };
  if (await isDoorOnly(user.id, club.id)) return { ok: false, error: c.eClub };

  const title = input.title.trim().slice(0, 90);
  if (title.length < 2) return { ok: false, error: c.eTitle };
  const starts = zonedToUtc(input.startsLocal, tzFor(club.city_id));
  if (!starts) return { ok: false, error: c.eDate };
  if (!input.id && Date.parse(starts) < Date.now() - 3600e3) return { ok: false, error: c.ePast };
  if (!["club", "concierto", "fiesta"].includes(input.type)) return { ok: false, error: c.eType };
  const imageUrl = input.imageUrl.trim();
  if (imageUrl && !/^https:\/\/[a-z0-9.-]+\.supabase\.co\/storage\/v1\/object\/public\/event-images\//i.test(imageUrl)) {
    return { ok: false, error: c.ePhoto };
  }

  const tiers = input.tiers
    .map((t, i) => ({
      id: t.id && UUID.test(t.id) ? t.id : undefined,
      name: t.name.trim().slice(0, 40),
      description: t.description.trim().slice(0, 120) || null,
      price: Math.round(Number(t.price)),
      capacity: Math.round(Number(t.capacity)),
      pr_discount: Math.min(Math.max(0, Math.round(Number(t.prDiscount) || 0)), Math.max(0, Math.round(Number(t.price)))),
      sales_end: t.salesEnd ? zonedToUtc(t.salesEnd, tzFor(club.city_id)) : null,
      sort: i,
    }));
  if (!tiers.length) return { ok: false, error: c.eNoTiers };
  for (const t of tiers) {
    if (!t.name) return { ok: false, error: c.eTierName };
    if (!Number.isFinite(t.price) || t.price < 0 || t.price > 1_000_000) return { ok: false, error: c.ePrice(t.name) };
    if (!Number.isFinite(t.capacity) || t.capacity < 1 || t.capacity > 100_000) return { ok: false, error: c.eCap(t.name) };
  }

  const row = {
    club_id: club.id,
    city_id: club.city_id,
    title,
    description: input.description.trim().slice(0, 2000) || null,
    lineup: input.lineup.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12),
    type: input.type,
    starts_at: starts,
    image_url: imageUrl || null,
    min_age: Math.min(99, Math.max(0, Math.round(Number(input.minAge) || 18))),
    dress_code: input.dressCode.trim().slice(0, 80) || null,
    venue: (input.venue ?? "").trim().slice(0, 120) || null,
    map_url: /^https:\/\/(www\.)?(google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps)/i.test((input.mapUrl ?? "").trim()) ? (input.mapUrl ?? "").trim().slice(0, 600) : null,
  };

  const canPublish = club.verified || (await isAdmin());
  const wantPublish = input.publish === "publish" && canPublish;
  const statusPatch = input.publish === "draft" ? { status: "draft" } : wantPublish ? { status: "published" } : {};
  let eventId = input.id;

  if (eventId) {
    const { error } = await sb.from("events").update({ ...row, ...statusPatch }).eq("id", eventId);
    if (error) return { ok: false, error: c.eSave };
  } else {
    const { data, error } = await sb.from("events").insert({ ...row, status: wantPublish ? "published" : "draft" }).select("id").single();
    if (error || !data) return { ok: false, error: c.eCreate };
    eventId = data.id as string;
  }

  // Tipos de entrada: actualizar, crear y borrar los quitados (si no tienen ventas).
  const { data: current } = await sb.from("ticket_types").select("id, sold, name").eq("event_id", eventId);
  const keep = new Set(tiers.filter((t) => t.id).map((t) => t.id));
  for (const old of current ?? []) {
    if (!keep.has(old.id)) {
      if (old.sold > 0) return { ok: false, error: c.eHasSales(old.name) };
      await sb.from("ticket_types").delete().eq("id", old.id);
    }
  }
  for (const t of tiers) {
    const was = current?.find((c) => c.id === t.id);
    if (was && t.capacity < was.sold) return { ok: false, error: c.eCapBelow(t.name, was.sold) };
    const { id, ...vals } = t;
    const res = id && was
      ? await sb.from("ticket_types").update(vals).eq("id", id)
      : await sb.from("ticket_types").insert({ ...vals, event_id: eventId });
    if (res.error) return { ok: false, error: c.eTiers };
  }

  revalidatePath("/club");
  revalidatePath("/");
  const note = input.publish === "publish" && !canPublish ? c.nDraft : undefined;
  return { ok: true, id: eventId!, note };
}

/** Publicar, despublicar o cancelar un evento. */
export async function setEventStatus(form: FormData) {
  const id = str(form, "id", 40);
  const status = str(form, "status", 20);
  if (!UUID.test(id) || !["draft", "published", "cancelled"].includes(status)) return;
  const user = await getUser();
  const sb = await supabaseServer();
  const { data: ev } = await sb.from("events").select("club_id").eq("id", id).maybeSingle();
  if (!user || !ev || (await isDoorOnly(user.id, ev.club_id))) redirect("/club/scan");
  const { error } = await sb.from("events").update({ status }).eq("id", id);
  const c = (await getT()).t.club;
  revalidatePath("/club");
  revalidatePath("/");
  redirect(`/club/eventos/${id}${error ? "?e=" + encodeURIComponent(/club_not_verified/.test(error.message) ? c.eNotVerified : c.eStatus) : ""}`);
}

/** ¿Este usuario solo es personal de puerta en este club? (no puede tocar eventos ni comisiones) */
async function isDoorOnly(userId: string, clubId: string) {
  const { data } = await supabaseAdmin().from("club_members").select("role").eq("club_id", clubId).eq("user_id", userId).maybeSingle();
  return data?.role === "door";
}

/** Vuelve a mandar el email con las entradas a un comprador. */
export async function resendTicket(form: FormData) {
  const { t, lang } = await getT();
  const { club } = await requireClubManager();
  const id = str(form, "id", 40), ev = str(form, "ev", 40);
  if (!UUID.test(id) || !UUID.test(ev)) redirect("/club");
  const { data: o } = await supabaseAdmin().from("orders").select("id, status, event:events(club_id)").eq("id", id).maybeSingle();
  const ok = o && o.status === "paid" && (o.event as unknown as { club_id: string }).club_id === club.id
    ? (await sendTicketEmail(id, lang)).ok : false;
  redirect(`/club/eventos/${ev}?n=${encodeURIComponent(ok ? t.club.resent : t.club.resendFail)}`);
}

/* ---------- Equipo ---------- */

const teamBack = (q: string) => redirect(`/club/equipo?${q}`);

/** Invita a alguien al club por email: manager (todo) o puerta (solo escanear). */
export async function inviteMember(form: FormData) {
  const k = (await getT()).t.club;
  const { club } = await requireClubManager();
  const email = str(form, "email", 120).toLowerCase();
  const role = str(form, "role", 10) === "door" ? "door" : "manager";
  if (!/^\S+@\S+\.\S+$/.test(email)) teamBack("e=" + encodeURIComponent(k.eEmailInvite));
  const admin = supabaseAdmin();
  // Si ya tiene cuenta, entra directo; si no, queda la invitación hasta que entre con ese email.
  const { data: users } = await admin.auth.admin.listUsers({ perPage: 1000 });
  const u = users?.users.find((x) => x.email?.toLowerCase() === email);
  if (u) {
    await admin.from("club_members").upsert({ club_id: club.id, user_id: u.id, role }, { onConflict: "club_id,user_id" });
  } else {
    await admin.from("club_invites").upsert({ club_id: club.id, email, role }, { onConflict: "club_id,email" });
  }
  revalidatePath("/club/equipo");
  teamBack("n=" + encodeURIComponent(k.nInvited(email)));
}

/** Quita a alguien del equipo o cancela su invitación (el dueño no se puede quitar). */
export async function removeMember(form: FormData) {
  const k = (await getT()).t.club;
  const { club, user } = await requireClubManager();
  const id = str(form, "id", 40), email = str(form, "email", 120).toLowerCase();
  const admin = supabaseAdmin();
  if (email) await admin.from("club_invites").delete().eq("club_id", club.id).eq("email", email);
  if (UUID.test(id) && id !== user.id) await admin.from("club_members").delete().eq("club_id", club.id).eq("user_id", id).neq("role", "owner");
  revalidatePath("/club/equipo");
  teamBack("n=" + encodeURIComponent(k.nRemoved));
}

/* ---------- Pagos de la nit al club (solo admin) ---------- */

/** Apunta una transferencia de la nit al organizador. */
export async function recordPayout(form: FormData) {
  if (!(await isAdmin())) redirect("/club");
  const clubId = str(form, "club", 40), currency = str(form, "currency", 5).toUpperCase(), note = str(form, "note", 120);
  const amount = Math.round(Number(str(form, "amount", 12).replace(",", ".")));
  if (!UUID.test(clubId) || !(amount > 0) || !/^[A-Z]{3}$/.test(currency)) redirect("/club/admin?e=1");
  await supabaseAdmin().from("club_payouts").insert({ club_id: clubId, amount, currency, note: note || null });
  revalidatePath("/club/admin");
  redirect("/club/admin?n=1");
}

/**
 * Lista de invitados para la puerta: busca por nombre, email o teléfono entre los
 * que compraron para los eventos del club de hoy (de 12 h antes a 24 h después).
 * Sirve si alguien no puede enseñar el QR (sin batería, sin datos).
 */
export async function searchGuests(q: string) {
  const { club } = await requireClub();
  const term = q.trim().slice(0, 60);
  if (term.length < 2) return [];
  const db = supabaseAdmin();
  const from = new Date(Date.now() - 12 * 3600e3).toISOString(), to = new Date(Date.now() + 24 * 3600e3).toISOString();
  const { data: evs } = await db.from("events").select("id").eq("club_id", club.id).gte("starts_at", from).lte("starts_at", to);
  const ids = ((evs as { id: string }[]) ?? []).map((e) => e.id);
  if (!ids.length) return [];
  const like = `%${term.replace(/[%_,()]/g, " ")}%`;
  const { data } = await db.from("orders")
    .select("buyer_name, buyer_email, buyer_phone, tickets(code, scanned_at, ticket_type:ticket_types(name))")
    .in("event_id", ids).eq("status", "paid")
    .or(`buyer_name.ilike.${like},buyer_email.ilike.${like},buyer_phone.ilike.${like}`)
    .limit(15);
  type R = { buyer_name: string; buyer_email: string; buyer_phone: string | null; tickets: { code: string; scanned_at: string | null; ticket_type: { name: string } }[] };
  return ((data as unknown as R[]) ?? []).map((o) => ({
    name: o.buyer_name,
    email: o.buyer_email.replace(/^(.{2}).*(@.*)$/, "$1…$2"),
    tickets: o.tickets.map((t) => ({ code: t.code, type: t.ticket_type.name, used: Boolean(t.scanned_at) })),
  }));
}

/** Escanear un QR en la puerta. */
export async function scanTicket(code: string) {
  const user = await getUser();
  if (!user) return { ok: false, reason: "login" } as const;
  const clean = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20);
  if (clean.length < 6) return { ok: false, reason: "not_found" } as const;
  const sb = await supabaseServer();
  const { data, error } = await sb.rpc("scan_ticket", { ticket_code: clean });
  if (error || !data) return { ok: false, reason: "error" } as const;
  return data as { ok: boolean; reason?: string; type?: string; event?: string; scanned_at?: string };
}

/** Cambiar de club (si gestionas varios). */
export async function switchClub(form: FormData) {
  const id = str(form, "id", 40);
  if (UUID.test(id)) (await cookies()).set("club", id, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  redirect("/club");
}

/** Solo administradores: verificar o quitar la verificación de un club. */
export async function verifyClub(form: FormData) {
  if (!(await isAdmin())) redirect("/club");
  const id = str(form, "id", 40);
  const verified = str(form, "verified", 5) === "true";
  if (UUID.test(id)) await supabaseAdmin().from("clubs").update({ verified }).eq("id", id);
  revalidatePath("/club/admin");
  redirect("/club/admin");
}

/** Cerrar sesión (POST: los enlaces no pueden cerrarla al precargarse). */
export async function signOutClub() {
  const sb = await supabaseServer();
  await sb.auth.signOut();
  (await cookies()).delete("club");
  redirect("/club");
}

/** Pagos UPI: el club confirma (se emiten y envían las entradas) o rechaza. */
async function upiOrderForMember(orderId: string) {
  if (!UUID.test(orderId)) return null;
  const sb = await supabaseServer(); // las reglas de seguridad solo dejan ver pedidos de tus clubs
  const { data } = await sb.from("orders").select("id, event_id, status, payment_provider").eq("id", orderId).maybeSingle();
  return data && data.payment_provider === "upi" && data.status === "pending" ? data : null;
}

export async function confirmUpi(form: FormData) {
  const id = str(form, "id", 40);
  const o = await upiOrderForMember(id);
  if (!o) redirect("/club");
  const { lang, t } = await getT();
  const res = await confirmOrder(o.id, (await supabaseAdmin().from("orders").select("provider_payment_id").eq("id", o.id).single()).data?.provider_payment_id ?? "upi", lang);
  revalidatePath(`/club/eventos/${o.event_id}`);
  redirect(`/club/eventos/${o.event_id}${res.ok ? "" : "?e=" + encodeURIComponent(t.upi.eConfirm)}`);
}

export async function rejectUpi(form: FormData) {
  const id = str(form, "id", 40);
  const o = await upiOrderForMember(id);
  if (!o) redirect("/club");
  await supabaseAdmin().from("orders").update({ status: "failed" }).eq("id", o.id).eq("status", "pending");
  revalidatePath(`/club/eventos/${o.event_id}`);
  redirect(`/club/eventos/${o.event_id}`);
}

/* ---------- PRs ---------- */

const prBack = (q: string, ev?: string) => redirect(`/club/prs?${q}${ev && UUID.test(ev) ? `&ev=${ev}` : ""}`);

/** Solo dueños, managers y admins tocan comisiones (el de la puerta no). */
async function prClub() {
  const { club } = await requireClub();
  if (club.role === "door") redirect("/club");
  return club;
}

/** Añade un PR al club por su código, con su % de comisión. */
export async function addClubPromoter(form: FormData) {
  const k = (await getT()).t.pr.club;
  const club = await prClub();
  const code = normalizeCode(str(form, "code", 20));
  const pct = Number(str(form, "pct", 6).replace(",", "."));
  if (!Number.isFinite(pct) || pct < 0 || pct > 50) prBack("e=" + encodeURIComponent(k.ePct));
  const p = await getPromoterByCode(code);
  if (!p) prBack("e=" + encodeURIComponent(k.eNoCode));
  const { error } = await supabaseAdmin().from("club_promoters")
    .upsert({ club_id: club.id, promoter_id: p!.id, commission_pct: pct }, { onConflict: "club_id,promoter_id" });
  if (error) { console.error("[addClubPromoter]", error.message); prBack("e=" + encodeURIComponent(k.eSave)); }
  revalidatePath("/club/prs");
  prBack("n=" + encodeURIComponent(k.nAdded(p!.code)));
}

/** El club crea un código para un PR que no tiene cuenta (y lo añade con su %). */
export async function createClubPromoterCode(form: FormData) {
  const k = (await getT()).t.pr.club;
  const club = await prClub();
  const name = str(form, "name", 60);
  const code = normalizeCode(str(form, "code", 20));
  const email = str(form, "email", 120).toLowerCase();
  const pct = Number(str(form, "pct", 6).replace(",", "."));
  if (name.length < 2) prBack("e=" + encodeURIComponent(k.eName));
  if (!CODE_RE.test(code)) prBack("e=" + encodeURIComponent(k.eCodeFmt));
  if (!Number.isFinite(pct) || pct < 0 || pct > 50) prBack("e=" + encodeURIComponent(k.ePct));
  const sb = supabaseAdmin();
  const { data: p, error } = await sb.from("promoters")
    .insert({ user_id: null, code, name, email: /^\S+@\S+\.\S+$/.test(email) ? email : "", created_by_club: club.id })
    .select("id").single();
  if (error || !p) {
    if (error?.code === "23505") prBack("e=" + encodeURIComponent(k.eTaken));
    console.error("[createClubPromoterCode]", error?.message);
    prBack("e=" + encodeURIComponent(k.eSave));
  }
  await sb.from("club_promoters").upsert({ club_id: club.id, promoter_id: p!.id, commission_pct: pct }, { onConflict: "club_id,promoter_id" });
  revalidatePath("/club/prs");
  prBack("n=" + encodeURIComponent(k.nCreated(code)));
}

/** Cambia el % de comisión de un PR. */
export async function setClubPromoterPct(form: FormData) {
  const k = (await getT()).t.pr.club;
  const club = await prClub();
  const id = str(form, "id", 40), ev = str(form, "ev", 40);
  const pct = Number(str(form, "pct", 6).replace(",", "."));
  if (!UUID.test(id)) prBack("e=" + encodeURIComponent(k.eSave), ev);
  if (!Number.isFinite(pct) || pct < 0 || pct > 50) prBack("e=" + encodeURIComponent(k.ePct), ev);
  // Descuento propio del código: vacío = el de cada tipo de entrada del evento.
  const dRaw = str(form, "discount", 8).trim();
  const discount = dRaw === "" ? null : Math.max(0, Math.round(Number(dRaw.replace(",", "."))));
  if (discount !== null && !Number.isFinite(discount)) prBack("e=" + encodeURIComponent(k.eSave), ev);
  const { error } = await supabaseAdmin().from("club_promoters")
    .upsert({ club_id: club.id, promoter_id: id, commission_pct: pct, discount }, { onConflict: "club_id,promoter_id" });
  if (error) { console.error("[setClubPromoterPct]", error.message); prBack("e=" + encodeURIComponent(k.eSave), ev); }
  revalidatePath("/club/prs");
  prBack("n=" + encodeURIComponent(k.nSaved), ev);
}

/** Apunta que el club ya le pagó al PR todo lo que llevaba ganado. */
export async function markClubPromoterPaid(form: FormData) {
  const k = (await getT()).t.pr.club;
  const club = await prClub();
  const id = str(form, "id", 40), ev = str(form, "ev", 40);
  if (!UUID.test(id)) prBack("e=" + encodeURIComponent(k.eSave), ev);
  const { list } = await rankingForClub(club.id);
  const row = list.find((r) => r.id === id && r.added);
  if (!row) prBack("e=" + encodeURIComponent(k.eSave), ev);
  const { error } = await supabaseAdmin().from("club_promoters").update({ paid: row!.earned }).eq("club_id", club.id).eq("promoter_id", id);
  if (error) { console.error("[markClubPromoterPaid]", error.message); prBack("e=" + encodeURIComponent(k.eSave), ev); }
  revalidatePath("/club/prs");
  prBack("n=" + encodeURIComponent(k.nPaid), ev);
}

/** Quita a un PR del club (sus ventas pasadas siguen contando en el ranking). */
export async function removeClubPromoter(form: FormData) {
  const k = (await getT()).t.pr.club;
  const club = await prClub();
  const id = str(form, "id", 40), ev = str(form, "ev", 40);
  if (!UUID.test(id)) prBack("e=" + encodeURIComponent(k.eSave), ev);
  await supabaseAdmin().from("club_promoters").delete().eq("club_id", club.id).eq("promoter_id", id);
  revalidatePath("/club/prs");
  prBack("n=" + encodeURIComponent(k.nRemoved), ev);
}
