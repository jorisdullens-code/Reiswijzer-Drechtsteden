# Reiswijzer Drechtsteden

Een interactieve eerste versie van een reisplanner voor de Drechtsteden.

## De website bekijken

Zonder API-sleutel kun je `index.html` rechtstreeks in een browser openen om het voorbeeld te bekijken. Voor adreszoeken en echte routeberekening moet de kleine lokale server draaien.

Daarvoor is Node.js 18 of nieuwer nodig. Kopieer `.env.example` naar `.env`, vul je gratis `ORS_API_KEY` in en start in de projectmap:

```text
node server.js
```

Open daarna `http://127.0.0.1:4173`. De sleutel blijft op de server en wordt niet naar de browser gestuurd. De server luistert alleen lokaal op deze computer.

## Gratis OpenRouteService aansluiten

1. Maak een gratis account aan via [HeiGIT API](https://api.heigit.org/) en maak een standaard API-sleutel.
2. Maak een kopie van `.env.example` en noem die `.env`.
3. Vervang de voorbeeldtekst achter `ORS_API_KEY=` door je eigen sleutel.
4. Start de server opnieuw.

De website vraagt adressuggesties op via de HeiGIT/Pelias-geocoder en laat de server de autoroute berekenen via de Directions API. De projectcode gebruikt de nieuwe HeiGIT-adressen (`api.heigit.org`), niet het verouderde `api.openrouteservice.org`.

OpenStreetMap levert de kaarttegels. De kaart toont de verplichte bronvermelding; gebruik de publieke tegelserver bescheiden en volgens de [tegelvoorwaarden](https://operations.osmfoundation.org/policies/tiles/).

## OV via 9292

De OV-kaart opent de reisplanner van 9292. De openbare planner vult de locaties uit deze website niet automatisch in, dus de gebruiker moet ze daar opnieuw invoeren. 9292 biedt een kosteloze widget, maar die is een aparte reisplanner en vult niet dynamisch de locaties van dit formulier in. Voor een eigen planner die ingevulde locaties doorstuurt en live OV-adviezen toont, is de 9292 Reisadvies API de passende route; neem daarvoor contact op met 9292.

## Aanpassen

- `index.html` bevat de teksten, velden en pagina-indeling.
- `styles.css` en `maps.css` bevatten de vormgeving.
- `app.js` bevat de bediening en de voorbeeldberekeningen.
- `route-provider.js` verzorgt de kaartweergave en praat met de lokale server.
- `server.js` houdt de API-sleutel buiten de browser en stuurt adres- en routeverzoeken door naar HeiGIT.

De adressen, datum en tijd kun je op de pagina aanpassen. Adressuggesties verschijnen na het invoeren van ten minste drie tekens. De deelknop maakt een link met de gekozen reis.

## Wat de route en reistijd betekenen

OpenRouteService levert een autoroute en basisreistijd op basis van OpenStreetMap. De reiswijzer koppelt die route aan nabijgelegen NDW-meetpunten. De verkeersverwachting gebruikt de mediaan van geldige gemiddelde snelheden voor dezelfde weekdag en hetzelfde kwartier in de aangeleverde bestanden uit 2022–2026. Rijstroken worden gewogen met hun gemeten verkeersintensiteit. De extra reistijd vergelijkt deze snelheid met de mediane snelheid tijdens rustigere uren (02:00–04:45) op hetzelfde meetpunt.

De berekening gebruikt alleen meetpunten die binnen 220 meter van de autoroute liggen. De getoonde route-dekking laat zien welk deel van de route door zulke meetpunten wordt vertegenwoordigd. Delen zonder meetpunt tellen niet mee in de historische toeslag. Dit is een verwachting uit historische gemiddelden, geen live verkeersinformatie of individueel getraind machine-learningmodel. De OV-optie verwijst naar 9292; fiets- en P+R-tijden zijn nog voorbeeldwaarden.

### Afsluitingen op je route

Na het plannen vergelijkt de website de autoroute met de NDW-afsluitingen voor de komende 14 dagen. Een melding telt mee als de locatie maximaal 250 meter van de route ligt én de afsluiting volgens de geplande reistijd geldt wanneer je daar aankomt. De kaart markeert de plek en de melding toont de geschatte passage. De route wordt nog niet automatisch omgelegd.

### Historische bestanden opnieuw verwerken

De Excel-originelen blijven buiten de projectmap en worden niet gewijzigd. Alleen samengevatte kwartierprofielen worden in `historical-traffic-profiles.json` opgeslagen. Om die profielen na een nieuwe upload opnieuw op te bouwen, voer je vanuit de projectmap uit:

```powershell
.\build-historical-profiles.ps1 -ArchivePath 'C:\pad\naar\OneDrive_1_2-11-2026.zip'
```

De script leest alleen de bladen in `Tabblad_mapping` en de meettabbladen, filtert ongeldige snelheidssamples en schrijft het compacte profielbestand in de projectmap. De coördinaten van de meetpunten komen apart uit de openbare NDW-meetlocatiekaart; een eigen coördinatenbestand is niet nodig.

## Projectbestanden

De originele Excelbestanden zijn niet gekopieerd of aangepast. Een steekproef uit de werkbladen laat onder andere meetperiode, intensiteit, gemiddelde snelheid, rijstrook en voertuigcategorie zien.
