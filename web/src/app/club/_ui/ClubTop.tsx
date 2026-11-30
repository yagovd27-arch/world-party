import Link from "next/link";
import { signOutClub } from "../actions";
import LangSwitch from "@/components/LangSwitch";
import { getT } from "@/lib/lang";

/** Cabecera de la nit for clubs (web aparte de la de compradores). */
export default async function ClubTop({ active, admin = false, loggedIn = true, door = false }: { active?: "panel" | "scan" | "prs" | "team" | "admin"; admin?: boolean; loggedIn?: boolean; door?: boolean }) {
  const { t } = await getT();
  const c = t.club;
  return (
    <>
      <header className="panel-top">
        <Link href="/club" className="logo">la nit<b>.</b> <span className="muted" style={{ fontSize: 15, fontWeight: 600, letterSpacing: 0 }}>for clubs</span></Link>
        <div className="topright">
          <LangSwitch />
          {loggedIn && (
            <form action={signOutClub}>
              <button className="fine">{c.signOut}</button>
            </form>
          )}
        </div>
      </header>
      {loggedIn && (
        <nav className="tabs" aria-label={c.panel}>
          {!door && <Link href="/club" className={active === "panel" ? "on" : ""}>{c.tabEvents}</Link>}
          {!door && <Link href="/club/prs" className={active === "prs" ? "on" : ""}>{t.pr.club.tab}</Link>}
          <Link href="/club/scan" className={active === "scan" ? "on" : ""}>{c.tabScan}</Link>
          {!door && <Link href="/club/equipo" className={active === "team" ? "on" : ""}>{c.tabTeam}</Link>}
          {admin && <Link href="/club/admin" className={active === "admin" ? "on" : ""}>{c.tabAdmin}</Link>}
        </nav>
      )}
    </>
  );
}
