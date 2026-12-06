#!/usr/bin/env python3
"""Merge cached Zillow listings into the Redfin/ACS dataset, write CSV and page-rows."""
import csv, json, re
from collections import defaultdict, Counter
from urllib.parse import quote
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent  # report/
SUF = {
    "street": "st", "st.": "st", "avenue": "ave", "ave.": "ave", "road": "rd", "rd.": "rd",
    "drive": "dr", "dr.": "dr", "lane": "ln", "ln.": "ln", "court": "ct", "ct.": "ct",
    "circle": "cir", "cir.": "cir", "boulevard": "blvd", "blvd.": "blvd", "place": "pl", "pl.": "pl",
    "terrace": "ter", "ter.": "ter", "trail": "trl", "trl.": "trl", "parkway": "pkwy", "pkwy.": "pkwy",
    "highway": "hwy", "hwy.": "hwy", "north": "n", "south": "s", "east": "e", "west": "w",
    "northeast": "ne", "northwest": "nw", "southeast": "se", "southwest": "sw",
}

def norm_street(s):
    if not s:
        return ""
    s = s.lower().replace("&", " and ").replace("#", " unit ")
    s = re.sub(r"\bapt\.?\b", "apt", s)
    s = re.sub(r"\bapartment\b", "apt", s)
    s = re.sub(r"[^a-z0-9/ ]+", " ", s)
    return " ".join(SUF.get(w, w) for w in s.split())

def unit_part(s):
    m = re.search(r"(?:#|apt\.?|apartment|unit)\s*([a-z0-9-]+)", (s or "").lower())
    return re.sub(r"[^a-z0-9]", "", m.group(1)) if m else ""

def street_no_unit(s):
    return re.sub(r"\b(?:unit|apt)\s+[a-z0-9-]+\s*$", "", norm_street(s)).strip()

def house_no(s):
    m = re.match(r"(\d+\s*(?:1/2)?)", norm_street(s))
    return m.group(1).replace(" ", "") if m else ""

def plan_key(s):
    s = re.sub(r"[^a-z0-9 ]+", " ", (s or "").lower())
    s = re.sub(r"\s+", " ", s).strip()
    return s if "plan" in s else ""

def units_ok(our_addr, z_street, z_addr):
    ou = unit_part(our_addr)
    zu = unit_part(z_street) or unit_part(z_addr or "")
    if ou and zu:
        return ou == zu or ou in zu or zu in ou
    if ou and not zu:
        return False
    return True

def uniq(cands):
    u = {}
    for c in cands:
        u[c["zpid"]] = c
    return list(u.values())

def load_zillow():
    cache = ROOT / "data" / "zillow-listings.json"
    if cache.exists():
        return json.loads(cache.read_text())
    by = {}
    for p in [
        "data/zillow-fayette.json", "data/zillow-fayette-pages.json",
        "data/zillow-madison.json", "data/zillow-madison-pages.json",
    ]:
        fp = ROOT / p
        if not fp.exists():
            continue
        for r in json.loads(fp.read_text())["rows"]:
            z = str(r.get("zpid") or "")
            if not z:
                continue
            if z not in by:
                by[z] = r
            else:
                cur = by[z]
                if cur.get("rentZestimate") is None and r.get("rentZestimate") is not None:
                    cur["rentZestimate"] = r["rentZestimate"]
                if not cur.get("detailUrl") and r.get("detailUrl"):
                    cur["detailUrl"] = r["detailUrl"]
    rows = list(by.values())
    cache.write_text(json.dumps(rows))
    return rows

def zillow_rb(address, city, zipc):
    slug = re.sub(r" +", "-", f"{address} {city} KY {zipc}".strip())
    return f"https://www.zillow.com/homes/{quote(slug, safe='-')}_rb/"

def detail_url(z):
    u = z.get("detailUrl") or ""
    if u.startswith("/"):
        u = "https://www.zillow.com" + u
    return u or None

def main():
    zall = load_zillow()
    by_zip_st, by_st, by_zip_num, by_plan = defaultdict(list), defaultdict(list), defaultdict(list), defaultdict(list)
    for r in zall:
        street = r.get("street") or (r.get("address") or "").split(",")[0]
        ns, nsu, z = norm_street(street), street_no_unit(street), str(r.get("zip") or "")
        by_zip_st[(z, ns)].append(r)
        by_zip_st[(z, nsu)].append(r)
        by_st[ns].append(r)
        by_st[nsu].append(r)
        hn = house_no(street)
        if hn:
            by_zip_num[(z, hn)].append(r)
        pk = plan_key(street) or plan_key(r.get("address"))
        if pk:
            by_plan[pk].append(r)

    def pick(cands, row, method):
        cands = [c for c in uniq(cands) if units_ok(row["address"], c.get("street") or "", c.get("address") or "")]
        if len(cands) == 1:
            return cands[0], method
        if not cands:
            return None, None
        if row.get("price"):
            cands = sorted(cands, key=lambda c: abs((c.get("price") or 10**12) - row["price"]))
            if cands[0].get("price") is not None and abs(cands[0]["price"] - row["price"]) <= 2500:
                return cands[0], method + "+price"
        return None, None

    ours = json.loads((ROOT / "data" / "latest.json").read_text())["rows"]
    matches = {}
    for r in ours:
        ns, nsu, z = norm_street(r["address"]), street_no_unit(r["address"]), str(r["zip"])
        hit, method = pick(by_zip_st.get((z, ns), []) or by_zip_st.get((z, nsu), []), r, "zip_street")
        if not hit:
            cands = by_st.get(ns, []) or by_st.get(nsu, [])
            same = [c for c in cands if c.get("county") == r.get("county")]
            hit, method = pick(same or cands, r, "street")
        if not hit:
            hn = house_no(r["address"])
            if hn:
                pool = by_zip_num.get((z, hn), [])
                a = set(nsu.split())
                good = []
                for c in pool:
                    b = set(street_no_unit(c.get("street") or "").split())
                    if a and b and (a <= b or b <= a or len(a & b) >= 2):
                        good.append(c)
                hit, method = pick(good, r, "housenum")
        if not hit:
            pk = plan_key(r["address"])
            if pk:
                cands = list(by_plan.get(pk, []))
                short = re.sub(r"\s+plan$", "", pk).strip()
                if not cands and short:
                    for k, vs in by_plan.items():
                        if short in k:
                            cands.extend(vs)
                hit, method = pick(cands, r, "plan")
                if not hit and r.get("price"):
                    cands = uniq(cands)
                    cands = sorted(cands, key=lambda c: abs((c.get("price") or 10**12) - r["price"]))
                    if cands and cands[0].get("price") is not None and abs(cands[0]["price"] - r["price"]) <= 100:
                        if units_ok(r["address"], cands[0].get("street") or "", cands[0].get("address") or ""):
                            hit, method = cands[0], "plan+price100"
        if hit:
            matches[str(r["id"])] = [hit, method]

    # One zpid -> one Redfin row, unless the two look like the same property
    owners = defaultdict(list)
    for rid, (z, m) in matches.items():
        owners[z["zpid"]].append(rid)
    for zpid, ids in owners.items():
        if len(ids) < 2:
            continue
        rows = [next(r for r in ours if str(r["id"]) == i) for i in ids]
        # same street number + compatible units + similar price => keep all
        hns = {house_no(r["address"]) for r in rows}
        units = {unit_part(r["address"]) for r in rows}
        prices = [r["price"] for r in rows if r.get("price")]
        same = len(hns) == 1 and (len(units) <= 1 or "" in units) and prices and (max(prices) - min(prices) <= 2500)
        if same:
            continue
        # keep the best unit-agreeing / closest price match
        def score(rid):
            r = next(x for x in rows if str(x["id"]) == rid)
            z = matches[rid][0]
            ok = 2 if units_ok(r["address"], z.get("street") or "", z.get("address") or "") and unit_part(r["address"]) else 0
            pd = abs((z.get("price") or 0) - (r.get("price") or 0))
            return (-ok, pd)
        ids_sorted = sorted(ids, key=score)
        for rid in ids_sorted[1:]:
            matches.pop(rid, None)

    final = []
    for r in ours:
        zhit, method = matches.get(str(r["id"]), (None, None))
        zrent = zhit.get("rentZestimate") if zhit else None
        redfin_rent = r["rent"] if r.get("rentSrc") == "Redfin estimate" else None
        census_rent = r["rent"] if r.get("rentSrc") and str(r["rentSrc"]).startswith("ACS") else None
        if zrent is not None:
            rent, src = zrent, "Zillow Rent Zestimate"
        elif redfin_rent is not None:
            rent, src = redfin_rent, "Redfin estimate"
        elif census_rent is not None:
            rent, src = census_rent, r["rentSrc"]
        else:
            rent, src = None, "none"
        ratio = (rent / r["price"] * 100) if rent and r.get("price") else None
        yld = (rent * 12 / r["price"] * 100) if rent and r.get("price") else None
        zurl = detail_url(zhit) if zhit else None
        if not zurl:
            zurl = zillow_rb(r["address"], r["city"], r["zip"])
        out = dict(r)
        out.update({
            "zillow_rent": zrent, "redfin_rent": redfin_rent, "census_rent": census_rent,
            "rent": rent, "rent_source": src, "rentSrc": src,
            "ratioPct": round(ratio, 3) if ratio is not None else None,
            "yieldPct": round(yld, 2) if yld is not None else None,
            "zillow_url": zurl, "redfin_url": r.get("url"),
            "zpid": zhit["zpid"] if zhit else None, "zillow_match": method,
        })
        final.append(out)
    final.sort(key=lambda x: -(x["ratioPct"] if x["ratioPct"] is not None else -1))

    with_rent = [r for r in final if r["rent"] is not None]
    np = sum(1 for r in with_rent if r["ratioPct"] >= 1)
    nn = sum(1 for r in with_rent if 0.8 <= r["ratioPct"] < 1)
    summary = {
        "date": "2026-12-06",
        "zillowFetched": {
            "Fayette": sum(1 for r in zall if r["county"] == "Fayette"),
            "Madison": sum(1 for r in zall if r["county"] == "Madison"),
            "withRent": sum(1 for r in zall if r.get("rentZestimate") is not None),
        },
        "matched": len(matches),
        "matchedWithZillowRent": sum(1 for z, _ in matches.values() if z.get("rentZestimate") is not None),
        "unmatched": len(ours) - len(matches),
        "bySrc": dict(Counter(r["rent_source"] for r in final)),
        "pass": np, "near": nn,
    }
    (ROOT / "data" / "latest-merged.json").write_text(json.dumps({"summary": summary, "rows": final}))

    cols = ["id", "county", "address", "city", "zip", "type", "beds", "baths", "sqft", "price",
            "rent", "rent_source", "zillow_rent", "redfin_rent", "census_rent",
            "ratioPct", "yieldPct", "dom", "status", "mls", "year", "lot", "hoa",
            "zillow_url", "redfin_url", "zpid"]
    def cell(v):
        if v is None:
            return ""
        s = str(v)
        return '"' + s.replace('"', '""') + '"' if re.search(r'["\,\n]', s) else s
    csv_path = ROOT / "data" / "listings.csv"
    with csv_path.open("w") as f:
        f.write(",".join(cols) + "\n")
        for r in final:
            f.write(",".join(cell(r.get(c)) for c in cols) + "\n")
    dated = ROOT / "data" / "rent-ratio-2026-12-06.csv"
    dated.write_bytes(csv_path.read_bytes())

    # page rows
    MIN = float((__import__("os").environ.get("MIN_RATIO")) or 0.65)
    page = [r for r in final if r.get("rent") and r.get("price") and (r["ratioPct"] or 0) >= MIN]
    cities = sorted({r["city"] for r in page})
    types = ["Single Family Residential", "Condo/Co-op", "Townhouse", "Multi-Family (2-4 Unit)",
             "Multi-Family (5+ Unit)", "Mobile/Manufactured Home", "Ranch", "Unknown"]
    srcs = ["Zillow Rent Zestimate", "Redfin estimate", "ACS ZIP by bedrooms", "ACS ZIP x2 units (assumed)"]
    zips = []
    out_rows = []
    for r in page:
        if r["zip"] not in zips:
            zips.append(r["zip"])
        path = None
        u = r["zillow_url"]
        if "zillow.com/" in u and "_rb/" not in u:
            path = u.split("zillow.com/", 1)[1]
        a = [int(r["id"]) if str(r["id"]).isdigit() else r["id"], r["address"], cities.index(r["city"]),
             0 if r["county"] == "Fayette" else 1, max(0, types.index(r["type"]) if r["type"] in types else types.index("Unknown")),
             r["beds"], r["baths"], r["sqft"], r["price"], r["rent"], srcs.index(r["rent_source"]), r["dom"]]
        if path:
            a.append(path)
        out_rows.append(a)
    zip_idx = "".join("abcdefghijklmnopqrstuvwxyz"[zips.index(r["zip"])] for r in page)
    (ROOT / "data" / "page-rows.txt").write_text(json.dumps(out_rows))
    (ROOT / "data" / "page-meta.json").write_text(json.dumps({"cities": cities, "types": types, "srcs": srcs, "zips": zips, "zip_idx": zip_idx, "n": len(out_rows), "min": MIN}))
    print(json.dumps({
        "summary": summary,
        "page": {"n": len(out_rows), "cities": cities, "zips": zips, "bytes": len(json.dumps(out_rows))},
        "methods": dict(Counter(m for _, m in matches.values())),
        "csv": str(csv_path),
    }, indent=2))

if __name__ == "__main__":
    main()
