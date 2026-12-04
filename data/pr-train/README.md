# P+R × trein — overdracht schoolprototype

Dit pakket koppelt P+R-locatierecords aan treinstations en bevat berekende wandelafstanden en looptijden. Het is de gegevensbron voor de overstap auto → lopen → trein. Het berekent geen complete reis en bevat geen autoroutes, treinvertrektijden, tarieven, vrije parkeerplaatsen of fietsvoorraad.

## Begin hier

1. Pak de volledige zip uit. Bewaar de mappen bij elkaar.
2. Geef dit volledige pakket aan de websiteontwikkelaar.
3. Laat de ontwikkelaar `data/pr_train_connections.json` in de backend inlezen. Een database-import kan ook via `data/pr_train_connections.csv`.
4. Gebruik de voorbeelden in `scripts/integration_example.mjs` en de uitleg in `documentation/integration.md`.
5. Voor een nieuwe export uit dezelfde invoer: open `scripts/07_export.py` in PyCharm en kies Run. Geen extra pakketten of API-sleutel nodig. Sluit de CSV-uitvoer eerst in Excel.

## Wat zit erin?

| Bestand | Inhoud |
|---|---|
| data/pr_train_connections.json | 107 geselecteerde prototypekandidaten, metadata en bedieningsdagen van de bijbehorende stations |
| data/pr_train_connections.csv | Dezelfde 107 verbindingen als vlakke tabel |
| data/pr_locations.csv | Alle 134 P+R-locatierecords uit de aangeleverde selectie |
| data/train_stations.csv | De 101 stations uit de kandidaatset; geen volledige Nederlandse stationslijst |
| data/pr_station_connections_all.csv | Alle 135 koppelregels, inclusief regels zonder station |
| data/excluded_connections.csv | 28 niet-geselecteerde regels: 8 controle, 3 te lang, 17 zonder kandidaat |
| data/station_service_dates.csv | 3.434 combinaties van 101 stations en 34 dagen |
| input/ | De twee ongewijzigde invoerbestanden voor reproduceerbare export |
| scripts/07_export.py | Herbouwt exports en controleert consistentie |
| scripts/integration_example.mjs | Werkend Node.js-voorbeeld voor opzoeken op P+R-ID en reisdatum |
| documentation/ | Datadictionary, kwaliteitsrapport, bronregister en integratie-uitleg |

## Selectie en betekenis

`prototype_eligible=true` betekent dat de automatische selectie is doorlopen: route > 0 en maximaal 1.000 m, positieve looptijd, geen veer volgens de response, eindpuntverschuivingen maximaal 50 m, geen relatieve verschuivingswaarschuwing en treinbediening op minstens één dag in de onderzochte periode. De relatieve waarschuwing geldt wanneer de som van de verschuivingen > 10 m én > de helft van de berekende routeafstand is.

Alle exportregels hebben `quality_status=automated_candidate` en `website_approved=false`. Deze laatste waarde is bewust uit de oorspronkelijke controle behouden. Gebruik de gegevens alleen als expliciet aangeduide prototypekandidaten. Er wordt geen handmatige verificatie voor alle routes geclaimd. De mondeling bevestigde Soestdijk-controle staat als context in het kwaliteitsrapport; zij wordt niet stilzwijgend naar andere verbindingen gekopieerd.

De dienstregelingscontrole loopt van **2026-11-09 t/m 2026-12-12**. Buiten die periode is de bediening onbekend, niet bewezen afwezig. Routeberekeningen zijn een momentopname van 2026-11-09. Het pakket werkt zonder API voor het tonen en selecteren van de overstaplocaties. Voor echte reisadviezen en totale reistijd is de OV-reisplanner van de klasgenoot nog nodig.

## Excel en coördinaten

CSV: UTF-8 met BOM, puntkomma als scheidingsteken, punt als decimaalteken. Open via Gegevens → Van tekst/CSV; importeer ID's als tekst en getallen met een landinstelling die de punt als decimaalteken gebruikt, bijvoorbeeld Engels (Verenigde Staten). Niet dubbelklikken en opnieuw opslaan: Nederlandse Excel kan punten als duizendtalscheiding lezen. Gebruik voor websitecode bij voorkeur JSON, met echte getallen en booleans.

## Vernieuwen

Dit pakket reproduceert stap 07 vanuit de meegeleverde momentopnamen. De eerder op je computer gemaakte scripts 01–06 en de volledige GTFS-zip/Geoapify-cache zijn niet meegeleverd. Bewaar die in je oorspronkelijke project om de bronverwerking en routeberekeningen te vernieuwen.

Voor nieuwe data: vernieuw P+R en GTFS, voer de eerdere scripts opnieuw uit met een expliciete nieuwe controledatum, vernieuw relevante routecaches, vervang de twee bestanden in `input/` en voer `07_export.py` uit. Het script stopt bij inconsistenties. Het ondersteunt bewust het schema van deze invoer; een gewijzigd schema vraagt een aanpassing. Laat na elke vernieuwing de steekproef en uitzonderingen opnieuw beoordelen.

P+R-record-ID's bevatten een hash van de locatie: gewijzigde coördinaten kunnen dus een andere ID opleveren. `source_pr_id` blijft beschikbaar voor herleiding, maar is niet uniek per locatierecord (Deurne heeft twee punten). GTFS-stations-ID's zijn feedgebonden en niet gegarandeerd stabiel tussen updates of gelijk aan NS/9292-codes.

## Opleverstatus

Het datasetpakket voor integratie in het **schoolprototype** is opgeleverd. Dit is geen verklaring dat de oorspronkelijke productiecriteria voor alle verbindingen zijn gehaald. Openstaand: route-ingangen/uitgangen voor de overige kandidaten valideren, dekking beoordelen en de daadwerkelijke OV-reisplanner aansluiten en testen. Laat de demo geen concrete treinreis of totale reistijd suggereren zolang die planner ontbreekt.
