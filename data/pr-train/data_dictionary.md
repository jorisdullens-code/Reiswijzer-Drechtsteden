# Datadictionary

CSV gebruikt UTF-8 met BOM en `;`; decimalen gebruiken een punt. JSON heeft numerieke waarden en echte booleans. Leeg in CSV is `null` in JSON: onbekend/niet van toepassing, nooit automatisch nul of false. Datums zijn YYYY-MM-DD; berekeningstijd is ISO 8601 met tijdzone.

## Verbindingen (CSV en JSON)

| Veld | Type | Betekenis |
|---|---|---|
| pr_id | string | ID van locatierecord: bronbeheerder + gebieds-ID + locatiehash; niet stabiel bij coördinatenwijziging |
| source_pr_id | string | Oorspronkelijke samengestelde beheerder/gebied-ID; kan meerdere punten hebben |
| pr_name | string | Naam uit aangeleverde P+R-bron |
| pr_lat | number | Breedtegraad WGS84 |
| pr_lon | number | Lengtegraad WGS84 |
| station_id | string/null | GTFS parent_station, of stop_id als parent ontbreekt; niet zomaar bruikbaar als NS/9292-code |
| station_name | string/null | Naam uit stationsreferentie |
| station_lat | number/null | Breedtegraad stationspunt, niet noodzakelijk de ingang |
| station_lon | number/null | Lengtegraad stationspunt |
| straight_line_distance_m | number/null | Hemelsbrede afstand tussen de oorspronkelijke bronpunten |
| walking_distance_m | number/null | Berekende Geoapify-wandelroute in meters tussen netwerkpunten; geen ter plaatse gemeten afstand |
| walking_duration_s | number/null | Geschatte routetijd in seconden; gebruik dit voor de totale tijd |
| walking_duration_min | number/null | walking_duration_s / 60; export rekent opnieuw uit zonder de eerdere afronding |
| start_offset_m | number/null | Hemelsbrede verschuiving van P+R-bronpunt naar routebegin |
| end_offset_m | number/null | Hemelsbrede verschuiving van stationspunt naar route-einde |
| routing_status | string | within_limit, review, over_limit of not_requested |
| match_status | string | Overgenomen status: probable, review, no_candidate_within_radius of missing_data indien aanwezig |
| match_reason | string/null | Uitleg uit eerdere verwerking; het gedeelte over nog te controleren treinbediening kan ouder zijn dan de toegevoegde servicevelden |
| quality_flag | string/null | Extra waarschuwing uit script 05; leeg betekent geen waarschuwing van die controle |
| quality_status | string | automated_candidate of no_candidate_found; geen automatische claim van handmatige verificatie |
| prototype_eligible | boolean | Selectie voor de demonstratiedataset; geen productiegoedkeuring |
| website_approved | boolean | Oorspronkelijke formele goedkeuring, in dit pakket overal false |
| connection_type | string/null | walk_to_train voor kandidaat met station; anders null |
| station_id_namespace | string | Beschrijft de feedgebonden GTFS-ID |
| source_pr | string | Bronbestandsnaam uit invoer; benaming kan afwijken van uploadnaam |
| source_station | string | gtfs-nl.zip |
| source_walking | string/null | Routeprovider en routeprofiel |
| route_calculated_at | timestamp/null | Oorspronkelijke berekeningstijd, niet gelijk aan handmatige verificatiedatum |
| service_checked_from | date | Begin van gecontroleerde dienstregelingsperiode |
| service_checked_until | date | Inclusief einde; daarbuiten onbekend |
| train_check_date | date | Peildatum van de controle (2026-11-09) |
| train_boarding_on_check_date | boolean/null | Minstens één reguliere instapmogelijkheid op peildatum |
| train_alighting_on_check_date | boolean/null | Minstens één reguliere uitstapmogelijkheid op peildatum |
| train_service_in_checked_period | boolean/null | Minstens één dag met zowel reguliere instap als uitstap in periode |
| next_regular_service_date | date/null | Eerste dag vanaf peildatum met beide mogelijkheden, geen volgende vertrekTIJD |

## Basistabellen en kalender

`pr_locations.csv` bevat de zes pr-/source_pr-velden van hierboven, één regel per pr_id. `train_stations.csv` bevat de vier station-velden, namespace, stationsbron en beide periodevelden, één regel per station_id. Dit zijn uitsluitend de 101 stations in de kandidaatset.

`station_service_dates.csv`: sleutel `(station_id, service_date)`, plus booleans `regular_boarding` en `regular_alighting`. De datum is de GTFS-dienstdag. Geen tijdstippen, richtingen, bestemmingen of live status. Voor alle 101 stations staan alle 34 dagen expliciet in de CSV. JSON bevat voor alleen de geselecteerde stations arrays met de datums waarop de respectievelijke boolean true is; buiten de metadata-periode blijft de status onbekend.

## JSON-metadata

| Veld | Betekenis |
|---|---|
| schema_version | Versie van dit exportformaat, 1.0 |
| release | Identificatie van schoolprototype-snapshot |
| usage | Beperking tot prototypekandidaten |
| coordinate_system | EPSG:4326 |
| service_checked_from / service_checked_until | Geldige controleperiode, inclusief grenzen |
| max_walking_distance_m | Projectregel, 1000 |
| connection_count | Aantal geselecteerde verbindingen |
| csv_delimiter | Puntkomma |
| requires_live_journey_planner | Concrete reisadviezen moeten door aangesloten OV-planner worden bepaald |
| attribution | Compacte bronvermelding |

In de ongewijzigde invoer staan daarnaast oorspronkelijke controlevelden en `route_evidence_file`. Dat is een pad naar de cache op de computer van de maker, niet een publiek toegankelijke URL. Het pakket bevat niet de volledige routecache. `validation_results.json` bevat aantallen en SHA-256-hashes van de invoer, niet de routes zelf.
