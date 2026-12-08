// -----------------------------------------------------------------------------
// The nearest municipality or station of a point (pure).
// -----------------------------------------------------------------------------

const RAD = Math.PI / 180;

/** Great-circle distance in km. */
export function distanceKm(a, b) {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The entry of `list` nearest to `point` ({ lat, lon }) within `maxKm`, or
 * null. Ties keep the first entry (the order of Meteocat), so the choice is
 * stable.
 */
export function nearest(list, point, maxKm) {
  let best = null;
  let bestKm = Infinity;
  for (const item of list ?? []) {
    const km = distanceKm(point, item);
    if (km < bestKm) {
      best = item;
      bestKm = km;
    }
  }
  return best && bestKm <= maxKm ? best : null;
}
