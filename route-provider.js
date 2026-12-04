(() => {
  let map;
  let tileLayer;
  let routeLayer;
  let routeHalo;
  let routeClosureLayer;
  let chainLayer;
  let trafficLayer;
  let alternativeLayer;
  let alternativeHalo;
  let originMarker;
  let destinationMarker;
  let routeRequestVersion = 0;
  let mapResizeObserver;

  function refreshMapSize() {
    if (!map) return;
    requestAnimationFrame(() => map?.invalidateSize({ pan: false, debounceMoveend: true }));
  }

  function clearTraffic() {
    trafficLayer?.clearLayers();
    const legend = document.querySelector('#trafficLegend');
    if (legend) legend.hidden = true;
  }

  // Afstand in km tussen twee [lon, lat]-punten.
  function segmentKm(a, b) {
    const rad = Math.PI / 180;
    const dLat = (b[1] - a[1]) * rad;
    const dLon = (b[0] - a[0]) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(h));
  }

  // Het deel van de lijn tussen startKm en endKm (met tussenpunten op de grenzen).
  function sliceLine(coordinates, cumulative, startKm, endKm) {
    const at = (km) => {
      let index = cumulative.findIndex((value) => value >= km);
      if (index <= 0) return coordinates[Math.max(0, index)];
      const span = cumulative[index] - cumulative[index - 1] || 1;
      const t = (km - cumulative[index - 1]) / span;
      const [a, b] = [coordinates[index - 1], coordinates[index]];
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    };
    const points = [at(startKm)];
    coordinates.forEach((point, index) => { if (cumulative[index] > startKm && cumulative[index] < endKm) points.push(point); });
    points.push(at(endKm));
    return points.map((point) => [point[1], point[0]]);
  }

  function clearChain() {
    chainLayer?.clearLayers();
    const legend = document.querySelector('#chainLegend');
    if (legend) legend.hidden = true;
    const transitLegend = document.querySelector('#transitLegend');
    if (transitLegend) transitLegend.hidden = true;
    const sketchLegend = document.querySelector('#voorbeeldLegend');
    if (sketchLegend) sketchLegend.hidden = true;
  }

  // Tekent de delen van een OV-reis (lopen gestippeld, OV als lijn met in- en uitstappunt) op de ketenlaag.
  function drawTransitLegs(legs, bounds) {
    const colors = { rail: '#144673', bus: '#0b7a8a', tram: '#6a4c93', subway: '#6a4c93', ferry: '#1c7fb5', bike: '#d4622b' };
    for (const leg of legs || []) {
      if (!Array.isArray(leg.path) || leg.path.length < 2) continue;
      bounds.extend(leg.path);
      L.polyline(leg.path, { color: '#fff', weight: 9, opacity: 0.95, lineCap: 'round', lineJoin: 'round' }).addTo(chainLayer);
      if (leg.mode === 'walk') {
        L.polyline(leg.path, { color: '#168268', weight: 5, opacity: 1, dashArray: '2 8', lineCap: 'round' }).bindTooltip(leg.label, { sticky: true }).addTo(chainLayer);
      } else {
        const color = colors[leg.mode] || '#144673';
        L.polyline(leg.path, { color, weight: 6, opacity: 1, lineCap: 'round', lineJoin: 'round' }).bindTooltip(leg.label, { sticky: true }).addTo(chainLayer);
        L.circleMarker(leg.path[0], { radius: 6, color, weight: 3, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(`Instappen: ${leg.from}`).addTo(chainLayer);
        L.circleMarker(leg.path[leg.path.length - 1], { radius: 6, color, weight: 3, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(`Uitstappen: ${leg.to}`).addTo(chainLayer);
      }
    }
  }

  async function getStatus() {
    try {
      const response = await fetch('/api/status');
      if (!response.ok) return { server: false, configured: false };
      return { server: true, ...(await response.json()) };
    } catch {
      return { server: false, configured: false };
    }
  }

  function initializeMap() {
    if (!window.L || map) return;
    const mapCard = document.querySelector('.map-card');
    mapCard.classList.add('map-active');
    map = L.map('regionalMap', { scrollWheelZoom: false }).setView([51.81, 4.67], 10);
    // Achtergrondkaart: PDOK BRT-Achtergrondkaart (Kadaster), open data zonder sleutel (CC BY 4.0).
    tileLayer = L.tileLayer('https://service.pdok.nl/brt/achtergrondkaart/wmts/v2_0/standaard/EPSG:3857/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: 'Kaart &copy; <a href="https://www.kadaster.nl">Kadaster</a> (PDOK) · Routes &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
    tileLayer.on('load', refreshMapSize);
    routeHalo = L.geoJSON(null, { style: { color: '#fff', weight: 12, opacity: 0.98, lineCap: 'round', lineJoin: 'round' } }).addTo(map);
    routeLayer = L.geoJSON(null, { style: { color: '#e64132', weight: 7, opacity: 1, lineCap: 'round', lineJoin: 'round' } }).addTo(map);
    alternativeHalo = L.geoJSON(null, { style: { color: '#fff', weight: 13, opacity: 0.96, lineCap: 'round', lineJoin: 'round', dashArray: '10 9' } }).addTo(map);
    alternativeLayer = L.geoJSON(null, { style: { color: '#087f78', weight: 6, opacity: 0.98, lineCap: 'round', lineJoin: 'round', dashArray: '10 9' } }).addTo(map);
    map.removeLayer(alternativeHalo);
    map.removeLayer(alternativeLayer);
    routeClosureLayer = L.layerGroup().addTo(map);
    chainLayer = L.layerGroup().addTo(map);
    trafficLayer = L.layerGroup().addTo(map);
    if (window.ResizeObserver) {
      mapResizeObserver = new ResizeObserver(refreshMapSize);
      mapResizeObserver.observe(document.getElementById('regionalMap'));
      mapResizeObserver.observe(mapCard);
    }
    window.addEventListener('resize', refreshMapSize, { passive: true });
    requestAnimationFrame(() => requestAnimationFrame(refreshMapSize));
    setTimeout(refreshMapSize, 250);
  }

  window.routeProviderReady = getStatus().then((status) => {
    if (status.server) initializeMap();
    return {
      ...status,
      // Opnieuw controleren als de server bij het laden van de pagina (even) niet bereikbaar was.
      async recheck() {
        const fresh = await getStatus();
        Object.assign(this, { server: fresh.server, configured: fresh.configured });
        if (fresh.server) initializeMap();
        return fresh.server && fresh.configured;
      },
      async suggestions(query) {
        const response = await fetch(`/api/geocode?q=${encodeURIComponent(query)}`);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Adres zoeken is niet gelukt.');
        return data.features || [];
      },
      async route(origin, destination, profile = 'driving-car', color, legendLabel) {
        const requestVersion = ++routeRequestVersion;
        routeClosureLayer?.clearLayers();
        clearChain();
        clearTraffic();
        alternativeHalo?.clearLayers();
        alternativeLayer?.clearLayers();
        if (map && alternativeHalo) map.removeLayer(alternativeHalo);
        if (map && alternativeLayer) map.removeLayer(alternativeLayer);
        document.querySelector('#detourLegend').hidden = true;
        const response = await fetch('/api/route', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ origin: origin.coordinates, destination: destination.coordinates, profile }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Route berekenen is niet gelukt.');
        if (!data.feature?.geometry || !data.feature?.summary) throw new Error('De routeprovider gaf geen route terug.');
        if (requestVersion !== routeRequestVersion) return { cancelled: true };
        routeLayer.clearLayers();
        routeHalo.clearLayers();
        const routeColor = color || (profile === 'cycling-regular' ? '#168268' : '#2869a8');
        // Eerst toevoegen, dan stylen: setStyle werkt alleen op lijnen die al in de laag staan.
        routeHalo.addData(data.feature);
        routeLayer.addData(data.feature);
        routeHalo.setStyle({ color: '#fff', weight: 12, opacity: 0.98, lineCap: 'round', lineJoin: 'round' });
        routeLayer.setStyle({ color: routeColor, weight: 7, opacity: 1, lineCap: 'round', lineJoin: 'round' });
        document.querySelector('#routeLegendItem').hidden = false;
        document.querySelector('#endpointLegendItem').hidden = true;
        document.querySelector('#mapRouteLegendLabel').textContent = legendLabel || (profile === 'cycling-regular' ? 'Fietsroute' : 'Autoroute');
        document.querySelector('.legend-route').style.backgroundColor = routeColor;
        if (originMarker) originMarker.remove();
        if (destinationMarker) destinationMarker.remove();
        originMarker = L.circleMarker([origin.coordinates[1], origin.coordinates[0]], { radius: 6, color: '#168268', fillColor: '#fff', fillOpacity: 1, weight: 3 }).addTo(map);
        destinationMarker = L.circleMarker([destination.coordinates[1], destination.coordinates[0]], { radius: 7, color: '#d8894c', fillColor: '#fff', fillOpacity: 1, weight: 3 }).addTo(map);
        const routeBounds = routeLayer.getBounds();
        requestAnimationFrame(() => {
          map.invalidateSize({ pan: false, debounceMoveend: true });
          if (routeBounds.isValid()) map.fitBounds(routeBounds, { padding: [34, 34] });
        });
        return {
          durationMinutes: Math.round(data.feature.summary.duration / 60),
          distanceKm: data.feature.summary.distance / 1000,
          feature: data.feature,
        };
      },
      // Alleen reistijd en afstand, zonder de kaart aan te passen (voor de reisoptie-kaarten).
      async routeSummary(origin, destination, profile = 'driving-car') {
        const response = await fetch('/api/route', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ origin: origin.coordinates, destination: destination.coordinates, profile }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Route berekenen is niet gelukt.');
        if (!data.feature?.summary) throw new Error('De routeprovider gaf geen route terug.');
        return { durationMinutes: Math.round(data.feature.summary.duration / 60), distanceKm: data.feature.summary.distance / 1000 };
      },
      // Ketenreis: na de autorit naar de P+R een looplijn naar het station en een indicatieve treinlijn naar de bestemming.
      showChain({ parking, station, destination, parkingName, stationName, transitLegs }) {
        if (!map || !chainLayer) return;
        clearChain();
        const latLng = (point) => [point[1], point[0]];
        L.polyline([latLng(parking), latLng(station)], { color: '#fff', weight: 9, opacity: 0.95, lineCap: 'round' }).addTo(chainLayer);
        L.polyline([latLng(parking), latLng(station)], { color: '#168268', weight: 5, opacity: 1, dashArray: '2 8', lineCap: 'round' }).addTo(chainLayer);
        const transitBounds = L.latLngBounds([]);
        if (transitLegs?.length) {
          // Echte OV-route uit de eigen planner.
          drawTransitLegs(transitLegs, transitBounds);
        } else {
          L.polyline([latLng(station), latLng(destination)], { color: '#fff', weight: 9, opacity: 0.9, lineCap: 'round' }).addTo(chainLayer);
          L.polyline([latLng(station), latLng(destination)], { color: '#6b7f92', weight: 5, opacity: 0.95, dashArray: '12 10', lineCap: 'round' })
            .bindTooltip('Treindeel: rechte lijn, de echte route is nu niet bekend', { sticky: true }).addTo(chainLayer);
        }
        const stopIcon = (text, className) => L.divIcon({ className: 'chain-map-icon', html: `<span class="${className}">${text}</span>`, iconSize: [26, 26], iconAnchor: [13, 13] });
        L.marker(latLng(parking), { icon: stopIcon('P', 'chain-map-park'), title: parkingName, keyboard: false }).bindTooltip(/^P[+]R/i.test(parkingName) ? parkingName : `P+R ${parkingName}`).addTo(chainLayer);
        L.marker(latLng(station), { icon: stopIcon('🚆', 'chain-map-station'), title: `Station ${stationName}`, keyboard: false }).bindTooltip(`Station ${stationName}`).addTo(chainLayer);
        document.querySelector(transitLegs?.length ? '#transitLegend' : '#chainLegend').hidden = false;
        const bounds = L.latLngBounds([latLng(parking), latLng(station), latLng(destination)]);
        if (transitBounds.isValid()) bounds.extend(transitBounds);
        const routeBounds = routeLayer.getBounds();
        if (routeBounds.isValid()) bounds.extend(routeBounds);
        if (originMarker) bounds.extend(originMarker.getLatLng());
        setTimeout(() => { if (bounds.isValid()) map.fitBounds(bounds, { padding: [40, 40] }); }, 300);
      },
      // OV-reis: legs = [{ mode, path: [[lat, lon], …], label, from }] uit /api/transit.
      showTransit(legs) {
        if (!map || !chainLayer) return;
        clearChain();
        const bounds = L.latLngBounds([]);
        drawTransitLegs(legs, bounds);
        document.querySelector('#transitLegend').hidden = false;
        if (originMarker) bounds.extend(originMarker.getLatLng());
        setTimeout(() => { if (bounds.isValid()) map.fitBounds(bounds, { padding: [40, 40] }); }, 300);
      },
      // Voorbeeldreis uit de dummydataset: rechte lijnen tussen de punten van elk deel (geen echte route).
      // Een autorit naar een P+R die al met route() is getekend, blijft staan.
      showSketch(legs) {
        if (!map || !chainLayer) return;
        clearChain();
        const bounds = L.latLngBounds([]);
        drawTransitLegs(legs, bounds);
        document.querySelector('#voorbeeldLegend').hidden = false;
        if (originMarker) bounds.extend(originMarker.getLatLng());
        const routeBounds = routeLayer.getBounds();
        if (routeBounds.isValid()) bounds.extend(routeBounds);
        setTimeout(() => { if (bounds.isValid()) map.fitBounds(bounds, { padding: [40, 40] }); }, 300);
      },
      // Drukte per stuk route: segments = [{ startKm, endKm, level: 'calm'|'busier'|'busy', label }].
      showTrafficSegments(feature, segments, hotspot) {
        if (!map || !trafficLayer) return;
        clearTraffic();
        const coordinates = feature?.geometry?.coordinates;
        if (!Array.isArray(coordinates) || coordinates.length < 2 || !segments?.length) return;
        const cumulative = [0];
        for (let index = 1; index < coordinates.length; index += 1) cumulative.push(cumulative[index - 1] + segmentKm(coordinates[index - 1], coordinates[index]));
        const colors = { calm: '#2e9e6b', busier: '#f08c2e', busy: '#d93a2f' };
        // Rustige stukken eerst, zodat drukke stukken bovenop liggen.
        const order = { calm: 0, busier: 1, busy: 2 };
        [...segments].sort((a, b) => order[a.level] - order[b.level]).forEach((segment) => {
          const line = sliceLine(coordinates, cumulative, segment.startKm, segment.endKm);
          if (line.length < 2) return;
          L.polyline(line, { color: colors[segment.level], weight: 7, opacity: 1, lineCap: 'round', lineJoin: 'round' })
            .bindTooltip(segment.label, { sticky: true }).addTo(trafficLayer);
        });
        if (hotspot) {
          const line = sliceLine(coordinates, cumulative, hotspot.startKm, hotspot.endKm);
          const middle = line[Math.floor(line.length / 2)];
          const icon = L.divIcon({ className: 'hotspot-map-icon', html: `<span class="${hotspot.level}">${hotspot.text}</span>`, iconSize: [150, 28], iconAnchor: [75, 58] });
          L.marker(middle, { icon, keyboard: false, interactive: false }).addTo(trafficLayer);
        }
        document.querySelector('#trafficLegend').hidden = false;
      },
      clearTrafficSegments() { clearTraffic(); },
      setRouteColor(color, legendLabel) {
        routeLayer?.setStyle({ color });
        const legendLine = document.querySelector('.legend-route');
        if (legendLine) legendLine.style.backgroundColor = color;
        if (legendLabel) document.querySelector('#mapRouteLegendLabel').textContent = legendLabel;
      },
      focusLocations(origin, destination) {
        routeRequestVersion += 1;
        clearChain();
        clearTraffic();
        routeLayer?.clearLayers();
        routeHalo?.clearLayers();
        routeClosureLayer?.clearLayers();
        alternativeHalo?.clearLayers();
        alternativeLayer?.clearLayers();
        if (map && alternativeHalo) map.removeLayer(alternativeHalo);
        if (map && alternativeLayer) map.removeLayer(alternativeLayer);
        document.querySelector('#closureLegend').hidden = true;
        document.querySelector('#detourLegend').hidden = true;
        document.querySelector('#routeLegendItem').hidden = true;
        document.querySelector('#endpointLegendItem').hidden = false;
        if (originMarker) originMarker.remove();
        if (destinationMarker) destinationMarker.remove();
        originMarker = L.circleMarker([origin.coordinates[1], origin.coordinates[0]], { radius: 6, color: '#168268', fillColor: '#fff', fillOpacity: 1, weight: 3 }).addTo(map);
        destinationMarker = L.circleMarker([destination.coordinates[1], destination.coordinates[0]], { radius: 7, color: '#d8894c', fillColor: '#fff', fillOpacity: 1, weight: 3 }).addTo(map);
        const bounds = L.latLngBounds(
          [origin.coordinates[1], origin.coordinates[0]],
          [destination.coordinates[1], destination.coordinates[0]],
        );
        requestAnimationFrame(() => {
          map.invalidateSize({ pan: false, debounceMoveend: true });
          if (bounds.isValid()) map.fitBounds(bounds, { padding: [34, 34] });
        });
      },
      async routeAlternative(origin, destination, closures) {
        const avoidPoints = (closures || []).map((item) => item.nearest?.point).filter((point) => Array.isArray(point) && point.length === 2);
        const response = await fetch('/api/route', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ origin: origin.coordinates, destination: destination.coordinates, avoidPoints }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Er kon geen alternatieve autoroute worden berekend.');
        if (!data.feature?.geometry || !data.feature?.summary) throw new Error('De routeprovider gaf geen omleidingsroute terug.');
        return {
          durationMinutes: Math.round(data.feature.summary.duration / 60),
          distanceKm: data.feature.summary.distance / 1000,
          feature: data.feature,
        };
      },
      showRouteClosures(items) {
        routeClosureLayer?.clearLayers();
        const legend = document.querySelector('#closureLegend');
        if (legend) legend.hidden = !(items || []).length;
        const groups = [];
        for (const item of [...(items || [])].sort((a, b) => a.nearest.alongKm - b.nearest.alongKm)) {
          if (!item.point || !Number.isFinite(item.point.lat) || !Number.isFinite(item.point.lon)) continue;
          let group = groups[groups.length - 1];
          if (!group || Math.abs(group.lastAlong - item.nearest.alongKm) > 0.45) {
            group = { items: [], lastAlong: item.nearest.alongKm, lat: 0, lon: 0 };
            groups.push(group);
          }
          group.items.push(item);
          group.lastAlong = item.nearest.alongKm;
          group.lat += item.point.lat;
          group.lon += item.point.lon;
        }
        for (const group of groups) {
          const item = group.items[0];
          const count = group.items.length;
          const markerPoint = [group.lat / count, group.lon / count];
          const full = group.items.some((closure) => closure.full);
          const untilLabel = (closure) => {
            const end = new Date(closure.end);
            return Number.isNaN(end.getTime()) ? '' : `t/m ${new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short' }).format(end)}`;
          };
          const mapLabel = count > 1 ? `${count} afsluitingen` : `Dicht ${untilLabel(item)}`.trim();
          const markerHtml = `<span class="closure-map-marker ${full ? 'full' : 'partial'}"><b>!</b><span>${mapLabel}</span></span>`;
          const marker = L.marker(markerPoint, {
            icon: L.divIcon({ className: 'closure-map-icon', html: markerHtml, iconSize: [150, 32], iconAnchor: [75, 16] }),
            keyboard: true,
            title: count > 1 ? `${count} afsluitingen bij ${item.place}` : `${item.road || 'Afsluiting'} · dicht ${untilLabel(item)}`,
          }).addTo(routeClosureLayer);
          const popup = document.createElement('div');
          const heading = document.createElement('strong');
          heading.textContent = count > 1 ? `${count} afsluitingen bij ${item.place || 'je route'}` : (item.road ? `${item.road}, ${item.place}` : `Afsluiting bij ${item.place || 'je route'}`);
          popup.append(heading);
          for (const closure of group.items) {
            const detail = document.createElement('div');
            detail.className = 'closure-map-popup-detail';
            detail.textContent = `${count > 1 && closure.road ? `${closure.road}: ` : ''}${closure.full ? 'volledig' : 'gedeeltelijk'} dicht ${untilLabel(closure)}${closure.passTimeLabel ? ` · je komt hier rond ${closure.passTimeLabel}` : ''}`;
            popup.append(detail);
          }
          marker.bindPopup(popup);
        }
      },
      clearRouteClosures() {
        routeClosureLayer?.clearLayers();
        const legend = document.querySelector('#closureLegend');
        if (legend) legend.hidden = true;
      },
      showAlternativeRoute(feature) {
        alternativeHalo?.clearLayers();
        alternativeLayer?.clearLayers();
        alternativeHalo?.addData(feature);
        alternativeLayer?.addData(feature);
        map?.addLayer(alternativeHalo);
        map?.addLayer(alternativeLayer);
        const legend = document.querySelector('#detourLegend');
        if (legend) legend.hidden = false;
        const bounds = L.featureGroup([routeLayer, alternativeLayer]).getBounds();
        if (bounds.isValid()) map.fitBounds(bounds, { padding: [42, 42] });
      },
      setAlternativeVisible(visible) {
        if (!map || !alternativeLayer) return;
        const shouldShow = Boolean(visible);
        if (shouldShow) {
          map.addLayer(alternativeHalo);
          map.addLayer(alternativeLayer);
        } else {
          map.removeLayer(alternativeHalo);
          map.removeLayer(alternativeLayer);
        }
        const legend = document.querySelector('#detourLegend');
        if (legend) legend.hidden = !shouldShow;
      },
      clearAlternativeRoute() {
        alternativeHalo?.clearLayers();
        alternativeLayer?.clearLayers();
        if (map && alternativeHalo) map.removeLayer(alternativeHalo);
        if (map && alternativeLayer) map.removeLayer(alternativeLayer);
        const legend = document.querySelector('#detourLegend');
        if (legend) legend.hidden = true;
      },
      async forecast(feature, date, time) {
        const response = await fetch('/api/traffic-forecast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ feature, date, time }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'De historische verkeersverwachting kon niet worden berekend.');
        // Laat andere onderdelen (zoals de drukteforecast) weten welke meetpunten op de route liggen.
        document.dispatchEvent(new CustomEvent('route-forecast', { detail: data }));
        return data;
      },
      clearRoute() {
        routeRequestVersion += 1;
        clearChain();
        clearTraffic();
        routeLayer?.clearLayers();
        routeHalo?.clearLayers();
        routeClosureLayer?.clearLayers();
        alternativeHalo?.clearLayers();
        alternativeLayer?.clearLayers();
        if (map && alternativeHalo) map.removeLayer(alternativeHalo);
        if (map && alternativeLayer) map.removeLayer(alternativeLayer);
        const detourLegend = document.querySelector('#detourLegend');
        if (detourLegend) detourLegend.hidden = true;
        document.querySelector('#routeLegendItem').hidden = false;
        document.querySelector('#endpointLegendItem').hidden = true;
        document.querySelector('#mapRouteLegendLabel').textContent = 'Jouw route';
        document.querySelector('.legend-route').style.backgroundColor = '#2869a8';
        routeLayer?.setStyle({ color: '#2869a8' });
        originMarker?.remove();
        destinationMarker?.remove();
        originMarker = null;
        destinationMarker = null;
      },
      async resolveAddress(text) {
        const features = await this.suggestions(text);
        if (!features.length) throw new Error(`Geen adres gevonden voor “${text}”.`);
        return features[0];
      },
    };
  });
})();
