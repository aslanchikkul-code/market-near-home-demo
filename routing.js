const pickupAddress = 'Москва, Большая Котельническая, 35';
// Учебная точка расчёта маршрута у Котельнической набережной, 29.
const storePoint = [37.6461991271883, 55.7420298078278];
const packingMinutes = 20;
const moscowBounds = '37.31,55.49,37.95,55.93';

function normalizeStreet(value) {
  return value.toLowerCase().replaceAll('ё', 'е')
    .replace(/[^а-яa-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

function addressStreet(value) {
  return normalizeStreet(value).split(' ').filter(word => word !== 'улица' && word !== 'ул').join(' ');
}

async function requestJson(url, signal) {
  const response = await fetch(url, {signal, credentials: 'omit'});
  if (!response.ok) throw new Error('Сервис маршрутов недоступен');
  return response.json();
}

function splitAddressQuery(value) {
  const query = value.replace(/^\s*(?:г[.\s]+)?москва(?:[\s,]+|$)/i, '').trim();
  const comma = query.indexOf(',');
  if (comma !== -1) {
    return {street: query.slice(0, comma).trim(), number: query.slice(comma + 1).trim(), wantsHouse: true};
  }
  const address = /^(.*?)\s+(\d[\dа-яa-z/.-]*(?:\s*(?:с(?:тр(?:оение)?)?|к(?:орпус)?)\.?\s*\d*[а-яa-z]?)?)$/i.exec(query);
  if (address && addressStreet(address[1])) return {street: address[1], number: address[2], wantsHouse: true};
  return {street: query, number: '', wantsHouse: false};
}

function houseNumberKey(number) {
  return number.toLowerCase().replace(/строение|стр\.?/g, 'с').replace(/корпус/g, 'к')
    .replace(/[\s.]+/g, '').replace(/^д(?:ом)?(?=\d)/, '');
}

function validAddressPoint(point) {
  return Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
}

async function findAddressSuggestions({street, number, wantsHouse}, signal) {
  const streetKey = addressStreet(street);
  const streetType = /(?:^| )(улица|ул|переулок|пер|проспект|просп|бульвар|набережная|наб|проезд|шоссе|площадь|пл|тупик|аллея|просек|линия)(?: |$)/;
  const searchStreet = streetType.test(normalizeStreet(street)) ? street : 'улица ' + street;
  const prefix = houseNumberKey(number);
  const params = new URLSearchParams({
    q: wantsHouse ? searchStreet + ' ' + number + ' Москва' : street,
    layer: wantsHouse ? 'house' : 'street',
    limit: wantsHouse ? '40' : '25', lang: 'default', bbox: moscowBounds
  });
  const result = await requestJson('https://photon.komoot.io/api/?' + params, signal);
  const collator = new Intl.Collator('ru', {numeric: true});
  const suggestions = new Map();
  for (const feature of result.features ?? []) {
    const p = feature.properties ?? {};
    const name = wantsHouse ? p.street : p.name;
    if (typeof name !== 'string' || !name.trim()) continue;
    const key = addressStreet(name);
    const point = feature.geometry?.coordinates;
    if (wantsHouse) {
      if (!p.housenumber || !validAddressPoint(point) || !key.startsWith(streetKey)) continue;
      const house = String(p.housenumber);
      const houseKey = houseNumberKey(house);
      if (!houseKey.startsWith(prefix)) continue;
      const id = key + '|' + houseKey;
      if (!suggestions.has(id)) {
        suggestions.set(id, {
          label: name + ', ' + house, point, district: p.district,
          rank: (key === streetKey ? 0 : 2) + (houseKey === prefix ? 0 : 1)
        });
      }
    } else if (!suggestions.has(key)) {
      const normalizedPrefix = streetKey.replace(/[ьъ]$/, '');
      const rank = key === streetKey ? 0 : key.startsWith(normalizedPrefix) ? 1 : 2;
      suggestions.set(key, {label: name, district: p.district, rank});
    }
  }
  return Array.from(suggestions.values()).sort((left, right) =>
    left.rank - right.rank || collator.compare(left.label, right.label)
  ).slice(0, 8);
}

async function estimateDelivery(point, signal) {
  const path = storePoint.join(',') + ';' + point.join(',');
  const route = await requestJson('https://routing.openstreetmap.de/routed-car/route/v1/driving/' + path +
    '?overview=full&geometries=geojson&steps=false&generate_hints=false', signal);
  const bestRoute = route.routes?.[0];
  if (route.code !== 'Ok' || !Number.isFinite(bestRoute?.duration) || !Number.isFinite(bestRoute.distance)) {
    throw new Error('Маршрут не рассчитан');
  }
  const driveMinutes = Math.max(1, Math.ceil(bestRoute.duration / 60));
  const geometry = bestRoute.geometry;
  const routePoints = geometry?.type === 'LineString' && Array.isArray(geometry.coordinates) &&
    geometry.coordinates.length >= 2 && geometry.coordinates.every(pair =>
      Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite)) ? geometry.coordinates : null;
  return {
    driveMinutes,
    distanceKm: bestRoute.distance / 1000,
    totalMinutes: packingMinutes + driveMinutes,
    routePoints,
    destinationPoint: point
  };
}
