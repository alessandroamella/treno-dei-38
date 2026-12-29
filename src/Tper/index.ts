import axios, { type AxiosResponse } from 'axios';
import Fuse, { type FuseResult, type IFuseOptions } from 'fuse.js';
import moment, { type Moment } from 'moment-timezone';
import { parseStringPromise } from 'xml2js';
import type Corsa from '../interfaces/Corsa';
import type News from '../interfaces/News';
import type Stop from '../Seta/Stop';
import ArchivioGtfs, { type FermataCorsa } from '../utils/ArchivioGtfs';
import { fetchUrlWithCurl } from '../utils/curlFetch';
import { logger } from '../utils/logger';
import printError from '../utils/printError';
import { rssParser, type TperNewsItem } from './News';
import { getRouteNameException } from './RouteNameExceptions';

interface CustomErr {
    msg: string;
    status: number;
}

interface FnErr {
    err: CustomErr;
}

interface OpenDataTable {
    $: {
        'diffgr:id': string;
        'msdata:rowOrder': string;
    };
    nome_file: string[];
    versione: string[];
}

export interface TperStop extends Stop {
    routes: string[];
}

export const isTperStop = (stop: Stop): stop is TperStop =>
    (stop as TperStop).routes !== undefined;

interface StopsObj {
    [stopId: string]: Omit<TperStop, 'stopId'>;
}

/** Oltre questa differenza la corsa trovata nel GTFS non è quella */
const MAX_MINUTI_DAL_GTFS = 60;
const MAX_MINUTI_LINEA_BASE = 15;

// biome-ignore lint/suspicious/noExplicitAny: checking type
function isFnErr(err: any): err is FnErr {
    return (
        typeof err === 'object' &&
        err !== null &&
        'err' in err &&
        typeof err.err === 'object' &&
        err.err !== null &&
        'msg' in err.err &&
        'status' in err.err &&
        typeof err.err.msg === 'string' &&
        typeof err.err.status === 'number'
    );
}

class Tper {
    private static _fermate: TperStop[] | null = null;
    private static cachePromise: Promise<boolean> | null = null;
    private static gtfsPromise: Promise<void> | null = null;
    private static cacheDate: Moment | null = null;
    private static fermateFuse: Fuse<TperStop> | null = null;
    private static fermateFuseOptions: IFuseOptions<TperStop> = {
        includeScore: true,
        keys: [
            {
                name: 'stopName',
                weight: 0.3,
            },
            {
                name: 'stopId',
                weight: 0.7,
            },
        ],
        shouldSort: false,
    };

    private static gtfs = new ArchivioGtfs('tper');

    private static realTimeUrl =
        'https://hellobuswsweb.tper.it/web-services/hello-bus.asmx/QueryHellobus';

    private static openDataVersionUrl =
        'https://solwsweb.tper.it/web-services/open-data.asmx/OpenDataVersione';
    private static lineeFermateUrl =
        'https://solwsweb.tper.it/web-services/open-data.asmx/OpenDataLineeFermate';

    private static newsUrl = 'https://www.tper.it/taxonomy/term/33/all/rss.xml';
    private static newsCache: News[] | null = null;
    private static newsCacheDate: Moment | null = null;

    private static set fermate(fermate: TperStop[] | null) {
        Tper._fermate = fermate;
    }

    private static get fermate(): TperStop[] | null {
        if (Tper._isCacheOutdated()) Tper._cacheStops();
        return Tper._fermate;
    }

    private static _buildFermateFuse(): void {
        if (!Tper._fermate) {
            Tper.fermateFuse = null;
            return;
        }

        const index = Fuse.createIndex(
            Tper.fermateFuseOptions.keys || [],
            Tper._fermate
        );
        Tper.fermateFuse = new Fuse(
            Tper._fermate,
            Tper.fermateFuseOptions,
            index
        );
    }

    private static async _getTripsForRoute(
        stopId: string,
        route?: string
    ): Promise<Corsa[] | FnErr> {
        let trips: Corsa[];
        let rawData: string;

        let res: AxiosResponse<typeof rawData>;

        try {
            res = await axios.get(Tper.realTimeUrl, {
                params: {
                    fermata: stopId,
                    linea: route || ' ',
                    oraHHMM: ' ',
                },
            });
            logger.debug(
                `TPER fetching data for stop ${stopId} - line ${
                    route || '--none--'
                }`
            );
        } catch (err) {
            printError('TPER request error', err);
            return {
                err: { msg: 'Error while fetching stop', status: 500 },
            } as FnErr;
        }

        let noTrips = true;

        rawData = res.data;

        if (!rawData) {
            logger.error('TPER rawData is falsy');
            return {
                err: { msg: 'Error while loading data', status: 500 },
            };
        }
        try {
            const xmlData = await parseStringPromise(rawData);
            let str: string = xmlData.string._;
            if (str.startsWith('TperHellobus: ')) str = str.substring(14);
            else if (str.includes('ERR_TOO_MANY_REQUESTS_LOCK'))
                return {
                    err: {
                        msg: 'TperHellobus requests limit reached',
                        status: 500,
                    },
                } as FnErr;
            else if (str.includes('SERVICE FAILURE'))
                return {
                    err: { msg: 'TperHellobus service failed', status: 500 },
                } as FnErr;
            else if (/FERMATA [0-9]+ NON GESTITA/g.test(str)) {
                return {
                    err: { msg: `Stop ${stopId} is unknown`, status: 200 },
                } as FnErr;
            } else
                return {
                    err: {
                        msg: `Invalid TperHellobus response: ${str}`,
                        status: 500,
                    },
                } as FnErr;

            if (str.includes('OGGI NESSUNA ALTRA CORSA DI'))
                return [] as Corsa[];

            trips = str
                .split(', ')
                .map((e) => {
                    const s = e.split(' ');
                    const busNumIndex = e.search(/\(Bus[0-9]+ CON PEDANA\)/g);
                    let busNum: string | undefined;
                    if (busNumIndex !== -1) {
                        const s1 = e.substring(busNumIndex);
                        const sIndex = s1.search(/[0-9]+/g);
                        if (sIndex === -1) {
                            logger.error('Invalid TPER s2 string format');
                            return undefined;
                        }
                        busNum = s1.substring(sIndex)?.split(' ')[0];
                    }
                    // const time = _t.unix();
                    const t: Corsa = {
                        linea: s[0],
                        destinazione: null,
                        arrivoProgrammato: s[1] === 'DaSatellite' ? null : s[2],
                        arrivoTempoReale: s[1] === 'DaSatellite' ? s[2] : null,
                        busNum: busNum || null,
                        id: s[0] + (busNum || ''),
                        numPasseggeri: null,
                        postiTotali: null,
                        prossimaFermata: null,
                        tempoReale: s[1] === 'DaSatellite',
                    };
                    noTrips = false;
                    return t;
                })
                .filter((e) => !!e) as Corsa[];
        } catch (err) {
            printError('Error while parsing TPER trips', err);
            return {
                err: { msg: 'Error while loading data', status: 500 },
            };
        }

        if (!trips) {
            logger.debug('TPER no trips');
            if (noTrips) {
                return {
                    err: {
                        msg: 'No more trips planned for today',
                        status: 200,
                    },
                } as FnErr;
            } else {
                return {
                    err: { msg: 'Error while loading data', status: 500 },
                } as FnErr;
            }
        }

        trips.sort(
            (a, b) =>
                moment(
                    a.arrivoTempoReale || a.arrivoProgrammato,
                    'HH:mm'
                ).unix() -
                moment(
                    b.arrivoTempoReale || b.arrivoProgrammato,
                    'HH:mm'
                ).unix()
        );

        return trips;
    }

    private static async _wait(ms = 500) {
        return new Promise((res, _rej) => {
            setTimeout(res, ms);
        });
    }

    public async caricaCorse(
        stopId: string,
        linee?: string[],
        everyLine = false
    ): Promise<Corsa[] | null> {
        const corse: Corsa[] = [];
        const jobs = [];

        if (!linee && everyLine) {
            const s = await this.cercaFermata(stopId);
            if (!s) {
                logger.debug("TPER caricaCorse can't find stop");
                return [];
            }
            linee = s.routes;
            logger.debug(
                `Carico corse TPER per fermata ${stopId} per linee ${linee.join(
                    ', '
                )}`
            );
        }

        for (const linea of linee ? linee : [undefined]) {
            const job = Tper._getTripsForRoute(stopId, linea)
                .then((corsa) => {
                    if (isFnErr(corsa)) {
                        logger.error('TPER contains fnErr');
                        logger.error(corsa);
                        return null;
                    }
                    corse.push(...corsa);
                })
                .catch((err) => {
                    logger.error('TPER request error');
                    logger.error(err);
                    return null;
                });
            jobs.push(job);
            // wait 500ms
            await Tper._wait(500);
        }

        await Promise.all(jobs);

        corse.sort(
            (a, b) =>
                moment(
                    a.arrivoTempoReale || a.arrivoProgrammato,
                    'HH:mm'
                ).unix() -
                moment(
                    b.arrivoTempoReale || b.arrivoProgrammato,
                    'HH:mm'
                ).unix()
        );

        logger.debug('Corse TPER restituite w/o tempo reale:');
        logger.debug(JSON.stringify(corse, null, 2));

        const mappedToDestination = await this.associateRealTimeInfoWithGTFS(
            stopId,
            corse
        );

        logger.debug('Corse TPER restituite:');
        logger.debug(JSON.stringify(mappedToDestination, null, 2));

        return mappedToDestination;
    }

    /** Le richieste contemporanee aspettano lo stesso download */
    private static _cacheStops(): Promise<boolean> {
        Tper.cachePromise ??= Tper._loadStops().finally(() => {
            Tper.cachePromise = null;
        });
        return Tper.cachePromise;
    }

    private static async _loadStops(): Promise<boolean> {
        try {
            logger.info('Creo cache TPER...');

            // Use this only for DEBUG
            // Tper.fermate = JSON.parse(
            //     fs.readFileSync(
            //         path.join(process.cwd(), "tper_stops_cached.debug.json"),
            //         { encoding: "utf-8" }
            //     )
            // ) as TperStop[];
            // Tper.cacheDate = moment();
            // logger.info("TPER cache created at " + Tper.cacheDate.format());
            // return true;

            const { data } = await axios.post(Tper.lineeFermateUrl);

            logger.info('TPER cache loaded, parsing...');

            const parsed = await parseStringPromise(data);

            const stops: StopsObj = {};
            for (const stop of parsed.DataSet['diffgr:diffgram'][0]
                .NewDataSet[0].Table) {
                if (!(stop.codice_fermata[0] in stops)) {
                    stops[stop.codice_fermata[0]] = {
                        stopName: stop.denominazione[0],
                        routes: [stop.codice_linea][0],
                        lat: Number(stop.latitudine?.[0]) || undefined,
                        lon: Number(stop.longitudine?.[0]) || undefined,
                    };
                } else {
                    if (
                        !stops[stop.codice_fermata[0]].routes.includes(
                            stop.codice_linea[0]
                        )
                    ) {
                        stops[stop.codice_fermata[0]].routes.push(
                            stop.codice_linea[0]
                        );
                    }
                }
            }

            logger.info('Fermate TPER caricate');
            Tper.fermate = Object.entries(stops).map(
                (e) =>
                    ({
                        stopId: e[0],
                        stopName: e[1].stopName,
                        routes: e[1].routes,
                        lat: e[1].lat,
                        lon: e[1].lon,
                    }) as TperStop
            );
            Tper._buildFermateFuse();
            // Use this for DEBUG only
            // fs.writeFileSync(
            //     path.join(process.cwd(), "tper_stops_cached.debug.json"),
            //     JSON.stringify(Tper.fermate, null, 4)
            // );
            Tper.cacheDate = moment();
            logger.info(`TPER cache created at ${Tper.cacheDate?.format()}`);
            return true;
        } catch (err) {
            printError('Error while caching TPER stops', err);
            return false;
        }
    }

    private static _isCacheOutdated(): boolean {
        return (
            !Tper._fermate ||
            !Tper.cacheDate ||
            moment().diff(Tper.cacheDate, 'days') > 3
        );
    }

    public async cercaFermata(stopId: string): Promise<TperStop | null> {
        // logger.debug("Cerco fermata TPER " + stopId);
        if (Tper._isCacheOutdated()) {
            const res = await Tper._cacheStops();
            if (!res) return null;
        }

        return (
            (Tper.fermate as TperStop[]).find((s) => s.stopId === stopId) ||
            null
        );
    }

    public async tutteLeFermate(): Promise<TperStop[]> {
        if (Tper._isCacheOutdated()) await Tper._cacheStops();
        return Tper._fermate || [];
    }

    public async cercaFermatePerNome(
        nome: string
    ): Promise<FuseResult<TperStop>[]> {
        if (Tper._isCacheOutdated()) {
            const res = await Tper._cacheStops();
            if (!res) {
                logger.error('Errore fuzzy search TPER return []');
                return [];
            }
        }

        logger.debug(`Cerco fermata fuzzy ${nome}`);
        if (!Tper.fermateFuse) {
            Tper._buildFermateFuse();
        }

        if (!Tper.fermateFuse) return [];

        return Tper.fermateFuse.search(nome);
    }

    private static _mapToNews(items: TperNewsItem[]): News[] {
        const newsList: News[] = [];

        items.forEach((item) => {
            // console.log("TPER news item:", item);
            const news: News = {
                title: item.title,
                agency: 'tper',
                date: moment(item.isoDate),
                type: item.categories?.[0]._ || item.creator || 'Uncategorized',
                url: item.link,
            };
            newsList.push(news);
        });

        return newsList;
    }

    public async getNews(): Promise<News[] | null> {
        if (
            !Tper.newsCache ||
            !Tper.newsCacheDate ||
            moment().diff(Tper.newsCacheDate, 'minutes') > 10
        ) {
            logger.info('Carico news TPER');
            try {
                // TPER fatta sempre bene, certificato non valido
                const data = await fetchUrlWithCurl(Tper.newsUrl);

                if (!data) return null;

                const feed = await rssParser.parseString(data);

                const news = Tper._mapToNews(feed.items);

                Tper.newsCache = news;
                Tper.newsCacheDate = moment();

                logger.info(`TPER fetched ${news.length} news`);

                return news;
            } catch (err) {
                printError('Error while fetching TPER news', err);
                return null;
            }
        } else {
            logger.debug('News TPER da cache');
            return Tper.newsCache;
        }
    }

    /** Versione più recente del GTFS, YYYYMMDD */
    private static async fetchLatestOpenDataVersion(): Promise<string | null> {
        logger.info('Fetching TPER latest open data version');

        let xml: string;
        // biome-ignore lint/suspicious/noExplicitAny: too hard to type
        let result: { [key: string]: any };
        try {
            const res = await axios.get(Tper.openDataVersionUrl);
            xml = res.data;
        } catch (err) {
            printError('Error while fetching TPER open data version', err);
            return null;
        }

        try {
            result = await parseStringPromise(xml);
        } catch (err) {
            printError('Error while parsing TPER open data version XML', err);
            return null;
        }

        const latestVersionStr = (<OpenDataTable>(
            result.DataSet['diffgr:diffgram'][0].NewDataSet[0].Table.find(
                (e: OpenDataTable) => e.nome_file[0] === 'gommagtfsbo'
            )
        )).versione[0];

        logger.info(`TPER open data version: ${latestVersionStr}`);

        return latestVersionStr;
    }

    /** Scarica fermate e GTFS in anticipo */
    public static async preload(): Promise<void> {
        await Promise.all([Tper._cacheStops(), Tper._aggiornaGtfs()]);
    }

    /** Un solo aggiornamento alla volta */
    private static _aggiornaGtfs(): Promise<void> {
        Tper.gtfsPromise ??= Tper._scaricaGtfs()
            .catch((err) => printError('GTFS TPER non aggiornato', err))
            .finally(() => {
                Tper.gtfsPromise = null;
            });
        return Tper.gtfsPromise;
    }

    private static async _scaricaGtfs(): Promise<void> {
        const versione = await Tper.fetchLatestOpenDataVersion();
        if (!versione) return;

        if (Tper.gtfs.versione === versione) {
            logger.info(`GTFS TPER già aggiornato (${versione})`);
            return;
        }

        const url = `https://solweb.tper.it/web/tools/open-data/open-data-download.aspx?source=solweb.tper.it&filename=gommagtfsbo&version=${versione}&format=zip`;
        logger.info(`Scarico il GTFS TPER da ${url}`);
        const { data } = await axios.get(url, {
            responseType: 'arraybuffer',
            timeout: 120_000,
        });
        await Tper.gtfs.importa(data, versione);
    }

    /** Orari programmati. Solo al primo avvio aspetta il download */
    public static async orari(): Promise<ArchivioGtfs> {
        if (!Tper.gtfs.pronto) await Tper._aggiornaGtfs();
        return Tper.gtfs;
    }

    public async associateRealTimeInfoWithGTFS(
        stopId: string,
        realTimeData: Corsa[]
    ): Promise<Corsa[]> {
        const orari = await Tper.orari();

        return realTimeData.map((corsa) => {
            const ora = corsa.arrivoTempoReale || corsa.arrivoProgrammato;
            if (!ora) return corsa;

            const routeId = getRouteNameException(corsa.linea) || corsa.linea;
            const percorsi = [routeId, corsa.linea];
            if (corsa.destinazione) percorsi.push(routeId + corsa.destinazione);

            // 27A, 11B... nel GTFS sono solo 27 e 11
            const lineaBase = corsa.linea.match(/^(\d+)[A-Z]$/)?.[1];
            const trovata =
                orari.corsaVicina(stopId, percorsi, ora, MAX_MINUTI_DAL_GTFS) ??
                (lineaBase
                    ? orari.corsaVicina(
                          stopId,
                          [lineaBase],
                          ora,
                          MAX_MINUTI_LINEA_BASE
                      )
                    : null);
            if (!trovata) {
                logger.warn(
                    `Nessuna corsa GTFS per ${percorsi.join('/')} alle ${ora} alla fermata ${stopId}`
                );
                return corsa;
            }

            return {
                ...corsa,
                destinazione: trovata.destinazione,
                arrivoProgrammato: trovata.ora,
                trip: {
                    trip_id: trovata.id,
                    route_id: trovata.percorso,
                    service_id: trovata.servizio,
                },
            };
        });
    }

    public async caricaFermateDaTrip(corsa: string): Promise<FermataCorsa[]> {
        return (await Tper.orari()).fermateCorsa(corsa);
    }

    /** Ricarica le fermate e, se ce n'è uno nuovo, il GTFS */
    public static async aggiorna(): Promise<void> {
        await Promise.all([Tper._aggiornaGtfs(), Tper._cacheStops()]);
    }
}

export default Tper;
