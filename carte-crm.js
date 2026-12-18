/* Greenfield CRM : page Carte des terrains (versions, sélection, fiche PDF, liens temporaires, import des contours).
   S'appuie sur carte.js et sur les globales du CRM : state, SUPA_URL, SUPA_HEADERS, FAV, favEnsure, favToggle, myRole, showNotif. */
(function () {
'use strict'

let api = null
let loading = false
let CONTOURS = null
let mode = 'interne'
let withSold = false
// Couche des actifs Greenfield (terrains du CRM) en vue Interne : décochée, la carte ne montre que les couches MyMaps et Titres CF
let gfOn = true

const num = v => {
  if (v === null) return null
  if (v === undefined) return null
  const n = Number(String(v).replace(/[\s  ]/g, '').replace(',', '.').replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}
const esc = s => String(s ?? '').replace(/&/g, ' et ').replace(/</g, '‹').replace(/>/g, '›').replace(/"/g, '”')
function gmCoords (u) {
  const s = String(u ?? '')
  const all = [...s.matchAll(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/g)]
  if (all.length) return [Number(all[all.length - 1][1]), Number(all[all.length - 1][2])]
  const m = s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/)
  if (m) return [Number(m[1]), Number(m[2])]
  const q = s.match(/[?&]q=(-?\d+\.\d+),(-?\d+\.\d+)/)
  return q ? [Number(q[1]), Number(q[2])] : null
}
// Même règle que la fonction SQL tf_cles : '28536/53 - R 7123/C' donne T28536/53 et R7123/C
function tfCles (txt) {
  const out = new Set()
  const re = /(\bR\s*\.?\s*)?([0-9]{2,7})\s*\/\s*([A-Za-z0-9]+)/gi
  let m = re.exec(String(txt ?? ''))
  while (m) {
    out.add((m[1] ? 'R' : 'T') + String(Number(m[2])) + '/' + m[3].toUpperCase())
    m = re.exec(String(txt ?? ''))
  }
  return [...out]
}
const H = extra => Object.assign({}, SUPA_HEADERS, extra ? extra : {})

function loadScript (src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script')
    s.src = src
    s.onload = res
    s.onerror = rej
    document.head.appendChild(s)
  })
}
function loadCss (href) {
  if (document.querySelector('link[href="' + href + '"]')) return
  const l = document.createElement('link')
  l.rel = 'stylesheet'
  l.href = href
  document.head.appendChild(l)
}

// Supabase renvoie 1 000 lignes au plus par appel : les contours sont lus par pages, dans un ordre stable
async function fetchContours () {
  const all = []
  for (let offset = 0; offset < 50000; offset += 1000) {
    const r = await fetch(SUPA_URL + '/rest/v1/rpc/carte_contours?order=terrain_id.asc,cle.asc&limit=1000&offset=' + offset, { method: 'POST', headers: H(), body: '{}' })
    if (!r.ok) throw new Error(await r.text())
    const page = await r.json()
    all.push(...page)
    if (page.length < 1000) break
  }
  return all
}

// Zone des terrains sans zone CADGIS sur leur contour : la zone majoritaire des contours voisins (moins de 2 km),
// sinon la ville déduite du quartier
const VILLES = [['marrakech', 'Marrakech'], ['tanger', 'Tanger'], ['rabat', 'Rabat et Salé'], ['sale', 'Rabat et Salé'], ['salé', 'Rabat et Salé'], ['bouknadel', 'Rabat et Salé'], ['harhoura', 'Rabat et Salé'], ['tamesna', 'Rabat et Salé'], ['temara', 'Rabat et Salé']]
function villeDe (t) {
  const q = String(t.quartier ? t.quartier : (t.localisation ? t.localisation : '')).toLowerCase()
  const v = VILLES.find(x => q.includes(x[0]))
  return v ? v[1] : 'Autres villes'
}
function zoneVoisine (lat, lng, refs, t) {
  const kx = Math.cos(lat * Math.PI / 180)
  const near = refs.map(c => ({ z: c.zone, d: Math.hypot(c.lat - lat, (c.lng - lng) * kx) * 111 })).filter(c => c.d < 2).sort((a, b) => a.d - b.d).slice(0, 15)
  if (!near.length) return villeDe(t)
  const n = {}
  near.forEach(c => { n[c.z] = (n[c.z] ? n[c.z] : 0) + 1 })
  return Object.keys(n).sort((a, b) => n[b] - n[a])[0]
}
function zoneMajoritaire (cs) {
  const n = {}
  cs.forEach(c => { if (c.zone) n[c.zone] = (n[c.zone] ? n[c.zone] : 0) + 1 })
  const ks = Object.keys(n)
  return ks.length ? ks.sort((a, b) => n[b] - n[a])[0] : null
}

function buildTerrains () {
  const byT = {}
  const cl = CONTOURS ? CONTOURS : []
  cl.forEach(c => {
    const k = String(c.terrain_id)
    if (!byT[k]) byT[k] = []
    byT[k].push(c)
  })
  const out = []
  const refs = cl.filter(c => c.zone)
  const tl = state.terrains ? state.terrains : []
  tl.forEach(t => {
    const cs = byT[String(t.id)]
    const gm = gmCoords(t.googleMap)
    if (!cs && !gm) return
    const s = num(t.superficie)
    const pm = num(t.prix)
    const pf = num(t.forfait) ?? (pm && s ? pm * s : null)
    const o = {
      key: String(t.id), id: t.ref ? t.ref : 'Terrain ' + t.id, q: t.quartier ? t.quartier : t.localisation, z: t.urba,
      s, pm, pf, tf: t.tf, statut: t.statut, sourceur: t.sourceur, notes: t.notes, mymaps: t.mymaps, gm: t.googleMap, pt: !cs
    }
    if (cs) {
      o.g = cs.flatMap(c => c.geom)
      o.ga = cs.flatMap(c => c.geom_approx)
      o.lat = cs.reduce((a, c) => a + c.lat, 0) / cs.length
      o.lng = cs.reduce((a, c) => a + c.lng, 0) / cs.length
      o.alat = cs.reduce((a, c) => a + c.lat_approx, 0) / cs.length
      o.alng = cs.reduce((a, c) => a + c.lng_approx, 0) / cs.length
      o.spRef = cs.some(c => /^GF-/.test(c.cle))
      o.sp = cs.reduce((a, c) => a + Number(c.surface_plan ? c.surface_plan : 0), 0)
      if (s && o.sp) {
        const r = o.sp / s
        if (r < 0.8 || r > 1.25) o.warn = 'surface plan ' + Math.round(o.sp).toLocaleString('fr-FR') + ' m² contre ' + Math.round(s).toLocaleString('fr-FR') + ' m² saisis'
      }
    } else {
      o.lat = gm[0]
      o.lng = gm[1]
    }
    o.zf = cs ? zoneMajoritaire(cs) : null
    if (!o.zf) o.zf = zoneVoisine(o.lat, o.lng, refs, t)
    out.push(o)
  })
  return out
}

function dataFor (m) {
  const all = buildTerrains()
  if (m === 'interne') return gfOn ? all.filter(t => withSold ? true : t.statut !== 'Vendu') : []
  // Versions prospect : uniquement les terrains au statut Disponible
  const base = all.filter(t => t.statut === 'Disponible')
  if (m === 'qualifie') return base.map(t => ({ key: t.key, id: t.id, q: t.q, zf: t.zf, z: t.z, s: t.s, pm: t.pm, pf: t.pf, g: t.g, lat: t.lat, lng: t.lng, pt: t.pt }))
  return base.map(t => GFCarte.versDecouverte(t))
}

function internRows (t) {
  return [['TF', t.tf], ['Statut', t.statut], ['Sourceur', t.sourceur], [t.spRef ? 'Surface du contour' : 'Surface plan CADGIS', t.sp ? Math.round(t.sp).toLocaleString('fr-FR') + ' m²' : ''], ['À vérifier', t.warn], ['Notes', t.notes], ['Infos MyMaps', t.mymaps, 'bloc']]
}

const sel = {
  has: k => FAV.has(String(k)),
  toggle: async k => { await favToggle(Number(k)) }
}

// ─── Couche MyMaps : dessins de l'ancienne carte sans terrain dans le CRM (vue Interne, admins et associés) ───
let MM = null
let mmLayer = null
let mmOn = false
const mmPolys = {}
const mmAllowed = () => typeof myRole !== 'undefined' && (myRole === 'admin' || myRole === 'associe')
const mmNum = v => Math.round(Number(v)).toLocaleString('fr-FR')

async function mmFetch () {
  const r = await fetch(SUPA_URL + '/rest/v1/mymaps_dessins?select=id,nom,note,couleur,zonage,surface,surface_dessin,prix,tf_cadgis,lat,lng,geom&terrain_id=is.null&order=id.asc&limit=3000', { headers: H() })
  if (!r.ok) throw new Error(await r.text())
  return r.json()
}
function mmLabel () {
  const el = document.getElementById('ch-mm-n')
  if (el) el.textContent = MM ? ' (' + MM.length.toLocaleString('fr-FR') + ')' : ''
}
function mmPopup (d) {
  const rows = [
    ['Surface du dessin', d.surface_dessin ? mmNum(d.surface_dessin) + ' m²' : ''],
    ['TF CADGIS à cet endroit', d.tf_cadgis],
    ['Prix lu dans la note', d.prix ? mmNum(d.prix) + ' DH/m²' : '']
  ].filter(r => r[1])
  return '<div class="mm-pop"><div class="mm-k">Ancienne carte MyMaps · hors CRM</div><b class="mm-n">' + esc(d.nom ? d.nom : 'Sans nom') + '</b>' +
    (d.note ? '<p>' + esc(d.note) + '</p>' : '') +
    rows.map(r => '<div class="mm-r"><span>' + r[0] + '</span><b>' + esc(r[1]) + '</b></div>').join('') +
    '<div class="mm-a"><button type="button" class="mm-b1" data-mm="' + d.id + '">Créer le terrain</button>' +
    '<a class="mm-b2" target="_blank" rel="noopener" href="https://www.google.com/maps?q=' + d.lat + ',' + d.lng + '">Google Maps</a></div></div>'
}
function mmDraw () {
  if (!api || !MM) return
  if (!api.map.getPane('mymaps')) api.map.createPane('mymaps').style.zIndex = 390
  if (mmLayer) api.map.removeLayer(mmLayer)
  mmLayer = L.layerGroup()
  MM.forEach(d => {
    const noir = d.couleur === '#000000'
    const poly = L.polygon(d.geom, { pane: 'mymaps', color: d.couleur, weight: 2, dashArray: '3 4', fillColor: d.couleur, fillOpacity: noir ? 0.35 : 0.22 })
    poly.bindPopup(() => mmPopup(d), { maxWidth: 300, minWidth: 230 })
    mmPolys[d.id] = poly
    mmLayer.addLayer(poly)
  })
  mmLayer.addTo(api.map)
}
async function mmSync () {
  if (!api) return
  const want = mmOn && mode === 'interne' && mmAllowed()
  if (!want) {
    if (mmLayer) { api.map.removeLayer(mmLayer)
      mmLayer = null }
    return
  }
  try {
    if (!MM) MM = await mmFetch()
    mmLabel()
    mmDraw()
  } catch (e) {
    mmOn = false
    const ck = document.getElementById('ch-mm')
    if (ck) ck.checked = false
    showNotif('Couche MyMaps indisponible : exécutez supabase/mymaps-couche.sql dans Supabase.', true)
  }
}
// ─── Couche Titres CF : titres de la base CASA GLOBAL raccrochés aux contours CADGIS (vue Interne, admins et associés) ───
let CF = null
let cfLayer = null
let cfLegend = null
let cfOn = false
const CF_CAT = {
  nu: { lib: 'Terrain nu probable', c: '#f2b134' },
  autre: { lib: 'Autre bien', c: '#4f8fd6' },
  copro: { lib: 'Copropriété', c: '#9b8bb4' },
  ann: { lib: 'Titre annulé', c: '#d0453a' }
}
const cfCat = d => d.ann ? 'ann' : (d.copro ? 'copro' : (d.lots > 0 ? 'copro' : (d.cons === '11' ? 'nu' : 'autre')))
const cfTf = cle => (cle.charAt(0) === 'R' ? 'Réq. ' : '') + cle.slice(1)

async function cfFetch () {
  const r = await fetch(SUPA_URL + '/rest/v1/rpc/cf_titres_couche', { method: 'POST', headers: H(), body: '{}' })
  if (!r.ok) throw new Error(await r.text())
  return r.json()
}
function cfLabel () {
  const el = document.getElementById('ch-cf-n')
  if (el) el.textContent = CF ? ' (' + CF.length.toLocaleString('fr-FR') + ')' : ''
}
function cfPopup (d) {
  const k = CF_CAT[cfCat(d)]
  const ec = d.st > 0 && d.sp > 0 ? Math.round(100 * (d.st - d.sp) / d.sp) : null
  const rows = [
    ['Surface du titre', d.st > 0 ? mmNum(d.st) + ' m²' : ''],
    ['Surface plan CADGIS', d.sp ? mmNum(d.sp) + ' m²' : ''],
    ['Écart titre et plan', ec === null ? '' : (ec > 0 ? '+' : '') + ec + ' %'],
    ['Code consistance', d.cons],
    ['Lots en copropriété', d.lots > 0 ? mmNum(d.lots) : ''],
    ['Dernier dépôt', d.depot],
    ['Zone CADGIS', d.zone]
  ].filter(r => r[1])
  return '<div class="mm-pop"><div class="mm-k"><span class="cf-dot" style="background:' + k.c + '"></span> Base CF CASA GLOBAL · ' + k.lib + '</div>' +
    '<b class="mm-n">TF ' + esc(cfTf(d.cle)) + '</b>' +
    (d.adr ? '<p dir="rtl">' + esc(d.adr) + '</p>' : '') +
    rows.map(r => '<div class="mm-r"><span>' + r[0] + '</span><b>' + esc(String(r[1])) + '</b></div>').join('') +
    '<div class="mm-a"><a class="mm-b2" target="_blank" rel="noopener" href="https://www.google.com/maps?q=' + d.lat + ',' + d.lng + '">Google Maps</a>' +
    '<button type="button" class="mm-b3" data-cf-del="' + esc(d.cle) + '">Retirer de la carte</button></div></div>'
}
// Retire un titre de la couche Titres CF (marqué masqué en base, réaffichable par un admin)
function cfRetirer (cle) {
  const d = CF ? CF.find(x => x.cle === cle) : null
  if (!d) return
  api.modal('<h3>Retirer ce titre de la carte ?</h3><p class="lk-m">Le titre TF ' + esc(cfTf(cle)) + ' disparaîtra de la couche Titres CF pour toute l\'équipe. Il reste dans la base et un admin peut le réafficher.</p>' +
    '<div class="gfc-acts"><button class="gfc-btn gfc-b3" data-m="close">Annuler</button><button class="gfc-btn gfc-b4" id="cf-del-go">Retirer</button></div>', (box, close) => {
    box.querySelector('#cf-del-go').addEventListener('click', async () => {
      try {
        const r = await fetch(SUPA_URL + '/rest/v1/rpc/cf_titre_masquer', { method: 'POST', headers: H(), body: JSON.stringify({ p_cle: cle }) })
        const res = r.ok ? await r.json() : { ok: false, raison: (await r.text()).slice(0, 120) }
        if (!res.ok) {
          showNotif('Retrait impossible : ' + res.raison, true)
          return
        }
        CF = CF.filter(x => x.cle !== cle)
        api.map.closePopup()
        if (cfLegend) { cfLegend.remove()
          cfLegend = null }
        cfDraw()
        cfLabel()
        if (typeof close === 'function') close()
        else box.querySelector('[data-m="close"]').click()
        showNotif('Titre TF ' + cfTf(cle) + ' retiré de la carte.')
      } catch (e) {
        showNotif('Retrait impossible : ' + e.message, true)
      }
    })
  })
}
function cfLegendAdd () {
  if (cfLegend) return
  cfLegend = L.control({ position: 'bottomleft' })
  cfLegend.onAdd = () => {
    const div = L.DomUtil.create('div', 'cf-leg')
    const n = {}
    CF.forEach(d => { const c = cfCat(d)
      n[c] = (n[c] ? n[c] : 0) + 1 })
    div.innerHTML = '<b>Titres CF</b>' + Object.keys(CF_CAT).map(c => '<div><span class="cf-dot" style="background:' + CF_CAT[c].c + '"></span> ' + CF_CAT[c].lib + ' (' + (n[c] ? n[c] : 0).toLocaleString('fr-FR') + ')</div>').join('')
    return div
  }
  cfLegend.addTo(api.map)
  cfLegPlace()
  if (!cfLegObs && typeof ResizeObserver !== 'undefined') {
    cfLegObs = new ResizeObserver(() => cfLegPlace())
    cfLegObs.observe(api.map.getContainer())
    document.querySelectorAll('.gfc-selbar, .gfc-bbar').forEach(el => cfLegObs.observe(el))
  }
}
// La légende se place juste au-dessus de la barre « Créer un lien prospect » quand elles se chevauchent
let cfLegObs = null
function cfLegPlace () {
  if (!cfLegend) return
  const leg = cfLegend.getContainer()
  if (!leg) return
  leg.style.marginBottom = ''
  const mr = api.map.getContainer().getBoundingClientRect()
  const lr = leg.getBoundingClientRect()
  let lift = 0
  document.querySelectorAll('.gfc-selbar, .gfc-bbar').forEach(el => {
    if (el.offsetParent === null) return
    const r = el.getBoundingClientRect()
    if (!r.height || r.top < mr.top + mr.height / 2) return
    if (r.right <= lr.left || r.left >= lr.right) return
    lift = Math.max(lift, lr.bottom - r.top + 8)
  })
  if (lift > 0) leg.style.marginBottom = (parseFloat(getComputedStyle(leg).marginBottom) + lift) + 'px'
}
function cfDraw () {
  if (!api) return
  if (!CF) return
  if (!api.map.getPane('cftitres')) api.map.createPane('cftitres').style.zIndex = 385
  if (cfLayer) api.map.removeLayer(cfLayer)
  const rd = L.canvas({ pane: 'cftitres', padding: 0.3 })
  cfLayer = L.layerGroup()
  CF.forEach(d => {
    if (!d.geom) return
    const cat = cfCat(d)
    const c = CF_CAT[cat].c
    const poly = L.polygon(d.geom, { renderer: rd, color: c, weight: cat === 'nu' ? 2 : 1, dashArray: cat === 'ann' ? '4 4' : null, fillColor: c, fillOpacity: cat === 'nu' ? 0.35 : 0.15 })
    poly.bindPopup(() => cfPopup(d), { maxWidth: 300, minWidth: 230 })
    poly.on('popupopen', e => {
      const b = e.popup.getElement() ? e.popup.getElement().querySelector('[data-cf-del]') : null
      if (b) b.addEventListener('click', () => cfRetirer(d.cle))
    })
    cfLayer.addLayer(poly)
  })
  cfLayer.addTo(api.map)
  cfLegendAdd()
}
function cfHide () {
  if (cfLayer) { api.map.removeLayer(cfLayer)
    cfLayer = null }
  if (cfLegend) { cfLegend.remove()
    cfLegend = null }
}
async function cfSync () {
  if (!api) return
  const want = cfOn && mode === 'interne' && mmAllowed()
  if (!want) { cfHide()
    return }
  try {
    if (!CF) CF = await cfFetch()
    cfLabel()
    cfDraw()
  } catch (e) {
    cfOn = false
    const ck = document.getElementById('ch-cf')
    if (ck) ck.checked = false
    showNotif('Couche Titres CF indisponible : la fonction cf_titres_couche est absente de Supabase.', true)
  }
}
function cfStyle () {
  const st = document.createElement('style')
  st.textContent = '.cf-dot{display:inline-block}.cf-dot{width:9px}.cf-dot{height:9px}.cf-dot{border-radius:50%}.cf-dot{vertical-align:middle}' +
    '.cf-leg{background:#fff}.cf-leg{padding:8px 10px}.cf-leg{border-radius:10px}.cf-leg{font:12px \'Inter Tight\',\'Inter\',system-ui,sans-serif}.cf-leg{color:#0a1410}.cf-leg{line-height:1.6}.cf-leg{box-shadow:0 1px 4px rgba(0,0,0,.2)}'
  document.head.appendChild(st)
}
cfStyle()

// Quartier du terrain du CRM le plus proche, proposé par défaut
function mmQuartier (d) {
  let best = null
  buildTerrains().forEach(t => {
    if (!t.q || t.lat == null) return
    const dd = (t.lat - d.lat) ** 2 + ((t.lng - d.lng) * 0.83) ** 2
    if (!best || dd < best[0]) best = [dd, t.q]
  })
  return best && best[0] < 0.0004 ? best[1] : ''
}
function mmCreate (id) {
  const d = (MM ? MM : []).find(x => String(x.id) === String(id))
  if (!d) return
  api.map.closePopup()
  const qs = [...new Set((state.terrains ? state.terrains : []).map(t => t.quartier ? t.quartier : t.localisation).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'))
  const info = (d.nom ? d.nom : '') + (d.note ? ' : ' + d.note : '')
  const v = x => String(x ?? '').replace(/"/g, '”')
  api.modal('<h3>Créer le terrain</h3><p class="lk-m">' + esc(info) + '</p>' +
    '<label>Quartier</label><input id="mm-q" list="mm-ql" value="' + v(mmQuartier(d)) + '" placeholder="Quartier ou commune"><datalist id="mm-ql">' + qs.map(q => '<option value="' + v(q) + '">').join('') + '</datalist>' +
    '<label>Zonage</label><input id="mm-z" value="' + v(d.zonage) + '">' +
    '<label>Superficie (m²)</label><input id="mm-s" type="number" min="0" value="' + v(d.surface ? d.surface : d.surface_dessin) + '">' +
    '<label>Prix au m² (DH)</label><input id="mm-p" type="number" min="0" value="' + v(d.prix) + '" placeholder="Laisser vide si inconnu">' +
    '<label>TF</label><input id="mm-tf" value="' + v(d.tf_cadgis) + '" placeholder="Titre foncier">' +
    '<p class="lk-m">Le terrain est créé au statut « À qualifier ». Le dessin devient son contour sur la carte et sa note va dans la ligne Infos MyMaps.</p>' +
    '<p id="mm-err" class="lk-m" style="color:#b3261e"></p>' +
    '<div class="gfc-acts"><button class="gfc-btn gfc-b3" data-m="close">Annuler</button><button class="gfc-btn gfc-b4" id="mm-go">Créer le terrain</button></div>', (box, close) => {
    const err = box.querySelector('#mm-err')
    const go = box.querySelector('#mm-go')
    go.addEventListener('click', async () => {
      const q0 = box.querySelector('#mm-q').value.trim()
      const q = typeof normQuartier === 'function' && q0 ? normQuartier(q0) : q0
      const sup = parseFloat(box.querySelector('#mm-s').value)
      const prix = parseFloat(box.querySelector('#mm-p').value)
      if (!q || !sup) { err.textContent = 'Le quartier et la superficie sont obligatoires.'
        return }
      go.disabled = true
      go.textContent = 'Création…'
      const terrain = {
        localisation: q, quartier: q, urba: box.querySelector('#mm-z').value.trim(), superficie: sup, prix: prix ? prix : null,
        usage: 'Mixte', statut: 'À qualifier', tf: box.querySelector('#mm-tf').value.trim(), statut_juridique: 'Non renseigné',
        google_map: 'https://www.google.com/maps?q=' + d.lat + ',' + d.lng, mymaps: info,
        sourceur: typeof currentAssocie !== 'undefined' && currentAssocie ? currentAssocie : 'Équipe',
        date_sourcing: new Date().toLocaleDateString('fr-FR')
      }
      try {
        const r = await fetch(SUPA_URL + '/rest/v1/terrains', { method: 'POST', headers: H({ Prefer: 'return=representation' }), body: JSON.stringify(terrain) })
        if (!r.ok) throw new Error((await r.text()).slice(0, 200))
        const row = (await r.json())[0]
        const l = await fetch(SUPA_URL + '/rest/v1/rpc/mymaps_lier_terrain', { method: 'POST', headers: H(), body: JSON.stringify({ p_dessin: d.id, p_terrain: row.id }) })
        const lj = l.ok ? await l.json() : { ok: false, raison: (await l.text()).slice(0, 160) }
        state.terrains.push({
          id: row.id, localisation: row.localisation ? row.localisation : q, quartier: row.quartier ? row.quartier : q, urba: terrain.urba,
          superficie: sup, prix: terrain.prix, forfait: null, tf: terrain.tf, usage: terrain.usage, statut: terrain.statut,
          statut_juridique: terrain.statut_juridique, notes: '', commentaire: '', mymaps: info, sourceur: terrain.sourceur,
          dateSourcing: terrain.date_sourcing, daysOld: 0, googleMap: terrain.google_map, ref: row.ref ? row.ref : ''
        })
        if (typeof logActivity === 'function') { try { await logActivity('Ajout terrain', 'terrain', row.id, q, 'Depuis la couche MyMaps') } catch (e) { /* journal facultatif */ } }
        if (lj && lj.ok) {
          MM = MM.filter(x => x.id !== d.id)
          if (mmPolys[d.id] && mmLayer) mmLayer.removeLayer(mmPolys[d.id])
          mmLabel()
          try { CONTOURS = await fetchContours() } catch (e) { /* le contour apparaîtra au prochain chargement */ }
        }
        api.setData(mode, dataFor(mode))
        close()
        showNotif(lj && lj.ok ? 'Terrain ' + (row.ref ? row.ref : '') + ' créé avec son contour' : 'Terrain ' + (row.ref ? row.ref : '') + ' créé, mais le dessin n\'a pas pu être rattaché : ' + (lj && lj.raison ? lj.raison : 'erreur'), !(lj && lj.ok))
      } catch (e) {
        go.disabled = false
        go.textContent = 'Créer le terrain'
        err.textContent = 'Création impossible : ' + e.message
      }
    })
  })
}
document.addEventListener('click', e => {
  const b = e.target.closest ? e.target.closest('[data-mm]') : null
  if (b) mmCreate(b.dataset.mm)
})
function mmStyle () {
  const st = document.createElement('style')
  st.textContent = '.mm-pop{font-family:\'Inter Tight\',\'Inter\',system-ui,sans-serif;font-size:13px;color:#0a1410;line-height:1.4}' +
    '.mm-k{font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:#6b7f73;margin-bottom:3px}.mm-n{display:block;font-size:15px}' +
    '.mm-pop p{margin:5px 0 8px;white-space:pre-wrap;overflow-wrap:anywhere}.mm-r{display:flex;justify-content:space-between;gap:10px;padding:2px 0}.mm-r span{color:#4f6a5c}' +
    '.mm-a{display:flex;gap:8px;margin-top:10px}.mm-a>*{flex:1;text-align:center;border-radius:999px;padding:8px 10px;font-weight:600;font-size:12.5px;font-family:inherit;cursor:pointer;text-decoration:none}' +
    '.mm-b3{background:#fbe9e7;color:#b3261e;border:0}.mm-b1{background:#0a1410;color:#7ee0a4;border:0}.mm-b2{background:#e6f2ea;color:#0a1410 !important;border:0}'
  document.head.appendChild(st)
}
mmStyle()

function header () {
  const host = document.getElementById('carte-head')
  const isAdmin = typeof myRole !== 'undefined' && myRole === 'admin'
  host.innerHTML = '<div class="ch-seg">' +
    [['interne', 'Interne'], ['qualifie', 'Qualifié'], ['decouverte', 'Découverte']].map(([k, l]) => '<button data-m="' + k + '" class="' + (mode === k ? 'on' : '') + '">' + l + '</button>').join('') + '</div>' +
    (mode === 'interne' ? (mmAllowed() ? '<label class="ch-ck"><input type="checkbox" id="ch-gf"' + (gfOn ? ' checked' : '') + '> Greenfield</label>' + '<label class="ch-ck"><input type="checkbox" id="ch-mm"' + (mmOn ? ' checked' : '') + '> MyMaps<span id="ch-mm-n">' + (MM ? ' (' + MM.length.toLocaleString('fr-FR') + ')' : '') + '</span></label>' + '<label class="ch-ck"><input type="checkbox" id="ch-cf"' + (cfOn ? ' checked' : '') + '> Titres CF<span id="ch-cf-n">' + (CF ? ' (' + CF.length.toLocaleString('fr-FR') + ')' : '') + '</span></label>' : '') + '<label class="ch-ck"><input type="checkbox" id="ch-sold"' + (withSold ? ' checked' : '') + '> Vendus</label>' : '<span class="ch-hint"><span class="ch-lg">Aperçu de ce que voit le prospect</span><span class="ch-sm">Vue prospect</span></span>') +
    '<span class="ch-sp"></span>' +
    '<button class="ch-btn" id="ch-links"><span class="ch-lg">Liens envoyés</span><span class="ch-sm">Liens</span><span id="ch-badge"></span></button>' +
    (isAdmin ? '<button class="ch-btn" id="ch-import">Importer les contours</button><input type="file" id="ch-file" accept=".json,.gz" hidden>' : '')
  host.querySelectorAll('[data-m]').forEach(b => b.addEventListener('click', () => {
    mode = b.dataset.m
    header()
    api.setData(mode, dataFor(mode))
    mmSync()
    cfSync()
  }))
  const mmck = document.getElementById('ch-mm')
  if (mmck) mmck.addEventListener('change', () => {
    mmOn = mmck.checked
    mmSync()
  })
  const gfck = document.getElementById('ch-gf')
  if (gfck) gfck.addEventListener('change', () => {
    gfOn = gfck.checked
    api.setData(mode, dataFor(mode))
  })
  const cfck = document.getElementById('ch-cf')
  if (cfck) cfck.addEventListener('change', () => {
    cfOn = cfck.checked
    cfSync()
  })
  const sold = document.getElementById('ch-sold')
  if (sold) sold.addEventListener('change', () => {
    withSold = sold.checked
    api.setData(mode, dataFor(mode))
  })
  document.getElementById('ch-links').addEventListener('click', linksPanel)
  if (isAdmin) {
    document.getElementById('ch-import').addEventListener('click', () => document.getElementById('ch-file').click())
    document.getElementById('ch-file').addEventListener('change', e => importContours(e.target.files[0]))
  }
  refreshBadge()
}

async function refreshBadge () {
  try {
    const r = await fetch(SUPA_URL + '/rest/v1/carte_retours?select=id&traite=eq.false', { headers: H() })
    const rows = r.ok ? await r.json() : []
    const b = document.getElementById('ch-badge')
    if (b) b.innerHTML = rows.length ? '<span class="ch-lg"> · ' + rows.length + ' sélection' + (rows.length > 1 ? 's' : '') + ' reçue' + (rows.length > 1 ? 's' : '') + '</span><b class="ch-dot">' + rows.length + '</b>' : ''
  } catch (e) { /* table absente */ }
}

const DUREES = [['48', '48 heures'], ['168', '7 jours'], ['720', '30 jours']]
function linkUrl (token) { return location.origin + '/carte/' + token }

function achLabel (a) {
  return a.nom + (a.contact ? ' · ' + a.contact : '') + (a.type ? ' · ' + a.type : '')
}
function normTel (t) {
  const d = String(t ?? '').replace(/[^0-9]/g, '')
  if (!d) return ''
  if (d.startsWith('212')) return d
  if (d.startsWith('0')) return '212' + d.slice(1)
  return d
}

// Terrains que le sourceur peut mettre dans un lien : localisables sur la carte et non vendus
function lienCandidats () {
  return buildTerrains().filter(t => t.statut !== 'Vendu')
}
function lienTxt (t) {
  return [t.id, t.q, t.z, t.tf, t.s ? Math.round(t.s) + ' m²' : '', t.statut].filter(Boolean).join(' ').toLowerCase()
}
function lienLigne (t) {
  const bits = [t.q, t.s ? Math.round(t.s).toLocaleString('fr-FR') + ' m²' : '', t.z, t.pm ? Math.round(t.pm).toLocaleString('fr-FR') + ' DH/m²' : ''].filter(Boolean)
  return '<b>' + esc(t.id) + '</b>' + (bits.length ? ' <span class="lk-m">' + esc(bits.join(', ')) + '</span>' : '') +
    (t.statut !== 'Disponible' ? ' <span class="lk-st">' + esc(t.statut ? t.statut : 'Sans statut') + '</span>' : '')
}

function createLink (selected, presetId) {
  const cands = lienCandidats()
  const byKey = {}
  cands.forEach(t => { byKey[t.key] = t })
  // La sélection du lien est propre à cette fenêtre : elle part de la sélection de la carte, sans modifier les favoris
  const pick = new Set((selected ? selected : []).map(t => String(t.key)).filter(k => byKey[k]))
  const defV = mode === 'decouverte' ? 'decouverte' : 'qualifie'
  const achs = (state.acheteurs ? state.acheteurs : []).filter(a => a.nom).sort((a, b) => a.nom.localeCompare(b.nom, 'fr'))
  let chosen = presetId ? achs.find(a => String(a.id) === String(presetId)) : null
  api.modal('<h3>Lien temporaire pour un promoteur</h3>' +
    '<label>Promoteur (obligatoire)</label><input id="lk-q" placeholder="Rechercher un promoteur ou un contact" autocomplete="off">' +
    '<div id="lk-list" class="lk-list"></div><div id="lk-ch" class="lk-ch"></div>' +
    '<label>Version</label><select id="lk-v"><option value="decouverte"' + (defV === 'decouverte' ? ' selected' : '') + '>Découverte (formes et prix approximatifs)</option><option value="qualifie"' + (defV === 'qualifie' ? ' selected' : '') + '>Acheteur qualifié (contours exacts, sans TF)</option></select>' +
    '<label>Terrains</label><select id="lk-t"><option value="sel">Une sélection de terrains</option><option value="all">Tous les terrains disponibles</option><option value="crm">Tous les terrains du CRM (hors vendus)</option></select>' +
    '<p id="lk-crm" class="lk-m lk-warn" style="display:none"></p>' +
    '<div id="lk-tp" class="lk-tp">' +
      '<div class="lk-tp-h"><span id="lk-tn"></span><button type="button" class="gfc-link" id="lk-tclr">Tout retirer</button></div>' +
      '<div id="lk-tsel" class="lk-tsel"></div>' +
      '<input id="lk-tq" placeholder="Ajouter un terrain : référence, quartier, TF, zonage" autocomplete="off">' +
      '<div id="lk-tres" class="lk-list lk-tres"></div>' +
      '<p class="lk-m">Seuls les terrains localisables sur la carte et non vendus peuvent être ajoutés.</p>' +
      '<p id="lk-w" class="lk-m lk-warn"></p>' +
    '</div>' +
    '<label>Durée de validité</label><select id="lk-d">' + DUREES.map(([v, l]) => '<option value="' + v + '"' + (v === '168' ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>' +
    '<label>Note interne (facultatif)</label><input id="lk-n">' +
    '<div class="gfc-acts"><button class="gfc-btn gfc-b3" data-m="close">Annuler</button><button class="gfc-btn gfc-b4" id="lk-go">Créer le lien</button></div>', (box, close) => {
    const tSel = box.querySelector('#lk-t')
    const tp = box.querySelector('#lk-tp')
    const tq = box.querySelector('#lk-tq')
    const tres = box.querySelector('#lk-tres')
    const tsel = box.querySelector('#lk-tsel')
    const drawPick = () => {
      const keys = [...pick]
      const n = keys.length
      box.querySelector('#lk-tn').textContent = n ? n + ' terrain' + (n > 1 ? 's' : '') + ' dans le lien' : 'Aucun terrain choisi'
      box.querySelector('#lk-tclr').style.display = n ? '' : 'none'
      tsel.innerHTML = keys.map(k => '<span class="lk-tc">' + esc(byKey[k].id) + '<button type="button" data-rm="' + k + '" aria-label="Retirer ' + esc(byKey[k].id) + '">✕</button></span>').join('')
      tsel.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => {
        pick.delete(b.dataset.rm)
        drawPick()
        drawRes()
      }))
      const nd = keys.filter(k => byKey[k].statut !== 'Disponible').length
      const w = box.querySelector('#lk-w')
      w.textContent = nd ? nd + ' terrain' + (nd > 1 ? 's' : '') + ' de la sélection ne ' + (nd > 1 ? 'sont' : 'est') + ' pas au statut Disponible : ' + (nd > 1 ? 'ils seront' : 'il sera') + ' quand même visible' + (nd > 1 ? 's' : '') + ' par le promoteur.' : ''
      w.style.display = nd ? '' : 'none'
    }
    const drawRes = () => {
      const v = tq.value.trim().toLowerCase()
      const words = v.split(/\s+/).filter(Boolean)
      const pool = cands.filter(t => !pick.has(t.key)).filter(t => words.length ? words.every(w => lienTxt(t).includes(w)) : t.statut === 'Disponible')
      pool.sort((a, b) => String(a.id).localeCompare(String(b.id), 'fr', { numeric: true }))
      const m = pool.slice(0, 30)
      tres.innerHTML = m.length ? m.map(t => '<button type="button" data-k="' + t.key + '"><i>+</i> ' + lienLigne(t) + '</button>').join('') +
        (pool.length > m.length ? '<div class="lk-m">' + (pool.length - m.length) + ' autres résultats : précisez la recherche.</div>' : '') : '<div class="lk-m">Aucun terrain trouvé.</div>'
      tres.querySelectorAll('[data-k]').forEach(b => b.addEventListener('click', () => {
        pick.add(b.dataset.k)
        drawPick()
        drawRes()
      }))
    }
    tq.addEventListener('input', drawRes)
    box.querySelector('#lk-tclr').addEventListener('click', () => {
      pick.clear()
      drawPick()
      drawRes()
    })
    const crmInfo = box.querySelector('#lk-crm')
    const nCrm = cands.length
    const nCrmNd = cands.filter(t => t.statut !== 'Disponible').length
    crmInfo.textContent = nCrm + ' terrains localisables et non vendus seront visibles par le promoteur, dont ' + nCrmNd + ' qui ne sont pas au statut Disponible (À qualifier, Contact établi…). Les terrains ajoutés ou vendus plus tard suivent automatiquement.'
    tSel.addEventListener('change', () => {
      tp.style.display = tSel.value === 'sel' ? '' : 'none'
      crmInfo.style.display = tSel.value === 'crm' ? '' : 'none'
    })
    drawPick()
    drawRes()
    const q = box.querySelector('#lk-q')
    const list = box.querySelector('#lk-list')
    const ch = box.querySelector('#lk-ch')
    const showChosen = () => {
      ch.innerHTML = chosen ? 'Lien personnalisé pour <b>' + esc(chosen.nom) + '</b>' + (chosen.telephone ? ' · ' + esc(chosen.telephone) : '') + ' <button class="gfc-link" id="lk-chg">changer</button>' : ''
      list.style.display = chosen ? 'none' : 'block'
      q.style.display = chosen ? 'none' : 'block'
      const chg = box.querySelector('#lk-chg')
      if (chg) chg.addEventListener('click', () => {
        chosen = null
        showChosen()
        q.focus()
      })
    }
    const draw = () => {
      const v = q.value.trim().toLowerCase()
      const m = achs.filter(a => v ? achLabel(a).toLowerCase().includes(v) : true).slice(0, 8)
      list.innerHTML = m.length ? m.map(a => '<button type="button" data-a="' + a.id + '">' + esc(achLabel(a)) + '</button>').join('') : '<div class="lk-m">Aucun promoteur trouvé. Créez-le d\'abord dans la page Promoteurs.</div>'
      list.querySelectorAll('[data-a]').forEach(b => b.addEventListener('click', () => {
        chosen = achs.find(a => String(a.id) === b.dataset.a)
        showChosen()
      }))
    }
    q.addEventListener('input', draw)
    draw()
    showChosen()
    box.querySelector('#lk-go').addEventListener('click', async () => {
      if (!chosen) {
        showNotif('Choisissez le promoteur destinataire du lien.', true)
        q.focus()
        return
      }
      const ids = tSel.value === 'sel' ? [...pick].map(Number) : null
      if (ids && !ids.length) {
        showNotif('Ajoutez au moins un terrain à la sélection, ou choisissez Tous les terrains disponibles.', true)
        tq.focus()
        return
      }
      const body = {
        version: box.querySelector('#lk-v').value,
        terrain_ids: ids,
        perimetre: tSel.value === 'crm' ? 'crm' : 'disponible',
        prospect: chosen.nom,
        acheteur_id: chosen.id,
        note: box.querySelector('#lk-n').value.trim() ? box.querySelector('#lk-n').value.trim() : null,
        expire_le: new Date(Date.now() + Number(box.querySelector('#lk-d').value) * 3600e3).toISOString()
      }
      const r = await fetch(SUPA_URL + '/rest/v1/carte_liens', { method: 'POST', headers: H({ Prefer: 'return=representation' }), body: JSON.stringify(body) })
      if (!r.ok) {
        showNotif('Création du lien impossible : ' + (await r.text()).slice(0, 120), true)
        return
      }
      const row = (await r.json())[0]
      // Les terrains envoyés apparaissent sur la fiche du promoteur comme « Envoyé » (sans écraser une réponse existante)
      if (ids && ids.length) {
        const now = new Date().toISOString()
        const rows = ids.map(id => ({ acheteur_id: chosen.id, terrain_id: id, statut: 'envoye', canal: 'Lien carte', envoye_par: typeof currentAssocie !== 'undefined' ? currentAssocie : null, teaser_envoye_le: now, updated_at: now }))
        try {
          await fetch(SUPA_URL + '/rest/v1/acheteur_terrain_reponses?on_conflict=acheteur_id,terrain_id', { method: 'POST', headers: H({ Prefer: 'resolution=ignore-duplicates,return=minimal' }), body: JSON.stringify(rows) })
          if (typeof prLoadExtras === 'function') await prLoadExtras()
        } catch (e) { /* fiche promoteur mise à jour au prochain chargement */ }
      }
      if (typeof logActivity === 'function') logActivity('Lien carte envoyé', 'acheteur', chosen.id, chosen.nom, (ids ? ids.length + ' terrain(s)' : tSel.value === 'crm' ? 'tous les terrains du CRM hors vendus' : 'tous les terrains disponibles') + ', version ' + body.version)
      showLink(row, box, chosen)
    })
  })
}

function waText (row) {
  const d = new Date(row.expire_le).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })
  return 'Bonjour' + (row.prospect ? ' ' + row.prospect : '') + ', voici votre sélection de terrains sur Greenfield Atlas : ' + linkUrl(row.token) + ' (lien valable jusqu\'au ' + d + ').'
}

function showLink (row, box, ach) {
  const url = linkUrl(row.token)
  box.innerHTML = '<h3>Lien créé</h3><p style="font-size:13px;color:#4f6a5c">Valable jusqu\'au ' + new Date(row.expire_le).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' }) + '. Version ' + (row.version === 'qualifie' ? 'acheteur qualifié' : 'découverte') + '.</p>' +
    '<input id="lk-url" readonly value="' + esc(url) + '">' +
    '<div class="gfc-acts"><button class="gfc-btn gfc-b3" id="lk-copy">Copier</button><a class="gfc-btn gfc-b1" target="_blank" rel="noopener" href="https://wa.me/' + (ach && normTel(ach.telephone) ? normTel(ach.telephone) : '') + '?text=' + encodeURIComponent(waText(row)) + '">WhatsApp' + (ach && normTel(ach.telephone) ? ' ' + esc(ach.nom.split(' ')[0]) : '') + '</a><button class="gfc-btn gfc-b4" data-m="close">Fermer</button></div>'
  box.querySelector('[data-m="close"]').addEventListener('click', () => box.parentElement.classList.remove('on'))
  box.querySelector('#lk-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(url)
      showNotif('Lien copié')
    } catch (e) {
      box.querySelector('#lk-url').select()
    }
  })
}

// Gestion des liens envoyés : onglets Liens et Sélections reçues, filtres par état, recherche,
// annulation (le lien cesse de fonctionner, réactivable), suppression définitive, ménage groupé.
const LK = { tab: null, filtre: null, q: '', links: [], rets: [] }
function lkEtat (l) {
  if (l.revoque) return 'annule'
  return new Date(l.expire_le).getTime() < Date.now() ? 'expire' : 'actif'
}
function lkReste (l) {
  const j = Math.ceil((new Date(l.expire_le).getTime() - Date.now()) / 864e5)
  return j <= 1 ? 'expire dans moins de 24 h' : 'expire dans ' + j + ' jours'
}
function lkDate (d, heure) {
  return new Date(d).toLocaleString('fr-FR', heure ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', year: 'numeric' })
}
async function linksPanel () {
  const [lr, rr] = await Promise.all([
    fetch(SUPA_URL + '/rest/v1/carte_liens?select=*&order=cree_le.desc&limit=300', { headers: H() }),
    fetch(SUPA_URL + '/rest/v1/carte_retours?select=*&order=cree_le.desc&limit=100', { headers: H() })
  ])
  if (!lr.ok) {
    api.modal('<h3>Liens envoyés</h3><p class="lk-m">La liste des liens est indisponible pour le moment. Rechargez la page, puis réessayez.</p><div class="gfc-acts"><button class="gfc-btn gfc-b4" data-m="close">Fermer</button></div>')
    return
  }
  LK.links = await lr.json()
  LK.rets = rr.ok ? await rr.json() : []
  if (!LK.tab) LK.tab = LK.rets.some(x => !x.traite) ? 'rets' : 'liens'
  if (!LK.filtre) LK.filtre = LK.links.some(l => lkEtat(l) === 'actif') ? 'actif' : 'tous'
  lkDraw()
}
function lkRowLien (l) {
  const et = lkEtat(l)
  const nb = l.terrain_ids ? l.terrain_ids.length + ' terrain' + (l.terrain_ids.length > 1 ? 's' : '') : l.perimetre === 'crm' ? 'Tous les terrains du CRM' : 'Tous les terrains disponibles'
  const chip = et === 'actif' ? 'Actif, ' + lkReste(l) : et === 'expire' ? 'Expiré le ' + lkDate(l.expire_le) : 'Annulé'
  const vues = l.vues ? l.vues + ' ouverture' + (l.vues > 1 ? 's' : '') + ', la dernière le ' + lkDate(l.derniere_vue, true) : 'Jamais ouvert'
  const nret = LK.rets.filter(x => x.lien_id === l.id).length
  const btn = (k, t, cls) => '<button type="button" class="' + (cls ? cls : '') + '" data-' + k + '="' + l.id + '">' + t + '</button>'
  let acts = ''
  if (et === 'actif') acts += btn('copy', 'Copier') + btn('wa', 'WhatsApp') + btn('ext', 'Prolonger de 7 j') + btn('rev', 'Annuler')
  if (et === 'expire') acts += btn('ext', 'Réactiver 7 j')
  if (et === 'annule') acts += btn('react', 'Réactiver')
  if (l.acheteur_id) acts += btn('fiche', 'Fiche promoteur')
  acts += btn('del', 'Supprimer', 'lk-del')
  return '<div class="lk-card lk-' + et + '">' +
    '<div class="lk-top"><b>' + esc(l.prospect ? l.prospect : 'Sans nom') + '</b><span class="lk-chip">' + chip + '</span></div>' +
    '<div class="lk-m">' + (l.version === 'qualifie' ? 'Acheteur qualifié' : 'Découverte') + ', ' + nb + (nret ? ', ' + nret + ' sélection' + (nret > 1 ? 's' : '') + ' reçue' + (nret > 1 ? 's' : '') : '') + '</div>' +
    '<div class="lk-m">' + vues + '. Créé le ' + lkDate(l.cree_le) + (l.cree_par ? ' par ' + esc(l.cree_par) : '') + '.</div>' +
    (l.note ? '<div class="lk-m lk-note">' + esc(l.note) + '</div>' : '') +
    '<div class="lk-acts">' + acts + '</div></div>'
}
function lkRowRet (x) {
  const l = LK.links.find(k => k.id === x.lien_id)
  return '<div class="lk-card' + (x.traite ? ' lk-done' : ' lk-actif') + '">' +
    '<div class="lk-top"><b>' + esc(x.nom ? x.nom : (l && l.prospect ? l.prospect : 'Prospect')) + '</b><span class="lk-chip">' + (x.traite ? 'Traitée' : 'À traiter') + '</span></div>' +
    '<div class="lk-m">' + lkDate(x.cree_le, true) + (x.telephone ? ', ' + esc(x.telephone) : '') + (l && l.prospect ? ', lien envoyé à ' + esc(l.prospect) : '') + '</div>' +
    '<div class="lk-m">' + x.refs.length + ' terrain' + (x.refs.length > 1 ? 's' : '') + ' : ' + esc(x.refs.join(', ')) + '</div>' +
    (x.message ? '<div class="lk-m lk-note">« ' + esc(x.message) + ' »</div>' : '') +
    '<div class="lk-acts">' + (l && l.acheteur_id ? '<button type="button" data-fiche="' + l.id + '">Fiche promoteur</button>' : '') +
    (x.traite ? '' : '<button type="button" data-done="' + x.id + '">Marquer comme traitée</button>') + '</div></div>'
}
function lkDraw () {
  const nb = { actif: 0, expire: 0, annule: 0 }
  LK.links.forEach(l => { nb[lkEtat(l)]++ })
  const aTraiter = LK.rets.filter(x => !x.traite).length
  const q = LK.q.trim().toLowerCase()
  const vis = LK.links.filter(l => LK.filtre === 'tous' ? true : lkEtat(l) === LK.filtre)
    .filter(l => q ? [l.prospect, l.note, l.cree_par].join(' ').toLowerCase().includes(q) : true)
  const morts = nb.expire + nb.annule
  const fl = [['actif', 'Actifs', nb.actif], ['expire', 'Expirés', nb.expire], ['annule', 'Annulés', nb.annule], ['tous', 'Tous', LK.links.length]]
  let h = '<div class="lk-pan"><h3>Liens envoyés</h3>' +
    '<div class="lk-tabs" role="tablist">' +
      '<button type="button" role="tab" data-tab="liens" class="' + (LK.tab === 'liens' ? 'on' : '') + '">Liens (' + LK.links.length + ')</button>' +
      '<button type="button" role="tab" data-tab="rets" class="' + (LK.tab === 'rets' ? 'on' : '') + '">Sélections reçues (' + LK.rets.length + ')' + (aTraiter ? '<i>' + aTraiter + '</i>' : '') + '</button></div>'
  if (LK.tab === 'liens') {
    h += '<div class="lk-filtres">' + fl.map(f => '<button type="button" data-f="' + f[0] + '" class="' + (LK.filtre === f[0] ? 'on' : '') + '">' + f[1] + ' ' + f[2] + '</button>').join('') + '</div>' +
      (LK.links.length > 6 ? '<input id="lk-find" type="search" placeholder="Chercher un promoteur" value="' + esc(LK.q) + '" autocomplete="off">' : '') +
      (vis.length ? vis.map(lkRowLien).join('') : '<p class="lk-m lk-vide">' + (LK.links.length ? 'Aucun lien dans cette liste.' : 'Aucun lien envoyé pour le moment. Sélectionnez des terrains sur la carte, puis créez un lien pour un promoteur.') + '</p>') +
      (morts && LK.filtre !== 'actif' ? '<button type="button" class="lk-menage" id="lk-menage">Supprimer les ' + morts + ' lien' + (morts > 1 ? 's' : '') + ' expiré' + (morts > 1 ? 's' : '') + ' ou annulé' + (morts > 1 ? 's' : '') + '</button>' : '')
  } else {
    h += LK.rets.length ? LK.rets.map(lkRowRet).join('') : '<p class="lk-m lk-vide">Aucune sélection reçue pour le moment. Quand un promoteur renvoie sa sélection depuis un lien, elle arrive ici.</p>'
  }
  h += '<div class="gfc-acts"><button class="gfc-btn gfc-b4" data-m="close">Fermer</button></div></div>'
  api.modal(h, lkWire)
}
function lkWire (box) {
  const on = (k, fn) => box.querySelectorAll('[data-' + k + ']').forEach(b => b.addEventListener('click', () => fn(b.getAttribute('data-' + k), b)))
  const lien = id => LK.links.find(k => String(k.id) === String(id))
  const nom = l => l.prospect ? l.prospect : 'ce promoteur'
  const send = async (method, table, filtre, body) => {
    const r = await fetch(SUPA_URL + '/rest/v1/' + table + '?' + filtre, { method: method, headers: H({ Prefer: 'return=representation' }), body: body ? JSON.stringify(body) : undefined })
    const rows = r.ok ? await r.json() : []
    return rows.length
  }
  const refresh = () => {
    linksPanel()
    refreshBadge()
  }
  on('tab', v => {
    LK.tab = v
    lkDraw()
  })
  on('f', v => {
    LK.filtre = v
    lkDraw()
  })
  const find = box.querySelector('#lk-find')
  if (find) {
    find.addEventListener('input', () => {
      LK.q = find.value
      lkDraw()
      const f2 = document.getElementById('lk-find')
      if (f2) {
        f2.focus()
        f2.setSelectionRange(f2.value.length, f2.value.length)
      }
    })
  }
  on('copy', async id => {
    const url = linkUrl(lien(id).token)
    try {
      await navigator.clipboard.writeText(url)
      showNotif('Lien copié')
    } catch (e) { showNotif(url) }
  })
  on('wa', id => {
    const l = lien(id)
    const a = (state.acheteurs ? state.acheteurs : []).find(x => String(x.id) === String(l.acheteur_id))
    const tel = a && normTel(a.telephone) ? normTel(a.telephone) : ''
    window.open('https://wa.me/' + tel + '?text=' + encodeURIComponent(waText(l)), '_blank', 'noopener')
  })
  on('ext', async id => {
    const l = lien(id)
    const from = Math.max(Date.now(), new Date(l.expire_le).getTime())
    const n = await send('PATCH', 'carte_liens', 'id=eq.' + l.id, { expire_le: new Date(from + 7 * 864e5).toISOString(), revoque: false })
    showNotif(n ? 'Lien valable jusqu\'au ' + lkDate(from + 7 * 864e5) : 'Modification refusée : ce lien a été créé par quelqu\'un d\'autre.', !n)
    refresh()
  })
  on('react', async id => {
    const l = lien(id)
    const expire = new Date(l.expire_le).getTime() < Date.now()
    const body = expire ? { revoque: false, expire_le: new Date(Date.now() + 7 * 864e5).toISOString() } : { revoque: false }
    const n = await send('PATCH', 'carte_liens', 'id=eq.' + l.id, body)
    showNotif(n ? 'Lien réactivé' + (expire ? ' pour 7 jours' : '') : 'Modification refusée : ce lien a été créé par quelqu\'un d\'autre.', !n)
    refresh()
  })
  on('rev', async id => {
    const l = lien(id)
    if (!confirm('Annuler le lien envoyé à ' + nom(l) + ' ?\n\nIl cessera de fonctionner tout de suite. Vous pourrez le réactiver plus tard.')) return
    const n = await send('PATCH', 'carte_liens', 'id=eq.' + l.id, { revoque: true })
    showNotif(n ? 'Lien annulé' : 'Annulation refusée : ce lien a été créé par quelqu\'un d\'autre.', !n)
    refresh()
  })
  on('del', async id => {
    const l = lien(id)
    const nret = LK.rets.filter(x => x.lien_id === l.id).length
    const actif = lkEtat(l) === 'actif'
    if (!confirm('Supprimer définitivement le lien envoyé à ' + nom(l) + ' ?\n\n' +
      (actif ? 'Il est encore actif : il cessera de fonctionner tout de suite. ' : '') +
      (nret ? 'La sélection reçue par ce lien sera retirée de la liste. Les terrains restent en Intéressé sur la fiche du promoteur. ' : '') +
      'Cette suppression ne peut pas être annulée.')) return
    const n = await send('DELETE', 'carte_liens', 'id=eq.' + l.id)
    showNotif(n ? 'Lien supprimé' : 'Suppression refusée : ce lien a été créé par quelqu\'un d\'autre.', !n)
    refresh()
  })
  const men = box.querySelector('#lk-menage')
  if (men) {
    men.addEventListener('click', async () => {
      const ids = LK.links.filter(l => lkEtat(l) !== 'actif').map(l => l.id)
      const nret = LK.rets.filter(x => ids.includes(x.lien_id)).length
      if (!confirm('Supprimer définitivement ' + ids.length + ' lien' + (ids.length > 1 ? 's' : '') + ' expiré' + (ids.length > 1 ? 's' : '') + ' ou annulé' + (ids.length > 1 ? 's' : '') + ' ?\n\n' +
        (nret ? nret + ' sélection' + (nret > 1 ? 's' : '') + ' reçue' + (nret > 1 ? 's' : '') + ' par ces liens ' + (nret > 1 ? 'seront retirées' : 'sera retirée') + ' de la liste. Les terrains restent en Intéressé sur les fiches des promoteurs. ' : '') +
        'Les liens actifs ne sont pas touchés. Cette suppression ne peut pas être annulée.')) return
      const n = await send('DELETE', 'carte_liens', 'id=in.(' + ids.join(',') + ')')
      showNotif(n ? n + ' lien' + (n > 1 ? 's' : '') + ' supprimé' + (n > 1 ? 's' : '') : 'Suppression refusée.', !n)
      LK.filtre = null
      refresh()
    })
  }
  on('done', async id => {
    await send('PATCH', 'carte_retours', 'id=eq.' + id, { traite: true })
    refresh()
  })
  on('fiche', async id => {
    const l = lien(id)
    box.parentElement.classList.remove('on')
    if (typeof prLoadExtras === 'function') { try { await prLoadExtras() } catch (e) { /* ignore */ } }
    if (typeof prOpen === 'function') {
      prOpen(Number(l.acheteur_id))
      if (typeof PR !== 'undefined' && typeof prRenderFiche === 'function') {
        PR.tab = 'prop'
        prRenderFiche()
      }
    }
  })
}

async function importContours (file) {
  if (!file) return
  try {
    let text
    if (/\.gz$/i.test(file.name)) {
      const ds = file.stream().pipeThrough(new DecompressionStream('gzip'))
      text = await new Response(ds).text()
    } else {
      text = await file.text()
    }
    const all = JSON.parse(text)
    // On ne garde que les contours des TF présents dans le CRM (table légère),
    // et ceux rattachés directement à un terrain par sa référence (parcelle trouvée par position, dessin MyMaps)
    const keys = new Set()
    const tl = state.terrains ? state.terrains : []
    tl.forEach(t => { tfCles(t.tf).forEach(k => keys.add(k))
      if (t.ref) keys.add(t.ref) })
    const rows = all.filter(r => keys.has(r.cle))
    const total = rows.length
    if (!total) {
      showNotif('Aucun contour de ce fichier ne correspond à un terrain du CRM (' + all.length.toLocaleString('fr-FR') + ' parcelles lues).', true)
      return
    }
    let done = 0
    api.modal('<h3>Import des contours</h3><p class="lk-m">' + total.toLocaleString('fr-FR') + ' contours correspondent à des terrains du CRM, sur ' + all.length.toLocaleString('fr-FR') + ' parcelles dans le fichier.</p><p id="imp-p">0 sur ' + total.toLocaleString('fr-FR') + '</p>')
    const pEl = document.getElementById('imp-p')
    for (let i = 0; i < total; i += 500) {
      const chunk = rows.slice(i, i + 500)
      const r = await fetch(SUPA_URL + '/rest/v1/terrain_contours?on_conflict=cle', { method: 'POST', headers: H({ Prefer: 'resolution=merge-duplicates,return=minimal' }), body: JSON.stringify(chunk) })
      if (!r.ok) throw new Error((await r.text()).slice(0, 200))
      done += chunk.length
      pEl.textContent = done.toLocaleString('fr-FR') + ' sur ' + total.toLocaleString('fr-FR')
    }
    pEl.textContent = total.toLocaleString('fr-FR') + ' contours importés.'
    pEl.insertAdjacentHTML('afterend', '<div class="gfc-acts"><button class="gfc-btn gfc-b4" data-m="close">Fermer</button></div>')
    pEl.parentElement.querySelector('[data-m="close"]').addEventListener('click', () => pEl.closest('.gfc-modal').classList.remove('on'))
    CONTOURS = await fetchContours()
    api.setData(mode, dataFor(mode))
    showNotif(total.toLocaleString('fr-FR') + ' contours importés')
  } catch (e) {
    showNotif('Import impossible : ' + e.message, true)
  }
}

// Mobile : la carte occupe tout l'espace entre la barre du haut et la barre d'onglets
function layoutMobile () {
  const host = document.getElementById('gfc-host')
  const head = document.getElementById('carte-head')
  if (!host || !head) return
  const m = window.matchMedia('(max-width:900px)').matches && document.body.classList.contains('on-carte')
  if (!m) {
    head.style.top = ''
    host.style.top = ''
    host.style.bottom = ''
    return
  }
  const tb = document.querySelector('.topbar')
  const top = tb ? Math.max(0, tb.getBoundingClientRect().bottom) : 54
  head.style.top = top + 'px'
  host.style.top = (top + head.offsetHeight) + 'px'
  const nav = document.querySelector('.m-nav')
  const nb = nav && getComputedStyle(nav).display !== 'none' ? Math.max(0, window.innerHeight - nav.getBoundingClientRect().top) : 0
  host.style.bottom = nb + 'px'
  if (api) api.map.invalidateSize()
}
window.addEventListener('resize', () => layoutMobile())
window.addEventListener('orientationchange', () => setTimeout(layoutMobile, 300))

async function carteInit () {
  const host = document.getElementById('gfc-host')
  if (!host) return
  setTimeout(layoutMobile, 0)
  if (api) {
    setTimeout(() => {
      layoutMobile()
      api.map.invalidateSize()
    }, 60)
    return
  }
  if (loading) return
  loading = true
  host.innerHTML = '<div class="ch-load">Chargement de la carte…</div>'
  try {
    loadCss('https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css')
    if (!window.L) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js')
    if (!window.GFCarte) await loadScript('/carte.js')
    if (typeof favEnsure === 'function') await favEnsure()
    try {
      CONTOURS = await fetchContours()
    } catch (e) {
      CONTOURS = []
      showNotif('Contours indisponibles : exécutez supabase/carte-terrains.sql puis importez les contours.', true)
    }
    host.innerHTML = ''
    api = GFCarte.mount(host, {
      mode, terrains: dataFor(mode), brand: false, sel, intern: internRows,
      openCrm: t => { if (typeof openTerrainDetail === 'function') openTerrainDetail(Number(t.key)) },
      printSub: typeof currentAssocie !== 'undefined' && currentAssocie ? 'Contact : ' + currentAssocie : '',
      printLogo: location.origin + '/teaser/logo-pied-clair.png',
      actions: [{ label: 'Créer un lien prospect', short: 'Lien', cls: 'gfc-b1', always: true, onClick: s => createLink(s) }]
    })
    header()
    layoutMobile()
  } catch (e) {
    host.innerHTML = '<div class="ch-load">La carte n\'a pas pu se charger : ' + esc(e.message) + '</div>'
  }
  loading = false
}

// Rafraîchit la carte quand les terrains ou les favoris changent ailleurs dans le CRM
function carteRefresh () {
  if (api) api.setData(mode, dataFor(mode))
}

// Ouvre la fiche d'un terrain sur la carte, en vue Interne (appelé par le bouton Ouvrir sur Atlas de la fiche terrain).
// Renvoie false si le terrain n'est pas sur la carte.
async function carteOuvrir (id) {
  await carteInit()
  // carteInit rend la main quand un chargement est déjà en cours : on attend que la carte soit montée
  for (let i = 0; i < 150 && !api; i++) await new Promise(resolve => setTimeout(resolve, 100))
  if (!api) return false
  const key = String(id)
  const t = (state.terrains ? state.terrains : []).find(x => String(x.id) === key)
  let change = false
  if (mode !== 'interne') { mode = 'interne'; change = true }
  if (t && t.statut === 'Vendu' && !withSold) { withSold = true; change = true }
  if (change) {
    header()
    api.setData(mode, dataFor(mode))
    mmSync()
    cfSync()
  }
  if (!dataFor('interne').some(x => x.key === key)) return false
  // après le redimensionnement de la carte lancé par carteInit
  await new Promise(resolve => setTimeout(resolve, 160))
  api.map.invalidateSize()
  api.select(key, true)
  return true
}

window.carteInit = carteInit
window.carteOuvrir = carteOuvrir
window.carteRefresh = carteRefresh
})()
