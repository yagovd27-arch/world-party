-- Equipo del club: invitaciones por email (se convierten en miembro al entrar con ese email).
create table if not exists club_invites (
  club_id uuid not null references clubs(id) on delete cascade,
  email text not null,
  role text not null check (role in ('manager','door')),
  created_at timestamptz not null default now(),
  primary key (club_id, email)
);
alter table club_invites enable row level security;
revoke all on club_invites from anon, authenticated;

-- Pagos de la nit al organizador (mientras cobramos nosotros y le transferimos).
create table if not exists club_payouts (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references clubs(id) on delete cascade,
  amount int not null check (amount > 0),
  currency text not null,
  note text,
  created_at timestamptz not null default now()
);
alter table club_payouts enable row level security;
drop policy if exists "club reads its payouts" on club_payouts;
create policy "club reads its payouts" on club_payouts for select to authenticated using (is_club_member(club_id));
revoke all on club_payouts from anon;
grant select on club_payouts to authenticated;
