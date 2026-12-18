-- Titres CF : retirer un titre de la carte Atlas depuis sa fiche (18/12/2026)
-- Le titre reste dans cf_titres, il est seulement marqué masqué. Relançable.
-- Pour le réafficher : update public.cf_titres set masque = false, masque_par = null, masque_le = null where cle = 'T12345/D';

alter table public.cf_titres add column if not exists masque boolean not null default false;
alter table public.cf_titres add column if not exists masque_par text;
alter table public.cf_titres add column if not exists masque_le timestamptz;

create or replace function public.cf_titres_couche() returns jsonb
language sql stable security definer set search_path = public as $$
select coalesce(jsonb_agg(jsonb_build_object('cle', t.cle, 'st', t.surface_titre, 'cons', t.consistance, 'copro', t.copropriete, 'lots', t.nb_lots, 'ann', t.annule, 'depot', t.dernier_depot, 'com', t.commune, 'adr', t.adresse, 'sp', c.surface_plan, 'zone', c.zone, 'lat', c.lat, 'lng', c.lng, 'geom', c.geom) order by t.cle), '[]'::jsonb)
from public.cf_titres t join public.terrain_contours c on c.cle = t.cle
where public.mon_role() in ('admin', 'associe') and not t.masque
$$;

create or replace function public.cf_titre_masquer(p_cle text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(public.mon_role(), '') not in ('admin', 'associe') then
    return jsonb_build_object('ok', false, 'raison', 'réservé aux admins et associés');
  end if;
  update public.cf_titres set masque = true, masque_par = public.mon_nom(), masque_le = now() where cle = p_cle;
  if not found then return jsonb_build_object('ok', false, 'raison', 'titre introuvable'); end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.cf_titre_masquer(text) from public, anon;
grant execute on function public.cf_titre_masquer(text) to authenticated;
