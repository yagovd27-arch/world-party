import { requireClubManager } from "@/lib/auth";
import { getT } from "@/lib/lang";
import { supabaseAdmin } from "@/lib/supabase/server";
import SubmitButton from "@/components/SubmitButton";
import ClubTop from "../_ui/ClubTop";
import { inviteMember, removeMember } from "../actions";

export const metadata = { title: "Equipo" };

export default async function TeamPage({ searchParams }: PageProps<"/club/equipo">) {
  const sp = await searchParams;
  const { club, user, admin } = await requireClubManager();
  const c = (await getT()).t.club;
  const db = supabaseAdmin();
  const [{ data: members }, { data: invites }] = await Promise.all([
    db.from("club_members").select("user_id, role").eq("club_id", club.id),
    db.from("club_invites").select("email, role").eq("club_id", club.id).order("created_at"),
  ]);
  const people = await Promise.all(((members as { user_id: string; role: string }[]) ?? []).map(async (m) => {
    const { data } = await db.auth.admin.getUserById(m.user_id);
    return { ...m, email: data.user?.email ?? "" };
  }));
  const order: Record<string, number> = { owner: 0, manager: 1, door: 2 };
  people.sort((a, b) => order[a.role] - order[b.role] || a.email.localeCompare(b.email));
  const roleName = (r: string) => (r === "owner" ? c.roleOwner : r === "door" ? c.roleDoor : c.roleManager);
  const note = typeof sp.n === "string" ? sp.n : "";
  const err = typeof sp.e === "string" ? sp.e : "";

  return (
    <>
      <ClubTop active="team" admin={admin} />
      <section className="section">
        <h1 className="ptitle">{c.teamTitle}</h1>
        <p className="muted" style={{ fontSize: 14, lineHeight: 1.5, marginTop: 6 }}>{c.teamSub}</p>
        {note && <p className="notice">{note}</p>}
        {err && <p className="error">{err}</p>}
      </section>
      <div className="section" style={{ paddingTop: 0 }}>
        <ul className="team">
          {people.map((p) => (
            <li key={p.user_id}>
              <span><b>{p.email}</b>{p.user_id === user.id && <span className="fine"> ({c.you})</span>}<span className="fine" style={{ display: "block" }}>{roleName(p.role)}</span></span>
              {p.role !== "owner" && p.user_id !== user.id && (
                <form action={removeMember}><input type="hidden" name="id" value={p.user_id} /><SubmitButton className="pill">{c.remove}</SubmitButton></form>
              )}
            </li>
          ))}
          {((invites as { email: string; role: string }[]) ?? []).map((i) => (
            <li key={i.email} className="pending">
              <span><b>{i.email}</b><span className="fine" style={{ display: "block" }}>{roleName(i.role)}. {c.pendingInvite}</span></span>
              <form action={removeMember}><input type="hidden" name="email" value={i.email} /><SubmitButton className="pill">{c.remove}</SubmitButton></form>
            </li>
          ))}
        </ul>
      </div>
      <section className="section">
        <form action={inviteMember} className="card">
          <h2 className="psub">{c.inviteTitle}</h2>
          <div className="field">
            <label htmlFor="email">{c.inviteEmail}</label>
            <input id="email" name="email" type="email" required maxLength={120} autoComplete="off" />
          </div>
          <div className="field">
            <label htmlFor="role">{c.inviteRole}</label>
            <select id="role" name="role" defaultValue="door">
              <option value="door">{c.roleDoor}</option>
              <option value="manager">{c.roleManager}</option>
            </select>
          </div>
          <SubmitButton className="cta gold block">{c.invite}</SubmitButton>
          <p className="fine" style={{ marginTop: 10 }}>{c.inviteHelp}</p>
        </form>
      </section>
    </>
  );
}
