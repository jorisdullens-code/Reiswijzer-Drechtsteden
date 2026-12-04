"""Knipt de landelijke OVapi-dienstregeling (gtfs-nl.zip) terug tot de regio rond de Drechtsteden.

Alle ritten die minstens één halte in het gebied hebben blijven volledig behouden (een intercity naar
Amsterdam rijdt dus gewoon door), de rest vervalt. Zo past de graaf van OpenTripPlanner in het geheugen
van een laptop.

Gebruik:  python filter_gtfs.py <gtfs-nl.zip> <uitvoer.gtfs.zip>
"""
import csv
import io
import sys
import zipfile

import pandas as pd

# Zuid-Holland, Utrecht en Noord-Brabant (west en midden): zuid, west, noord, oost.
SOUTH, WEST, NORTH, EAST = 51.30, 3.90, 52.35, 5.60
CHUNK = 1_000_000


def read(zf, name, **kwargs):
    with zf.open(name) as handle:
        return pd.read_csv(handle, dtype=str, keep_default_na=False, **kwargs)


def main(source, target):
    with zipfile.ZipFile(source) as zf, zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as out:
        stops = read(zf, 'stops.txt')
        lat = pd.to_numeric(stops.stop_lat, errors='coerce')
        lon = pd.to_numeric(stops.stop_lon, errors='coerce')
        inside = set(stops.stop_id[(lat > SOUTH) & (lat < NORTH) & (lon > WEST) & (lon < EAST)])
        print(f'haltes in het gebied: {len(inside)} van {len(stops)}')

        # Ronde 1: welke ritten komen in het gebied?
        trips_keep = set()
        with zf.open('stop_times.txt') as handle:
            for chunk in pd.read_csv(handle, dtype=str, keep_default_na=False, usecols=['trip_id', 'stop_id'], chunksize=CHUNK):
                trips_keep.update(chunk.trip_id[chunk.stop_id.isin(inside)].unique())
        print(f'ritten die het gebied aandoen: {len(trips_keep)}')

        # Ronde 2: stop_times van die ritten wegschrijven en de gebruikte haltes onthouden.
        stops_used = set()
        rows = 0
        with zf.open('stop_times.txt') as handle, out.open('stop_times.txt', 'w', force_zip64=True) as raw:
            text = io.TextIOWrapper(raw, encoding='utf-8', newline='')
            first = True
            for chunk in pd.read_csv(handle, dtype=str, keep_default_na=False, chunksize=CHUNK):
                part = chunk[chunk.trip_id.isin(trips_keep)]
                stops_used.update(part.stop_id.unique())
                part.to_csv(text, index=False, header=first, quoting=csv.QUOTE_MINIMAL, lineterminator='\n')
                first = False
                rows += len(part)
            text.flush()
        print(f'stop_times: {rows} regels')

        def write(name, frame):
            out.writestr(name, frame.to_csv(index=False, quoting=csv.QUOTE_MINIMAL, lineterminator='\n'))
            print(f'{name}: {len(frame)} regels')

        trips = read(zf, 'trips.txt')
        trips = trips[trips.trip_id.isin(trips_keep)]
        write('trips.txt', trips)

        routes = read(zf, 'routes.txt')
        routes = routes[routes.route_id.isin(set(trips.route_id))]
        write('routes.txt', routes)

        agency = read(zf, 'agency.txt')
        write('agency.txt', agency[agency.agency_id.isin(set(routes.agency_id))])

        calendar_dates = read(zf, 'calendar_dates.txt')
        write('calendar_dates.txt', calendar_dates[calendar_dates.service_id.isin(set(trips.service_id))])

        # Haltes die gebruikt worden, plus hun stations (parent_station).
        used = stops[stops.stop_id.isin(stops_used)]
        parents = set(used.parent_station) - {''}
        stops_out = stops[stops.stop_id.isin(stops_used | parents)]
        write('stops.txt', stops_out)

        kept_stops = set(stops_out.stop_id)
        transfers = read(zf, 'transfers.txt')
        mask = transfers.from_stop_id.isin(kept_stops) & transfers.to_stop_id.isin(kept_stops)
        for column in ('from_trip_id', 'to_trip_id'):
            if column in transfers:
                mask &= (transfers[column] == '') | transfers[column].isin(trips_keep)
        for column in ('from_route_id', 'to_route_id'):
            if column in transfers:
                mask &= (transfers[column] == '') | transfers[column].isin(set(routes.route_id))
        write('transfers.txt', transfers[mask])

        # Lijnvormen, voor de route op de kaart.
        shapes_keep = set(trips.shape_id) - {''} if 'shape_id' in trips else set()
        with zf.open('shapes.txt') as handle, out.open('shapes.txt', 'w', force_zip64=True) as raw:
            text = io.TextIOWrapper(raw, encoding='utf-8', newline='')
            first = True
            for chunk in pd.read_csv(handle, dtype=str, keep_default_na=False, chunksize=CHUNK):
                chunk[chunk.shape_id.isin(shapes_keep)].to_csv(text, index=False, header=first, lineterminator='\n')
                first = False
            text.flush()

        out.writestr('feed_info.txt', zf.read('feed_info.txt'))
    print('klaar:', target)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
