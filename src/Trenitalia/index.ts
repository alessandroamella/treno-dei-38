import axios from 'axios';
import moment, { type Moment } from 'moment';
import type News from '../interfaces/News';
import type TrenoTabellone from '../interfaces/TrenoTabellone';
import { logger } from '../utils/logger';
import printError from '../utils/printError';
import { rssParser, type TrenitaliaNewsItem } from './News';
import type OutputFormattato from './OutputFormattato';
import type StatoTreno from './StatoTreno';
import type Stazione from './Stazione';

// ViaggiaTreno risponde 403 allo user agent di axios
const viaggiaTreno = axios.create({
    headers: { 'User-Agent': 'Mozilla/5.0' },
});

export interface TrenitaliaDateOption {
    stazionePartenza: string;
    dataPartenzaMs: string;
}

class Trenitalia {
    readonly numeroTreno: string;
    readonly idOrigine?: string;
    readonly dataPartenzaMsOverride?: string;

    private stazionePartenza: string | null = null;
    private dataPartezaMs: string | null = null;

    private static newsUrl =
        'https://www.rfi.it/it/news-e-media/infomobilita.rss.updates.emilia_romagna.xml';
    private static newsCache: News[] | null = null;
    private static newsCacheDate: Moment | null = null;

    constructor(
        numeroTreno: string,
        idOrigine?: string,
        dataPartenzaMsOverride?: string
    ) {
        this.numeroTreno = numeroTreno;
        this.idOrigine = idOrigine;
        this.dataPartenzaMsOverride = dataPartenzaMsOverride;
    }

    public static isStatoTreno = (v: unknown): v is StatoTreno => {
        return (
            !!v &&
            typeof v === 'object' &&
            Array.isArray((v as { fermate: unknown[] }).fermate)
        );
    };

    public async caricaDatiTreno(): Promise<boolean> {
        if (this.stazionePartenza && this.dataPartezaMs) {
            logger.warn('caricaDatiTreno dati già caricati');
            return true;
        }

        const mapped = await Trenitalia.getDateOptions(this.numeroTreno);
        if (!mapped || mapped.length === 0) {
            printError(`No data returned for train ${this.numeroTreno}`);
            return false;
        }

        const selected =
            (this.dataPartenzaMsOverride &&
                mapped.find(
                    (e) => e.dataPartenzaMs === this.dataPartenzaMsOverride
                )) ||
            (this.idOrigine &&
                mapped.find((e) => e.stazionePartenza === this.idOrigine)) ||
            mapped[0];

        if (!selected) {
            printError(`No selection possible for train ${this.numeroTreno}`);
            return false;
        }

        if (
            this.dataPartenzaMsOverride &&
            selected.dataPartenzaMs !== this.dataPartenzaMsOverride
        ) {
            logger.warn(
                `Requested date ${this.dataPartenzaMsOverride} not found for train ${this.numeroTreno}`
            );
        }

        this.stazionePartenza = selected.stazionePartenza;
        this.dataPartezaMs = selected.dataPartenzaMs;

        return true;
    }
    /**
     * Bisogna avere prima chiamato e atteso caricaDatiTreno()
     */
    public async caricaInfoViaggio(): Promise<StatoTreno | null> {
        if (!this.stazionePartenza || !this.dataPartezaMs) {
            logger.error(
                'Bisogna chiamare caricaDatiTreno() prima di invocare caricaInfoViaggio()'
            );
        }

        const { data } = await viaggiaTreno.get(
            `http://www.viaggiatreno.it/infomobilita/resteasy/viaggiatreno/andamentoTreno/${this.stazionePartenza}/${this.numeroTreno}/${this.dataPartezaMs}`
        );

        if (!Trenitalia.isStatoTreno(data)) {
            logger.error(
                'Errore nel caricamento info viaggio del treno ' +
                    this.numeroTreno
            );
            return null;
        }

        return data;
    }

    public static async tabellone(
        codiceStazione: string
    ): Promise<TrenoTabellone[] | null> {
        try {
            const { data } = await viaggiaTreno.get(
                `http://www.viaggiatreno.it/infomobilita/resteasy/viaggiatreno/partenze/${codiceStazione}/${new Date()}`
            );

            if (!Array.isArray(data)) {
                logger.error('Errore nel caricamento tabellone');
                return null;
            }

            return (data as StatoTreno[])
                .map((e) => ({
                    ...Trenitalia.formattaOutput(e),
                    orarioArrivo: e.orarioPartenza,
                    idOrigine: e.codOrigine,
                }))
                .map(({ origine, ...rest }) => rest);
            // SOLO REGIONALI
            // .filter(e => e.treno.toLowerCase().includes("reg"));
        } catch (err) {
            printError(
                `Error while loading departures for station ${codiceStazione}`,
                err
            );
            return null;
        }
    }

    public static formattaOutput(statoTreno: StatoTreno): OutputFormattato {
        return {
            numero: statoTreno.numeroTreno,
            treno: statoTreno.compNumeroTreno,
            origine: statoTreno.origine,
            destinazione: statoTreno.destinazione,
            fermate: statoTreno.fermate?.map((f) => ({
                stazione: f.stazione,
                id: f.id,
                dataProgrammata: f.partenza_teorica || f.programmata,
                dataEffettiva: f.partenzaReale || f.arrivoReale,
                transitato: f.actualFermataType.toString() === '1',
                soppressa: f.actualFermataType.toString() === '3',
            })),
            ritardo: statoTreno.ritardo,
            nonPartito: statoTreno.nonPartito,
            oraUltimoRilevamento: statoTreno.oraUltimoRilevamento,
            stazioneUltimoRilevamento:
                statoTreno.stazioneUltimoRilevamento !== '--'
                    ? statoTreno.stazioneUltimoRilevamento
                    : null,
            info: statoTreno.subTitle,
        };
    }

    public static async stazionePerNome(
        nome: string
    ): Promise<Stazione[] | null> {
        try {
            const { data } = await viaggiaTreno.get(
                'http://www.viaggiatreno.it/infomobilita/resteasy/viaggiatreno/autocompletaStazione/' +
                    nome
            );

            if (!data) return null;

            const stazioni = (data as string)
                .trim()
                .split('\n')
                .map((s) => s.trim().split('|'));
            return stazioni.map((s) => ({ nome: s[0], id: s[1] }));
        } catch (err) {
            printError(`Error while searching station for name ${nome}`, err);
            return null;
        }
    }

    public static async getDateOptions(
        numeroTreno: string
    ): Promise<TrenitaliaDateOption[] | null> {
        let data: string;
        try {
            data = (
                await viaggiaTreno.get(
                    'http://www.viaggiatreno.it/infomobilita/resteasy/viaggiatreno/cercaNumeroTrenoTrenoAutocomplete/' +
                        numeroTreno
                )
            ).data;
        } catch (err) {
            printError(`Error while loading train ${numeroTreno} data`, err);
            return null;
        }

        if (!data) return null;

        const risultati = (data as string).trim().split('\n');
        return risultati
            .map((r) => r.split('|')[1].split('-').slice(1))
            .map((r) => ({
                stazionePartenza: r[0],
                dataPartenzaMs: r[1],
            }))
            .filter((e) => e.stazionePartenza && e.dataPartenzaMs);
    }

    public static async getNews(): Promise<News[] | null> {
        if (
            !Trenitalia.newsCache ||
            !Trenitalia.newsCacheDate ||
            moment().diff(Trenitalia.newsCacheDate, 'minutes') > 10
        ) {
            logger.info('Carico news Trenitalia');
            try {
                // Trenitalia fatta sempre bene, certificato non valido
                const { data } = await axios.get(Trenitalia.newsUrl);
                //

                if (!data) return null;

                const feed = await rssParser.parseString(data);

                const news = Trenitalia._mapToNews(feed.items);

                Trenitalia.newsCache = news;
                Trenitalia.newsCacheDate = moment();

                logger.info(`Trenitalia fetched ${news.length} news`);

                return news;
            } catch (err) {
                printError('Error while fetching Trenitalia news', err);
                return null;
            }
        } else {
            logger.debug('News Trenitalia da cache');
            return Trenitalia.newsCache;
        }
    }

    private static _mapToNews(items: TrenitaliaNewsItem[]): News[] {
        const news: News[] = items
            .filter((item) => item.title !== undefined)
            .map((item) => ({
                title: item.title!,
                agency: 'trenitalia',
                date: moment(item.pubDate),
                type: 'Infomobilità',
                url: item.link,
            }));

        return news;
    }
}

export default Trenitalia;
