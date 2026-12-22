#!/usr/bin/env python3
"""
Erzeugt data/foods.json aus der Schweizer Nährwertdatenbank (V6.1).

Quelle: Schweizer Nährwertdatenbank, Bundesamt für Lebensmittelsicherheit und
Veterinärwesen (BLV), www.naehrwertdaten.ch. Nutzung (auch in Ernährungstagebuch-
Apps) mit Quellenangabe erlaubt.

Rohdaten (Spiegel der V6.1, deutsch + englisch, Latin-1 TSV):
  git clone --depth 1 https://github.com/rowich/SwissfoodDB
Aufruf:
  python3 tools/build_foods.py <pfad/zu/SwissfoodDB>

Hinweis zu Werten: "Sp." (Spuren) -> 0, "<x" -> x/2, "k.A." (keine Angabe) -> null.
"""
import csv
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "tools" / "source" / "SwissfoodDB"


def read_tsv(path):
    with open(path, encoding="latin-1", newline="") as fh:
        return list(csv.reader(fh, delimiter="\t", quoting=csv.QUOTE_NONE))


def unq(v):
    """Entfernt die kaputte Excel-Quotierung der Quelle (z.B. 'medium""')."""
    return re.sub(r"\s+", " ", v.replace('"', "")).strip()


de_rows = read_tsv(SRC / "SourceData" / "D_6.1_Unbranded.txt")
en_rows = read_tsv(SRC / "SourceData" / "E_6.1_Unbranded.txt")
H = de_rows[0]
en_by_id = {r[0]: r for r in en_rows[1:]}

COL = {
    "kcal": 11, "fat": 14, "sfa": 17, "carb": 29, "sugar": 32,
    "fiber": 38, "prot": 41, "salt": 44, "alc": 47, "water": 50,
    # Mikronährstoffe
    "b12": 77, "fol": 83, "vitd": 92, "ca": 107, "mg": 110, "fe": 116, "io": 119, "zn": 122,
}
assert H[11].startswith("Energie, Kalorien") and H[44].startswith("Salz")
assert H[50].startswith("Wasser") or H[50].startswith("Water")
assert H[92].startswith("Vitamin D") and H[110].startswith("Magnesium") and H[122].startswith("Zink")
assert H[77].startswith("Vitamin B12") and H[83].startswith("Folat") and H[107].startswith("Calcium")
assert H[116].startswith("Eisen") and H[119].startswith("Jod")


def num(v):
    v = v.strip()
    if v in ("", "k.A."):
        return None
    if v == "Sp.":
        return 0.0
    m = re.fullmatch(r"<\s*(\d+(?:\.\d+)?)", v)
    if m:
        return round(float(m.group(1)) / 2, 2)
    return float(v)


# ---------------------------------------------------------------------------
# Standardportionen (SCHÄTZUNG, eigene Annahmen – im UI als solche markiert).
# Reihenfolge: erste passende Regel gewinnt. (regex auf Name, regex auf Kategorie, Menge)
# ---------------------------------------------------------------------------
PORTION_RULES = [
    (r"^Pizza", None, 350), (r"Calzone", None, 350),
    (r"Lasagne|Cannelloni|Gratin|Auflauf|Älplermagronen", None, 350),
    (r"Nasi Goreng|Bami Goreng|Riz Casimir|Chili con carne", None, 400),
    (r"[Rr]isotto|otto, gekocht", None, 350),
    (r"Kebab", None, 350), (r"Hot Dog", None, 150), (r"Schnitzelbrot", None, 220),
    (r"^Sandwich", None, 180), (r"Samosa", None, 100),
    (r"Quiche|kuchen, gebacken \(mit (Blätter|Kuchen)teig\)$|Wähe", r"Gerichte", 200),
    (r"Flammenkuchen", None, 300), (r"Fondue", None, 300), (r"Käseschnitte", None, 250),
    (r"Crêpes|omeletten", None, 200), (r"Rührei", None, 150),
    (r"[Rr]agout|Hackbraten|Piccata|paniert|Capuns", None, 250),
    (r"Bouillon|[Ss]uppe|Minestrone", None, 300),
    (r"Salat", r"Gerichte", 200),
    (r"Teigwaren.*gekocht", None, 250), (r"Reis.*gekocht", None, 200),
    (r"Quinoa, gekocht|Hirsotto|Gerstotto|Polenta|Maisgriess, gekocht", None, 200),
    (r"Pommes Frites|Ofen-Frites", None, 150), (r"Rösti", None, 200),
    (r"Kartoffelstock|Kartoffel, geschält, gedämpft|Süsskartoffel, gedämpft", None, 200),
    (r"Hülsenfrüchte.*gekocht|Linse.*gekocht|Kichererbse, gekocht|Bohne \(alle Arten\), gekocht", None, 150),
    (r"Cordon Bleu", None, 200),
    (r"gebraten|geschmort|gekocht \(ohne Zu", r"Fleisch und Innereien", 150),
    (r"Vitello tonnato", None, 150), (r"Saltimbocca", None, 150),
    (r"Fischstäbchen", None, 150),
    (None, r"^Fisch", 150),
    (None, r"Fleisch und Innereien", 150),
    (r"Wienerli|Cervelat|bratwurst|Bratwurst|Schüblig|Weisswurst|Landjäger", None, 100),
    (None, r"Fleisch- und Wurstwaren", 50),
    (r"Hühnerei, ganz", None, 60),
    (r"Birchermüesli|brei|Milchreis", None, 250),
    (r"Joghurt|Blanc battu", None, 180), (r"Quark|Hüttenkäse", None, 150),
    (None, r"Käse|Hartkäse|Weichkäse|Frischkäse", 40),
    (r"Milch|Drink|Buttermilch|Molke", r"Milch", 250),
    (None, r"Kaffee", 200), (None, r"Tee", 250), (None, r"Trinkwasser", 250),
    (None, r"Bier", 500), (r"Spirituose|vol%", r"Spirituosen", 40), (None, r"Wein", 150),
    (None, r"Alkoholhaltige", 200), (None, r"Süssgetränke|Sirup", 330),
    (None, r"[Ss]äfte|Fruchtsäfte", 200),
    (r"Gipfeli|Weggli|Bürli|Semmeli|Mütschli|Laugenbrötli|Laugengipfeli", None, 60),
    (r"Knäckebrot|Zwieback|Reiswaffel", None, 20),
    (None, r"Brote", 50), (r"flocken|Cornflakes|Müesli|Kleie|keime", None, 50),
    (None, r"Torten|Cake|Kuchen|Backwaren", 100), (None, r"Guetzli", 25),
    (None, r"Schokolade", 25), (None, r"Glacen", 100), (None, r"Cremen", 125),
    (None, r"Konfitüren", 20), (None, r"Bonbons", 10), (None, r"Zucker", 10),
    (None, r"Nüsse|Gesalzene Nüsse", 30), (None, r"Chips|Snacks", 50),
    (None, r"Saucen", 60), (None, r"Salatsaucen|Mayonnaisen", 20),
    (None, r"Öle", 10), (r"butter|Butter", r"Fette", 10), (None, r"Rahm", 30), (None, r"Fette", 10),
    (None, r"Früchte getrocknet", 30), (None, r"Früchte", 150),
    (None, r"Kräuter", 5), (None, r"Gemüse", 150),
    (None, r"Mehle|Teige", 100),
    (None, r"Salz, Gewürze", 2),
]


def portion_for(name, cat):
    for rn, rc, amount in PORTION_RULES:
        if rn and not re.search(rn, name):
            continue
        if rc and not re.search(rc, cat):
            continue
        return amount
    return 100


# Einträge, die auf einem Foto eines fertigen Gerichts kaum sinnvoll erkennbar sind
# (Saucen, Dressings, Fette & Co. sind Komponenten, keine Gerichte -> nur über die Suche)
NOT_RECOGNIZABLE_CAT = re.compile(
    r"Mehle und Stärke|/Teige|Salz, Gewürze|Gelier|Hefe|Supplemente|Zucker und Süssstoffe|Fette und Öle|"
    r"Verschiedenes/Saucen|Konfitüren|Verschiedenes/Aufstriche"
)
NOT_RECOGNIZABLE_NAME = re.compile(
    r", roh\b|\broh \(|, roh$|getrocknet$|, trocken$|ungebacken|Pulver|pulver|Stärke|Mehl\b|mehl\b|Kleie|Keime|Paniermehl|"
    r"^Pferd|Leber|Niere|Milken|Zunge|Innereien|Kaninchen|Hirsch|Reh|Gämse|Wildschwein"
)
FRESH_OK = re.compile(r"^(Früchte/Früchte frisch|Gemüse/Gemüse frisch|Nüsse)")


def clean_en(name):
    n = re.sub(r"\s*\((?:without|no|with no) [^)]*\)", "", name)
    n = re.sub(r",\s*(prepared|cooked|baked|ready to eat)\b", "", n)
    n = re.sub(r"\s+", " ", n).strip(" ,")
    return n


foods = []
by_id = {}
for r in de_rows[1:]:
    fid = r[0]
    name = unq(r[3])
    cat = unq(r[5]).split(";")[0]
    unit = "ml" if "100 ml" in r[7] else "g"
    e = en_by_id.get(fid)
    en = clean_en(unq(e[3])) if e else ""
    vals = {k: num(r[i]) for k, i in COL.items()}
    rec = not NOT_RECOGNIZABLE_CAT.search(cat) and (
        FRESH_OK.match(cat) or not NOT_RECOGNIZABLE_NAME.search(name)
    )
    f = {
        "id": fid,
        "n": name,
        "en": en,
        "c": cat,
        "u": unit,
        "p": portion_for(name, cat),
        "syn": unq(r[4]) or None,
        "k": vals["kcal"], "pr": vals["prot"], "f": vals["fat"], "sf": vals["sfa"],
        "ch": vals["carb"], "su": vals["sugar"], "fi": vals["fiber"], "sa": vals["salt"],
        "al": vals["alc"], "wa": vals["water"],
        "mg": vals["mg"], "zn": vals["zn"], "vd": vals["vitd"], "ca": vals["ca"], "fe": vals["fe"],
        "io": vals["io"], "b12": vals["b12"], "fo": vals["fol"],
        "rec": bool(rec),
        "src": "CH",
    }
    foods.append(f)
    by_id[fid] = f

# ---------------------------------------------------------------------------
# Zusammengesetzte Gerichte (REZEPT-SCHÄTZUNG): Zutaten aus der Datenbank mit
# angenommenen Mengen (g). Garverluste/Wasserverluste sind NICHT berücksichtigt.
# Im UI werden die Zutaten angezeigt und sind änderbar.
# ---------------------------------------------------------------------------
RECIPES = [
    ("r-spag-bolo", "Spaghetti Bolognese", "spaghetti bolognese", "Gerichte/Rezept-Schätzung",
     [("Teigwaren ohne Ei, gekocht", 250), ("Bolognaisesauce", 150)],
     "Nudeln mit Fleischsauce, Pasta Bolognese"),
    ("r-pasta-tomate", "Pasta mit Tomatensauce", "pasta with tomato sauce", "Gerichte/Rezept-Schätzung",
     [("Teigwaren ohne Ei, gekocht", 250), ("Tomatensauce", 120), ("Parmesan", 10)],
     "Spaghetti Napoli, Nudeln mit Tomatensauce"),
    ("r-schnitzel", "Schnitzel paniert (Wiener Art)", "breaded schnitzel, wiener schnitzel", "Gerichte/Rezept-Schätzung",
     [("Schwein, Eckstück, Plätzli, gebraten", 110), ("Paniermehl", 15), ("Hühnerei, ganz, roh", 10),
      ("Weizenmehl (Backmehl), Typ 550", 5), ("Rapsöl", 12)],
     "Wiener Schnitzel, Schnitzel vom Schwein, paniertes Schnitzel"),
    ("r-schnitzel-pommes", "Schnitzel mit Pommes", "breaded schnitzel with french fries", "Gerichte/Rezept-Schätzung",
     [("Schwein, Eckstück, Plätzli, gebraten", 110), ("Paniermehl", 15), ("Hühnerei, ganz, roh", 10),
      ("Weizenmehl (Backmehl), Typ 550", 5), ("Rapsöl", 12), ("Pommes Frites (in HO Sonnenblumenöl fritiert)", 150)],
     "Schnitzel mit Pommes frites"),
    ("r-burger", "Hamburger", "hamburger", "Gerichte/Rezept-Schätzung",
     [("Hackplätzli (Rind), gebraten", 110), ("Semmeli", 70), ("Ketchup", 15),
      ("Kopfsalat, roh", 10), ("Tomate, roh", 20), ("Zwiebel, roh", 10)],
     "Burger, Rindfleischburger"),
    ("r-cheeseburger", "Cheeseburger", "cheeseburger", "Gerichte/Rezept-Schätzung",
     [("Hackplätzli (Rind), gebraten", 110), ("Semmeli", 70), ("Ketchup", 15),
      ("Hart- und Halbhartkäse, vollfett (Durchschnitt)", 20), ("Kopfsalat, roh", 10), ("Tomate, roh", 20)],
     "Burger mit Käse"),
    ("r-burger-pommes", "Burger mit Pommes", "burger with french fries", "Gerichte/Rezept-Schätzung",
     [("Hackplätzli (Rind), gebraten", 110), ("Semmeli", 70), ("Ketchup", 15),
      ("Kopfsalat, roh", 10), ("Tomate, roh", 20), ("Pommes Frites (in HO Sonnenblumenöl fritiert)", 150)],
     "Hamburger Menü"),
    ("r-steak-pommes", "Steak mit Pommes", "steak with french fries", "Gerichte/Rezept-Schätzung",
     [("Rind, Entrecôte, medium gebraten", 180), ("Pommes Frites (in HO Sonnenblumenöl fritiert)", 150),
      ("Bratbutter", 5)],
     "Rindersteak, Entrecôte mit Pommes"),
    ("r-lachs-reis", "Lachs mit Reis und Gemüse", "salmon with rice and vegetables", "Gerichte/Rezept-Schätzung",
     [("Lachs, Zucht, Filet, gedämpft", 150), ("Reis poliert, gekocht", 150), ("Broccoli, gedämpft", 120),
      ("Rapsöl", 5)],
     "Lachsfilet mit Reis"),
    ("r-poulet-reis", "Hähnchen mit Reis und Gemüse", "chicken breast with rice and vegetables", "Gerichte/Rezept-Schätzung",
     [("Poulet, Brust, Schnitzel oder Geschnetzeltes, gebraten", 150), ("Reis poliert, gekocht", 180),
      ("Gemüse (Durchschnitt), roh", 120), ("Rapsöl", 8)],
     "Hühnerbrust mit Reis, Hendl mit Reis, Chicken Reis"),
    ("r-poulet-curry", "Hähnchen-Curry mit Reis", "chicken curry with rice", "Gerichte/Rezept-Schätzung",
     [("Poulet, Brust, Schnitzel oder Geschnetzeltes, gebraten", 130), ("Reis poliert, gekocht", 180),
      ("Halbrahm, pasteurisiert", 40), ("Zwiebel, gedünstet", 30), ("Rapsöl", 8)],
     "Curry, Hühnercurry, Chicken Curry"),
    ("r-gemischter-salat", "Gemischter Salat mit Dressing", "mixed green salad", "Gerichte/Rezept-Schätzung",
     [("Blattsalat (Durchschnitt), roh", 80), ("Tomate, roh", 60), ("Gurke, roh", 50), ("Karotte, roh", 30),
      ("Salatsauce französisch (mit Rapsöl)", 25)],
     "Salat, Beilagensalat, grüner Salat"),
    ("r-spiegelei", "Spiegelei", "fried egg", "Gerichte/Rezept-Schätzung",
     [("Hühnerei, ganz, roh", 60), ("Bratbutter", 4)],
     "Spiegeleier, Ochsenauge"),
    ("r-bratkartoffeln", "Bratkartoffeln", "fried potatoes", "Gerichte/Rezept-Schätzung",
     [("Kartoffel, geschält, gedämpft", 200), ("Rapsöl", 12), ("Zwiebel, gedünstet", 20)],
     "Röstkartoffeln, Geröstete Erdäpfel, Bratkartoffeln"),
    ("r-kaesespaetzle", "Käsespätzle", "cheese spaetzle with fried onions", "Gerichte/Rezept-Schätzung",
     [("Teigwaren mit Ei, gekocht", 250), ("Hart- und Halbhartkäse, vollfett (Durchschnitt)", 50),
      ("Zwiebel, geröstet", 20), ("Kochbutter", 10)],
     "Kasnocken, Kässpätzle, Käsknöpfle"),
    ("r-kaiserschmarrn", "Kaiserschmarrn", "kaiserschmarrn, shredded pancake with powdered sugar", "Gerichte/Rezept-Schätzung",
     [("Mehlomeletten, zubereitet", 220), ("Kochbutter", 10), ("Zucker, weiss", 10), ("Rosine, getrocknet", 15)],
     "Schmarrn"),
    ("r-muesli-milch", "Müsli (Haferflocken) mit Milch", "muesli with milk", "Gerichte/Rezept-Schätzung",
     [("Haferflocken", 50), ("Rosine, getrocknet", 10), ("Baumnuss", 10), ("Vollmilch, pasteurisiert", 150)],
     "Müesli, Haferflocken mit Milch"),
    ("r-cornflakes-milch", "Cornflakes mit Milch", "cornflakes with milk", "Gerichte/Rezept-Schätzung",
     [("Cornflakes", 40), ("Vollmilch, pasteurisiert", 150)],
     "Frühstücksflocken mit Milch"),
    ("r-joghurt-fruechte", "Joghurt mit Obst", "yogurt with fresh fruit", "Gerichte/Rezept-Schätzung",
     [("Joghurt, nature", 180), ("Beeren (Durchschnitt), roh", 60), ("Banane, roh", 50)],
     "Naturjoghurt mit Früchten"),
    ("r-kaesebrot", "Käsebrot", "cheese sandwich, bread with cheese", "Gerichte/Rezept-Schätzung",
     [("Brot (Durchschnitt)", 60), ("Vorzugsbutter", 8), ("Hart- und Halbhartkäse, vollfett (Durchschnitt)", 30)],
     "Butterbrot mit Käse, Käsesemmel"),
    ("r-schinkenbrot", "Schinkenbrot", "ham sandwich, bread with ham", "Gerichte/Rezept-Schätzung",
     [("Brot (Durchschnitt)", 60), ("Vorzugsbutter", 8), ("Hinterschinken", 30)],
     "Butterbrot mit Schinken, Schinkensemmel"),
    ("r-schweinsbraten", "Schweinsbraten mit Knödel und Sauce", "roast pork with dumplings and gravy", "Gerichte/Rezept-Schätzung",
     [("Schwein, Schulter, Braten well done", 150), ("Brot (Durchschnitt)", 100),
      ("Hühnerei, ganz, roh", 15), ("Bratensauce, gebunden", 80)],
     "Schweinebraten, Braten mit Knödel"),
    ("r-bratwurst-pommes", "Bratwurst mit Pommes", "grilled sausage with french fries", "Gerichte/Rezept-Schätzung",
     [("Schweinsbratwurst", 120), ("Pommes Frites (in HO Sonnenblumenöl fritiert)", 150), ("Ketchup", 20)],
     "Würstel mit Pommes, Currywurst"),
    ("r-gulasch", "Gulasch mit Brot", "beef goulash stew with bread", "Gerichte/Rezept-Schätzung",
     [("Rindsragout mit Sauce, zubereitet", 300), ("Brot (Durchschnitt)", 60)],
     "Rindsgulasch, Saftgulasch"),
    ("r-tafelspitz", "Tafelspitz mit Kartoffeln", "boiled beef with potatoes", "Gerichte/Rezept-Schätzung",
     [("Rind, Siedfleisch, mager, gekocht", 180), ("Kartoffel, geschält, gedämpft", 200), ("Bouillon, Fleisch, zubereitet", 100)],
     "Siedfleisch, Rindfleisch gekocht"),
]


def find(ref):
    if ref in by_id:
        return by_id[ref]
    # exakter Name
    for f in foods:
        if f["n"] == ref:
            return f
    # Präfix
    cands = [f for f in foods if f["n"].startswith(ref)]
    if len(cands) >= 1:
        cands.sort(key=lambda f: len(f["n"]))
        return cands[0]
    raise SystemExit(f"Zutat nicht gefunden: {ref!r}")


NUTR = ["k", "pr", "f", "sf", "ch", "su", "fi", "sa", "al", "wa", "mg", "zn", "vd", "ca", "fe", "io", "b12", "fo"]
for rid, name, en, cat, items, syn in RECIPES:
    resolved = []
    total = 0.0
    sums = {k: 0.0 for k in NUTR}
    missing = set()
    for ref, grams in items:
        f = find(ref)
        if f["id"].startswith("r-"):
            raise SystemExit("Rezept in Rezept nicht erlaubt")
        resolved.append({"id": f["id"], "g": grams})
        total += grams
        for k in NUTR:
            if f[k] is None:
                missing.add(k)
            else:
                sums[k] += f[k] * grams / 100.0
    per100 = {k: (None if k in missing else round(sums[k] * 100.0 / total, 2)) for k in NUTR}
    foods.append({
        "id": rid, "n": name, "en": en, "c": cat, "u": "g", "p": int(total), "syn": syn,
        **per100, "rec": True, "src": "REZ", "items": resolved,
    })

for f in foods:
    for k in NUTR:
        if isinstance(f.get(k), float):
            f[k] = round(f[k], 2)

out = ROOT / "data" / "foods.json"
meta = {
    "source": "Schweizer Nährwertdatenbank V6.1, BLV (www.naehrwertdaten.ch)",
    "note": "Werte pro 100 g bzw. 100 ml essbarer Anteil. Rezepte (src=REZ) und Standardportionen sind Schätzungen.",
    "count": len(foods),
}
out.write_text(json.dumps({"meta": meta, "foods": foods}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print(f"{len(foods)} Einträge -> {out} ({out.stat().st_size/1024:.0f} KB); "
      f"erkennbar: {sum(1 for f in foods if f['rec'])}")
