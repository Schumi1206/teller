# Teller – Essen per Foto tracken

Mahlzeit fotografieren → die App schlägt das Gericht vor → du bestätigst und passt die Menge an →
Balken zeigen, wie weit du bei Energie, Protein, Kohlenhydraten, Fett, Ballaststoffen,
gesättigten Fettsäuren, Zucker und Salz für den Tag bist.

Daten bleiben auf dem Gerät: kein Konto, kein eigener Server. Fotos verlassen das Gerät nur, wenn du die
**Online-Analyse** einschaltest (dann gehen sie an Google Gemini bzw. – falls ausdrücklich gewählt – an Anthropic, siehe unten).

## Was die App kann

- **Online-Fotoanalyse, kostenlos mit Google Gemini** (Standard, sobald ein Schlüssel hinterlegt ist): Die KI
  erkennt die Komponenten auf dem Foto, schätzt die Mengen und wählt die Nährwerte aus der lokalen Datenbank;
  Markenprodukte schlägt die App in Open Food Facts nach. Nur wenn nichts passt, schätzt die KI die Werte
  (in der App als „KI-SCHÄTZUNG“ markiert). Ein Hinweisfeld („halbe Portion“, „ohne Sauce“) verfeinert das Ergebnis.
  Optional (kostenpflichtig) lässt sich stattdessen Claude von Anthropic verwenden.
- **Online-Produktsuche** (Open Food Facts): in der Suche „Online suchen“ oder einen Barcode (EAN) eintippen.
  Übernommene Produkte werden lokal gespeichert und sind danach auch offline in der Suche.
- **Barcode-Scanner mit der Kamera** (Suche → „Scannen“): EAN-13/EAN-8/UPC. Die Erkennung läuft auf dem Gerät –
  mit der eingebauten Barcode-Erkennung des Browsers (Chrome auf Android) bzw. mit ZXing als WebAssembly
  (iPhone/Safari, Firefox); das Kamerabild verlässt das Gerät nicht. Ein Treffer wird in Open Food Facts
  nachgeschlagen und direkt übernommen. Schon gespeicherte Produkte findet der Scanner auch offline.
  Unbekannte Barcodes lassen sich mit den Werten von der Packung als eigenes Produkt (mit Barcode) anlegen.
  Ersatzwege: „Foto vom Barcode“ und „Nummer eintippen“.
- **Foto-Erkennung auf dem Gerät** (Offline-Ersatz): CLIP ViT-B/16 (OpenAI, MIT-Lizenz) als int8-ONNX-Modell
  (84 MB) über ONNX Runtime Web (WASM). Zero-Shot-Vergleich mit 673 Gerichten/Lebensmitteln.
  Ca. 0,6–0,9 s pro Foto im Desktop-Chromium (gemessen); am Handy vermutlich langsamer (nicht gemessen).
- **Lernt mit**: Bestätigte Fotos werden lokal gespeichert. Sieht ein neues Foto einem früheren sehr ähnlich,
  schlägt die App diesen Eintrag inkl. Menge zur Übernahme vor.
- **Nährwerte**: Schweizer Nährwertdatenbank (1018 Lebensmittel, deutsch) + 25 zusammengesetzte Gerichte
  (z. B. Spaghetti Bolognese, Schnitzel, Kaiserschmarrn) als klar markierte **Rezept-Schätzung**.
  Rezepte lassen sich in Zutaten aufteilen und einzeln anpassen.
- **Suche mit regionalen Begriffen**: Topfen, Obers, Paradeiser, Hendl, Faschiertes, Erdäpfel, Palatschinken …
- **Eigene Lebensmittel** (z. B. Werte von der Verpackung).
- **Schneller eintragen**: Favoriten (☆), „Zuletzt gegessen“ (mit der zuletzt verwendeten Menge),
  ganze Mahlzeit wiederholen, gespeicherte Mahlzeit „nochmal eintragen (heute)“.
- **Kochfett-Knöpfe**: +1 EL Öl (≈ 12 ml), +1 TL Öl (≈ 4 ml), +1 EL Butter (≈ 15 g) – Schätzwerte; die App
  warnt, wenn ein Rezept das Bratfett schon enthält, und weist auf Einträge „ohne Zusatz von Fett“ hin.
- **Profil & Tagesbedarf** mit Balken; Ziele: Gewicht halten, Abnehmen, Zunehmen, Muskelaufbau,
  Fett ab & Muskeln auf, Muskeln definieren; eigene Zielwerte möglich.
- **Gewichtsverlauf** mit Bauchumfang: Tageswerte, 7-Tage-Schnitt, Trend (Regression über 3 Wochen) und
  Zielkorridor je Ziel (siehe unten). Die neueste Messung wird als Profilgewicht übernommen.
- **Verlauf** (14 Tage), **Sicherung** als JSON exportieren/importieren (inkl. Messungen und Favoriten).
- **Offline**: Service Worker cacht App, Datenbank, Laufzeit und Modell. Ohne Internet oder ohne Schlüssel
  nutzt die App automatisch die Erkennung auf dem Gerät.

## Online-Analyse einrichten

Die App ruft die KI direkt vom Browser aus auf – mit **deinem eigenen API-Schlüssel**. Es gibt keinen
Zwischenserver; der Schlüssel liegt nur im Speicher des Browsers auf deinem Gerät (localStorage) und ist
nicht im Export enthalten.

### Kostenlos: Google Gemini (Standard)

1. https://aistudio.google.com/apikey mit einem Google-Konto öffnen, den Bedingungen zustimmen.
2. „API-Schlüssel erstellen“, kopieren.
3. **Kein** Abrechnungskonto (Billing) verknüpfen und kein Guthaben kaufen. Laut Google-Doku braucht das
   kostenpflichtige Kontingent ein verknüpftes Abrechnungskonto mit Vorauszahlung; ohne das gibt es nur das
   Gratis-Kontingent. Ist es aufgebraucht, lehnt die API Anfragen ab (die App meldet das).
4. In der App: *Profil → Bilderkennung → Dienst „Google Gemini – kostenlos“* → Schlüssel einfügen → „Speichern“.
   Die App prüft dabei, ob dein Konto ein Gratis-Kontingent hat (das entscheidet Google automatisch).

Pro Foto stellt die App **eine** Anfrage: Foto + Namensliste der Nährwertdatenbank (≈ 41.000 Zeichen) →
JSON mit Komponenten, Mengen und gewählten Datenbank-Einträgen. Markenprodukte sucht die App danach selbst in
Open Food Facts. „Automatisch“ wählt das neueste stabile Flash-Modell und weicht auf ein anderes aus, wenn für
ein Modell kein Gratis-Kontingent (mehr) da ist. Wie viele Anfragen pro Tag gratis sind, legt Google fest
(je Modell und Konto, in AI Studio sichtbar); die Zahlen ändern sich immer wieder.

**Datenschutz Gemini:** Foto (verkleinert), Hinweistext und die Namensliste der Datenbank gehen an Google.
Laut den Gemini-API-Zusatzbedingungen gelten für Nutzer im EWR, in der Schweiz und in Großbritannien die
Datenregeln der kostenpflichtigen Dienste auch für das Gratis-Kontingent (keine Verwendung zur
Produktverbesserung); in anderen Regionen darf Google Gratis-Inhalte dafür nutzen und von Menschen prüfen lassen.
Dieselben Bedingungen sagen auch, dass man API-Clients für Nutzer im EWR, in der Schweiz und in Großbritannien
nur mit kostenpflichtigen Diensten anbieten darf. Ob das für eine private App gilt, in der jede Person ihren
eigenen Schlüssel verwendet, ist unklar (wird im Google-Forum diskutiert). Das ist keine Rechtsberatung.

### Optional, kostenpflichtig: Claude (Anthropic)

1. Konto in der Claude Console anlegen: https://platform.claude.com
2. Unter *Billing* Guthaben kaufen (Mindestbetrag laut Anthropic 5 US-$; die API hat kein Gratis-Kontingent).
3. Unter *Spend limits* (https://platform.claude.com/spending/spend-limits) ein **monatliches Ausgabenlimit** setzen (empfohlen, z. B. 5 $).
4. Unter *API Keys* einen Schlüssel erzeugen (beginnt mit `sk-ant-`).
5. In der App: *Profil → Bilderkennung → Dienst „Claude – kostenpflichtig“* → Schlüssel einfügen → „Speichern“. Modell wählen.

**Kosten pro Foto (Schätzung, nicht gemessen mit echter API):** Opus 5.5 ca. 5–10 Cent, Sonnet 5.5 ca. 2–5 Cent,
Haiku 5.5 unter 1 Cent. Grundlage: Listenpreise (pro 1 Mio. Token: Opus 5.5 $4 Eingabe / $20 Ausgabe,
Sonnet 5.5 $2 / $10, Haiku 5.5 $0,10 / $0,50), Foto auf 1280 px verkleinert (≈ 1.000–2.100 Bild-Token),
1–4 Runden mit Werkzeugaufrufen. Die App zeigt nach jeder Analyse die tatsächlich angefallenen Kosten
(aus der Token-Abrechnung der Antwort) und den Monatsverbrauch; maßgeblich ist die Abrechnung in der Console.

**Datenschutz Claude:** Bei der Online-Analyse gehen das Foto (verkleinert) und dein Hinweistext an Anthropic,
Suchbegriffe bzw. Barcodes von Markenprodukten an Open Food Facts. Profil, Tagebuch und Gewicht werden nicht übertragen. Wer das nicht möchte, stellt im Profil auf „Nur offline“.

**Sicherheit:** Ein API-Schlüssel im Browser ist für eine persönliche App auf dem eigenen Gerät vertretbar,
aber nicht für eine App, die andere mit deinem Schlüssel nutzen. Gib das Gerät bzw. den Browser-Speicher
nicht weiter; bei Verdacht den Schlüssel in der Console löschen. Das Ausgabenlimit begrenzt den möglichen Schaden.

## Aufschlüsselung & Flüssigkeit

- **Balken antippen** (Energie, Nährstoffe, Mikronährstoffe, Flüssigkeit): Liste der Lebensmittel des Tages –
  und eingenommener Nahrungsergänzung – mit Menge und Anteil an der Summe; Posten ohne Angabe werden genannt.
- **Flüssigkeit**: Summe des Wassergehalts aller Speisen und Getränke (Spalte „Wasser“ der Schweizer
  Nährwertdatenbank, 1 g ≈ 1 ml). Bei Getränken ohne Angabe (z. B. Open-Food-Facts-Produkte): 100 ml minus
  Nährstoffe (Schätzung). Sollwert nach **EFSA 2010**: angemessene Gesamtwasserzufuhr aus Getränken *und*
  Lebensmitteln 2,5 l (Männer) bzw. 2,0 l (Frauen) bei gemäßigter Temperatur und mittlerer Aktivität; im Profil
  überschreibbar. Schnellknöpfe „＋ Glas Wasser 250 ml“ / „＋ Flasche 500 ml“ legen einen Eintrag „Wasser“ an.

## Menge: Portionen oder Stück

Jede Komponente lässt sich in **Portionen** (½, 1, 2 oder mit −/+ in halben Schritten, beliebige Zahl eintippbar)
oder in **Stück** zählen (−/+ je ein Stück). Grundlage bleibt immer die Grammzahl.
- Erkennt die KI zählbare Lebensmittel (z. B. 5 Erdbeeren), übernimmt sie Stückzahl und Gewicht pro Stück.
- Beim Umschalten auf „Stück“ setzt die App ein typisches Stückgewicht ein (eigene **Schätzwerte**, z. B. Erdbeere
  12 g, Ei 55 g, Apfel 150 g). Ist keins hinterlegt, gilt die aktuelle Menge als 1 Stück – praktisch, wenn man nur
  ein Stück fotografiert und dann mit „+“ erhöht. Das Gewicht pro Stück ist änderbar.

## Open Food Facts

Produktdaten (Markenprodukte, Barcodes) kommen aus der offenen Datenbank Open Food Facts (Lizenz ODbL).
Die Werte werden von Freiwilligen eingetragen und sind **nicht amtlich geprüft**. Die App prüft deshalb die
Energie gegen kJ und gegen die Nährstoffe (4/4/9 kcal pro g Protein/Kohlenhydrate/Fett) und markiert
widersprüchliche Produkte mit „⚠ Werte prüfen“. Beispiel: Red Bull (EAN 90162602) ist dort mit 463 kcal
eingetragen, die kJ-Angabe (194 kJ ≈ 46 kcal) passt aber zum Zuckergehalt – die App verwendet 46 kcal.
Bei wichtigen Werten lieber mit der Packung vergleichen.

## Wie genau ist das? (ehrlich)

**Online-Analyse (Gemini bzw. Claude):** Dafür gibt es in diesem Projekt **keine eigene Messung** – es lag beim
Bauen kein API-Schlüssel vor, getestet wurde nur der Ablauf mit nachgestellten Antworten. Wie gut Erkennung und
Mengenschätzung mit echten Fotos sind, zeigt erst die Nutzung. Mengen aus einem Foto bleiben grundsätzlich
Schätzungen (Teller, Besteck und Verpackungen helfen als Größenvergleich).

**Offline-Erkennung (CLIP):**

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

### Mikronährstoffe (einklappbarer Bereich auf „Heute“)

Mindestmengen für Erwachsene nach DGE/ÖGE, im Profil einzeln überschreibbar. Werte kommen aus der Schweizer
Nährwertdatenbank; KI-Schätzungen und die meisten Open-Food-Facts-Produkte liefern keine Mikronährstoffe
(Balken zeigt dann „Werte teils unbekannt“).

| Nährstoff | Männer | Frauen | Hinweis |
|---|---|---|---|
| Magnesium | 350 mg | 300 mg | Schätzwert (Fassung 2021, 25–<51 J.), hier für alle Erwachsenen |
| Zink | 14 mg | 8 mg | mittlere Phytatzufuhr (2019); niedrig 11/7, hoch 16/10 mg |
| Vitamin D | 20 µg | 20 µg | Schätzwert bei **fehlender** Eigensynthese – Hauptquelle ist Sonnenlicht |
| Calcium | 1000 mg | 1000 mg | |
| Eisen | 11 mg | 16 mg (bis 50 J.), 14 mg (ab 51) | Neufassung 2023 |
| Jod | 150 µg | 150 µg | Neufassung 2025 (vorher 200/180 µg) |
| Vitamin B12 | 4,0 µg | 4,0 µg | Schätzwert |
| Folat | 300 µg | 300 µg | Folat-Äquivalente |

**Nahrungsergänzung** (Profil → „Nahrungsergänzung“): Präparate einmal mit Menge pro Tag oder pro Woche anlegen
(Wochenpräparate werden auf 7 Tage verteilt). Ab dem Anlegetag zählen sie jeden Tag automatisch zu den
Mikronährstoffen; einzelne Tage lassen sich auf „Heute“ abwählen. Dosisänderungen gelten ab dem Tag der Änderung,
vergangene Tage behalten die alte Dosis. Omega-3 (EPA + DHA) und Vitamin K2 werden nur aus Präparaten summiert und
ohne Balken angezeigt. Höchstmengen prüft die App nicht.
Mit „📷 Per Foto“ liest Gemini (kostenlos, eigener Schlüssel nötig) Name, Verzehrempfehlung und die Mengen pro
Tagesdosis vom Etikett und füllt das Formular vor; gespeichert wird erst nach Prüfung durch dich.

„Divers/keine Angabe“: Mittel aus beiden Werten. Omega-3 und Vitamin K2 fehlen bewusst: Die Datenbank führt nur
mehrfach ungesättigte Fettsäuren gesamt bzw. kein K2, und für K2 gibt es keinen eigenen Referenzwert (EFSA 2017).

Mifflin-St Jeor gilt als genaueste der gängigen Formeln (Frankenfield et al. 2005), weicht individuell aber oft um ±10 % ab.
Alle Ziele lassen sich im Profil überschreiben.

### Sportziele (nur mit regelmäßigem Krafttraining sinnvoll)

| Ziel | Energie | Protein | Fett | Kohlenhydrate |
|---|---|---|---|---|
| Muskelaufbau | Bedarf **+10 %** (Empfehlung 10–20 % Überschuss, Zunahme ca. 0,25–0,5 % des Körpergewichts pro Woche – Iraki et al. 2019) | **1,6 g/kg** Körpergewicht (Morton et al. 2018: darüber im Mittel kein zusätzlicher Zuwachs; ISSN 2017: 1,4–2,0 g/kg) | 30 % | Rest der Energie |
| Fett ab & Muskeln auf | Bedarf **−10 %** (kleines Defizit; laut Meta-Analyse Murphy & Koehler bremst ein Defizit den Muskelzuwachs, ab ca. 500 kcal/Tag stark – Schwelle umstritten) | **2,0 g/kg** | 25 % | Rest der Energie |
| Muskeln definieren | Bedarf **−15 %** (Ziel: 0,5–1 % des Körpergewichts pro Woche abnehmen – Helms et al. 2014; −15 % liegt grob am unteren Ende) | **2,0 g/kg** Körpergewicht (Näherung für 2,3–3,1 g/kg *fettfreie* Masse – Helms et al. 2014, ISSN 2017; bei starkem Übergewicht zu hoch) | 25 % (Empfehlung 15–30 %) | Rest der Energie |

Die konkreten Zahlen (+10 %, −10 %, −15 %, 2,0 g/kg) sind von der App gewählte Punkte innerhalb der Studienbereiche, keine
offiziellen Empfehlungen einer Fachgesellschaft. Ballaststoffe, gesättigte Fettsäuren, Zucker und Salz bleiben wie oben.

### Zielkorridor für den Gewichtsverlauf (Trend pro Woche)

| Ziel | Korridor | Grundlage |
|---|---|---|
| Abnehmen | −0,5 bis −1 kg | NHS/NICE |
| Gewicht halten | ±0,25 % | App-Annahme |
| Zunehmen | +0,25 bis +0,5 % | Orientierung wie Muskelaufbau |
| Muskelaufbau | +0,25 bis +0,5 % | Iraki et al. 2019 |
| Fett ab & Muskeln auf | 0 bis −0,5 % | **eigene Ableitung** aus Murphy & Koehler, Garthe et al. 2011 (0,7 %/Woche: Muskelmasse +2 %, 1,4 %: kein Zuwachs; kleine Studie), Helms et al. 2014 |
| Muskeln definieren | −0,5 bis −1 % | Helms et al. 2014 |

Bewertung: im Korridor = ✓; langsamer, aber in die richtige Richtung = neutraler Hinweis; schneller oder in die
falsche Richtung = Warnung. Der Trend braucht mind. 4 Messungen über mind. 7 Tage. Rekomposition zeigt die Waage
schlecht – deshalb Bauchumfang und Kraftwerte mitbeobachten.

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
js/online.js                     Einstellungen Online-Analyse; Claude (Werkzeuge: Datenbank, Open Food Facts)
js/gemini.js                     Online-Analyse mit Google Gemini (Gratis-Kontingent), Modellwahl, Fehler
js/off.js                        Open-Food-Facts-Abfragen, Plausibilitätsprüfung
js/scanner.js                    Barcode-Scanner (Kamera, Foto, eingebaute Erkennung oder ZXing)
js/vendor/barcode-detector.mjs   barcode-detector + zxing-wasm, gebündelt (MIT; npm run vendor-barcode)
js/vendor/zxing_reader.wasm      ZXing-C++ als WebAssembly (Apache-2.0), wird nur ohne eingebaute Erkennung geladen
js/vendor/anthropic-sdk.mjs      Anthropic TypeScript SDK, gebündelt (Apache-2.0; npm run vendor-sdk)
js/store.js                      IndexedDB / localStorage, Export/Import
js/body.js                       Gewichtstrend, 7-Tage-Schnitt, Zielkorridor
js/chart.js                      Gewichtsdiagramm (SVG)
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
- Online-Analyse (kostenlos): Gemini API von Google. Preise/Gratis-Kontingent: https://ai.google.dev/gemini-api/docs/pricing,
  Abrechnung: https://ai.google.dev/gemini-api/docs/billing, Bedingungen: https://ai.google.dev/gemini-api/terms
- Online-Analyse (optional, kostenpflichtig): Claude-API von Anthropic über das Anthropic TypeScript SDK (Apache-2.0).
  Preise: https://platform.claude.com/docs/en/about-claude/pricing
- Barcode-Erkennung: barcode-detector und zxing-wasm (beide Ze-Zheng Wu, MIT) mit ZXing-C++ (Apache-2.0).
- Produktdaten: Open Food Facts (https://world.openfoodfacts.org), Datenbank unter ODbL, Inhalte unter DbCL.
- Referenzwerte: DGE/ÖGE-Referenzwerte für die Nährstoffzufuhr; Konsensuspapier Zucker DAG/DDG/DGE 2018;
  DGE-Stellungnahme Speisesalz 2016.
- Sportziele: Jäger et al. 2017, ISSN Position Stand: Protein and Exercise (JISSN 14:20);
  Morton et al. 2018, Br J Sports Med 52:376–384; Helms, Aragon, Fitschen 2014, JISSN 11:20;
  Iraki et al. 2019, Sports 7(7):154; Murphy & Koehler, Scand J Med Sci Sports (Meta-Analyse Energiedefizit
  und Muskelzuwachs); Garthe et al. 2011, Int J Sport Nutr Exerc Metab; Barakat et al. 2020, Strength Cond J 42(5):7–21;
  NHS/NICE (0,5–1 kg pro Woche).
- Testbilder für die Messung: Food-101 (Bossard et al., ECCV 2014) – nicht Teil der App.

Keine medizinische Beratung. Bei Erkrankungen, Essstörungen, Schwangerschaft oder starkem Abnehmen bitte
ärztlich bzw. diätologisch begleiten lassen.
