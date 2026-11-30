// Location and search helpers. Pure functions: no API key, no network, easy to test.
// Distances use the haversine formula (great-circle distance on a sphere).

export type Place = {
  id: string;
  name: string;
  category: string;
  tags: string[];
  lat: number;
  lng: number;
  hours: string;
  note: string;
};

export type LatLng = { lat: number; lng: number };

const EARTH_RADIUS_M = 6_371_000;
const WALK_M_PER_MIN = 80; // about 4.8 km/h

const rad = (d: number) => (d * Math.PI) / 180;

export function validLatLng(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

export function haversineM(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function walkMinutes(distanceM: number): number {
  return Math.max(1, Math.round(distanceM / WALK_M_PER_MIN));
}

export type Near = Place & { distanceM: number; walkMin: number };

export function nearest(places: Place[], pos: LatLng, limit = 5): Near[] {
  return places
    .map((p) => {
      const distanceM = Math.round(haversineM(pos, p));
      return { ...p, distanceM, walkMin: walkMinutes(distanceM) };
    })
    .sort((a, b) => a.distanceM - b.distanceM)
    .slice(0, limit);
}

// Simple ranked search: name starts with query > name contains > tag or category match > note match.
export function searchPlaces(places: Place[], query: string, category?: string): Place[] {
  const q = query.trim().toLowerCase();
  const scored = places
    .filter((p) => !category || category === "all" || p.category === category)
    .map((p) => {
      if (!q) return { p, s: 1 };
      const name = p.name.toLowerCase();
      let s = 0;
      if (name.startsWith(q)) s = 4;
      else if (name.includes(q)) s = 3;
      else if (p.category.toLowerCase().includes(q) || p.tags.some((t) => t.toLowerCase().includes(q))) s = 2;
      else if (p.note.toLowerCase().includes(q)) s = 1;
      return { p, s };
    })
    .filter((x) => x.s > 0);
  scored.sort((a, b) => b.s - a.s || a.p.name.localeCompare(b.p.name));
  return scored.map((x) => x.p);
}

// Google Maps URL scheme links (documented, need no API key).
export function mapsDirectionsUrl(p: LatLng): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=walking`;
}
export function mapsPlaceUrl(p: LatLng): string {
  return `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`;
}
