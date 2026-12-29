# Treno dei 38

## ⚠️⚠️ Se sei un mio futuro employer non guardare il codice o leggi sotto

Problema: quando tornavo a casa dalle superiori (e adesso dall'università) avevo bisogno di sapere gli orari in tempo reale dell'autobus da scuola alla stazione e del treno da Modena alla mia stazione.

Soluzione: [trenodei38](https://trenodei38.bitrey.it), che fornisce i dati in tempo reale per ciascuna fermata SETA, TPER e addirittura ogni treno e stazione di Trenitalia.

Il codice è una spaghettata ma poco importa, questo è sempre dovuto essere un progettino stupido e ignorante, in realtà il server è sorprendentemente advanced visto che fa un parsing dell'[API obbrobriosa della TPER](https://hellobuswsweb.tper.it/web-services/hello-bus.asmx?op=QueryHellobus) anche meglio dell'app semi-ufficiale (e forse pure meglio di Google Maps), ma lo stesso non è che mi sia impegnato ad aggiungere nuova roba né ho intenzione di farlo.

Usa anche l' """API""" di Trenitalia  [ViaggiaTreno](http://www.viaggiatreno.it/infomobilitamobile/rest-jsapi "ViaggiaTreno").

`geolocation` è un servizio websocket che permette di tracciare l'host (in questo caso, io quando la mattina giravo con la macchina per passare a prendere due miei amici e andare in stazione) con una visualizzazione su mappa OpenStreetMap.

## Sviluppo

Serve [Bun](https://bun.sh).

```sh
bun install
bun dev               # server con riavvio automatico
bun start             # produzione
bun run update-stops  # aggiorna stops/seta.json (Modena, Reggio Emilia, Piacenza)
```

## API di SETA (non documentate)

SETA non documenta niente: questa roba viene dal traffico del suo sito e della sua mappa. Provata il 29/12/2026, può cambiare senza preavviso. Tutte le risposte sono JSON.

I bacini sono Modena (`mo`), Reggio Emilia (`re`) e Piacenza (`pc`).

### Arrivi a una fermata

`GET https://avm.setaweb.it/SETA_WS/services/arrival/{fermata}`, per esempio `MO6133`. Niente autenticazione.

- I passaggi sono in `arrival.services`: linea (`service`), ora (`arrival`), destinazione, numero del bus (`busnum`), prossima fermata, posti e passeggeri (spesso `null`).
- `type` è `planned` o `realtime`. La stessa corsa può comparire due volte, una per tipo: si riconosce da `codice_corsa`.
- Se non passa niente nei prossimi 90 minuti risponde **400** con `arrival.error`. Fa lo stesso se la fermata non esiste.

### Bus in tempo reale

Base: `https://wimb.setaweb.it/publicmapbe/`. Niente autenticazione. I bacini qui vanno in maiuscolo.

| Endpoint | Cosa dà |
|---|---|
| `vehicles/map/{MO,RE,PC}` | tutti i bus in giro: posizione, linea, ritardo, targa, modello, posti (GeoJSON) |
| `vehicles/map/vehicle/tracking/{vehicle_code}` | un bus solo |
| `vehicles/getwaypointarrivals/{journey_code}` | fermate rimanenti di una corsa, con ora prevista e reale |
| `waypoints/getwaypointarrivals/{fermata}` | arrivi in tempo reale a una fermata |
| `routes/getroute/{route_code}` | tracciato del percorso (GeoJSON) |
| `waypoints/getroutewaypoints/{route_code}` | fermate del percorso, in ordine |

`vehicle_code`, `journey_code` e `route_code` si prendono da `vehicles/map`. La mappa pronta da mettere in un iframe è `https://wimb.setaweb.it/qm/index.html?id={busnum}`.

### Elenco delle fermate

`POST https://www.setaweb.it/api/quantomanca/paline-area` dà tutte le fermate in un riquadro, con coordinate e linee. Il codice che lo usa è in [`updateSetaStops.ts`](src/scripts/updateSetaStops.ts).

- Serve il token CSRF, altrimenti risponde 419. Si apre `/{bacino}/quantomanca-mappa`, si legge il JSON in `#quantomanca-mappa-config` e si riusano token e cookie.
- Le coordinate sono in UTM zona 32, non lat/lon. Al riquadro che mandi vanno tolti 4.000.000 dalla Y.
- C'è una riga per ogni coppia fermata-linea, quindi vanno tolti i doppioni.
- Alcune fermate di Reggio e Piacenza stanno solo nel menu a tendina di `/{bacino}/quantomanca`, senza coordinate.
- `www.setaweb.it` risponde **403** da VPN e VPS. `avm` e `wimb` invece funzionano anche da lì.

### GTFS

Dalle API qui sopra un GTFS completo non esce: ci sono fermate, linee, percorsi e orari delle corse in giro adesso, ma mancano il calendario e le corse degli altri giorni. Per fortuna esiste già, fatto da [BusOne](https://proxy.busone.app) a partire dagli orari NeTEx ufficiali del [NAP](https://www.cciss.it/nap/mmtis/public/catalog/Dataset):

- `https://proxy.busone.app/seta-mo/gtfs.zip` (anche `seta-re` e `seta-pc`)
- GTFS-Realtime di Modena: `https://proxy.busone.app/seta-mo/gtfs-rt/vehicle-positions.pb` e `trip-updates.pb`
- Condizioni: `https://proxy.busone.app/seta-mo/readme`. È gratis solo per uso non commerciale, e chi lo scarica in automatico deve identificarsi con gli header `X-BusOne-Client` e `X-BusOne-Use`.

Il sito li usa per "Tutti gli orari" (`GET /orari/{fermate}?data=YYYY-MM-DD`), insieme al GTFS di TPER. Li ricontrolla ogni notte e li tiene in `data/gtfs-*.sqlite`: se li cancelli, li riscarica al riavvio. Il nome mandato a BusOne si imposta con `BUSONE_CLIENT` nel `.env`.

Gli id delle fermate sono gli stessi di SETA. Il `trip_id` è il `journey_code` senza la parte in mezzo: `MO2-Di-269-6355037` diventa `MO2-6355037`. In una prova sui tre bacini tutti i 105 bus in giro avevano la loro corsa nel GTFS, e i 468 orari programmati confrontati erano identici.
