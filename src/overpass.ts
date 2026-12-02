import { type Bounds, MapError } from './model';

const ENDPOINT = 'https://overpass-api.de/api/interpreter';
const CLIENT_TIMEOUT_MS = 70_000;

/**
 * The single bounding-box query from the plan (§5.2), with two additions:
 * - `natural=coastline` ways, so the renderer knows when to draw sea from the elevation grid;
 * - administrative boundaries limited to admin levels 5–10, because `out geom` on national or
 *   state relations would download their entire (multi-megabyte) outlines.
 */
export function buildOverpassQuery(b: Bounds): string {
  const box = [b.south, b.west, b.north, b.east].map((n) => n.toFixed(6)).join(',');
  return `[out:json][timeout:45];
(
  nwr["natural"~"water|wood|scrub|heath|wetland|peak"](${box});
  way["natural"="coastline"](${box});
  nwr["waterway"~"river|stream|canal"](${box});
  nwr["landuse"~"forest|meadow|grass|farmland|orchard"](${box});
  nwr["highway"~"motorway|trunk|primary|secondary|tertiary|unclassified|residential|track|path"](${box});
  nwr["railway"="rail"](${box});
  nwr["place"~"city|town|village|hamlet|suburb|neighbourhood"](${box});
  nwr["boundary"="administrative"]["admin_level"~"^([5-9]|10)$"](${box});
);
out body geom;`;
}

const RETRY_STATUS = new Set([429, 502, 503, 504]);
const RETRY_DELAYS_MS = [5_000, 15_000];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * POST the query, retrying twice with back-off when the public server reports it is at capacity.
 * `onRetry` lets the UI say why it is waiting.
 */
export async function fetchOverpass(bounds: Bounds, onRetry?: (attempt: number, waitMs: number) => void): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await requestOnce(bounds);
    } catch (error) {
      const status = error instanceof OverpassBusy ? error.status : 0;
      const wait = RETRY_DELAYS_MS[attempt];
      if (!RETRY_STATUS.has(status) || wait === undefined) {
        throw error instanceof OverpassBusy ? new MapError('overpass-failed', error.message) : error;
      }
      onRetry?.(attempt + 1, wait);
      await sleep(wait);
    }
  }
}

class OverpassBusy extends Error {
  constructor(readonly status: number) {
    super(`Overpass HTTP ${status}`);
  }
}

async function requestOnce(bounds: Bounds): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(ENDPOINT, {
        method: 'POST',
        body: new URLSearchParams({ data: buildOverpassQuery(bounds) }),
        signal: controller.signal,
      });
    } catch (cause) {
      throw new MapError('overpass-failed', undefined, { cause });
    }
    if (RETRY_STATUS.has(response.status)) throw new OverpassBusy(response.status);
    if (!response.ok) throw new MapError('overpass-failed', `Overpass HTTP ${response.status}`);

    let json: { elements?: unknown[]; remark?: string };
    try {
      json = await response.json();
    } catch (cause) {
      throw new MapError('overpass-failed', undefined, { cause });
    }
    // Overpass reports query timeouts and memory exhaustion as a 200 with a remark.
    if (!Array.isArray(json.elements) || (json.remark && /error|timed out/i.test(json.remark))) {
      throw new MapError('overpass-failed', json.remark ?? 'Malformed Overpass response');
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}
