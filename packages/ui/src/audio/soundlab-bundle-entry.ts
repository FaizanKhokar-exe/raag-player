/** Entry used ONLY by the DSP measurement test (tests/e2e/soundlab-dsp.spec.ts) to load the chain into a bare Chromium page. */
export { createSoundLabChain } from './soundlab-chain.js';
export { PRESETS, sanitizeParams, needsChain, isIdentity } from './soundlab.js';
