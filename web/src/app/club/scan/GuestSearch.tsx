"use client";
import { useState } from "react";
import { scanTicket, searchGuests } from "../actions";
import { useT } from "@/components/LangProvider";

type Guest = Awaited<ReturnType<typeof searchGuests>>[number];

/** Respaldo de la puerta: buscar al comprador por nombre y marcar su entrada. */
export default function GuestSearch() {
  const c = useT().club;
  const [q, setQ] = useState("");
  const [list, setList] = useState<Guest[] | null>(null);
  const [busy, setBusy] = useState(false);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    if (q.trim().length < 2) return;
    setBusy(true);
    try { setList(await searchGuests(q)); } finally { setBusy(false); }
  }

  async function letIn(code: string) {
    const r = await scanTicket(code);
    setList((l) => l?.map((g) => ({ ...g, tickets: g.tickets.map((t) => (t.code === code ? { ...t, used: true } : t)) })) ?? null);
    if (!r.ok && r.reason !== "used") alert(c.invalid);
  }

  return (
    <div className="guests">
      <h2 className="psub">{c.guestTitle}</h2>
      <p className="fine" style={{ marginBottom: 10 }}>{c.guestSub}</p>
      <form onSubmit={search} style={{ display: "flex", gap: 8 }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={c.guestPh} aria-label={c.guestPh} style={{ flex: 1 }} />
        <button className="pill" disabled={busy}>{busy ? "…" : "OK"}</button>
      </form>
      {list && !list.length && <p className="fine" style={{ marginTop: 10 }}>{c.guestNone}</p>}
      {list?.map((g, i) => (
        <div key={i} className="guest">
          <b>{g.name}</b> <span className="fine">{g.email}</span>
          {g.tickets.map((t) => (
            <div key={t.code} className="guest-t">
              <span>{t.type}</span>
              {t.used ? <span className="fine">{c.alreadyIn}</span> : <button type="button" className="pill gold" onClick={() => letIn(t.code)}>{c.letIn}</button>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
