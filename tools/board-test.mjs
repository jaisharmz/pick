// Drive the terminal soundboard without a terminal: scan a fake clips folder, press keys,
// check what each event holds, and print frames. node tools/board-test.mjs <scratch dir>
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { scanClips, createState, handleKey, renderFrame, visible, dirty, settingsCommands, guardSettings, readThemeSettings, writeThemeSetting, themeShows, themeColumns } from "../board.mjs";
const require = createRequire(import.meta.url);
const NG = require("../engine.js");
const dir = join(process.argv[2], "clips");
rmSync(dir, { recursive: true, force: true });
mkdirSync(join(dir, ".src"), { recursive: true });
// stand-in clips made from our own synthesized sounds
for (const [file, id] of [["call-night1-hello.wav", "phoneguy"], ["sfx-door-slam.wav", "door"], ["sfx-light-buzz.wav", "light"], ["ar-foxy.wav", "foxy"], ["hello.wav", "bbhello"]]) {
  const r = NG.render(id, {});
  writeFileSync(join(dir, file), NG.wav(r.data, r.sr));
}
spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", join(dir, "sfx-door-slam.wav"), join(dir, "sfx-door-m4a.m4a")]);
writeFileSync(join(dir, "get.sh"), "echo not audio\n");
writeFileSync(join(dir, ".src", "x.webm"), "");

const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
let fails = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) fails++; };

const lib = scanClips(dir);
check(lib.items.length === 6, `scan finds 6 clips and skips get.sh, dotfiles and .src (${lib.items.map((i) => i.file).join(", ")})`);
check(JSON.stringify(lib.groups.map((g) => g.label)) === JSON.stringify(["Phone calls", "AR", "Sound effects", "Other"]), `shelves in order: ${lib.groups.map((g) => `${g.label} ${g.count}`).join(", ")}`);
const door = lib.items.find((i) => i.file === "sfx-door-slam.wav");
check(Math.abs(door.seconds - NG.render("door", {}).seconds) < 0.01, `WAV length read from the header: ${door.seconds.toFixed(2)} s`);

let saved = null, installed = null, played = [];
const deps = { NG, project: false, muteFile: join(process.argv[2], "muted"), loadBoard: () => null, saveBoard: (s) => { saved = JSON.parse(JSON.stringify(s)); }, installSpec: (s) => { installed = s; return { path: "/fake/settings.json", lines: NG.EVENTS.map((e) => ({ event: e, label: s[e.key] ? "x" : null })), muted: false }; } };
const io = { play: (i) => played.push(i.name), stop: () => {}, playTheme: () => {}, save: deps.saveBoard, install: deps.installSpec, setMuted: (on) => on,
  applySettings: () => [], later: () => {}, previewLevel: () => {}, previewSpeed: () => {}, speak: () => {}, previewVoice: () => "now", applyVoice: () => {} };
const S = createState(deps, lib);
check(S.slots.prompt && S.slots.prompt.id === "honk" && S.slots.notification.id === "phoneguy", "no saved board, so it starts from Night 1");
const key = (str, name, extra) => handleKey(S, str, Object.assign({ name: name || str }, extra || {}), io);

key("/"); for (const ch of "door") key(ch, ch); key("\r", "return");
check(visible(S).length === 3 && visible(S).every((i) => /door/i.test(i.name)), `"/door" leaves the door clips and the synthesized Door slam (${visible(S).map((i) => i.name).join(", ")})`);
key("\r", "return");
check(played[0] === "sfx-door-m4a" || played[0] === "sfx-door-slam", `Enter previews the selected clip (${played[0]})`);
key("2");
check(S.slots.notification.type === "file" && /sfx-door/.test(S.slots.notification.path) && saved === null && dirty(S), "2 puts the clip on Alert, unsaved until i");
key("2");
check(S.slots.notification === null, "2 again takes it off");
key("escape", "escape");
check(S.query === "" && visible(S).length === 1 + 6 + NG.SOUNDS.length, "Esc clears the filter (No sound, 6 clips and the synthesized sounds)");
key(undefined, "right"); key(undefined, "right"); key(undefined, "right");
check(S.groups[S.gi] === "Sound effects", `right arrow steps through shelves to ${S.groups[S.gi]}`);
key(undefined, "left"); key(undefined, "left"); key(undefined, "left"); key(undefined, "left");
check(S.groups[S.gi] === "Settings", "left from All wraps around to the last shelf, Settings");
key(undefined, "left");
check(S.groups[S.gi] === "Synthesized", "and one more left is Synthesized");
key("j"); key("j"); key("4");
check(S.slots.response.type === "synth" && S.slots.response.id === visible(S)[2].id, `4 puts a synthesized sound on Reply (${S.slots.response.id})`);
key("i");
check(installed && installed.response.id === S.slots.response.id && /Installed/.test(S.msg), `i installs the board: "${S.msg}"`);
const fromInstall = createState(Object.assign({}, deps, { loadStart: () => ({ from: "installed", slots: { prompt: null, notification: { type: "file", path: door.path }, done: null, response: null } }) }), lib);
check(fromInstall.slots.prompt === null && fromInstall.slots.notification.path === door.path && /what is installed now/.test(fromInstall.msg), `a newer install is where the board starts: "${fromInstall.msg}"`);
let voiceSet = null;
const vdeps = Object.assign({}, deps, { readVoices: () => ({ all: ["af_bella", "am_santa", "bm_fable"], favorites: ["af_bella", "am_santa"], current: "am_santa" }),
  voiceLines: () => ["hello", "question", "oh, my bad", "courses", "everyday"].map((label) => ({ label, text: label })) });
let previewed = null;
const V = createState(vdeps, lib), vio = Object.assign({}, io, { previewVoice: (i) => { previewed = i.id; return "now"; }, applyVoice: (id) => { voiceSet = id; } });
check(V.groups[V.groups.length - 2] === "Voices" && !visible(V).some((i) => i.kind === "voice"), "Voices sits just before Settings and stays out of All");
V.gi = V.groups.indexOf("Voices"); V.sel = 0;
handleKey(V, "2", { name: "2" }, vio);
check(V.slots.prompt && V.slots.prompt.id === "honk" && previewed === "af_bella" && V.sample === 1 && /sample 2 \(question\), tuned model/.test(V.msg), `2 on a voice plays its second line and leaves the events alone: "${V.msg}"`);
handleKey(V, "9", { name: "9" }, vio);
check(V.sample === 1, "a number past the last line does nothing");
previewed = null; handleKey(V, "\r", { name: "return" }, vio);
check(previewed === "af_bella" && voiceSet === null && V.voice === "af_bella" && V.sample === 1 && dirty(V) && /i use it/.test(V.msg), "Enter replays the chosen line and holds the voice until i");
// b on a voice makes it Läsa's book voice, at once and apart from the reply voice
let bookSet = null;
const B = createState(Object.assign({}, vdeps, { readBookVoice: () => "af_heart", setBookVoice: (id) => { bookSet = id; return id; } }), lib);
B.gi = B.groups.indexOf("Voices"); B.sel = 2;
handleKey(B, "b", { name: "b" }, vio);
check(bookSet === "bm_fable" && B.bookVoice === "bm_fable" && B.voice === "am_santa" && /reads new books in fable/.test(B.msg), `b sets the book voice and leaves the reply voice: "${B.msg}"`);
check(renderFrame(B, 120, 22).map(strip).some((line) => /fable.*books/.test(line)), "the book voice's row says books");
const noLasa = createState(vdeps, lib); noLasa.gi = noLasa.groups.indexOf("Voices"); noLasa.sel = 0;
handleKey(noLasa, "b", { name: "b" }, vio);
check(/isn't set up/.test(noLasa.msg), "without Läsa, b says so");
const vlines = renderFrame(V, 120, 22).map(strip);
check(vlines.some((l) => /\[2 question\]/.test(l)) && vlines.some((l) => /1-5 line\s+a all\s+o original\/tuned/.test(l)), "the detail line marks the chosen line, and the keys line lists 1-5, a and o");
let all = null; handleKey(V, "a", { name: "a" }, Object.assign({}, vio, { previewAll: (i) => { all = i.id; return "soon"; } }));
check(all === "af_bella" && /Making bella's 5 samples/.test(V.msg), "a makes and plays all five lines");
handleKey(V, "i", { name: "i" }, Object.assign({}, vio, { install: deps.installSpec, applySettings: (f, to) => { if (to.voice !== f.voice) voiceSet = to.voice; return []; } }));
check(voiceSet === "af_bella" && !dirty(V), "i makes the previewed voice the reply voice");
const vf = renderFrame(V, 90, 22).map(strip);
check(vf[0].includes("voice bella") && vf.some((l) => /● bella/.test(l)) && vf.every((l) => l.length <= 90), "the header and the list show the voice in use, inside 90 columns");
const N = createState(deps, lib);
check(visible(N)[0].kind === "none" && N.groups.slice(0, -1).every((g, k) => { N.gi = k; return visible(N)[0].kind === "none"; }), "No sound heads every shelf");
N.gi = 0; N.sel = 0;
handleKey(N, "1", { name: "1" }, io);
check(N.slots.prompt === null && /Prompt plays nothing/.test(N.msg) && saved === null, "1 on No sound turns Prompt off, unsaved until i");
check(renderFrame(N, 90, 22).map(strip).some((l) => /No sound\s+off: 1/.test(l)), "the No sound row shows which events are off");
N.query = "silent"; check(visible(N).length === 1 && visible(N)[0].kind === "none", "a search for silent finds No sound");
// quitting, resetting and installing
let installs = [], voiceTo = [];
const qio = Object.assign({}, io, { install: (sl) => { installs.push(JSON.parse(JSON.stringify(sl))); return { path: "/fake", lines: NG.EVENTS.map((e) => ({ event: e, label: sl[e.key] ? "x" : null })), muted: false }; }, previewVoice: () => "now", applyVoice: (id) => voiceTo.push(id) });
const Q = createState(Object.assign({}, vdeps), lib);
handleKey(Q, "q", { name: "q" }, qio);
check(Q.quit === true && !Q.discard, "q with nothing changed quits at once");
const Q2 = createState(Object.assign({}, vdeps), lib); Q2.sel = 0;
handleKey(Q2, "1", { name: "1" }, qio);           // Prompt off (No sound is row 0)
handleKey(Q2, "q", { name: "q" }, qio);
check(!Q2.quit && /aren't installed/.test(Q2.msg), "the first q with changes asks before quitting");
handleKey(Q2, "q", { name: "q" }, qio);
check(Q2.quit && Q2.discard && installs.length === 0, "the second q quits and drops the changes, installing nothing");
const R = createState(Object.assign({}, vdeps), lib); R.sel = 0;
handleKey(R, "1", { name: "1" }, qio);
handleKey(R, "r", { name: "r" }, qio);
check(R.slots.prompt && R.slots.prompt.id === "honk" && !dirty(R) && installs.length === 0, "r before installing goes back and installs nothing");
handleKey(R, "1", { name: "1" }, qio);
handleKey(R, "i", { name: "i" }, qio);
check(installs.length === 1 && installs[0].prompt === null && !dirty(R) && /open ones too/.test(R.msg), "i installs and says open sessions get it");
handleKey(R, "R", { name: "r", shift: true }, qio);
check(installs.length === 2 && installs[1].prompt && installs[1].prompt.id === "honk" && /reinstalled/.test(R.msg), "r after an install reinstalls how it was when pick opened");
const VQ = createState(Object.assign({}, vdeps), lib); VQ.gi = VQ.groups.indexOf("Voices"); VQ.sel = 0;
handleKey(VQ, "\r", { name: "return" }, qio);
handleKey(VQ, "q", { name: "q" }, qio); handleKey(VQ, "q", { name: "q" }, qio);
check(voiceTo.length === 0 && VQ.discard && VQ.base.voice === "am_santa", "a previewed voice is unsaved, and quitting without i leaves the reply voice alone");
const VR = createState(Object.assign({}, vdeps), lib); VR.gi = VR.groups.indexOf("Voices"); VR.sel = 0;
const vsent = [], vrio = Object.assign({}, qio, { applySettings: (f, to) => { const c = settingsCommands(NG, f, to); vsent.push(...c.map((x) => x.join(" "))); return c; } });
handleKey(VR, "\r", { name: "return" }, vrio); handleKey(VR, "i", { name: "i" }, vrio); handleKey(VR, "r", { name: "r" }, vrio);
check(vsent.join(",") === "voice af_bella --quiet,voice am_santa --quiet" && VR.voice === "am_santa" && !dirty(VR), `i sets bella quietly and r sets santa back: ${vsent.join(" | ")}`);
check(renderFrame(Q2, 100, 24).map(strip)[0].includes("● not installed"), "the header says when there are changes not installed");
// the Settings shelf and the knob panel, against a stand-in for the speak skill
const speakStub = { speech: "always", muted: false, voice: "am_santa", speed: 1.05, speedRange: [0.7, 1.6], levels: { prompt: -8, notification: -8, done: -8, response: -8 }, levelRange: [-40, 0], duckDb: -20 };
let later = [], spoke = [], applied = [];
const sio = Object.assign({}, qio, { later: (k, fn, ms) => later.push([k, ms]), previewLevel: () => {}, previewSpeed: () => {}, speak: (a) => spoke.push(a.join(" ")),
  applySettings: (from, to) => { const c = settingsCommands(NG, from, to); applied.push(c.map((x) => x.join(" "))); return c; } });
const T = createState(Object.assign({}, vdeps, { readSpeak: () => JSON.parse(JSON.stringify(speakStub)) }), lib);
check(T.groups[T.groups.length - 1] === "Settings" && T.groups[T.groups.length - 3] === "Voices", "Settings is the last shelf, after Voices and Teach");
T.gi = T.groups.length - 1; T.sel = 0;
const rows = visible(T).map((r) => r.id);
check(rows.join(",") === "level:prompt,level:notification,level:done,level:response,all,duck,speed,prosody,speech,effects,quiet", `its rows: ${rows.join(", ")}`);
handleKey(T, "+", { name: "+" }, sio); handleKey(T, "+", { name: "+" }, sio);
check(T.cfg.levels.prompt === -6 && dirty(T) && later.length === 2 && later.every((l) => l[0] === "level" && l[1] === 600), "+ raises Prompt 1 dB a press and waits 600 ms before the preview");
T.sel = rows.indexOf("all"); handleKey(T, "-", { name: "-" }, sio);
check(T.cfg.levels.prompt === -7 && T.cfg.levels.response === -9, "All four levels moves them together");
T.sel = rows.indexOf("speed"); handleKey(T, "+", { name: "+" }, sio);
check(T.cfg.speed === 1.1, "voice speed steps by 0.05");
for (let k = 0; k < 20; k++) handleKey(T, "+", { name: "+" }, sio);
check(T.cfg.speed === 1.6, "speed stops at 1.6");
T.sel = rows.indexOf("duck"); handleKey(T, "-", { name: "-" }, sio);
T.sel = rows.indexOf("speech"); handleKey(T, "\r", { name: "return" }, sio);
check(T.cfg.duck === -21 && T.cfg.speech === "per-session", "while-you-talk drops a dB; Enter switches spoken replies to per-session");
T.sel = rows.indexOf("prosody");
check(T.cfg.prosody === "tuned" && renderFrame(T, 100, 26).map(strip).some((l) => /Voice model\s+tuned/.test(l)), "the voice model starts tuned when speak doesn't say");
handleKey(T, "\r", { name: "return" }, sio);
check(T.cfg.prosody === "original" && dirty(T) && settingsCommands(NG, T.base, T).some((c) => c.join(" ") === "prosody original --quiet"), "Enter on Voice model switches to the original model, sent as speak prosody original on i");
handleKey(T, "\r", { name: "return" }, sio);
check(T.cfg.prosody === "tuned", "and back to tuned");
T.gi = T.groups.indexOf("Voices"); T.sel = 0;
handleKey(T, "o", { name: "o" }, Object.assign({}, sio, { previewVoice: () => "now" }));
check(T.cfg.prosody === "original" && /original model/.test(T.msg) && renderFrame(T, 110, 26).map(strip)[0].includes("original"), `o on a voice flips to the original model and says so in the header: "${T.msg}"`);
handleKey(T, "o", { name: "o" }, Object.assign({}, sio, { previewVoice: () => "now" }));
check(T.cfg.prosody === "tuned" && T.voice === "af_bella", "o again is back to tuned; hearing a voice holds it like Enter");
T.voice = T.base.voice; // put the voice back so the install below sends only the Settings changes
T.gi = T.groups.length - 1; T.sel = rows.indexOf("quiet"); handleKey(T, "\r", { name: "return" }, sio);
check(spoke.join() === "quiet" && T.allQuiet, "Everything goes quiet right away through speak quiet");
check(renderFrame(T, 100, 26).map(strip).every((l) => l.length <= 100) && renderFrame(T, 100, 26).map(strip).some((l) => /Prompt level .* -7 dB\s+•/.test(l)), "the Settings rows draw with bars and mark what changed");
handleKey(T, "i", { name: "i" }, sio);
check(JSON.stringify(applied[0]) === JSON.stringify(["speed 1.6 --quiet", "sounds level -7 prompt", "sounds level -9 notification", "sounds level -9 done", "sounds level -9 response", "sounds duck -21", "never"]) && !dirty(T),
  `i sends speak exactly what changed: ${applied[0].join(" | ")}`);
handleKey(T, "r", { name: "r" }, sio);
check(JSON.stringify(applied[1]) === JSON.stringify(["speed 1.05 --quiet", "sounds level -8 prompt", "sounds level -8 notification", "sounds level -8 done", "sounds level -8 response", "sounds duck -20", "always"]) && T.cfg.speed === 1.05,
  `r puts the opening settings back through speak: ${applied[1].join(" | ")}`);
// knobs
const K = createState(Object.assign({}, vdeps, { readSpeak: () => JSON.parse(JSON.stringify(speakStub)) }), lib);
K.gi = K.groups.indexOf("Synthesized"); K.sel = visible(K).findIndex((i) => i.id === "honk");
handleKey(K, "t", { name: "t" }, sio);
check(K.knob && K.knob.id === "honk" && visible(K)[0].k === "pitch", "t opens Freddy's nose's knobs");
handleKey(K, "+", { name: "+" }, sio); handleKey(K, "+", { name: "+" }, sio);
check(K.knobs.honk.pitch === 2 && K.slots.prompt.p.pitch === 2 && dirty(K), "+ turns pitch up two steps, and Prompt (which plays it) takes the change");
K.sel = visible(K).findIndex((d) => d.k === "honks"); handleKey(K, "+", { name: "+" }, sio);
check(K.knobs.honk.honks === 2, "the sound's own knobs work too (Honks 2)");
check(renderFrame(K, 90, 24).map(strip).some((l) => /Knobs: Freddy's nose/.test(l)) && renderFrame(K, 90, 24).map(strip).every((l) => l.length <= 90), "the panel draws inside 90 columns");
handleKey(K, undefined, { name: "escape" }, sio);
check(!K.knob && visible(K)[K.sel].id === "honk", "Esc closes the knobs and lands back on the sound");
const Kq = createState(Object.assign({}, vdeps, { readSpeak: () => JSON.parse(JSON.stringify(speakStub)) }), lib);
Kq.gi = Kq.groups.length - 1; Kq.sel = 0; applied = [];
handleKey(Kq, "+", { name: "+" }, sio); handleKey(Kq, "q", { name: "q" }, sio); handleKey(Kq, "q", { name: "q" }, sio);
check(Kq.discard && applied.length === 0, "quitting without i sends speak nothing");
// the guard: a setting changed elsewhere while pick was open is left alone on i
const opened = { voice: "am_santa", cfg: { speed: 1.05, levels: { prompt: -8, notification: -8, done: -8, response: -8 }, duck: -20, speech: "always" } };
const wanted = JSON.parse(JSON.stringify(opened)); wanted.cfg.speed = 1.2; wanted.cfg.levels.prompt = -6; wanted.voice = "af_bella";
const elsewhere = { voice: "am_santa", speed: 1.3, levels: { prompt: -8, notification: -8, done: -8, response: -8 }, duckDb: -20, speech: "always" };
const g = guardSettings(opened, wanted, elsewhere), gc = settingsCommands(NG, g.from, g.to).map((c) => c.join(" "));
check(g.skipped.join() === "speed" && gc.join(" | ") === "voice af_bella --quiet | sounds level -6 prompt", `speed changed elsewhere is left at 1.3; the rest still goes: ${gc.join(" | ")}`);
const g2 = guardSettings(opened, wanted, Object.assign({}, elsewhere, { speed: 1.05, voice: "bm_fable" }));
const openedP = JSON.parse(JSON.stringify(opened)); openedP.cfg.prosody = "tuned";
const wantedP = JSON.parse(JSON.stringify(openedP)); wantedP.cfg.prosody = "original";
const g3 = guardSettings(openedP, wantedP, Object.assign({}, elsewhere, { speed: 1.05, prosody: "original" }));
check(g3.skipped.join() === "prosody" && settingsCommands(NG, g3.from, g3.to).length === 0, "a model switched elsewhere is kept, and nothing is sent");
check(g2.skipped.join() === "voice" && g2.to.voice === "bm_fable", "a voice switched elsewhere is kept, not overwritten");
check(guardSettings(opened, wanted, null).skipped.length === 0, "without the speak skill there is nothing to compare, so nothing is skipped");
// made voices: the list and the label come from the speak skill's status, nothing hard-coded
const M = createState(Object.assign({}, deps, { readSpeak: () => Object.assign(JSON.parse(JSON.stringify(speakStub)), { voices: ["af_heart", "am_jai", "am_sam"], favorites: ["af_heart"], voice: "af_heart",
  extraVoices: { am_jai: { label: "American male, made to sound like you" }, am_sam: { label: "made from sample recordings" } } }) }), lib);
const mv = M.items.filter((i) => i.kind === "voice");
check(mv.length === 3 && mv[1].blurb === "American male, made to sound like you" && mv[2].blurb === "made from sample recordings" && mv[0].blurb === "American female",
  "the Voices shelf takes its list and made voices' labels from speak's status");
// the Teach shelf: record a word the way Jai says it, teach it on i
let recorded = [], taughtCalls = [];
const tio = Object.assign({}, sio, { record: (phrase) => recorded.push(phrase), playTake: () => {}, teach: (phrase, file) => taughtCalls.push([phrase, file]) });
const W = createState(Object.assign({}, vdeps, { readSpeak: () => Object.assign(JSON.parse(JSON.stringify(speakStub)), { taught: [{ phrase: "yo", learned: true }, { phrase: "okay", learned: false }] }) }), lib);
check(W.groups.slice(-3).join(",") === "Voices,Teach,Settings", "Teach sits between Voices and Settings");
W.gi = W.groups.indexOf("Teach"); W.sel = 0;
check(visible(W).map((r) => r.id).join(",") === "phrase,take,send,taught:yo,taught:okay", "its rows: the word, the take, teach it, then taught words");
handleKey(W, "\r", { name: "return" }, tio); for (const ch of "\b\b\b") handleKey(W, ch, { name: "backspace" }, tio); for (const ch of "hiya") handleKey(W, ch, { name: ch }, tio); handleKey(W, "\r", { name: "return" }, tio);
check(W.teach.phrase === "hiya" && !W.editing, "Enter on Word lets you type a new word");
handleKey(W, "\r", { name: "return" }, tio); handleKey(W, "x", { name: "x" }, tio); handleKey(W, undefined, { name: "escape" }, tio);
check(W.teach.phrase === "hiya", "Esc while typing keeps the old word");
handleKey(W, "r", { name: "r" }, tio);
check(recorded.join() === "hiya" && W.teach.state === "recording" && W.slots.prompt && W.slots.prompt.id === "honk", "r on the Teach shelf records the word, and does not reset");
W.teach.take = "/tmp/hiya.wav"; W.teach.seconds = 2.9; W.teach.state = "take";
check(dirty(W) && renderFrame(W, 100, 26).map(strip).some((l) => /Your recording\s+2\.9 s take/.test(l)), "a take shows its length and counts as a change not yet kept");
handleKey(W, "i", { name: "i" }, Object.assign({}, tio, { install: deps.installSpec }));
check(JSON.stringify(taughtCalls) === JSON.stringify([["hiya", "/tmp/hiya.wav"]]) && W.teach.state === "learning" && /Teaching "hiya"/.test(W.msg), "i hands the take to speak teach and says it's learning");
check(renderFrame(W, 100, 26).map(strip).every((l) => l.length <= 100) && renderFrame(W, 100, 26).map(strip).some((l) => /taught: okay\s+stored, not learned yet/.test(l)), "taught words show whether the voices learned them");
const W2 = createState(Object.assign({}, vdeps, { readSpeak: () => JSON.parse(JSON.stringify(speakStub)) }), lib); W2.gi = W2.groups.indexOf("Teach");
W2.teach.take = "/tmp/a.wav"; W2.teach.state = "take"; taughtCalls = [];
handleKey(W2, "q", { name: "q" }, tio); handleKey(W2, "q", { name: "q" }, tio);
check(W2.discard && taughtCalls.length === 0, "quitting without i teaches nothing");
const W3 = createState(Object.assign({}, vdeps, { readSpeak: () => JSON.parse(JSON.stringify(speakStub)) }), lib); W3.gi = W3.groups.indexOf("Teach");
W3.teach.take = "/tmp/b.wav"; W3.teach.state = "take";
handleKey(W3, "R", { name: "r", shift: true }, tio);
check(!W3.teach.take && !dirty(W3), "R resets, and drops an untaught take");
check(!createState(vdeps, lib).groups.includes("Teach"), "without the speak skill there is no Teach shelf");
for (let k = 0; k < 40; k++) key(undefined, "down");
check(S.sel === visible(S).length - 1, "the cursor stops at the last row");

for (const [c, r] of [[100, 26], [60, 18]]) {
  key(undefined, "right"); // All
  const lines = renderFrame(S, c, r).map(strip);
  check(lines.length === r && lines.every((l) => l.length <= c), `a ${c}x${r} frame fits the terminal`);
  console.log(lines.map((l) => "  |" + l).join("\n"));
}
// the Themes shelf: the themes mod's catalog, applied at once and apart from the sounds
let themeWrites = [];
const catalog = { rows: [{ id: "friends", name: "Snow pines: Friends", blurb: "friends in the snow" }, { id: "cabin", name: "Snow pines: Cabin", blurb: "by the fire" }, { id: "off", name: "Off", blurb: "the app's own look" }], current: "friends" };
const TH = createState(Object.assign({}, deps, { readThemes: () => JSON.parse(JSON.stringify(catalog)), setTheme: (id) => { themeWrites.push(id); return id; } }), lib);
check(TH.groups.indexOf("Themes") === TH.groups.indexOf("Settings") - 1, "with a catalog, a Themes shelf sits just before Settings");
check(!createState(deps, lib).groups.includes("Themes"), "without one there is no Themes shelf");
TH.gi = TH.groups.indexOf("Themes"); TH.sel = 0;
for (let k = 0; k < 3; k++) handleKey(TH, undefined, { name: "right" }, io); // Appearance, Type, Options, then the Scene column
check(visible(TH).map((i) => i.key).join(",") === "friends,cabin,off,random", "it lists the catalog's scenes, off and random, in order");
const slotsBefore = JSON.stringify(TH.slots);
handleKey(TH, "j", { name: "j" }, io); handleKey(TH, "\r", { name: "return" }, io);
check(themeWrites.join() === "cabin" && TH.theme === "cabin" && /Cabin/.test(TH.msg), `Enter applies the highlighted theme at once: "${TH.msg}"`);
handleKey(TH, "3", { name: "3" }, io);
check(themeWrites.join() === "cabin,off" && TH.sel === 2, "a number picks that row");
handleKey(TH, "4", { name: "4" }, io);
check(JSON.stringify(TH.slots) === slotsBefore && themeWrites.length === 2 && !dirty(TH), "number keys never put a theme on a sound event, and themes never need i");
const frame = renderFrame(TH, 100, 26).map(strip);
check(frame.some((l) => /●\d? ?Off/.test(l)) && frame.some((l) => /Themes 3/.test(l)), "the frame marks the current theme and counts the shelf");
// The columns: Appearance | Type | Options | what the highlighted option holds, side by side. ↑↓ change the focused
// column's choice and it is written at once; ←→ move between columns. The type names are made up: the board reads them
// from the catalog, and the sports options follow the scenes' ids (football, soccer...), not the type's name.
const setFile = join(process.argv[2], ".themes-settings.json");
writeFileSync(setFile, JSON.stringify({ look: "system", type: "", busy: 0, teams: { football: { home: "SF", away: "KC" }, soccer: { league: "eng.1" } }, kalshi: { event: "E1", market: "M1" }, later: 1 }));
const scene = (id, theme, busy, looks) => ({ id, name: `${theme}: ${id}`, theme, busy, looks, blurb: id });
const catalog2 = { rows: [scene("friends", "Snow pines", 2, ["light", "dark"]), scene("classic", "Snow pines", 1, ["light", "dark"]), scene("life-night", "Automata", 4, ["dark"]),
  scene("life-paper", "Automata", 4, ["light"]), scene("life-still", "Automata", 1, ["dark"]), scene("football", "Ballgames", 5, ["dark"]), scene("football-classic", "Ballgames", 4, ["dark"]),
  scene("soccer", "Ballgames", 5, ["dark"]), scene("basketball", "Ballgames", 5, ["light"]), scene("sky-constellations", "Sky", 1, ["light", "dark"]), scene("kalshi", "Markets", 2, ["light", "dark"]),
  { id: "off", name: "Off", blurb: "the app's own look" }], current: "friends" };
const team = (abbr, name) => ({ abbr, name });
const TEAMS = {
  "football/nfl": { teams: [team("BUF", "Buffalo Bills"), team("DAL", "Dallas Cowboys"), team("KC", "Kansas City Chiefs"), team("SF", "San Francisco 49ers")],
    groups: [{ abbr: "AFC", name: "American Football Conference", children: [{ name: "AFC East", teams: ["BUF"] }, { name: "AFC West", teams: ["KC"] }] },
      { abbr: "NFC", name: "National Football Conference", children: [{ name: "NFC East", teams: ["DAL"] }, { name: "NFC West", teams: ["SF"] }] }] },
  "soccer/eng.1": { teams: [team("ARS", "Arsenal"), team("CHE", "Chelsea")], groups: [] },
  "soccer/esp.1": { teams: [team("BAR", "Barcelona"), team("RMA", "Real Madrid")], groups: [] },
};
let choiceWrites = [], teamAsks = [];
const fio = Object.assign({}, io, { loadTeams: (sport, lg, done) => { teamAsks.push(`${sport}/${lg}`); done(TEAMS[`${sport}/${lg}`] || null); } });
const fdeps = (file, extra) => Object.assign({}, deps, { readThemes: () => JSON.parse(JSON.stringify(catalog2)), setTheme: (id) => { choiceWrites.push(id); return id; }, random: () => 0,
  readThemeSettings: () => readThemeSettings(file), setThemeSetting: (keys, value) => writeThemeSetting(file, keys, value) }, extra || {});
const onDisk = () => JSON.parse(readFileSync(setFile, "utf8"));
const press = (X, str, name) => handleKey(X, str, { name: name || str }, fio);
const arrow = (X, dir, n) => { for (let k = 0; k < (n || 1); k++) press(X, undefined, dir); };
const columns = (X) => themeColumns(X);
const titles = (X) => columns(X).map((c) => c.title).join(" | ");
const focused = (X) => columns(X)[X.themeCol];
const column = (X, key) => columns(X).find((c) => c.key === key);
const listing = (X, key) => column(X, key).rows.map((r) => r.note && /^\d+$/.test(r.note) ? `${r.label} ${r.note}` : r.label).join(", ");
const marked = (X, key) => { const c = column(X, key); return c.rows.filter((r) => r.cur).map((r) => r.key).join(); };
const lines = (X, c) => renderFrame(X, c || 150, 30).map(strip);
const F = createState(fdeps(setFile), lib); F.gi = F.groups.indexOf("Themes");
const slotsF = JSON.stringify(F.slots);
check(titles(F) === "Appearance | Type | Options | Scene" && focused(F).key === "look" && visible(F)[F.sel].key === "system", `the shelf opens as four columns, on the saved appearance: ${titles(F)}`);
check(lines(F)[8].includes("Appearance") && lines(F)[8].includes("Scene") && lines(F).some((l) => /System  4\s+│/.test(l)), "all four sit side by side in a wide terminal, under their titles");
check(listing(F, "look") === "System 4, Light 6, Dark 9, Random", `system counts only the scenes that follow the computer themselves: ${listing(F, "look")}`);
arrow(F, "down");
check(onDisk().look === "light" && onDisk().later === 1 && listing(F, "type") === "Every type 6, Snow pines 2, Automata 1, Ballgames 1, Sky 1, Markets 1, Random", `↓ writes light at once, and the Type column follows: ${listing(F, "type")}`);
arrow(F, "down");
check(onDisk().look === "dark" && listing(F, "type") === "Every type 9, Snow pines 2, Automata 2, Ballgames 3, Sky 1, Markets 1, Random", "↓ again is dark");
arrow(F, "down"); press(F, "\r", "return");
check(onDisk().look === "system" && visible(F)[F.sel].key === "random" && /Random: System/.test(F.msg), `Enter on Random picks another appearance and writes it: "${F.msg}"`);
arrow(F, "up");
check(onDisk().look === "dark", "↑ from Random is back on a real choice, and writes it");
arrow(F, "right");
check(focused(F).key === "type" && visible(F)[F.sel].key === "", "→ moves to the Type column, on its current choice");
arrow(F, "down", 3);
check(onDisk().type === "Ballgames" && column(F, "opt").rows.map((r) => r.key).join() === "scene,busy,sport,home,away,game,shuffle", `↓ through the types writes each; Ballgames gets the sports options: ${column(F, "opt").rows.map((r) => r.key).join()}`);
arrow(F, "right");
check(focused(F).key === "opt" && column(F, "scene").rows.map((r) => r.key).join() === "football,football-classic,soccer,off,random", "the Scene column, right of Options, lists the type's scenes, Off and Random");
arrow(F, "right"); arrow(F, "down"); press(F, "\r", "return");
check(choiceWrites.join() === "football-classic" && marked(F, "scene") === "football-classic", "↓ then Enter applies a scene and ● moves to it");
press(F, "3"); press(F, "4"); press(F, "5");
check(choiceWrites.join() === "football-classic,soccer,off" && JSON.stringify(F.slots) === slotsF, "numbers apply the scene in that place, Random has none, and no number touches a sound event");
press(F, "G"); press(F, "\r", "return");
check(choiceWrites.join() === "football-classic,soccer,off,football" && /Random: Ballgames: football/.test(F.msg), `Enter on the scenes' Random applies one of them: "${F.msg}"`);
check(lines(F).some((l) => /●\d? ?football  •••••  football/.test(l)), "scene rows carry ●, their busy dots and their blurb");
arrow(F, "left"); arrow(F, "down");
check(titles(F) === "Appearance | Type | Options | Busy" && listing(F, "busy") === "Any 3, ••••· 1, ••••• 2, Random", `↓ to Busy in Options swaps the last column for its levels: ${listing(F, "busy")}`);
arrow(F, "right"); arrow(F, "down");
check(onDisk().busy === 4 && listing(F, "type") === "Every type 2, Automata 1, Ballgames 1, Random", "↓ to a level writes it exactly, and the columns to the left count again");
arrow(F, "up");
check(onDisk().busy === 0, "↑ is any again");
arrow(F, "left"); arrow(F, "down"); arrow(F, "right"); arrow(F, "down");
const before = readFileSync(setFile, "utf8");
check(column(F, "sport").rows.map((r) => r.key).join() === "football,soccer" && marked(F, "sport") === "soccer" && readFileSync(setFile, "utf8") === before, "the Sport column switches the options to soccer, writing nothing");
arrow(F, "left");
check(column(F, "opt").rows.map((r) => r.key).join() === "scene,busy,sport,league,home,away,game,shuffle", "soccer adds a League row");
arrow(F, "down"); arrow(F, "right");
check(focused(F).key === "country" && marked(F, "country") === "England" && listing(F, "country").startsWith("England, Spain, Germany") && titles(F).endsWith("Country | League"), `League opens by country, then the league: ${titles(F)}`);
arrow(F, "down");
check(listing(F, "league:Spain") === "LaLiga" && onDisk().teams.soccer.league === "eng.1", "↓ to Spain lists its league without choosing it");
arrow(F, "right"); press(F, "\r", "return");
check(onDisk().teams.soccer.league === "esp.1" && onDisk().teams.football.home === "SF", "Enter on LaLiga writes the league, keeping the other sports");
arrow(F, "right");
check(F.groups[F.gi] === "Settings", "→ on the last column moves on to the next shelf");
arrow(F, "left");
check(F.groups[F.gi] === "Themes" && focused(F).key === "league:Spain" && F.themeSel.country === "Spain",
  "← from it comes back onto the last column, every column where it was");
arrow(F, "left", 2); arrow(F, "down");
check(teamAsks.join() === "soccer/esp.1" && listing(F, "home") === "Scene's own, Random, BAR  Barcelona, RMA  Real Madrid", `Home asks ESPN for LaLiga once and lists its teams after Scene's own and Random: ${listing(F, "home")}`);
arrow(F, "right"); arrow(F, "down");
check(onDisk().teams.soccer.home === "random" && onDisk().teams.soccer.league === "esp.1", "Random as a team writes \"random\", a fresh team at each game");
arrow(F, "down");
check(onDisk().teams.soccer.home === "BAR", "↓ to Barcelona writes BAR");
press(F, "/"); for (const ch of "real") press(F, ch);
check(focused(F).key === "home:find" && listing(F, "home:find") === "RMA  Real Madrid" && onDisk().teams.soccer.home === "BAR", "/ and some letters narrow the team column to what matches, writing nothing yet");
press(F, "\r", "return"); press(F, "\r", "return");
check(onDisk().teams.soccer.home === "RMA", "Enter keeps the filter, and Enter again picks Real Madrid");
press(F, undefined, "escape");
check(F.query === "" && focused(F).key === "home", "Esc clears it and the column is the league's list again");
arrow(F, "left"); arrow(F, "up", 2); arrow(F, "right"); arrow(F, "up"); arrow(F, "left"); arrow(F, "down", 1);
check(column(F, "opt").rows.map((r) => r.key).join() === "scene,busy,sport,home,away,game,shuffle" && titles(F) === "Appearance | Type | Options | Home | Division | Home",
  `football's Home opens by conference and division where ESPN has them: ${titles(F)}`);
check(marked(F, "home") === "NFC" && marked(F, "home:NFC") === "NFC West" && marked(F, "home:NFC/NFC West") === "SF", "each level starts on the one holding the team the file names (SF)");
arrow(F, "right", 2); arrow(F, "up");
check(listing(F, "home:NFC/NFC East") === "DAL  Dallas Cowboys" && onDisk().teams.football.home === "SF", "↑ to NFC East shows its teams without choosing one");
arrow(F, "right"); press(F, "\r", "return");
check(onDisk().teams.football.home === "DAL" && onDisk().teams.football.away === "KC", "Enter on Dallas writes DAL and keeps the away team");
arrow(F, "left", 3); arrow(F, "down", 2); arrow(F, "right"); arrow(F, "down");
check(listing(F, "game") === "Simulated, Follow DAL, Follow KC" && onDisk().live.football === "DAL", "Game follows a real game of either team");
arrow(F, "up");
check(!("football" in onDisk().live), "and Simulated takes the key out");
arrow(F, "left"); arrow(F, "down"); arrow(F, "right"); arrow(F, "down");
check(onDisk().shuffle.every === 5 && titles(F).endsWith("Shuffle | From"), `Shuffle every 5 minutes is written, and a From column opens: ${titles(F)}`);
arrow(F, "right"); arrow(F, "down");
check(onDisk().shuffle.within === "look" && onDisk().shuffle.every === 5, "From: anything for the look");
arrow(F, "left", 3); arrow(F, "down", 2);
check(onDisk().type === "Markets" && column(F, "opt").rows.map((r) => r.key).join() === "scene,busy,format,shuffle", "Markets, the Kalshi scene's type, has a Format option");
arrow(F, "right");
check(visible(F)[F.sel].key === "shuffle", "Options is still on Shuffle, where it was left");
arrow(F, "up"); arrow(F, "right"); arrow(F, "down");
check(onDisk().kalshi.format === "board" && onDisk().kalshi.market === "M1" && /M1/.test(column(F, "opt").rows.find((r) => r.key === "format").detail), "Format board is written and the market is kept");
arrow(F, "left", 2); arrow(F, "right");
check(visible(F)[F.sel].key === "format", "each column keeps its place when you move away and back");
arrow(F, "left"); arrow(F, "up");
check(onDisk().type === "Sky" && column(F, "opt").rows.map((r) => r.key).join() === "scene,busy,shuffle", "a type with no options of its own has just Scene, Busy and Shuffle");
press(F, "G"); press(F, "\r", "return");
check(onDisk().type !== "Sky" && /^Random: /.test(F.msg), `the types' Random picks another type: "${F.msg}"`);
check(JSON.stringify(F.slots) === slotsF && !dirty(F), "after all of it, no sound event changed and nothing waits on i");
check([150, 100, 60].every((c) => columns(F).every((x, k) => { F.themeCol = k; const l = renderFrame(F, c, 24).map(strip); return l.every((s) => s.length <= c) && l[8].includes(x.title.slice(0, 6)); })), "at 150, 100 and 60 columns every frame fits, and the focused column is always in view");
F.themeCol = 0; arrow(F, "left");
check(F.groups[F.gi] === "Synthesized", "← on the first column goes to the shelf before");
arrow(F, "right");
check(F.groups[F.gi] === "Themes" && F.themeCol === 0, "→ comes back onto the first column");
press(F, "\t", "tab");
check(F.groups[F.gi] === "Settings", "Tab changes shelf from any column, as everywhere");
// no team list from ESPN
const nio = Object.assign({}, io, { loadTeams: (sport, lg, done) => { teamAsks.push("none"); done(null); } });
writeFileSync(setFile, JSON.stringify({ look: "dark", type: "Ballgames" }));
const G = createState(fdeps(setFile), lib); G.gi = G.groups.indexOf("Themes"); G.themeCol = 2;
handleKey(G, undefined, { name: "down" }, nio); handleKey(G, undefined, { name: "down" }, nio); handleKey(G, undefined, { name: "down" }, nio);
check(listing(G, "home").endsWith("No NFL teams from ESPN"), `without ESPN the team column says so: ${listing(G, "home")}`);
const asks = teamAsks.length; handleKey(G, undefined, { name: "right" }, nio); handleKey(G, "G", { name: "G" }, nio); handleKey(G, "\r", { name: "return" }, nio);
check(teamAsks.length === asks + 1, "and Enter on it asks again");
// the settings file as the board finds it: unknown values, broken, garbled, missing, unwritable
writeFileSync(setFile, JSON.stringify({ look: "sepia", type: "Nope", busy: 9 }));
check(JSON.stringify(createState(fdeps(setFile), lib).themeView) === JSON.stringify({ look: "system", type: "", busy: 0 }), "values the mod would not know open as system, all and any");
writeFileSync(setFile, "{ not json");
const F4 = createState(fdeps(setFile), lib); F4.gi = F4.groups.indexOf("Themes");
check(F4.themeView.look === "system", "a broken settings file opens as the defaults");
arrow(F4, "down");
check(JSON.stringify(onDisk()) === JSON.stringify({ look: "light" }), "and the first choice writes a whole file again");
writeFileSync(setFile, JSON.stringify({ teams: "garbled", later: 1 }));
writeThemeSetting(setFile, ["teams", "football", "home"], "SF");
check(onDisk().teams.football.home === "SF" && onDisk().later === 1, "a setting under a garbled key starts that key fresh and keeps the rest");
const missing = join(process.argv[2], "missing-themes-settings.json"); rmSync(missing, { force: true });
const F5 = createState(fdeps(missing), lib); F5.gi = F5.groups.indexOf("Themes");
arrow(F5, "down", 2);
check(readThemeSettings(missing).look === "dark", "a missing settings file is made by the first choice");
check(readdirSync(process.argv[2]).every((f) => !f.endsWith(".tmp")), "writes leave no temporary file behind");
const F6 = createState(fdeps(missing, { setThemeSetting: () => { throw new Error("EACCES: permission denied"); } }), lib); F6.gi = F6.groups.indexOf("Themes");
arrow(F6, "up");
check(F6.themeView.look === "light" && /Not saved: EACCES/.test(F6.msg), `a write that fails still moves, and says it was not saved: "${F6.msg}"`);
check(themeShows({ id: "x", theme: "T", busy: 2 }, { look: "dark", type: "", busy: 0 }) && themeShows({ id: "x", theme: "T", busy: 2 }, { look: "light", type: "T", busy: 2 }) && themeShows({ id: "x" }, { look: "system", type: "", busy: 0 }), "a scene with no looks of its own shows in light, dark and system, as the mod's build says");
check(!themeShows({ id: "x", looks: ["dark"] }, { look: "system", type: "", busy: 0 }) && themeShows({ id: "x", looks: ["dark"] }, { look: "dark", type: "", busy: 0 }) && !themeShows({ id: "x", looks: ["dark"] }, { look: "light", type: "", busy: 0 }) && themeShows({ id: "x", looks: ["light", "dark"] }, { look: "light", type: "", busy: 0 }),
  "a dark-only scene shows under dark alone; a two-way one under all three");

process.exit(fails ? 1 : 0);
