#!/usr/bin/env node
// pick: the terminal board for Claude Code's sounds, voices and app themes, and the installer that renders a
// Night Guard theme to WAV files and plays them from Claude Code hooks.
// The page and this script share engine.js, so a theme code from the page sounds the same here.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, unlinkSync, readdirSync, statSync, openSync, closeSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir, platform, tmpdir } from "node:os";
import { join, dirname, extname, resolve, basename } from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const NG = require("./engine.js");

// The installed hooks carry this mark, and the speak skill finds them by it, so it keeps the name this repo had
// before it was pick (Dec 11).
const MARK = "# fnaf-sounds";
const HOME = process.env.FNAF_SOUNDS_HOME || homedir(); // tests point this at a scratch folder
const SOUND_DIR = join(HOME, ".claude", "sounds", "fnaf");
const MUTE_FILE = join(SOUND_DIR, "muted");
const VOLUMES_FILE = join(SOUND_DIR, "volumes"); // per-event gain, written by the speak skill
const BOARD_FILE = join(SOUND_DIR, "board.json"); // what the terminal soundboard has picked
const INSTALLED_FILE = join(SOUND_DIR, "installed.json"); // the spec of the live install, for other tools
const THEME_FILE = join(SOUND_DIR, "theme"); // its theme code, present only when a code can say it
const CLIPS_DIR = process.env.FNAF_CLIPS_DIR || join(homedir(), "Music", "fnaf-clips");
// The Claude app's themes (the themes mod in ~/Documents/claude-mods): its built catalog lists the scenes, the
// choice is one line every open session checks once a second, and the settings file holds the look, type and busy
// level with each type's own settings (teams, live games, Kalshi). pick's Themes shelf reads the catalog and writes the other two.
const MODS_DIR = process.env.CLAUDE_MODS_DIR || join(HOME, "Documents", "claude-mods");
const THEME_CATALOG = join(MODS_DIR, "themes", "catalog.json");
const THEME_CHOICE = join(MODS_DIR, ".themes-choice");
const THEME_SETTINGS = join(MODS_DIR, ".themes-settings.json");
const AUDIO_EXT = new Set([".wav", ".m4a", ".mp3", ".aif", ".aiff", ".caf", ".aac"]);

const USAGE = `pick: sounds, voices and themes for Claude Code

  pick [--clips dir] [--project] [--quiet]
      With no command, the terminal board: browse your clips (default ~/Music/fnaf-clips) and the
      synthesized sounds, preview them, put one on each event, and install.
  install [code|preset|board] [--spec file.json] [--project] [--use event=file] [--off event] [--max seconds]
      Render the theme's sounds to ${SOUND_DIR}
      and add one hook per event to ~/.claude/settings.json (or .claude/settings.json
      with --project). Hooks that are not ours are left alone.
  preview [code|preset]     Play each event's sound in order.
  play <sound> [knob=value ...]
  render <sound> [knob=value ...] [-o file.wav]
  list                      Every synthesized sound and its knobs.
  clips [--clips dir]       Your clip folder, by group.
  status [--json]           Which events play what, and whether sounds are muted.
                            --json prints { installed, code, slots, muted, files, volumes, duck }.
  mute | unmute             Silence the hooks without removing them.
  uninstall [--project]     Remove our hooks. The WAV files stay in ${SOUND_DIR}.

Presets: ${NG.PRESETS.map((p) => p.id).join(", ")} (default night1).
Events: ${NG.EVENTS.map((e) => `${e.key} (${e.hook})`).join(", ")}.
A theme code comes from the Install box on the Night Guard page.`;

// ---------- arguments ----------
function parseArgs(argv) {
  const out = { _: [], use: {}, off: [], project: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--project" || a === "-p") out.project = true;
    else if (a === "--use") {
      const [ev, ...rest] = String(argv[++i] || "").split("=");
      // zsh leaves ~ unexpanded after "=", so expand it here
      out.use[ev] = rest.join("=").replace(/^~(?=\/|$)/, homedir());
    } else if (a === "--max") out.max = parseFloat(argv[++i]);
    else if (a === "-o" || a === "--out") out.out = argv[++i];
    else if (a === "--clips") out.clips = String(argv[++i] || "").replace(/^~(?=\/|$)/, homedir());
    else if (a === "-h" || a === "--help") out.help = true;
    else if (a === "--json") out.json = true;
    else if (a === "--off") out.off.push(String(argv[++i] || ""));
    else if (a === "--quiet") out.quiet = true;
    else if (a === "--spec") out.spec = String(argv[++i] || "").replace(/^~(?=\/|$)/, homedir());
    else out._.push(a);
  }
  return out;
}
function knobs(pairs) {
  const p = {};
  for (const kv of pairs) {
    const [k, ...rest] = kv.split("=");
    const v = rest.join("=");
    p[k] = v !== "" && !isNaN(Number(v)) ? Number(v) : v;
  }
  return p;
}
function themeFrom(code) {
  try { return NG.decodeTheme(code || "night1"); }
  catch (e) { fail(`That theme code did not decode (${e.message}). Copy it again from the page, or use a preset: ${NG.PRESETS.map((p) => p.id).join(", ")}.`); }
}
function fail(msg) { console.error(msg); process.exit(1); }

// ---------- audio ----------
function player() {
  if (platform() === "darwin") return (f) => `afplay "${f}"`;
  if (platform() === "win32") return (f) => `powershell -c (New-Object Media.SoundPlayer '${f}').PlaySync()`;
  return (f) => f.includes("*") ? `paplay ${f} || aplay ${f}` : `paplay "${f}" || aplay "${f}"`;
}
function playNow(file) {
  const cmd = platform() === "darwin" ? ["afplay", [file]] : ["sh", ["-c", player()(file)]];
  spawnSync(cmd[0], cmd[1], { stdio: "ignore" });
}
function renderTo(file, id, params, max) {
  const r = NG.render(id, params || {}, { maxSeconds: max || 0 });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, NG.wav(r.data, r.sr));
  return r;
}

// ---------- settings.json ----------
function settingsPath(project) {
  return project ? join(process.cwd(), ".claude", "settings.json") : join(HOME, ".claude", "settings.json");
}
function readSettings(path) {
  if (!existsSync(path)) return { settings: {}, trailing: "\n", ascii: false };
  const text = readFileSync(path, "utf8");
  if (!text.trim()) return { settings: {}, trailing: "\n", ascii: false };
  // keep the file's own style: a trailing newline or not, and \u escapes if it had no raw non-ASCII
  try { return { settings: JSON.parse(text), trailing: text.endsWith("\n") ? "\n" : "", ascii: !/[^\x00-\x7f]/.test(text) }; }
  catch (e) { fail(`${path} is not valid JSON (${e.message}). Fix it first; nothing was changed.`); }
}
function writeSettings(path, settings, style) {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) copyFileSync(path, path + ".fnaf-backup");
  let text = JSON.stringify(settings, null, 2);
  if (style.ascii) text = text.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  writeFileSync(path, text + style.trailing);
}
const isOurs = (h) => h && typeof h.command === "string" && h.command.startsWith(MARK);
function stripOurs(settings) {
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== "object") return 0;
  let removed = 0;
  for (const ev of Object.keys(hooks)) {
    if (!Array.isArray(hooks[ev])) continue;
    const kept = [];
    for (const group of hooks[ev]) {
      if (!group || !Array.isArray(group.hooks)) { kept.push(group); continue; }
      const rest = group.hooks.filter((h) => !isOurs(h));
      removed += group.hooks.length - rest.length;
      if (rest.length) kept.push(Object.assign({}, group, { hooks: rest }));
    }
    if (kept.length) hooks[ev] = kept;
    else delete hooks[ev];
  }
  if (!Object.keys(hooks).length) delete settings.hooks;
  return removed;
}
// Each event's hook names a slot, "<sound dir>"/<event>.*, which the shell fills with whatever
// file is there when the event fires. Claude Code keeps the hooks a session started with, so a
// fixed command is what lets an install reach sessions that are already open: changing a sound
// swaps the file, and an empty slot plays nothing.
function slotPath(eventKey) { return `"${SOUND_DIR}"/${eventKey}.*`; }
function hookCommand(eventKey) {
  // Backgrounded with its output detached, so Claude Code never waits for a sound. On a Mac it
  // also skips the speak skill's child processes and asks that skill's sound-gain for the volume:
  // the effect's level under the voice, ducked to a tenth while a mic is recording. Without the
  // speak skill it reads fnaf/volumes, and without that it plays at 1.
  if (platform() === "darwin") {
    const gain = `"$("$HOME/.claude/skills/speak/bin/sound-gain" ${eventKey} 2>/dev/null || awk '$1=="${eventKey}"{print $2}' "${VOLUMES_FILE}" 2>/dev/null | grep . || echo 1)"`;
    return `${MARK} ${eventKey}\n[ -n "$CLAUDE_SPEAK_CHILD" ] || ( [ -f "${MUTE_FILE}" ] || afplay -v ${gain} ${slotPath(eventKey)} ) </dev/null >/dev/null 2>&1 &`;
  }
  return `${MARK} ${eventKey}\n( [ -f "${MUTE_FILE}" ] || ${player()(slotPath(eventKey))} ) </dev/null >/dev/null 2>&1 &`;
}
function slotFile(eventKey) {
  if (!existsSync(SOUND_DIR)) return null;
  const name = readdirSync(SOUND_DIR).find((n) => n.startsWith(eventKey + ".") && AUDIO_EXT.has(extname(n).toLowerCase()));
  return name ? join(SOUND_DIR, name) : null;
}
function ourEvents(settings) {
  const found = {};
  for (const e of NG.EVENTS) {
    for (const group of (settings.hooks && settings.hooks[e.hook]) || []) {
      for (const h of (group && group.hooks) || []) {
        if (isOurs(h)) found[e.key] = slotFile(e.key) || "off";
      }
    }
  }
  return found;
}

// ---------- commands ----------
function cmdList() {
  for (const game of [1, 2]) {
    console.log(`\nFNAF ${game}`);
    for (const s of NG.SOUNDS.filter((x) => x.game === game)) {
      console.log(`  ${s.id.padEnd(12)} ${s.name}. ${s.blurb}`);
      const own = NG.paramsOf(s.id).filter((d) => !NG.GLOBAL.some((g) => g.k === d.k));
      if (own.length) console.log(`  ${"".padEnd(12)} knobs: ${own.map((d) => d.options ? `${d.k}=${d.options.map((o) => o[0]).join("|")}` : d.text ? `${d.k}="notes"` : `${d.k}=${d.min}..${d.max}`).join("  ")}`);
    }
  }
  console.log(`\nEvery sound also takes: ${NG.GLOBAL.map((d) => `${d.k}=${d.min}..${d.max}`).join("  ")}`);
}

function cmdRender(args, andPlay) {
  const [id, ...rest] = args._.slice(1);
  if (!id || !NG.BY_ID[id]) fail(`Name a sound: ${NG.SOUNDS.map((s) => s.id).join(", ")}`);
  const file = args.out ? resolve(args.out) : join(tmpdir(), `fnaf-${id}.wav`);
  const r = renderTo(file, id, knobs(rest), args.max);
  console.log(`${NG.BY_ID[id].name}: ${r.seconds.toFixed(2)} s -> ${file}`);
  if (andPlay) playNow(file);
}

function cmdPreview(args) {
  const slots = themeFrom(args._[1]);
  for (const e of NG.EVENTS) {
    const slot = slots[e.key];
    if (!slot) { console.log(`${e.label.padEnd(7)} off`); continue; }
    const file = join(tmpdir(), `fnaf-preview-${e.key}.wav`);
    const r = renderTo(file, slot.id, slot.p, args.max);
    console.log(`${e.label.padEnd(7)} ${NG.BY_ID[slot.id].name} (${r.seconds.toFixed(1)} s)`);
    playNow(file);
  }
}

// A spec says what each event plays: { type: "synth", id, p }, { type: "file", path }, or nothing.
function specFromTheme(slots) {
  const spec = {};
  for (const e of NG.EVENTS) if (slots[e.key]) spec[e.key] = { type: "synth", id: slots[e.key].id, p: slots[e.key].p || {} };
  return spec;
}
function loadBoard() {
  try { const b = JSON.parse(readFileSync(BOARD_FILE, "utf8")); if (b && b.slots) return b.slots; } catch (e) { /* none yet */ }
  return null;
}
function loadStart() {
  // the board opens on what is installed; nothing it shows is kept until you press i
  const board = loadBoard(), rec = readInstalled();
  if (rec && rec.slots) {
    const slots = {};
    for (const e of NG.EVENTS) slots[e.key] = rec.slots[e.key] || null;
    return { slots, from: "installed" };
  }
  return board ? { slots: board, from: "board" } : null;
}
function saveBoard(slots) {
  mkdirSync(SOUND_DIR, { recursive: true });
  writeFileSync(BOARD_FILE, JSON.stringify({ v: 1, slots }, null, 2) + "\n");
}
// remove an event's earlier files, so a stale prompt.wav never sits next to a new prompt.m4a
function clearEventFiles(eventKey) {
  if (!existsSync(SOUND_DIR)) return;
  for (const name of readdirSync(SOUND_DIR)) {
    if (name.startsWith(eventKey + ".") && AUDIO_EXT.has(extname(name).toLowerCase())) unlinkSync(join(SOUND_DIR, name));
  }
}
// the speak skill sets each effect's gain from its measured loudness; re-measure after files change
function relevel() {
  const speak = join(homedir(), ".claude", "skills", "speak", "speak.mjs");
  if (HOME !== homedir() || !existsSync(speak)) return false;
  return spawnSync(process.execPath, [speak, "sounds", "level"], { stdio: "ignore", timeout: 120000 }).status === 0;
}
function installSpec(spec, opts) {
  opts = opts || {};
  for (const e of NG.EVENTS) {
    const slot = spec[e.key];
    if (slot && slot.type === "file" && !existsSync(slot.path)) throw new Error(`No such file for ${e.label}: ${slot.path}\nPick another clip, or give --use the path of an audio file you already have.`);
    if (slot && slot.type === "synth" && !NG.BY_ID[slot.id]) throw new Error(`Unknown sound for ${e.label}: ${slot.id}`);
  }
  const path = settingsPath(opts.project);
  const style = readSettings(path), settings = style.settings;
  const before = JSON.stringify(settings);
  stripOurs(settings);
  settings.hooks = settings.hooks || {};
  mkdirSync(SOUND_DIR, { recursive: true });
  const lines = [];
  for (const e of NG.EVENTS) {
    const slot = spec[e.key];
    clearEventFiles(e.key);
    let label = null;
    if (slot && slot.type === "file") {
      copyFileSync(slot.path, join(SOUND_DIR, e.key + (extname(slot.path).toLowerCase() || ".wav")));
      label = basename(slot.path);
    } else if (slot) {
      const r = renderTo(join(SOUND_DIR, e.key + ".wav"), slot.id, slot.p, opts.max);
      label = `${NG.BY_ID[slot.id].name} (${r.seconds.toFixed(1)} s)`;
    }
    // the hook stays even for an off event, so turning it back on later reaches open sessions too
    settings.hooks[e.hook] = settings.hooks[e.hook] || [];
    settings.hooks[e.hook].push({ hooks: [{ type: "command", command: hookCommand(e.key), timeout: 5 }] });
    lines.push({ event: e, label });
  }
  if (JSON.stringify(settings) !== before) writeSettings(path, settings, style);
  const code = recordInstall(spec, path);
  return { path, lines, code, leveled: relevel(), muted: existsSync(MUTE_FILE) };
}
// A theme code carries synthesized sounds only. When every event is synthesized (or off) the code
// goes in fnaf/theme; a spec with a clip has no code, and installed.json is the full record.
function themeCodeFor(spec) {
  const slots = {};
  for (const e of NG.EVENTS) {
    const slot = spec[e.key];
    if (slot && slot.type === "file") return null;
    if (slot) slots[e.key] = { id: slot.id, p: slot.p || {} };
  }
  return NG.encodeTheme(slots);
}
function recordInstall(spec, settingsFile) {
  const slots = {};
  for (const e of NG.EVENTS) slots[e.key] = spec[e.key] || null;
  const code = themeCodeFor(slots);
  writeFileSync(INSTALLED_FILE, JSON.stringify({ v: 1, settings: settingsFile, code, slots, at: new Date().toISOString() }, null, 2) + "\n");
  if (code) writeFileSync(THEME_FILE, code + "\n");
  else if (existsSync(THEME_FILE)) unlinkSync(THEME_FILE);
  return code;
}
function readInstalled() {
  try { return JSON.parse(readFileSync(INSTALLED_FILE, "utf8")); } catch (e) { return null; }
}

function cmdInstall(args) {
  for (const ev of Object.keys(args.use)) {
    if (!NG.EVENTS.some((e) => e.key === ev)) fail(`--use takes event=file, with event one of ${NG.EVENTS.map((e) => e.key).join(", ")}`);
    if (!existsSync(args.use[ev])) fail(`No such file: ${args.use[ev]}\n--use plays an audio file you already have (wav, mp3, m4a or aiff). Give it that file's path, for example --use ${ev}=~/Downloads/clip.mp3.`);
  }
  let spec;
  if (args.spec) {
    let raw;
    try { raw = JSON.parse(readFileSync(args.spec, "utf8")); } catch (e) { fail(`Could not read the spec in ${args.spec}: ${e.message}`); }
    spec = raw && raw.slots ? raw.slots : raw;
    for (const e of NG.EVENTS) {
      const slot = spec[e.key];
      if (slot && slot.type === "file") slot.path = resolve(String(slot.path).replace(/^~(?=\/|$)/, homedir()));
      else if (slot && slot.type !== "synth") fail(`${e.key} in the spec must be { "type": "synth", "id", "p" }, { "type": "file", "path" } or null.`);
    }
  } else if (args._[1] === "board") {
    spec = loadBoard();
    if (!spec) fail("Nothing picked yet. Run `pick` first, or install a preset such as night1.");
  } else spec = specFromTheme(themeFrom(args._[1]));
  for (const ev of Object.keys(args.use)) spec[ev] = { type: "file", path: resolve(args.use[ev]) };
  for (const ev of args.off) {
    if (!NG.EVENTS.some((e) => e.key === ev)) fail(`--off takes an event: ${NG.EVENTS.map((e) => e.key).join(", ")}`);
    spec[ev] = null;
  }
  let result;
  try { result = installSpec(spec, { project: args.project, max: args.max }); } catch (e) { fail(e.message); }
  console.log(`Theme -> ${result.path}`);
  for (const { event, label } of result.lines) console.log(`  ${event.label.padEnd(7)} ${label || "off"}`);
  console.log(`Saved. The previous file is at ${result.path}.fnaf-backup. New Claude Code sessions pick the hooks up.`);
  console.log(result.code ? `Theme code: ${result.code}` : `No theme code (a clip is on an event); the full spec is in ${INSTALLED_FILE}.`);
  if (result.leveled) console.log("Re-measured each sound's volume so it sits under the spoken voice.");
  if (result.muted) console.log("Sounds are muted right now; run `unmute` to hear them.");
}

function cmdClips(args) {
  const { scanClips } = BOARD;
  const dir = args.clips || CLIPS_DIR;
  const lib = scanClips(dir);
  if (!lib.items.length) { console.log(`No audio files in ${dir}.`); return; }
  console.log(`${lib.items.length} clips in ${dir}`);
  for (const g of lib.groups) console.log(`  ${g.label.padEnd(24)} ${String(g.count).padStart(4)}`);
}

// The spoken-reply voice belongs to the speak skill; the board reads and sets it through that
// skill's own commands: `speak.mjs voice` lists the voices, `speak.mjs voice <name>` switches and says a line.
const SPEAK = join(homedir(), ".claude", "skills", "speak", "speak.mjs");
// Läsa (~/Documents/lasa) reads audiobooks in the voice its settings file names, beside the audio.
const LASA_SETTINGS = join(process.env.LASA_AUDIO_ROOT || join(homedir(), "Library", "Application Support", "Lasa", "Audio"), "settings.json");
function readBookVoice() {
  try { return JSON.parse(readFileSync(LASA_SETTINGS, "utf8")).voice || "af_heart"; } catch (e) { return "af_heart"; }
}
function setBookVoice(id) {
  let saved = {};
  try { saved = JSON.parse(readFileSync(LASA_SETTINGS, "utf8")); } catch (e) { /* first time */ }
  mkdirSync(dirname(LASA_SETTINGS), { recursive: true });
  writeFileSync(LASA_SETTINGS, JSON.stringify(Object.assign(saved, { voice: id, updatedAt: new Date().toISOString() }), null, 2) + "\n");
  return id;
}
function readVoices() {
  if (!existsSync(SPEAK)) return null;
  const out = spawnSync(process.execPath, [SPEAK, "voice"], { encoding: "utf8", timeout: 10000 }).stdout || "";
  const fav = /favorites:\s*(.*)/.exec(out), all = /all Kokoro voices:\s*(.*)/.exec(out);
  if (!all) return null;
  const current = fav && /\[([a-z_]+)\]/.exec(fav[1]);
  return { all: all[1].trim().split(/\s+/), favorites: fav ? fav[1].trim().split(/\s+/).map((v) => v.replace(/[\[\]]/g, "")) : [], current: current ? current[1] : null };
}
// Each voice's sample lines (voice-lines.json), rendered by voice-samples.py on the speak skill's own
// Python, through both its tuned model and the original Kokoro, the way a real reply is said, so a key
// plays one at once instead of loading Kokoro (about 3 s). A line takes about 2 s to make, so pick asks
// for line 1 of the current and favorite voices ahead, the current voice's whole set, and the rest when
// you ask to hear them.
const SPEAK_PY = join(homedir(), ".local", "share", "speak", ".venv", "bin", "python");
const SAMPLER = join(dirname(fileURLToPath(import.meta.url)), "voice-samples.py");
const VOICE_LINES = join(dirname(fileURLToPath(import.meta.url)), "voice-lines.json");
const VOICE_CACHE = join(homedir(), ".cache", "fnaf-sounds", "voices"); // the old name, so the cache survived the rename
const SPEAK_MODELS = join(homedir(), ".local", "share", "speak", "models");
let sampling = null; // the background renderer while it runs, with the specs it was given
function voiceSpeed() {
  try { return Number(JSON.parse(readFileSync(join(homedir(), ".claude", "speak", "config.json"), "utf8")).speed) || 1.05; } catch (e) { return 1.05; }
}
function voiceLines() {
  try { return JSON.parse(readFileSync(VOICE_LINES, "utf8")).lines.map((l) => ({ label: l.label, text: l.text })); } catch (e) { return [{ label: "hello", text: "Hey, this is {name}." }]; }
}
// The samples live in a folder named for everything that shapes them: the models and voice files, the
// taught words, kokoro_say, the sampler and its lines, and the lines as speak will say them (so a new
// pronunciation, like SAAS as "sass", is heard). A change starts a fresh folder and the old one goes.
let printed = null; // the lines as speak says them, asked once per pick run (a voice named jai tests the name rule)
function spokenLines() {
  if (printed !== null) return printed;
  const texts = voiceLines().map((l) => l.text.replace("{name}", "jai"));
  const out = existsSync(SPEAK) ? spawnSync(process.execPath, [SPEAK, "spoken"], { input: JSON.stringify(texts), encoding: "utf8", timeout: 10000 }).stdout || "" : "";
  printed = out || JSON.stringify(texts);
  return printed;
}
let cacheSeen = null;
function sampleDir() {
  const files = [SAMPLER, VOICE_LINES, join(dirname(SPEAK), "kokoro_say.py"), join(homedir(), ".local", "share", "speak", "prosody-examples.json")];
  try { for (const f of readdirSync(SPEAK_MODELS)) files.push(join(SPEAK_MODELS, f)); } catch (e) { /* no models */ }
  const h = createHash("sha1");
  for (const f of files.sort()) { try { const st = statSync(f); h.update(`${f} ${st.size} ${st.mtimeMs}\n`); } catch (e) { h.update(`${f} -\n`); } }
  h.update(spokenLines());
  const dir = join(VOICE_CACHE, h.digest("hex").slice(0, 12));
  if (cacheSeen !== dir) { // once per change: clear out samples made for an older model
    cacheSeen = dir;
    try { for (const f of readdirSync(VOICE_CACHE)) if (join(VOICE_CACHE, f) !== dir) rmSync(join(VOICE_CACHE, f), { recursive: true, force: true }); } catch (e) { /* no cache yet */ }
  }
  return dir;
}
function voiceSample(id, speed, prosody, n) {
  const file = join(sampleDir(), `${id}@${Number(speed || voiceSpeed())}.${prosody === "original" ? "original" : "tuned"}.${n || 1}.wav`);
  return existsSync(file) ? file : null;
}
// render what is missing, in the order given: specs are "voice", "voice:N" or "voice:N:model". urgent puts
// these first, ahead of what an earlier run still had to do. false when this Mac has no Kokoro to render with.
function prepareVoices(specs, speed, urgent) {
  if (!existsSync(SPEAK_PY) || !existsSync(SAMPLER)) return false;
  speed = Number(speed || voiceSpeed());
  if (sampling) {
    if (!urgent) return true; // let the run going finish; it skips what exists
    const was = sampling; // restart with these first, then what it still had to do (it skips files made)
    sampling = null;
    try { process.kill(-was.pid); } catch (e) { /* already gone */ }
    if (was.speed === speed) specs = [...new Set(specs.concat(was.specs))];
  }
  const child = spawn("nice", ["-n", "10", SPEAK_PY, "-I", SAMPLER, sampleDir(), String(speed), ...specs], { stdio: "ignore", detached: true });
  sampling = Object.assign(child, { specs: specs.slice(), speed });
  child.on("exit", () => { if (sampling === child) sampling = null; });
  child.unref();
  return true;
}
// the speak skill's settings, one JSON line: speech, voice, speed, per-event levels, duck...
function readSpeak() {
  if (!existsSync(SPEAK)) return null;
  try { return JSON.parse(spawnSync(process.execPath, [SPEAK, "status", "--json"], { encoding: "utf8", timeout: 10000 }).stdout); } catch (e) { return null; }
}
// run speak commands one after another in a single background shell, so they finish even if pick quits
function speakRun(commands, done) {
  if (!existsSync(SPEAK) || !commands.length) return done && done();
  const q = (a) => "'" + String(a).replace(/'/g, "'\\''") + "'";
  const script = commands.map((args) => [process.execPath, SPEAK, ...args].map(q).join(" ")).join("; ");
  const child = spawn("sh", ["-c", script], { stdio: "ignore", detached: true });
  child.on("exit", () => done && done());
  child.unref();
}
// the gain an event's hook plays at now (its level under the voice), from fnaf/volumes
function eventGain(key) {
  try { for (const line of readFileSync(VOLUMES_FILE, "utf8").split("\n")) { const [k, v] = line.trim().split(/\s+/); if (k === key) return Number(v); } } catch (e) { /* none */ }
  return 1;
}
// Teaching a word: Jai records himself saying it in pick, and speak.mjs teach measures the take and
// rebuilds the voice model so every voice says it his way. Takes stay on this Mac.
const TEACH_DIR = join(homedir(), ".cache", "fnaf-sounds", "teach");
// the input macOS uses by default, by name: AVFoundation's device 0 is often a virtual one (Zoom's, here)
function micInput() {
  try {
    const items = JSON.parse(spawnSync("system_profiler", ["SPAudioDataType", "-json"], { encoding: "utf8", timeout: 10000 }).stdout).SPAudioDataType[0]._items;
    const dev = items.find((d) => d.coreaudio_default_audio_input_device === "spaudio_yes");
    if (dev) return `:${dev._name}`;
  } catch (e) { /* fall back to the device list */ }
  const list = spawnSync("ffmpeg", ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""], { encoding: "utf8", timeout: 10000 }).stderr || "";
  const audio = list.split("audio devices:")[1] || "";
  const names = [...audio.matchAll(/\[\d+\] (.+)/g)].map((m) => m[1].trim());
  const real = names.find((n) => !/zoom|virtual|blackhole|teams|loopback|soundflower/i.test(n));
  return `:${real || names[0] || "0"}`;
}
function recordTake(phrase, seconds, done) {
  mkdirSync(TEACH_DIR, { recursive: true });
  const file = join(TEACH_DIR, `${phrase.replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "word"}-${Date.now()}.wav`);
  const child = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "avfoundation", "-i", micInput(), "-t", String(seconds), "-ac", "1", "-ar", "24000", file], { stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  child.stderr.on("data", (d) => { err += d; });
  child.on("exit", (code) => done(code === 0 && existsSync(file) ? { file } : { error: err.trim().split("\n").pop() || `ffmpeg exited ${code}` }));
  child.on("error", (e) => done({ error: e.message }));
  return child;
}
// speak.mjs teach <phrase> <file>, detached so a rebuild finishes even if pick quits; done gets its last lines
function teach(phrase, file, done) {
  if (!existsSync(SPEAK)) return done && done(["The speak skill isn't installed, so there is nothing to teach."]);
  const log = join(TEACH_DIR, `teach-${Date.now()}.log`), fd = openSync(log, "w");
  const child = spawn(process.execPath, [SPEAK, "teach", phrase, file], { stdio: ["ignore", fd, fd], detached: true });
  closeSync(fd);
  child.on("exit", () => { let out = ""; try { out = readFileSync(log, "utf8"); } catch (e) { /* none */ } if (done) done(out.trim().split("\n").filter(Boolean).slice(-3)); });
  child.unref();
}
function setVoice(name, done, sync) {
  if (sync) { spawnSync(process.execPath, [SPEAK, "voice", name], { stdio: "ignore", timeout: 15000 }); return; }
  const child = spawn(process.execPath, [SPEAK, "voice", name], { stdio: "ignore" });
  child.on("exit", () => done && done(readVoices()));
}

function readThemes() {
  try {
    const catalog = JSON.parse(readFileSync(THEME_CATALOG, "utf8"));
    const chosen = existsSync(THEME_CHOICE) ? readFileSync(THEME_CHOICE, "utf8").trim() : "";
    const ids = catalog.choices.map((c) => c.id);
    return { rows: catalog.choices, current: ids.includes(chosen) ? chosen : catalog.default };
  } catch { return null; } // no themes mod here, or not built yet (node src/build.mjs in it)
}
function setTheme(id) { writeFileSync(THEME_CHOICE, `${id}\n`); return id; }
// every choice on the shelf goes in the settings file at once, one key at a time, keeping the rest (board.mjs merges it)
function readThemeSettings() { return BOARD.readThemeSettings(THEME_SETTINGS); }
function setThemeSetting(keys, value) { return BOARD.writeThemeSetting(THEME_SETTINGS, keys, value); }
// A league's teams for the team columns, from ESPN's public lists (the abbreviations the themes mod keys teams by):
// every team by name, and the conferences and divisions where ESPN has them (the US leagues; soccer has none). Kept a
// week in ~/.cache/fnaf-sounds/teams; offline, an old copy still serves.
const TEAMS_CACHE = join(homedir(), ".cache", "fnaf-sounds", "teams");
async function loadTeams(sport, league) {
  const file = join(TEAMS_CACHE, `${sport}-${league}.json`);
  let cached = null;
  try {
    const c = JSON.parse(readFileSync(file, "utf8"));
    if (c && Array.isArray(c.teams)) { cached = c; if (Date.now() - statSync(file).mtimeMs < 7 * 86400000) return c; } // an older list without groups is fetched again
  } catch (e) { /* none yet */ }
  try {
    const get = async (what) => (await fetch(`https://site.api.espn.com/apis/site/v2/sports/${sport}/${league}/${what}`, { signal: AbortSignal.timeout(8000) })).json();
    const [teams, groups] = await Promise.all([get("teams"), get("groups").catch(() => ({}))]);
    const data = {
      teams: teams.sports[0].leagues[0].teams.map(({ team }) => team).filter((t) => t.isActive !== false).map((t) => ({ abbr: t.abbreviation, name: t.displayName })).sort((a, b) => a.name.localeCompare(b.name)),
      groups: (groups.groups || []).filter((g) => (g.children || []).some((c) => (c.teams || []).length))
        .map((g) => ({ abbr: g.abbreviation || g.name, name: g.name, children: g.children.map((c) => ({ name: c.name, teams: (c.teams || []).map((t) => t.abbreviation) })) })),
    };
    mkdirSync(TEAMS_CACHE, { recursive: true });
    writeFileSync(file, JSON.stringify(data));
    return data;
  } catch (e) { if (cached) return cached; throw e; }
}

async function cmdPick(args) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) fail("pick needs an interactive terminal. Run it in Terminal, not through a pipe.");
  await BOARD.runBoard({
    NG, clipsDir: args.clips || CLIPS_DIR, soundDir: SOUND_DIR, muteFile: MUTE_FILE, project: args.project, quiet: args.quiet,
    loadBoard, loadStart, saveBoard, installSpec, renderTo, readVoices, setVoice, voiceSample, prepareVoices, voiceLines, readBookVoice, setBookVoice,
    readSpeak, speakRun, eventGain, slotFile, recordTake, teach, readThemes, setTheme, readThemeSettings, setThemeSetting, loadTeams,
  });
}

function cmdUninstall(args) {
  const path = settingsPath(args.project);
  const style = readSettings(path), settings = style.settings;
  const n = stripOurs(settings);
  if (!n) { console.log(`No Night Guard hooks in ${path}.`); return; }
  writeSettings(path, settings, style);
  const rec = readInstalled();
  if (rec && rec.settings === path) for (const f of [INSTALLED_FILE, THEME_FILE]) if (existsSync(f)) unlinkSync(f);
  console.log(`Removed ${n} hook(s) from ${path}. The WAV files stay in ${SOUND_DIR}.`);
}

function cmdStatusJson() {
  const installed = {}, files = {};
  for (const project of [false, true]) {
    const path = settingsPath(project);
    const found = existsSync(path) ? ourEvents(readSettings(path).settings) : {};
    installed[project ? "project" : "global"] = Object.keys(found).length ? path : null;
    if (!project) Object.assign(files, found);
  }
  const volumes = {};
  let duck = null; // the speak skill's factor for while a mic is recording
  try {
    for (const line of readFileSync(VOLUMES_FILE, "utf8").split("\n")) {
      const [k, v] = line.trim().split(/\s+/);
      if (k === "duck") duck = Number(v);
      else if (k && v && NG.EVENTS.some((e) => e.key === k)) volumes[k] = Number(v);
    }
  } catch (e) { /* no gains set */ }
  const rec = readInstalled();
  console.log(JSON.stringify({
    installed, code: rec ? rec.code : null, slots: rec ? rec.slots : null, at: rec ? rec.at : null,
    muted: existsSync(MUTE_FILE), files, volumes, duck, board: loadBoard(), soundDir: SOUND_DIR, clipsDir: CLIPS_DIR,
  }, null, 2));
}

function cmdStatus() {
  for (const project of [false, true]) {
    const path = settingsPath(project);
    if (!existsSync(path)) continue;
    const found = ourEvents(readSettings(path).settings);
    const keys = Object.keys(found);
    console.log(`${path}: ${keys.length ? "" : "no Night Guard hooks"}`);
    for (const e of NG.EVENTS) if (found[e.key]) console.log(`  ${e.label.padEnd(7)} ${found[e.key]}`);
  }
  console.log(existsSync(MUTE_FILE) ? "Muted." : "Not muted.");
}

function cmdMute(on) {
  if (on) { mkdirSync(SOUND_DIR, { recursive: true }); writeFileSync(MUTE_FILE, ""); console.log("Muted. The hooks stay; run `unmute` to hear them again."); }
  else { if (existsSync(MUTE_FILE)) unlinkSync(MUTE_FILE); console.log("Unmuted."); }
}

const BOARD = await import("./board.mjs");
const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];
if (!cmd || args.help) console.log(USAGE);
else if (cmd === "list") cmdList();
else if (cmd === "render") cmdRender(args, false);
else if (cmd === "play") cmdRender(args, true);
else if (cmd === "preview") cmdPreview(args);
else if (cmd === "install") cmdInstall(args);
else if (cmd === "pick" || cmd === "board") await cmdPick(args);
else if (cmd === "clips") cmdClips(args);
else if (cmd === "uninstall") cmdUninstall(args);
else if (cmd === "status") args.json ? cmdStatusJson() : cmdStatus();
else if (cmd === "mute") cmdMute(true);
else if (cmd === "unmute") cmdMute(false);
else fail(`Unknown command "${cmd}".\n\n${USAGE}`);
