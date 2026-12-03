import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { codeDiscountFor, getPromoterByCode } from "@/lib/promoters";

/**
 * ¿Existe este código de PR? Con ?e=<evento> devuelve también el descuento propio
 * que el club le haya puesto a ese PR (null = el de cada tipo de entrada).
 */
export async function GET(req: Request, { params }: RouteContext<"/api/pr/[code]">) {
  const { code } = await params;
  const p = await getPromoterByCode(decodeURIComponent(code));
  if (!p) return NextResponse.json({ ok: false, code: null, discount: null });
  const e = new URL(req.url).searchParams.get("e") ?? "";
  let discount: number | null = null;
  if (/^[0-9a-f-]{36}$/i.test(e)) {
    const { data: ev } = await supabaseAdmin().from("events").select("club_id").eq("id", e).maybeSingle();
    if (ev) discount = await codeDiscountFor(p.id, ev.club_id);
  }
  return NextResponse.json({ ok: true, code: p.code, discount });
}
