// Einstiegspunkt für den gebündelten Barcode-Leser (ZXing als WebAssembly) – für Browser ohne
// eingebaute Barcode-Erkennung (iPhone/Safari, Firefox). Erzeugen: npm run vendor-barcode
//   -> ../js/vendor/barcode-detector.mjs und ../js/vendor/zxing_reader.wasm
export { BarcodeDetector, prepareZXingModule } from 'barcode-detector/ponyfill';
