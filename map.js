/**
 * OSET Zone Checker — map.js
 *
 * Loads 4 KMZ files, converts them to GeoJSON, renders them as styled
 * Leaflet polygon layers, and detects which layer(s) contain a map click.
 *
 * Dependencies (loaded via CDN in index.html):
 *   Leaflet 1.9, JSZip 3.10, @mapbox/togeojson 0.16, @turf/turf 6.5
 */

/* ─────────────────────────────────────────────
   Layer configuration
   Each entry defines a KMZ file, a display name,
   and a colour used for both the polygon stroke/fill
   and the dot in the result dialog.
───────────────────────────────────────────── */
const LAYER_CONFIG = [
  {
    file: 'LakesBuffer.kmz',
    name: 'Lakes Buffer',
    color: '#29dd19ff',       // blue
  },
  {
    file: 'LakesCatchmemts.kmz',
    name: 'Lakes Catchments',
    color: '#38b2ac',       // teal
  },
  {
    file: 'MaintenanceZones.kmz',
    name: 'Maintenance Zones',
    color: '#ed8936',       // orange
  },
  {
    file: 'ReticulationZones.kmz',
    name: 'Reticulation Zones',
    color: '#9f7aea',       // purple
  },
];

/* ─────────────────────────────────────────────
   Initialise Leaflet map
───────────────────────────────────────────── */
const map = L.map('map', {
  center: [-36.85, 174.76],   // Default: Auckland — will auto-fit once layers load
  zoom: 10,
  zoomControl: true,
});

// OpenStreetMap tile layer
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  maxZoom: 19,
}).addTo(map);

/* ─────────────────────────────────────────────
   State
───────────────────────────────────────────── */
const loadedLayers = [];   // { name, color, geojsonData, leafletLayer }
let clickMarker = null;    // The temporary pin dropped on click

/* ─────────────────────────────────────────────
   Modal helpers
───────────────────────────────────────────── */
const backdrop = document.getElementById('modal-backdrop');
const modalIcon = document.getElementById('modal-icon');
const modalTitle = document.getElementById('modal-title');
const modalSubtitle = document.getElementById('modal-subtitle');
const modalBody = document.getElementById('modal-body');
const closeBtn = document.getElementById('modal-close-btn');

function openModal(hits, latlng) {
  const coordStr = `${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)}`;

  if (hits.length > 0) {
    modalIcon.textContent = '✅';
    modalIcon.className = 'modal-icon inside';
    modalTitle.textContent = hits.length === 1
      ? 'Inside 1 zone'
      : `Inside ${hits.length} zones`;
    modalSubtitle.textContent = coordStr;

    const ul = document.createElement('ul');
    ul.className = 'layer-list';
    hits.forEach(h => {
      const li = document.createElement('li');
      const dot = document.createElement('span');
      dot.className = 'layer-dot';
      dot.style.background = h.color;
      li.appendChild(dot);
      li.appendChild(document.createTextNode(h.name));
      ul.appendChild(li);
    });
    modalBody.innerHTML = '';
    modalBody.appendChild(ul);
  } else {
    modalIcon.textContent = '🚫';
    modalIcon.className = 'modal-icon outside';
    modalTitle.textContent = 'Outside all zones';
    modalSubtitle.textContent = coordStr;
    modalBody.innerHTML = `
      <div class="outside-msg">
        The selected point does not fall within any of the loaded zone layers.
      </div>`;
  }

  backdrop.classList.add('visible');
}

function closeModal() {
  backdrop.classList.remove('visible');
}

closeBtn.addEventListener('click', closeModal);

// Close on backdrop click (outside the modal card)
backdrop.addEventListener('click', e => {
  if (e.target === backdrop) closeModal();
});

// Close on Escape key
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeModal();
});

/* ─────────────────────────────────────────────
   KMZ loading pipeline
   KMZ is a ZIP file. The main KML is the first
   *.kml entry inside the archive.
───────────────────────────────────────────── */

/**
 * Fetch a KMZ file, unzip it, find the KML entry,
 * and convert it to a GeoJSON FeatureCollection.
 *
 * @param {string} url  - path to the .kmz file
 * @returns {Promise<Object>} GeoJSON FeatureCollection
 */
async function loadKmz(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status}`);

  const arrayBuffer = await response.arrayBuffer();
  const zip = await JSZip.loadAsync(arrayBuffer);

  // Find the primary KML file (usually doc.kml or the first *.kml)
  const kmlFile =
    zip.file('doc.kml') ||
    zip.file(/\.kml$/i)[0];

  if (!kmlFile) throw new Error(`No KML found inside ${url}`);

  const kmlText = await kmlFile.async('string');
  const parser = new DOMParser();
  const kmlDom = parser.parseFromString(kmlText, 'text/xml');

  return toGeoJSON.kml(kmlDom);
}

/* ─────────────────────────────────────────────
   Render a GeoJSON layer onto the map
───────────────────────────────────────────── */
function addGeoJsonLayer(geojson, config) {
  const leafletLayer = L.geoJSON(geojson, {
    style: () => ({
      color: config.color,
      weight: 2,
      opacity: 0.85,
      fillColor: config.color,
      fillOpacity: 0.12,
    }),
    // Allow Polygon, MultiPolygon, and GeometryCollection (which may contain polygons)
    filter: feature =>
      feature.geometry &&
      (
        ['Polygon', 'MultiPolygon'].includes(feature.geometry.type) ||
        (feature.geometry.type === 'GeometryCollection' &&
          feature.geometry.geometries.some(g =>
            ['Polygon', 'MultiPolygon'].includes(g.type)))
      ),
    onEachFeature: (feature, layer) => {
      // Tooltip showing the feature's name if it has one
      const label =
        feature.properties?.name ||
        feature.properties?.Name ||
        config.name;
      layer.bindTooltip(label, { sticky: true, opacity: 0.85 });
    },
  }).addTo(map);

  loadedLayers.push({
    name: config.name,
    color: config.color,
    geojsonData: geojson,
    leafletLayer,
  });

  return leafletLayer;
}

/* ─────────────────────────────────────────────
   Point-in-polygon check using Turf
───────────────────────────────────────────── */
function getHitLayers(latlng) {
  const point = turf.point([latlng.lng, latlng.lat]);

  return loadedLayers.filter(layer => {
    // Iterate over every feature in the collection
    return layer.geojsonData.features.some(feature => {
      if (!feature.geometry) return false;
      const type = feature.geometry.type;

      if (type === 'Polygon' || type === 'MultiPolygon') {
        try {
          return turf.booleanPointInPolygon(point, feature);
        } catch (_) {
          return false;
        }
      }
      // GeometryCollection: check each inner polygon geometry
      if (type === 'GeometryCollection') {
        return feature.geometry.geometries.some(geom => {
          if (!['Polygon', 'MultiPolygon'].includes(geom.type)) return false;
          try {
            return turf.booleanPointInPolygon(point, turf.feature(geom));
          } catch (_) {
            return false;
          }
        });
      }
      return false;
    });
  });
}

/* ─────────────────────────────────────────────
   Map click handler
───────────────────────────────────────────── */
map.on('click', e => {
  // Remove previous marker
  if (clickMarker) {
    clickMarker.remove();
    clickMarker = null;
  }

  // Drop a subtle pin
  clickMarker = L.circleMarker(e.latlng, {
    radius: 7,
    color: '#fff',
    weight: 2,
    fillColor: '#4f8ef7',
    fillOpacity: 0.9,
  }).addTo(map);

  const hits = getHitLayers(e.latlng);
  openModal(hits, e.latlng);
});

/* ─────────────────────────────────────────────
   Initialise – load all KMZ layers
───────────────────────────────────────────── */
async function init() {
  const overlay = document.getElementById('loading-overlay');
  const loadingSub = overlay.querySelector('.loading-sub');

  const bounds = L.latLngBounds();
  let anyBounds = false;
  const errors = [];

  for (const config of LAYER_CONFIG) {
    loadingSub.textContent = `Loading ${config.name}…`;
    try {
      const geojson = await loadKmz(config.file);
      const layer = addGeoJsonLayer(geojson, config);

      // Extend the auto-fit bounds
      if (layer.getBounds && layer.getBounds().isValid()) {
        bounds.extend(layer.getBounds());
        anyBounds = true;
      }
    } catch (err) {
      console.error(`[OSET] Error loading ${config.file}:`, err);
      errors.push(config.name);
    }
  }

  // Auto-zoom to show all loaded layers
  if (anyBounds) {
    map.fitBounds(bounds, { padding: [30, 30] });
  }

  // Hide loading overlay
  overlay.classList.add('hidden');
  setTimeout(() => { overlay.style.display = 'none'; }, 450);

  // Warn in console if any layers failed
  if (errors.length) {
    console.warn('[OSET] Failed to load layers:', errors.join(', '));
  }
}

init();
