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
  // the Themes columns: each theme type once, in catalog order; the settings file as last read or written (teams, live
  // games, Kalshi, shuffle); the look, type and busy level it holds; the focused column, each column's highlight and
  // scroll, the sport whose options show, ESPN's teams by league, and whether the board's / filter is finding a team
  S.themeTypes = [...new Set(S.themeRows.map((t) => t.theme).filter(Boolean))];
  S.themeSaved = themes && deps.readThemeSettings ? deps.readThemeSettings() : {};
  S.themeView = themeView(S.themeSaved, S.themeTypes);
  S.themeCol = 0; S.themeSel = {}; S.themeTop = {}; S.themeSport = null; S.teamData = {}; S.teamFind = false;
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
const knobDefs = (S, id) => S.deps.NG.paramsOf(id).filter((d) => !d.text);
export function visible(S) {
  const g = S.groups[S.gi], q = S.query.trim().toLowerCase();
  if (S.knob) return knobDefs(S, S.knob.id);
  if (g === SETTINGS) return settingRows(S);
  if (g === TEACH) return teachRows(S);
  if (g === THEMES) { const cols = themeColumns(S); return cols[Math.min(S.themeCol, cols.length - 1)].rows; }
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
    if (S.groups[S.gi] === THEMES) { for (const k of Object.keys(S.themeSel)) if (k.endsWith(":find")) delete S.themeSel[k]; themeSync(S); return; }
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
  if (S.groups[S.gi] === THEMES && themeKey(S, str, name, key, io)) { ensureTeams(S, io); themeSync(S); return; }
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
  else if (name === "left" || str === "h" || (name === "tab" && key.shift)) { S.gi = (S.gi + S.groups.length - 1) % S.groups.length; S.sel = 0; S.top = 0; arriveShelf(S, io, -1); }
  else if (name === "right" || str === "l" || name === "tab") { S.gi = (S.gi + 1) % S.groups.length; S.sel = 0; S.top = 0; arriveShelf(S, io, 1); }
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
// ---------- the Themes shelf ----------
// Columns side by side, like a Finder column view: Appearance | Type | Options (the type's own) | what the highlighted
// option holds (the scenes first), and deeper columns for a league's countries, conferences and divisions. ←→ move
// between columns (← on the first and → on the last go to the next shelf over, as Tab does), ↑↓ change the
// focused column's choice, and the columns to its right follow at once. Each choice is written to the themes mod's
// .themes-settings.json as it is made (its src/SETTINGS.md). A scene is applied only with Enter or its number, since
// that switches every open chat. Each column keeps its place when you move away and back.
const LOOKS = ["system", "light", "dark"], BUSY_LEVELS = [0, 1, 2, 3, 4, 5];
const LOOK_NAMES = { system: "System", light: "Light", dark: "Dark" };
const LOOK_NOTES = { system: "only the scenes that follow the computer's light or dark themselves", light: "light scenes, and the two-way ones shown light", dark: "dark scenes, and the two-way ones shown dark" };
// The sports and their leagues as the themes mod's runtime resolves them (its hooks/teams.ts): a sports scene's id is
// its sport, or the sport and a suffix ("football-classic", a replay). A league the runtime does not know falls back
// to its first, so these are the only ones offered. Soccer's are grouped by the country in their ESPN id.
const SPORTS = ["football", "basketball", "baseball", "soccer"];
const SPORT_NAMES = { football: "Football", basketball: "Basketball", baseball: "Baseball", soccer: "Soccer" };
const LEAGUES = { football: [["nfl", "NFL"]], basketball: [["nba", "NBA"]], baseball: [["mlb", "MLB"]],
  soccer: [["eng.1", "Premier League"], ["esp.1", "LaLiga"], ["ger.1", "Bundesliga"], ["ita.1", "Serie A"], ["fra.1", "Ligue 1"], ["usa.1", "MLS"], ["uefa.champions", "Champions League"], ["fifa.world", "World Cup"]] };
const COUNTRIES = { eng: "England", esp: "Spain", ger: "Germany", ita: "Italy", fra: "France", usa: "United States", uefa: "Europe", fifa: "National teams" };
const countryOf = (id) => COUNTRIES[id.split(".")[0]] || id.split(".")[0];
const KALSHI_FORMATS = ["chart", "board", "ticker", "field"];
const SHUFFLE_EVERY = [0, 5, 15, 30, 60, 120];
const SHUFFLE_WITHIN = [["type", "this type"], ["look", "anything for the look"], ["all", "everything"]];
const sportOf = (id) => SPORTS.find((s) => id === s || id.startsWith(`${s}-`));
const minutes = (m) => m < 60 ? `${m} min` : m === 60 ? "hour" : `${m / 60} hours`;

// The themes mod's .themes-settings.json. A missing or broken file reads as {}. A write reads the file again, sets or
// removes the one key it is given (["teams", "football", "home"]) and keeps the rest, and goes through a temporary
// file, so the sessions watching it never read half of one.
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
const busyDots = (n) => n ? "•".repeat(n) + "·".repeat(5 - n) : "";
const shortName = (t) => t.theme && t.name.startsWith(`${t.theme}: `) ? t.name.slice(t.theme.length + 2) : t.name;
const settingOf = (S, ...keys) => keys.reduce((o, k) => (o && typeof o === "object" && !Array.isArray(o) ? o[k] : undefined), S.themeSaved);
const listedAt = (S, view) => S.themeRows.filter((t) => t.id !== "off" && themeShows(t, view));
// the type the columns follow: the saved one while it has scenes at this look and busy level, else every type
const typeNow = (S) => { const V = S.themeView; return V.type && listedAt(S, V).length ? V.type : ""; };
const themeScenes = (S) => S.themeRows.filter((t) => themeShows(t, Object.assign({}, S.themeView, { type: typeNow(S) })));
const leagueOf = (S, sport) => LEAGUES[sport].find((l) => l[0] === settingOf(S, "teams", sport, "league")) || LEAGUES[sport][0];
const teamsKey = (S, sport) => `${sport}/${leagueOf(S, sport)[0]}`;
const sportsListed = (S) => typeNow(S) ? [...new Set(themeScenes(S).map((t) => sportOf(t.id)).filter(Boolean))] : [];
const sportShown = (S) => { const all = sportsListed(S); return all.includes(S.themeSport) ? S.themeSport : all[0] || null; };
const formatOf = (S) => KALSHI_FORMATS.includes(settingOf(S, "kalshi", "format")) ? settingOf(S, "kalshi", "format") : "chart";
const sideText = (S, sport, side) => settingOf(S, "teams", sport, side) || "scene's own";
const sidesText = (S, sport) => { const h = settingOf(S, "teams", sport, "home"), a = settingOf(S, "teams", sport, "away"); return h || a ? `${h || "own"} v ${a || "own"}` : ""; };
const pickRandom = (S, list) => list[Math.floor((S.deps.random || Math.random)() * list.length) % list.length];

// one key of the settings file, written at once; the board then shows the file as written, other writers' keys included
function saveTheme(S, keys, value) {
  try { S.themeSaved = S.deps.setThemeSetting ? S.deps.setThemeSetting(keys, value) : setAt(S.themeSaved, keys, value); return ""; }
  catch (err) { setAt(S.themeSaved, keys, value); return ` Not saved: ${String(err.message || err).split("\n")[0]}`; }
}
// the choices, each written as it is made; each says what it did
function setLook(S, l) { S.themeView.look = l; return `${LOOK_NAMES[l]}: ${listedAt(S, { look: l, type: "", busy: S.themeView.busy }).length} scenes.${saveTheme(S, ["look"], l)}`; }
function setType(S, ty) { S.themeView.type = ty; return `${ty || "Every type"}: ${themeScenes(S).length - 1} scenes.${saveTheme(S, ["type"], ty)}`; }
function setBusy(S, b) { S.themeView.busy = b; return `Busy: ${b || "any"}. ${themeScenes(S).length - 1} scenes.${saveTheme(S, ["busy"], b)}`; }
function setLeague(S, sport, id, name) { return `${name}: its teams come next.${saveTheme(S, ["teams", sport, "league"], id)}`; }
function setTeam(S, sport, side, v, name) {
  const who = v === undefined ? "the scene's own" : v === "random" ? "a random team at each game" : `${v}${name ? ` (${name})` : ""}`;
  return `${side === "home" ? "Home" : "Away"}: ${who}.${saveTheme(S, ["teams", sport, side], v)}`;
}
function setLive(S, sport, v) { return `${v ? `Following ${v}'s real game, live.` : "The scene's own simulated game."}${saveTheme(S, ["live", sport], v)}`; }
function setFormat(S, f) { return `Kalshi shows its market as a ${f}.${saveTheme(S, ["kalshi", "format"], f)}`; }
function setShuffle(S, k, v) {
  const kept = saveTheme(S, ["shuffle", k], v);
  return `${k === "every" ? (v ? `A new scene every ${minutes(v)}.` : "Shuffle off.") : `Shuffle picks from ${SHUFFLE_WITHIN.find((w) => w[0] === v)[1]}.`}${kept}`;
}
function applyScene(S, id) {
  const t = S.themeRows.find((x) => x.id === id);
  S.theme = S.deps.setTheme(id);
  return id === "off" ? "Themes off. Open desktop chats go back to the app's own look now." : `${t.name}. Open desktop chats switch now.`;
}
// Random: a one-off pick among a column's choices (another than the current one when there is one)
function randomOf(S, rows, act) { const pool = rows.filter((r) => !r.cur); return rows.length ? act(pickRandom(S, pool.length ? pool : rows)) : "Nothing to pick from."; }

// A row is a value (moving onto it writes it), a branch (it opens the next column), a scene to apply (Enter or its
// number), a random pick (Enter makes it), a note, or a retry. A column remembers its highlighted row by key; until
// you move in it, the highlight sits on its current choice.
const row = (key, label, kind, extra) => Object.assign({ key, label, kind }, extra || {});
function highlightOf(S, c) {
  const k = c.rows.findIndex((r) => r.key === S.themeSel[c.key]);
  if (k >= 0) return k;
  const cur = c.rows.findIndex((r) => r.cur);
  return cur >= 0 ? cur : 0;
}
export function themeColumns(S) {
  const V = S.themeView, cols = [];
  const add = (key, title, rows, width) => { const c = { key, title, rows, width }; cols.push(c); return rows.length ? rows[highlightOf(S, c)] : null; };
  const looks = LOOKS.map((l) => row(l, LOOK_NAMES[l], "value", { cur: V.look === l, note: String(listedAt(S, { look: l, type: "", busy: 0 }).length), detail: LOOK_NOTES[l], set: () => setLook(S, l) }));
  add("look", "Appearance", looks.concat(row("random", "Random", "random", { detail: "an appearance picked at random", run: () => randomOf(S, looks.filter((r) => r.note !== "0"), (r) => `Random: ${r.set()}`) })), 16);
  const at = listedAt(S, { look: V.look, type: "", busy: V.busy }), tnow = typeNow(S);
  const types = [row("", "Every type", "value", { cur: tnow === "", note: String(at.length), detail: "every type's scenes at this appearance and busy level", set: () => setType(S, "") })]
    .concat(S.themeTypes.map((ty) => [ty, at.filter((t) => t.theme === ty)]).filter(([, l]) => l.length)
      .map(([ty, l]) => row(ty, ty, "value", { cur: tnow === ty, note: String(l.length), detail: l.map(shortName).join(", "), set: () => setType(S, ty) })));
  add("type", "Type", types.length > 2 ? types.concat(row("random", "Random", "random", { detail: "a type picked at random", run: () => randomOf(S, types.slice(1), (r) => `Random: ${r.set()}`) })) : types, 22);
  const scenes = themeScenes(S), sports = sportsListed(S), sport = sportShown(S), live = sport ? settingOf(S, "live", sport) : undefined;
  const shown = scenes.find((t) => t.id === S.theme && t.id !== "off"), every = Number(settingOf(S, "shuffle", "every")) || 0;
  const opts = [row("scene", "Scene", "branch", { note: shown ? shortName(shown) : `${scenes.length - 1} listed`, detail: "the scenes these choices list; Enter or a number applies one" }),
    row("busy", "Busy", "branch", { note: V.busy ? busyDots(V.busy) : "any", detail: "how much moves: 1 barely, 5 always something happening" })];
  if (sports.length > 1) opts.push(row("sport", "Sport", "branch", { note: SPORT_NAMES[sport], detail: "whose league, teams and game the rows below set" }));
  if (sport) {
    if (LEAGUES[sport].length > 1) opts.push(row("league", "League", "branch", { note: leagueOf(S, sport)[1], detail: "where the teams come from, by country" }));
    opts.push(row("home", "Home", "branch", { note: sideText(S, sport, "home"), detail: "the home side's colors and name; / finds a team" }),
      row("away", "Away", "branch", { note: sideText(S, sport, "away"), detail: "the away side's colors and name; / finds a team" }),
      row("game", "Game", "branch", { note: live ? `follow ${live}` : "simulated", detail: "the scene's own simulated game, or a real game of one of its two teams" }));
  }
  if (typeNow(S) && scenes.some((t) => t.id === "kalshi")) opts.push(row("format", "Format", "branch", { note: formatOf(S), detail: `how the Kalshi scene shows ${settingOf(S, "kalshi", "market") || "Kalshi's most active market"}; the market itself is picked in the app's theme picker` }));
  opts.push(row("shuffle", "Shuffle", "branch", { note: every ? `every ${minutes(every)}` : "off", detail: "a new scene by itself now and then, from a pool you choose" }));
  const opt = add("opt", "Options", opts, 26);
  if (opt.key === "scene") {
    const list = scenes.map((t) => row(t.id, t.id === "off" ? "Off" : tnow ? shortName(t) : t.name, "apply", { cur: S.theme === t.id, note: t.id === "off" ? "" : `${busyDots(t.busy)}  ${t.blurb}`,
      detail: t.id === "off" ? "the app's own look" : `${t.blurb}  ·  busy ${t.busy} of 5, ${(t.looks || ["light", "dark"]).length > 1 ? "light or dark" : `${t.looks[0]} only`}` }));
    const real = list.filter((r) => r.key !== "off");
    add("scene", "Scene", real.length > 1 ? list.concat(row("random", "Random", "random", { detail: "one of these scenes, applied now", run: () => randomOf(S, real, (r) => `Random: ${applyScene(S, r.key)}`) })) : list, 36);
  } else if (opt.key === "busy") {
    const all = listedAt(S, { look: V.look, type: tnow, busy: 0 }), levels = [...new Set(all.map((t) => t.busy))].filter(Boolean).sort();
    if (V.busy && !levels.includes(V.busy)) levels.push(V.busy);
    const rows = [0, ...levels].map((b) => row(String(b), b ? busyDots(b) : "Any", "value", { cur: V.busy === b, note: String(b ? all.filter((t) => t.busy === b).length : all.length), set: () => setBusy(S, b) }));
    add("busy", "Busy", rows.length > 2 ? rows.concat(row("random", "Random", "random", { detail: "a busy level picked at random", run: () => randomOf(S, rows.slice(1), (r) => `Random: ${r.set()}`) })) : rows, 16);
  } else if (opt.key === "sport") {
    add("sport", "Sport", sports.map((s) => row(s, SPORT_NAMES[s], "value", { cur: s === sport, note: sidesText(S, s), set: () => { S.themeSport = s; return `${SPORT_NAMES[s]}: its league, teams and game are below it.`; } })), 22);
  } else if (opt.key === "league") {
    const now = leagueOf(S, sport)[0];
    const country = add("country", "Country", [...new Set(LEAGUES[sport].map((l) => countryOf(l[0])))].map((n) => row(n, n, "branch", { cur: countryOf(now) === n })), 18);
    add(`league:${country.key}`, "League", LEAGUES[sport].filter((l) => countryOf(l[0]) === country.key).map(([id, name]) => row(id, name, "value", { cur: id === now, set: () => setLeague(S, sport, id, name) })), 24);
  } else if (opt.key === "home" || opt.key === "away") teamColumns(S, add, sport, opt.key);
  else if (opt.key === "game") {
    const sides = ["home", "away"].map((s) => settingOf(S, "teams", sport, s)).filter((v, k, a) => v && v !== "random" && a.indexOf(v) === k);
    add("game", "Game", [row("sim", "Simulated", "value", { cur: !live, set: () => setLive(S, sport, undefined) })]
      .concat(sides.map((v) => row(v, `Follow ${v}`, "value", { cur: live === v, detail: "its game live, else its latest final", set: () => setLive(S, sport, v) }))), 22);
  } else if (opt.key === "format") add("format", "Format", KALSHI_FORMATS.map((f) => row(f, f, "value", { cur: formatOf(S) === f, set: () => setFormat(S, f) })), 14);
  else if (opt.key === "shuffle") {
    const ev = add("shuffle", "Shuffle", SHUFFLE_EVERY.map((m) => row(String(m), m ? `every ${minutes(m)}` : "Off", "value", { cur: every === m, set: () => setShuffle(S, "every", m) })), 18);
    if (ev && ev.key !== "0") {
      const within = settingOf(S, "shuffle", "within") || "type";
      add("within", "From", SHUFFLE_WITHIN.map(([k, n]) => row(k, n, "value", { cur: within === k, set: () => setShuffle(S, "within", k) })), 24);
    }
  }
  return cols;
}
// A side's team, by hierarchy: the conference and division where ESPN has them (the US leagues), else the league's
// list; Scene's own and Random first. While / has text, one list of every team in the league that matches it.
function teamColumns(S, add, sport, side) {
  const d = S.teamData[teamsKey(S, sport)], v = settingOf(S, "teams", sport, side), league = leagueOf(S, sport)[1], title = side === "home" ? "Home" : "Away";
  const own = row("own", "Scene's own", "value", { cur: v === undefined, detail: "the colors and name the scene was drawn with", set: () => setTeam(S, sport, side, undefined) });
  const rnd = row("random", "Random", "value", { cur: v === "random", detail: `a fresh ${league} team at each game`, set: () => setTeam(S, sport, side, "random") });
  if (!d || d === "loading" || d === "failed") {
    add(side, title, [own, rnd, d === "failed" ? row("retry", `No ${league} teams from ESPN`, "retry", { detail: "Enter asks ESPN again" }) : row("wait", `Getting the ${league} teams...`, "note")], 28);
    return;
  }
  const teamRow = (t) => row(t.abbr, `${t.abbr.padEnd(4)} ${t.name}`, "value", { cur: v === t.abbr, set: () => setTeam(S, sport, side, t.abbr, t.name) });
  const q = S.query.trim().toLowerCase();
  if (q) { add(`${side}:find`, `${title} /${S.query}`, d.teams.filter((t) => t.abbr.toLowerCase().includes(q) || t.name.toLowerCase().includes(q)).map(teamRow), 30); return; }
  if (!d.groups || !d.groups.length) { add(side, title, [own, rnd].concat(d.teams.map(teamRow)), 30); return; }
  const holds = (g) => g.children.some((c) => c.teams.includes(v));
  const conf = add(side, title, [own, rnd].concat(d.groups.map((g) => row(g.abbr, g.abbr, "branch", { cur: holds(g), note: g.name === g.abbr ? "" : g.name, detail: g.name }))), 22);
  if (!conf || conf.kind !== "branch") return;
  const g = d.groups.find((x) => x.abbr === conf.key);
  const div = add(`${side}:${g.abbr}`, "Division", g.children.map((c) => row(c.name, c.name, "branch", { cur: c.teams.includes(v) })), 24);
  if (!div) return;
  const teams = g.children.find((c) => c.name === div.key).teams.map((a) => d.teams.find((t) => t.abbr === a) || { abbr: a, name: a });
  add(`${side}:${g.abbr}/${div.key}`, title, teams.map(teamRow), 30);
}
// ESPN's teams for the league whose rows are open, asked for once; until they come the team column says so
function ensureTeams(S, io) {
  const sport = sportShown(S), opt = themeColumns(S)[2];
  if (!sport || !opt || !["home", "away", "game"].includes(opt.rows[highlightOf(S, opt)].key)) return;
  const k = teamsKey(S, sport);
  if (S.teamData[k] !== undefined) return;
  if (!io || !io.loadTeams) { S.teamData[k] = "failed"; return; }
  S.teamData[k] = "loading";
  io.loadTeams(sport, leagueOf(S, sport)[0], (data) => { S.teamData[k] = data && Array.isArray(data.teams) && data.teams.length ? data : "failed"; });
}
// A shelf change. A team filter stays behind on the Themes shelf. Arriving on it with ← lands on its last column and
// with → or Tab on its first, so the arrows walk on through it; its choices are where they were.
function arriveShelf(S, io, dir) {
  if (S.teamFind) { S.query = ""; S.searching = false; S.teamFind = false; }
  if (S.groups[S.gi] !== THEMES) return;
  S.themeCol = dir < 0 ? themeColumns(S).length - 1 : 0;
  ensureTeams(S, io); themeSync(S);
}
// the focused column, after the chain has grown or shrunk; S.sel mirrors its highlight
function themeSync(S) {
  const cols = themeColumns(S);
  S.themeCol = Math.max(0, Math.min(S.themeCol, cols.length - 1));
  S.sel = highlightOf(S, cols[S.themeCol]); S.top = 0;
  return cols;
}
// A key on the Themes shelf; returns whether it was the shelf's.
function themeKey(S, str, name, key, io) {
  const cols = themeSync(S), f = S.themeCol, c = cols[f], hl = highlightOf(S, c);
  const enter = name === "return" || name === "enter" || name === "space", num = /^[1-9]$/.test(str || "") ? Number(str) : 0;
  const go = (k) => {
    const r = c.rows[clampTo(k, [0, c.rows.length - 1])];
    if (!r) return;
    S.themeSel[c.key] = r.key;
    S.msg = r.kind === "value" && !r.cur ? r.set() : r.detail || "";
  };
  if (name === "up" || str === "k") go(hl - 1);
  else if (name === "down" || str === "j") go(hl + 1);
  else if (name === "pageup") go(hl - S.listRows);
  else if (name === "pagedown") go(hl + S.listRows);
  else if (name === "home" || str === "g") go(0);
  else if (name === "end" || str === "G") go(c.rows.length - 1);
  else if (name === "left" || str === "h" || name === "backspace") {
    if (f > 0) S.themeCol = f - 1;
    else if (name === "backspace") S.msg = "This is the first column. ← goes to the shelf before this one.";
    else return false;
  } else if (name === "right" || str === "l") {
    if (f < cols.length - 1) S.themeCol = f + 1;
    else return false; // → on the last column goes on to the next shelf, as ← on the first goes back
  }
  else if (enter) {
    const r = c.rows[hl];
    if (!r) return true;
    if (r.kind === "apply") S.msg = applyScene(S, r.key);
    else if (r.kind === "random") S.msg = r.run();
    else if (r.kind === "retry") { delete S.teamData[teamsKey(S, sportShown(S))]; S.msg = "Asking ESPN again..."; }
    else {
      if (r.kind === "value" && !r.cur) S.msg = r.set();
      if (f < cols.length - 1) S.themeCol = f + 1;
    }
  } else if (num) {
    const r = c.rows.filter((x) => x.kind === "value" || x.kind === "apply" || x.kind === "branch")[num - 1];
    if (r) { S.themeSel[c.key] = r.key; S.msg = r.kind === "apply" ? applyScene(S, r.key) : r.kind === "value" && !r.cur ? r.set() : r.detail || ""; }
  } else if (str === "/") {
    const at = cols.findIndex((x) => /^(home|away)(:|$)/.test(x.key));
    if (at < 0) S.msg = "/ finds a team: highlight Home or Away in Options first.";
    else { S.searching = true; S.teamFind = true; S.query = ""; S.themeCol = at; S.msg = "Type part of a team's name or abbreviation; ↑↓ picks one, Esc clears."; }
  } else if (!(str === "-" || str === "_" || str === "+" || str === "=")) return false;
  return true;
}
// the columns as lines: the focused one and as many to its right as fit, then to its left, each scrolled to its
// highlight; ‹ and › at the edges say columns are off screen
function themeLines(S, width, height) {
  const cols = themeSync(S), f = S.themeCol, room = width - 2, want = cols.map((c) => Math.min(c.width, room));
  let a = f, b = f, used = want[f];
  while (b + 1 < cols.length && used + 1 + want[b + 1] <= room) used += 1 + want[++b];
  while (a > 0 && used + 1 + want[a - 1] <= room) used += 1 + want[--a];
  const w = want.slice(a, b + 1);
  w[w.length - 1] += room - used;
  const head = [], body = Array.from({ length: height }, () => []);
  for (let k = a; k <= b; k++) {
    const c = cols[k], cw = w[k - a], focus = k === f, hl = highlightOf(S, c);
    let top = Math.min(S.themeTop[c.key] || 0, hl);
    if (hl >= top + height) top = hl - height + 1;
    S.themeTop[c.key] = top = Math.max(0, Math.min(top, c.rows.length - height));
    head.push((focus ? E.amber + E.bold : E.dim) + fit(` ${c.title}`, cw) + E.reset);
    let n = 0;
    const nums = new Map(c.rows.filter((r) => r.kind === "value" || r.kind === "apply" || r.kind === "branch").map((r) => [r, ++n]));
    for (let i = 0; i < height; i++) {
      const r = c.rows[top + i];
      if (!r) { body[i].push(" ".repeat(cw)); continue; }
      const on = top + i === hl, num = !focus ? "" : nums.get(r) <= 9 ? `${nums.get(r)} ` : "  ";
      const cell = fit(`${on ? "›" : " "}${r.cur ? "●" : " "}${num}${r.label}${r.note ? `  ${r.note}` : ""}`, cw - 1) + (r.kind === "branch" ? "›" : " ");
      body[i].push(on && focus ? E.bgAmber + E.ink + E.bold + cell + E.reset : on ? E.bold + cell + E.reset : r.cur ? E.amber + cell + E.reset : r.kind === "value" || r.kind === "apply" || r.kind === "branch" ? cell : E.dim + cell + E.reset);
    }
  }
  const sep = E.dim + "│" + E.reset, edge = (on, ch) => on ? E.dim + ch + E.reset : " ";
  return [edge(a > 0, "‹") + head.join(sep) + edge(b < cols.length - 1, "›")].concat(body.map((cells) => " " + cells.join(sep) + " "));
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
  S.listRows = rows - 11 - (S.groups[S.gi] === THEMES ? 1 : 0); // the Themes shelf gives one row to its column titles
  if (S.groups[S.gi] === THEMES) themeSync(S);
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
  if (S.groups[S.gi] === THEMES) L.push(...themeLines(S, cols, S.listRows));
  for (let r = 0; r < (S.groups[S.gi] === THEMES ? 0 : S.listRows); r++) {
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
  else if (item && S.groups[S.gi] === THEMES) detail = item.detail || "";
  else if (item) detail = item.kind === "teach" || item.kind === "setting" ? item.blurb : item.kind === "none" ? item.blurb : item.kind === "clip" ? `${item.file}  ${spark(item.peaks)}` : item.kind === "voice" ? `${modelName(S)} model  ${S.lines.map((l, k) => k === S.sample ? `[${k + 1} ${l.label}]` : `${k + 1} ${l.label}`).join("  ")}  ·  ${item.id}, ${item.blurb}` : `${item.blurb}`;
  L.push(E.dim + " " + fit(detail, cols - 1) + E.reset);
  L.push(" " + fit(S.msg || "", cols - 1));
  const keys = S.editing ? "type the word   ⏎ keep   esc cancel" : S.searching ? "type to filter   ⏎ keep   esc clear" : S.groups[S.gi] === TEACH ? "↑↓ move  ⏎ change word  r record  space play it back  i teach it  R reset  q quit" : S.knob ? "↑↓ knob  -/+ change  ⏎ hear it  esc done  i install  q quit" : S.groups[S.gi] === SETTINGS ? "↑↓ move  -/+ change  ⏎ hear it / switch  i keep changes  r reset  q quit" : S.groups[S.gi] === THEMES ? "↑↓ choose  ←→ columns, and shelves at the ends  ⏎ open / apply / random  1-9 pick  / find a team  q quit" : S.groups[S.gi] === VOICES ? `↑↓ move  ⏎ hear  1-${S.lines.length} line  a all  o original/tuned  i use it  b books  r reset  q quit` : "↑↓ move  ←→ shelf  / find  ⏎ play  1-4 put on event  p theme  i install  r reset  m mute  q quit";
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
