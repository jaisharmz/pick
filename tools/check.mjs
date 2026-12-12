// Render every sound with its defaults and report length, level and render time.
// node tools/check.mjs [outDir]   writes one WAV per sound when outDir is given
import { createRequire } from "node:module";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const NG = require("../engine.js");
const outDir = process.argv[2];
if (outDir) mkdirSync(outDir, { recursive: true });
let bad = 0;
for (const s of NG.SOUNDS) {
  const t0 = performance.now();
  const r = NG.render(s.id, {});
  const ms = performance.now() - t0;
  let pk = 0, sum = 0, nan = 0;
  for (const v of r.data) { if (!Number.isFinite(v)) nan++; pk = Math.max(pk, Math.abs(v)); sum += v * v; }
  const rms = Math.sqrt(sum / r.data.length);
  const flag = nan || pk < 0.5 || rms < 0.01 || r.seconds > 20 ? "  <-- check" : "";
  if (flag) bad++;
  console.log(`${s.id.padEnd(12)} ${r.seconds.toFixed(2).padStart(6)} s  peak ${pk.toFixed(2)}  rms ${(20 * Math.log10(rms)).toFixed(1).padStart(6)} dB  ${ms.toFixed(0).padStart(5)} ms${flag}`);
  if (outDir) writeFileSync(join(outDir, s.id + ".wav"), NG.wav(r.data, r.sr));
}
for (const p of NG.PRESETS) {
  const code = NG.encodeTheme(p.slots);
  const back = NG.decodeTheme(code);
  if (JSON.stringify(Object.keys(back)) !== JSON.stringify(Object.keys(p.slots))) { console.log("theme round-trip failed", p.id); bad++; }
}
console.log(bad ? `${bad} problem(s)` : "all sounds rendered; themes round-trip");
process.exit(bad ? 1 : 0);
