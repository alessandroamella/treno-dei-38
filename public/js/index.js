// const { default: axios } = require("axios");

// const a = document.getElementById("treno");

let socket;

const modal = new bootstrap.Modal(document.querySelector('.main-modal'));
const cercaFermataModal = new bootstrap.Modal(
    document.querySelector('.cerca-fermata-modal')
);
const tripModal = new bootstrap.Modal(document.querySelector('.trip-modal'));
const trainDateModal = new bootstrap.Modal(
    document.querySelector('.train-date-modal')
);

document
    .querySelector('.cerca-fermata-modal')
    .addEventListener('hidden.bs.modal', () => {
        // document.getElementById("gps-status").innerHTML = "";
        document.getElementById('nome-fermata-input').value = '';
    });
const stazioneModal = new bootstrap.Modal(
    document.querySelector('.stazione-modal')
);
const gpsModal = new bootstrap.Modal(document.querySelector('.gps-modal'));
document.querySelector('.gps-modal').addEventListener('hidden.bs.modal', () => {
    disconnettiGps();
});

const loadingHTML = `
    <div class="spinner-border" role="status">
        <span class="visually-hidden">Loading...</span>
    </div>
`;

const urlParams = new URLSearchParams(window.location.search);
const trenoParam = urlParams.get('treno');
const daParam = urlParams.get('da');

// il primo treno() è quello automatico al caricamento della pagina
let firstSearch = true;

const RECENTI_KEY = 'recenti';
const MAX_RECENTI = 3;

/**
 * @typedef {Object} Recente
 * @property {'fermata' | 'stazione'} tipo
 * @property {string} id
 * @property {string} nome
 */

/** @returns {Recente[]} */
function getRecenti() {
    try {
        const recenti = JSON.parse(localStorage.getItem(RECENTI_KEY));
        return Array.isArray(recenti) ? recenti.slice(0, MAX_RECENTI) : [];
    } catch {
        return [];
    }
}

/** @param {Recente[]} recenti */
function setRecenti(recenti) {
    try {
        localStorage.setItem(RECENTI_KEY, JSON.stringify(recenti));
    } catch (err) {
        console.log(err);
    }
    mostraRecenti();
}

/** @param {Recente} recente */
function altriRecenti({ tipo, id }) {
    return getRecenti().filter((r) => r.tipo !== tipo || r.id !== id);
}

/** @param {Recente} recente */
function salvaRecente({ tipo, id, nome }) {
    setRecenti(
        [{ tipo, id, nome }, ...altriRecenti({ tipo, id })].slice(
            0,
            MAX_RECENTI
        )
    );
}

/** @param {Recente} recente */
function rimuoviRecente(recente) {
    setRecenti(altriRecenti(recente));
    // il menu resta aperto ma cambia altezza
    bootstrap.Dropdown.getInstance('#dropdownMenuButton1')?.update();
}

/** Mette le ultime ricerche in cima alle funzioni veloci */
function mostraRecenti() {
    const menu = document.getElementById('funzioni-veloci');
    for (const li of menu.querySelectorAll('.recente')) li.remove();

    menu.prepend(
        ...getRecenti().map((r) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'dropdown-item text-truncate';
            btn.textContent = `${r.tipo === 'stazione' ? '🚉' : '🚏'} ${r.nome}`;
            btn.addEventListener('click', () => {
                salvaRecente(r);
                if (r.tipo === 'stazione') tabellone(r);
                else bus(1, r.id);
            });

            const cestino = document.createElement('button');
            cestino.type = 'button';
            cestino.className = 'btn btn-sm me-2';
            cestino.textContent = '🗑️';
            cestino.title = 'Rimuovi dalle ultime ricerche';
            cestino.setAttribute('aria-label', `Rimuovi ${r.nome}`);
            cestino.addEventListener('click', (e) => {
                // altrimenti il menu si chiude
                e.stopPropagation();
                rimuoviRecente(r);
            });

            const li = document.createElement('li');
            li.className = 'recente d-flex align-items-center';
            li.append(btn, cestino);
            return li;
        })
    );
}
mostraRecenti();

const selectedTrainDates = {};

let mapboxAccessToken;

async function getMapboxAccessToken() {
    if (mapboxAccessToken) return mapboxAccessToken;
    try {
        const { data } = await axios.get('/config/mapbox');
        mapboxAccessToken = data?.accessToken || null;
        return mapboxAccessToken;
    } catch (err) {
        console.log(err?.response?.data || err);
        return null;
    }
}

async function fetchTrainDateOptions(numTrenoValue) {
    try {
        return (
            await axios.get('/treno/opzioni', {
                params: {
                    treno: numTrenoValue,
                },
            })
        ).data;
    } catch (err) {
        console.log(err?.response?.data || err);
        return null;
    }
}

function relativeDayLabel(date) {
    if (dateFns.isSameDay(date, new Date())) return 'Oggi';
    if (dateFns.isSameDay(date, dateFns.addDays(new Date(), -1))) return 'Ieri';
    if (dateFns.isSameDay(date, dateFns.addDays(new Date(), 1)))
        return 'Domani';
    return dateFns.format(date, 'DD/MM');
}

function renderTrainDateModal(numTrenoValue, idOrigine, options) {
    const body = document.getElementById('train-date-modal-body');

    if (!options || options.length === 0) {
        body.textContent = 'Nessuna data trovata per questo treno.';
        trainDateModal.show();
        return;
    }

    body.innerHTML = `
        <div class="list-group">
            ${options
                .map((o) => {
                    const date = new Date(Number(o.dataPartenzaMs));
                    const label = Number.isNaN(date.valueOf())
                        ? o.dataPartenzaMs
                        : `${relativeDayLabel(date)} ${dateFns.format(
                              date,
                              'HH:mm'
                          )}`;
                    return `
                        <button type="button" class="list-group-item list-group-item-action" data-ms="${o.dataPartenzaMs}">
                            <strong>${label}</strong>
                            <span class="text-muted"> - ${o.stazionePartenza}</span>
                        </button>
                    `;
                })
                .join('')}
        </div>
    `;

    body.querySelectorAll('button[data-ms]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const ms = btn.getAttribute('data-ms');
            if (ms) {
                selectedTrainDates[numTrenoValue] = ms;
                trainDateModal.hide();
                treno(numTrenoValue, idOrigine, ms);
            }
        });
    });

    trainDateModal.show();
}

async function openTrainDateModal(numTrenoValue, idOrigine) {
    const body = document.getElementById('train-date-modal-body');
    body.innerHTML = loadingHTML;
    trainDateModal.show();

    const options = await fetchTrainDateOptions(numTrenoValue);
    renderTrainDateModal(numTrenoValue, idOrigine, options);
}

async function treno(numTreno, idOrigine, dataPartenzaMs) {
    const isFirstSearch = firstSearch;
    firstSearch = false;

    const numTrenoValue =
        numTreno || document.getElementById('numero-treno').value || '2463';

    let selectedDate = dataPartenzaMs || selectedTrainDates[numTrenoValue];
    if (!selectedDate) {
        const options = await fetchTrainDateOptions(numTrenoValue);
        if (options && options.length > 1) {
            renderTrainDateModal(numTrenoValue, idOrigine, options);
            return;
        }
        if (options && options.length === 1) {
            selectedDate = options[0].dataPartenzaMs;
            selectedTrainDates[numTrenoValue] = selectedDate;
        }
    }

    document.getElementById('treno-info').style.display = 'none';
    document.getElementById('treno-loading').style.display = 'block';
    document.getElementById('fermate').style.display = 'none';

    let data;
    try {
        data = (
            await axios.get('/treno', {
                params: {
                    treno: numTrenoValue,
                    idorigine: idOrigine, // || "S05037"
                    datapartenza: selectedDate,
                },
            })
        ).data;
    } catch (err) {
        document.getElementById('treno-loading').style.display = 'none';
        if (isFirstSearch) {
            // treno scelto in automatico, non disturbare l'utente
            console.log(err?.response?.data || err);
            return;
        }
        document.getElementById('treno-info').style.display = 'block';
        document.getElementById('fermate').style.display = 'block';
        if (err.response?.status === 400) {
            return alert(`Treno "${numTrenoValue}" non valido`);
        }
        return alert(err.response?.data || 'Errore sconosciuto');
    }

    console.log('treno', data);

    const {
        treno,
        fermate,
        ritardo,
        nonPartito,
        oraUltimoRilevamento,
        stazioneUltimoRilevamento,
        info,
    } = data;

    document.getElementById('treno').textContent = treno;

    // ViaggiaTreno manda ritardo null finché il treno non parte
    let testoRitardo;
    if (typeof ritardo === 'number') {
        testoRitardo = `${ritardo >= 0 ? `+${ritardo}` : ritardo} minut${
            ritardo === 1 ? 'o' : 'i'
        }`;
    } else {
        testoRitardo = nonPartito ? 'non partito' : 'non disponibile';
    }
    document.getElementById('ritardo').textContent = testoRitardo;

    document.getElementById('ora-ultimo-rilevamento').textContent =
        oraUltimoRilevamento
            ? formattaData(oraUltimoRilevamento)
            : 'non so quando';

    document.getElementById('stazione-ultimo-rilevamento').textContent =
        stazioneUltimoRilevamento || 'non so dove';

    document.getElementById('treno-maggiori-info').textContent =
        info || 'nessuna';

    document.getElementById('treno-info').style.display = 'block';

    document.getElementById('fermate').innerHTML = '';
    for (const f of fermate) {
        const li = document.createElement('li');
        li.classList.add('list-group-item', 'btn', 'text-start');

        li.dataset.id = f.id;
        li.dataset.nome = f.stazione;
        li.addEventListener('click', () => {
            tabellone({ id: li.dataset.id, nome: li.dataset.nome });
        });

        const p = document.createElement('p');
        p.textContent = f.stazione;
        p.classList.add('m-0');

        const span = document.createElement('span');
        span.textContent = formattaData(f.dataEffettiva || f.dataProgrammata);
        span.style.float = 'right';
        p.appendChild(span);

        if (
            f.dataEffettiva &&
            formattaData(f.dataProgrammata) !== formattaData(f.dataEffettiva)
        ) {
            const span = document.createElement('span');
            span.textContent = formattaData(f.dataProgrammata);
            span.style.float = 'right';
            span.style.textDecoration = 'line-through';
            span.style.fontWeight = 400;
            span.style.marginRight = '0.25rem';
            p.appendChild(span);
        }

        li.appendChild(p);

        if (f.transitato) {
            li.style.fontWeight = 600;
            li.style.backgroundColor = 'var(--fermata-transitata)';
        } else if (f.soppressa) {
            li.style.textDecoration = 'line-through';
            li.style.backgroundColor = 'var(--fermata-soppressa)';
        } else li.style.backgroundColor = 'var(--fermata-prevista)';

        document.getElementById('fermate').appendChild(li);
    }

    document.getElementById('fermate').style.display = 'block';
    document.getElementById('treno-loading').style.display = 'none';
    document.getElementById('numero-treno').value = numTrenoValue;

    document.getElementById('treno-ultimo-aggiornamento').style.display =
        'block';
    document.getElementById('treno-update').textContent = formattaData(
        new Date()
    );

    document.getElementById('treno-card').scrollIntoView();
    refresh();
}

/**
 * @typedef {Object} Corsa
 * @property {string} id ID corsa
 * @property {string} linea Linea
 * @property {string} destinazione Capolinea
 * @property {string} arrivoProgrammato
 * @property {string | null} arrivoTempoReale
 * @property {string | null} busNum Codice bus
 * @property {number | null} postiTotali
 * @property {number | null} numPasseggeri
 * @property {string | null} prossimaFermata Nome prossima fermata
 * @property {boolean} tempoReale Se in tempo reale
 */

const busInterval = {};
/** Ultima richiesta per corsia: una fermata più vecchia non copre la nuova */
const busRichiesta = { 1: 0, 2: 0 };

/**
 * @param {string | string[]} fermata
 */
async function fetchStop(fermata, agency) {
    const { data } = await axios.get('bus', {
        params: {
            q: fermata,
            agency,
        },
    });
    // if (!data) throw new Error("non worka");
    return data;
}

function setBusCardLoading(cardNum = 1) {
    document.getElementById(`bus-loading-${cardNum}`).style.display = 'block';
    document.getElementById(`bus-corse-card-${cardNum}`).style.display = 'none';
}
function setBusCardLoaded(cardNum = 1) {
    document.getElementById(`bus-loading-${cardNum}`).style.display = 'none';
    document.getElementById(`bus-corse-card-${cardNum}`).style.display =
        'block';
}
function hideBusCard(cardNum = 1) {
    document.getElementById(`bus-loading-${cardNum}`).style.display = 'none';
    document.getElementById(`bus-corse-card-${cardNum}`).style.display = 'none';
}

function setSetaBus(c, card) {
    if (c.busNum) {
        card.title += `Bus ${c.busNum}`;
        card.title += `<br>Programmato: ${c.arrivoProgrammato}`;
        card.title += `<br>Tempo reale: ${c.arrivoTempoReale}`;
        if (c.numPasseggeri) {
            card.title += `<br>Passeggeri: ${c.numPasseggeri}/${c.postiTotali}`;
        } else if (c.postiTotali) {
            card.title += `<br>Posti totali: ${c.postiTotali}`;
        }

        // card.style.cursor = "pointer";
        card.classList.add('btn');
        card.style.textAlign = 'left';

        card.addEventListener('click', () => {
            document.querySelector('.main-modal-title').textContent =
                `Bus ${c.busNum} - Linea ${c.linea} per ${c.destinazione}`;
            document.querySelector('.main-modal-body').innerHTML =
                `<iframe class="bus-iframe" src="https://wimb.setaweb.it/qm/index.html?id=${c.busNum}" title="Localizzazione bus ${c.busNum}"></iframe>`;
            modal.show();
        });
    } else {
        card.title += `Programmato: ${c.arrivoProgrammato}`;
        card.classList.remove('btn');
    }
}

function setTperBus(c, card) {
    if (c.tempoReale) {
        card.title += `Bus ${c.busNum}`;
        if (c.arrivoProgrammato) {
            card.title += `<br>Programmato: ${c.arrivoProgrammato}`;
        }
        card.title += `<br>Tempo reale: ${c.arrivoTempoReale}`;
    } else {
        card.title += `Programmato: ${c.arrivoProgrammato}`;
        card.classList.remove('btn');
    }

    if (c.trip) {
        // card.style.cursor = "pointer";
        card.classList.add('btn');
        card.style.textAlign = 'left';

        card.addEventListener('click', () => {
            loadTrips(
                c.linea,
                c.trip.trip_id,
                c.arrivoTempoReale && c.arrivoProgrammato
                    ? dateFns.differenceInMinutes(
                          parseHHMM(c.arrivoTempoReale),
                          parseHHMM(c.arrivoProgrammato)
                      )
                    : 0
            );
        });
    } else {
        // card.title += "Programmato: " + c.arrivoProgrammato;
        card.classList.remove('btn');
    }
}

function getAgencyFromParam(data, agency) {
    if (!data.agency && agency === 'seta') return 'seta';
    else if (!data.agency && agency === 'tper') return 'tper';
    else if (data.agency === 'seta') return 'seta';
    else if (data.agency === 'tper') return 'tper';
    else return null;
}

/**
 *
 * @param {any} data
 * @param {number} cardNum
 * @param {'seta' | 'tper'} agency
 */
function addCorseToBusCard(data, cardNum = 1, agency = 'seta') {
    const corseElem = document.getElementById(`bus-corse-${cardNum}`);
    corseElem.innerHTML = '';

    console.log('corse', { data, agency });
    for (const c of data) {
        const dataArrivo = parseHHMM(c.arrivoTempoReale || c.arrivoProgrammato);

        const card = document.querySelector('.bus-card').cloneNode(true);
        card.style.display = 'block';
        card.querySelector('.bus-linea').textContent = c.linea;
        card.querySelector('.bus-logo').src =
            `/img/${getAgencyFromParam(c, agency)}.png`;
        card.querySelector('.bus-destinazione').textContent = c.destinazione;
        card.querySelector('.bus-temporeale').style.display = c.arrivoTempoReale
            ? 'block'
            : 'none';

        // check if current hour is 23 and arrival hour is 00, if so add 1 day to current date
        if (new Date().getHours() === 23 && dataArrivo.getHours() === 0) {
            dataArrivo.setDate(dataArrivo.getDate() + 1);
        }

        const mins = dateFns.differenceInMinutes(
            dataArrivo,
            parseHHMM(formattaData(new Date(), false))
        );
        card.querySelector('.bus-arrivo').textContent =
            (Math.trunc(mins / 60) > 0 ? `${Math.trunc(mins / 60)}h ` : '') +
            (mins % 60) +
            'm' +
            (!c.arrivoTempoReale ? '*' : '');

        card.dataset.bsToggle = 'tooltip';
        card.dataset.bsTrigger = 'hover';
        card.dataset.bsHtml = true;
        card.title = '';

        if (getAgencyFromParam(c, agency) === 'seta') setSetaBus(c, card);
        else setTperBus(c, card);

        if (c.prossimaFermata) {
            card.title += `<br>Prossima fermata: ${c.prossimaFermata}`;
        }
        corseElem.appendChild(card);
    }

    if (data.length === 0) {
        const p = document.createElement('p');
        p.textContent = 'Nessuna corsa nei prossimi 90 minuti';
        p.classList.add('py-2', 'mb-0');
        p.style.textAlign = 'center';
        corseElem.appendChild(p);
    }
}

let isLoading = false;

/**
 * @param {number} cardNum
 * @param {string | string[]} fermata
 * @param {Corsa[]} [data]
 * @param {string} [nomeFermata]
 * @param {'seta' | 'tper'} [agency]
 * @param {boolean} [isRefresh] Aggiornamento automatico, senza spinner né scroll
 */
async function bus(
    cardNum,
    fermata,
    data = null,
    nomeFermata = null,
    _agency = null,
    isRefresh = false
) {
    // tripModal.hide();
    isLoading = true; // use this externally

    if (!isRefresh) busRichiesta[cardNum]++;
    const richiesta = busRichiesta[cardNum];

    if (!isRefresh) {
        if (!nomeFermata) await infoFermata(fermata, cardNum);
        if (richiesta !== busRichiesta[cardNum]) return;

        if (busInterval[cardNum]) {
            clearInterval(busInterval[cardNum]);
        }

        setBusCardLoading(cardNum);
    }

    const fermataValue =
        fermata ||
        document.getElementById(`fermata-bus-${cardNum}`)?.value?.trim() ||
        'MO2076';

    if (!data) {
        try {
            data = await fetchStop(fermataValue);
        } catch (err) {
            if (richiesta !== busRichiesta[cardNum]) return;
            if (isRefresh) {
                // tieni gli orari vecchi e riprova al prossimo giro
                console.log(err?.response?.data || err);
                isLoading = false;
                return;
            }

            hideBusCard(cardNum);

            if (busInterval[cardNum]) {
                clearInterval(busInterval[cardNum]);
            }
            isLoading = false;
            return alert(err.response?.data || 'Errore sconosciuto');
        }
    }

    // nel frattempo è stata scelta un'altra fermata
    if (richiesta !== busRichiesta[cardNum]) return;
    if (
        isRefresh &&
        document.getElementById(`fermata-bus-${cardNum}`).value !== fermataValue
    ) {
        isLoading = false;
        return;
    }

    addCorseToBusCard(data, cardNum);

    setBusCardLoaded(cardNum);

    document.getElementById(`fermata-bus-${cardNum}`).value = fermataValue;
    document.getElementById(`bus-update-${cardNum}`).textContent = formattaData(
        new Date()
    );
    if (!isRefresh) {
        document.getElementById(`bus-${cardNum}-card`).scrollIntoView();
    }
    refresh();

    if (busInterval[cardNum]) {
        clearInterval(busInterval[cardNum]);
    }

    if (nomeFermata) {
        document.getElementById(`nome-corsia-${cardNum}`).textContent =
            nomeFermata;
    }

    // data = null, altrimenti rimostrerebbe sempre gli stessi orari
    busInterval[cardNum] = setInterval(() => {
        if (!isLoading && !isViewingTripModal) {
            bus(cardNum, fermataValue, null, nomeFermata, null, true);
        }
    }, 30000);

    isLoading = false;
}

/**
 * @typedef Fermata
 * @property {string} stopId
 * @property {string} stopName
 * @property {string} platform
 */

/**
 * @param {string} fermata
 * @param {number} cardNum
 */
async function infoFermata(stopId, cardNum) {
    const richiesta = busRichiesta[cardNum];
    document.getElementById(`nome-corsia-${cardNum}`).innerHTML = loadingHTML;

    /** @type {Fermata} */
    let data;
    try {
        data = (await axios.get(`/fermata/${stopId}`)).data;
        if (!data) throw new Error('Stop is null');
    } catch (err) {
        if (richiesta !== busRichiesta[cardNum]) return;
        console.log(err?.response?.data || err);
        document.getElementById(`nome-corsia-${cardNum}`).textContent = stopId;
        return;
    }

    if (richiesta !== busRichiesta[cardNum]) return;

    document.getElementById(`nome-corsia-${cardNum}`).textContent =
        data.stopName;
}

function sanCesario() {
    bus(1, 'MO2076', undefined, undefined, 'seta');
    bus(2, 'MO3600', undefined, undefined, 'seta');
}

const autoCompleteConfig = [
    {
        name: 'Seleziona stazione',
        // inputSource: node.querySelector(".nome-stazione"),
        inputSource: document.querySelector('.nome-stazione'),
        targetID: document.querySelector('.nome-stazione'),
        fetchURL: '/codicestazione/{term}',
        fetchMap: {
            id: 'id',
            name: 'nome',
        },

        minLength: 2,
        maxResults: 10,
        debounceMS: 300,
    },
    {
        name: 'Cerca fermata',
        inputSource: document.querySelector('.nome-fermata'),
        targetID: document.querySelector('.nome-fermata'),
        fetchURL: '/fermatadanome?q={term}',
        fetchMap: {
            id: 'id',
            name: 'nome',
        },
        minLength: 2,
        maxResults: 10,
        debounceMS: 300,
    },
];

// biome-ignore lint/correctness/noUnusedVariables: used by lib
function resultHandlerBS(config, elem) {
    console.log('resultHandlerBS', { config, elem });
    if (config === 'Seleziona stazione') {
        salvaRecente({ tipo: 'stazione', id: elem.id, nome: elem.nome });
        return tabellone(elem);
    } else if (config === 'Cerca fermata') {
        return fermate(elem);
    }
}

function clockEmoji(a) {
    let d = ~~((a.getHours() % 12) * 2 + a.getMinutes() / 30 + 0.5);
    d += d < 2 ? 24 : 0;
    return String.fromCharCode(55357, 56655 + (d % 2 ? 23 + d : d) / 2);
}

/** @param {{id: string, nome: string}} fermata */
async function fermate(fermata) {
    console.log('fermata', fermata);

    cercaFermataModal.hide();
    modal.show();

    document.querySelector('.nome-stazione').value = '';

    document.querySelector('.main-modal-title').textContent =
        `Seleziona fermata ${fermata.nome}`;

    document.querySelector('.main-modal-body').innerHTML = loadingHTML;
    modal.show();

    console.log('fermata', fermata);

    document.querySelector('.main-modal-title').textContent =
        `Seleziona ID delle fermate di ${fermata.nome}`;
    document.querySelector('.main-modal-body').innerHTML = `
        <div class="seleziona-fermate">
            ${fermata.id
                .split(';')
                .map(
                    (e) => `
                    <div class="form-check" style="overflow: auto;">
                        <input class="form-check-input fermata-input" type="checkbox" value="${e.toString()}" id="fermata-${e.toString()}">
                        <label class="form-check-label fermata-input-label" for="fermata-${e.toString()}">
                            <img
                                src="/img/${e.split(',')[0]}.png"
                                alt="TPL agency logo"
                                class="bus-logo me-1"
                                style="object-fit: contain; max-width: 1rem"
                                loading="lazy"
                            />
                            <strong>${e.split(',')[1]}</strong>
                            ${
                                e.split(',').length > 1
                                    ? e
                                          .split(',')
                                          .slice(2)
                                          .map(
                                              (f) =>
                                                  `<span class="badge bg-secondary ms-1">${f}</span>`
                                          )
                                          .join('')
                                    : ''
                            }
                        </label>
                    </div>
                `
                )
                .join('')}

                <div class="d-flex mt-2" style="justify-content: center; gap: 0.5rem;">
                <button
                    onclick="
                        document.querySelectorAll('.fermata-input').forEach(e => e.checked = true);
                    "
                    type="button"
                    class="btn btn-secondary">
                        Seleziona tutto
                </button>
                <button
                    id="conferma-fermate"
                    type="button"
                    class="btn btn-primary">
                        Conferma
                </button>
                </div>
        </div>
    `;
    document
        .getElementById('conferma-fermate')
        .addEventListener('click', () => {
            const id = [...document.querySelectorAll('.fermata-input:checked')]
                .map((e) => e.value.split(',')[1])
                .join(',');
            if (id) salvaRecente({ tipo: 'fermata', id, nome: fermata.nome });
            document.getElementById('fermata-bus-1').value = id;
            bus(1, id);
            modal.hide();
            document.getElementById('bus-1-card').scrollIntoView();
        });
    modal.show();

    refresh();
}
/** @param {{id: string, nome: string}} stazione */
async function tabellone(stazione) {
    stazioneModal.hide();
    modal.show();

    document.querySelector('.nome-stazione').value = '';

    document.querySelector('.main-modal-title').textContent =
        `Caricamento stazione ${stazione.nome}`;

    document.querySelector('.main-modal-body').innerHTML = loadingHTML;
    modal.show();

    /**
     * @typedef TrenoTabellone
     * @property {string} treno
     * @property {string} destinazione
     * @property {number | null} ritardo
     */

    /** @type {TrenoTabellone[]} */
    let data;
    try {
        data = (await axios.get(`/tabellone/${stazione.id}`)).data;
    } catch (err) {
        alert(err?.response?.data || err);
        return modal.hide();
    }

    console.log(data);

    document.querySelector('.main-modal-title').textContent =
        `Treni da ${stazione.nome}`;
    document.querySelector('.main-modal-body').innerHTML = `
        <ul class="list-group">
            ${data
                .map(
                    (e) => `
                    <li class="list-group-item btn" style="text-align: left;" onclick="trenoModal(${
                        e.numero
                    }, '${e.idOrigine}');"><strong>${e.treno}</strong> ${
                        e.destinazione
                    } <span class="modal-ritardo">${
                        e.ritardo > 0
                            ? `+${e.ritardo}m`
                            : `${clockEmoji(new Date(e.orarioArrivo))}👌`
                    }</span>
                    <span class="float-end">${formattaData(
                        e.orarioArrivo
                    )}</span>
                    </li>
            `
                )
                .join('')}
        </ul>
    `;
    modal.show();

    refresh();
}

/**
 * Represents a stop in the General Transit Feed Specification (GTFS).
 *
 * @typedef {Object} GTFSStop
 * @property {string} stop_id - The ID of the stop.
 * @property {string|undefined} [stop_code] - The code of the stop, if available.
 * @property {string|undefined} [stop_name] - The name of the stop, if available.
 * @property {string|undefined} [stop_desc] - The description of the stop, if available.
 * @property {number|undefined} [stop_lat] - The latitude of the stop, if available.
 * @property {number|undefined} [stop_lon] - The longitude of the stop, if available.
 * @property {string|undefined} [zone_id] - The ID of the zone the stop is in, if available.
 * @property {string|undefined} [stop_url] - The URL of the stop, if available.
 * @property {LocationType|undefined} [location_type] - The type of the stop location, if available.
 * @property {string|undefined} [parent_station] - The ID of the parent station, if available.
 * @property {string|undefined} [stop_timezone] - The timezone of the stop, if available.
 * @property {WheelchairBoardingType|""|undefined} [wheelchair_boarding] - The wheelchair boarding type of the stop, if available.
 * @property {string|undefined} [level_id] - The ID of the level the stop is on, if available.
 * @property {string|undefined} [platform_code] - The platform code of the stop, if available.
 */

/**
 * Represents a stop on a trip.
 *
 * @typedef {Object} TripStop
 * @property {GTFSStop} stop - The GTFS stop associated with the trip stop.
 * @property {Moment} scheduledTime - The scheduled time of the stop as a Moment object.
 * @property {Moment|undefined} [realTime] - The real-time of the stop as a Moment object, if available.
 */

let isViewingTripModal = false;

/**
 * Fermate di una corsa
 * @param {string} line
 * @param {string} tripId
 * @param {number} minutesDelay
 * @param {boolean} [soloOrari] Corsa di un altro giorno: niente fermate "passate"
 */
async function loadTrips(line, tripId, minutesDelay, soloOrari = false) {
    const titolo = document.querySelector('.trip-modal-title');
    const body = document.querySelector('.trip-modal-body');
    titolo.textContent = 'Caricamento fermate...';
    body.innerHTML = loadingHTML;
    tripModal.show();
    isViewingTripModal = true;

    /** @type {{stop: {stop_id: string, stop_name: string}, scheduledTime: string}[]} */
    let data;
    try {
        data = (await axios.get('/fermatetrip', { params: { trip: tripId } }))
            .data;
    } catch (err) {
        alert(err?.response?.data || err);
        isViewingTripModal = false;
        return tripModal.hide();
    }

    const lista = document.createElement('ul');
    lista.className = 'list-group';
    let precedente;
    for (const { stop, scheduledTime } of data) {
        const realTime = formattaData(
            dateFns.addMinutes(parseHHMM(scheduledTime), minutesDelay),
            false
        );
        const daFare = soloOrari || isBefore(realTime, precedente);
        precedente = realTime;

        const li = document.createElement('li');
        li.className = 'list-group-item btn text-start';
        if (!daFare) li.style.backgroundColor = 'var(--fermata-passata)';
        const nome = document.createElement('strong');
        nome.textContent = stop.stop_name;
        const ora = document.createElement('span');
        ora.className = 'float-end';
        const programmata = document.createElement('span');
        programmata.textContent = scheduledTime;
        ora.append(programmata);
        if (realTime !== scheduledTime && daFare) {
            programmata.className = 'me-1 text-decoration-line-through';
            const reale = document.createElement('strong');
            reale.textContent = realTime;
            ora.append(reale);
        } else if (realTime === scheduledTime) {
            programmata.style.fontWeight = 600;
        }
        li.append(nome, ` ${stop.stop_id}`, ora);
        li.addEventListener('click', () => {
            tripModal.hide();
            bus(1, stop.stop_id, undefined, stop.stop_name);
        });
        lista.append(li);
    }
    titolo.textContent = `Fermate di sto ${line}`;
    body.replaceChildren(lista);

    isViewingTripModal = false;

    refresh();
}

const orariModal = new bootstrap.Modal(document.querySelector('.orari-modal'));
const orariData = document.getElementById('orari-data');
const orariLinea = document.getElementById('orari-linea');
let orariFermate = '';
let orariPartenze = [];
/** Cambia a ogni richiesta: una risposta lenta non copre la successiva */
let orariRichiesta = 0;

const oggiISO = () => dateFns.format(new Date(), 'YYYY-MM-DD');

function disegnaOrari() {
    const oggi = orariData.value === oggiISO();
    const adesso = formattaData(new Date(), false);
    const partenze = orariPartenze.filter(
        (p) => !orariLinea.value || p.linea === orariLinea.value
    );
    document.getElementById('orari-messaggio').textContent = partenze.length
        ? ''
        : 'Nessuna partenza in questo giorno';

    let prossima;
    document.getElementById('orari-lista').replaceChildren(
        ...partenze.map((p) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className =
                'list-group-item list-group-item-action d-flex align-items-center gap-2';
            const ora = document.createElement('strong');
            ora.textContent = p.ora;
            const logo = document.createElement('img');
            logo.src = `/img/${p.agency}.png`;
            logo.alt = p.agency.toUpperCase();
            logo.style.cssText = 'object-fit: contain; width: 1rem;';
            const linea = document.createElement('strong');
            linea.textContent = p.linea;
            const destinazione = document.createElement('span');
            destinazione.className = 'text-wrap';
            destinazione.textContent = p.destinazione || '';
            btn.append(ora, logo, linea, destinazione);
            if (oggi && p.ora < adesso) btn.classList.add('opacity-50');
            else prossima ??= btn;
            btn.addEventListener('click', () => {
                orariModal.hide();
                loadTrips(p.linea, p.corsa, 0, !oggi);
            });
            return btn;
        })
    );
    // la prima ancora da passare in cima, senza dover scorrere
    if (oggi) prossima?.scrollIntoView({ block: 'start' });
}

async function caricaOrari() {
    const richiesta = ++orariRichiesta;
    const messaggio = document.getElementById('orari-messaggio');
    document.getElementById('orari-lista').replaceChildren();
    messaggio.textContent = 'Carico gli orari...';
    try {
        const { data } = await axios.get(
            `/orari/${encodeURIComponent(orariFermate)}`,
            { params: { data: orariData.value } }
        );
        if (richiesta !== orariRichiesta) return;
        orariData.min = oggiISO();
        orariData.max = data.a;
        orariPartenze = data.partenze;

        const scelta = orariLinea.value;
        const linee = [...new Set(orariPartenze.map((p) => p.linea))].sort(
            (a, b) => a.localeCompare(b, 'it', { numeric: true })
        );
        orariLinea.replaceChildren(
            new Option('Tutte le linee', ''),
            ...linee.map((l) => new Option(`Linea ${l}`, l))
        );
        orariLinea.value = linee.includes(scelta) ? scelta : '';
        disegnaOrari();
    } catch (err) {
        console.log(err?.response?.data || err);
        if (richiesta !== orariRichiesta) return;
        messaggio.textContent = 'Non riesco a caricare gli orari, riprova';
    }
}

/** Tutte le partenze dalla fermata aperta in una corsia */
// biome-ignore lint/correctness/noUnusedVariables: chiamata da HTML
function mostraOrari(cardNum) {
    orariFermate = document
        .getElementById(`fermata-bus-${cardNum}`)
        .value.trim();
    const nome = document
        .getElementById(`nome-corsia-${cardNum}`)
        .textContent.trim();
    document.getElementById('orari-titolo').textContent = `Orari ${nome}`;
    orariData.value = oggiISO();
    orariLinea.replaceChildren(new Option('Tutte le linee', ''));
    orariModal.show();
    caricaOrari();
}

orariData.addEventListener('change', () => {
    if (orariData.value) caricaOrari();
});
orariLinea.addEventListener('change', disegnaOrari);

// biome-ignore lint/correctness/noUnusedVariables: chiamata da HTML
function trenoModal(numTreno, idOrigine) {
    treno(numTreno, idOrigine);
    modal.hide();
}

function formattaData(data, s) {
    return dateFns.format(new Date(data), s ? 'HH:mm:ss' : 'HH:mm');
}

function parseHHMM(hhmmStr) {
    return dateFns.parse(
        dateFns.format(new Date(), 'YYYY-MM-DD ') + hhmmStr,
        'YYYY-MM-DD HH:mm',
        new Date()
    );
}

function dataBolide(date) {
    return `bolide alle ${date ? formattaData(date, true) : 'boh'}`;
}

const bolideIcon = L.icon({
    iconUrl: '/img/bolide.png',
    iconSize: [100, 40],
    iconAnchor: [50, 20],
    popupAnchor: [0, -18],
});

let map;

// biome-ignore lint/correctness/noUnusedVariables: called from inline onclick in index.html
async function connettiGps() {
    if (socket) await disconnettiGps();
    console.log('connettiGps socket:', socket);

    const token = await getMapboxAccessToken();
    if (!token) {
        alert('Token Mapbox non disponibile');
        return;
    }

    if (!map) {
        map = L.map('map').setView([44.56384, 11.03409], 15);
        L.tileLayer(
            'https://api.mapbox.com/styles/v1/{id}/tiles/{z}/{x}/{y}?access_token={accessToken}',
            {
                attribution:
                    'Map data &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, Imagery © <a href="https://www.mapbox.com/">Mapbox</a>',
                maxZoom: 18,
                id: 'mapbox/streets-v11',
                tileSize: 512,
                zoomOffset: -1,
                accessToken: token,
            }
        ).addTo(map);
        console.log('map', map);
    }

    setTimeout(() => {
        map.invalidateSize(true);
    }, 100);

    let firstRender = true;
    let marker;

    socket = await io();
    socket.on('position', ({ lat, lon, date }) => {
        console.log({ lat, lon });

        if (firstRender) {
            map.panTo(new L.LatLng(lat, lon));

            marker = L.marker([lat, lon], { icon: bolideIcon }).addTo(map);
            marker.bindPopup(dataBolide(date));
            marker.openPopup();

            document.getElementById('c3-update-div').style.display = 'block';
            document.getElementById('c3-update').textContent = formattaData(
                date,
                true
            );

            firstRender = false;
        } else {
            marker.setPopupContent(dataBolide(date));

            const newLatLng = new L.LatLng(lat, lon);
            marker.setLatLng(newLatLng);
        }

        document.getElementById('gps-loading').style.display = 'none';
    });
    socket.on('error', (err) => alert(err));

    gpsModal.show();
}

async function disconnettiGps() {
    console.log('disconnettiGps socket:', socket);
    if (socket) {
        if (socket.connected) await socket.disconnect();
        socket = null;
    }
}

document.getElementById;

let tArr = [];
function refresh() {
    const tooltipTriggerList = [].slice.call(
        document.querySelectorAll('[data-bs-toggle="tooltip"]')
    );
    for (const t of tArr) t.hide();
    tArr = tooltipTriggerList.map(
        (tooltipTriggerEl) => new bootstrap.Tooltip(tooltipTriggerEl)
    );
}

document.getElementById('numero-treno').addEventListener('change', () => {
    treno();
});
document.getElementById('train-date-button').addEventListener('click', () => {
    const numTrenoValue =
        document.getElementById('numero-treno').value || '2463';
    openTrainDateModal(numTrenoValue);
});
for (const cardNum of [1, 2]) {
    document
        .getElementById(`fermata-bus-${cardNum}`)
        .addEventListener('change', (e) => {
            const id = e.target.value.trim();
            bus(cardNum, id);
            if (id) salvaFermataDaCodice(id);
        });
}

/** Salva una fermata cercata per codice, solo se esiste */
async function salvaFermataDaCodice(id) {
    try {
        const { data } = await axios.get(`/fermata/${encodeURIComponent(id)}`);
        if (data) salvaRecente({ tipo: 'fermata', id, nome: data.stopName });
    } catch (err) {
        console.log(err?.response?.data || err);
    }
}

/**
 *
 * @returns {Promise<GeolocationCoordinates>}
 */
async function getCurrentPosition() {
    return new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
            ({ coords }) => {
                return resolve(coords);
            },
            (err) => {
                return reject(err);
            },
            { enableHighAccuracy: true, timeout: 15000 }
        );
    });
}

/**
 * @typedef FermataVicina
 * @property {string} stopId
 * @property {string} stopName
 * @property {'seta' | 'tper'} agency
 * @property {number} lat
 * @property {number} lon
 * @property {string[]} lines
 * @property {number} distance Metri
 */

const MODENA = [44.6458, 10.9257];
const AGENCY_COLORS = { seta: '#173863', tper: '#c8102e' };

let fermateMap;
let fermateLayer;
let posizioneLayer;
/** Marker già disegnati, per non rifarli a ogni spostamento */
const fermateDisegnate = new Map();
/** Cambia a ogni ricerca: una risposta lenta non deve coprire la successiva */
let ricercaPosizione = 0;
let fermateVicineTimeout;

/** @returns {Promise<FermataVicina[]>} */
async function fetchFermateVicine(params) {
    return (await axios.get('/fermatevicine', { params })).data;
}

function formattaDistanza(metri) {
    return metri < 1000 ? `${metri} m` : `${(metri / 1000).toFixed(1)} km`;
}

/** @param {FermataVicina} f */
function scegliFermataVicina(f, cardNum) {
    cercaFermataModal.hide();
    salvaRecente({ tipo: 'fermata', id: f.stopId, nome: f.stopName });
    bus(cardNum, f.stopId);
}

/** @param {FermataVicina} f */
function popupFermata(f) {
    const div = document.createElement('div');

    const nome = document.createElement('strong');
    nome.textContent = f.stopName;
    const info = document.createElement('div');
    info.textContent = `${f.agency.toUpperCase()} ${f.stopId}`;
    const linee = document.createElement('div');
    linee.textContent = f.lines.length ? `Linee: ${f.lines.join(', ')}` : '';
    const corse = document.createElement('div');
    corse.className = 'anteprima-corse mt-2';
    const scegli = document.createElement('div');
    scegli.className = 'mt-2';
    scegli.textContent = 'Dove la metto?';
    div.append(nome, info, linee, corse, scegli);

    for (const cardNum of [1, 2]) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-primary btn-sm mt-1 me-1';
        btn.textContent = `Corsia ${cardNum}`;
        btn.addEventListener('click', () => scegliFermataVicina(f, cardNum));
        div.appendChild(btn);
    }
    return div;
}

/**
 * Prossimi bus nel popup, per capire se è la fermata (e la direzione) giusta
 * @param {FermataVicina} f
 * @param {L.Popup} popup
 */
async function anteprimaCorse(f, popup) {
    const div = popup.getContent().querySelector('.anteprima-corse');
    div.textContent = 'Carico i prossimi bus...';
    popup.update();
    try {
        const { data } = await axios.get('/bus', {
            params: { q: f.stopId, agency: f.agency, limit: 3 },
        });
        const righe = data.map((c) => {
            const riga = document.createElement('div');
            const linea = document.createElement('strong');
            linea.textContent = c.linea;
            riga.append(
                c.arrivoTempoReale || c.arrivoProgrammato,
                ' ',
                linea,
                ` ${c.destinazione || ''}`
            );
            return riga;
        });
        div.replaceChildren(
            ...(righe.length ? righe : ['Nessun bus in arrivo'])
        );
    } catch (err) {
        console.log(err?.response?.data || err);
        div.textContent = 'Non riesco a caricare i prossimi bus';
    }
    // ricalcola le dimensioni e, se serve, sposta la mappa per farlo stare
    if (popup.isOpen()) popup.update();
}

/** Va sulla fermata nella mappa e ne apre l'anteprima, da cui si conferma */
function mostraFermataInMappa(f) {
    const marker = fermateDisegnate.get(`${f.agency},${f.stopId}`);
    fermateMap.closePopup();
    fermateMap.off('moveend', apriAnteprima);
    fermataDaAprire = marker;
    fermateMap.on('moveend', apriAnteprima);
    document
        .getElementById('fermate-map')
        .scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    fermateMap.flyTo([f.lat, f.lon], 17, { duration: 0.8 });
}

let fermataDaAprire;
function apriAnteprima() {
    fermateMap.off('moveend', apriAnteprima);
    fermataDaAprire?.openPopup();
}

/** @param {FermataVicina[]} fermate */
function disegnaFermate(fermate) {
    for (const f of fermate) {
        const key = `${f.agency},${f.stopId}`;
        if (fermateDisegnate.has(key)) continue;
        const marker = L.circleMarker([f.lat, f.lon], {
            radius: 8,
            color: '#ffffff',
            weight: 2,
            fillColor: AGENCY_COLORS[f.agency],
            fillOpacity: 0.9,
        })
            .bindPopup(popupFermata(f), {
                minWidth: 230,
                maxWidth: 230,
                // non sotto ai pulsanti dello zoom
                autoPanPaddingTopLeft: [50, 10],
            })
            .on('popupopen', (e) => anteprimaCorse(f, e.popup))
            .addTo(fermateLayer);
        fermateDisegnate.set(key, marker);
    }
}

async function caricaFermateInMappa() {
    const center = fermateMap.getCenter();
    const raggio = center.distanceTo(fermateMap.getBounds().getNorthEast());
    try {
        disegnaFermate(
            await fetchFermateVicine({
                lat: center.lat,
                lon: center.lng,
                raggio: Math.ceil(raggio),
                limit: 200,
            })
        );
    } catch (err) {
        console.log(err?.response?.data || err);
    }
}

function mostraFermateMap() {
    document.getElementById('fermate-vicine').style.display = 'block';

    if (!fermateMap) {
        fermateMap = L.map('fermate-map', { preferCanvas: true });
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution:
                '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        }).addTo(fermateMap);
        posizioneLayer = L.layerGroup().addTo(fermateMap);
        fermateLayer = L.layerGroup().addTo(fermateMap);
        fermateMap.on('moveend', () => {
            clearTimeout(fermateVicineTimeout);
            fermateVicineTimeout = setTimeout(caricaFermateInMappa, 250);
        });
        fermateMap.setView(MODENA, 15);
    }
    fermateMap.invalidateSize();
}

/** @param {FermataVicina[]} fermate */
function listaFermateVicine(fermate) {
    document.getElementById('fermate-vicine-lista').replaceChildren(
        ...fermate.map((f) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className =
                'list-group-item list-group-item-action d-flex align-items-center';

            const logo = document.createElement('img');
            logo.src = `/img/${f.agency}.png`;
            logo.alt = f.agency.toUpperCase();
            logo.className = 'me-2';
            logo.style.cssText = 'object-fit: contain; width: 1rem;';
            const testo = document.createElement('div');
            testo.className = 'me-auto';
            testo.style.cssText = 'min-width: 0; overflow-wrap: anywhere;';
            const nome = document.createElement('div');
            nome.textContent = f.stopName;
            const linee = document.createElement('small');
            linee.className = 'text-muted';
            linee.textContent = f.lines.join(', ');
            testo.append(nome, linee);
            const distanza = document.createElement('strong');
            distanza.className = 'ms-2 text-nowrap';
            distanza.textContent = formattaDistanza(f.distance);

            btn.append(logo, testo, distanza);
            btn.addEventListener('click', () => mostraFermataInMappa(f));
            return btn;
        })
    );
}

function erroreGps(err) {
    if (!('geolocation' in navigator)) {
        return 'GPS non disponibile su questo browser';
    }
    if (err instanceof GeolocationPositionError) {
        if (err.code === 1) {
            return `<p class="text-center mb-0">mi devi dare i permessi coglione!!</p>
                <img
                    src="https://puu.sh/JEXpr/bd48c4d977.png"
                    loading="lazy"
                    id="gps-howto"
                    class="mt-1"
                    style="width: 300px"
                />`;
        } else if (err.code === 2) {
            return 'hai il dispositivo brocco, non mi da un cazzo';
        } else if (err.code === 3) {
            return 'il GPS ci sta mettendo troppo, riprova';
        }
    }
    return 'errore ambiguo, riprova';
}

/**
 * Centra la mappa su un punto ed elenca le fermate più vicine
 * @param {number} lat
 * @param {number} lon
 * @param {number} [accuracy] Metri, solo dal GPS
 */
async function mostraPosizione(lat, lon, accuracy) {
    const ricerca = ++ricercaPosizione;
    const pos = [lat, lon];

    mostraFermateMap();
    fermateMap.closePopup();
    posizioneLayer.clearLayers();
    if (accuracy) {
        L.circle(pos, {
            radius: accuracy,
            weight: 1,
            interactive: false,
        }).addTo(posizioneLayer);
    }
    L.marker(pos, { interactive: false }).addTo(posizioneLayer);
    fermateMap.setView(pos, 16);

    try {
        const fermate = await fetchFermateVicine({ lat, lon, limit: 5 });
        if (ricerca !== ricercaPosizione) return;
        disegnaFermate(fermate);
        listaFermateVicine(fermate);
    } catch (err) {
        console.log(err?.response?.data || err);
        if (ricerca !== ricercaPosizione) return;
        document.getElementById('gps-status').textContent =
            'Non riesco a caricare le fermate, riprova';
    }
}

async function fermateVicine() {
    const btn = document.getElementById('from-gps');
    const icona = document.getElementById('from-gps-icona');
    const loading = document.getElementById('findgps-loading');
    const status = document.getElementById('gps-status');
    const ricerca = ++ricercaPosizione;

    btn.disabled = true;
    icona.style.display = 'none';
    loading.style.display = 'inline-block';
    status.textContent = 'Dimmi dove sei :))';
    cercaFermataModal.show();
    // anche senza GPS la mappa resta usabile, centrata su Modena
    mostraFermateMap();

    try {
        const { latitude, longitude, accuracy } = await getCurrentPosition();
        // nel frattempo è stato cercato un luogo
        if (ricerca !== ricercaPosizione) return;
        status.textContent =
            accuracy > 1000
                ? `Soccia! ${(accuracy / 1000).toLocaleString('it-IT', { maximumFractionDigits: 1 })} km`
                : `👌 trovato (± ${Math.round(accuracy)} m)`;
        await mostraPosizione(latitude, longitude, accuracy);
    } catch (err) {
        console.log(err);
        if (ricerca === ricercaPosizione) status.innerHTML = erroreGps(err);
    } finally {
        btn.disabled = false;
        icona.style.display = '';
        loading.style.display = 'none';
    }
}

let cercaLuogoCaricato = false;
/** @type {[number, number] | null} Ultimo posto scelto dai suggerimenti */
let luogoScelto = null;

// il testo scritto nel widget di Google non è leggibile da qui: si può
// confermare solo un posto scelto dall'elenco
document.getElementById('conferma-luogo').addEventListener('click', () => {
    const status = document.getElementById('gps-status');
    if (luogoScelto) {
        status.textContent = '';
        mostraPosizione(...luogoScelto);
        return;
    }
    status.textContent = "Scrivi dove e scegli un posto dall'elenco";
    document.querySelector('gmp-basic-place-autocomplete')?.focus();
});

/** Carica la ricerca luoghi di Google, solo la prima volta che serve */
async function caricaCercaLuogo() {
    if (cercaLuogoCaricato) return;
    cercaLuogoCaricato = true;

    const div = document.getElementById('cerca-luogo');
    try {
        const { key } = (await axios.get('/config/google-maps')).data;
        await new Promise((resolve, reject) => {
            window.googleMapsPronto = resolve;
            const script = document.createElement('script');
            script.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams(
                {
                    key,
                    libraries: 'places',
                    language: 'it',
                    region: 'IT',
                    loading: 'async',
                    callback: 'googleMapsPronto',
                }
            )}`;
            script.onerror = () =>
                reject(new Error('Google Maps non caricato'));
            document.head.appendChild(script);
        });
        const { BasicPlaceAutocompleteElement, Place } =
            await google.maps.importLibrary('places');

        const input = new BasicPlaceAutocompleteElement({
            includedRegionCodes: ['it'],
            // tra Modena e Bologna, ma solo come preferenza
            locationBias: { center: { lat: 44.57, lng: 11.13 }, radius: 40000 },
        });
        input.placeholder = 'Inserisci dove';
        // sul telefono la scritta non ci starebbe
        input.noInputIcon = true;
        input.addEventListener('gmp-select', async ({ place }) => {
            const status = document.getElementById('gps-status');
            const ricerca = ++ricercaPosizione;
            status.textContent = '';
            try {
                const luogo = new Place({ id: place.id });
                await luogo.fetchFields({ fields: ['location'] });
                if (ricerca !== ricercaPosizione) return;
                luogoScelto = [luogo.location.lat(), luogo.location.lng()];
                await mostraPosizione(...luogoScelto);
            } catch (err) {
                console.log(err);
                status.textContent = 'Non riesco a trovare il posto, riprova';
            }
        });
        // sta cercando altro: il posto di prima non vale più
        input.addEventListener('input', () => {
            luogoScelto = null;
        });
        input.addEventListener('gmp-error', (e) => {
            console.log('gmp-error', e);
            document.getElementById('gps-status').textContent =
                'La ricerca del posto non funziona, usa il nome della fermata';
        });
        div.replaceChildren(input);
    } catch (err) {
        console.log(err?.response?.data || err);
        // al prossimo giro riprova
        cercaLuogoCaricato = false;
    }
}

document.getElementById('from-gps').addEventListener('click', fermateVicine);
// Leaflet deve conoscere le dimensioni, che ci sono solo a modal aperto
document
    .querySelector('.cerca-fermata-modal')
    .addEventListener('shown.bs.modal', () => {
        fermateMap?.invalidateSize();
        caricaCercaLuogo();
    });

function isBefore(hhmmStr, before) {
    const thisDate = parseHHMM(hhmmStr);
    if (before) {
        const beforeDate = parseHHMM(before);
        if (dateFns.isBefore(thisDate, beforeDate)) {
            // the date before is after this one, it means it's the next day
            return dateFns.isBefore(dateFns.addDays(new Date(), 1), thisDate);
        }
    }
    return dateFns.isBefore(new Date(), thisDate);
}

/**
 * @typedef {Object} News
 * @property {'seta' | 'tper'} agency - The agency of the news.
 * @property {string} title - The title of the news.
 * @property {Date} date - The date of the news.
 * @property {string} type - The type of the news.
 * @property {string=} url - The URL of the news article (optional).
 */

/**
 * @returns {Promise<News[]|null>} - A Promise that resolves to an object containing the news data or null in case of an error.
 */
async function fetchNews() {
    try {
        const { data } = await axios.get('/news');
        return data;
    } catch (error) {
        console.error(error);
        return null;
    }
}

async function notizie() {
    const news = await fetchNews();
    if (!news) {
        document.getElementById('ultime-notizie').innerHTML =
            '😔 Errore nel caricamento delle notizie';
        return;
    }

    document.getElementById('ultime-notizie').innerHTML = '';

    console.log('news', news);

    const itemsPerPage = 4;
    const newsList = document.getElementById('ultime-notizie');
    const newsCount = news.length;

    // create pagination element
    const pagination = document.createElement('nav');
    pagination.setAttribute('aria-label', 'Page navigation');

    const paginationList = document.createElement('ul');
    paginationList.classList.add(
        'pagination',
        'news-pagination',
        'justify-content-center',
        'mt-1'
    );

    // calculate number of pages
    const pageCount = Math.ceil(newsCount / itemsPerPage);

    // create pagination items
    for (let i = 1; i <= pageCount; i++) {
        const li = document.createElement('li');
        li.classList.add('page-item');

        const a = document.createElement('a');
        a.classList.add('page-link');
        a.href = '#';
        a.textContent = i;

        a.addEventListener('click', (event) => {
            event.preventDefault();
            showPage(i);
        });

        li.appendChild(a);
        paginationList.appendChild(li);
    }

    pagination.appendChild(paginationList);
    newsList.parentNode.insertBefore(pagination, newsList.nextSibling);

    // show initial page
    showPage(1);

    function showPage(page) {
        const startIndex = (page - 1) * itemsPerPage;
        const endIndex = startIndex + itemsPerPage;

        const div = document.createElement('div');
        div.classList.add('card-group', 'overflow-auto', 'scrollbar-hidden');

        for (const [i, e] of document
            .querySelector('.news-pagination')
            .childNodes.entries()) {
            if (i === page - 1) e.classList.add('active');
            else e.classList.remove('active');
        }

        for (let i = startIndex; i < endIndex && i < newsCount; i++) {
            const n = news[i];

            const card = document.createElement('div');
            card.classList.add(
                'card',
                'border-0',
                'bg-body-tertiary',
                'me-2',
                'mb-2',
                'pt-2',
                'flex-row',
                'flex-sm-column'
            );

            const imgContainer = document.createElement('div');
            imgContainer.classList.add(
                'd-flex',
                'justify-content-center',
                'align-items-center',
                'ms-2'
            );

            const img = document.createElement('img');
            img.src = `/img/${n.agency.replace(/\W/g, '')}.png`;
            img.alt = `${n.agency} agency logo`;
            img.classList.add('bus-logo');
            img.style.width = '2rem';
            img.style.height = '2rem';
            img.style.objectFit = 'contain';
            img.loading = 'lazy';

            imgContainer.appendChild(img);
            card.appendChild(imgContainer);

            const cardBody = document.createElement('div');
            cardBody.classList.add('card-body', 'p-2');

            // Tooltip
            // create the popover content
            const popoverContent = document.createElement('div');

            const popoverTitle = document.createElement('h5');
            popoverTitle.classList.add('card-title', 'mb-0');
            popoverTitle.style.fontSize = '1rem';
            popoverTitle.textContent = n.type;

            // popoverContent.appendChild(popoverTitle);

            const popoverImg = document.createElement('img');
            popoverImg.src = n.image; // assume every news object has an "image" property
            popoverImg.alt = `${n.type} image`;
            popoverImg.classList.add('img-fluid', 'my-3');
            popoverContent.appendChild(popoverImg);

            const popoverDesc = document.createElement('p');
            popoverDesc.classList.add('card-text');
            popoverDesc.textContent = n.title;
            popoverContent.appendChild(popoverDesc);

            const popoverBtn = document.createElement('a');
            popoverBtn.href = n.url;
            popoverBtn.classList.add('btn', 'btn-primary', 'mt-3');
            popoverBtn.textContent = 'Read more';
            popoverContent.appendChild(popoverBtn);

            // const popover =
            refreshPopovers();

            // add the popover to the card body
            cardBody.setAttribute('data-bs-toggle', 'popover');
            cardBody.setAttribute('data-bs-placement', 'top');
            cardBody.setAttribute('data-bs-content', popoverContent.innerHTML);
            cardBody.setAttribute('title', n.type);

            // cardBody.appendChild(popoverTrigger);

            const cardTitle = document.createElement('h5');
            cardTitle.classList.add('card-title', 'mb-0');
            cardTitle.style.fontSize = '1rem';
            cardTitle.textContent = n.type;
            cardBody.appendChild(cardTitle);

            const cardDesc = document.createElement('p');
            cardDesc.classList.add('card-title', 'mb-0');
            cardDesc.style.fontSize = '1rem';

            cardDesc.style.display = '-webkit-box';
            cardDesc.style.webkitLineClamp = 3;
            cardDesc.style.webkitBoxOrient = 'vertical';
            cardDesc.style.overflow = 'hidden';
            // cardDesc.style.wordWrap = "normal";
            cardDesc.style.whiteSpace = 'normal';
            cardDesc.style.overflowWrap = 'break-word';
            // cardDesc.style.wordBreak = "break-all";

            cardDesc.textContent = n.title;
            cardBody.appendChild(cardDesc);

            const cardText = document.createElement('p');
            cardText.classList.add('card-text', 'text-body-secondary', 'mb-1');
            cardText.textContent =
                // dateFns.format(n.date, "DD/MM/YYYY") + " - " + n.agency;
                dateFns.format(n.date, 'DD/MM/YYYY') +
                ' - ' +
                new URL(n.url).hostname.replace('www.', '');
            // cardText.style.textTransform = "uppercase";
            cardBody.appendChild(cardText);

            const cardLink = document.createElement('a');
            cardLink.href = n.url;
            cardLink.setAttribute('rel', 'noopener noreferrer');
            cardLink.setAttribute('target', '_blank');
            cardLink.classList.add('stretched-link');
            cardBody.appendChild(cardLink);

            card.appendChild(cardBody);
            div.appendChild(card);
        }

        // remove existing list if any
        const existingList = newsList.querySelector('div');
        if (existingList) {
            newsList.removeChild(existingList);
        }

        newsList.appendChild(div);
    }
}

// Bus
// bolognaFs();
// if (isBefore("07:42")) {
//     sanCesario();
// } else if (isBefore("09:00")) {
//     bus(1, "MO6133");
//     bus(2, "MO6134");
// } else if (isBefore("16:30")) {
//     bus(1, "MO6733");
//     bus(2, "MO6720");
// } else {
//     sanCesario();
// }
sanCesario();
notizie();

if (trenoParam) {
    treno(trenoParam, daParam);
} else if (isBefore('01:25')) {
    treno(17400, 'S05043');
} else if (isBefore('08:05')) {
    treno(3907, 'S05037');
} else if (isBefore('08:20')) {
    treno(17425, 'S05037');
} else if (isBefore('08:42')) {
    treno(17407, 'S05037');
} else if (isBefore('09:05')) {
    treno(2067, 'S05037');
} else if (isBefore('12:05')) {
    treno(3917, 'S05037');
} else if (isBefore('12:33')) {
    treno(3912, 'S05043');
} else if (isBefore('12:50')) {
    treno(17414, 'S05043');
} else if (isBefore('13:33')) {
    treno(3914, 'S05043');
} else if (isBefore('13:50')) {
    treno(2474, 'S05043');
} else if (isBefore('14:33')) {
    treno(3916, 'S05043');
} else if (isBefore('14:50')) {
    treno(17416, 'S05043');
} else if (isBefore('15:33')) {
    treno(3918, 'S05043');
} else if (isBefore('15:50')) {
    treno(2478, 'S05043');
} else if (isBefore('16:33')) {
    treno(3920, 'S05043');
} else if (isBefore('16:54')) {
    treno(17418, 'S05043');
} else if (isBefore('17:33')) {
    treno(3922, 'S05043');
} else if (isBefore('17:50')) {
    treno(2482, 'S05043');
} else if (isBefore('18:33')) {
    treno(3924, 'S05043');
} else {
    treno(17400, 'S05043');
}

autocompleteBS(autoCompleteConfig);

function refreshPopovers() {
    const popoverTriggerList = document.querySelectorAll(
        '[data-bs-toggle="popover"]'
    );
    for (const popoverTriggerEl of popoverTriggerList) {
        new bootstrap.Popover(popoverTriggerEl);
    }
}
