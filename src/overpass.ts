import { type Bounds, MapError } from './model';

/**
 * Public Overpass servers, tried in order (the last one that worked goes first).
 * Only European operators: no servers in Russia, China or similar jurisdictions.
 * overpass.kumi.systems is the same Private.coffee machine, so it is not listed twice.
 */
export const OVERPASS_SERVERS = [
  { name: 'Private.coffee (Austria)', url: 'https://overpass.private.coffee/api/interpreter' },
  { name: 'overpass-api.de (Germany)', url: 'https://overpass-api.de/api/interpreter' },
  { name: 'the overpass-api.de mirror in Finland', url: 'https://lz4.overpass-api.de/api/interpreter' },
] as const;

export type OverpassServer = (typeof OVERPASS_SERVERS)[number];

/** Mirrors queue requests rather than refusing them: allow this long for the answer to start. */
const FIRST_BYTE_TIMEOUT_MS = 90_000;
/**
 * Once a server is answering, keep going as long as data keeps arriving. Busy servers can take
 * minutes to stream a 20+ MB answer, and aborting a working download wastes all of it.
 */
const STALL_TIMEOUT_MS = 45_000;
/** Full passes over the list, with a pause between passes. */
const ROUNDS = 2;
const PAUSE_BETWEEN_ROUNDS_MS = 10_000;
const LAST_GOOD_KEY = 'overpass:last-good';

const PLACES = '^(city|town|village|hamlet|suburb|neighbourhood)$';

/**
 * One bounding-box request, trimmed to exactly what the renderer draws (compare plan §5.2):
 * - Areas (water, woods, land use) need full geometry, including multipolygon relations.
 * - Lines (waterways, roads, rail) are fetched as ways only. A `waterway=river` relation would
 *   otherwise pull the whole river, hundreds of kilometres of it, through `out geom`.
 * - Regexes are anchored: unanchored `river` also matched huge obsolete `riverbank` polygons.
 * - Peaks and place nodes are points; place areas come back as a single centre point.
 * - Coastline is only an existence check (one tag-only way), used to decide whether to draw sea.
 * - No administrative boundaries and no `landuse=grass` (tiny lawns, nearly invisible when drawn).
 */
export function buildOverpassQuery(b: Bounds): string {
  const box = [b.south, b.west, b.north, b.east].map((n) => n.toFixed(6)).join(',');
  return `[out:json][timeout:45];
(
  wr["natural"~"^(water|wood|scrub|heath|wetland)$"](${box});
  wr["landuse"~"^(forest|meadow|farmland|orchard)$"](${box});
  way["waterway"~"^(river|stream|canal)$"](${box});
  way["highway"~"^((motorway|trunk|primary|secondary|tertiary)(_link)?|unclassified|residential|track|path)$"](${box});
  way["railway"="rail"](${box});
);
out body geom;
node["natural"="peak"](${box});
out body;
node["place"~"${PLACES}"](${box});
out body;
wr["place"~"${PLACES}"](${box});
out tags center;
way["natural"="coastline"](${box});
out tags 1;`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A failure worth trying on another server: overloaded, timed out, or unreachable. */
class ServerUnavailable extends Error {}

function orderedServers(): OverpassServer[] {
  let lastGood: string | null = null;
  try {
    lastGood = localStorage.getItem(LAST_GOOD_KEY);
  } catch {
    // Storage may be unavailable (private mode); fall back to the default order.
  }
  const first = OVERPASS_SERVERS.find((s) => s.url === lastGood);
  return first ? [first, ...OVERPASS_SERVERS.filter((s) => s !== first)] : [...OVERPASS_SERVERS];
}

/**
 * Run the query against each server in turn until one answers, making up to two passes.
 * `onAttempt` lets the UI say which server it is waiting on.
 */
export async function fetchOverpass(
  bounds: Bounds,
  onAttempt?: (server: OverpassServer, attempt: number, total: number) => void,
): Promise<unknown> {
  const query = buildOverpassQuery(bounds);
  const servers = orderedServers();
  const total = servers.length * ROUNDS;
  const failures: string[] = [];

  for (let round = 0; round < ROUNDS; round++) {
    if (round > 0) await sleep(PAUSE_BETWEEN_ROUNDS_MS);
    for (const [index, server] of servers.entries()) {
      onAttempt?.(server, round * servers.length + index + 1, total);
      try {
        const json = await requestOnce(server.url, query);
        try {
          localStorage.setItem(LAST_GOOD_KEY, server.url);
        } catch {
          // Ignore: remembering the server is only an optimisation.
        }
        return json;
      } catch (error) {
        if (!(error instanceof ServerUnavailable)) throw error;
        failures.push(`${server.name}: ${error.message}`);
      }
    }
  }
  throw new MapError('overpass-failed', `All Overpass servers failed — ${failures.join('; ')}`);
}

async function requestOnce(url: string, query: string): Promise<unknown> {
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), FIRST_BYTE_TIMEOUT_MS);
  const stillReceiving = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), STALL_TIMEOUT_MS);
  };
  try {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        body: new URLSearchParams({ data: query }),
        signal: controller.signal,
      });
    } catch (cause) {
      throw new ServerUnavailable(controller.signal.aborted ? 'no answer in time' : 'unreachable', { cause });
    }
    // 400 means the query itself is wrong; every server would reject it the same way.
    if (response.status === 400) throw new MapError('overpass-failed', 'Overpass rejected the query (HTTP 400)');
    if (!response.ok) throw new ServerUnavailable(`HTTP ${response.status}`);

    let json: { elements?: unknown[]; remark?: string };
    try {
      json = JSON.parse(await readBody(response, stillReceiving));
    } catch (cause) {
      throw new ServerUnavailable(controller.signal.aborted ? 'download stalled' : 'malformed response', { cause });
    }
    // Overpass reports query timeouts and memory exhaustion as a 200 with a remark.
    if (!Array.isArray(json.elements) || (json.remark && /error|timed out/i.test(json.remark))) {
      throw new ServerUnavailable(json.remark ?? 'malformed response');
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

/** Read the body as text, calling `onChunk` whenever data arrives so a stall timer can be reset. */
async function readBody(response: Response, onChunk: () => void): Promise<string> {
  onChunk();
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onChunk();
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}
