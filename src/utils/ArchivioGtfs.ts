import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { rename, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import moment from 'moment-timezone';
import { logger } from './logger';

const GIORNO_S = 24 * 60 * 60;

export interface Partenza {
    /** trip_id del GTFS */
    corsa: string;
    linea: string;
    destinazione: string | null;
    /** HH:mm */
    ora: string;
}

export interface FermataCorsa {
    id: string;
    nome: string;
    /** HH:mm */
    ora: string;
}

export interface CorsaVicina {
    id: string;
    percorso: string;
    servizio: string;
    destinazione: string | null;
    /** HH:mm */
    ora: string;
}

function hhmm(secondi: number): string {
    const min = Math.floor(secondi / 60) % (24 * 60);
    return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

/** @param data YYYYMMDD */
function spostaGiorno(data: string, giorni: number): string {
    return moment.utc(data, 'YYYYMMDD').add(giorni, 'days').format('YYYYMMDD');
}

/** Orari di un GTFS in sola lettura, sostituiti in blocco quando cambiano */
class ArchivioGtfs {
    private readonly file: string;
    private db: Database | null = null;

    constructor(private readonly nome: string) {
        this.file = path.join(process.cwd(), 'data', `gtfs-${nome}.sqlite`);
        if (existsSync(this.file)) this.apri();
    }

    private apri(): void {
        const vecchio = this.db;
        this.db = new Database(this.file, { readonly: true });
        vecchio?.close();
    }

    public get pronto(): boolean {
        return this.db !== null;
    }

    public get versione(): string | null {
        const riga = this.db
            ?.query("SELECT valore FROM meta WHERE chiave = 'versione'")
            .get() as { valore: string } | null | undefined;
        return riga?.valore ?? null;
    }

    /** Ore dall'ultimo controllo, anche se non c'era niente di nuovo */
    public get oreDalControllo(): number {
        if (!this.db) return Number.POSITIVE_INFINITY;
        return (Date.now() - statSync(this.file).mtimeMs) / 3_600_000;
    }

    public async segnaControllato(): Promise<void> {
        const ora = new Date();
        await utimes(this.file, ora, ora);
    }

    /** Se qualcosa va storto resta in uso l'archivio di prima */
    public async importa(zip: Uint8Array, versione: string): Promise<void> {
        mkdirSync(path.dirname(this.file), { recursive: true });
        const zipTmp = `${this.file}.zip`;
        const dbTmp = `${this.file}.tmp`;
        try {
            await rm(dbTmp, { force: true });
            await writeFile(zipTmp, zip);
            const processo = Bun.spawn(
                [
                    process.execPath,
                    path.join(import.meta.dir, '../scripts/importaGtfs.ts'),
                    zipTmp,
                    dbTmp,
                    versione,
                ],
                { stdout: 'pipe', stderr: 'pipe' }
            );
            const [codice, out, err] = await Promise.all([
                processo.exited,
                new Response(processo.stdout).text(),
                new Response(processo.stderr).text(),
            ]);
            if (codice !== 0) {
                throw new Error(`Import GTFS ${this.nome} fallito: ${err}`);
            }
            await rename(dbTmp, this.file);
            this.apri();
            logger.info(`GTFS ${this.nome} ${versione}: ${out.trim()}`);
        } finally {
            await Promise.all([
                rm(zipTmp, { force: true }),
                rm(dbTmp, { force: true }),
            ]);
        }
    }

    /** Primo e ultimo giorno coperti, YYYYMMDD */
    public periodo(): { da: string; a: string } | null {
        const riga = this.db
            ?.query('SELECT MIN(data) AS da, MAX(data) AS a FROM giorni')
            .get() as { da: string; a: string } | undefined;
        return riga?.da ? riga : null;
    }

    /**
     * Partenze da una fermata in un giorno di calendario, dalle 00:00 alle
     * 23:59: comprende le corse del servizio di ieri che passano dopo mezzanotte
     * @param data YYYYMMDD
     */
    public partenze(fermata: string, data: string): Partenza[] {
        if (!this.db) return [];
        const query = this.db.query(`
            SELECT c.id AS corsa, c.linea, c.destinazione, o.partenza - $scarto AS s
            FROM orari o
            JOIN corse c ON c.n = o.corsa
            JOIN giorni g ON g.data = $data AND g.servizio = c.servizio
            WHERE o.fermata = $fermata AND o.seq < c.ultima
              AND o.partenza >= $scarto AND o.partenza < $scarto + ${GIORNO_S}
        `);
        const righe = [0, 1].flatMap(
            (prima) =>
                query.all({
                    $fermata: fermata,
                    $data: spostaGiorno(data, -prima),
                    $scarto: prima * GIORNO_S,
                }) as (Omit<Partenza, 'ora'> & { s: number })[]
        );
        return righe
            .sort((a, b) => a.s - b.s)
            .map(({ s, ...r }) => ({ ...r, ora: hhmm(s) }));
    }

    public fermateCorsa(corsa: string): FermataCorsa[] {
        if (!this.db) return [];
        const righe = this.db
            .query(`
                SELECT o.fermata AS id, f.nome, o.partenza AS s
                FROM corse c
                JOIN orari o ON o.corsa = c.n
                JOIN fermate f ON f.id = o.fermata
                WHERE c.id = ? ORDER BY o.seq
            `)
            .all(corsa) as { id: string; nome: string; s: number }[];
        return righe.map(({ s, ...r }) => ({ ...r, ora: hhmm(s) }));
    }

    /**
     * La corsa di oggi che passa dalla fermata all'ora più vicina a quella data
     * @param percorsi Codici o nomi di linea, uno qualsiasi va bene
     * @param ora HH:mm
     */
    public corsaVicina(
        fermata: string,
        percorsi: string[],
        ora: string,
        maxMinuti: number,
        adesso = moment().tz('Europe/Rome')
    ): CorsaVicina | null {
        if (!this.db) return null;
        const [h, m] = ora.split(':').map(Number);
        const oggi = adesso.format('YYYYMMDD');
        const adessoS = adesso.hours() * 3600 + adesso.minutes() * 60;
        let target = h * 3600 + m * 60;
        // alle 23:50 "00:10" è domani, alle 00:05 "23:58" è ieri
        if (target - adessoS < -GIORNO_S / 2) target += GIORNO_S;
        else if (target - adessoS > GIORNO_S / 2) target -= GIORNO_S;

        const query = this.db.query(`
            SELECT c.id, c.percorso, c.servizio, c.destinazione,
                   o.partenza AS s, ABS(o.partenza - $target) AS diff
            FROM orari o
            JOIN corse c ON c.n = o.corsa
            JOIN giorni g ON g.data = $data AND g.servizio = c.servizio
            WHERE o.fermata = $fermata
              AND (c.percorso IN (SELECT value FROM json_each($percorsi))
                OR c.linea IN (SELECT value FROM json_each($percorsi)))
              AND ABS(o.partenza - $target) <= $max
            ORDER BY diff LIMIT 1
        `);
        const [migliore] = [-1, 0, 1]
            .map(
                (giorno) =>
                    query.get({
                        $fermata: fermata,
                        $percorsi: JSON.stringify(percorsi),
                        $data: spostaGiorno(oggi, giorno),
                        $target: target - giorno * GIORNO_S,
                        $max: maxMinuti * 60,
                    }) as
                        | (Omit<CorsaVicina, 'ora'> & {
                              s: number;
                              diff: number;
                          })
                        | null
            )
            .filter((r) => r !== null)
            .sort((a, b) => a.diff - b.diff);
        if (!migliore) return null;
        const { s, diff: _, ...resto } = migliore;
        return { ...resto, ora: hhmm(s) };
    }
}

export default ArchivioGtfs;
