// De drie voorbeeldtrajecten van het tabblad Voorbeeldreizen. Elk opent de gewone reisplanner in voorbeeldmodus
// (index.html?…&voorbeeld=1): echte auto- en fietstijden, plus de opties uit de dummydata in geel.
// Kies trajecten waarvan begin en eind binnen 1,6 km van een punt uit data/dummy/reisplanner.json liggen.
window.REISWIJZER_VOORBEELDEN = [
  // Gekozen omdat de auto hier volgens de meetdata echt file heeft: op werkdagen 's ochtends +6 tot +9 min
  // richting Sliedrecht, op vrijdag niet. 07:40 past bij de voorbeeldtrein van 07:42.
  {
    id: 'baanhoek',
    titel: 'Met trein en deelfiets langs de ochtendfile',
    van: 'Dordrecht Centraal', vc: '4.66920,51.80770',
    naar: 'Bedrijventerrein Baanhoek', nc: '4.79000,51.81500',
    tijd: '07:40',
    uitleg: "'s Ochtends staat de auto in de file richting Sliedrecht. Met de trein en een deelfiets ben je op de meeste werkdagen sneller; op vrijdag wint de auto. Bekijk ook de hele week.",
    soorten: ['Trein + deelfiets', 'Auto', 'Fiets'],
  },
  {
    id: 'waterbus',
    titel: 'Over het water naar Alblasserdam',
    van: 'Dordrecht Stadswerven', vc: '4.66500,51.81300',
    naar: 'Alblasserdam Cortgene', nc: '4.66000,51.86500',
    tijd: '08:00',
    uitleg: 'De waterbus vaart zonder file over de rivier. Hij staat op de plek van "Veerpont", met vaartijd, vertrektijd en hoe vaak hij gaat. Op dit traject is de auto sneller.',
    soorten: ['Waterbus', 'Auto', 'Fiets'],
  },
  // Terugreis langs de middagfile op de A15 (meetdata: Develpark → Hardinxveld +8 tot +10 min op werkdagen).
  // Het traject PD-3T is door Claude Code toegevoegd aan de dummydata (omgekeerde PD-3). 16:35 past bij de trein van 16:46.
  {
    id: 'pr-terugreis',
    titel: 'Na het werk met deelfiets en trein naar de P+R',
    van: 'Bedrijvenlocatie Develpark', vc: '4.64800,51.81900',
    naar: 'Hardinxveld-Giessendam', nc: '4.86000,51.83500',
    tijd: '16:35',
    uitleg: 'Je fietst van Develpark naar station Zwijndrecht, neemt de trein naar Hardinxveld en rijdt vanaf de P+R het laatste stukje naar huis. De auto staat dan in de middagfile op de A15; de trein niet. Daardoor ben je op werkdagen sneller dan met de auto. Dit traject is door Claude Code aan de dummydata toegevoegd.',
    soorten: ['Deelfiets + trein + P+R', 'Auto', 'Fiets'],
  },
];

// week: true opent het weekscherm "Je week" in plaats van de reisopties van vandaag.
window.reiswijzerVoorbeeldLink = (scenario, { week = false } = {}) => {
  const params = new URLSearchParams({ van: scenario.van, naar: scenario.naar, vc: scenario.vc, nc: scenario.nc, tijd: scenario.tijd, voorbeeld: '1', traject: scenario.id });
  if (week) params.set('weergave', 'week');
  return `index.html?${params}`;
};
