// Einstiegspunkt für das gebündelte Anthropic-SDK (Browser, ohne Build-Schritt in der App).
// Erzeugen: npm run vendor-sdk  ->  ../js/vendor/anthropic-sdk.mjs
export { default as Anthropic } from '@anthropic-ai/sdk';
export { betaJSONSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/beta/json-schema';
