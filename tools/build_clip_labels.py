#!/usr/bin/env python3
"""
Erzeugt tools/clip-prompts.json: Liste der erkennbaren Gerichte (Labels) mit
englischen Prompt-Texten für CLIP. Varianten mit gleichem Grundnamen
(z. B. Kuchen mit Blätter-/Kuchenteig) teilen sich ein Label.

Danach: node tools/build_embeddings.mjs  -> data/clip-labels.json + data/clip-text.bin
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
foods = json.loads((ROOT / "data" / "foods.json").read_text(encoding="utf-8"))["foods"]

SKIP = re.compile(r"\(average|average\)|\baverage\b|Durchschnitt", re.I)
TEMPLATES = [
    "a photo of {}, a type of food.",
    "a photo of a plate of {}.",
    "a close-up photo of {}.",
]


def label_text(f):
    t = f["en"] or f["n"]
    t = re.sub(r"\s*\([^)]*\)", "", t)  # Varianten-Klammern entfernen
    t = re.sub(r",\s*(raw|fresh)$", "", t, flags=re.I)  # "Banana, raw" -> "Banana"
    t = re.sub(r"\s+", " ", t).strip(" ,")
    return t


groups = {}
order = []
for f in foods:
    if not f.get("rec"):
        continue
    if SKIP.search(f["n"]) or SKIP.search(f.get("en") or ""):
        continue
    lab = label_text(f)
    key = lab.lower()
    if key not in groups:
        groups[key] = {"label": lab, "ids": []}
        order.append(key)
    groups[key]["ids"].append(f["id"])

labels = []
for key in order:
    g = groups[key]
    # Standardvariante: Rezept vor DB-Eintrag, sonst kürzester deutscher Name
    by_id = {f["id"]: f for f in foods}
    g["ids"].sort(key=lambda i: (0 if i.startswith("r-") else 1, len(by_id[i]["n"])))
    labels.append({
        "label": g["label"],
        "ids": g["ids"],
        "prompts": [t.format(g["label"]) for t in TEMPLATES],
    })

out = ROOT / "tools" / "clip-prompts.json"
out.write_text(json.dumps({"templates": TEMPLATES, "labels": labels}, ensure_ascii=False, indent=0), encoding="utf-8")
print(f"{len(labels)} Labels -> {out}")
