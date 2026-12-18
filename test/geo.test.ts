import test from "node:test";
import assert from "node:assert/strict";
import { haversineM, nearest, searchPlaces, validLatLng, walkMinutes, mapsDirectionsUrl, type Place } from "../src/geo.ts";

// Generic sample points (a small business park), used only to test the geo helpers.
const P = (id: string, name: string, category: string, tags: string[], lat: number, lng: number): Place => ({ id, name, category, tags, lat, lng, hours: "9-5", note: "" });
const places: Place[] = [P("gate", "Main Gate", "access", ["entry"], 12.9000, 77.5000), P("library", "Library", "study", ["books"], 12.9010, 77.5010), P("canteen", "Canteen", "food", ["tea", "snacks"], 12.9005, 77.5020), P("lab", "Lab", "study", ["computers"], 12.9020, 77.5015)];

test("haversine: known distances", () => {
  assert.equal(Math.round(haversineM({ lat: 0, lng: 0 }, { lat: 0, lng: 0 })), 0);
  // one degree of latitude is about 111.2 km
  const d = haversineM({ lat: 0, lng: 0 }, { lat: 1, lng: 0 });
  assert.ok(d > 111_000 && d < 111_400, String(d));
});

test("walking time is at least 1 minute and scales", () => {
  assert.equal(walkMinutes(10), 1);
  assert.equal(walkMinutes(800), 10);
});

test("nearest is sorted and limited", () => {
  const gate = places.find((p) => p.id === "gate")!;
  const r = nearest(places, gate, 3);
  assert.equal(r.length, 3);
  assert.equal(r[0].id, "gate");
  assert.ok(r[0].distanceM <= r[1].distanceM && r[1].distanceM <= r[2].distanceM);
});

test("coordinate validation", () => {
  assert.equal(validLatLng(12.9, 77.5), true);
  assert.equal(validLatLng(91, 0), false);
  assert.equal(validLatLng(0, 181), false);
  assert.equal(validLatLng(NaN, 0), false);
});

test("search ranks name matches first and filters by category", () => {
  assert.equal(searchPlaces(places, "lib")[0].id, "library");
  assert.ok(searchPlaces(places, "tea").some((p) => p.id === "canteen")); // tag match
  assert.ok(searchPlaces(places, "", "food").every((p) => p.category === "food"));
  assert.equal(searchPlaces(places, "zzzz").length, 0);
});

test("Google Maps link has the destination", () => {
  assert.match(mapsDirectionsUrl({ lat: 1.5, lng: 2.5 }), /destination=1\.5,2\.5/);
});
