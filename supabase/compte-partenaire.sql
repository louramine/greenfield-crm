-- Compte partenaire (18/12/2026) : lecture seule de la carte Atlas en version Qualifié
-- (terrains Disponible, contours exacts et prix, sans TF, propriétaires ni sourceur).
-- Principe : mon_role() renvoie null pour un partenaire. Toutes les règles d'accès existantes
-- le traitent donc comme une personne extérieure à l'équipe. Il ne lit les terrains que par
-- la fonction carte_partenaire(). Relançable.

-- 1. Nouveau rôle
alter table public.equipe drop constraint if exists equipe_role_check;
alter table public.equipe add constraint equipe_role_check check (role in ('admin', 'associe', 'sourceur', 'partenaire'));

-- 2. mon_role() ignore les partenaires, est_partenaire() les reconnaît
create or replace function public.mon_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.equipe
  where lower(email) = lower(auth.jwt() ->> 'email') and actif and role <> 'partenaire'
  limit 1
$$;

create or replace function public.mon_nom() returns text
language sql stable security definer set search_path = public as $$
  select nom from public.equipe
  where lower(email) = lower(auth.jwt() ->> 'email') and actif and role <> 'partenaire'
  limit 1
$$;

create or replace function public.est_partenaire() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.equipe
                  where lower(email) = lower(auth.jwt() ->> 'email') and actif and role = 'partenaire')
$$;
revoke all on function public.est_partenaire() from public, anon;
grant execute on function public.est_partenaire() to authenticated;

-- 3. Accès encore ouverts à tout compte connecté : réservés à l'équipe
drop policy if exists "equipe_lecture" on public.equipe;
create policy "equipe_lecture" on public.equipe for select to authenticated
  using ((select public.mon_role()) is not null or lower(email) = lower(auth.jwt() ->> 'email'));

drop policy if exists "lp_lecture" on public.localisations_plan;
create policy "lp_lecture" on public.localisations_plan for select to authenticated
  using ((select public.mon_role()) is not null);
drop policy if exists "lp_ecriture" on public.localisations_plan;
create policy "lp_ecriture" on public.localisations_plan for all to authenticated
  using ((select public.mon_role()) is not null) with check ((select public.mon_role()) is not null);

-- 4. Carte du partenaire : terrains Disponible localisables, version Qualifié
create or replace function public.carte_partenaire() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  res jsonb;
begin
  if not public.est_partenaire() and public.mon_role() is null then
    return jsonb_build_object('ok', false, 'raison', 'acces');
  end if;
  with base as (
    select t.id, t.ref, coalesce(nullif(t.quartier, ''), t.localisation) as quartier, t.urba,
           public.carte_num(t.superficie::text) as s, public.carte_num(t.prix::text) as pm,
           coalesce(public.carte_num(t.forfait::text), public.carte_num(t.prix::text) * public.carte_num(t.superficie::text)) as pf,
           case when exists (select 1 from unnest(public.tf_cles(t.tf)) as k0(cle) join public.terrain_contours c0 on c0.cle = k0.cle)
                then public.tf_cles(t.tf) else array[t.ref] end as cles,
           public.gm_coords(t.google_map) as gm
      from public.terrains t
     where coalesce(t.statut, '') = 'Disponible'
  ), geo as (
    select b.*,
           (select jsonb_agg(r) from public.terrain_contours c, jsonb_array_elements(c.geom) r where c.cle = any(b.cles)) as g,
           (select avg(c.lat) from public.terrain_contours c where c.cle = any(b.cles)) as clat,
           (select avg(c.lng) from public.terrain_contours c where c.cle = any(b.cles)) as clng
      from base b
  )
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'id', g.ref, 'q', g.quartier, 'z', g.urba, 's', g.s, 'pm', g.pm, 'pf', g.pf,
           'g', g.g, 'lat', coalesce(g.clat, g.gm[1]), 'lng', coalesce(g.clng, g.gm[2]), 'pt', g.g is null))), '[]'::jsonb)
    into res
    from geo g
   where g.g is not null or g.gm is not null;
  return jsonb_build_object('ok', true, 'version', 'qualifie',
                            'nom', (select e.nom from public.equipe e where lower(e.email) = lower(auth.jwt() ->> 'email') limit 1),
                            'terrains', res);
end;
$$;
revoke all on function public.carte_partenaire() from public, anon;
grant execute on function public.carte_partenaire() to authenticated;

-- 5. Couche Titres CF pour le partenaire (demande du 18/12/2026)
-- Mêmes titres que la couche de l'équipe, hors titres masqués et hors titres
-- des terrains du CRM : le partenaire ne peut pas retrouver le TF d'un terrain Greenfield.
create or replace function public.cf_titres_partenaire() returns jsonb
language sql stable security definer set search_path = public as $$
  with crm as (
    select distinct k.cle from public.terrains t, unnest(array_append(public.tf_cles(t.tf), t.ref)) as k(cle)
  )
  select coalesce(jsonb_agg(jsonb_build_object('cle', t.cle, 'st', t.surface_titre, 'cons', t.consistance, 'copro', t.copropriete, 'lots', t.nb_lots, 'ann', t.annule, 'depot', t.dernier_depot, 'sp', c.surface_plan, 'zone', c.zone, 'lat', c.lat, 'lng', c.lng, 'geom', c.geom) order by t.cle), '[]'::jsonb)
    from public.cf_titres t join public.terrain_contours c on c.cle = t.cle
   where (public.est_partenaire() or public.mon_role() in ('admin', 'associe'))
     and not t.masque
     and t.cle not in (select cle from crm where cle is not null)
$$;
revoke all on function public.cf_titres_partenaire() from public, anon;
grant execute on function public.cf_titres_partenaire() to authenticated;
