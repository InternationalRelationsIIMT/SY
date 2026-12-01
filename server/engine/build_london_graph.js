import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  projectLatLon,
  haversineKm,
  getThamesLatAtLon,
  validatePreset,
  runSpatialAssertions,
} from './graph.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const CENTRAL_RAW = [
  ['westminster', 'Westminster', 'Westminster', 51.5008, -0.1246, true],
  ['st_jamess_park', "St James's Park", 'Westminster', 51.4994, -0.1335, false],
  ['victoria', 'Victoria', 'Westminster', 51.4965, -0.1447, true],
  ['green_park', 'Green Park', 'Mayfair', 51.5067, -0.1428, true],
  ['bond_street', 'Bond Street', 'Mayfair', 51.5142, -0.1494, false],
  ['piccadilly_circus', 'Piccadilly Circus', 'Soho', 51.5098, -0.1342, false],
  ['leicester_square', 'Leicester Square', 'Soho', 51.5113, -0.1281, false],
  ['oxford_circus', 'Oxford Circus', 'Soho', 51.5152, -0.1415, true],
  ['tottenham_court_road', 'Tottenham Court Road', 'Soho', 51.5165, -0.1310, false],
  ['trafalgar_square', 'Trafalgar Square', 'Covent Garden', 51.5080, -0.1281, false],
  ['covent_garden', 'Covent Garden', 'Covent Garden', 51.5129, -0.1243, false],
  ['holborn', 'Holborn', 'Covent Garden', 51.5174, -0.1200, true],
  ['temple', 'Temple', 'Covent Garden', 51.5111, -0.1141, false],
  ['russell_square', 'Russell Square', 'Bloomsbury', 51.5230, -0.1244, false],
  ['euston', 'Euston', 'Bloomsbury', 51.5282, -0.1337, false],
  ['kings_cross', "King's Cross St Pancras", 'Bloomsbury', 51.5308, -0.1238, true],
  ['warren_street', 'Warren Street', 'Bloomsbury', 51.5247, -0.1384, false],
  ['camden_town', 'Camden Town', 'Camden', 51.5392, -0.1426, true],
  ['regents_park', "Regent's Park", 'Camden', 51.5234, -0.1466, false],
  ['baker_street', 'Baker Street', 'Camden', 51.5226, -0.1571, true],
  ['south_kensington', 'South Kensington', 'Kensington', 51.4941, -0.1738, true],
  ['gloucester_road', 'Gloucester Road', 'Kensington', 51.4945, -0.1829, false],
  ['high_street_kensington', 'High Street Kensington', 'Kensington', 51.5009, -0.1925, false],
  ['marble_arch', 'Marble Arch', 'Hyde Park', 51.5136, -0.1586, false],
  ['hyde_park_corner', 'Hyde Park Corner', 'Hyde Park', 51.5027, -0.1527, false],
  ['knightsbridge', 'Knightsbridge', 'Hyde Park', 51.5015, -0.1607, false],
  ['paddington', 'Paddington', 'Hyde Park', 51.5154, -0.1755, true],
  ['st_pauls', "St Paul's", 'City of London', 51.5146, -0.0973, false],
  ['blackfriars', 'Blackfriars', 'City of London', 51.5117, -0.1031, false],
  ['bank', 'Bank', 'City of London', 51.5133, -0.0890, true],
  ['liverpool_street', 'Liverpool Street', 'City of London', 51.5178, -0.0823, true],
  ['tower_hill', 'Tower Hill', 'City of London', 51.5098, -0.0766, false],
  ['waterloo', 'Waterloo', 'South Bank', 51.5036, -0.1143, true],
  ['southwark', 'Southwark', 'South Bank', 51.5040, -0.1052, false],
  ['london_bridge', 'London Bridge', 'South Bank', 51.5052, -0.0864, true],
  ['tower_bridge', 'Tower Bridge', 'South Bank', 51.5040, -0.0750, false],
  ['old_street', 'Old Street', 'Shoreditch', 51.5263, -0.0873, false],
  ['shoreditch_high_street', 'Shoreditch High Street', 'Shoreditch', 51.5233, -0.0752, false],
  ['whitechapel', 'Whitechapel', 'Shoreditch', 51.5195, -0.0612, true],
  ['bethnal_green', 'Bethnal Green', 'Shoreditch', 51.5270, -0.0549, false],
  ['canada_water', 'Canada Water', 'Docklands', 51.4979, -0.0502, false],
  ['limehouse', 'Limehouse', 'Docklands', 51.5123, -0.0396, false],
  ['canary_wharf', 'Canary Wharf', 'Docklands', 51.5054, -0.0235, true],
  ['north_greenwich', 'North Greenwich', 'Docklands', 51.5005, 0.0039, false],
];

const EXTENDED_EXTRA = [
  ['angel', 'Angel', 'Islington', 51.5322, -0.1058, false],
  ['highbury_and_islington', 'Highbury and Islington', 'Islington', 51.5460, -0.1040, true],
  ['canonbury', 'Canonbury', 'Islington', 51.5485, -0.0925, false],
  ['vauxhall', 'Vauxhall', 'Lambeth', 51.4861, -0.1253, true],
  ['elephant_and_castle', 'Elephant and Castle', 'Lambeth', 51.4943, -0.1001, true],
  ['oval', 'Oval', 'Lambeth', 51.4819, -0.1129, false],
  ['sloane_square', 'Sloane Square', 'Chelsea', 51.4924, -0.1565, false],
  ['battersea_power_station', 'Battersea Power Station', 'Chelsea', 51.4797, -0.1466, false],
  ['notting_hill_gate', 'Notting Hill Gate', 'Notting Hill', 51.5094, -0.1967, false],
  ['queensway', 'Queensway', 'Notting Hill', 51.5107, -0.1877, false],
  ['marylebone', 'Marylebone', 'Marylebone', 51.5225, -0.1631, false],
  ['hackney_central', 'Hackney Central', 'East London', 51.5470, -0.0560, false],
  ['stratford', 'Stratford', 'East London', 51.5416, -0.0042, true],
  ['bermondsey', 'Bermondsey', 'South Bank', 51.4979, -0.0637, false],
  ['wapping', 'Wapping', 'Docklands', 51.5043, -0.0558, false],
  ['greenwich', 'Greenwich', 'Docklands', 51.4781, -0.0149, false],
];

// 29 real Thames polyline coordinates from Putney to Greenwich via the central bridges & Isle of Dogs
const THAMES_POINTS = [
  [51.4675, -0.2140], // Putney Bridge
  [51.4648, -0.1950], // Wandsworth Bridge
  [51.4750, -0.1745], // Battersea Bridge
  [51.4782, -0.1660], // Albert Bridge
  [51.4832, -0.1510], // Chelsea Bridge
  [51.4858, -0.1365], // Nine Elms
  [51.4876, -0.1270], // Vauxhall Bridge
  [51.4945, -0.1225], // Lambeth Bridge
  [51.5009, -0.1219], // Westminster Bridge
  [51.5062, -0.1190], // Hungerford Bridge
  [51.5085, -0.1165], // Waterloo Bridge
  [51.5101, -0.1045], // Blackfriars Bridge
  [51.5090, -0.0985], // Millennium Bridge
  [51.5085, -0.0940], // Southwark Bridge
  [51.5080, -0.0875], // London Bridge
  [51.5060, -0.0755], // Tower Bridge
  [51.5030, -0.0660], // Shad Thames
  [51.5015, -0.0550], // Wapping / Rotherhithe
  [51.5055, -0.0450], // Limehouse Basin
  [51.5080, -0.0365], // Narrow Street
  [51.5020, -0.0305], // Westferry
  [51.4920, -0.0245], // Millwall
  [51.4855, -0.0125], // Island Gardens
  [51.4850, -0.0055], // Greenwich Foot Tunnel
  [51.4940, 0.0005],  // Blackwall Point West
  [51.5038, 0.0020],  // North Greenwich Tip
  [51.5025, 0.0085],  // Peninsula East
  [51.4960, 0.0110],  // Bugsby's Reach
  [51.4865, 0.0050],  // Charlton / East Greenwich
];

const HYDE_PARK_POLY = [
  [51.5122, -0.1875],
  [51.5130, -0.1592],
  [51.5032, -0.1518],
  [51.5008, -0.1605],
  [51.5004, -0.1775],
  [51.5022, -0.1885],
];

const REGENTS_PARK_POLY = [
  [51.5362, -0.1565],
  [51.5365, -0.1455],
  [51.5295, -0.1430],
  [51.5242, -0.1462],
  [51.5238, -0.1568],
  [51.5315, -0.1605],
];

const SOUTH_OF_THAMES_IDS = new Set([
  'waterloo',
  'southwark',
  'london_bridge',
  'tower_bridge',
  'canada_water',
  'north_greenwich',
  'vauxhall',
  'elephant_and_castle',
  'oval',
  'battersea_power_station',
  'bermondsey',
  'greenwich',
]);

// Real bridge/tunnel pairs allowed for taxi crossings across the Thames
const ALLOWED_BRIDGE_PAIRS = new Set([
  'waterloo|westminster',
  'temple|waterloo',
  'blackfriars|southwark',
  'bank|london_bridge',
  'london_bridge|st_pauls',
  'tower_bridge|tower_hill',
  'battersea_power_station|sloane_square',
  'st_jamess_park|vauxhall',
  'vauxhall|victoria',
  'vauxhall|westminster',
  'canada_water|wapping',
  'canary_wharf|north_greenwich',
  'canary_wharf|greenwich',
  'canada_water|limehouse',
]);

function pairKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function buildNodes(rawList) {
  return rawList.map(([id, name, district, lat, lon, isUnderground]) => {
    const { x, y } = projectLatLon(lat, lon);
    return {
      id,
      name,
      district,
      lat,
      lon,
      x,
      y,
      isUnderground,
      southOfThames: SOUTH_OF_THAMES_IDS.has(id),
    };
  });
}

function buildEdges(nodes, isExtended) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = [];
  const edgeKeys = new Set();

  const addEdge = (a, b, transport) => {
    if (!byId.has(a) || !byId.has(b) || a === b) return false;
    const key = `${pairKey(a, b)}:${transport}`;
    if (edgeKeys.has(key)) return false;
    edgeKeys.add(key);
    edges.push({
      id: `${transport}_${a}_${b}`,
      from: a < b ? a : b,
      to: a < b ? b : a,
      transport,
    });
    return true;
  };

  // 1. TAXI EDGES
  // Connect pairs within 1.3 km that do not illegally cross the Thames; cap taxi degree at 5.
  const taxiCount = new Map(nodes.map((n) => [n.id, 0]));
  const candidates = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      const d = haversineKm(a.lat, a.lon, b.lat, b.lon);
      const crosses = a.southOfThames !== b.southOfThames;
      if (crosses && !ALLOWED_BRIDGE_PAIRS.has(pairKey(a.id, b.id))) continue;
      if (d <= 1.32) {
        candidates.push({ a: a.id, b: b.id, d });
      }
    }
  }
  // Prioritize real bridge crossings and shortest distances, keeping degree <= 4 initially so sparse nodes get room
  candidates.sort((x, y) => {
    const ax = byId.get(x.a).southOfThames !== byId.get(x.b).southOfThames ? -0.35 : 0;
    const ay = byId.get(y.a).southOfThames !== byId.get(y.b).southOfThames ? -0.35 : 0;
    return x.d + ax - (y.d + ay);
  });

  // Ensure key bridges first
  const mustBridges = [
    ['westminster', 'waterloo'],
    ['temple', 'waterloo'],
    ['blackfriars', 'southwark'],
    ['bank', 'london_bridge'],
    ['tower_hill', 'tower_bridge'],
  ];
  for (const [a, b] of mustBridges) {
    if (addEdge(a, b, 'taxi')) {
      taxiCount.set(a, taxiCount.get(a) + 1);
      taxiCount.set(b, taxiCount.get(b) + 1);
    }
  }

  const maxInitTaxi = 3;
  for (const c of candidates) {
    if (taxiCount.get(c.a) >= maxInitTaxi || taxiCount.get(c.b) >= maxInitTaxi) continue;
    if (addEdge(c.a, c.b, 'taxi')) {
      taxiCount.set(c.a, taxiCount.get(c.a) + 1);
      taxiCount.set(c.b, taxiCount.get(c.b) + 1);
    }
  }

  // Ensure every outer node has at least 2 (target 2-3) valid taxi edges along real road/bridge corridors
  const corridorExtras = isExtended
    ? [
        ['paddington', 'queensway'],
        ['paddington', 'marylebone'],
        ['high_street_kensington', 'notting_hill_gate'],
        ['high_street_kensington', 'gloucester_road'],
        ['south_kensington', 'sloane_square'],
        ['victoria', 'sloane_square'],
        ['sloane_square', 'battersea_power_station'],
        ['vauxhall', 'battersea_power_station'],
        ['vauxhall', 'oval'],
        ['vauxhall', 'waterloo'],
        ['oval', 'elephant_and_castle'],
        ['elephant_and_castle', 'southwark'],
        ['elephant_and_castle', 'london_bridge'],
        ['camden_town', 'euston'],
        ['camden_town', 'regents_park'],
        ['angel', 'kings_cross'],
        ['angel', 'old_street'],
        ['angel', 'highbury_and_islington'],
        ['highbury_and_islington', 'canonbury'],
        ['canonbury', 'hackney_central'],
        ['hackney_central', 'bethnal_green'],
        ['bethnal_green', 'whitechapel'],
        ['bethnal_green', 'shoreditch_high_street'],
        ['shoreditch_high_street', 'liverpool_street'],
        ['whitechapel', 'limehouse'],
        ['whitechapel', 'wapping'],
        ['wapping', 'limehouse'],
        ['wapping', 'canada_water'],
        ['bermondsey', 'canada_water'],
        ['bermondsey', 'tower_bridge'],
        ['canada_water', 'canary_wharf'],
        ['limehouse', 'canary_wharf'],
        ['canary_wharf', 'north_greenwich'],
        ['canary_wharf', 'greenwich'],
        ['north_greenwich', 'greenwich'],
        ['stratford', 'hackney_central'],
        ['stratford', 'bethnal_green'],
        ['stratford', 'canary_wharf'],
        ['stratford', 'north_greenwich'],
      ]
    : [
        ['paddington', 'baker_street'],
        ['paddington', 'marble_arch'],
        ['paddington', 'high_street_kensington'],
        ['high_street_kensington', 'gloucester_road'],
        ['gloucester_road', 'south_kensington'],
        ['south_kensington', 'knightsbridge'],
        ['victoria', 'hyde_park_corner'],
        ['camden_town', 'euston'],
        ['camden_town', 'kings_cross'],
        ['camden_town', 'regents_park'],
        ['old_street', 'liverpool_street'],
        ['old_street', 'shoreditch_high_street'],
        ['shoreditch_high_street', 'whitechapel'],
        ['shoreditch_high_street', 'bethnal_green'],
        ['bethnal_green', 'whitechapel'],
        ['whitechapel', 'limehouse'],
        ['tower_bridge', 'canada_water'],
        ['canada_water', 'limehouse'],
        ['canada_water', 'canary_wharf'],
        ['limehouse', 'canary_wharf'],
        ['canary_wharf', 'north_greenwich'],
        ['canada_water', 'north_greenwich'],
      ];

  for (const [a, b] of corridorExtras) {
    if (taxiCount.get(a) >= 5 || taxiCount.get(b) >= 5) continue;
    if (taxiCount.get(a) < 2 || taxiCount.get(b) < 2) {
      if (addEdge(a, b, 'taxi')) {
        taxiCount.set(a, taxiCount.get(a) + 1);
        taxiCount.set(b, taxiCount.get(b) + 1);
      }
    }
  }

  // Final pass: if any node still has < 2 taxi edges, connect to nearest valid same-side/bridge neighbor
  for (const n of nodes) {
    while (taxiCount.get(n.id) < 2) {
      const sorted = nodes
        .filter((m) => m.id !== n.id && taxiCount.get(m.id) < 5)
        .filter((m) => n.southOfThames === m.southOfThames || ALLOWED_BRIDGE_PAIRS.has(pairKey(n.id, m.id)))
        .filter((m) => !edgeKeys.has(`${pairKey(n.id, m.id)}:taxi`))
        .sort((x, y) => haversineKm(n.lat, n.lon, x.lat, x.lon) - haversineKm(n.lat, n.lon, y.lat, y.lon));
      if (!sorted.length) break;
      const target = sorted[0];
      addEdge(n.id, target.id, 'taxi');
      taxiCount.set(n.id, taxiCount.get(n.id) + 1);
      taxiCount.set(target.id, taxiCount.get(target.id) + 1);
    }
  }

  // 2. BUS EDGES (1.0 - 3.5 km along real bus corridors, >=60% nodes covered, max degree 3)
  const busPairs = isExtended
    ? [
        // West-East Oxford St / Holborn / City / Whitechapel / Stratford corridor
        ['notting_hill_gate', 'paddington'],
        ['notting_hill_gate', 'marble_arch'],
        ['queensway', 'bond_street'],
        ['high_street_kensington', 'paddington'],
        ['marble_arch', 'oxford_circus'],
        ['oxford_circus', 'holborn'],
        ['holborn', 'st_pauls'],
        ['st_pauls', 'liverpool_street'],
        ['liverpool_street', 'bethnal_green'],
        ['bethnal_green', 'stratford'],
        // Kensington / Victoria / Westminster / Waterloo / London Bridge / Docklands corridor
        ['high_street_kensington', 'south_kensington'],
        ['gloucester_road', 'victoria'],
        ['sloane_square', 'victoria'],
        ['victoria', 'westminster'],
        ['westminster', 'waterloo'],
        ['waterloo', 'london_bridge'],
        ['london_bridge', 'bermondsey'],
        ['bermondsey', 'greenwich'],
        ['greenwich', 'north_greenwich'],
        // North-South corridors
        ['camden_town', 'warren_street'],
        ['camden_town', 'angel'],
        ['highbury_and_islington', 'angel'],
        ['angel', 'old_street'],
        ['canonbury', 'hackney_central'],
        ['hackney_central', 'shoreditch_high_street'],
        ['marylebone', 'baker_street'],
        ['piccadilly_circus', 'trafalgar_square'],
        ['trafalgar_square', 'temple'],
        ['waterloo', 'vauxhall'],
        ['vauxhall', 'battersea_power_station'],
        ['vauxhall', 'elephant_and_castle'],
        ['elephant_and_castle', 'oval'],
        ['tower_hill', 'wapping'],
        ['bank', 'tower_hill'],
        ['limehouse', 'canary_wharf'],
        ['canada_water', 'tower_bridge'],
        ['kings_cross', 'russell_square'],
        ['euston', 'tottenham_court_road'],
        ['green_park', 'knightsbridge'],
        ['st_jamess_park', 'trafalgar_square'],
        ['leicester_square', 'blackfriars'],
        ['covent_garden', 'russell_square'],
        ['old_street', 'shoreditch_high_street'],
        ['hyde_park_corner', 'victoria'],
        ['gloucester_road', 'knightsbridge'],
        ['oval', 'london_bridge'],
        ['battersea_power_station', 'south_kensington'],
        ['canonbury', 'kings_cross'],
        ['north_greenwich', 'limehouse'],
      ]
    : [
        // Central 44 bus corridors (1.0 - 3.5 km)
        ['high_street_kensington', 'marble_arch'],
        ['gloucester_road', 'victoria'],
        ['south_kensington', 'victoria'],
        ['paddington', 'baker_street'],
        ['baker_street', 'bond_street'],
        ['marble_arch', 'oxford_circus'],
        ['camden_town', 'euston'],
        ['warren_street', 'tottenham_court_road'],
        ['euston', 'holborn'],
        ['kings_cross', 'old_street'],
        ['russell_square', 'trafalgar_square'],
        ['oxford_circus', 'holborn'],
        ['green_park', 'westminster'],
        ['hyde_park_corner', 'victoria'],
        ['st_jamess_park', 'trafalgar_square'],
        ['piccadilly_circus', 'waterloo'],
        ['leicester_square', 'blackfriars'],
        ['temple', 'bank'],
        ['st_pauls', 'liverpool_street'],
        ['bank', 'tower_hill'],
        ['waterloo', 'london_bridge'],
        ['southwark', 'tower_bridge'],
        ['london_bridge', 'canada_water'],
        ['old_street', 'shoreditch_high_street'],
        ['liverpool_street', 'bethnal_green'],
        ['liverpool_street', 'whitechapel'],
        ['whitechapel', 'limehouse'],
        ['bethnal_green', 'limehouse'],
        ['canada_water', 'canary_wharf'],
        ['limehouse', 'north_greenwich'],
        ['gloucester_road', 'knightsbridge'],
      ];

  const busCount = new Map(nodes.map((n) => [n.id, 0]));
  for (const [a, b] of busPairs) {
    if (busCount.get(a) >= 3 || busCount.get(b) >= 3) continue;
    if (addEdge(a, b, 'bus')) {
      busCount.set(a, busCount.get(a) + 1);
      busCount.set(b, busCount.get(b) + 1);
    }
  }

  // 3. UNDERGROUND EDGES (express links only between UG nodes, degree 2-4, connected)
  const ugPairs = isExtended
    ? [
        // Jubilee Line (express skips <= 3 stops)
        ['baker_street', 'waterloo'],
        ['baker_street', 'green_park'],
        ['green_park', 'westminster'],
        ['westminster', 'canary_wharf'],
        ['waterloo', 'london_bridge'],
        ['london_bridge', 'canary_wharf'],
        ['canary_wharf', 'stratford'],
        // Victoria Line
        ['highbury_and_islington', 'kings_cross'],
        ['highbury_and_islington', 'stratford'],
        ['kings_cross', 'oxford_circus'],
        ['oxford_circus', 'green_park'],
        ['oxford_circus', 'victoria'],
        ['victoria', 'vauxhall'],
        // Northern Line
        ['camden_town', 'kings_cross'],
        ['camden_town', 'baker_street'],
        ['waterloo', 'bank'],
        ['elephant_and_castle', 'london_bridge'],
        ['vauxhall', 'elephant_and_castle'],
        // Central Line
        ['oxford_circus', 'holborn'],
        ['holborn', 'bank'],
        ['bank', 'liverpool_street'],
        ['liverpool_street', 'stratford'],
        ['paddington', 'oxford_circus'],
        ['paddington', 'baker_street'],
        // Circle / District / Piccadilly / Hammersmith
        ['paddington', 'south_kensington'],
        ['south_kensington', 'victoria'],
        ['holborn', 'kings_cross'],
        ['liverpool_street', 'whitechapel'],
        ['whitechapel', 'canary_wharf'],
        ['whitechapel', 'stratford'],
      ]
    : [
        // Central 44 UG lines (16 UG nodes)
        ['paddington', 'baker_street'],
        ['paddington', 'south_kensington'],
        ['south_kensington', 'victoria'],
        ['south_kensington', 'westminster'],
        ['victoria', 'green_park'],
        ['victoria', 'westminster'],
        ['green_park', 'oxford_circus'],
        ['green_park', 'westminster'],
        ['baker_street', 'camden_town'],
        ['camden_town', 'kings_cross'],
        ['oxford_circus', 'holborn'],
        ['oxford_circus', 'bank'],
        ['kings_cross', 'holborn'],
        ['kings_cross', 'liverpool_street'],
        ['bank', 'liverpool_street'],
        ['holborn', 'bank'],
        ['westminster', 'waterloo'],
        ['waterloo', 'london_bridge'],
        ['bank', 'london_bridge'],
        ['liverpool_street', 'whitechapel'],
        ['whitechapel', 'canary_wharf'],
        ['london_bridge', 'canary_wharf'],
        ['paddington', 'oxford_circus'],
      ];

  const ugCount = new Map(nodes.map((n) => [n.id, 0]));
  for (const [a, b] of ugPairs) {
    const na = byId.get(a);
    const nb = byId.get(b);
    if (!na?.isUnderground || !nb?.isUnderground) continue;
    if (ugCount.get(a) >= 4 || ugCount.get(b) >= 4) continue;
    if (addEdge(a, b, 'underground')) {
      ugCount.set(a, ugCount.get(a) + 1);
      ugCount.set(b, ugCount.get(b) + 1);
    }
  }

  return edges;
}

function buildGraphJson() {
  const thames = THAMES_POINTS.map(([lat, lon]) => ({
    lat,
    lon,
    ...projectLatLon(lat, lon),
  }));
  const hydePark = HYDE_PARK_POLY.map(([lat, lon]) => ({
    lat,
    lon,
    ...projectLatLon(lat, lon),
  }));
  const regentsPark = REGENTS_PARK_POLY.map(([lat, lon]) => ({
    lat,
    lon,
    ...projectLatLon(lat, lon),
  }));

  const centralNodes = buildNodes(CENTRAL_RAW);
  const extendedNodes = buildNodes([...CENTRAL_RAW, ...EXTENDED_EXTRA]);

  const centralDistricts = Array.from(new Set(centralNodes.map((n) => n.district)));
  const extendedDistricts = Array.from(new Set(extendedNodes.map((n) => n.district)));

  const centralEdges = buildEdges(centralNodes, false);
  const extendedEdges = buildEdges(extendedNodes, true);

  const data = {
    meta: {
      title: 'London Operational Network',
      projection: 'x = (lon - lon0) * cos(51.5deg) * k; y = (lat0 - lat) * k',
      lon0: -0.105,
      lat0: 51.515,
      k: 10000,
    },
    geography: {
      thames,
      parks: {
        hydePark,
        regentsPark,
      },
    },
    presets: {
      central44: {
        preset: 'central44',
        districts: centralDistricts,
        nodes: centralNodes,
        edges: centralEdges,
      },
      extended60: {
        preset: 'extended60',
        districts: extendedDistricts,
        nodes: extendedNodes,
        edges: extendedEdges,
      },
    },
  };

  const outPath = path.resolve(__dirname, '../data/london_graph.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(data, null, 2));

  const cRes = validatePreset(data.presets.central44);
  const eRes = validatePreset(data.presets.extended60);
  const sRes = runSpatialAssertions(data);

  console.log('central44:', cRes);
  console.log('extended60:', eRes);
  console.log('spatial:', sRes);

  if (!cRes.ok || !eRes.ok || !sRes.ok) {
    process.exitCode = 1;
  }
}

buildGraphJson();
