import { redirect } from "next/navigation";
import { getUser, isAdmin } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { recordPayout, switchClub, verifyClub } from "../actions";
import { money } from "@/lib/format";
import { getCities } from "@/lib/data";
import ClubTop from "../_ui/ClubTop";
import { getT } from "@/lib/lang";

export const metadata = { title: "Admin" };

type Row = { id: string; name: string; city_id: string; area: string | null; instagram: string | null; phone: string | null; verified: boolean; created_at: string; club_members: { user_id: string; role: string }[] };

export default async function AdminPage() {
  const user = await getUser();
  if (!user || !(await isAdmin())) redirect("/club");
  const c = (await getT()).t.club;
  const admin = supabaseAdmin();
  const { data } = await admin.from("clubs").select("id, name, city_id, area, instagram, phone, verified, created_at, club_members(user_id, role)").order("verified").order("created_at", { ascending: false });
  const clubs = (data as Row[]) ?? [];
  const { data: users } = await admin.auth.admin.listUsers({ perPage: 1000 });
  const email = Object.fromEntries((users?.users ?? []).map((u) => [u.id, u.email ?? ""]));
  // Lo que cobró la nit por cada club (Stripe) y lo que ya le hemos transferido.
  const [{ data: sales }, { data: outs }, cities] = await Promise.all([
    admin.from("orders").select("subtotal, currency, event:events!inner(club_id)").eq("status", "paid").eq("payment_provider", "stripe").limit(20000),
    admin.from("club_payouts").select("club_id, amount, created_at, note").order("created_at", { ascending: false }),
    getCities(),
  ]);
  const owed = (id: string) => {
    const s = ((sales as unknown as { subtotal: number; currency: string; event: { club_id: string } }[]) ?? []).filter((o) => o.event.club_id === id);
    const p = ((outs as { club_id: string; amount: number }[]) ?? []).filter((o) => o.club_id === id);
    const sold = s.reduce((a, o) => a + o.subtotal, 0), paidOut = p.reduce((a, o) => a + o.amount, 0);
    return { sold, paidOut, pending: Math.max(0, sold - paidOut), currency: s[0]?.currency ?? "" };
  };

  return (
    <>
      <ClubTop active="admin" admin />
      <section className="section">
        <h1 style={{ fontSize: 24, fontWeight: 800 }}>{c.clubsN(clubs.length)}</h1>
        <p className="fine">{c.adminNote}</p>
      </section>
      <div className="list">
        {clubs.map((cl) => {
          const owner = cl.club_members.find((m) => m.role === "owner");
          return (
            <div className="card" key={cl.id} style={{ display: "grid", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                <div>
                  <b style={{ fontSize: 17 }}>{cl.name}</b> <span className={`st ${cl.verified ? "st-published" : "st-draft"}`}>{cl.verified ? c.verified : c.pendingTag}</span>
                  <div className="fine">{cl.city_id}{cl.area ? `, ${cl.area}` : ""}. {owner ? email[owner.user_id] : c.noOwner}</div>
                  <div className="fine">
                    {cl.instagram && <a href={`https://instagram.com/${cl.instagram}`} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>@{cl.instagram}</a>}
                    {cl.phone && <>, {cl.phone}</>}
                  </div>
                </div>
              </div>
              {(() => {
                const o = owed(cl.id);
                const sym = cities.find((x) => x.id === cl.city_id)?.currency_symbol ?? "";
                const cur = o.currency || ({ "₹": "INR", "$": "MXN" } as Record<string, string>)[sym] || "";
                if (!o.sold && !o.paidOut) return null;
                return (
                  <div className="fine" style={{ display: "grid", gap: 6 }}>
                    <span>{c.paySales} {money(o.sold, sym)}, {c.payReceived.toLowerCase()} {money(o.paidOut, sym)}, <b style={{ color: "var(--cream)" }}>{c.payPending.toLowerCase()} {money(o.pending, sym)}</b></span>
                    <form action={recordPayout} style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                      <input type="hidden" name="club" value={cl.id} />
                      <input type="hidden" name="currency" value={cur} />
                      <input name="amount" type="number" min={1} required placeholder={c.payoutAmount} defaultValue={o.pending || undefined} style={{ width: 110 }} className="pill" />
                      <input name="note" maxLength={120} placeholder={c.payoutNote} className="pill" />
                      <button className="pill gold">{c.payoutAdd}</button>
                    </form>
                  </div>
                );
              })()}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <form action={verifyClub}>
                  <input type="hidden" name="id" value={cl.id} />
                  <input type="hidden" name="verified" value={String(!cl.verified)} />
                  <button className={`pill${cl.verified ? "" : " gold"}`}>{cl.verified ? c.unverify : c.verify}</button>
                </form>
                <form action={switchClub}>
                  <input type="hidden" name="id" value={cl.id} />
                  <button className="pill">{c.openPanel}</button>
                </form>
              </div>
            </div>
          );
        })}
        {!clubs.length && <div className="empty"><b>{c.noClubs}</b>{c.noClubsSub}</div>}
      </div>
    </>
  );
}
