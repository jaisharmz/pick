// The terminal soundboard. It lists the audio files in your clips folder next to the
// synthesized sounds, previews them, puts one on each Claude Code event, and installs.
// Run it with: pick (or node pick.mjs pick)
import { readdirSync, statSync, openSync, readSync, closeSync, readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, renameSync } from "node:fs";
import { join, extname, basename } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import readline from "node:readline";

const AUDIO_EXT = new Set([".wav", ".m4a", ".mp3", ".aif", ".aiff", ".caf", ".aac"]);
// file-name prefixes and the shelf each one goes on, in the order the shelves are shown
const GROUPS = [
  ["call", "Phone calls"], ["hello", "Hello"], ["ring", "Rings"], ["rings", "Rings"], ["radio", "Radio"],
  ["fnaf1", "FNAF 1"], ["fnaf2", "FNAF 2"], ["fnaf3", "FNAF 3"], ["fnaf4", "FNAF 4"],
  ["sl", "Sister Location"], ["ffps", "Pizzeria Simulator"], ["ucn", "Ultimate Custom Night"],
  ["hw", "Help Wanted"], ["ar", "AR"], ["sb", "Security Breach"], ["sfx", "Sound effects"],
];
const GROUP_LABEL = Object.fromEntries(GROUPS);
const GROUP_ORDER = [...new Set(GROUPS.map((g) => g[1]))];
const SYNTH = "Synthesized";
const VOICES = "Voices"; // the spoken-reply voice, from the speak skill
const ACCENT = { a: "American", b: "British" }, GENDER = { f: "female", m: "male" };
const TEACH = "Teach"; // record a word the way Jai says it, and teach the voices
const TAKE_SECONDS = 3;
const SETTINGS = "Settings"; // how things play: levels, the drop while you talk, voice speed, speech
const THEMES = "Themes"; // the Claude app's look, from the themes mod's catalog; picking one applies it at once
// The Themes shelf is four steps: the appearance, the theme type (with how busy), that type's own settings when it
// has any, then the scene. Values are spelled as the themes mod's .themes-settings.json spells them (its src/SETTINGS.md).
const LOOKS = ["system", "light", "dark"], BUSY_LEVELS = [0, 1, 2, 3, 4, 5];
const LOOK_ROWS = [
  { kind: "themelook", group: THEMES, id: "system", name: "system", blurb: "only the scenes that follow the computer's light or dark themselves" },
  { kind: "themelook", group: THEMES, id: "light", name: "light", blurb: "light scenes, and the ones that can show either, shown light" },
  { kind: "themelook", group: THEMES, id: "dark", name: "dark", blurb: "dark scenes, and the ones that can show either, shown dark" },
];
const BUSY_ROW = { kind: "themebusy", group: THEMES, id: "busy", name: "Busy", blurb: "1 barely moves, 5 always has something happening; lists only that level" };
// Settings that belong to one scene, keyed by scene id the way the settings file keys them: each sport's teams and live
// game (ESPN's sport, and its league unless the file names one), and the Kalshi scene's format. A type gets the
// settings step when one of its listed scenes is here, so the step follows the scenes, whatever the type is called.
const SPORT_LEAGUE = { football: "nfl", basketball: "nba", baseball: "mlb", soccer: "eng.1" };
const KALSHI_FORMATS = ["chart", "board", "ticker", "field"];
const specKind = (id) => SPORT_LEAGUE[id] ? "sport" : id === "kalshi" ? "kalshi" : null;
const clampTo = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));
const NONE = { kind: "none", name: "No sound", group: "", seconds: null, blurb: "Put this on an event with 1 to 4 and that event plays nothing." };
const PREVIEW_GAIN = "0.6"; // previews play a little under full volume; some clips are screams
const SPARK = "▁▂▃▄▅▆▇█";

// ---------- reading the clips folder ----------
function wavHeader(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    const b = Buffer.alloc(8192), n = readSync(fd, b, 0, b.length, 0);
    if (n < 12 || b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") return null;
    const h = {};
    let o = 12;
    while (o + 8 <= n) {
      const id = b.toString("ascii", o, o + 4), size = b.readUInt32LE(o + 4);
      if (id === "fmt ") {
        h.format = b.readUInt16LE(o + 8); h.channels = b.readUInt16LE(o + 10); h.rate = b.readUInt32LE(o + 12);
        h.byteRate = b.readUInt32LE(o + 16); h.bits = b.readUInt16LE(o + 22);
        if (h.format === 0xfffe && size >= 26) h.format = b.readUInt16LE(o + 32); // extensible: the real code sits in the GUID
      }
      if (id === "data") {
        h.dataOffset = o + 8;
        h.dataSize = Math.min(size, statSync(path).size - h.dataOffset); // streamed WAVs can claim 4 GB
        return h.byteRate ? h : null;
      }
      o += 8 + size + (size & 1);
    }
  } catch (e) { /* unreadable: treat as unknown */ } finally { if (fd !== undefined) closeSync(fd); }
  return null;
}
function wavSeconds(path) { const h = wavHeader(path); return h ? h.dataSize / h.byteRate : undefined; }

// loudest sample in each of n slices of a WAV, scaled 0..1, for the little level strip
function wavPeaks(path, n) {
  const h = wavHeader(path);
  if (!h || !(h.format === 1 || h.format === 3) || ![16, 24, 32].includes(h.bits)) return null;
  const buf = readFileSync(path), step = h.bits / 8, frame = step * h.channels;
  const frames = Math.floor(h.dataSize / frame), out = new Array(n).fill(0);
  if (!frames) return null;
  const read = (o) => h.format === 3 ? buf.readFloatLE(o) : h.bits === 16 ? buf.readInt16LE(o) / 32768 : h.bits === 24 ? buf.readIntLE(o, 3) / 8388608 : buf.readInt32LE(o) / 2147483648;
  const stride = Math.max(1, Math.floor(frames / 4000)); // a few thousand frames is plenty for 30 cells
  for (let f = 0; f < frames; f += stride) {
    const v = Math.abs(read(h.dataOffset + f * frame)), k = Math.min(n - 1, Math.floor((f / frames) * n));
    if (v > out[k]) out[k] = v;
  }
  return out;
}
function samplePeaks(data, n) {
  const out = new Array(n).fill(0);
  for (let i = 0; i < data.length; i += 8) { const k = Math.min(n - 1, Math.floor((i / data.length) * n)), v = Math.abs(data[i]); if (v > out[k]) out[k] = v; }
  return out;
}
function probeSeconds(path) {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path], { encoding: "utf8", timeout: 10000 });
  const v = parseFloat(r.stdout);
  return isFinite(v) ? v : null;
}

const rank = (label) => { const k = GROUP_ORDER.indexOf(label); return k >= 0 ? k : label === "Other" ? 999 : 500; };
export function scanClips(dir) {
  let names = [];
  try { names = readdirSync(dir); } catch (e) { return { dir, items: [], groups: [] }; }
  const items = [];
  for (const file of names) {
    if (file.startsWith(".")) continue;
    const ext = extname(file).toLowerCase();
    if (!AUDIO_EXT.has(ext)) continue;
    const path = join(dir, file);
    let st;
    try { st = statSync(path); } catch (e) { continue; }
    if (!st.isFile()) continue;
    const name = file.slice(0, -ext.length), m = /^([a-z0-9]+)[-_]/i.exec(name);
    items.push({ kind: "clip", name, file, path, ext, prefix: m ? m[1].toLowerCase() : "", seconds: ext === ".wav" ? wavSeconds(path) : undefined });
  }
  // a known prefix gets its shelf name; an unknown one with 3+ files keeps its own; the rest are Other
  const counts = {};
  for (const i of items) counts[i.prefix] = (counts[i.prefix] || 0) + 1;
  for (const i of items) i.group = GROUP_LABEL[i.prefix] || (i.prefix && counts[i.prefix] >= 3 ? i.prefix : "Other");
  items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const sizes = {};
  for (const i of items) sizes[i.group] = (sizes[i.group] || 0) + 1;
  const groups = Object.keys(sizes).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map((label) => ({ label, count: sizes[label] }));
  return { dir, items, groups };
}

// ---------- state ----------
function presetSpec(NG, id) {
  const pr = NG.PRESETS.find((p) => p.id === id), spec = {};
  for (const e of NG.EVENTS) { const s = pr.slots[e.key]; spec[e.key] = s ? { type: "synth", id: s.id, p: s.p || {} } : null; }
  return spec;
}
export function createState(deps, lib) {
  const NG = deps.NG;
  const synth = NG.SOUNDS.map((s) => ({ kind: "synth", id: s.id, name: s.name, group: SYNTH, blurb: s.blurb }));
  const sp = deps.readSpeak ? deps.readSpeak() : null; // the speak skill's settings, when it is installed
  // the voice list comes with those settings; made voices (from its registry) carry their own label
  const v = sp && sp.voices ? { all: sp.voices, favorites: sp.favorites || [], current: sp.voice } : (deps.readVoices ? deps.readVoices() : null);
  const made = (sp && sp.extraVoices) || {};
  const voices = v ? v.all.map((id) => ({ kind: "voice", id, name: id.split("_")[1], group: VOICES, favorite: v.favorites.includes(id), made: !!made[id],
    blurb: made[id] && made[id].label ? made[id].label : `${ACCENT[id[0]] || ""} ${GENDER[id[1]] || ""}`.trim() })) : [];
  const start = deps.loadStart ? deps.loadStart() : (deps.loadBoard() ? { slots: deps.loadBoard(), from: "board" } : null);
  const saved = start && start.slots;
  const themes = deps.readThemes ? deps.readThemes() : null; // null until the themes mod has written its catalog
  const S = {
    deps, lib, items: lib.items.concat(synth, voices), groups: ["All"].concat(lib.groups.map((g) => g.label), [SYNTH], voices.length ? [VOICES] : [], sp ? [TEACH] : [], themes ? [THEMES] : [], [SETTINGS]),
    theme: themes ? themes.current : null,
    themeRows: themes ? themes.rows.map((t) => ({ kind: "theme", id: t.id, name: t.name, group: THEMES, blurb: t.blurb, theme: t.theme, busy: t.busy, looks: t.looks })) : [],
    voice: (sp && sp.voice) || (v ? v.current : null),
    // the voice Läsa reads audiobooks in (its settings file), set with b on the Voices shelf
    bookVoice: deps.readBookVoice ? deps.readBookVoice() : null,
    cfg: sp ? { speed: sp.speed, levels: Object.assign({}, sp.levels), duck: sp.duckDb, speech: sp.speech, prosody: sp.prosody === "original" ? "original" : "tuned" } : null,
    // the sample lines each voice can say (1 to 6 on the Voices shelf), and the one keys play
    lines: (deps.voiceLines && deps.voiceLines()) || [{ label: "hello" }], sample: 0,
    ranges: { speed: (sp && sp.speedRange) || [0.7, 1.6], level: (sp && sp.levelRange) || [-40, 0], duck: [-40, 0] },
    allQuiet: !!(sp && sp.muted), knobs: {}, knob: null,
    teach: { phrase: "hey", take: null, seconds: null, state: "idle", output: [], taught: (sp && sp.taught) || [] }, editing: false,
    gi: 0, sel: 0, top: 0, listRows: 10, query: "", searching: false,
    slots: saved || presetSpec(NG, "night1"), playing: null, muted: existsSync(deps.muteFile), quit: false, installed: false,
    msg: "",
  };
  // the Themes steps: each theme type once, in catalog order; the settings file as last read or written (teams, live
  // games, Kalshi); the look, type and busy level it holds; the step on screen; the sport whose teams step 3 shows
  S.themeTypes = [...new Set(S.themeRows.map((t) => t.theme).filter(Boolean))];
  S.themeSaved = themes && deps.readThemeSettings ? deps.readThemeSettings() : {};
  S.themeView = themeView(S.themeSaved, S.themeTypes);
  S.themeStep = "look"; S.themeSport = null; S.teamLists = {};
  // launch: how things were when pick opened (r goes back to it). base: what is installed now.
  for (const slot of Object.values(S.slots)) if (slot && slot.type === "synth") S.knobs[slot.id] = clone(slot.p || {});
  S.launch = clone({ slots: S.slots, voice: S.voice, cfg: S.cfg });
  S.base = clone(S.launch);
  const where = lib.items.length ? `${lib.items.length} clips from ${lib.dir.replace(process.env.HOME || "\0", "~")}` : `No clips in ${lib.dir}; showing the synthesized sounds`;
  S.msg = !start ? `${where}. Starting from the Night 1 preset.` : start.from === "installed" ? `${where}. Starting from what is installed now.` : where;
  return S;
}
const clone = (x) => JSON.parse(JSON.stringify(x));
export const dirty = (S) => JSON.stringify(S.slots) !== JSON.stringify(S.base.slots) || S.voice !== S.base.voice || JSON.stringify(S.cfg) !== JSON.stringify(S.base.cfg)
  || !!(S.teach && S.teach.take && S.teach.state === "take");
// the Teach shelf: the word, the take, sending it, then what has been taught
function teachRows(S) {
  const rows = [{ kind: "teach", id: "phrase", name: "Word", group: TEACH, blurb: "The word or short phrase to teach. Enter to change it." },
    { kind: "teach", id: "take", name: "Your recording", group: TEACH, blurb: `r (or Enter here) records ${TAKE_SECONDS} seconds from your microphone; Space plays it back.` },
    { kind: "teach", id: "send", name: "Teach it", group: TEACH, blurb: "Press i: the speak skill measures your take and teaches every voice to say it your way." }];
  for (const w of S.teach.taught) rows.push({ kind: "teach", id: `taught:${w.phrase}`, name: `taught: ${w.phrase}`, group: TEACH, phrase: w.phrase, learned: w.learned, blurb: w.learned ? "The voices say this your way." : "Your take is stored; the voice model hasn't learned it yet." });
  return rows;
}
// the Settings shelf's rows; the speak skill's rows appear only when it is installed
function settingRows(S) {
  const NG = S.deps.NG, rows = [], row = (id, name, extra) => rows.push(Object.assign({ kind: "setting", id, name, group: SETTINGS }, extra || {}));
  if (S.cfg) {
    for (const e of NG.EVENTS) row(`level:${e.key}`, `${e.label} level`, { event: e.key, blurb: `How loud the ${e.label} sound is against the spoken voice. Stop pressing and you hear it.` });
    row("all", "All four levels", { blurb: "Moves every event's level together." });
    row("duck", "While you talk", { blurb: "How far the sounds drop while a mic is recording, so they don't talk over you." });
    row("speed", "Voice speed", { blurb: "How fast spoken replies talk. Stop pressing and the voice says hi at that speed." });
    row("prosody", "Voice model", { blurb: "Tuned: the speak skill's adjusted Kokoro (questions rise, calmer pitch, your taught words). Original: stock Kokoro. o on Voices flips it too." });
    row("speech", "Spoken replies", { blurb: "Speak in every session, or only in sessions where you ran /speak on." });
  }
  row("effects", "Sound effects", { blurb: "Mutes the four event sounds right away (the m key does the same)." });
  if (S.cfg) row("quiet", "Everything", { blurb: "Quiets spoken replies and sound effects together right away, like typing shh." });
  return rows;
}
// The themes mod's .themes-settings.json (src/SETTINGS.md in the mod). A missing or broken file reads as {}. A write
// reads the file again, sets or removes the one key it is given (["teams", "football", "home"]) and keeps the rest,
// and goes through a temporary file, so the sessions watching it never read half of one.
export function readThemeSettings(path) {
  try { const s = JSON.parse(readFileSync(path, "utf8")); return s && typeof s === "object" && !Array.isArray(s) ? s : {}; } catch (e) { return {}; }
}
function setAt(obj, keys, value) {
  let at = obj;
  for (const k of keys.slice(0, -1)) { if (!at[k] || typeof at[k] !== "object" || Array.isArray(at[k])) at[k] = {}; at = at[k]; }
  if (value === undefined) delete at[keys[keys.length - 1]]; else at[keys[keys.length - 1]] = value;
  return obj;
}
export function writeThemeSetting(path, keys, value) {
  const s = setAt(readThemeSettings(path), keys, value), tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n");
  renameSync(tmp, path);
  return s;
}
// look, type and busy from the settings file; a value the mod would not know reads as its default
function themeView(saved, types) {
  const s = saved || {};
  return { look: LOOKS.includes(s.look) ? s.look : "system", type: types.includes(s.type) ? s.type : "", busy: BUSY_LEVELS.includes(s.busy) ? s.busy : 0 };
}
// A scene is listed when it fits the look, is of the type and is at the busy level; Off always is. System lists only
// scenes that follow the computer themselves (looks has light and dark), and light or dark lists the scenes made for
// it and the two-way ones, as the app's own picker does.
export function themeShows(row, view) {
  if (row.id === "off") return true;
  const looks = row.looks || ["light", "dark"]; // a scene with no scheme of its own shows in either, as the mod's build says
  const fits = view.look === "system" ? looks.includes("light") && looks.includes("dark") : looks.includes(view.look);
  return fits && (!view.type || row.theme === view.type) && (!view.busy || row.busy === view.busy);
}
const themeScenes = (S) => S.themeRows.filter((t) => themeShows(t, S.themeView));
const busyDots = (n) => n ? "•".repeat(n) + "·".repeat(5 - n) : "";
const shortName = (t) => t.theme && t.name.startsWith(`${t.theme}: `) ? t.name.slice(t.theme.length + 2) : t.name;
// step 2: every type with scenes at the chosen look and busy level, with how many, after All types
function themeTypeRows(S) {
  const V = S.themeView, at = S.themeRows.filter((t) => t.id !== "off" && themeShows(t, { look: V.look, type: "", busy: V.busy }));
  const rows = [{ kind: "themetype", group: THEMES, id: "", name: "All types", scenes: at }];
  for (const type of S.themeTypes) { const scenes = at.filter((t) => t.theme === type); if (scenes.length) rows.push({ kind: "themetype", group: THEMES, id: type, name: type, scenes }); }
  return rows;
}
// step 3: the chosen type's listed scenes that have settings of their own, the one shown, and its rows
const specScenes = (S) => S.themeView.type ? themeScenes(S).filter((t) => specKind(t.id)) : [];
const specScene = (S) => { const all = specScenes(S); return all.find((t) => t.id === S.themeSport) || all[0] || null; };
function specRows(S) {
  const all = specScenes(S), cur = specScene(S), row = (id, name, blurb) => ({ kind: "themespec", group: THEMES, id, name, blurb });
  if (!cur) return [];
  const rows = all.length > 1 ? [row("which", all.every((t) => specKind(t.id) === "sport") ? "Sport" : "Scene", "whose settings these are; - and + switch, Enter goes on to the scenes")] : [];
  if (specKind(cur.id) === "sport") rows.push(row("home", "Home", "the home side's colors and name, from ESPN's teams; scene's own is the scene's default"),
    row("away", "Away", "the away side's colors and name, from ESPN's teams"), row("live", "Game", "the scene's own simulated game, or a real game of one of the two teams, live"));
  else rows.push(row("format", "Format", "how the Kalshi scene shows its market; the market itself is picked in the app's theme picker"));
  return rows;
}
const league = (S, sport) => (sport === "soccer" && S.themeSaved.teams && S.themeSaved.teams.soccer && S.themeSaved.teams.soccer.league) || SPORT_LEAGUE[sport];
const teamsOf = (S, sport) => S.teamLists[`${sport}/${league(S, sport)}`];
const sideOf = (S, sport, side) => S.themeSaved.teams && S.themeSaved.teams[sport] ? S.themeSaved.teams[sport][side] : undefined;
const liveOf = (S, sport) => S.themeSaved.live ? S.themeSaved.live[sport] : undefined;
const formatOf = (S) => (S.themeSaved.kalshi && KALSHI_FORMATS.includes(S.themeSaved.kalshi.format) && S.themeSaved.kalshi.format) || "chart";
// a step whose rows would be empty (a type with no settings) is passed over
const themeStepOf = (S) => S.themeStep === "spec" && !specRows(S).length ? "scene" : S.themeStep;
function themeList(S) {
  const step = themeStepOf(S);
  return step === "look" ? LOOK_ROWS : step === "type" ? [BUSY_ROW].concat(themeTypeRows(S)) : step === "spec" ? specRows(S) : themeScenes(S);
}
const knobDefs = (S, id) => S.deps.NG.paramsOf(id).filter((d) => !d.text);
export function visible(S) {
  const g = S.groups[S.gi], q = S.query.trim().toLowerCase();
  if (S.knob) return knobDefs(S, S.knob.id);
  if (g === SETTINGS) return settingRows(S);
  if (g === TEACH) return teachRows(S);
  if (g === THEMES) return themeList(S);
  const none = g !== VOICES && (!q || "no sound none off silent".includes(q)) ? [NONE] : [];
  return none.concat(S.items.filter((i) => (g === "All" ? i.kind !== "voice" : i.group === g) && (!q || i.name.toLowerCase().includes(q) || i.group.toLowerCase().includes(q))));
}
const sameSlot = (slot, item) => item.kind === "none" ? !slot : slot && (item.kind === "clip" ? slot.type === "file" && slot.path === item.path : slot.type === "synth" && slot.id === item.id);
const slotName = (NG, slot) => !slot ? null : slot.type === "file" ? basename(slot.path) : `${NG.BY_ID[slot.id] ? NG.BY_ID[slot.id].name : slot.id} (synth)`;
function clamp(S) {
  const n = visible(S).length;
  S.sel = Math.max(0, Math.min(S.sel, n - 1));
  if (S.sel < S.top) S.top = S.sel;
  if (S.sel >= S.top + S.listRows) S.top = S.sel - S.listRows + 1;
  S.top = Math.max(0, Math.min(S.top, Math.max(0, n - S.listRows)));
}

// ---------- keys ----------
export function handleKey(S, str, key, io) {
  key = key || {};
  const NG = S.deps.NG;
  if (key.ctrl && key.name === "c") { S.quit = true; S.discard = dirty(S); return; }
  if (S.editing) {
    const T = S.teach;
    if (key.name === "return" || key.name === "enter") { S.editing = false; T.phrase = T.phrase.trim() || "hey"; S.msg = `The word is "${T.phrase}". Press r to record it.`; }
    else if (key.name === "escape") { S.editing = false; T.phrase = T.draft; S.msg = "Kept the word as it was."; }
    else if (key.name === "backspace") T.phrase = T.phrase.slice(0, -1);
    else if (str && str.length === 1 && str >= " " && !key.ctrl && !key.meta && T.phrase.length < 40) T.phrase += str;
    return;
  }
  if (S.searching) {
    if (key.name === "return" || key.name === "enter") S.searching = false;
    else if (key.name === "escape") { S.searching = false; S.query = ""; }
    else if (key.name === "backspace") S.query = S.query.slice(0, -1);
    else if (key.name === "up" || key.name === "down") { S.searching = false; return handleKey(S, str, key, io); }
    else if (str && str.length === 1 && str >= " " && !key.ctrl && !key.meta) { S.query += str; S.sel = 0; S.top = 0; }
    clamp(S);
    return;
  }
  const name = key.name || str;
  // the knob panel for one synthesized sound takes the movement and change keys while it is open
  if (S.knob) {
    const defs = knobDefs(S, S.knob.id), synth = S.items.find((i) => i.kind === "synth" && i.id === S.knob.id);
    if (name === "escape" || str === "t") { S.knob = null; S.sel = S.knob0 || 0; S.msg = "Knobs closed."; clamp(S); return; }
    if (name === "up" || str === "k") { S.sel--; clamp(S); return; }
    if (name === "down" || str === "j") { S.sel++; clamp(S); return; }
    if (str === "-" || str === "_" || str === "+" || str === "=") { turnKnob(S, defs[S.sel], str === "-" || str === "_" ? -1 : 1, io, synth); clamp(S); return; }
    if (name === "return" || name === "enter" || name === "space") { io.play(synth); S.msg = `Playing ${synth.name} with these knobs.`; return; }
  }
  const list = visible(S), item = list[S.sel];
  if (name !== "q") S.confirmQuit = false;
  if (S.groups[S.gi] === TEACH && item) {
    const T = S.teach, enter = name === "return" || name === "enter";
    if (enter && item.id === "phrase") { S.editing = true; T.draft = T.phrase; S.msg = "Type the word, then Enter. Esc keeps the old one."; return; }
    if (str === "r" || (enter && item.id === "take")) {
      if (T.state === "recording") return;
      T.state = "recording"; T.take = null; T.seconds = null;
      S.msg = `Recording ${TAKE_SECONDS} seconds: say "${T.phrase}" now.`;
      io.record(T.phrase);
      return;
    }
    if (name === "space" || (enter && (item.id === "send" || item.id.startsWith("taught:")))) {
      if (item.id.startsWith("taught:") && enter) { S.msg = item.blurb; return; }
      if (T.take) { io.playTake(T.take); S.msg = "Playing your take."; } else S.msg = "Nothing recorded yet. Press r and say it.";
      return;
    }
  }
  // the Themes shelf applies at once, apart from the sounds, and takes Enter, numbers, -/+ and Backspace for its steps
  if (S.groups[S.gi] === THEMES && themeKey(S, str, name, key, item, list, io)) { clamp(S); return; }
  if (name === "q") {
    if (dirty(S) && !S.confirmQuit) { S.confirmQuit = true; S.msg = "Your changes aren't installed. Press q again to quit without them, i to install, or r to reset."; }
    else { S.quit = true; S.discard = dirty(S); }
  }
  else if (str === "/") { S.searching = true; S.msg = "Type to filter; Enter keeps it, Esc clears it."; }
  else if (name === "escape") { if (S.query) { S.query = ""; S.msg = "Filter cleared."; } }
  else if (name === "up" || str === "k") S.sel--;
  else if (name === "down" || str === "j") S.sel++;
  else if (name === "pageup") S.sel -= S.listRows;
  else if (name === "pagedown") S.sel += S.listRows;
  else if (name === "home" || str === "g") S.sel = 0;
  else if (name === "end" || str === "G") S.sel = list.length - 1;
  else if (name === "left" || str === "h" || (name === "tab" && key.shift)) { S.gi = (S.gi + S.groups.length - 1) % S.groups.length; S.sel = 0; S.top = 0; if (S.groups[S.gi] === THEMES) S.sel = themeCursor(S, S.theme); }
  else if (name === "right" || str === "l" || name === "tab") { S.gi = (S.gi + 1) % S.groups.length; S.sel = 0; S.top = 0; if (S.groups[S.gi] === THEMES) S.sel = themeCursor(S, S.theme); }
  else if (item && item.kind === "setting" && (str === "-" || str === "_" || str === "+" || str === "=")) changeSetting(S, item, str === "-" || str === "_" ? -1 : 1, io);
  else if (item && item.kind === "setting" && (name === "return" || name === "enter" || name === "space")) changeSetting(S, item, 0, io);
  else if (str === "t" && !S.knob) {
    if (!item || item.kind !== "synth") S.msg = "Knobs are for the synthesized sounds. Pick one on the Synthesized shelf, then press t.";
    else { S.knob0 = S.sel; S.knob = { id: item.id }; S.sel = 0; S.top = 0; S.msg = `Knobs for ${item.name}: -/+ changes the highlighted one, Enter plays it, Esc closes.`; }
  }
  else if ((name === "return" || name === "enter" || name === "space") && item && item.kind === "voice") hearVoice(S, item, io);
  else if (item && item.kind === "voice" && /^[1-9]$/.test(str || "") && Number(str) <= S.lines.length) { S.sample = Number(str) - 1; hearVoice(S, item, io); }
  else if (item && item.kind === "voice" && str === "b") {
    if (!S.deps.setBookVoice) S.msg = "Läsa isn't set up here, so there is no book voice to set.";
    else {
      S.bookVoice = S.deps.setBookVoice(item.id);
      const line = S.lines.findIndex((l) => l.label === "book") + 1;
      S.msg = `Läsa reads new books in ${item.name} now (spoken replies unchanged).${line ? ` ${line} plays a book line.` : ""} lasa listen --voice ${item.id} switches a started book.`;
    }
  }
  else if (item && item.kind === "voice" && str === "o" && S.cfg) { S.cfg.prosody = S.cfg.prosody === "original" ? "tuned" : "original"; hearVoice(S, item, io); }
  else if (item && item.kind === "voice" && str === "a") {
    S.voice = item.id;
    const how = io.previewAll ? io.previewAll(item) : "none";
    S.msg = how === "now" ? `${item.name}: all ${S.lines.length} samples, ${modelName(S)} model. s stops.` : how === "soon" ? `Making ${item.name}'s ${S.lines.length} samples (about 2 s each), then playing them...` : "No Kokoro to make samples with.";
  } else if ((name === "return" || name === "enter" || name === "space") && item && item.kind === "none") {
    S.msg = "No sound has nothing to play. Press 1 to 4 to turn that event off.";
  } else if (name === "return" || name === "enter" || name === "space") {
    if (!item) return;
    if (S.playing && S.playing.item === item) { io.stop(); S.msg = "Stopped."; }
    else { io.play(item); S.msg = `Playing ${item.name}`; }
  } else if (/^[1-4]$/.test(str || "")) {
    if (!item) return;
    if (item.kind === "voice") { S.msg = "That's a voice, not an event sound. Press i to use it for replies, or b for Läsa's books."; clamp(S); return; }
    if (item.kind === "none") {
      const e = NG.EVENTS[Number(str) - 1];
      S.slots[e.key] = null;
      S.msg = `${e.label} plays nothing now. Press i to install.`;
      clamp(S); return;
    }
    const e = NG.EVENTS[Number(str) - 1];
    if (sameSlot(S.slots[e.key], item)) { S.slots[e.key] = null; S.msg = `${e.label} is off now.`; }
    else {
      S.slots[e.key] = item.kind === "clip" ? { type: "file", path: item.path } : { type: "synth", id: item.id, p: clone(S.knobs[item.id] || {}) };
      S.msg = `${e.label} plays ${item.name}. Press i to install.`;
    }

  } else if (str === "p") { io.playTheme(); S.msg = "Playing the theme: Prompt, Alert, Done, Reply."; }
  else if (str === "s") { io.stop(); S.msg = "Stopped."; }
  else if (str === "i") {
    try {
      const r = io.install(S.slots);
      const on = r.lines.filter((l) => l.label).map((l) => l.event.label).join(", ") || "nothing";
      const res = io.applySettings(S.base, { voice: S.voice, cfg: S.cfg });
      if (res && res.to) { S.voice = res.to.voice; S.cfg = res.to.cfg; }
      const left = res && res.skipped && res.skipped.length ? ` Left ${res.skipped.join(", ")} as changed elsewhere while pick was open.` : "";
      let taught = "";
      if (S.teach.take && S.teach.state === "take") {
        S.teach.state = "learning"; S.teach.output = [];
        io.teach(S.teach.phrase, S.teach.take);
        taught = ` Teaching "${S.teach.phrase}" now; a rebuild can take a minute.`;
      }
      S.installed = true; S.base = clone({ slots: S.slots, voice: S.voice, cfg: S.cfg });
      S.msg = `Installed (${on}). Every session plays it from the next event, open ones too.${left}${taught}${r.muted ? " Hooks are muted; press m." : ""}`;
    } catch (err) { S.msg = `Not installed: ${String(err.message || err).split("\n")[0]}`; }
  } else if (str === "m") { S.muted = io.setMuted(!S.muted); S.msg = S.muted ? "Hooks muted. Nothing plays until you press m again." : "Hooks unmuted."; }
  else if (str === "R" || (str === "r" && S.groups[S.gi] !== TEACH)) {
    const was = clone(S.launch), reinstall = JSON.stringify(S.base.slots) !== JSON.stringify(was.slots);
    S.slots = was.slots; S.voice = was.voice; S.cfg = was.cfg; S.knob = null;
    if (S.teach.state === "take") { S.teach.take = null; S.teach.seconds = null; S.teach.state = "idle"; }
    S.knobs = {}; for (const slot of Object.values(S.slots)) if (slot && slot.type === "synth") S.knobs[slot.id] = clone(slot.p || {});
    if (S.base.voice !== was.voice || JSON.stringify(S.base.cfg) !== JSON.stringify(was.cfg)) {
      const res = io.applySettings(S.base, { voice: was.voice, cfg: was.cfg });
      if (res && res.to) { S.voice = res.to.voice; S.cfg = res.to.cfg; }
      S.base.voice = S.voice; S.base.cfg = clone(S.cfg);
    }
    if (reinstall) {
      try { io.install(S.slots); S.base = clone(was); S.msg = "Back to how it was when you opened pick, and reinstalled, so every session has it again."; }
      catch (err) { S.msg = `Reset the board, but could not reinstall: ${String(err.message || err).split("\n")[0]}`; }
    } else S.msg = "Back to how it was when you opened pick. Nothing had been installed, so nothing else changed.";
  }
  clamp(S);
}

const modelName = (S) => (S.cfg && S.cfg.prosody === "original" ? "original" : "tuned");
const sampleName = (S) => `sample ${S.sample + 1} (${S.lines[S.sample].label}), ${modelName(S)} model`;
// Enter, 1-5 or o on a voice: hear that sample in that model, and hold the voice until i
function hearVoice(S, item, io) {
  S.voice = item.id;
  const how = io.previewVoice(item);
  if (how === "now") S.msg = `${item.name}, ${sampleName(S)}. 1-${S.lines.length} other lines, o ${modelName(S) === "tuned" ? "original" : "tuned"} model, i use it.`;
  else if (how === "soon") S.msg = `Making ${item.name}'s ${sampleName(S)} (about 2 s)...`;
  else { io.applyVoice(item.id); S.base.voice = item.id; S.msg = `Spoken replies now use ${item.name}.`; }
}

// -/+ on a Settings row (d is -1 or 1), or Enter (d is 0)
function changeSetting(S, row, d, io) {
  const R = S.ranges, c = S.cfg;
  if (row.id.startsWith("level:")) {
    if (d) c.levels[row.event] = clampTo(c.levels[row.event] + d, R.level);
    io.later("level", () => io.previewLevel(row.event), d ? 600 : 0);
    S.msg = `${row.name} ${c.levels[row.event]} dB against the voice. Press i to keep it.`;
  } else if (row.id === "all") {
    if (!d) { S.msg = "Use - and + to move all four levels."; return; }
    for (const k of Object.keys(c.levels)) c.levels[k] = clampTo(c.levels[k] + d, R.level);
    S.msg = `All four levels ${d > 0 ? "up" : "down"} 1 dB. Press i to keep it.`;
  } else if (row.id === "duck") {
    if (d) c.duck = clampTo(c.duck + d, R.duck);
    S.msg = `While a mic records, the sounds drop ${-c.duck} dB. Press i to keep it.`;
  } else if (row.id === "speed") {
    if (d) c.speed = Math.round(clampTo(c.speed + 0.05 * d, R.speed) * 100) / 100;
    io.later("speed", () => io.previewSpeed(), d ? 600 : 0);
    S.msg = `Voice speed ${c.speed.toFixed(2)}x. Press i to keep it.`;
  } else if (row.id === "prosody") {
    c.prosody = c.prosody === "original" ? "tuned" : "original";
    io.later("speed", () => io.previewSpeed(), 0);
    S.msg = `Spoken replies through the ${c.prosody} model. Press i to keep it.`;
  } else if (row.id === "speech") {
    c.speech = c.speech === "always" ? "per-session" : "always";
    S.msg = c.speech === "always" ? "Spoken replies in every session. Press i to keep it." : "Spoken replies only where you ran /speak on. Press i to keep it.";
  } else if (row.id === "effects") {
    S.muted = io.setMuted(!S.muted);
    S.msg = S.muted ? "Sound effects muted, right now." : "Sound effects back on.";
  } else if (row.id === "quiet") {
    S.allQuiet = !S.allQuiet; io.speak([S.allQuiet ? "quiet" : "loud"]);
    S.msg = S.allQuiet ? "Everything quiet, right now: no speech, no sound effects." : "Speech and sound effects are back.";
  }
}
// ---------- the Themes steps ----------
const countText = (n) => `${n} scene${n === 1 ? "" : "s"}`;
// where the cursor lands on a step: the saved look, the saved type, the first setting, or the scene named by focus
function themeCursor(S, focus) {
  const step = themeStepOf(S), list = themeList(S);
  const k = step === "look" ? list.findIndex((r) => r.id === S.themeView.look) : step === "type" ? list.findIndex((r) => r.kind === "themetype" && r.id === S.themeView.type)
    : step === "spec" ? 0 : list.findIndex((r) => r.id === focus);
  return k >= 0 ? k : step === "type" ? 1 : 0;
}
function goStep(S, step, focus) { S.themeStep = step; S.top = 0; S.sel = themeCursor(S, focus); }
// one key of the settings file, written at once; the board then shows the file as written, other writers' keys included
function saveTheme(S, keys, value) {
  try { S.themeSaved = S.deps.setThemeSetting ? S.deps.setThemeSetting(keys, value) : setAt(S.themeSaved, keys, value); return ""; }
  catch (err) { setAt(S.themeSaved, keys, value); return ` Not saved: ${String(err.message || err).split("\n")[0]}`; }
}
// ESPN's teams for the sport on screen in step 3, asked for once; until they come the team rows say so
function wantTeams(S, io) {
  const cur = specScene(S);
  if (!cur || specKind(cur.id) !== "sport") return;
  const k = `${cur.id}/${league(S, cur.id)}`;
  if (S.teamLists[k] !== undefined) return;
  if (!io.loadTeams) { S.teamLists[k] = "failed"; return; }
  S.teamLists[k] = "loading";
  io.loadTeams(cur.id, league(S, cur.id), (list) => { S.teamLists[k] = Array.isArray(list) && list.length ? list : "failed"; });
}
// A key on the Themes shelf. Enter or a number goes forward a step (and on the last step applies the scene), -/+
// changes the busy level or a setting, Backspace or left goes back one step. Returns whether the key was the shelf's.
function themeKey(S, str, name, key, item, list, io) {
  const step = themeStepOf(S), V = S.themeView, enter = name === "return" || name === "enter" || name === "space";
  const num = /^[1-9]$/.test(str || "") ? Number(str) : 0, d = str === "-" || str === "_" ? -1 : str === "+" || str === "=" ? 1 : 0;
  if (name === "backspace" || ((name === "left" || str === "h") && step !== "look")) {
    if (step === "look") { S.msg = "This is the first step. ← goes to the shelf before this one."; return true; }
    const to = step === "type" ? "look" : step === "spec" || !specRows(S).length ? "type" : "spec";
    goStep(S, to, null);
    S.msg = to === "look" ? "Back to the appearance." : to === "type" ? "Back to the type." : "Back to the type's settings.";
    return true;
  }
  if (step === "look") {
    const pick = enter ? item : num && num <= LOOK_ROWS.length ? LOOK_ROWS[num - 1] : null;
    if (pick) {
      V.look = pick.id;
      const kept = saveTheme(S, ["look"], V.look);
      goStep(S, "type");
      S.msg = `${V.look === "system" ? "Look: system. Only scenes that follow the computer's light or dark are listed." : `Look: ${V.look}. A scene that can show either shows ${V.look} now.`} Now the type.${kept}`;
    }
    return enter || !!num || !!d;
  }
  if (step === "type") {
    if (item && item.kind === "themebusy" && (d || enter)) {
      const k = BUSY_LEVELS.indexOf(V.busy);
      V.busy = BUSY_LEVELS[(k + (d || 1) + BUSY_LEVELS.length) % BUSY_LEVELS.length];
      const kept = saveTheme(S, ["busy"], V.busy), types = themeTypeRows(S);
      S.msg = `Busy: ${V.busy || "any"}. ${countText(types[0].scenes.length)} in ${types.length - 1} type${types.length === 2 ? "" : "s"}.${kept}`;
      return true;
    }
    const pick = enter ? item : num ? list.filter((r) => r.kind === "themetype")[num - 1] : null;
    if (pick && pick.kind === "themetype") {
      V.type = pick.id;
      const kept = saveTheme(S, ["type"], V.type), all = specScenes(S);
      if (all.length) {
        S.themeSport = (all.find((t) => t.id === S.theme) || all[0]).id;
        goStep(S, "spec"); wantTeams(S, io);
        S.msg = `Type: ${pick.name}. Its settings next; Enter goes on to the scenes.${kept}`;
      } else {
        goStep(S, "scene", S.theme);
        S.msg = `Type: ${pick.name}. ${countText(themeScenes(S).filter((t) => t.id !== "off").length)}.${kept}`;
      }
    }
    return enter || !!num || !!d;
  }
  if (step === "spec") {
    if (enter) { goStep(S, "scene", specScene(S).id); S.msg = `${specSummary(S, specScene(S))}. Now the scene.`; return true; }
    if (d && item) changeSpec(S, item, d, io);
    else if (num) S.msg = "Enter goes on to the scenes; - and + change the highlighted setting.";
    return !!num || !!d;
  }
  const pick = enter ? item : num ? themeScenes(S)[num - 1] : null;
  if (pick && pick.kind === "theme") {
    S.theme = S.deps.setTheme(pick.id);
    S.sel = list.indexOf(pick);
    S.msg = pick.id === "off" ? "Themes off. Open desktop chats go back to the app's own look now." : `${pick.name}. Open desktop chats switch now.`;
  }
  return enter || !!num || !!d;
}
// -/+ on a step-3 row (d is -1 or 1): the next choice round its list, written at once
function changeSpec(S, row, d, io) {
  const cur = specScene(S), cycle = (choices, value) => { const k = choices.indexOf(value), n = choices.length; return choices[k < 0 ? (d > 0 ? 0 : n - 1) : (k + d + n) % n]; };
  if (row.id === "which") { S.themeSport = cycle(specScenes(S).map((t) => t.id), cur.id); wantTeams(S, io); S.msg = `${shortName(specScene(S))}'s settings.`; return; }
  if (row.id === "format") { const f = cycle(KALSHI_FORMATS, formatOf(S)), kept = saveTheme(S, ["kalshi", "format"], f); S.msg = `Kalshi shows its market as a ${f} now.${kept}`; return; }
  const sport = cur.id;
  if (row.id === "home" || row.id === "away") {
    if (teamsOf(S, sport) === "failed") delete S.teamLists[`${sport}/${league(S, sport)}`];
    wantTeams(S, io);
    const teams = teamsOf(S, sport);
    if (!Array.isArray(teams)) { S.msg = teams === "loading" ? "Getting ESPN's teams; press again once they're listed." : "No team list: ESPN didn't answer. - or + tries again."; return; }
    const now = sideOf(S, sport, row.id), choices = [undefined].concat(teams.map((t) => t.abbr));
    if (now !== undefined && !choices.includes(now)) choices.splice(1, 0, now);
    const v = cycle(choices, now), kept = saveTheme(S, ["teams", sport, row.id], v), team = teams.find((t) => t.abbr === v);
    S.msg = `${row.name}: ${v === undefined ? "the scene's own team" : `${v}${team ? ` (${team.name})` : ""}`}.${kept}`;
    return;
  }
  // the game: simulated, or the real game of the home or the away team
  const now = liveOf(S, sport), choices = [undefined].concat([sideOf(S, sport, "home"), sideOf(S, sport, "away")].filter((v, k, a) => v !== undefined && a.indexOf(v) === k));
  if (now !== undefined && !choices.includes(now)) choices.push(now);
  if (choices.length === 1) { S.msg = "Pick a home or away team first; a live game follows one of them."; return; }
  const v = cycle(choices, now), kept = saveTheme(S, ["live", sport], v);
  S.msg = `${v === undefined ? `${shortName(cur)} plays its own simulated game.` : `${shortName(cur)} follows ${v}'s real game, live.`}${kept}`;
}
function specSummary(S, cur) {
  if (specKind(cur.id) === "kalshi") return `${shortName(cur)} as a ${formatOf(S)}`;
  const home = sideOf(S, cur.id, "home"), away = sideOf(S, cur.id, "away"), live = liveOf(S, cur.id);
  return `${shortName(cur)} ${home || "home"} v ${away || "away"}, ${live ? `live (${live})` : "simulated"}`;
}
// the line above the Themes rows: each choice so far, then the step on screen in brackets
function themeCrumbs(S) {
  const V = S.themeView, at = ["look", "type", "spec", "scene"].indexOf(themeStepOf(S)), parts = [at === 0 ? "[appearance]" : V.look];
  if (at >= 1) parts.push(at === 1 ? "[type]" : `${V.type || "all types"}${V.busy ? `, busy ${V.busy}` : ""}`);
  if (at >= 2 && specRows(S).length) parts.push(at === 2 ? "[settings]" : specSummary(S, specScene(S)));
  if (at === 3) parts.push("[scene]");
  return parts.join("  ›  ");
}
// -/+ on a knob in the knob panel: numbers step, choices cycle; a synth on an event takes the change
function turnKnob(S, def, d, io, synth) {
  const NG = S.deps.NG, id = S.knob.id, cur = NG.resolve(id, S.knobs[id] || {});
  let v;
  if (def.options) { const k = def.options.findIndex((o) => o[0] === cur[def.k]); v = def.options[(k + d + def.options.length) % def.options.length][0]; }
  else { const places = (String(def.step).split(".")[1] || "").length; v = Number(clampTo(cur[def.k] + d * def.step, [def.min, def.max]).toFixed(places)); }
  S.knobs[id] = NG.diff(id, Object.assign({}, cur, { [def.k]: v }));
  for (const slot of Object.values(S.slots)) if (slot && slot.type === "synth" && slot.id === id) slot.p = clone(S.knobs[id]);
  io.later("knob", () => io.play(synth), 600);
  S.msg = `${def.label}: ${def.options ? def.options.find((o) => o[0] === v)[1] : v}. Stop pressing and you hear it.`;
}

// ---------- drawing ----------
const E = { reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m", inv: "\x1b[7m", amber: "\x1b[38;5;214m", red: "\x1b[38;5;203m", ink: "\x1b[38;5;235m", bgAmber: "\x1b[48;5;214m" };
const vis = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").length;
const fit = (s, w) => { s = String(s); if (w <= 0) return ""; return s.length > w ? s.slice(0, Math.max(0, w - 1)) + "…" : s.padEnd(w); };
const secs = (v) => v === undefined ? "  …" : v === null ? "   " : v < 10 ? `${v.toFixed(1)}s` : `${Math.round(v)}s`;
const spark = (peaks) => peaks ? peaks.map((v) => SPARK[Math.min(7, Math.floor(Math.sqrt(v) * 8))]).join("") : "";

export function renderFrame(S, cols, rows) {
  const NG = S.deps.NG, L = [];
  cols = Math.max(40, cols); rows = Math.max(16, rows);
  S.listRows = rows - 11 - (S.groups[S.gi] === THEMES ? 1 : 0); // the Themes shelf gives one row to its breadcrumb
  clamp(S);
  const list = visible(S), item = list[S.sel];

  // header
  const left = `${E.bold}${E.amber} NIGHT GUARD${E.reset}${E.dim}  terminal soundboard${E.reset}`;
  // right side, most important first; parts drop off the end when the window is narrow
  const parts = [dirty(S) ? E.amber + "● not installed" + E.reset : "", S.muted ? E.red + "hooks muted" + E.reset : E.dim + "hooks on" + E.reset,
    S.voice ? E.dim + "voice " + E.reset + S.voice.split("_")[1] + (S.cfg ? ` ${S.cfg.speed.toFixed(2)}x${S.cfg.prosody === "original" ? " original" : ""}` : "") : "", E.dim + (S.deps.project ? "this project" : "every session") + E.reset].filter(Boolean);
  let right = "";
  while (parts.length) { right = parts.join("  ") + " "; if (cols - vis(left) - vis(right) >= 1) break; parts.pop(); right = ""; }
  L.push(left + " ".repeat(Math.max(1, cols - vis(left) - vis(right))) + right);
  L.push(E.dim + "─".repeat(cols) + E.reset);

  // the four events
  NG.EVENTS.forEach((e, k) => {
    const slot = S.slots[e.key], nm = slotName(NG, slot);
    const holds = item && sameSlot(slot, item);
    const tag = `${k + 1} ${e.label.padEnd(7)}`;
    const body = fit(nm || "off", cols - 29); // 1 + 9 for "n Label" + 2 spaces + 16 for the hook name + 1 spare
    const line = ` ${holds ? E.amber + E.bold : E.bold}${tag}${E.reset} ${nm ? (holds ? E.amber : "") : E.dim}${body}${E.reset} ${E.dim}${fit(e.hook, 16)}${E.reset}`;
    L.push(line);
  });
  L.push(E.dim + "─".repeat(cols) + E.reset);

  // shelves
  const tokens = S.groups.map((g, k) => ({ text: ` ${g}${g === "All" ? "" : g === SYNTH ? ` ${NG.SOUNDS.length}` : g === VOICES ? ` ${S.items.filter((i) => i.kind === "voice").length}` : g === THEMES ? ` ${themeScenes(S).length}` : g === SETTINGS || g === TEACH ? "" : ` ${(S.lib.groups.find((x) => x.label === g) || { count: 0 }).count}`} `, k }));
  const search = S.searching || S.query ? `  /${S.query}${S.searching ? "▏" : ""}` : "";
  const room = cols - search.length - 4;
  let a = S.gi, b = S.gi, width = tokens[S.gi].text.length;
  while (true) {
    const grow = [];
    if (b + 1 < tokens.length && width + tokens[b + 1].text.length <= room) grow.push("b");
    if (a - 1 >= 0 && width + tokens[a - 1].text.length <= room) grow.push("a");
    if (!grow.length) break;
    if (grow.includes("b") && (b - S.gi <= S.gi - a || !grow.includes("a"))) { b++; width += tokens[b].text.length; } else { a--; width += tokens[a].text.length; }
  }
  let shelf = (a > 0 ? E.dim + "‹ " + E.reset : "  ");
  for (let k = a; k <= b; k++) shelf += k === S.gi ? E.inv + E.bold + tokens[k].text + E.reset : E.dim + tokens[k].text + E.reset;
  shelf += (b < tokens.length - 1 ? E.dim + " ›" + E.reset : "  ") + (search ? E.amber + search + E.reset : "");
  if (S.knob) shelf = ` ${E.inv}${E.bold} Knobs: ${NG.BY_ID[S.knob.id].name} ${E.reset}${E.dim}  on ${NG.EVENTS.filter((e) => S.slots[e.key] && S.slots[e.key].id === S.knob.id).map((e) => e.label).join(", ") || "no event yet"}${E.reset}`;
  L.push(shelf);

  // the list
  const showGroup = S.groups[S.gi] === "All" || !!S.query, scenes = S.groups[S.gi] === THEMES ? themeScenes(S) : [];
  if (S.groups[S.gi] === THEMES) L.push(" " + fit(themeCrumbs(S), cols - 1).replace(/\[[^\]]*\]/, (m) => E.amber + E.bold + m + E.reset));
  for (let r = 0; r < S.listRows; r++) {
    const i = list[S.top + r];
    if (!i) { L.push(r === 0 && !list.length ? E.dim + "   No sounds match. Esc clears the filter." + E.reset : ""); continue; }
    if (i.kind === "teach") {
      const sel = S.top + r === S.sel, [label, value, hot] = teachText(S, i);
      const row = `${sel ? "› " : "  "}${fit(label, 20)} ${fit(value, cols - 24)}`;
      L.push(sel ? E.bgAmber + E.ink + E.bold + fit(row, cols) + E.reset : (hot ? E.amber : i.learned === false ? E.dim : "") + row + E.reset);
      continue;
    }
    if (i.kind === "setting" || (S.knob && i.k)) {
      const sel = S.top + r === S.sel, [label, value, changed] = S.knob ? knobText(S, i) : settingText(S, i);
      const row = `${sel ? "› " : "  "}${fit(label, 20)} ${fit(value, cols - 26)}${changed ? " •" : "  "}`;
      L.push(sel ? E.bgAmber + E.ink + E.bold + fit(row, cols) + E.reset : (changed ? E.amber : "") + row + E.reset);
      continue;
    }
    // the Themes steps: the appearance (with how many scenes can show in it), the types (each with its scenes), the
    // busy level and the type's settings as -/+ rows; ● marks what the settings file holds now
    if (i.kind === "themelook") {
      const sel = S.top + r === S.sel, cur = S.themeView.look === i.id, n = S.themeRows.filter((t) => t.id !== "off" && themeShows(t, { look: i.id, type: "", busy: 0 })).length;
      const row = `${sel ? "› " : "  "}${LOOK_ROWS.indexOf(i) + 1} ${fit((cur ? "● " : "  ") + i.name, 10)} ${fit(countText(n), 11)} ${fit(i.blurb, cols - 28)}`;
      L.push(sel ? E.bgAmber + E.ink + E.bold + fit(row, cols) + E.reset : (cur ? E.amber : "") + row + E.reset);
      continue;
    }
    if (i.kind === "themetype") {
      const sel = S.top + r === S.sel, cur = S.themeView.type === i.id, n = S.top + r; // the busy row is first, so the list place is the number
      const row = `${sel ? "› " : "  "}${n < 10 ? n : " "} ${fit((cur ? "● " : "  ") + i.name, 18)} ${fit(countText(i.scenes.length), 10)} ${fit(i.id ? i.scenes.map(shortName).join(", ") : "every type", cols - 35)}`;
      L.push(sel ? E.bgAmber + E.ink + E.bold + fit(row, cols) + E.reset : (cur ? E.amber : "") + row + E.reset);
      continue;
    }
    if (i.kind === "themebusy" || i.kind === "themespec") {
      const sel = S.top + r === S.sel, [value, changed] = i.kind === "themebusy" ? [BUSY_LEVELS.map((b) => b === S.themeView.busy ? `[${b || "any"}]` : String(b || "any")).join("  "), S.themeView.busy !== 0] : specText(S, i);
      const row = `${sel ? "› " : "  "}  ${fit(i.name, 7)}${fit(value, cols - 14)}${changed ? " •" : "  "}`;
      L.push(sel ? E.bgAmber + E.ink + E.bold + fit(row, cols) + E.reset : (changed ? E.amber : "") + row + E.reset);
      continue;
    }
    if (i.kind === "theme") {
      // the number keys count the listed scenes; the five dots are how busy a scene is
      const sel = S.top + r === S.sel, cur = S.theme === i.id, n = scenes.indexOf(i) + 1;
      const nameW = Math.max(14, Math.min(32, Math.floor((cols - 12) / 2)));
      const row = `${sel ? "› " : "  "}${n && n < 10 ? n : " "} ${fit((cur ? "● " : "  ") + i.name, nameW)} ${fit(busyDots(i.busy), 5)} ${fit(i.blurb, cols - 12 - nameW)}`;
      L.push(sel ? E.bgAmber + E.ink + E.bold + fit(row, cols) + E.reset : (cur ? E.amber : "") + row + E.reset);
      continue;
    }
    if (i.kind === "voice") {
      const sel = S.top + r === S.sel, cur = S.voice === i.id;
      const tag = [S.bookVoice === i.id ? "books" : "", i.favorite ? "favorite" : ""].filter(Boolean).join(" ");
      const row = `${sel ? "› " : "  "}${fit((cur ? "● " : "  ") + i.name, 14)} ${fit(i.blurb, Math.max(10, cols - 36))}${fit(tag, 16)}`;
      L.push(sel ? E.bgAmber + E.ink + E.bold + fit(row, cols) + E.reset : (cur ? E.amber : "") + row + E.reset);
      continue;
    }
    const marks = NG.EVENTS.map((e, k) => sameSlot(S.slots[e.key], i) ? String(k + 1) : "").join("");
    if (i.kind === "none") {
      const sel = S.top + r === S.sel, row = `${sel ? "› " : "  "}${fit("No sound", cols - 18)}${fit(marks ? `off: ${marks.split("").join(",")}` : "", 14)}`;
      L.push(sel ? E.bgAmber + E.ink + E.bold + fit(row, cols) + E.reset : E.dim + row + E.reset);
      continue;
    }
    const markText = marks ? `[${marks}]` : "";
    const groupW = showGroup ? 22 : 0, nameW = cols - 4 - groupW - 7 - 6;
    const sel = S.top + r === S.sel, playing = S.playing && S.playing.item === i;
    const name = fit((playing ? "♪ " : "") + i.name, nameW);
    const grp = showGroup ? fit(i.group, groupW) : "";
    const row = `${sel ? "› " : "  "}${name} ${grp}${fit(markText, 6)} ${secs(i.seconds).padStart(5)}`;
    L.push(sel ? E.bgAmber + E.ink + E.bold + fit(row, cols) + E.reset : (marks ? E.amber : "") + row + E.reset);
  }

  // detail, message, keys
  let detail = "";
  if (item && S.knob) detail = `${item.label}${item.options ? ": " + item.options.map((o) => o[1]).join(" / ") : ` from ${item.min} to ${item.max}`}`;
  else if (item && item.kind === "synth") detail = `${item.blurb}  (t: knobs)`;
  else if (item && (item.kind === "themelook" || item.kind === "themebusy")) detail = item.blurb;
  else if (item && item.kind === "themetype") detail = item.id ? `${item.name}: ${item.scenes.map(shortName).join(", ")}` : "every type's scenes at this appearance and busy level, with no settings step";
  else if (item && item.kind === "themespec") detail = item.id === "format" ? `${item.blurb}. Market: ${(S.themeSaved.kalshi && S.themeSaved.kalshi.market) || "Kalshi's most active"}` : item.blurb;
  else if (item && item.kind === "theme" && item.busy) detail = `${item.blurb}  ·  busy ${item.busy} of 5, shows in ${(item.looks || ["light", "dark"]).join(" and ")}`;
  else if (item) detail = item.kind === "teach" || item.kind === "setting" ? item.blurb : item.kind === "none" ? item.blurb : item.kind === "clip" ? `${item.file}  ${spark(item.peaks)}` : item.kind === "voice" ? `${modelName(S)} model  ${S.lines.map((l, k) => k === S.sample ? `[${k + 1} ${l.label}]` : `${k + 1} ${l.label}`).join("  ")}  ·  ${item.id}, ${item.blurb}` : `${item.blurb}`;
  L.push(E.dim + " " + fit(detail, cols - 1) + E.reset);
  L.push(" " + fit(S.msg || "", cols - 1));
  const keys = S.editing ? "type the word   ⏎ keep   esc cancel" : S.searching ? "type to filter   ⏎ keep   esc clear" : S.groups[S.gi] === TEACH ? "↑↓ move  ⏎ change word  r record  space play it back  i teach it  R reset  q quit" : S.knob ? "↑↓ knob  -/+ change  ⏎ hear it  esc done  i install  q quit" : S.groups[S.gi] === SETTINGS ? "↑↓ move  -/+ change  ⏎ hear it / switch  i keep changes  r reset  q quit" : S.groups[S.gi] === THEMES ? THEME_KEYS[themeStepOf(S)] : S.groups[S.gi] === VOICES ? `↑↓ move  ⏎ hear  1-${S.lines.length} line  a all  o original/tuned  i use it  b books  r reset  q quit` : "↑↓ move  ←→ shelf  / find  ⏎ play  1-4 put on event  p theme  i install  r reset  m mute  q quit";
  L.push(E.dim + " " + fit(keys, cols - 1) + E.reset);
  return L.slice(0, rows);
}

const bar = (v, [lo, hi], w) => { const n = Math.round(((v - lo) / (hi - lo)) * w); return "█".repeat(Math.max(0, n)) + "░".repeat(Math.max(0, w - n)); };
function settingText(S, row) {
  const c = S.cfg, b = S.base.cfg || {};
  if (row.id.startsWith("level:")) return [row.name, `${bar(c.levels[row.event], S.ranges.level, 20)} ${c.levels[row.event]} dB`, c.levels[row.event] !== b.levels[row.event]];
  if (row.id === "all") return [row.name, "- and + move all four together", false];
  if (row.id === "duck") return [row.name, `${bar(c.duck, S.ranges.duck, 20)} ${c.duck} dB while a mic records`, c.duck !== b.duck];
  if (row.id === "speed") return [row.name, `${bar(c.speed, S.ranges.speed, 20)} ${c.speed.toFixed(2)}x`, c.speed !== b.speed];
  if (row.id === "prosody") return [row.name, c.prosody === "original" ? "original (stock Kokoro)" : "tuned (questions rise, calmer, taught words)", c.prosody !== b.prosody];
  if (row.id === "speech") return [row.name, c.speech === "always" ? "in every session" : "only where /speak on was run", c.speech !== b.speech];
  if (row.id === "effects") return [row.name, S.muted ? "muted" : "on", false];
  return [row.name, S.allQuiet ? "quiet (no speech, no sounds)" : "normal", false];
}
// a step-3 row's value, and whether it holds a setting of its own (not the scene's default)
function specText(S, row) {
  const cur = specScene(S);
  if (row.id === "which") return [specScenes(S).map((t) => t.id === cur.id ? `[${shortName(t)}]` : shortName(t)).join("  "), false];
  if (row.id === "format") { const f = formatOf(S); return [KALSHI_FORMATS.map((x) => x === f ? `[${x}]` : x).join("  "), f !== "chart"]; }
  const sport = cur.id, teams = teamsOf(S, sport);
  if (row.id === "home" || row.id === "away") {
    const v = sideOf(S, sport, row.id), team = Array.isArray(teams) ? teams.find((t) => t.abbr === v) : null;
    const note = teams === "loading" ? "  (getting ESPN's teams...)" : teams === "failed" ? "  (no team list from ESPN; - or + tries again)" : "";
    return [`‹ ${v === undefined ? "scene's own" : `${v}${team ? `  ${team.name}` : ""}`} ›${note}`, v !== undefined];
  }
  const v = liveOf(S, sport);
  return [v === undefined ? "simulated" : `live: ${v}'s real game`, v !== undefined];
}
const THEME_KEYS = { look: "↑↓ move  ⏎ or 1-3 choose  ←→ shelf  q quit", type: "↑↓ move  ⏎ or 1-9 choose  -/+ busy  ⌫ back  q quit",
  spec: "↑↓ move  -/+ change  ⏎ on to the scenes  ⌫ back  q quit", scene: "↑↓ move  ⏎ use this theme  1-9 pick by number  ⌫ back  q quit" };
function teachText(S, row) {
  const T = S.teach;
  if (row.id === "phrase") return ["Word", S.editing ? `${T.phrase}▏` : `"${T.phrase}"`, S.editing];
  if (row.id === "take") {
    if (T.state === "recording") return ["Your recording", `● recording... say "${T.phrase}"`, true];
    if (T.take) return ["Your recording", `${T.seconds ? T.seconds.toFixed(1) + " s" : "a"} take: space plays it, r records again`, true];
    return ["Your recording", "none yet: press r and say it", false];
  }
  if (row.id === "send") {
    if (T.state === "learning") return ["Teach it", "learning... (a rebuild can take a minute)", true];
    if (T.state === "done") return ["Teach it", T.output.join("  ") || "done", false];
    return ["Teach it", T.state === "take" ? "press i to teach the voices your take" : "record a take first", T.state === "take"];
  }
  return [`taught: ${row.phrase}`, row.learned ? "learned" : "stored, not learned yet", false];
}
function knobText(S, def) {
  const NG = S.deps.NG, id = S.knob.id, v = NG.resolve(id, S.knobs[id] || {})[def.k], changed = v !== def.def;
  if (def.options) return [def.label, (def.options.find((o) => o[0] === v) || [v, v])[1], changed];
  return [def.label, `${bar(v, [def.min, def.max], 20)} ${v}${def.unit ? " " + def.unit : ""}`, changed];
}

// A setting something else changed while pick was open keeps its new value: compare the speak skill's
// settings now ("now", from status --json) with what pick last knew ("from") and leave those keys alone.
export function guardSettings(from, to, now) {
  const f = clone(from), z = clone(to), skipped = [];
  if (!now) return { from: f, to: z, skipped };
  if (now.voice !== undefined && now.voice !== f.voice) { skipped.push("voice"); f.voice = z.voice = now.voice; }
  if (f.cfg && z.cfg) {
    const live = { speed: now.speed, duck: now.duckDb, speech: now.speech, prosody: now.prosody };
    for (const k of ["speed", "duck", "speech", "prosody"]) if (live[k] !== undefined && live[k] !== f.cfg[k]) { skipped.push(k === "duck" ? "while you talk" : k); f.cfg[k] = z.cfg[k] = live[k]; }
    for (const ev of Object.keys(f.cfg.levels)) {
      const v = now.levels && now.levels[ev];
      if (v !== undefined && v !== f.cfg.levels[ev]) { skipped.push(`${ev} level`); f.cfg.levels[ev] = z.cfg.levels[ev] = v; }
    }
  }
  return { from: f, to: z, skipped };
}

// what to tell the speak skill to get from one state ({ voice, cfg }) to another, as its own commands
export function settingsCommands(NG, from, to) {
  const cmds = [];
  if (to.voice && to.voice !== from.voice) cmds.push(["voice", to.voice, "--quiet"]);
  const a = from.cfg, z = to.cfg;
  if (a && z) {
    if (z.speed !== a.speed) cmds.push(["speed", String(z.speed), "--quiet"]);
    const moved = NG.EVENTS.map((e) => e.key).filter((k) => z.levels[k] !== a.levels[k]);
    const deltas = [...new Set(moved.map((k) => z.levels[k] - a.levels[k]))];
    if (moved.length === 4 && deltas.length === 1) cmds.push(["sounds", "shift", String(deltas[0])]);
    else for (const k of moved) cmds.push(["sounds", "level", String(z.levels[k]), k]);
    if (z.duck !== a.duck) cmds.push(["sounds", "duck", String(z.duck)]);
    if (z.speech !== a.speech) cmds.push([z.speech === "always" ? "always" : "never"]);
    if (z.prosody && a.prosody && z.prosody !== a.prosody) cmds.push(["prosody", z.prosody, "--quiet"]);
  }
  return cmds;
}

// ---------- running it ----------
export async function runBoard(deps) {
  const NG = deps.NG, out = process.stdout, silent = !!process.env.FNAF_SOUNDS_SILENT;
  let lib = scanClips(deps.clipsDir);
  const S = createState(deps, lib);
  let child = null, chain = [], waiting = null;
  const timers = {};
  const previewDir = join(tmpdir(), "fnaf-pick");
  mkdirSync(previewDir, { recursive: true });

  const slotItem = (slot) => slot && (slot.type === "file"
    ? S.items.find((i) => i.kind === "clip" && i.path === slot.path) || { kind: "clip", name: basename(slot.path), file: basename(slot.path), path: slot.path }
    : S.items.find((i) => i.kind === "synth" && i.id === slot.id));
  const stop = () => { chain = []; if (child) { const c = child; child = null; c.kill(); } S.playing = null; };
  const play = (item, then, given, gain) => {
    if (child) { const c = child; child = null; c.kill(); }
    let file = given;
    if (!file) try { file = item.kind === "synth" ? renderSlot(item) : item.path; } catch (e) { S.msg = `Could not play ${item.name}: ${e.message}`; return; }
    S.playing = { item };
    if (silent) { setTimeout(() => { if (S.playing && S.playing.item === item) { S.playing = null; if (then) then(); else draw(); } }, 10); return; }
    const c = spawn("afplay", ["-v", gain || PREVIEW_GAIN, file], { stdio: "ignore" });
    child = c;
    c.on("exit", () => { if (child === c) { child = null; S.playing = null; if (then) then(); else draw(); } });
  };
  // a synthesized sound previews with its event's knobs when it is on an event, defaults otherwise
  const renderSlot = (item) => {
    const slot = Object.values(S.slots).find((s) => s && s.type === "synth" && s.id === item.id);
    const f = join(previewDir, `${item.id}.wav`), r = NG.render(item.id, S.knobs[item.id] || (slot ? slot.p : {}));
    writeFileSync(f, NG.wav(r.data, r.sr));
    item.seconds = r.seconds; item.peaks = samplePeaks(r.data, 30);
    return f;
  };
  const playTheme = () => {
    stop();
    chain = NG.EVENTS.map((e) => slotItem(S.slots[e.key])).filter(Boolean);
    const next = () => { const it = chain.shift(); if (!it) { S.msg = "Theme played."; draw(); return; } S.msg = `Playing the theme: ${it.name}`; draw(); play(it, next); };
    next();
  };
  const io = {
    play: (item) => { chain = []; play(item); },
    stop, playTheme,
    // a voice's current sample line in the current model: now if it's made, else made first
    previewVoice: (item) => {
      stop(); clearInterval(waiting);
      const speed = S.cfg ? S.cfg.speed : undefined, model = S.cfg ? S.cfg.prosody : "tuned", n = S.sample + 1;
      const want = () => S.voice === item.id && S.sample + 1 === n && (S.cfg ? S.cfg.prosody : "tuned") === model && !S.quit;
      const ready = deps.voiceSample && deps.voiceSample(item.id, speed, model, n);
      if (ready) { play(item, null, ready, "1"); return "now"; }
      if (!deps.prepareVoices || !deps.prepareVoices([`${item.id}:${n}:${model}`, `${item.id}:${n}`, item.id], speed, true)) return "none";
      const until = Date.now() + 90000;
      waiting = setInterval(() => {
        const file = deps.voiceSample(item.id, speed, model, n);
        if (!file && Date.now() < until && want()) return;
        clearInterval(waiting);
        if (file && want()) { play(item, null, file, "1"); S.msg = `${item.name}, sample ${n} (${S.lines[n - 1].label}), ${model} model. i uses it.`; draw(); }
      }, 150);
      return "soon";
    },
    // every sample line of a voice in the current model, one after another
    previewAll: (item) => {
      stop(); clearInterval(waiting);
      const speed = S.cfg ? S.cfg.speed : undefined, model = S.cfg ? S.cfg.prosody : "tuned", count = S.lines.length;
      const files = () => S.lines.map((l, k) => deps.voiceSample && deps.voiceSample(item.id, speed, model, k + 1));
      const go = (list) => {
        chain = list.map((file, k) => ({ file, k }));
        const next = () => { const it = chain.shift(); if (!it) { S.msg = `That was all ${count} of ${item.name}'s lines.`; draw(); return; } S.sample = it.k; S.msg = `${item.name}, ${sampleName(S)}`; draw(); play(item, next, it.file, "1"); };
        next();
      };
      if (files().every(Boolean)) { go(files()); return "now"; }
      if (!deps.prepareVoices || !deps.prepareVoices(S.lines.map((l, k) => `${item.id}:${k + 1}:${model}`).concat(item.id), speed, true)) return "none";
      const until = Date.now() + 180000;
      waiting = setInterval(() => {
        const list = files();
        if (!list.every(Boolean) && Date.now() < until && S.voice === item.id && !S.quit) return;
        clearInterval(waiting);
        if (list.every(Boolean) && S.voice === item.id && !S.quit) go(list);
      }, 250);
      return "soon";
    },
    applyVoice: (id) => { if (deps.setVoice) deps.setVoice(id, () => draw()); },
    // run fn once the key has been still for ms (held keys don't stack previews)
    later: (key, fn, ms) => { clearTimeout(timers[key]); timers[key] = setTimeout(() => { fn(); draw(); }, ms || 0); },
    previewSpeed: () => {
      const voice = S.items.find((i) => i.kind === "voice" && i.id === S.voice);
      if (!voice) { S.msg = "No Kokoro voice to preview the speed with."; return; }
      const how = io.previewVoice(voice);
      if (how === "soon") S.msg = `Getting ${voice.name} at ${S.cfg.speed.toFixed(2)}x ready...`;
    },
    // an event's sound at the level being set: its hook's gain now, moved by the change in dB
    previewLevel: (key) => {
      const slot = S.slots[key];
      if (!slot) { S.msg = "That event plays nothing, so there is nothing to hear."; return; }
      const same = JSON.stringify(slot) === JSON.stringify(S.base.slots[key]);
      const file = same && deps.slotFile ? deps.slotFile(key) : null, item = slotItem(slot);
      const change = S.cfg.levels[key] - ((S.base.cfg && S.base.cfg.levels[key]) ?? S.cfg.levels[key]);
      const gain = Math.min(1, (same && deps.eventGain ? deps.eventGain(key) : 0.5) * 10 ** (change / 20));
      if (item) play(item, null, file || undefined, gain.toFixed(3));
    },
    speak: (args) => { if (deps.speakRun) deps.speakRun([args]); },
    record: (phrase) => {
      stop();
      const T = S.teach, finish = (res) => {
        clearInterval(recTick);
        if (res.file) { T.take = res.file; T.seconds = wavSeconds(res.file) || TAKE_SECONDS; T.state = "take"; S.msg = `Got it. Space plays it back, r records again, i teaches it.`; }
        else { T.state = "idle"; S.msg = `Couldn't record (${res.error}). If macOS asked about the microphone, allow this terminal, then press r again.`; }
        draw();
      };
      const recTick = setInterval(draw, 250);
      if (silent || !deps.recordTake) {
        const f = join(previewDir, `take-${Date.now()}.wav`), n = 24000;
        writeFileSync(f, NG.wav(new Float32Array(n), 24000));
        setTimeout(() => finish({ file: f }), 20);
        return;
      }
      deps.recordTake(phrase, TAKE_SECONDS, finish);
    },
    playTake: (file) => play({ kind: "take", name: "your take" }, null, file, "1"),
    teach: (phrase, file) => {
      if (!deps.teach) return;
      deps.teach(phrase, file, (lines) => {
        const T = S.teach;
        T.state = "done"; T.output = lines || [];
        const now = deps.readSpeak ? deps.readSpeak() : null;
        if (now && now.taught) T.taught = now.taught;
        S.msg = `Taught "${phrase}". ${T.output[T.output.length - 1] || ""}`.trim();
        draw();
      });
    },
    // send what changed between two states to the speak skill, in one background run that finishes even if pick quits
    applySettings: (from, to) => {
      const g = guardSettings(from, to, deps.readSpeak ? deps.readSpeak() : null);
      const cmds = settingsCommands(NG, g.from, g.to);
      if (cmds.length && deps.speakRun) deps.speakRun(cmds);
      return { cmds, skipped: g.skipped, to: g.to };
    },
    // ESPN's teams for one sport and league, for the Themes shelf's team rows; null when they can't be had
    loadTeams: (sport, league, done) => {
      Promise.resolve().then(() => (deps.loadTeams ? deps.loadTeams(sport, league) : null)).then((list) => { done(list); draw(); }, () => { done(null); draw(); });
    },
    save: (slots) => deps.saveBoard(slots),
    install: (slots) => deps.installSpec(slots, { project: deps.project }),
    setMuted: (on) => { if (on) { mkdirSync(deps.soundDir, { recursive: true }); writeFileSync(deps.muteFile, ""); } else if (existsSync(deps.muteFile)) unlinkSync(deps.muteFile); return on; },
  };

  // durations and level strips for what is on screen, one at a time while idle
  let filling = null;
  const fill = () => {
    filling = null;
    const list = visible(S).slice(S.top, S.top + S.listRows);
    const cur = visible(S)[S.sel];
    const todo = [cur, ...list].find((i) => i && (i.kind === "clip" || i.kind === "synth") && (i.seconds === undefined || (i === cur && i.kind === "clip" && i.peaks === undefined)));
    if (!todo) return;
    if (todo.kind === "clip") {
      if (todo.seconds === undefined) todo.seconds = probeSeconds(todo.path);
      if (todo === cur && todo.peaks === undefined) todo.peaks = todo.ext === ".wav" ? wavPeaks(todo.path, 30) : null;
    } else { const r = NG.render(todo.id, {}); todo.seconds = r.seconds; todo.peaks = samplePeaks(r.data, 30); }
    draw();
    filling = setTimeout(fill, 15);
  };
  const draw = () => {
    const lines = renderFrame(S, out.columns || 80, out.rows || 24);
    out.write("\x1b[H" + lines.join("\x1b[K\r\n") + "\x1b[K\x1b[J");
    if (!filling) filling = setTimeout(fill, 30);
  };

  // ahead of time: line 1 of the voice in use and the favorite and made voices in the current model,
  // then the voice in use's whole set, then their line 1 in the other model; the rest on demand
  const model = S.cfg ? S.cfg.prosody : "tuned";
  const ahead = [S.voice, ...S.items.filter((i) => i.kind === "voice" && (i.favorite || i.made)).map((i) => i.id)].filter((v, k, a) => v && a.indexOf(v) === k);
  if (ahead.length && deps.prepareVoices) deps.prepareVoices([...ahead.map((v) => `${v}:1:${model}`), ahead[0], ...ahead.map((v) => `${v}:1`)]);
  const restore = () => { try { process.stdin.setRawMode(false); } catch (e) { /* already */ } out.write("\x1b[?25h\x1b[?1049l"); };
  out.write("\x1b[?1049h\x1b[?25l");
  process.once("uncaughtException", (err) => { stop(); restore(); throw err; });
  // a parent that ends the board (a hub UI, a closed tab) still gets its terminal back
  for (const sig of ["SIGTERM", "SIGHUP"]) process.once(sig, () => { stop(); restore(); process.exit(128 + (sig === "SIGTERM" ? 15 : 1)); });
  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  await new Promise((resolve) => {
    const onKey = (str, key) => {
      handleKey(S, str, key, io);
      if (S.quit) {
        process.stdin.off("keypress", onKey);
        out.off("resize", draw);
        clearTimeout(filling); filling = -1;
        stop(); restore(); process.stdin.pause();
        clearInterval(waiting); for (const k of Object.keys(timers)) clearTimeout(timers[k]);
        resolve();
        return;
      }
      draw();
    };
    process.stdin.on("keypress", onKey);
    out.on("resize", draw);
    draw();
  });
  if (deps.quiet) return;
  const lines = NG.EVENTS.map((e) => `  ${e.label.padEnd(7)} ${slotName(NG, S.slots[e.key]) || "off"}`);
  if (S.discard) { console.log("Quit without installing. Nothing changed."); return; }
  console.log(`${S.installed ? "Installed. Every session plays these:" : "Nothing new to install. Playing:"}\n${lines.join("\n")}`);
}
