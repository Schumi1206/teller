#!/bin/sh
# Lädt den CLIP-Bild-Encoder (int8-quantisiert, ONNX) nach models/clip-vision.onnx.
# Nur nötig, wenn du die App komplett selbst hostest und das Modell mitliefern willst.
# Ohne diese Datei lädt die App das Modell beim ersten Gebrauch direkt von Hugging Face
# und speichert es im Browser-Cache.
set -e
cd "$(dirname "$0")/.."
MODEL="${CLIP_MODEL:-Xenova/clip-vit-base-patch16}"
URL="https://huggingface.co/${MODEL}/resolve/main/onnx/vision_model_quantized.onnx"
mkdir -p models
echo "Lade $URL"
curl -L --fail --retry 3 -o models/clip-vision.onnx "$URL"
ls -lh models/clip-vision.onnx
