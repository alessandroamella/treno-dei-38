import axios from 'axios';
import ArchivioGtfs from '../utils/ArchivioGtfs';
import { logger } from '../utils/logger';
import printError from '../utils/printError';

/**
 * GTFS di SETA fatti da BusOne con gli orari ufficiali, uno per bacino.
 * Condizioni: https://proxy.busone.app/seta-mo/readme
 */
const BACINI = ['mo', 're', 'pc'] as const;
const ORE_TRA_CONTROLLI = 12;
/** Il limite per IP è di circa una richiesta al minuto dopo le prime due */
const ATTESA_429_MS = 65_000;

const archivi = new Map(BACINI.map((b) => [b, new ArchivioGtfs(`seta-${b}`)]));

/** Vale per id di fermate e di corse: iniziano tutti con MO, RE o PC */
export function archivioSeta(id: string): ArchivioGtfs | null {
    const bacino = id.slice(0, 2).toLowerCase();
    return archivi.get(bacino as (typeof BACINI)[number]) ?? null;
}

async function aggiornaBacino(
    bacino: (typeof BACINI)[number],
    archivio: ArchivioGtfs,
    riprova = true
): Promise<void> {
    const versione = archivio.versione;
    const res = await axios.get(
        `https://proxy.busone.app/seta-${bacino}/gtfs.zip`,
        {
            responseType: 'arraybuffer',
            timeout: 60_000,
            headers: {
                'X-BusOne-Client': process.env.BUSONE_CLIENT || 'orari-bus',
                'X-BusOne-Use': 'personal',
                ...(versione && { 'If-None-Match': versione }),
            },
            validateStatus: (s) => [200, 304, 429].includes(s),
        }
    );
    if (res.status === 429) {
        if (!riprova) throw new Error('troppe richieste');
        await Bun.sleep(ATTESA_429_MS);
        return aggiornaBacino(bacino, archivio, false);
    }
    if (res.status === 304) {
        logger.info(`GTFS SETA ${bacino} già aggiornato`);
        return archivio.segnaControllato();
    }
    await archivio.importa(
        res.data,
        res.headers.etag || new Date().toISOString()
    );
}

/** Scarica gli orari nuovi, se ci sono. Un bacino rotto non ferma gli altri */
export async function aggiornaOrariSeta(): Promise<void> {
    for (const [bacino, archivio] of archivi) {
        if (archivio.oreDalControllo < ORE_TRA_CONTROLLI) continue;
        try {
            await aggiornaBacino(bacino, archivio);
        } catch (err) {
            printError(`GTFS SETA ${bacino} non aggiornato`, err);
        }
    }
}
