import { CronJob } from 'cron';
import express from 'express';
import moment from 'moment-timezone';
import { Server } from 'socket.io';
import {
    type AgencyType,
    isAgencyType,
    isNewsType,
} from './interfaces/AgencyType';
import type Corsa from './interfaces/Corsa';
import type News from './interfaces/News';
import type Position from './interfaces/Position';
import SanCesario from './SanCesario';
import Seta from './Seta';
import { aggiornaOrariSeta, archivioSeta } from './Seta/Orari';
import Tper, { isTperStop, type TperStop } from './Tper';
import Trenitalia from './Trenitalia';
import { logger } from './utils/logger';
import { mapLimit } from './utils/mapLimit';
import StopSearcher from './utils/StopSearcher';
import { leggiHtmlVersionato } from './utils/versionaAsset';

import './config';
import {
    getRouteNameException,
    isRouteNameException,
} from './Tper/RouteNameExceptions';

const s = new Seta();
const t = new Tper();
const stopSearcher = new StopSearcher(s, t);

const app = express();

app.use(express.static('public'));

app.get('/', async (_req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.type('html').send(await leggiHtmlVersionato('index.html'));
});

app.get('/config/mapbox', (_req, res) => {
    const { MAPBOX_ACCESS_TOKEN } = process.env;
    if (!MAPBOX_ACCESS_TOKEN) {
        logger.error('Env MAPBOX_ACCESS_TOKEN non specificata');
        return res.sendStatus(500);
    }

    return res.json({ accessToken: MAPBOX_ACCESS_TOKEN });
});

// key pubblica per forza (gira nel browser): è limitata al dominio del sito
app.get('/config/google-maps', (_req, res) => {
    const { GOOGLE_MAPS_BROWSER_KEY } = process.env;
    if (!GOOGLE_MAPS_BROWSER_KEY) {
        logger.error('Env GOOGLE_MAPS_BROWSER_KEY non specificata');
        return res.sendStatus(500);
    }

    return res.json({ key: GOOGLE_MAPS_BROWSER_KEY });
});

app.get('/treno', async (req, res) => {
    let treno = req.query.treno;
    if (typeof treno !== 'string') treno = '2463';

    let idorigine = req.query.idorigine;
    if (typeof idorigine !== 'string') idorigine = undefined;

    let datapartenza = req.query.datapartenza;
    if (typeof datapartenza !== 'string') datapartenza = undefined;

    const t = new Trenitalia(treno, idorigine, datapartenza);
    const c = await t.caricaDatiTreno();
    if (!c) {
        logger.debug('c false');
        return res.sendStatus(400);
    }

    const d = await t.caricaInfoViaggio();
    if (!Trenitalia.isStatoTreno(d)) {
        logger.warn('d !isStatoTreno');
        return res.sendStatus(500);
    }
    return res.json(Trenitalia.formattaOutput(d));
});

app.get('/treno/opzioni', async (req, res) => {
    const treno = req.query.treno;
    if (typeof treno !== 'string') {
        return res.sendStatus(400);
    }

    const options = await Trenitalia.getDateOptions(treno);
    return options ? res.json(options) : res.sendStatus(500);
});

app.get('/codicestazione/:nome', async (req, res) => {
    const s = await Trenitalia.stazionePerNome(req.params.nome);
    return s ? res.json(s.slice(0, 10)) : res.sendStatus(500);
});

app.get('/tabellone/:id', async (req, res) => {
    const t = await Trenitalia.tabellone(req.params.id);
    return t ? res.json(t) : res.sendStatus(500);
});

app.get('/fermata/:fermata', async (req, res) => {
    const { fermata } = req.params;
    const { agency } = req.query;

    if (typeof fermata !== 'string') {
        return res.sendStatus(400);
    }

    const stopsStrArr = fermata.split(',').map((e) => e.trim());
    const stops = await stopSearcher.findMultipleById({
        q: stopsStrArr,
        agency: isAgencyType(agency) ? agency : undefined,
    });

    logger.debug(`Cercato fermata ${stopsStrArr}`);
    logger.debug(JSON.stringify(stops));

    return res.json(stops[0] || null);
});

app.get('/fermatadanome', async (req, res) => {
    const { q } = req.query;

    if (typeof q !== 'string') {
        return res.sendStatus(400);
    }

    const stops = await stopSearcher.findByName({
        q,
        limit: 20,
        sort: true,
        removeDuplicatesByName: true,
    });

    // Map valid stop names to route name exceptions
    for (const _s of stops) {
        for (const s of _s.stops) {
            const tperStop = { ...s, stopName: '' };
            if (isTperStop(tperStop)) {
                tperStop.routes = tperStop.routes.map(
                    (e) =>
                        (isRouteNameException(e) && getRouteNameException(e)) ||
                        e
                );
            }
        }
    }

    logger.debug(`Ricerca fermata fuzzy ${stops.length} risultati con q=${q}`);

    return res.json(<{ nome: string; id: string }[]>stops.map(
            (e) =>
                <{ nome: string; id: string }>{
                    nome: e.stopName,
                    id: e.stops
                        .map(
                            (f) =>
                                `${f.agency},${f.stopId}${
                                    (f as Omit<TperStop, 'stopName'>).routes
                                        ? `,${(f as Omit<TperStop, 'stopName'>).routes.join(',')}`
                                        : ''
                                }`
                        )
                        .join(';'),
                }
        ));
});

app.get('/fermatevicine', async (req, res) => {
    // Number('') è 0, quindi i parametri vuoti vanno scartati a parte
    const num = (v: unknown) =>
        typeof v === 'string' && v.trim() ? Number(v) : Number.NaN;
    const lat = num(req.query.lat);
    const lon = num(req.query.lon);
    const raggio = num(req.query.raggio);
    const limit = num(req.query.limit);

    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) {
        return res.sendStatus(400);
    }

    const stops = await stopSearcher.findNearest({
        lat,
        lon,
        maxDistance: raggio > 0 ? raggio : undefined,
        limit: limit >= 1 ? Math.min(Math.trunc(limit), 200) : 20,
    });

    return res.json(
        stops.map((s) => ({
            ...s,
            lines: s.lines.map(
                (l) =>
                    (s.agency === 'tper' &&
                        isRouteNameException(l) &&
                        getRouteNameException(l)) ||
                    l
            ),
        }))
    );
});

app.get('/bus', async (req, res) => {
    const { q, agency, limit } = req.query;

    if (typeof q !== 'string') {
        return res.sendStatus(400);
    }

    const stopsStrArr = q.split(',').map((e) => e.trim());

    logger.debug(`Cerco fermate: ${stopsStrArr}`);

    const stops = await stopSearcher.findMultipleById({
        q: stopsStrArr,
        agency: isAgencyType(agency) ? agency : undefined,
    });

    const corse: (Corsa & { agency: AgencyType })[] = [];

    try {
        // TPER è lentissimo: in parallelo, ma poche alla volta per non esagerare
        const results = await mapLimit(stops, 3, async (stop) => ({
            stop,
            c:
                stop.agency === 'seta'
                    ? await s.caricaCorse(stop.stopId)
                    : await t.caricaCorse(stop.stopId),
        }));
        for (const { stop, c } of results) {
            if (c) {
                corse.push(...c.map((e) => ({ ...e, agency: stop.agency })));
            } else {
                logger.warn(
                    `c falsy in busdanome with stop ${JSON.stringify(stop)}`
                );
            }
        }
    } catch (err) {
        logger.error('/bus err');
        logger.error(err);
        return res.sendStatus(500);
    }

    corse.sort(
        (a, b) =>
            moment(a.arrivoTempoReale || a.arrivoProgrammato, 'HH:mm').unix() -
            moment(b.arrivoTempoReale || b.arrivoProgrammato, 'HH:mm').unix()
    );

    return res.json(
        corse.slice(
            0,
            typeof limit === 'string' && /^\+?\d+$/.test(limit)
                ? Number(limit)
                : 30
        )
    );
});

app.get('/news', async (req, res) => {
    const { agency, limit } = req.query;

    const news: News[] = [];

    try {
        if (!agency || (isNewsType(agency) && agency === 'seta')) {
            const _s = await s.getNews();
            if (_s) news.push(..._s);
            // else throw new Error('SETA news null');
        }
        if (!agency || (isNewsType(agency) && agency === 'tper')) {
            const _t = await t.getNews();
            if (_t) news.push(..._t);
        }
        if (!agency || (isNewsType(agency) && agency === 'trenitalia')) {
            const _tt = await Trenitalia.getNews();
            if (_tt) news.push(..._tt);
        }
        // for now skip Ferrovie.info news
        // if (!agency || (isNewsType(agency) && agency === 'ferrovie.info')) {
        //     const _f = await FerrovieInfo.getNews();
        //     if (_f) news.push(..._f);
        // }
        if (!agency || (isNewsType(agency) && agency === 'sancesario')) {
            const _sc = await SanCesario.getNews();
            if (_sc) news.push(..._sc);
        }

        news.sort((a, b) => b.date.valueOf() - a.date.valueOf());

        return res.json(
            news.slice(
                0,
                typeof limit === 'string' && /^\+?\d+$/.test(limit)
                    ? Number(limit)
                    : 40
            )
        );
    } catch (err) {
        logger.error('/news err');
        logger.error(err);
        return res.sendStatus(500);
    }
});

app.get('/geolocation/:password', async (req, res) => {
    const { PASSWORD } = process.env;
    if (!PASSWORD) {
        logger.error('Env PASSWORD non specificata');
        return res.sendStatus(500);
    }

    const { password } = req.params;
    if (password !== PASSWORD) {
        logger.debug('Password sbagliata');
        return res.sendStatus(401);
    }

    res.set('Cache-Control', 'no-cache');
    res.type('html').send(await leggiHtmlVersionato('geolocation.html'));
});

app.get('/fermatetrip', async (req, res) => {
    const { trip } = req.query;

    if (typeof trip !== 'string') {
        return res.sendStatus(400);
    }

    const seta = archivioSeta(trip);
    const fermate = seta
        ? seta.fermateCorsa(trip)
        : await t.caricaFermateDaTrip(trip);

    if (!fermate.length) {
        logger.warn(`Nessuna fermata per la corsa ${trip}`);
        return res.sendStatus(404);
    }

    return res.json(
        fermate.map((f) => ({
            stop: { stop_id: f.id, stop_name: f.nome },
            scheduledTime: f.ora,
        }))
    );
});

/** Tutte le partenze di un giorno da una o più fermate, dagli orari ufficiali */
app.get('/orari/:fermate', async (req, res) => {
    const oggi = moment().tz('Europe/Rome').format('YYYY-MM-DD');
    const data = req.query.data ?? oggi;
    if (
        typeof data !== 'string' ||
        !moment(data, 'YYYY-MM-DD', true).isValid()
    ) {
        return res.sendStatus(400);
    }

    const fermate = [
        ...new Set(req.params.fermate.split(',').map((e) => e.trim())),
    ].slice(0, 20);
    const archivi = await Promise.all(
        fermate.map(async (id) => ({
            id,
            agency: archivioSeta(id) ? 'seta' : 'tper',
            orari: archivioSeta(id) ?? (await Tper.orari()),
        }))
    );
    if (!archivi.some(({ orari }) => orari.pronto)) {
        return res.sendStatus(503);
    }

    // con più fermate vale il periodo coperto da tutte
    const periodi = archivi
        .map(({ orari }) => orari.periodo())
        .filter((p) => p !== null);
    const iso = (d: string) => moment(d, 'YYYYMMDD').format('YYYY-MM-DD');

    return res.json({
        data,
        da: iso(
            periodi
                .map((p) => p.da)
                .sort()
                .at(-1) as string
        ),
        a: iso(periodi.map((p) => p.a).sort()[0]),
        partenze: archivi
            .flatMap(({ id, agency, orari }) =>
                orari
                    .partenze(id, data.replaceAll('-', ''))
                    .map((p) => ({ ...p, agency, fermata: id }))
            )
            .sort((a, b) => a.ora.localeCompare(b.ora)),
    });
});

app.all('/*all', (_req, res) => {
    res.redirect('/');
});

const PORT = Number(process.env.PORT) || 3000;
const server = app.listen(PORT, () => {
    logger.info(`Server started at http://localhost:${PORT}`);
});

// così il primo utente dopo un riavvio non aspetta i download di TPER
Tper.preload().catch((err) => {
    logger.error('TPER preload failed:');
    logger.error(err);
});
aggiornaOrariSeta();

let lastPosition: Position;

const io = new Server(server);

io.on('connection', (socket) => {
    logger.debug(`Connesso al socket ${socket.id}`);

    if (lastPosition) socket.emit('position', lastPosition);

    socket.on('position', ({ password, position }) => {
        const { PASSWORD } = process.env;
        if (!PASSWORD) {
            logger.error('Env PASSWORD non specificata');
            return socket.emit('error', 'Errore del server');
        } else if (password !== PASSWORD) {
            logger.debug('Socket password errata');
            return socket.emit('error', 'Password errata');
        } else if (
            !position ||
            typeof position !== 'object' ||
            typeof position.lat !== 'number' ||
            typeof position.lon !== 'number'
        ) {
            return socket.emit('error', 'Posizione non valida');
        }

        lastPosition = {
            lat: position.lat,
            lon: position.lon,
            date: Date.now(),
        };

        logger.debug(`Received lat: ${position.lat}, lon: ${position.lon}`);
        io.emit('position', lastPosition);
        socket.emit('ok-pos', Date.now());
    });
});

// orari e fermate nuovi ogni notte
CronJob.from({
    cronTime: '0 30 3 * * *',
    onTick: async () => {
        await Promise.all([Tper.aggiorna(), aggiornaOrariSeta()]);
        logger.info('Orari TPER e SETA controllati');
    },
    start: true,
    timeZone: 'Europe/Rome',
});
