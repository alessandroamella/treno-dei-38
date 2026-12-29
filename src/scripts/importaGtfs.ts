/**
 * Converte lo zip di un GTFS in un file SQLite compatto, con solo quello che
 * serve al sito. Lo lancia ArchivioGtfs in un processo a parte: così il server
 * non si blocca e la memoria usata torna libera alla fine.
 *
 * bun src/scripts/importaGtfs.ts <zip> <sqlite> <versione>
 */
import { Database } from 'bun:sqlite';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { parse } from 'csv-parse';
import JSZip from 'jszip';

type Riga = Record<string, string>;

const GIORNI = [
    'sunday',
    'monday',
    'tuesday',
    'wednesday',
    'thursday',
    'friday',
    'saturday',
];
/** Sotto questa soglia il file è sospetto e si tiene quello vecchio */
const MIN_ORARI = 1000;

const [zipPath, dbPath, versione] = process.argv.slice(2);
if (!zipPath || !dbPath || !versione) {
    throw new Error('Uso: importaGtfs.ts <zip> <sqlite> <versione>');
}

const zip = await JSZip.loadAsync(await readFile(zipPath));

async function* righe(file: string): AsyncGenerator<Riga> {
    const testo = await zip.file(file)?.async('string');
    if (!testo) return;
    yield* Readable.from([testo]).pipe(
        parse({ columns: true, bom: true, trim: true })
    );
}

/** "25:10:00" -> 90600: le corse dopo mezzanotte restano del giorno prima */
function secondi(ora: string): number {
    const [h, m, s] = ora.split(':').map(Number);
    return h * 3600 + m * 60 + (s || 0);
}

const db = new Database(dbPath, { create: true });
// file usa e getta finché non è completo: niente journal
db.run('PRAGMA journal_mode = OFF');
db.run('PRAGMA synchronous = OFF');
db.run(`
    CREATE TABLE meta (chiave TEXT PRIMARY KEY, valore TEXT NOT NULL);
    CREATE TABLE fermate (id TEXT PRIMARY KEY, nome TEXT NOT NULL, lat REAL, lon REAL) WITHOUT ROWID;
    CREATE TABLE corse (
        n INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        percorso TEXT NOT NULL,
        linea TEXT NOT NULL,
        destinazione TEXT,
        servizio TEXT NOT NULL,
        ultima INTEGER
    );
    CREATE TABLE orari (
        corsa INTEGER NOT NULL,
        seq INTEGER NOT NULL,
        fermata TEXT NOT NULL,
        partenza INTEGER NOT NULL,
        PRIMARY KEY (corsa, seq)
    ) WITHOUT ROWID;
    CREATE TABLE giorni (
        data TEXT NOT NULL,
        servizio TEXT NOT NULL,
        PRIMARY KEY (data, servizio)
    ) WITHOUT ROWID;
`);
db.run('BEGIN');

const insFermata = db.prepare(
    'INSERT OR REPLACE INTO fermate VALUES (?,?,?,?)'
);
for await (const r of righe('stops.txt')) {
    insFermata.run(
        r.stop_id,
        r.stop_name.replace(/\s+/g, ' '),
        Number(r.stop_lat) || null,
        Number(r.stop_lon) || null
    );
}

const linee = new Map<string, string>();
for await (const r of righe('routes.txt')) {
    linee.set(r.route_id, r.route_short_name || r.route_id);
}

const corse = new Map<string, number>();
const insCorsa = db.prepare(
    'INSERT INTO corse (n, id, percorso, linea, destinazione, servizio) VALUES (?,?,?,?,?,?)'
);
for await (const r of righe('trips.txt')) {
    const n = corse.size + 1;
    corse.set(r.trip_id, n);
    insCorsa.run(
        n,
        r.trip_id,
        r.route_id,
        linee.get(r.route_id) || r.route_id,
        r.trip_headsign?.replace(/\s+/g, ' ') || null,
        r.service_id
    );
}

let nOrari = 0;
const insOrario = db.prepare('INSERT OR REPLACE INTO orari VALUES (?,?,?,?)');
for await (const r of righe('stop_times.txt')) {
    const corsa = corse.get(r.trip_id);
    const ora = r.departure_time || r.arrival_time;
    // le fermate intermedie possono non avere un orario
    if (!corsa || !ora) continue;
    insOrario.run(corsa, Number(r.stop_sequence), r.stop_id, secondi(ora));
    nOrari++;
}

const insGiorno = db.prepare('INSERT OR IGNORE INTO giorni VALUES (?,?)');
const delGiorno = db.prepare(
    'DELETE FROM giorni WHERE data = ? AND servizio = ?'
);
// YYYYMMDD, come nel GTFS
const comeData = (s: string) =>
    new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T00:00:00Z`);
for await (const r of righe('calendar.txt')) {
    const fine = comeData(r.end_date);
    for (
        const d = comeData(r.start_date);
        d <= fine;
        d.setUTCDate(d.getUTCDate() + 1)
    ) {
        if (r[GIORNI[d.getUTCDay()]] !== '1') continue;
        insGiorno.run(
            d.toISOString().slice(0, 10).replaceAll('-', ''),
            r.service_id
        );
    }
}
for await (const r of righe('calendar_dates.txt')) {
    if (r.exception_type === '1') insGiorno.run(r.date, r.service_id);
    else delGiorno.run(r.date, r.service_id);
}

db.run('CREATE INDEX idx_orari_fermata ON orari (fermata, corsa)');
db.run(`
    UPDATE corse SET ultima = (SELECT MAX(seq) FROM orari WHERE corsa = n);
    UPDATE corse SET destinazione = (
        SELECT f.nome FROM orari o JOIN fermate f ON f.id = o.fermata
        WHERE o.corsa = corse.n AND o.seq = corse.ultima
    ) WHERE destinazione IS NULL;
`);

const { giorni } = db.query('SELECT COUNT(*) AS giorni FROM giorni').get() as {
    giorni: number;
};
if (nOrari < MIN_ORARI || !giorni) {
    throw new Error(`GTFS sospetto: ${nOrari} orari, ${giorni} giorni`);
}

db.query('INSERT INTO meta VALUES (?, ?)').run('versione', versione);
db.run('COMMIT');
db.close();
console.log(`${corse.size} corse, ${nOrari} orari`);
