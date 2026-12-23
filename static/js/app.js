/* HealthMap — carte des structures de santé (Leaflet + API GeoDjango) */
"use strict";

// ---------------------------------------------------------------- constantes
// Types affichés dans la légende (laboratoires, dentistes… sont regroupés dans « Autres »)
const TYPES = [
  { key: "hospital", label: "Hôpitaux", color: "#f87171" },
  { key: "pharmacy", label: "Pharmacies", color: "#a3e635" },
  { key: "health_centre", label: "Centres de santé", color: "#2dd4bf" },
  { key: "clinic", label: "Cliniques", color: "#60a5fa" },
  { key: "other", label: "Autres", color: "#c4b5fd" },
];
const TYPE_COLOR = Object.fromEntries(TYPES.map((t) => [t.key, t.color]));

// Pictogrammes (SVG 24×24) dessinés en foncé sur une pastille de la couleur du type
const TYPE_GLYPH = {
  hospital: '<path d="M7 5v14M17 5v14M7 12h10" stroke-width="3"/>',
  pharmacy: '<path d="M9.5 4h5v5.5H20v5h-5.5V20h-5v-5.5H4v-5h5.5z" fill="currentColor" stroke="none"/>',
  health_centre: '<path d="M3.5 11.5 12 4.5l8.5 7V20h-17z"/><path d="M12 10.5v6.5M8.75 13.75h6.5" stroke-width="2.4"/>',
  clinic: '<path d="M6 3.5V9a5 5 0 0 0 10 0V3.5"/><path d="M11 14v1.5a4 4 0 0 0 8 0V13"/><circle cx="19" cy="11" r="2"/>',
  other: '<path d="M9 3.5h6M10 3.5v6l-5 8.8A1.8 1.8 0 0 0 6.6 21h10.8a1.8 1.8 0 0 0 1.6-2.7l-5-8.8v-6"/><path d="M7.5 15h9"/>',
};
const glyph = (key, size = 16) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TYPE_GLYPH[key]}</svg>`;
const ICON_ZOOM = 12; // à partir de ce zoom, les points deviennent des icônes
const typeIcons = Object.fromEntries(TYPES.map((t) => [t.key, L.divIcon({
  className: "fac-icon",
  html: `<span class="fac-pin" style="background:${t.color}">${glyph(t.key, 18)}</span>`,
  iconSize: [32, 32],
  iconAnchor: [16, 16],
  tooltipAnchor: [0, -16],
})]));
const TYPE_LABEL = Object.fromEntries(TYPES.map((t) => [t.key, t.label]));
const MAIN_TYPES = ["hospital", "health_centre", "clinic", "pharmacy"];
const typeGroup = (f) => (MAIN_TYPES.includes(f.properties.facility_type) ? f.properties.facility_type : "other");
const CAMEROON = { center: [7.37, 12.35], zoom: 6 };

// ---------------------------------------------------------------- état
const state = {
  mode: "points",                               // onglet du haut : points | coverage | density | emergency
  types: new Set(TYPES.map((t) => t.key)),      // cases de la légende
  region: null,      // feature GeoJSON de la région choisie
  department: null,  // feature GeoJSON du département choisi
  arrondissement: null, // feature GeoJSON de l'arrondissement choisi
};
let scopeFeatures = [];  // structures de la zone en cours (tous types, tous secteurs)
let areaFeatures = [];   // limites affichées (sous-zones cliquables)
let requestId = 0;

// ---------------------------------------------------------------- utilitaires
const $ = (id) => document.getElementById(id);
const fmt = (n) => n.toLocaleString("fr-FR");
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function api(path, params = {}) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== null && v !== undefined && v !== ""));
  const res = await fetch(`/api/${path}/?${qs}`);
  if (!res.ok) throw new Error(`Erreur API ${res.status} sur /api/${path}/`);
  const data = await res.json();
  // rest_framework_gis place l'identifiant au niveau de la feature (feature.id) et le retire des
  // properties : on le recopie dans properties.id, que tout le reste du code utilise.
  (data.features || []).forEach((f) => {
    if (f.properties && f.properties.id == null && f.id != null) f.properties.id = f.id;
  });
  return data;
}

const COVERAGE_RADIUS_M = 5000; // rayon de couverture (mode « Couverture »)
const MODE_NOTES = {
  points: "",
  coverage: "Chaque cercle couvre 5 km à vol d'oiseau autour d'une structure. Les zones restées sombres sont mal desservies.",
  density: "Chaque carré compte les structures de la maille : plus il est clair, plus il y en a. La taille des mailles s'adapte au zoom.",
  emergency: "Seules les structures signalées avec un service d'urgences dans OpenStreetMap (emergency=yes) sont affichées.",
};
const matchesMode = (f) => state.mode !== "emergency" || f.properties.emergency === true;
const isVisible = (f) => matchesMode(f) && state.types.has(typeGroup(f));

// ---------------------------------------------------------------- carte
const map = L.map("map", { zoomControl: false, preferCanvas: true, minZoom: 5 }).setView(CAMEROON.center, CAMEROON.zoom);
const zoomControl = L.control.zoom({ position: "topright" }).addTo(map);

// Bouton « Vue nationale » : retour au Cameroun entier
const HomeControl = L.Control.extend({
  options: { position: "topright" },
  onAdd() {
    const bar = L.DomUtil.create("div", "leaflet-bar map-button");
    const a = L.DomUtil.create("a", "", bar);
    a.href = "#";
    a.title = "Revenir à la vue nationale";
    a.setAttribute("role", "button");
    a.innerHTML = '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 11 12 4l9 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5.5h4V20"/></svg>';
    L.DomEvent.disableClickPropagation(bar);
    L.DomEvent.on(a, "click", (e) => { L.DomEvent.preventDefault(e); goHome(); });
    return bar;
  },
});
const homeControl = new HomeControl().addTo(map);

function goHome() {
  if (typeof closeFacility === "function") closeFacility();
  $("area-filter").value = "";
  state.region = state.department = state.arrondissement = null;
  state.displayLevel = 1;
  loadScope(); // recadre sur tout le pays
}

// ---------------------------------------------------------------- fonds de carte (gratuits, sans clé API)
map.createPane("labels");                       // noms de lieux au-dessus des zones colorées
map.getPane("labels").style.zIndex = 450;
map.getPane("labels").style.pointerEvents = "none";

const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services";
const ESRI_ATTR = "Fond : &copy; Esri, HERE, Garmin, &copy; contributeurs OpenStreetMap";
const THUMB = { z: 11, x: 1089, y: 1002 };     // tuile d'aperçu : Yaoundé
const BASEMAPS = {
  dark: {
    label: "Sombre",
    thumb: `${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/${THUMB.z}/${THUMB.y}/${THUMB.x}`,
    layers: [
      [`${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 16, attribution: ESRI_ATTR }],
      [`${ESRI}/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 16, pane: "labels" }],
    ],
  },
  osm: {
    label: "OpenStreetMap",
    thumb: `https://tile.openstreetmap.org/${THUMB.z}/${THUMB.x}/${THUMB.y}.png`,
    layers: [
      ["https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxNativeZoom: 19,
        // Les serveurs OSM exigent l'en-tête Referer ; Django l'interdit par défaut (Referrer-Policy: same-origin).
        // On envoie seulement l'origine du site (ex. http://127.0.0.1:8080) pour ces tuiles.
        referrerPolicy: "strict-origin-when-cross-origin",
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">contributeurs OpenStreetMap</a>',
      }],
    ],
  },
  streets: {
    label: "Plan",
    thumb: `${ESRI}/World_Street_Map/MapServer/tile/${THUMB.z}/${THUMB.y}/${THUMB.x}`,
    layers: [[`${ESRI}/World_Street_Map/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 19, attribution: ESRI_ATTR }]],
  },
  satellite: {
    label: "Satellite",
    thumb: `${ESRI}/World_Imagery/MapServer/tile/${THUMB.z}/${THUMB.y}/${THUMB.x}`,
    layers: [
      [`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 18, attribution: "Imagerie : &copy; Esri, Maxar, Earthstar Geographics" }],
      [`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 18, pane: "labels" }],
    ],
  },
};
let basemapLayers = [];
let currentBasemap = null;

function setBasemap(key) {
  if (!BASEMAPS[key]) key = "dark";
  basemapLayers.forEach((l) => map.removeLayer(l));
  basemapLayers = BASEMAPS[key].layers.map(([url, opts]) => L.tileLayer(url, { maxZoom: 19, ...opts }).addTo(map));
  currentBasemap = key;
  document.body.dataset.basemap = key;   // permet d'adapter quelques couleurs selon le fond
  try { localStorage.setItem("healthmap-basemap", key); } catch (e) { /* stockage indisponible */ }
  document.querySelectorAll(".basemap-menu button").forEach((b) => b.classList.toggle("active", b.dataset.basemap === key));
}

// Bouton « Fonds de carte » en bas à gauche, avec un petit menu d'aperçus
const BasemapControl = L.Control.extend({
  options: { position: "bottomleft" },
  onAdd() {
    const wrap = L.DomUtil.create("div", "basemap-control");
    wrap.innerHTML = `
      <div class="leaflet-bar map-button"><a href="#" role="button" title="Changer de fond de carte" class="basemap-toggle">
        <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/></svg>
      </a></div>
      <div class="basemap-menu" hidden>
        ${Object.entries(BASEMAPS).map(([key, b]) => `
          <button type="button" data-basemap="${key}">
            <img src="${b.thumb}" alt="" loading="lazy" referrerpolicy="strict-origin-when-cross-origin"><span>${b.label}</span>
          </button>`).join("")}
      </div>`;
    const menu = wrap.querySelector(".basemap-menu");
    L.DomEvent.disableClickPropagation(wrap);
    L.DomEvent.disableScrollPropagation(wrap);
    wrap.querySelector(".basemap-toggle").addEventListener("click", (e) => { e.preventDefault(); menu.hidden = !menu.hidden; });
    menu.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-basemap]");
      if (!btn) return;
      setBasemap(btn.dataset.basemap);
      menu.hidden = true;
    });
    document.addEventListener("click", (e) => { if (!wrap.contains(e.target)) menu.hidden = true; });
    return wrap;
  },
});
new BasemapControl().addTo(map);

let savedBasemap = "dark";
try { savedBasemap = localStorage.getItem("healthmap-basemap") || "dark"; } catch (e) { /* stockage indisponible */ }
setBasemap(savedBasemap);

const areasLayer = L.geoJSON(null, {
  style: areaStyle,
  onEachFeature: (feature, layer) => {
    const p = feature.properties;
    layer.bindTooltip(`<b>${esc(p.name)}</b><br>${fmt(p.facility_count)} structures`, { sticky: true, className: "area-tip" });
    layer.on({
      mouseover: () => layer.setStyle({ weight: 2.5, color: "#2dd4bf" }),
      mouseout: () => areasLayer.resetStyle(layer),
      click: () => { if (!state.picking && !state.reportPicking) selectArea(feature); },
    });
  },
}).addTo(map);

const outlineLayer = L.geoJSON(null, {
  interactive: false,
  style: { color: "#2dd4bf", weight: 2, fill: false, dashArray: "4 4" },
}).addTo(map);

const overlayLayer = L.layerGroup().addTo(map);     // cercles de couverture ou grille de densité
const facilitiesLayer = L.layerGroup().addTo(map);
let highlight = null;

function areaStyle(feature) {
  const max = Math.max(1, ...areaFeatures.map((f) => f.properties.facility_count));
  const ratio = feature.properties.facility_count / max;
  return { color: "#3a4150", weight: 1, fillColor: "#2dd4bf", fillOpacity: 0.04 + 0.22 * ratio };
}

function markerRadius() {
  const z = map.getZoom();
  return z < 8 ? 3 : z < 11 ? 4.5 : z < 14 ? 6 : 8;
}
let iconsShown = false;
// Le regroupement dépend du zoom : on recalcule les marqueurs à chaque changement de zoom
map.on("zoomend", () => (state.mode === "density" ? renderFacilities() : renderMarkers()));

// ---------------------------------------------------------------- chargement d'une zone
const LEVEL_KEYS = { 1: "region", 2: "department", 3: "arrondissement" };
const LEVEL_PLURAL = { 1: "Régions", 2: "Départements", 3: "Arrondissements" };
state.displayLevel = 1; // niveau des zones affichées sur la carte et dans le panneau de droite

const scopeLevel = () => (state.arrondissement ? 3 : state.department ? 2 : state.region ? 1 : 0);
const currentArea = () => state.arrondissement || state.department || state.region;

async function loadScope({ fit = true } = {}) {
  const id = ++requestId;
  $("loading").hidden = false;
  try {
    // Une zone choisie via la liste d'un niveau plus fin peut n'avoir que {id, name} : on charge sa géométrie
    for (const lvl of [1, 2, 3]) {
      const area = state[LEVEL_KEYS[lvl]];
      if (area && !area.geometry) {
        const full = await api("areas", { id: area.properties.id });
        if (full.features?.length) state[LEVEL_KEYS[lvl]] = full.features[0];
      }
    }
    const level = scopeLevel();
    state.displayLevel = Math.max(state.displayLevel, Math.min(level + 1, 3));
    const scope = {
      region: state.region?.properties.id,
      department: state.department?.properties.id,
      arrondissement: state.arrondissement?.properties.id,
    };
    // Zones à afficher : celles du niveau choisi, contenues dans la zone courante
    const areaRequest = level >= 3
      ? Promise.resolve({ features: [] })
      : api("areas", { level: state.displayLevel, ancestor: currentArea()?.properties.id });
    const [areas, facilities] = await Promise.all([areaRequest, api("facilities", scope)]);
    if (id !== requestId) return; // une requête plus récente a pris le relais

    areaFeatures = areas.features || [];
    scopeFeatures = facilities.features || [];

    areasLayer.clearLayers().addData(areaFeatures);
    outlineLayer.clearLayers();
    if (currentArea()?.geometry) outlineLayer.addData(currentArea());

    renderFacilities();
    renderSidebar();
    if (fit) fitScope();
  } catch (err) {
    console.error(err);
    $("loading").textContent = "Impossible de charger les données (voir la console).";
    return;
  }
  $("loading").hidden = true;
}

// Marges de cadrage : on laisse de la place au panneau latéral, aux onglets et à la légende
function fitPadding() {
  const mobile = window.innerWidth <= 760;
  const sidebar = mobile || document.body.classList.contains("collapsed") ? 30 : $("sidebar").offsetWidth + 40;
  const right = mobile ? 20 : $("right-col").offsetWidth + 30;
  return mobile
    ? { paddingTopLeft: [20, 110], paddingBottomRight: [20, sheetHeight() + 20] }
    : { paddingTopLeft: [sidebar, 80], paddingBottomRight: [right, 40] };
}

function fitScope() {
  const bounds = outlineLayer.getLayers().length
    ? outlineLayer.getBounds()
    : areasLayer.getLayers().length
      ? areasLayer.getBounds()
      : facilitiesLayer.getLayers().length
        ? L.featureGroup(facilitiesLayer.getLayers()).getBounds()
        : null;
  if (bounds && bounds.isValid()) map.fitBounds(bounds, { ...fitPadding(), maxZoom: 15 });
  else map.setView(CAMEROON.center, CAMEROON.zoom);
}

function selectArea(feature) {
  closeFacility();
  $("area-filter").value = "";
  const p = feature.properties;
  // On remplit la hiérarchie (région, département…) à partir des zones parentes renvoyées par l'API
  [1, 2, 3].forEach((lvl) => { if (lvl >= p.level) state[LEVEL_KEYS[lvl]] = null; });
  (p.ancestors || []).forEach((a) => {
    const known = state[LEVEL_KEYS[a.level]];
    if (!known || known.properties.id !== a.id) state[LEVEL_KEYS[a.level]] = { type: "Feature", properties: a, geometry: null };
  });
  state[LEVEL_KEYS[p.level]] = feature;
  loadScope();
}

function goTo(level) {
  closeFacility();
  $("area-filter").value = "";
  [1, 2, 3].forEach((lvl) => { if (lvl > level) state[LEVEL_KEYS[lvl]] = null; });
  state.displayLevel = Math.min(level + 1, 3); // en remontant, on revient au niveau juste en dessous
  loadScope();
}

// ---------------------------------------------------------------- structures sur la carte
function renderFacilities() {
  state.visible = scopeFeatures.filter(isVisible);
  renderOverlay(state.visible);
  renderMarkers();
  renderLegend();
}

// ---------------------------------------------------------------- regroupement des points proches
const CLUSTER_PX = 56;        // taille des mailles de regroupement, en pixels à l'écran
const CLUSTER_MAX_ZOOM = 10;  // à partir de ce zoom, chaque structure est affichée seule

function clusterize(features, zoom) {
  if (zoom >= CLUSTER_MAX_ZOOM) return features.map((f) => ({ single: f }));
  const cells = new Map();
  features.forEach((f) => {
    const [lng, lat] = f.geometry.coordinates;
    const p = map.project([lat, lng], zoom);
    const key = `${Math.floor(p.x / CLUSTER_PX)}:${Math.floor(p.y / CLUSTER_PX)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(f);
  });
  return [...cells.values()].map((m) => (m.length === 1 ? { single: m[0] } : { members: m }));
}

function clusterMarker(members) {
  const n = members.length;
  const counts = TYPES.map((t) => members.filter((f) => typeGroup(f) === t.key).length);
  const size = Math.round(30 + 10 * Math.log10(n));
  const label = n >= 1000 ? `${(n / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })}k` : n;
  const lat = members.reduce((a, f) => a + f.geometry.coordinates[1], 0) / n;
  const lng = members.reduce((a, f) => a + f.geometry.coordinates[0], 0) / n;
  const detail = TYPES.map((t, i) => (counts[i] ? `${counts[i]} ${t.label.toLowerCase()}` : null)).filter(Boolean).join("<br>");
  return L.marker([lat, lng], {
    icon: L.divIcon({
      className: "cluster-icon",
      html: `<span class="cluster" style="width:${size}px;height:${size}px"><b>${label}</b></span>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
    }),
    riseOnHover: true,
  })
    .bindTooltip(`<b>${fmt(n)} structures</b><br>${detail}<br><small>Cliquez pour zoomer</small>`, { className: "area-tip", direction: "top" })
    .on("click", () => {
      const bounds = L.latLngBounds(members.map((f) => [f.geometry.coordinates[1], f.geometry.coordinates[0]]));
      const target = map.getBoundsZoom(bounds, false, L.point(80, 80));
      if (target <= map.getZoom()) map.setView(bounds.getCenter(), Math.min(map.getZoom() + 2, CLUSTER_MAX_ZOOM));
      else map.fitBounds(bounds, { padding: [40, 40], maxZoom: CLUSTER_MAX_ZOOM });
    });
}

function renderMarkers() {
  facilitiesLayer.clearLayers();
  if (state.mode === "density" || !state.visible) return; // la grille remplace les points
  const zoom = map.getZoom();
  const r = markerRadius();
  iconsShown = zoom >= ICON_ZOOM;
  clusterize(state.visible, zoom).forEach((c) => {
    if (c.members) return clusterMarker(c.members).addTo(facilitiesLayer);
    const f = c.single;
    const [lng, lat] = f.geometry.coordinates;
    const group = typeGroup(f);
    const marker = iconsShown
      ? L.marker([lat, lng], { icon: typeIcons[group], riseOnHover: true })
      : L.circleMarker([lat, lng], { radius: r, color: "#ffffff", weight: 1.5, fillColor: TYPE_COLOR[group], fillOpacity: 0.95 });
    marker
      .bindTooltip(esc(f.properties.name || "Sans nom"), { className: "area-tip", direction: "top" })
      .on("click", () => openFacility(f))
      .addTo(facilitiesLayer);
  });
}

function renderOverlay(visible) {
  overlayLayer.clearLayers();
  if (state.mode === "coverage") {
    visible.forEach((f) => {
      const [lng, lat] = f.geometry.coordinates;
      L.circle([lat, lng], {
        radius: COVERAGE_RADIUS_M, interactive: false,
        color: "#2dd4bf", weight: 0.6, opacity: 0.5, fillColor: "#2dd4bf", fillOpacity: 0.12,
      }).addTo(overlayLayer);
    });
  } else if (state.mode === "density") {
    const z = map.getZoom();
    const size = z <= 6 ? 0.5 : z <= 8 ? 0.2 : z <= 10 ? 0.05 : z <= 12 ? 0.02 : 0.005; // en degrés
    const cells = new Map();
    visible.forEach((f) => {
      const [lng, lat] = f.geometry.coordinates;
      const key = `${Math.floor(lng / size)},${Math.floor(lat / size)}`;
      cells.set(key, (cells.get(key) || 0) + 1);
    });
    const max = Math.max(1, ...cells.values());
    cells.forEach((n, key) => {
      const [i, j] = key.split(",").map(Number);
      L.rectangle([[j * size, i * size], [(j + 1) * size, (i + 1) * size]], {
        color: "#2dd4bf", weight: 0.5, opacity: 0.6, fillColor: "#2dd4bf",
        fillOpacity: 0.15 + 0.7 * Math.sqrt(n / max),
      }).bindTooltip(`<b>${fmt(n)}</b> structure${n > 1 ? "s" : ""}`, { className: "area-tip", sticky: true })
        .addTo(overlayLayer);
    });
  }
}

function renderLegend() {
  const ofMode = scopeFeatures.filter(matchesMode);
  $("legend-items").innerHTML = TYPES.map((t) => {
    const n = ofMode.filter((f) => typeGroup(f) === t.key).length;
    return `<li><label>
      <input type="checkbox" data-type="${t.key}" ${state.types.has(t.key) ? "checked" : ""}>
      <span class="legend-icon" style="background:${t.color}">${glyph(t.key, 13)}</span>
      <span>${t.label}</span><b>${fmt(n)}</b>
    </label></li>`;
  }).join("");
}

$("legend-items").addEventListener("change", (e) => {
  const key = e.target.dataset.type;
  if (!key) return;
  e.target.checked ? state.types.add(key) : state.types.delete(key);
  renderFacilities();
  renderSidebar();
});

document.querySelectorAll("#mode-tabs button").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#mode-tabs button").forEach((b) => b.classList.toggle("active", b === btn));
    state.mode = btn.dataset.mode;
    $("mode-note").textContent = MODE_NOTES[state.mode];
    $("mode-note").hidden = !MODE_NOTES[state.mode];
    renderFacilities();
    renderSidebar();
  });
});

// ---------------------------------------------------------------- panneau latéral
function renderSidebar() {
  renderBreadcrumb();
  const visible = scopeFeatures.filter(isVisible);

  $("kpi-total").textContent = fmt(visible.length);
  $("kpi-hospitals").textContent = fmt(visible.filter((f) => f.properties.facility_type === "hospital").length);
  $("kpi-emergency").textContent = fmt(visible.filter((f) => f.properties.emergency === true).length);

  renderTypeTiles();

  renderAreaPanel();
}

// ---------------------------------------------------------------- tuiles « Dans la zone affichée »
// Nombre de structures de chaque type présentes dans la portion de carte visible (bbox),
// recalculé à chaque déplacement ou zoom. Un type décoché dans la légende apparaît grisé.
const TILE_TYPES = ["health_centre", "pharmacy", "clinic", "hospital"];

function renderTypeTiles() {
  const bounds = map.getBounds();
  const inView = scopeFeatures.filter((f) => {
    const [lng, lat] = f.geometry.coordinates;
    return matchesMode(f) && bounds.contains([lat, lng]);
  });
  $("type-tiles").innerHTML = TILE_TYPES.map((key) => {
    const n = inView.filter((f) => typeGroup(f) === key).length;
    return `<div class="type-tile${state.types.has(key) ? "" : " off"}" title="${TYPE_LABEL[key]}">
      <span class="legend-icon" style="background:${TYPE_COLOR[key]}">${glyph(key, 15)}</span>
      <strong>${fmt(n)}</strong>
    </div>`;
  }).join("");
}
map.on("moveend", renderTypeTiles);

// ---------------------------------------------------------------- panneau de droite : limites administratives
const norm = (t) => (t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function renderAreaPanel() {
  const level = scopeLevel();
  const list = $("area-list");
  const filter = norm($("area-filter").value.trim());
  document.querySelectorAll(".level-switch button").forEach((b) => {
    const lvl = Number(b.dataset.level);
    b.disabled = lvl <= level;
    b.classList.toggle("active", lvl === state.displayLevel && level < 3);
  });
  $("no-areas").hidden = true;

  // Dernier niveau (ou aucune sous-zone importée) : on liste les structures de la zone
  if (level >= 3 || (level > 0 && areaFeatures.length === 0)) {
    const visible = scopeFeatures.filter(isVisible).filter((f) => norm(f.properties.name).includes(filter));
    $("areas-title").textContent = `${fmt(visible.length)} structure${visible.length > 1 ? "s" : ""} dans ${currentArea().properties.name}`;
    const sorted = [...visible].sort((a, b) => (a.properties.name || "").localeCompare(b.properties.name || "", "fr"));
    list.innerHTML = sorted.slice(0, 300).map((f) => `<li data-facility="${f.properties.id}" class="facility-row">
        <span class="legend-icon small" style="background:${TYPE_COLOR[typeGroup(f)]}">${glyph(typeGroup(f), 11)}</span>
        <span class="nm">${esc(f.properties.name || "Sans nom")}</span></li>`).join("")
      || '<li class="muted">Aucune structure.</li>';
    return;
  }

  const rows = areaFeatures
    .filter((f) => norm(f.properties.name).includes(filter))
    .sort((a, b) => b.properties.facility_count - a.properties.facility_count);
  const max = Math.max(1, ...areaFeatures.map((f) => f.properties.facility_count));
  const where = currentArea() ? ` · ${currentArea().properties.name}` : "";
  $("areas-title").textContent = `${fmt(areaFeatures.length)} ${LEVEL_PLURAL[state.displayLevel].toLowerCase()}${where}`;
  list.innerHTML = rows.map((f) => {
    const p = f.properties;
    const parent = p.ancestors?.length && p.level - level > 1 ? `<small>${esc(p.ancestors[p.ancestors.length - 1].name)}</small>` : "";
    return `<li data-area="${p.id}">
      <span class="nm">${esc(p.name)}${parent}</span><b>${fmt(p.facility_count)}</b>
      <span class="bar"><i style="width:${(100 * p.facility_count) / max}%"></i></span>
    </li>`;
  }).join("") || (filter ? '<li class="muted">Aucune zone ne correspond.</li>' : "");
  $("no-areas").hidden = areaFeatures.length > 0 || level > 0;
}

document.querySelectorAll(".level-switch button").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.disabled) return;
    state.displayLevel = Number(btn.dataset.level);
    $("area-filter").value = "";
    loadScope();
  });
});
$("area-filter").addEventListener("input", renderAreaPanel);

$("area-list").addEventListener("click", (e) => {
  const li = e.target.closest("li");
  if (!li) return;
  if (li.dataset.area) {
    const f = areaFeatures.find((a) => String(a.properties.id) === li.dataset.area);
    if (f) selectArea(f);
  } else if (li.dataset.facility) {
    const f = scopeFeatures.find((a) => String(a.properties.id) === li.dataset.facility);
    if (f) openFacility(f);
  }
});

function renderBreadcrumb() {
  const parts = [{ label: "Cameroun", level: 0 }];
  if (state.region) parts.push({ label: state.region.properties.name, level: 1 });
  if (state.department) parts.push({ label: state.department.properties.name, level: 2 });
  if (state.arrondissement) parts.push({ label: state.arrondissement.properties.name, level: 3 });
  $("breadcrumb").innerHTML = parts.map((p, i) =>
    i === parts.length - 1
      ? `<span class="current">${esc(p.label)}</span>`
      : `<button data-level="${p.level}">${esc(p.label)}</button><span class="sep">›</span>`
  ).join("");
}

$("breadcrumb").addEventListener("click", (e) => {
  if (e.target.dataset.level !== undefined) goTo(Number(e.target.dataset.level));
});

// ---------------------------------------------------------------- fiche structure
function openFacility(f, from) {
  const p = f.properties;
  state.prevView = from || (state.view === "facility" ? state.prevView : state.view);
  state.facility = f;
  clearRoute();
  const [lng, lat] = f.geometry.coordinates;
  const row = (label, value) => (value ? `<dt>${label}</dt><dd>${value}</dd>` : "");
  const typeColor = TYPE_COLOR[typeGroup(f)];
  const osmUrl = p.osm_id ? `https://www.openstreetmap.org/${esc(p.osm_id)}` : null;

  $("facility-card").innerHTML = `
    <h2>${esc(p.name || "Structure sans nom")}</h2>
    <div class="chips">
      <span class="chip sector" style="background:${typeColor}">${esc(p.type_label)}</span>
      <span class="chip">Secteur : ${esc(p.sector_label)}</span>
      ${p.emergency ? '<span class="chip">Urgences</span>' : ""}
    </div>
    <dl class="details">
      ${row("Gestionnaire", esc(p.operator))}
      ${row("Spécialités", esc(p.speciality))}
      ${row("Lits", p.beds ? fmt(p.beds) : "")}
      ${row("Téléphone", p.phone ? `<a href="tel:${esc(p.phone)}">${esc(p.phone)}</a>` : "")}
      ${row("E-mail", p.email ? `<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>` : "")}
      ${row("Site web", p.website ? `<a href="${esc(p.website)}" target="_blank" rel="noopener">${esc(p.website)}</a>` : "")}
      ${row("Adresse", esc(p.address))}
      ${row("Région", esc(p.region_name))}
      ${row("Département", esc(p.department_name))}
      ${row("Arrondissement", esc(p.arrondissement_name))}
      ${row("Distance", distanceFromMe(lat, lng))}
      ${row("Coordonnées", `${lat.toFixed(5)}, ${lng.toFixed(5)}`)}
      ${row("Source", osmUrl ? `<a href="${osmUrl}" target="_blank" rel="noopener">${esc(p.source)}</a>` : esc(p.source))}
    </dl>
    <div class="route-box">
      <div class="route-modes" role="group" aria-label="Mode de déplacement">
        <button data-profile="car" class="${state.profile === "car" ? "active" : ""}">En voiture</button>
        <button data-profile="foot" class="${state.profile === "foot" ? "active" : ""}">À pied</button>
      </div>
      <button id="route-btn" class="primary-btn">Itinéraire vers cette structure</button>
      <div id="route-result"></div>
    </div>
    <button class="link-btn report-link" id="report-facility">Signaler une erreur sur cette structure</button>`;
  showView("facility");

  if (highlight) map.removeLayer(highlight);
  highlight = L.circleMarker([lat, lng], { radius: 23, color: "#2dd4bf", weight: 3, fill: false, interactive: false }).addTo(map);
  flyToVisible([lat, lng], Math.max(map.getZoom(), 15));
}

// Centre un point dans la partie visible de la carte (au-dessus du tiroir sur mobile)
function flyToVisible(latlng, zoom) {
  const offset = isMobile() ? sheetTargetHeight() / 2 : 0;
  const target = offset ? map.unproject(map.project(latlng, zoom).add([0, offset]), zoom) : latlng;
  map.flyTo(target, zoom, { duration: 0.8 });
}

function closeFacility(view = "area") {
  clearRoute();
  state.facility = null;
  showView(view);
  if (highlight) { map.removeLayer(highlight); highlight = null; }
}
$("back").addEventListener("click", () => closeFacility(state.prevView || "area"));

function showView(name) {
  state.view = name;
  if (name !== "area" && typeof isMobile === "function" && isMobile()) {
    sheetAtLeast("half");   // mobile : une fiche ou une liste doit être visible
    // on fait défiler le tiroir jusqu'au début de la vue affichée
    requestAnimationFrame(() => {
      const view = $(`${name}-view`);
      $("sidebar").scrollTo({ top: Math.max(0, view.offsetTop - 30), behavior: "smooth" });
    });
  }
  ["area", "nearby", "facility", "report"].forEach((v) => { $(`${v}-view`).hidden = v !== name; });
}

// ---------------------------------------------------------------- recherche
let searchTimer = null;
let searchResults = [];
$("search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  const q = e.target.value.trim();
  if (q.length < 2) { $("search-results").hidden = true; return; }
  searchTimer = setTimeout(async () => {
    const data = await api("facilities", { q });
    searchResults = (data.features || []).slice(0, 12);
    $("search-results").innerHTML = searchResults.length
      ? searchResults.map((f, i) => `<li data-i="${i}">${esc(f.properties.name || "Sans nom")}
          <small>${esc(f.properties.type_label)}${f.properties.region_name ? " · " + esc(f.properties.region_name) : ""}</small></li>`).join("")
      : '<li class="muted">Aucun résultat</li>';
    $("search-results").hidden = false;
  }, 250);
});
$("search-results").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-i]");
  if (!li) return;
  openFacility(searchResults[Number(li.dataset.i)]);
  $("search-results").hidden = true;
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".search")) $("search-results").hidden = true;
});

// ---------------------------------------------------------------- panneau repliable
$("toggle-sidebar").addEventListener("click", () => {
  const collapsed = document.body.classList.toggle("collapsed");
  $("toggle-sidebar").textContent = collapsed ? "›" : "‹";
  setTimeout(() => map.invalidateSize(), 260);
});

// ---------------------------------------------------------------- ma position
const fmtDist = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} km`);
const fmtDuration = (s) => {
  const min = Math.max(1, Math.round(s / 60));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
};
function distanceFromMe(lat, lng) {
  if (!state.me) return "";
  return `${fmtDist(map.distance([state.me.lat, state.me.lng], [lat, lng]))} à vol d'oiseau`;
}

state.me = null;          // { lat, lng, accuracy }
state.picking = false;    // attend un clic sur la carte pour fixer la position
state.profile = "car";    // car | foot
state.view = "area";

const meLayer = L.layerGroup().addTo(map);
let radiusCircle = null;

// Bouton « Ma position » sous les boutons de zoom
const LocateControl = L.Control.extend({
  options: { position: "bottomleft" },
  onAdd() {
    const bar = L.DomUtil.create("div", "leaflet-bar locate-control map-button");
    const a = L.DomUtil.create("a", "", bar);
    a.href = "#";
    a.title = "Me localiser";
    a.setAttribute("role", "button");
    a.innerHTML = '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="8"/></svg>';
    L.DomEvent.disableClickPropagation(bar);
    L.DomEvent.on(a, "click", (e) => { L.DomEvent.preventDefault(e); locate(); });
    return bar;
  },
});
new LocateControl().addTo(map);
$("locate-btn").addEventListener("click", locate);

function locate() {
  showView("nearby");
  $("nearby-status").textContent = "Recherche de votre position…";
  $("nearby-list").innerHTML = "";
  if (!navigator.geolocation) return askToPick("Votre navigateur ne permet pas la géolocalisation.");
  navigator.geolocation.getCurrentPosition(
    (pos) => setMe(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy),
    (err) => askToPick(err.code === 1
      ? "Vous avez refusé l'accès à votre position."
      : "Votre position n'a pas pu être déterminée."),
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
  );
}

function askToPick(reason) {
  state.picking = true;
  setSheet("peek");
  map.getContainer().classList.add("picking");
  showView(state.pendingRoute ? "facility" : "nearby");
  const msg = `${reason} Cliquez sur la carte pour indiquer où vous êtes.`;
  if (state.pendingRoute) $("route-result").innerHTML = `<p class="muted">${esc(msg)}</p>`;
  else $("nearby-status").textContent = msg;
}

map.on("click", (e) => {
  if (state.reportPicking) return placeReportMarker(e.latlng);
  if (!state.picking) return;
  setMe(e.latlng.lat, e.latlng.lng, null);
});

function setMe(lat, lng, accuracy) {
  state.me = { lat, lng, accuracy };
  state.picking = false;
  map.getContainer().classList.remove("picking");
  meLayer.clearLayers();
  if (accuracy && accuracy < 5000) {
    L.circle([lat, lng], { radius: accuracy, color: "#4ea8ff", weight: 1, fillColor: "#4ea8ff", fillOpacity: 0.1, interactive: false }).addTo(meLayer);
  }
  L.marker([lat, lng], {
    icon: L.divIcon({ className: "me-icon", html: '<span class="me-dot"></span>', iconSize: [22, 22] }),
    zIndexOffset: 1000, title: "Vous êtes ici",
  }).addTo(meLayer);

  if (state.pendingRoute) {        // l'utilisateur avait demandé un itinéraire avant d'être localisé
    const f = state.pendingRoute;
    state.pendingRoute = null;
    openFacility(f, state.prevView);
    routeTo(f);
  } else {
    showNearby();
  }
}

// ---------------------------------------------------------------- autour de moi
async function showNearby() {
  if (!state.me) return locate();
  showView("nearby");
  const radius = Number($("nearby-radius").value);
  $("nearby-status").textContent = "Recherche des structures proches…";
  if (radiusCircle) map.removeLayer(radiusCircle);
  radiusCircle = L.circle([state.me.lat, state.me.lng], {
    radius: radius * 1000, color: "#4ea8ff", weight: 1.5, dashArray: "6 6", fill: false, interactive: false,
  }).addTo(meLayer);
  map.fitBounds(radiusCircle.getBounds(), fitPadding());

  try {
    const data = await api("facilities/nearby", { lat: state.me.lat, lng: state.me.lng, radius, limit: 200 });
    const found = (data.features || []).filter(isVisible);
    state.nearby = found;
    $("nearby-status").textContent = found.length
      ? `${fmt(found.length)} structure${found.length > 1 ? "s" : ""} à moins de ${radius} km (distance à vol d'oiseau).`
      : `Aucune structure à moins de ${radius} km. Essayez un rayon plus grand.`;
    $("nearby-list").innerHTML = found.slice(0, 50).map((f, i) => `
      <li data-i="${i}">
        <span class="swatch" style="background:${TYPE_COLOR[typeGroup(f)]}"></span>
        <span class="nb-name">${esc(f.properties.name || "Sans nom")}<small>${esc(f.properties.type_label)}</small></span>
        <b>${fmtDist(f.properties.distance_m)}</b>
      </li>`).join("");
  } catch (err) {
    console.error(err);
    $("nearby-status").textContent = "Impossible de charger les structures proches.";
  }
}

$("nearby-radius").addEventListener("change", showNearby);
$("nearby-list").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-i]");
  if (li) openFacility(state.nearby[Number(li.dataset.i)], "nearby");
});
$("nearby-close").addEventListener("click", () => showView("area"));

// ---------------------------------------------------------------- itinéraire (OSRM, serveurs OpenStreetMap)
const ROUTERS = {
  car: "https://routing.openstreetmap.de/routed-car/route/v1/driving",
  foot: "https://routing.openstreetmap.de/routed-foot/route/v1/foot",
};
const routeLayer = L.geoJSON(null, {
  renderer: L.svg(),
  style: { color: "#4ea8ff", weight: 6, opacity: 0.9, lineCap: "round" },
  interactive: false,
}).addTo(map);

const TURN = {
  left: "à gauche", right: "à droite", "slight left": "légèrement à gauche", "slight right": "légèrement à droite",
  "sharp left": "franchement à gauche", "sharp right": "franchement à droite", straight: "tout droit", uturn: "demi-tour",
};
function stepText(step) {
  const m = step.maneuver;
  const road = step.name ? ` sur <b>${esc(step.name)}</b>` : "";
  const turn = TURN[m.modifier] || "";
  switch (m.type) {
    case "depart": return `Partez${road}`;
    case "arrive": return "Vous êtes arrivé à destination";
    case "roundabout": case "rotary": case "exit roundabout": case "exit rotary":
      return `Au rond-point, prenez la ${m.exit || 1}<sup>e</sup> sortie${road}`;
    case "continue": case "new name":
      return `Continuez${m.modifier && m.modifier !== "straight" ? " " + turn : ""}${road}`;
    case "fork": return `À l'embranchement, restez ${turn}${road}`;
    case "end of road": return `Au bout de la route, tournez ${turn}${road}`;
    case "merge": return `Rejoignez la voie${road}`;
    default: return m.modifier === "uturn" ? `Faites demi-tour${road}` : `Tournez ${turn}${road}`;
  }
}

function clearRoute() {
  routeLayer.clearLayers();
  if ($("route-result")) $("route-result").innerHTML = "";
}

async function routeTo(f) {
  if (!state.me) {
    state.pendingRoute = f;
    $("route-result").innerHTML = '<p class="muted">Recherche de votre position…</p>';
    if (!navigator.geolocation) return askToPick("La géolocalisation n'est pas disponible.");
    navigator.geolocation.getCurrentPosition(
      (pos) => setMe(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy),
      () => askToPick("Votre position n'a pas pu être déterminée."),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
    return;
  }
  const [lng, lat] = f.geometry.coordinates;
  const gmaps = `https://www.google.com/maps/dir/?api=1&origin=${state.me.lat},${state.me.lng}&destination=${lat},${lng}&travelmode=${state.profile === "car" ? "driving" : "walking"}`;
  const out = $("route-result");
  out.innerHTML = '<p class="muted">Calcul de l\'itinéraire…</p>';
  clearRouteLine();
  try {
    const url = `${ROUTERS[state.profile]}/${state.me.lng},${state.me.lat};${lng},${lat}?overview=full&geometries=geojson&steps=true`;
    const res = await fetch(url);
    const data = await res.json();
    if (data.code !== "Ok" || !data.routes?.length) throw new Error(data.message || data.code);
    if (state.facility !== f) return; // l'utilisateur a ouvert une autre fiche entre-temps
    const route = data.routes[0];
    routeLayer.addData(route.geometry);
    setSheet("half");
    map.fitBounds(routeLayer.getBounds().extend([state.me.lat, state.me.lng]), { ...fitPadding(), maxZoom: 17 });
    const steps = route.legs.flatMap((leg) => leg.steps);
    out.innerHTML = `
      <div class="route-summary"><strong>${fmtDuration(route.duration)}</strong><span>${fmtDist(route.distance)} ${state.profile === "car" ? "en voiture" : "à pied"}</span></div>
      <ol class="route-steps">${steps.map((s) => `<li>${stepText(s)}${s.distance > 0 ? `<small>${fmtDist(s.distance)}</small>` : ""}</li>`).join("")}</ol>
      <p class="route-links"><a href="${gmaps}" target="_blank" rel="noopener">Ouvrir dans Google Maps</a> · <button class="link-btn" id="route-clear">Effacer l'itinéraire</button></p>
      <p class="muted small">Itinéraire indicatif calculé avec OSRM sur les routes OpenStreetMap.</p>`;
  } catch (err) {
    console.error(err);
    out.innerHTML = `<p class="muted">Le service d'itinéraire ne répond pas pour le moment.</p>
      <p class="route-links"><a href="${gmaps}" target="_blank" rel="noopener">Ouvrir l'itinéraire dans Google Maps</a></p>`;
  }
}
function clearRouteLine() { routeLayer.clearLayers(); }

$("facility-card").addEventListener("click", (e) => {
  const mode = e.target.closest("[data-profile]");
  if (mode) {
    state.profile = mode.dataset.profile;
    document.querySelectorAll(".route-modes button").forEach((b) => b.classList.toggle("active", b === mode));
    if (routeLayer.getLayers().length && state.facility) routeTo(state.facility);
    return;
  }
  if (e.target.closest("#route-btn") && state.facility) routeTo(state.facility);
  if (e.target.closest("#route-clear")) clearRoute();
  if (e.target.closest("#report-facility") && state.facility) openReport("problem", state.facility);
});

// ---------------------------------------------------------------- signalements
state.report = null;          // { kind: "problem" | "missing", facility, latlng }
state.reportPicking = false;  // attend un clic sur la carte pour placer une structure manquante
let reportMarker = null;
const csrfToken = () => document.querySelector('meta[name="csrf-token"]')?.content || "";

function openReport(kind, facility = null) {
  state.reportReturn = state.view;
  state.report = { kind, facility, latlng: null };
  const form = $("report-form");
  form.reset();
  form.hidden = false;
  $("report-done").hidden = true;
  $("report-error").hidden = true;
  const missing = kind === "missing";
  $("report-title").textContent = missing ? "Signaler une structure manquante" : "Signaler une erreur";
  $("report-target").textContent = missing
    ? "Indiquez une structure de santé qui n'apparaît pas sur la carte."
    : `Structure : ${facility.properties.name || "Sans nom"}`;
  $("f-kind").hidden = missing;
  $("f-name").hidden = !missing;
  $("f-type").hidden = !missing;
  $("f-place").hidden = !missing;
  $("f-message-req").hidden = missing;
  form.elements.message.placeholder = missing
    ? "Adresse, quartier, téléphone, services… (facultatif)"
    : "Décrivez ce qui est faux et, si vous le savez, la bonne information.";
  $("report-place-status").textContent = "";
  removeReportMarker();
  showView("report");
}

function placeReportMarker(latlng) {
  state.reportPicking = false;
  map.getContainer().classList.remove("picking");
  state.report.latlng = latlng;
  $("report-error").hidden = true;
  setSheet("half");
  removeReportMarker();
  reportMarker = L.marker(latlng, {
    draggable: true,
    icon: L.divIcon({ className: "fac-icon", html: '<span class="report-pin">?</span>', iconSize: [30, 30], iconAnchor: [15, 15] }),
    zIndexOffset: 900,
  }).addTo(map);
  reportMarker.on("dragend", () => { state.report.latlng = reportMarker.getLatLng(); updatePlaceStatus(); });
  updatePlaceStatus();
}
function updatePlaceStatus() {
  const { lat, lng } = state.report.latlng;
  $("report-place-status").textContent = `Position : ${lat.toFixed(5)}, ${lng.toFixed(5)} — vous pouvez déplacer le repère.`;
  $("report-pick").textContent = "Replacer sur la carte";
}
function removeReportMarker() {
  if (reportMarker) { map.removeLayer(reportMarker); reportMarker = null; }
  state.reportPicking = false;
  map.getContainer().classList.remove("picking");
}
function closeReport() {
  removeReportMarker();
  state.report = null;
  showView(state.reportReturn || "area");
}

$("report-missing").addEventListener("click", () => openReport("missing"));
$("report-cancel").addEventListener("click", closeReport);
$("report-back").addEventListener("click", closeReport);
$("report-pick").addEventListener("click", () => {
  state.reportPicking = true;
  setSheet("peek");
  map.getContainer().classList.add("picking");
  $("report-place-status").textContent = "Cliquez sur la carte à l'emplacement de la structure.";
});

$("report-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const r = state.report;
  const showError = (msg) => { $("report-error").textContent = msg; $("report-error").hidden = false; };
  $("report-error").hidden = true;

  const payload = {
    message: form.elements.message.value.trim(),
    contact: form.elements.contact.value.trim(),
    website: form.elements.website.value,
  };
  if (r.kind === "missing") {
    Object.assign(payload, { kind: "missing", name: form.elements.name.value.trim(), facility_type: form.elements.facility_type.value });
    if (!payload.name) return showError("Indiquez le nom de la structure.");
    if (!r.latlng) return showError("Placez la structure sur la carte (bouton « Placer sur la carte »).");
    payload.lat = r.latlng.lat;
    payload.lng = r.latlng.lng;
  } else {
    Object.assign(payload, { kind: form.elements.kind.value, facility: r.facility.properties.id });
    if (payload.message.length < 5) return showError("Décrivez le problème en quelques mots.");
  }

  $("report-submit").disabled = true;
  try {
    const res = await fetch("/api/reports/", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRFToken": csrfToken() },
      body: JSON.stringify(payload),
    });
    if (res.status === 429) return showError("Trop de signalements envoyés depuis votre connexion. Réessayez plus tard.");
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const first = Object.values(data).flat()[0];
      return showError(typeof first === "string" ? first : "Le signalement n'a pas pu être envoyé.");
    }
    form.hidden = true;
    $("report-done").hidden = false;
    removeReportMarker();
  } catch (err) {
    console.error(err);
    showError("Connexion impossible. Vérifiez votre réseau et réessayez.");
  } finally {
    $("report-submit").disabled = false;
  }
});

// ---------------------------------------------------------------- tiroir mobile (panneau en bas de l'écran)
const mobileQuery = window.matchMedia("(max-width: 760px)");
const SHEET_ORDER = ["peek", "half", "full"];
const isMobile = () => mobileQuery.matches;

function sheetHeights() {
  const h = window.innerHeight;
  // « réduit » : poignée + titre + recherche + bouton « autour de moi »
  const btn = $("locate-btn");
  const peek = Math.min(btn.offsetTop + btn.offsetHeight + 14, h * 0.4);
  return { peek, half: Math.round(h * 0.52), full: Math.round(h * 0.9) };
}
function sheetTargetHeight() {
  return isMobile() ? sheetHeights()[$("sidebar").dataset.sheet || "peek"] : 0;
}
function sheetHeight() {
  return isMobile() ? $("sidebar").getBoundingClientRect().height : 0;
}
function applySheetHeight(px) {
  document.documentElement.style.setProperty("--sheet-h", `${Math.round(px)}px`);
}
function setSheet(stateName) {
  if (!isMobile()) return;
  $("sidebar").dataset.sheet = stateName;
  applySheetHeight(sheetHeights()[stateName]);
  if (stateName === "peek") $("sidebar").scrollTop = 0;
}
function sheetAtLeast(stateName) {
  if (!isMobile()) return;
  const current = $("sidebar").dataset.sheet || "peek";
  if (SHEET_ORDER.indexOf(current) < SHEET_ORDER.indexOf(stateName)) setSheet(stateName);
}

// Glisser la poignée (ou le haut du tiroir) avec le doigt
(() => {
  const handle = $("sheet-handle");
  const sidebar = $("sidebar");
  let startY = 0, startH = 0, moved = false, dragging = false;

  handle.addEventListener("pointerdown", (e) => {
    if (!isMobile()) return;
    dragging = true; moved = false;
    startY = e.clientY;
    startH = sidebar.getBoundingClientRect().height;
    sidebar.classList.add("dragging");
    document.body.classList.add("sheet-moving");
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dy = startY - e.clientY;
    if (Math.abs(dy) > 4) moved = true;
    const { peek, full } = sheetHeights();
    applySheetHeight(Math.max(peek * 0.8, Math.min(full, startH + dy)));
  });
  const end = (e) => {
    if (!dragging) return;
    dragging = false;
    sidebar.classList.remove("dragging");
    document.body.classList.remove("sheet-moving");
    const current = sidebar.dataset.sheet || "peek";
    if (!moved) {   // simple toucher : on passe à la hauteur suivante
      const next = SHEET_ORDER[(SHEET_ORDER.indexOf(current) + 1) % SHEET_ORDER.length];
      return setSheet(next);
    }
    // On s'arrête sur la hauteur la plus proche (avec un petit bonus pour la direction du geste)
    const h = sidebar.getBoundingClientRect().height + (startY - e.clientY > 0 ? 40 : -40);
    const heights = sheetHeights();
    const nearest = SHEET_ORDER.reduce((a, b) => (Math.abs(heights[b] - h) < Math.abs(heights[a] - h) ? b : a));
    setSheet(nearest);
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
  handle.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const current = sidebar.dataset.sheet || "peek";
      setSheet(SHEET_ORDER[(SHEET_ORDER.indexOf(current) + 1) % SHEET_ORDER.length]);
    }
  });
})();

// Taper une recherche : plein écran pour voir les résultats au-dessus du clavier
$("search").addEventListener("focus", () => sheetAtLeast("full"));

// Passage mobile ⇄ ordinateur, rotation de l'écran
function onLayoutChange() {
  if (isMobile()) {
    setSheet($("sidebar").dataset.sheet || "peek");
    zoomControl.setPosition("bottomright");   // mobile : zoom en bas à droite, au-dessus du tiroir
  } else {
    document.documentElement.style.removeProperty("--sheet-h");
    zoomControl.setPosition("topright");      // ordinateur : zoom puis maison, en haut à droite
    homeControl.setPosition("topright");
  }
}
mobileQuery.addEventListener("change", onLayoutChange);
window.addEventListener("resize", () => { if (isMobile()) setSheet($("sidebar").dataset.sheet || "peek"); });
onLayoutChange();

loadScope();
