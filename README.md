# Teller – Essen per Foto tracken (lokal & offline)

Mahlzeit fotografieren → die App schlägt das Gericht vor → du bestätigst und passt die Menge an →
Balken zeigen, wie weit du bei Energie, Protein, Kohlenhydraten, Fett, Ballaststoffen,
gesättigten Fettsäuren, Zucker und Salz für den Tag bist.

Alles läuft im Browser auf dem Gerät: keine Cloud, kein Konto. Fotos und Daten verlassen das Gerät nicht.

## Was die App kann

- **Foto-Erkennung auf dem Gerät**: CLIP ViT-B/16 (OpenAI, MIT-Lizenz) als int8-ONNX-Modell
  (84 MB) über ONNX Runtime Web (WASM). Zero-Shot-Vergleich mit 673 Gerichten/Lebensmitteln.
  Ca. 0,6–0,9 s pro Foto im Desktop-Chromium (gemessen); am Handy vermutlich langsamer (nicht gemessen).
- **Lernt mit**: Bestätigte Fotos werden lokal gespeichert. Sieht ein neues Foto einem früheren sehr ähnlich,
  schlägt die App diesen Eintrag inkl. Menge zur Übernahme vor.
- **Nährwerte**: Schweizer Nährwertdatenbank (1018 Lebensmittel, deutsch) + 25 zusammengesetzte Gerichte
  (z. B. Spaghetti Bolognese, Schnitzel, Kaiserschmarrn) als klar markierte **Rezept-Schätzung**.
  Rezepte lassen sich in Zutaten aufteilen und einzeln anpassen.
- **Suche mit regionalen Begriffen**: Topfen, Obers, Paradeiser, Hendl, Faschiertes, Erdäpfel, Palatschinken …
- **Eigene Lebensmittel** (z. B. Werte von der Verpackung).
- **Profil & Tagesbedarf** mit Balken; Ziele: Gewicht halten, Abnehmen, Zunehmen, Muskelaufbau, Muskeln definieren; eigene Zielwerte möglich.
- **Verlauf** (14 Tage), **Sicherung** als JSON exportieren/importieren.
- **Offline**: Service Worker cacht App, Datenbank, Laufzeit und Modell.

## Wie genau ist das? (ehrlich)

1. **Erkennung, *was* es ist** – eigener Test mit 960 Fotos aus dem Food-101-Datensatz,
   24 Gerichtsarten mit Gegenstück in der Datenbank (`tools/eval_food101.mjs`):
   - erster Vorschlag passend: **55 %**
   - passend unter den ersten fünf: **82 %**
   - gut: Pizza (95 %), Burger (98 %), Pfannkuchen (90 %), Risotto (80 %), Steak (78 %)
   - schwach: Hummus (13 %), Krapfen/Beignets (8 %), Chicken Wings (20 %)
   - Für österreichische/deutsche Hausmannskost gibt es keinen Testdatensatz – dort kann es besser oder schlechter sein.
2. **Menge**: Aus einem einzelnen Foto ohne Referenz kann die App die Portionsgröße **nicht** zuverlässig schätzen.
   Sie schlägt eine Standardportion vor (Schätzwert), du passt sie mit Regler/Zahl an.
3. **Rezept-Unterschiede** (Öl, Butter, Sahne, Salz) sieht kein Foto. Datenbankwerte sind Standardrezepte.

→ Die Werte sind Schätzungen. Für Gewichtsverlauf und Tendenzen brauchbar, nicht für medizinische Zwecke.

## Tagesbedarf – Herleitung

| Wert | Grundlage |
|---|---|
| Energie | Grundumsatz nach Mifflin-St Jeor × PAL-Wert (DGE/ÖGE-Stufen 1,2–2,4), Ziel ±: Abnehmen −500 kcal, Zunehmen +300 kcal (grobe Faustregel), Untergrenze 1200 kcal |
| Protein | 0,8 g/kg Körpergewicht (19–<65 J.), 1,0 g/kg ab 65 (Schätzwert) – DGE/ÖGE |
| Fett | 30 % der Energie (DGE: 30–35 % je nach Aktivität) |
| Gesättigte Fettsäuren | max. 10 % der Energie |
| Kohlenhydrate | Richtwert > 50 % der Energie (Balken zeigt 50 %) |
| Ballaststoffe | mind. 30 g/Tag |
| Zucker | < 10 % der Energie für **freie** Zucker (DAG/DDG/DGE 2018). Die Datenbank kennt nur **Gesamt**zucker → Balken überzeichnet eher |
| Salz | bis 6 g/Tag (DGE-Orientierungswert) |

Mifflin-St Jeor gilt als genaueste der gängigen Formeln (Frankenfield et al. 2005), weicht individuell aber oft um ±10 % ab.
Alle Ziele lassen sich im Profil überschreiben.

### Sportziele (nur mit regelmäßigem Krafttraining sinnvoll)

| Ziel | Energie | Protein | Fett | Kohlenhydrate |
|---|---|---|---|---|
| Muskelaufbau | Bedarf **+10 %** (Empfehlung 10–20 % Überschuss, Zunahme ca. 0,25–0,5 % des Körpergewichts pro Woche – Iraki et al. 2019) | **1,6 g/kg** Körpergewicht (Morton et al. 2018: darüber im Mittel kein zusätzlicher Zuwachs; ISSN 2017: 1,4–2,0 g/kg) | 30 % | Rest der Energie |
| Muskeln definieren | Bedarf **−15 %** (Ziel: 0,5–1 % des Körpergewichts pro Woche abnehmen – Helms et al. 2014; −15 % liegt grob am unteren Ende) | **2,0 g/kg** Körpergewicht (Näherung für 2,3–3,1 g/kg *fettfreie* Masse – Helms et al. 2014, ISSN 2017; bei starkem Übergewicht zu hoch) | 25 % (Empfehlung 15–30 %) | Rest der Energie |

Die konkreten Zahlen (+10 %, −15 %, 2,0 g/kg) sind von der App gewählte Punkte innerhalb der Studienbereiche, keine
offiziellen Empfehlungen einer Fachgesellschaft. Ballaststoffe, gesättigte Fettsäuren, Zucker und Salz bleiben wie oben.

## Starten

Die App braucht keinen Build-Schritt – nur einen statischen Webserver.

**Am PC (funktioniert auch offline):**
```sh
cd teller
sh tools/fetch_model.sh        # optional: Modell lokal ablegen (84 MB), sonst lädt die App es beim 1. Foto von Hugging Face
python3 -m http.server 8080    # oder: npx serve .
# → http://localhost:8080 öffnen
```

**Am Handy (offline + „Zum Startbildschirm hinzufügen“):**
Service Worker und damit Offline-Betrieb funktionieren im Browser nur über **HTTPS** (oder `localhost`).
Einfachster Weg: den Ordner auf einen HTTPS-Static-Host legen (z. B. GitHub Pages, Netlify, Cloudflare Pages),
am Handy einmal öffnen, im Profil „Bilderkennung → Jetzt laden“ tippen und die Seite zum Startbildschirm hinzufügen.
Danach läuft alles ohne Internet. Die Daten bleiben trotzdem nur auf dem Handy.

Über `http://<PC-IP>:8080` im WLAN funktioniert die App am Handy auch, aber **ohne** Offline-Cache.

## Projektstruktur

```
index.html, css/app.css         Oberfläche
js/app.js                        App-Logik (Vanilla JS, ES-Module)
js/nutrition.js                  Tagesbedarf, Balken-Logik
js/foods.js                      Datenbank, Suche, Synonyme
js/recognizer.js                 CLIP-Erkennung (ONNX Runtime Web)
js/store.js                      IndexedDB / localStorage, Export/Import
js/vendor/ort/                   ONNX Runtime Web 1.31.1 (MIT)
data/foods.json                  Nährwerte (aus build_foods.py)
data/clip-labels.json, .bin      vorberechnete Text-Embeddings der Gerichte
models/clip-vision.onnx          Bild-Encoder (optional, via tools/fetch_model.sh)
sw.js, manifest.webmanifest      Offline/PWA
tools/                           Build- und Testskripte (nur am PC nötig)
```

### Daten neu erzeugen
```sh
git clone --depth 1 https://github.com/rowich/SwissfoodDB tools/source/SwissfoodDB
python3 tools/build_foods.py tools/source/SwissfoodDB   # -> data/foods.json
python3 tools/build_clip_labels.py                       # -> tools/clip-prompts.json
cd tools && npm install && node build_embeddings.mjs     # -> data/clip-*.{json,bin}
```
Neue Rezepte/Portionsregeln: in `tools/build_foods.py` (`RECIPES`, `PORTION_RULES`).

## Quellen & Lizenzen

- Nährwerte: **Schweizer Nährwertdatenbank V6.1**, Bundesamt für Lebensmittelsicherheit und Veterinärwesen (BLV),
  www.naehrwertdaten.ch – Nutzung auch in Ernährungstagebuch-Apps mit Quellenangabe erlaubt.
  Hinweis: Es gibt inzwischen eine neuere Version (V7.x); diese App nutzt den frei gespiegelten Stand V6.1 (2019).
- Bilderkennung: CLIP (OpenAI, MIT), ONNX-Export `Xenova/clip-vit-base-patch16`.
- Laufzeit: ONNX Runtime Web (Microsoft, MIT).
- Referenzwerte: DGE/ÖGE-Referenzwerte für die Nährstoffzufuhr; Konsensuspapier Zucker DAG/DDG/DGE 2018;
  DGE-Stellungnahme Speisesalz 2016.
- Sportziele: Jäger et al. 2017, ISSN Position Stand: Protein and Exercise (JISSN 14:20);
  Morton et al. 2018, Br J Sports Med 52:376–384; Helms, Aragon, Fitschen 2014, JISSN 11:20;
  Iraki et al. 2019, Sports 7(7):154.
- Testbilder für die Messung: Food-101 (Bossard et al., ECCV 2014) – nicht Teil der App.

Keine medizinische Beratung. Bei Erkrankungen, Essstörungen, Schwangerschaft oder starkem Abnehmen bitte
ärztlich bzw. diätologisch begleiten lassen.
