#!/usr/bin/env python3
"""Build shared/appreciation.json: per-ZIP home value growth for Fayette and Madison Counties, KY.

Free sources only, downloaded once and baked into a small JSON so the extension and the report need no network:
  - Zillow ZHVI (ZIP, all homes, smoothed, seasonally adjusted):  5-yr and 10-yr CAGR
  - Zillow ZHVF (ZIP, 1-year Home Value Forecast, percent)
  - Census PEP county population (2020 -> 2024) and Census SAIPE county median household income (2018 -> 2023)
Usage: python3 shared/build-appreciation.py [cache_dir]   (cache_dir defaults to /tmp/re-appreciation)
"""
import csv, json, sys, urllib.request
from datetime import date
from pathlib import Path

CACHE = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/re-appreciation")
CACHE.mkdir(parents=True, exist_ok=True)
SRC = {
    "zhvi.csv": "https://files.zillowstatic.com/research/public_csvs/zhvi/Zip_zhvi_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv",
    "zhvf.csv": "https://files.zillowstatic.com/research/public_csvs/zhvf_growth/Zip_zhvf_growth_uc_sfrcondo_tier_0.33_0.67_month.csv",
    "pep.csv": "https://www2.census.gov/programs-surveys/popest/datasets/2020-2024/counties/totals/co-est2024-alldata.csv",
    "saipe2023.txt": "https://www2.census.gov/programs-surveys/saipe/datasets/2023/2023-state-and-county/est23-ky.txt",
    "saipe2018.txt": "https://www2.census.gov/programs-surveys/saipe/datasets/2018/2018-state-and-county/est18-ky.txt",
}
for name, url in SRC.items():
    if not (CACHE / name).exists():
        urllib.request.urlretrieve(url, CACHE / name)

COUNTIES = {"Fayette County": "21067", "Madison County": "21151"}


def cagr(new, old, years):
    return (new / old) ** (1 / years) - 1 if new and old and old > 0 else None


zips = {}
with open(CACHE / "zhvi.csv", newline="") as f:
    r = csv.reader(f)
    h = next(r)
    dates = h[9:]
    for row in r:
        if row[5] != "KY" or row[8] not in COUNTIES:
            continue
        vals = [float(v) if v else None for v in row[9:]]
        last = len(vals) - 1
        now = vals[last]
        v5 = vals[last - 60] if last >= 60 else None
        v10 = vals[last - 120] if last >= 120 else None
        zips[row[2]] = {
            "city": row[6],
            "county": COUNTIES[row[8]],
            "zhvi": round(now) if now else None,
            "c5": round(cagr(now, v5, 5), 4) if cagr(now, v5, 5) is not None else None,
            "c10": round(cagr(now, v10, 10), 4) if cagr(now, v10, 10) is not None else None,
        }
asof = dates[-1]

with open(CACHE / "zhvf.csv", newline="") as f:
    r = csv.reader(f)
    h = next(r)
    for row in r:
        if row[2] in zips and row[5] == "KY" and row[-1] != "":
            zips[row[2]]["f1"] = round(float(row[-1]) / 100, 4)  # 1-year forecast, as a fraction
    forecast_to = h[-1]

pop = {}
with open(CACHE / "pep.csv", newline="", encoding="latin-1") as f:
    for row in csv.DictReader(f):
        if row["STNAME"] == "Kentucky" and row["CTYNAME"] in COUNTIES:
            pop[COUNTIES[row["CTYNAME"]]] = (float(row["POPESTIMATE2020"]), float(row["POPESTIMATE2024"]))


# SAIPE fixed-width: after the poverty columns, "median household income" is the 3-number group ending before the county name.
def saipe_median(path):
    out = {}
    for line in open(path):
        if line[:2] == "21" and "County" in line:
            fips = "21" + line[3:6].strip().zfill(3)
            tokens = line.split()
            # tokens: state county <19 numeric columns...> name... ; median income is the 19th numeric (index 2+18)
            out[fips] = float(tokens[2 + 18])
    return out


inc_new, inc_old = saipe_median(CACHE / "saipe2023.txt"), saipe_median(CACHE / "saipe2018.txt")
counties = {}
for name, fips in COUNTIES.items():
    p0, p1 = pop[fips]
    counties[fips] = {
        "name": name.replace(" County", ""),
        "popCagr": round(cagr(p1, p0, 4), 4),
        "pop": int(p1),
        "incomeCagr": round(cagr(inc_new[fips], inc_old[fips], 5), 4),
        "income": int(inc_new[fips]),
    }

out = {
    "generated": date.today().isoformat(),
    "asOf": asof,
    "forecastTo": forecast_to,
    "longRun": 0.035,
    "sources": [
        "Zillow Home Value Index (ZHVI), ZIP level, all homes (SFR+condo), smoothed seasonally adjusted: 5-yr and 10-yr CAGR to " + asof,
        "Zillow Home Value Forecast (ZHVF), ZIP level, 1-year growth to " + forecast_to,
        "Census Population Estimates Program, county population 2020-2024 (CAGR)",
        "Census SAIPE, county median household income 2018-2023 (CAGR; SAIPE is built from the ACS)",
    ],
    "counties": counties,
    "zips": dict(sorted(zips.items())),
}
dest = Path(__file__).with_name("appreciation.json")
dest.write_text(json.dumps(out, indent=1) + "\n")
print("wrote", dest, len(zips), "ZIPs;", dest.stat().st_size, "bytes")
