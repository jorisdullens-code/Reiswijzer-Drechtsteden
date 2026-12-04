# Smart Delta Drechtsteden – drukteforecast per uur per dag

## Wat is dit?
Een forecast van het aantal voertuigen per uur (alle rijstroken samen), per meetlocatie, per dag van de week (maandag t/m zondag) en per uur (0–23). Het model gebruikt alleen de verkeersintensiteit uit deze kolommen:

`id_meetlocatie`, `gem_intensiteit`, `start_meetperiode`, `eind_meetperiode`

De kolommen `rijstrook_rijbaan` en `voertuigcategorie` worden alleen als filter gebruikt (alleen de totaalrij `anyVehicle`), zodat voertuigen op de N3-locaties niet dubbel worden geteld.

## Bestanden
| Bestand | Inhoud |
|---|---|
| `smart_delta_forecast.py` | Het model (inlezen, opschonen, forecast, bijwerken, valideren) |
| `forecast_2022-2026.csv` / `forecast_2022-2026.json` | Huidige forecast op basis van data 2022 t/m 16 oktober 2026: 22 locaties × 7 dagen × 24 uur = 3.696 rijen. De naam bevat de periode van de data; bij een update wordt die automatisch aangepast (bijvoorbeeld `forecast_2022-2027.csv`) |
| `history_hourly.csv.gz` | Opgeschoonde uurgeschiedenis, de basis voor het herberekenen |
| `lanes.json`, `locations.csv` | Aantal rijstroken per locatie en leesbare namen (alleen als label) |

Zet deze bestanden in één map, bijvoorbeeld `smart_delta_data/` (de laatste vier), naast `smart_delta_forecast.py`.

## Kolommen in forecast_2022-2026.csv
- `id_meetlocatie`, `locatie_naam`
- `dag` (0 = maandag … 6 = zondag), `dag_naam`, `uur` (0–23)
- `voorspelling_voertuigen_per_uur`: verwachte drukte
- `laag_p10`, `hoog_p90`: bandbreedte van een gewone dag
- `aantal_waarnemingen`: aantal uren waarop de waarde is gebaseerd
- `jaargroei_pct`: de jaargroei van het verkeer die in de voorspelling is meegenomen (zelfde waarde voor alle locaties)
- `drukte_index`: 0–100, relatief ten opzichte van het drukste uur van die locatie (handig voor kleuren of een drukteschaal)

## Gebruik in de web app
```python
from smart_delta_forecast import ForecastStore

store = ForecastStore("smart_delta_data")

# Forecast ophalen (maandag 08:00 op een locatie)
store.get("RWS01_MONIBAS_0151hrl0652ra", dag=0, uur=8)

# Nieuwe data van Smart Delta toevoegen en de forecast herberekenen
store.ingest("NieuweData.xlsx")        # zelfde formaat; ook .csv met dezelfde kolommen
store.compute_forecast()               # schrijft forecast_<eerste jaar>-<laatste jaar>.csv en .json, en verwijdert de oude
```

Of via de command line:
```
python smart_delta_forecast.py update NieuweData.xlsx
python smart_delta_forecast.py validate
python smart_delta_forecast.py show RWS01_MONIBAS_0151hrl0652ra
```

Nieuwe data die overlapt met bestaande uren overschrijft die uren. Elke upload maakt de forecast dus nauwkeuriger zonder dubbele telling.

## Hoe het model rekent
1. Alleen totaalrij `anyVehicle`; `-1` (ontbrekende meting) wordt leeg.
2. Alleen echte kwartieren (eind − start = 15 min). Dit filtert de afwijkende rijen rond de tijdwissel.
3. Rijstroken optellen tot één totaal per kwartier; een kwartier is alleen geldig als alle rijstroken een meting hebben. Een uur telt mee bij minstens 2 van 4 geldige kwartieren.
4. Per locatie × dag × uur: gewogen gemiddelde waarbij recente weken zwaarder tellen (halfwaardetijd 52 weken), na het weglaten van uitschieters zoals feestdagen en storingen.
5. Trendcorrectie: het gewogen gemiddelde ligt gemiddeld ongeveer 1 tot 2 jaar in het verleden. Daarom wordt het opgehoogd met de jaargroei van het verkeer (laatste 52 weken ten opzichte van dezelfde uren een jaar eerder, mediaan over alle locaties, nu 3,8% per jaar).

## Prompt voor de Claude-chat waarin de web app wordt gebouwd
> Ik voeg een drukteforecast toe aan de web app. Gebruik `smart_delta_forecast.py` en de bestanden in `smart_delta_data/` (zie HANDLEIDING_forecast.md). De app moet (1) het bestand `forecast_<periode>.csv` of `.json` inladen (de periode in de naam verandert bij een update, zoek dus op `forecast_*`) en per locatie een weergave tonen van de verwachte drukte per uur per dag (gebruik `drukte_index` voor de kleur, `voorspelling_voertuigen_per_uur` voor het aantal), en (2) een uploadknop bieden waarmee Smart Delta nieuwe verkeersdata (xlsx of csv, zelfde kolommen) kan toevoegen. Bij een upload moet `ForecastStore.ingest()` en daarna `compute_forecast()` draaien, waarna de weergave ververst.

## Let op
- De forecast is gebouwd op 2022 t/m 16 oktober 2026. Op een test met de laatste 26 weken achtergehouden is de gemiddelde afwijking ongeveer 15% (per locatie, per uur) en ligt de voorspelling gemiddeld ongeveer 1% te hoog. Zonder trendcorrectie was dat 15,2% en 2,4% te laag. Het filter voor uitschieters helpt duidelijk. Draai `validate` opnieuw na elke grote update.
- Het inlezen van een xlsx met veel rijen duurt enkele minuten (het testbestand van 190 MB duurde ongeveer 5 minuten). Draai de upload in de web app dus op de achtergrond of toon een voortgangsindicator.
- De forecast geeft het typische patroon. Incidenten, wegwerkzaamheden en feestdagen worden niet voorspeld.
