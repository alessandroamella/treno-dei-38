import type { FuseResult } from 'fuse.js';
import type { AgencyType, CombinedStop } from '../interfaces/AgencyType';
import type Seta from '../Seta';
import type Stop from '../Seta/Stop';
import type Tper from '../Tper';
import type { TperStop } from '../Tper';
import { distanceMeters } from './distance';
import { logger } from './logger';

interface FindByNameArgs {
    q: string;
    removeDuplicatesByName?: boolean;
    limit?: number;
    sort?: boolean;
}

interface FindByIdArgs {
    q: string;
    agency?: AgencyType;
}

interface FindMultipleByIdsArgs {
    q: string[];
    agency?: AgencyType;
}

interface FindNearestArgs {
    lat: number;
    lon: number;
    limit: number;
    /** Metri */
    maxDistance?: number;
}

export interface NearbyStop {
    stopId: string;
    stopName: string;
    agency: AgencyType;
    lat: number;
    lon: number;
    lines: string[];
    /** Metri */
    distance: number;
}

type StopResult = CombinedStop & { agency: AgencyType };

interface SearchedStop {
    stopName: string;
    // agency: AgencyType;
    stops: Omit<StopResult, 'stopName'>[];
}

export default class StopSearcher {
    private s: Seta;
    private t: Tper;

    constructor(s: Seta, t: Tper) {
        this.s = s;
        this.t = t;
    }

    public async findByName({
        q,
        limit,
        sort,
        removeDuplicatesByName,
    }: FindByNameArgs): Promise<SearchedStop[]> {
        const _s = await this.s.cercaFermatePerNome(q);
        const _t = await this.t.cercaFermatePerNome(q);
        let stops: FuseResult<StopResult>[] = [
            ...(<FuseResult<Stop & { agency: AgencyType }>[]>(
                _s.map((e) => ({ ...e, item: { ...e.item, agency: 'seta' } }))
            )),
            ...(<FuseResult<TperStop & { agency: AgencyType }>[]>(
                _t.map((e) => ({ ...e, item: { ...e.item, agency: 'tper' } }))
            )),
        ];

        if (sort) stops.sort((a, b) => (a.score ?? 0) - (b.score ?? 0));
        if (limit) stops = stops.slice(0, limit);

        logger.debug(`Ricerca fermata fuzzy ${stops.length} risultati:`);
        logger.debug(JSON.stringify(stops.slice(0, 3), null, 2));

        const _stops: StopResult[] = stops.map((e) => e.item);

        if (!removeDuplicatesByName) {
            return _stops.map((stop) => ({
                stopName: stop.stopName,
                // agency: stop.agency,
                stops: [stop],
            }));
        }

        const stopMap = new Map<string, SearchedStop>();

        for (const stop of _stops) {
            const key = stop.stopName.toLowerCase();
            const existing = stopMap.get(key);

            if (existing) {
                existing.stops.push(stop);
                continue;
            }

            stopMap.set(key, {
                stopName: stop.stopName,
                // agency: stop.agency,
                stops: [stop],
            });
        }

        return Array.from(stopMap.values());
    }

    /** Fermate dalla più vicina alla più lontana */
    public async findNearest({
        lat,
        lon,
        limit,
        maxDistance = Number.POSITIVE_INFINITY,
    }: FindNearestArgs): Promise<NearbyStop[]> {
        const [seta, tper] = await Promise.all([
            this.s.tutteLeFermate(),
            this.t.tutteLeFermate(),
        ]);

        const nearby: NearbyStop[] = [];
        const add = (stop: Stop, agency: AgencyType, lines: string[]) => {
            if (stop.lat === undefined || stop.lon === undefined) return;
            const distance = distanceMeters(lat, lon, stop.lat, stop.lon);
            if (distance > maxDistance) return;
            nearby.push({
                stopId: stop.stopId,
                stopName: stop.stopName,
                agency,
                lat: stop.lat,
                lon: stop.lon,
                lines,
                distance: Math.round(distance),
            });
        };
        for (const s of seta) add(s, 'seta', s.lines || []);
        for (const s of tper) add(s, 'tper', s.routes);

        return nearby.sort((a, b) => a.distance - b.distance).slice(0, limit);
    }

    public async findById({
        q,
        agency,
    }: FindByIdArgs): Promise<StopResult | null> {
        if (agency === 'seta' || !agency) {
            const _s = await this.s.cercaFermata(q);
            if (_s) return { ..._s, agency: 'seta' };
        }
        if (agency === 'tper' || !agency) {
            const _t = await this.t.cercaFermata(q);
            if (_t) return { ..._t, agency: 'tper' };
        }
        return null;
    }

    public async findMultipleById({
        q,
        agency,
    }: FindMultipleByIdsArgs): Promise<StopResult[]> {
        const stops: StopResult[] = [];
        for (const id of q) {
            if (agency === 'seta' || !agency) {
                const _s = await this.s.cercaFermata(id);
                if (_s) {
                    stops.push({ ..._s, agency: 'seta' });
                    // i codici SETA iniziano con lettere, quelli TPER no:
                    // inutile aspettare anche TPER
                    continue;
                }
            }
            if (agency === 'tper' || !agency) {
                const _t = await this.t.cercaFermata(id);
                if (_t) stops.push({ ..._t, agency: 'tper' });
            }
        }
        return stops;
    }
}
