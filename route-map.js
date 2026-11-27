const mapPanel = document.getElementById('route-map-panel');
const mapFrame = document.getElementById('route-map-frame');
const mapContainer = document.getElementById('route-map');
const mapStatus = document.getElementById('route-map-status');
const routeCanvas = document.getElementById('route-sketch');
const mapLibreAssets = 'https://unpkg.com/maplibre-gl@6.19.0/dist/';
let loadingMapLibrary;
let deliveryMap;
let mapAttempt = 0;
let mapTimeout;

function loadMapLibrary() {
  if (!loadingMapLibrary) {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = mapLibreAssets + 'maplibre-gl.css';
    const stylesheet = new Promise((resolve, reject) => {
      css.onload = resolve;
      css.onerror = reject;
    });
    document.head.append(css);
    loadingMapLibrary = Promise.all([import(mapLibreAssets + 'maplibre-gl.mjs'), stylesheet])
      .then(([library]) => library)
      .catch(error => {
        css.remove();
        loadingMapLibrary = undefined;
        throw error;
      });
  }
  return loadingMapLibrary;
}

function removeDeliveryMap() {
  clearTimeout(mapTimeout);
  deliveryMap?.remove();
  deliveryMap = undefined;
  mapFrame.classList.remove('is-ready');
  mapContainer.inert = true;
}

function clearDeliveryRoute() {
  mapAttempt++;
  removeDeliveryMap();
  mapPanel.hidden = true;
  mapStatus.textContent = '';
  document.getElementById('route-map-destination').textContent = '';
}

function resizeDeliveryMap() {
  if (deliveryMap && mapContainer.offsetWidth) deliveryMap.resize();
}

function drawRouteSketch(points, start, destination) {
  const ctx = routeCanvas.getContext('2d');
  if (!ctx) return;
  const {width, height} = routeCanvas;
  const longitudeScale = Math.cos(start[1] * Math.PI / 180);
  const project = ([lon, lat]) => [lon * longitudeScale, lat];
  const all = [...points, start, destination].map(project);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of all) {
    minX = Math.min(x, minX);
    maxX = Math.max(x, maxX);
    minY = Math.min(y, minY);
    maxY = Math.max(y, maxY);
  }
  const scale = Math.min((width - 90) / Math.max(maxX - minX, .0001), (height - 90) / Math.max(maxY - minY, .0001));
  const toCanvas = point => {
    const [x, y] = project(point);
    return [width / 2 + (x - (minX + maxX) / 2) * scale, height / 2 - (y - (minY + maxY) / 2) * scale];
  };
  ctx.clearRect(0, 0, width, height);
  ctx.beginPath();
  ctx.moveTo(...toCanvas(points[0]));
  for (const point of points.slice(1)) ctx.lineTo(...toCanvas(point));
  ctx.strokeStyle = '#6940a4';
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
  for (const [point, color, label] of [[start, '#326636', '1'], [destination, '#a4132d', '2']]) {
    const [x, y] = toCanvas(point);
    ctx.beginPath();
    ctx.arc(x, y, 17, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.fillStyle = '#fff6eb';
    ctx.font = 'bold 19px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y);
  }
}

async function showDeliveryRoute(estimate, destination) {
  clearDeliveryRoute();
  const attempt = mapAttempt;
  const points = estimate.routePoints;
  mapPanel.hidden = false;
  document.getElementById('route-map-destination').textContent = destination;
  mapFrame.hidden = !points;
  if (!points) {
    mapStatus.textContent = 'Сервис вернул время, но не прислал линию маршрута.';
    return;
  }

  drawRouteSketch(points, storePoint, estimate.destinationPoint);
  mapStatus.textContent = 'Загружаем карту улиц…';
  const fallback = () => {
    if (attempt !== mapAttempt) return;
    mapAttempt++;
    removeDeliveryMap();
    mapStatus.textContent = 'Карта улиц не загрузилась. На схеме виден рассчитанный маршрут.';
  };
  mapTimeout = setTimeout(fallback, 11000);

  try {
    const library = await loadMapLibrary();
    if (attempt !== mapAttempt) return;
    const bounds = new library.LngLatBounds(storePoint, storePoint);
    bounds.extend(estimate.destinationPoint);
    for (const point of points) bounds.extend(point);
    const map = new library.Map({
      container: mapContainer,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      bounds,
      fitBoundsOptions: {padding: 30, maxZoom: 15, duration: 0},
      scrollZoom: false,
      dragRotate: false,
      cooperativeGestures: true,
      locale: {'NavigationControl.ZoomIn': 'Приблизить', 'NavigationControl.ZoomOut': 'Отдалить'}
    });
    deliveryMap = map;
    map.addControl(new library.NavigationControl({showCompass: false}), 'top-right');
    map.once('load', () => {
      if (attempt !== mapAttempt) return;
      try {
        map.addSource('delivery-route', {type: 'geojson', data: {
          type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: points}
        }});
        const lineStyle = {'line-cap': 'round', 'line-join': 'round'};
        map.addLayer({id: 'route-border', source: 'delivery-route', type: 'line', layout: lineStyle,
          paint: {'line-color': '#fff6eb', 'line-width': 9}});
        map.addLayer({id: 'route-line', source: 'delivery-route', type: 'line', layout: lineStyle,
          paint: {'line-color': '#6940a4', 'line-width': 5}});
        for (const [point, label, className] of [
          [storePoint, '1', 'route-pin'], [estimate.destinationPoint, '2', 'route-pin destination']
        ]) {
          const marker = document.createElement('span');
          marker.className = className;
          marker.textContent = label;
          marker.setAttribute('aria-hidden', 'true');
          new library.Marker({element: marker}).setLngLat(point).addTo(map);
        }
        map.once('idle', () => {
          if (attempt !== mapAttempt) return;
          clearTimeout(mapTimeout);
          mapFrame.classList.add('is-ready');
          mapContainer.inert = false;
          mapStatus.textContent = '';
        });
      } catch {
        fallback();
      }
    });
  } catch {
    fallback();
  }
}
