import { readFile } from 'node:fs/promises';
import { Agent } from 'node:https';
import path from 'node:path';
import axios from 'axios';
import * as cheerio from 'cheerio';
import Fuse, { type FuseResult, type IFuseOptions } from 'fuse.js';
import moment, { type Moment } from 'moment';
import type Corsa from '../interfaces/Corsa';
import type News from '../interfaces/News';
import { logger } from '../utils/logger';
import printError from '../utils/printError';
import type RawData from './RawData';
import type RawError from './RawError';
import { isRawError } from './RawError';
import type Stop from './Stop';
import { isStop } from './Stop';

class Seta {
    private static fermate: Stop[] | null = null;
    private static fermatePerId = new Map<string, Stop>();
    private static fermateFuse: Fuse<Stop> | null = null;
    private static fermateFuseOptions: IFuseOptions<Stop> = {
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

    private static newsUrl = 'https://www.setaweb.it/mo/news';
    private static newsCache: News[] | null = null;
    private static newsCacheDate: Moment | null = null;

    private static _buildFermateFuse(): void {
        if (!Seta.fermate) {
            Seta.fermateFuse = null;
            return;
        }

        const index = Fuse.createIndex(
            Seta.fermateFuseOptions.keys || [],
            Seta.fermate
        );
        Seta.fermateFuse = new Fuse(
            Seta.fermate,
            Seta.fermateFuseOptions,
            index
        );
    }

    public async caricaCorse(stopId: string): Promise<Corsa[] | null> {
        let data: RawData | RawError;
        try {
            data = (
                await axios.get(
                    `https://avm.setaweb.it/SETA_WS/services/arrival/${stopId}`
                )
            ).data;
        } catch (err) {
            if (axios.isAxiosError(err)) {
                // no arrivals scheduled in the next 90 minutes
                if (isRawError(err?.response?.data)) {
                    logger.debug('SETA no arrivals in the next 90 minutes');
                    return [];
                }

                printError('SETA request Axios error', err);
            } else {
                printError('SETA request error', err);
            }
            return null;
        }

        if (!data) {
            logger.error(`SETA no data for stop ${stopId}`);
            return null;
        } else if (isRawError(data)) {
            logger.info(`SETA raw error for stop ${stopId}`);
            return [];
        }

        const corse: Corsa[] = data.arrival.services.map((s) => ({
            id: s.codice_corsa,
            linea: s.service,
            destinazione: s.destination,
            arrivoProgrammato: s.arrival,
            arrivoTempoReale: s.type === 'realtime' ? s.arrival : null,
            busNum: s.busnum || null,
            postiTotali: s.posti_totali || null,
            numPasseggeri: s.num_passeggeri || null,
            prossimaFermata: s.next_stop || null,
            tempoReale: !!s.busnum,
        }));

        for (let i = 0; i < corse.length; i++) {
            if (corse[i].arrivoTempoReale) {
                const j = corse.findIndex(
                    (c) => c.id === corse[i].id && !c.arrivoTempoReale
                );
                if (j !== -1) {
                    logger.debug(
                        `Rimossa corsa j=${j} (${corse[j].id}; destinazione=${corse[j].destinazione})`
                    );
                    corse[i].arrivoProgrammato = corse[j].arrivoProgrammato;
                    corse.splice(j, 1);
                    i--;
                }
            }
        }

        logger.debug('Corse SETA restituite:');
        logger.debug(JSON.stringify(corse, null, 2));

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

        return corse;
    }

    private async _cacheStops(): Promise<boolean> {
        try {
            const p = path.join(process.cwd(), './stops/seta.json');

            const f = await readFile(p, { encoding: 'utf-8' });

            const obj = JSON.parse(f);

            if (!Array.isArray(obj) || obj.some((s) => !isStop(s))) {
                throw new Error(`Invalid stops obj: ${f}`);
            }

            // writeFileSync(
            //     join(cwd(), "./seta.json"),
            //     JSON.stringify(obj, null, 4)
            // );
            logger.debug('Fermate SETA caricate');
            Seta.fermate = obj;
            Seta.fermatePerId = new Map(obj.map((s) => [s.stopId, s]));
            Seta._buildFermateFuse();
            return true;
        } catch (err) {
            printError('Error while reading stops', err);
            return false;
        }
    }

    public async cercaFermata(stopId: string): Promise<Stop | null> {
        if (!Seta.fermate) {
            const res = await this._cacheStops();
            if (!res) return null;
        }

        // logger.debug("Cerco fermata " + stopId);
        return Seta.fermatePerId.get(stopId) || null;
    }

    public async tutteLeFermate(): Promise<Stop[]> {
        if (!Seta.fermate) await this._cacheStops();
        return Seta.fermate || [];
    }

    public async cercaFermatePerNome(
        nome: string
    ): Promise<FuseResult<Stop>[]> {
        if (!Seta.fermate) {
            const res = await this._cacheStops();
            if (!res) {
                logger.error('Errore fuzzy search SETA return []');
                return [];
            }
        }

        logger.debug(`Cerco fermata fuzzy ${nome}`);
        if (!Seta.fermateFuse) {
            Seta._buildFermateFuse();
        }

        if (!Seta.fermateFuse) return [];

        return Seta.fermateFuse.search(nome);
    }

    public async getNews(): Promise<News[] | null> {
        if (
            !Seta.newsCache ||
            !Seta.newsCacheDate ||
            moment().diff(Seta.newsCacheDate, 'minutes') > 10
        ) {
            logger.info('Carico news SETA');
            try {
                // SETA fatta sempre bene, certificato non valido
                const instance = axios.create({
                    httpsAgent: new Agent({
                        rejectUnauthorized: false,
                    }),
                });

                const { data } = await instance.get(Seta.newsUrl);
                const $ = cheerio.load(data);
                const newsContainers = $('div.news-container');

                const news: News[] = [];

                newsContainers.each((_i, el) => {
                    const title = $(el).find('.title').text();
                    const _date = $(el).find('.date-title').text();
                    const date = moment(_date, 'DD.MM.YYYY');
                    const type = $(el).find('.bacini-title').text();
                    const _url = $(el).closest('a').attr('href');
                    const url =
                        (_url &&
                            new URL(
                                _url,
                                new URL(Seta.newsUrl).origin
                            ).toString()) ||
                        undefined;

                    news.push({ title, agency: 'seta', date, type, url });
                });

                Seta.newsCache = news;
                Seta.newsCacheDate = moment();

                logger.info(`SETA fetched ${news.length} news`);

                return news;
            } catch (err) {
                printError('Error while fetching SETA news', err);
                return null;
            }
        } else {
            logger.debug('News SETA da cache');
            return Seta.newsCache;
        }
    }
}

export default Seta;
