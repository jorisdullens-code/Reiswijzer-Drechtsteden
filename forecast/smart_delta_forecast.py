#!/usr/bin/env python3
"""
Smart Delta Drechtsteden - drukteforecast per meetlocatie, per dag van de week, per uur.

Gebruikt ALLEEN de verkeersintensiteit (voertuigen per uur) uit de kolommen:
    id_meetlocatie, gem_intensiteit, start_meetperiode, eind_meetperiode
De kolommen rijstrook_rijbaan en voertuigcategorie worden uitsluitend gebruikt als
filter (alleen de totaalrij 'anyVehicle', zodat voertuigen niet dubbel geteld worden).

Gebruik (command line):
    python smart_delta_forecast.py build  Intensiteit_2022.xlsx [Intensiteit_2023.xlsx ...]
    python smart_delta_forecast.py update NieuweData.xlsx          # nieuwe data toevoegen + forecast herberekenen
    python smart_delta_forecast.py validate                        # nauwkeurigheid testen op laatste 8 weken
    python smart_delta_forecast.py show <id_meetlocatie>           # forecast van 1 locatie tonen

Gebruik (vanuit Python / de web app):
    from smart_delta_forecast import ForecastStore
    store = ForecastStore("smart_delta_data")
    store.ingest("Intensiteit_2022.xlsx")      # of .csv, zelfde kolommen
    fc = store.compute_forecast()              # DataFrame, wordt ook opgeslagen als forecast.csv/json
    store.get("RWS01_MONIBAS_0151hrl0652ra", dag=0, uur=8)   # maandag 08:00
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

# --------------------------------------------------------------------------- #
# Instellingen
# --------------------------------------------------------------------------- #
KOLOM_ID = "id_meetlocatie"
KOLOM_START = "start_meetperiode"
KOLOM_EIND = "eind_meetperiode"
KOLOM_INT = "gem_intensiteit"
# Alleen als filter gebruikt, nooit als input voor de forecast:
KOLOM_BAAN = "rijstrook_rijbaan"
KOLOM_CAT = "voertuigcategorie"
TOTAAL_CATEGORIE = "anyVehicle"

VEREIST = [KOLOM_ID, KOLOM_START, KOLOM_EIND, KOLOM_INT]
FILTER_KOLOMMEN = [KOLOM_BAAN, KOLOM_CAT]

HALF_LIFE_WEKEN = 52          # recente weken tellen zwaarder mee (halfwaardetijd in weken)
TREND = True                  # groeicorrectie aan (zie jaargroei_per_locatie)
MAX_GROEI = (-0.10, 0.15)     # begrenzing jaargroei per locatie (-10% .. +15% per jaar)
MIN_PAREN_GROEI = 2000        # minimaal aantal vergeleken uren voor een betrouwbare groeischatting
MIN_KWARTIEREN_PER_UUR = 2    # een uur telt mee als minstens 2 van 4 kwartieren geldig zijn
DAGEN = ["maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag"]


# --------------------------------------------------------------------------- #
# Inlezen
# --------------------------------------------------------------------------- #
def _lees_xlsx_bladen(pad: Path):
    """Geeft per databladtab een DataFrame terug. Tabbladen zonder de vereiste kolommen
    (mapping, datakwaliteit, toelichting) worden overgeslagen."""
    xls = pd.ExcelFile(pad, engine="openpyxl")
    for naam in xls.sheet_names:
        kop = xls.parse(naam, nrows=0)
        if not all(k in kop.columns for k in VEREIST):
            continue
        kolommen = VEREIST + [k for k in FILTER_KOLOMMEN if k in kop.columns]
        print(f"  tabblad {naam} lezen ...", flush=True)
        yield naam, xls.parse(naam, usecols=kolommen)


def _lees_bestand(pad: str | Path):
    pad = Path(pad)
    if pad.suffix.lower() in (".xlsx", ".xlsm"):
        yield from _lees_xlsx_bladen(pad)
    elif pad.suffix.lower() in (".csv", ".gz"):
        df = pd.read_csv(pad)
        yield pad.name, df[[c for c in VEREIST + FILTER_KOLOMMEN if c in df.columns]]
    else:
        raise ValueError(f"Onbekend bestandstype: {pad.suffix}")


def lees_mapping(pad: str | Path) -> pd.DataFrame | None:
    """Optioneel: tabblad 'Tabblad_mapping' (id -> leesbare naam). Alleen een label,
    doet niet mee in de forecast."""
    pad = Path(pad)
    if pad.suffix.lower() not in (".xlsx", ".xlsm"):
        return None
    xls = pd.ExcelFile(pad, engine="openpyxl")
    if "Tabblad_mapping" not in xls.sheet_names:
        return None
    m = xls.parse("Tabblad_mapping")
    if not {"locatie", "Locatie benaming"} <= set(m.columns):
        return None
    return m.rename(columns={"locatie": KOLOM_ID, "Locatie benaming": "locatie_naam"})[
        [KOLOM_ID, "locatie_naam"]
    ].drop_duplicates()


# --------------------------------------------------------------------------- #
# Opschonen en aggregeren naar uur
# --------------------------------------------------------------------------- #
def naar_uurwaarden(df: pd.DataFrame, banen_per_locatie: dict[str, int]) -> tuple[pd.DataFrame, dict[str, int]]:
    """
    Zet kwartierdata om naar uurwaarden per locatie.

    gem_intensiteit is een tempo in voertuigen per uur voor 1 rijstrook in 1 kwartier.
      1. alleen totaalrij 'anyVehicle' (voorkomt dubbeltelling op locaties met lengteklassen)
      2. -1 = ontbrekende meting -> leeg (niet 0)
      3. alleen echte kwartieren (eind - start = 15 min); dit filtert ook de afwijkende
         rijen rond de zomer-/wintertijdwissel
      4. rijstroken optellen -> totaal tempo voor de locatie; een kwartier is alleen geldig
         als alle rijstroken een geldige meting hebben (anders zou het totaal te laag zijn)
      5. gemiddelde van de kwartieren in dat uur = voertuigen per uur
    """
    df = df.copy()
    if KOLOM_CAT in df.columns:
        df = df[df[KOLOM_CAT] == TOTAAL_CATEGORIE]
    df[KOLOM_START] = pd.to_datetime(df[KOLOM_START])
    df[KOLOM_EIND] = pd.to_datetime(df[KOLOM_EIND])
    df = df[(df[KOLOM_EIND] - df[KOLOM_START]) == pd.Timedelta(minutes=15)]
    df[KOLOM_INT] = pd.to_numeric(df[KOLOM_INT], errors="coerce")
    df.loc[df[KOLOM_INT] < 0, KOLOM_INT] = np.nan

    # aantal rijstroken per locatie: uit eerdere data of uit deze batch
    if KOLOM_BAAN in df.columns:
        in_batch = df.groupby(KOLOM_ID)[KOLOM_BAAN].nunique().to_dict()
    else:
        in_batch = df.groupby([KOLOM_ID, KOLOM_START]).size().groupby(level=0).max().to_dict()
    banen = dict(banen_per_locatie)
    for loc, n in in_batch.items():
        banen[loc] = max(banen.get(loc, 0), int(n))

    kw = df.groupby([KOLOM_ID, KOLOM_START]).agg(totaal=(KOLOM_INT, "sum"), geldig=(KOLOM_INT, "count")).reset_index()
    verwacht = kw[KOLOM_ID].map(banen)
    kw.loc[kw["geldig"] != verwacht, "totaal"] = np.nan
    kw["uur_start"] = kw[KOLOM_START].dt.floor("h")

    uur = (
        kw.groupby([KOLOM_ID, "uur_start"])["totaal"]
        .agg(intensiteit_uur="mean", kwartieren="count")
        .reset_index()
    )
    uur = uur[uur["kwartieren"] >= MIN_KWARTIEREN_PER_UUR].copy()
    uur["intensiteit_uur"] = uur["intensiteit_uur"].round(1)
    return uur[[KOLOM_ID, "uur_start", "intensiteit_uur", "kwartieren"]], banen


# --------------------------------------------------------------------------- #
# Forecast
# --------------------------------------------------------------------------- #
def jaargroei_per_locatie(hist: pd.DataFrame) -> pd.Series:
    """
    Jaargroei van het verkeer: de laatste 52 weken versus exact dezelfde uren 364 dagen eerder.
    Alleen uren die in beide perioden een meting hebben tellen mee, zodat gaten in de data de
    groei niet vertekenen. Per locatie is die schatting rommelig (wegwerkzaamheden, uitval),
    dus alle locaties krijgen de mediaan over de locaties: een getest, stabieler resultaat dan
    een eigen groeicijfer per locatie. Te weinig data -> 0% (geen correctie).
    """
    eind = hist["uur_start"].max()
    recent = hist[hist["uur_start"] > eind - pd.Timedelta(weeks=52)]
    vorig = hist[["id_meetlocatie", "uur_start", "intensiteit_uur"]].copy()
    vorig["uur_start"] = vorig["uur_start"] + pd.Timedelta(days=364)
    m = recent.merge(vorig, on=["id_meetlocatie", "uur_start"], suffixes=("_nu", "_vorig"))
    g = {}
    for loc, d in m.groupby("id_meetlocatie"):
        if len(d) >= MIN_PAREN_GROEI and d["intensiteit_uur_vorig"].sum() > 0:
            g[loc] = d["intensiteit_uur_nu"].sum() / d["intensiteit_uur_vorig"].sum() - 1
    mediaan = float(np.clip(np.median(list(g.values())), *MAX_GROEI)) if g else 0.0
    return pd.Series(mediaan, index=hist["id_meetlocatie"].unique(), name="jaargroei")


def bereken_forecast(hist: pd.DataFrame, half_life_weken: float = HALF_LIFE_WEKEN, robuust: bool = True,
                     trend: bool = TREND) -> pd.DataFrame:
    """
    Typische drukte per locatie x dag van de week x uur.

    - Recente weken wegen zwaarder (exponentieel, halfwaardetijd = half_life_weken)
    - Uitschieters (feestdagen, incidenten, meetstoringen) worden per cel weggefilterd
      met een robuuste afstand tot de mediaan
    - Naast de voorspelling worden p10/p90 gegeven (bandbreedte van een gewone dag)
    - Trendcorrectie: de gewogen gemiddelden liggen gemiddeld 1 tot 2 jaar in het verleden. Daarom
      worden ze opgehoogd met de jaargroei van de locatie over die gemiddelde leeftijd
    """
    h = hist.copy()
    h["dag"] = h["uur_start"].dt.dayofweek
    h["uur"] = h["uur_start"].dt.hour
    ref = h["uur_start"].max()
    weken_geleden = (ref - h["uur_start"]).dt.total_seconds() / (7 * 86400)
    h["gewicht"] = 0.5 ** (weken_geleden / half_life_weken) if np.isfinite(half_life_weken) else 1.0

    sleutel = [KOLOM_ID, "dag", "uur"]
    if robuust:
        med = h.groupby(sleutel)["intensiteit_uur"].transform("median")
        afw = (h["intensiteit_uur"] - med).abs()
        mad = afw.groupby([h[k] for k in sleutel]).transform("median")
        grens = np.maximum.reduce([4 * 1.4826 * mad, 0.25 * med, np.full(len(h), 10.0)])
        h = h[afw <= grens]

    h["gx"] = h["gewicht"] * h["intensiteit_uur"]
    h["gl"] = h["gewicht"] * weken_geleden.loc[h.index]
    g = h.groupby(sleutel)
    uit = pd.DataFrame(
        {
            "voorspelling_voertuigen_per_uur": g["gx"].sum() / g["gewicht"].sum(),
            "laag_p10": g["intensiteit_uur"].quantile(0.10),
            "hoog_p90": g["intensiteit_uur"].quantile(0.90),
            "aantal_waarnemingen": g.size(),
        }
    ).reset_index()
    groei = jaargroei_per_locatie(hist) if trend else pd.Series(0.0, index=uit[KOLOM_ID].unique())
    uit["jaargroei_pct"] = (100 * uit[KOLOM_ID].map(groei).fillna(0.0)).round(1)
    if trend:
        leeftijd = g["gl"].sum() / g["gewicht"].sum()           # gemiddelde leeftijd van de data in weken
        factor = (1 + uit[KOLOM_ID].map(groei).fillna(0.0).to_numpy()) ** (leeftijd.to_numpy() / 52.0)
        for k in ["voorspelling_voertuigen_per_uur", "laag_p10", "hoog_p90"]:
            uit[k] = uit[k] * factor
    for k in ["voorspelling_voertuigen_per_uur", "laag_p10", "hoog_p90"]:
        uit[k] = uit[k].round(0).astype(int)
    top = uit.groupby(KOLOM_ID)["voorspelling_voertuigen_per_uur"].transform("max").replace(0, np.nan)
    uit["drukte_index"] = (100 * uit["voorspelling_voertuigen_per_uur"] / top).fillna(0).round(0).astype(int)
    uit.insert(2, "dag_naam", uit["dag"].map(dict(enumerate(DAGEN))))
    return uit.sort_values(sleutel).reset_index(drop=True)


# --------------------------------------------------------------------------- #
# Opslag: geschiedenis + herberekenen
# --------------------------------------------------------------------------- #
class ForecastStore:
    """Bewaart de uurgeschiedenis en rekent de forecast opnieuw uit zodra er data bijkomt."""

    def __init__(self, map_: str | Path = "smart_delta_data", half_life_weken: float = HALF_LIFE_WEKEN):
        self.dir = Path(map_)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.half_life = half_life_weken
        self.p_hist = self.dir / "history_hourly.csv.gz"
        self.p_banen = self.dir / "lanes.json"
        self.p_namen = self.dir / "locations.csv"
        # forecastbestanden krijgen de periode van de data in de naam, bv. forecast_2022-2026.csv
        self.p_fc_csv = self._laatste_forecast("csv")
        self.p_fc_json = self._laatste_forecast("json")

    def _laatste_forecast(self, ext: str) -> Path:
        kandidaten = sorted(self.dir.glob(f"forecast_*.{ext}"), key=lambda p: p.stat().st_mtime)
        return kandidaten[-1] if kandidaten else self.dir / f"forecast.{ext}"

    # -- geschiedenis -------------------------------------------------------
    def history(self) -> pd.DataFrame:
        if not self.p_hist.exists():
            return pd.DataFrame(columns=[KOLOM_ID, "uur_start", "intensiteit_uur", "kwartieren"])
        return pd.read_csv(self.p_hist, parse_dates=["uur_start"])

    def _banen(self) -> dict[str, int]:
        return json.loads(self.p_banen.read_text()) if self.p_banen.exists() else {}

    def ingest(self, bestand: str | Path, herbereken: bool = False) -> dict:
        """Voeg een bestand (xlsx met meerdere tabbladen, of csv) toe aan de geschiedenis.
        Overlap met bestaande uren wordt overschreven door de nieuwe waarden."""
        print(f"Inlezen: {bestand}", flush=True)
        hist = self.history()
        banen = self._banen()
        nieuw_delen = []
        for _, df in _lees_bestand(bestand):
            uur, banen = naar_uurwaarden(df, banen)
            nieuw_delen.append(uur)
            del df
        if not nieuw_delen:
            raise ValueError("Geen tabbladen met de vereiste kolommen gevonden: " + ", ".join(VEREIST))
        nieuw = pd.concat(nieuw_delen, ignore_index=True)
        voor = len(hist)
        samen = pd.concat([hist, nieuw], ignore_index=True)
        samen = samen.drop_duplicates([KOLOM_ID, "uur_start"], keep="last").sort_values([KOLOM_ID, "uur_start"])
        samen.to_csv(self.p_hist, index=False, compression="gzip")
        self.p_banen.write_text(json.dumps(banen, indent=1))
        namen = lees_mapping(bestand)
        if namen is not None:
            namen.to_csv(self.p_namen, index=False)
        info = {
            "uurwaarden_nieuw_bestand": len(nieuw),
            "uurwaarden_totaal": len(samen),
            "toegevoegd": len(samen) - voor,
            "locaties": samen[KOLOM_ID].nunique(),
            "periode": [str(samen["uur_start"].min()), str(samen["uur_start"].max())],
        }
        print(info, flush=True)
        if herbereken:
            self.compute_forecast()
        return info

    # -- forecast -----------------------------------------------------------
    def compute_forecast(self) -> pd.DataFrame:
        hist = self.history()
        if hist.empty:
            raise ValueError("Nog geen data. Gebruik eerst ingest().")
        fc = bereken_forecast(hist, self.half_life)
        if self.p_namen.exists():
            fc = fc.merge(pd.read_csv(self.p_namen), on=KOLOM_ID, how="left")
        jaar0, jaar1 = hist["uur_start"].min().year, hist["uur_start"].max().year
        naam = f"forecast_{jaar0}-{jaar1}"
        for oud in self.dir.glob("forecast*.csv"):
            oud.unlink()
        for oud in self.dir.glob("forecast*.json"):
            oud.unlink()
        self.p_fc_csv, self.p_fc_json = self.dir / f"{naam}.csv", self.dir / f"{naam}.json"
        fc.to_csv(self.p_fc_csv, index=False)
        meta = {
            "gegenereerd_op": datetime.now().isoformat(timespec="seconds"),
            "data_van": str(hist["uur_start"].min()),
            "data_tot": str(hist["uur_start"].max()),
            "aantal_locaties": int(hist[KOLOM_ID].nunique()),
            "aantal_uurwaarden": int(len(hist)),
            "half_life_weken": self.half_life,
            "trendcorrectie": f"mediane jaargroei over alle locaties: {fc['jaargroei_pct'].iloc[0]}% per jaar",
            "eenheid": "voertuigen per uur (alle rijstroken samen)",
            "dag": "0 = maandag ... 6 = zondag",
        }
        self.p_fc_json.write_text(
            json.dumps({"meta": meta, "forecast": json.loads(fc.to_json(orient="records"))}, ensure_ascii=False)
        )
        return fc

    def get(self, locatie: str, dag: int, uur: int) -> dict:
        fc = pd.read_csv(self.p_fc_csv)
        rij = fc[(fc[KOLOM_ID] == locatie) & (fc["dag"] == dag) & (fc["uur"] == uur)]
        if rij.empty:
            raise KeyError(f"Geen forecast voor {locatie}, dag {dag}, uur {uur}")
        return rij.iloc[0].to_dict()

    # -- validatie ----------------------------------------------------------
    def validate(self, weken: int = 8, half_lives=(13, 26, 52, float("inf")), trend_opties=(True, False)) -> pd.DataFrame:
        """Houd de laatste `weken` weken achter, voorspel ze, en vergelijk met de echte waarden.
        WAPE = totale absolute fout / totale werkelijke intensiteit (lager = beter)."""
        hist = self.history()
        grens = hist["uur_start"].max() - pd.Timedelta(weeks=weken)
        train, test = hist[hist["uur_start"] <= grens], hist[hist["uur_start"] > grens].copy()
        test["dag"], test["uur"] = test["uur_start"].dt.dayofweek, test["uur_start"].dt.hour
        rijen = []
        for hl in half_lives:
            for robuust, trend in [(r, t) for r in (True, False) for t in trend_opties]:
                fc = bereken_forecast(train, hl, robuust, trend)
                m = test.merge(fc[[KOLOM_ID, "dag", "uur", "voorspelling_voertuigen_per_uur"]], on=[KOLOM_ID, "dag", "uur"])
                fout = (m["voorspelling_voertuigen_per_uur"] - m["intensiteit_uur"])
                rijen.append(
                    {
                        "half_life_weken": hl,
                        "uitschieters_filter": robuust,
                        "trend": trend,
                        "WAPE_%": round(100 * fout.abs().sum() / m["intensiteit_uur"].sum(), 2),
                        "gem_fout_veh_per_uur": round(fout.abs().mean(), 1),
                        "bias_%": round(100 * fout.sum() / m["intensiteit_uur"].sum(), 2),
                        "uren_getest": len(m),
                    }
                )
        return pd.DataFrame(rijen)


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #
def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data", default="smart_delta_data", help="map voor geschiedenis en forecast")
    p.add_argument("--half-life", type=float, default=HALF_LIFE_WEKEN)
    sub = p.add_subparsers(dest="cmd", required=True)
    for naam in ("build", "update"):
        s = sub.add_parser(naam)
        s.add_argument("bestanden", nargs="+")
    sub.add_parser("validate")
    s = sub.add_parser("show")
    s.add_argument("locatie")
    a = p.parse_args(argv)

    store = ForecastStore(a.data, a.half_life)
    if a.cmd in ("build", "update"):
        for f in a.bestanden:
            store.ingest(f)
        fc = store.compute_forecast()
        print(f"Forecast klaar: {fc[KOLOM_ID].nunique()} locaties -> {store.p_fc_csv}")
    elif a.cmd == "validate":
        print(store.validate().to_string(index=False))
    elif a.cmd == "show":
        fc = pd.read_csv(store.p_fc_csv)
        t = fc[fc[KOLOM_ID] == a.locatie].pivot(index="uur", columns="dag_naam", values="voorspelling_voertuigen_per_uur")
        print(t[DAGEN].to_string())


if __name__ == "__main__":
    sys.exit(main())
