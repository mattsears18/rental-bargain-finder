#!/usr/bin/env python3
"""Download Fayette PVA sales PDFs, parse pva_id hyperlinks + prices, join to GIS.

Does not scrape qPublic. Does not extract owner names (words right of x_max are dropped).
Notify the Fayette PVA before shipping a product that redistributes these sales.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.parse
import urllib.request
from datetime import date, datetime
from html.parser import HTMLParser
from pathlib import Path

import pdfplumber

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PDF_DIR = ROOT / "tmp" / "pdfs"
DEFAULT_OUT = ROOT / "src" / "data" / "fayette-sales.json"

GIS_URL = (
    "https://services1.arcgis.com/Mg7DLdfYcSWIaDnu/arcgis/rest/services/"
    "Parcel/FeatureServer/0"
)
RES_PAGES = [
    "https://fayettepva.com/res-sales-reports/",
    "https://fayettepva.com/res-sales-reports/page/2/",
    "https://fayettepva.com/res-sales-reports/page/3/",
]
COMM_PAGE = "https://fayettepva.com/commercial-sales-reports/"
YTD_FILES = {
    "Land-Sales-Report-October-26.pdf": "land",
    "Comm-Sales-Report-October-26.pdf": "commercial",
    "Comm-MF-Report-October-26.pdf": "multifamily",
}

PRICE_RE = re.compile(r"^\$\d{1,3}(?:,\d{3})+(?:\.\d{2})?$|^\$\d+(?:\.\d{2})?$")
DATE_RE_A = re.compile(r"^\d{1,2}-[A-Za-z]{3}-\d{2}$")
DATE_RE_B = re.compile(r"^\d{1,2}/\d{1,2}/\d{4}$")
PARID_RE = re.compile(r"/pva_id/(\d+)", re.I)
ZIP_RE = re.compile(r"^40\d{3}$")
UA = "BargainFinder/1.0 (personal research; notify PVA before product use)"

X_MAX = {
    "residential": 400,
    "land": 560,
    "commercial": 800,
    "multifamily": 620,
}

# 2025 weekly filenames that appear on page 3 of the residential archive
SKIP_NAMES = {
    "New-Sales-Report-Dec-16-22-2025.pdf",
    "New-Sales-Report-Dec-9-15.pdf",
    "New-Sales-Report-Dec-23-29.pdf",
}


def kind_for(name: str) -> str | None:
    if name in YTD_FILES:
        return YTD_FILES[name]
    if name.startswith("New-Sales-Report") or "Sales-Report" in name:
        if name.startswith(("Land-", "Comm-Sales", "Comm-MF")):
            return None
        if "Sales-Index" in name:
            return None
        return "residential"
    if name.startswith("Land-Sales"):
        return "land"
    if name.startswith("Comm-MF"):
        return "multifamily"
    if name.startswith("Comm-Sales"):
        return "commercial"
    return None


def normalize_parid(pid: str | None) -> str | None:
    if not pid:
        return None
    s = re.sub(r"\D", "", str(pid))
    if not s:
        return None
    return s.lstrip("0") or "0"


def normalize_addr(addr: str | None) -> str | None:
    if not addr:
        return None
    s = addr.upper().strip().replace(".", "")
    s = re.sub(r"[,#]", " ", s)
    s = re.sub(r"\b(UNIT|APT|APARTMENT|STE|SUITE|#)\s*[A-Z0-9-]+\b", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    for a, b in [
        (" STREET", " ST"),
        (" AVENUE", " AVE"),
        (" ROAD", " RD"),
        (" DRIVE", " DR"),
        (" LANE", " LN"),
        (" COURT", " CT"),
        (" PLACE", " PL"),
        (" BOULEVARD", " BLVD"),
        (" PARKWAY", " PKWY"),
        (" CIRCLE", " CIR"),
        (" TERRACE", " TER"),
        (" TRAIL", " TRL"),
        (" HIGHWAY", " HWY"),
    ]:
        s = re.sub(rf"{a}\b", b, s)
    return s or None


def parse_price_token(toks: list[str]) -> str | None:
    for t in toks:
        if PRICE_RE.match(t):
            return t
    return None


def parse_date_token(toks: list[str]) -> str | None:
    for t in toks:
        if DATE_RE_A.match(t) or DATE_RE_B.match(t):
            return t
    return None


def row_address(toks: list[str]) -> str | None:
    rest = list(toks)
    if rest and (DATE_RE_A.match(rest[0]) or DATE_RE_B.match(rest[0])):
        rest = rest[1:]
    out = []
    for t in rest:
        if ZIP_RE.match(t) or PRICE_RE.match(t) or t in ("*", "**"):
            break
        out.append(t)
    return " ".join(out) or None


def parse_iso_date(raw: str | None) -> str | None:
    if not raw:
        return None
    for fmt in ("%d-%b-%y", "%m/%d/%Y", "%m/%d/%y"):
        try:
            return datetime.strptime(raw, fmt).date().isoformat()
        except ValueError:
            continue
    return None


def extras_after_price(toks: list[str]) -> list[str]:
    seen_price = False
    out = []
    for t in toks:
        if not seen_price:
            if PRICE_RE.match(t):
                seen_price = True
            continue
        out.append(t)
    return out


def parse_acres_sqft_units(kind: str, after: list[str]) -> dict:
    result = {"acres": None, "sqft": None, "units": None, "saleType": None}
    nums = []
    words = []
    for t in after:
        if t in ("*", "**"):
            continue
        cleaned = t.replace(",", "")
        try:
            nums.append(float(cleaned))
        except ValueError:
            if t.startswith("$"):
                continue
            words.append(t)
    if kind == "land":
        for n in nums:
            if 0 < n < 5000:
                result["acres"] = n
                break
    elif kind == "commercial":
        for n in nums:
            if n >= 100:
                result["sqft"] = int(n)
                break
        if words:
            result["saleType"] = " ".join(words)
    elif kind == "multifamily":
        for n in nums:
            if 1 <= n <= 500 and float(n).is_integer():
                result["units"] = int(n)
                break
    elif kind == "residential":
        if words:
            result["saleType"] = " ".join(words)
        elif after:
            result["saleType"] = " ".join(x for x in after if x not in ("*", "**")) or None
    return result


def parse_pdf(path: Path, kind: str) -> tuple[list[dict], dict]:
    sales: list[dict] = []
    links = priced = 0
    x_max = X_MAX[kind]
    with pdfplumber.open(path) as pdf:
        for page in pdf.pages:
            words = [w for w in page.extract_words() if w["x0"] < x_max]
            hrefs = [
                h
                for h in page.hyperlinks
                if h.get("uri") and PARID_RE.search(h.get("uri") or "")
            ]
            links += len(hrefs)
            for h in hrefs:
                mid = (h["top"] + h["bottom"]) / 2
                row = [w for w in words if abs(((w["top"] + w["bottom"]) / 2) - mid) < 8]
                row = sorted(row, key=lambda w: w["x0"])
                toks = [w["text"] for w in row]
                price = parse_price_token(toks)
                if price:
                    priced += 1
                parid = PARID_RE.search(h["uri"]).group(1)
                addr = row_address(toks)
                after = extras_after_price(toks)
                extra = parse_acres_sqft_units(kind, after)
                if kind == "residential" and not extra.get("saleType"):
                    # sale type often sits between zip and owners, still left of x_max
                    extra["saleType"] = " ".join(
                        t
                        for t in toks
                        if not (
                            DATE_RE_A.match(t)
                            or DATE_RE_B.match(t)
                            or PRICE_RE.match(t)
                            or ZIP_RE.match(t)
                        )
                        and t not in (addr or "").split()
                        and t not in ("*", "**")
                    ) or None
                sales.append(
                    {
                        "source": path.name,
                        "reportType": kind,
                        "parid": parid,
                        "id": normalize_parid(parid),
                        "sale_date_raw": parse_date_token(toks),
                        "date": parse_iso_date(parse_date_token(toks)),
                        "address": addr,
                        "zip": next((t for t in toks if ZIP_RE.match(t)), None),
                        "price": int(re.sub(r"[^\d]", "", price)) if price else None,
                        **extra,
                    }
                )
    meta = {
        "file": path.name,
        "reportType": kind,
        "pva_id_links": links,
        "links_with_price": priced,
        "rows": len(sales),
    }
    return sales, meta


def http_get(url: str, dest: Path | None = None) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read()
    if dest:
        dest.write_bytes(data)
    return data


def listing_pdf_urls() -> list[str]:
    urls: list[str] = []
    seen: set[str] = set()
    for page in [*RES_PAGES, COMM_PAGE]:
        html = http_get(page).decode("utf-8", "replace")
        for href in re.findall(r'href=["\']([^"\']+)["\']', html, re.I):
            if not href.lower().endswith(".pdf"):
                continue
            if href.startswith("/"):
                href = "https://fayettepva.com" + href
            name = href.rsplit("/", 1)[-1]
            if "Sales-Index" in name or name in SKIP_NAMES:
                continue
            k = kind_for(name)
            if not k:
                continue
            # keep 2026 weeklies and the current YTD land/comm/mf files
            if k == "residential":
                if "/2026/" not in href and "2026" not in name and "January" not in name:
                    continue
                if name.startswith("New-Sales-Report-Dec-") and "January" not in name:
                    continue
            else:
                if name not in YTD_FILES and "/2026/" not in href:
                    continue
            if href not in seen:
                seen.add(href)
                urls.append(href)
    return urls


def gis_query(where: str, fields: str, return_centroid: bool = True) -> dict:
    q = {
        "where": where,
        "outFields": fields,
        "returnGeometry": "false",
        "returnCentroid": "true" if return_centroid else "false",
        "outSR": "4326",
        "f": "json",
        "resultRecordCount": 2000,
    }
    url = GIS_URL + "/query?" + urllib.parse.urlencode(q)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode())


def fetch_by_parids(parids: list[str]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    fields = "PVANUM,ADDRESS,UNIT,CLASS,PVA_ACRE,TAX"
    uniq: list[str] = []
    seen: set[str] = set()
    for p in parids:
        n = normalize_parid(p)
        if n and n not in seen:
            seen.add(n)
            uniq.append(n)
    for i in range(0, len(uniq), 80):
        batch = uniq[i : i + 80]
        variants: list[str] = []
        for n in batch:
            variants.extend([n, n.zfill(8)])
            if len(n) < 8:
                variants.append(n.zfill(7))
        variants = list(dict.fromkeys(variants))
        quoted = ",".join("'" + v.replace("'", "''") + "'" for v in variants)
        data = gis_query(f"PVANUM IN ({quoted})", fields, True)
        if data.get("error"):
            raise RuntimeError(data["error"])
        for f in data.get("features") or []:
            a = dict(f.get("attributes") or {})
            c = f.get("centroid") or {}
            a["_lon"] = c.get("x")
            a["_lat"] = c.get("y")
            key = normalize_parid(a.get("PVANUM"))
            if key:
                out[key] = a
        print(f"  GIS batch {i // 80 + 1}: {len(out)} matched so far", flush=True)
    return out


def is_multiple(sale_type: str | None) -> bool:
    if not sale_type:
        return False
    return "multiple properties" in sale_type.lower()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pdf-dir", type=Path, default=DEFAULT_PDF_DIR)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--download", action="store_true", help="Refresh the PDF list and download new files")
    args = ap.parse_args()
    args.pdf_dir.mkdir(parents=True, exist_ok=True)

    if args.download:
        print("Listing report pages…", flush=True)
        for url in listing_pdf_urls():
            dest = args.pdf_dir / url.rsplit("/", 1)[-1]
            if dest.exists() and dest.stat().st_size > 1000:
                continue
            print("  GET", dest.name, flush=True)
            try:
                http_get(url, dest)
            except Exception as e:
                print("  FAIL", url, e, file=sys.stderr)

    pdfs = sorted(args.pdf_dir.glob("*.pdf"))
    all_sales: list[dict] = []
    reports: list[dict] = []
    for path in pdfs:
        kind = kind_for(path.name)
        if not kind:
            continue
        sales, meta = parse_pdf(path, kind)
        reports.append(meta)
        all_sales.extend(sales)
        print(f"  parsed {path.name}: {meta['links_with_price']}/{meta['pva_id_links']} priced", flush=True)

    # Keep 2026 sales (and the Dec 30, 2025 overlap from the first weekly)
    kept = []
    for s in all_sales:
        if not s.get("price") or not s.get("id"):
            continue
        d = s.get("date")
        if d and d < "2025-12-30":
            continue
        if d and d >= "2027-01-01":
            continue
        kept.append(s)

    # Dedupe identical id+date+price from overlapping weeklies
    uniq = []
    seen_k = set()
    for s in kept:
        k = (s["id"], s.get("date"), s["price"], s["reportType"])
        if k in seen_k:
            continue
        seen_k.add(k)
        uniq.append(s)

    print(f"Unique priced sales: {len(uniq)} (from {len(kept)} kept, {len(all_sales)} parsed)", flush=True)
    print("Joining to Fayette GIS (PVANUM + centroid)…", flush=True)
    gis = fetch_by_parids([s["id"] for s in uniq])
    matched = 0
    records = []
    for s in uniq:
        g = gis.get(s["id"]) or gis.get(normalize_parid(s["id"]) or "")
        rec = {
            "id": s["id"],
            "price": s["price"],
            "date": s.get("date"),
            "address": s.get("address"),
            "zip": s.get("zip"),
            "acres": s.get("acres"),
            "sqft": s.get("sqft"),
            "units": s.get("units"),
            "reportType": s["reportType"],
            "saleType": s.get("saleType"),
            "multipleProperties": is_multiple(s.get("saleType")),
            "lat": None,
            "lon": None,
            "propertyClass": None,
            "source": s.get("source"),
        }
        if g:
            matched += 1
            rec["lat"] = g.get("_lat")
            rec["lon"] = g.get("_lon")
            rec["propertyClass"] = g.get("CLASS")
            if rec["acres"] is None and g.get("PVA_ACRE") is not None:
                rec["acres"] = g.get("PVA_ACRE")
            if not rec.get("address") and g.get("ADDRESS"):
                rec["address"] = g.get("ADDRESS")
        records.append(rec)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "generatedAt": date.today().isoformat(),
        "source": "https://fayettepva.com/sales-reports/",
        "disclaimer": (
            "Fayette County PVA sales reports are informational, not official. "
            "© Fayette County PVA. All rights reserved. Notify the PVA before "
            "shipping a product. One deed can cover several parcels; about 2% of "
            "sales have no matching polygon in the current GIS layer."
        ),
        "counts": {
            "parsedRows": len(all_sales),
            "uniqueSales": len(records),
            "gisMatched": matched,
            "gisMatchRate": round(matched / len(records), 4) if records else 0,
            "byType": {
                k: sum(1 for r in records if r["reportType"] == k)
                for k in ("residential", "land", "commercial", "multifamily")
            },
        },
        "reports": reports,
        "sales": records,
    }
    args.out.write_text(json.dumps(payload, separators=(",", ":")))
    print(
        f"Wrote {args.out} ({len(records)} sales, {matched} GIS matches, "
        f"{args.out.stat().st_size} bytes)",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
