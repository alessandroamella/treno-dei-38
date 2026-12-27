/**
 * Aggiorna stops/seta.json con le fermate SETA di Modena, Reggio Emilia e
 * Piacenza. Si lancia con `bun run update-stops`.
 *
 * SETA non documenta nulla: si usano le stesse API della mappa su
 * https://www.setaweb.it/mo/quantomanca-mappa
 */
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
import proj4 from 'proj4';
import type Stop from '../Seta/Stop';

const BASE_URL = 'https://www.setaweb.it';
const STOPS_FILE = path.join(process.cwd(), './stops/seta.json');
const BACINI = ['mo', 're', 'pc'] as const;
/** Sotto questa soglia la risposta è sospetta e il file non viene toccato */
const MIN_STOPS_PER_BACINO = 1000;
const TIMEOUT_MS = 40_000;

// Stesse proiezioni usate dal sito SETA
const UTM =
    '+proj=utm +ellps=intl +zone=32 +towgs84=-87,-98,-121,0,0,0,0 +units=m';
const WGS84 = '+proj=longlat +datum=WGS84 +no_defs';
/** L'API vuole il riquadro con le Y senza i primi 4000 km */
const NORTHING_OFFSET = 4_000_000;

type Bacino = (typeof BACINI)[number];

interface MapConfig {
    csrf: string;
    palineAreaUrl: string;
    aree: Record<
        Bacino,
        { latMin: number; latMax: number; lngMin: number; lngMax: number }
    >;
}

/** Una riga per ogni coppia fermata-linea */
interface Palina {
    Palina: string;
    Linea: string;
    Nome: string;
    Longitudine: number;
    Latitudine: number;
}

async function get(url: string, init?: RequestInit): Promise<Response> {
    const res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`${url} ha risposto ${res.status}`);
    return res;
}

/** Tutte le fermate del bacino con coordinate e linee */
async function fetchArea(bacino: Bacino): Promise<Map<string, Stop>> {
    const page = await get(`${BASE_URL}/${bacino}/quantomanca-mappa`);
    const cookie = page.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; ');
    const $ = cheerio.load(await page.text());
    const config: MapConfig = JSON.parse($('#quantomanca-mappa-config').text());

    const area = config.aree[bacino];
    const ne = proj4(WGS84, UTM, [area.lngMax, area.latMax]);
    const sw = proj4(WGS84, UTM, [area.lngMin, area.latMin]);

    const res = await get(new URL(config.palineAreaUrl, BASE_URL).toString(), {
        method: 'POST',
        headers: {
            Accept: 'application/json',
            'X-CSRF-TOKEN': config.csrf,
            'X-Requested-With': 'XMLHttpRequest',
            Cookie: cookie,
        },
        body: new URLSearchParams({
            NELat: String(ne[1] - NORTHING_OFFSET),
            NELon: String(ne[0]),
            SWLat: String(sw[1] - NORTHING_OFFSET),
            SWLon: String(sw[0]),
            bacino,
            _token: config.csrf,
        }),
    });
    const paline = (await res.json()) as Palina[];

    const stops = new Map<string, Stop>();
    for (const p of paline) {
        // MO10 -> 10
        const line = p.Linea.replace(/^(MO|RE|PC)/, '');
        const existing = stops.get(p.Palina);
        if (existing) {
            if (!existing.lines?.includes(line)) existing.lines?.push(line);
            continue;
        }

        const [lon, lat] = proj4(UTM, WGS84, [
            Number(p.Longitudine),
            Number(p.Latitudine),
        ]);
        stops.set(p.Palina, {
            stopId: p.Palina,
            stopName: p.Nome.trim(),
            lat: Number(lat.toFixed(6)),
            lon: Number(lon.toFixed(6)),
            lines: [line],
        });
    }

    if (stops.size < MIN_STOPS_PER_BACINO) {
        throw new Error(`Solo ${stops.size} fermate per ${bacino}`);
    }
    return stops;
}

/** Menu a tendina: ha qualche fermata che manca nella mappa, senza coordinate */
async function fetchDropdown(bacino: Bacino): Promise<Stop[]> {
    const page = await get(`${BASE_URL}/${bacino}/quantomanca`);
    const $ = cheerio.load(await page.text());
    return $('#qm_palina option')
        .toArray()
        .map((e) => ({
            stopId: $(e).attr('value') || '',
            stopName: $(e).text().trim(),
        }))
        .filter((s) => s.stopId);
}

const normalize = (name: string) =>
    name
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();

/**
 * I nomi di SETA non hanno accenti né dettagli tipo "(fianco biglietteria)":
 * se quello salvato è lo stesso ma più completo, si tiene quello.
 */
function pickName(saved: string | undefined, live: string): string {
    if (!saved || saved.includes('\ufffd')) return live;
    const a = normalize(saved);
    const b = normalize(live);
    return a === b || a.startsWith(`${b} (`) ? saved : live;
}

async function main() {
    const saved: Stop[] = JSON.parse(await readFile(STOPS_FILE, 'utf-8'));
    // Si parte da quelle salvate: quelle sparite dal sito restano cercabili
    const stops = new Map(saved.map((s) => [s.stopId, s]));

    const results = await Promise.all(
        BACINI.map(async (bacino) => {
            const [area, dropdown] = await Promise.all([
                fetchArea(bacino),
                fetchDropdown(bacino),
            ]);
            return { bacino, area, dropdown };
        })
    );

    for (const { bacino, area, dropdown } of results) {
        const onlyDropdown = dropdown.filter((s) => !area.has(s.stopId));
        for (const s of [...area.values(), ...onlyDropdown]) {
            const old = stops.get(s.stopId);
            stops.set(s.stopId, {
                ...old,
                ...s,
                stopName: pickName(old?.stopName, s.stopName),
            });
        }
        console.log(
            `${bacino}: ${area.size} dalla mappa, ${onlyDropdown.length} solo nel menu`
        );
    }

    const sorted = [...stops.values()].sort((a, b) =>
        a.stopId < b.stopId ? -1 : 1
    );
    // Una fermata per riga: file piccolo e diff leggibili
    const json = `[\n${sorted.map((s) => JSON.stringify(s)).join(',\n')}\n]\n`;
    await writeFile(`${STOPS_FILE}.tmp`, json);
    await rename(`${STOPS_FILE}.tmp`, STOPS_FILE);

    console.log(
        `Salvate ${sorted.length} fermate (${sorted.length - saved.length} nuove, ` +
            `${sorted.filter((s) => s.lat === undefined).length} senza coordinate)`
    );
}

main().catch((err) => {
    console.error('Fermate non aggiornate:', err);
    process.exit(1);
});
