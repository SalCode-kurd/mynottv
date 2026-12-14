// AES-256-GCM key for site/data/*.json. Same key the published data was sealed with.
// Public on purpose: this build decrypts locally, so it has to be here. See lib/cipher.js.
export const URL_KEY_HEX = "5f7aa720705094b10de432429999a13c245c5e6fefe378be86e3add5b9e2f404";
