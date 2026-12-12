// Drive the terminal soundboard without a terminal: scan a fake clips folder, press keys,
// check what each event holds, and print frames. node tools/board-test.mjs <scratch dir>
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { scanClips, createState, handleKey, renderFrame, visible, dirty, settingsCommands, guardSettings, readThemeSettings, writeThemeSetting, themeShows } from "../board.mjs";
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
handleKey(TH, "\r", { name: "return" }, io); handleKey(TH, "\r", { name: "return" }, io); // system, then All types: this catalog has no types, so no settings step
check(visible(TH).map((i) => i.id).join(",") === "friends,cabin,off", "it lists the catalog's scenes and off, in order");
const slotsBefore = JSON.stringify(TH.slots);
handleKey(TH, "j", { name: "j" }, io); handleKey(TH, "\r", { name: "return" }, io);
check(themeWrites.join() === "cabin" && TH.theme === "cabin" && /Cabin/.test(TH.msg), `Enter applies the highlighted theme at once: "${TH.msg}"`);
handleKey(TH, "3", { name: "3" }, io);
check(themeWrites.join() === "cabin,off" && TH.sel === 2, "a number picks that row");
handleKey(TH, "4", { name: "4" }, io);
check(JSON.stringify(TH.slots) === slotsBefore && themeWrites.length === 2 && !dirty(TH), "number keys never put a theme on a sound event, and themes never need i");
const frame = renderFrame(TH, 100, 26).map(strip);
check(frame.some((l) => /● Off/.test(l)) && frame.some((l) => /Themes 3/.test(l)), "the frame marks the current theme and counts the shelf");
// The steps: appearance, type (with busy), the type's own settings when it has any, then the scene. Each choice goes
// into the themes mod's settings file at once, keeping its other keys. The type names are made up: the board reads
// them from the catalog, and the settings step follows the scenes (each sport, the Kalshi scene), not the name.
const setFile = join(process.argv[2], ".themes-settings.json");
writeFileSync(setFile, JSON.stringify({ look: "system", type: "", busy: 0, teams: { football: { home: "SF", away: "KC" }, soccer: { league: "eng.1" } }, kalshi: { event: "E1", market: "M1" }, later: 1 }));
const scene = (id, theme, busy, looks) => ({ id, name: `${theme}: ${id}`, theme, busy, looks, blurb: id });
const catalog2 = { rows: [scene("friends", "Snow pines", 2, ["light", "dark"]), scene("classic", "Snow pines", 1, ["light", "dark"]), scene("life-night", "Automata", 4, ["dark"]),
  scene("life-paper", "Automata", 4, ["light"]), scene("life-still", "Automata", 1, ["dark"]), scene("football", "Ballgames", 5, ["dark"]), scene("soccer", "Ballgames", 5, ["dark"]),
  scene("basketball", "Ballgames", 5, ["light"]), scene("sky-constellations", "Sky", 1, ["light", "dark"]), scene("kalshi", "Markets", 2, ["light", "dark"]), { id: "off", name: "Off", blurb: "the app's own look" }], current: "friends" };
const TEAMS = { football: [{ abbr: "DAL", name: "Dallas Cowboys" }, { abbr: "KC", name: "Kansas City Chiefs" }, { abbr: "SF", name: "San Francisco 49ers" }], soccer: [{ abbr: "ARS", name: "Arsenal" }, { abbr: "CHE", name: "Chelsea" }] };
let choiceWrites = [], teamAsks = [];
const fio = Object.assign({}, io, { loadTeams: (sport, lg, done) => { teamAsks.push(`${sport}/${lg}`); done(TEAMS[sport] || null); } });
const fdeps = (file, extra) => Object.assign({}, deps, { readThemes: () => JSON.parse(JSON.stringify(catalog2)), setTheme: (id) => { choiceWrites.push(id); return id; },
  readThemeSettings: () => readThemeSettings(file), setThemeSetting: (keys, value) => writeThemeSetting(file, keys, value) }, extra || {});
const ids = (X) => visible(X).map((i) => i.id).join(",");
const onDisk = () => JSON.parse(readFileSync(setFile, "utf8"));
const press = (X, str, name) => handleKey(X, str, { name: name || str }, fio);
const lines = (X, c) => renderFrame(X, c || 100, 30).map(strip);
const crumb = (X) => lines(X)[8].trim(); // the line under the shelf names
const F = createState(fdeps(setFile), lib); F.gi = F.groups.indexOf("Themes"); F.sel = 0;
const slotsF = JSON.stringify(F.slots);
check(ids(F) === "system,light,dark" && crumb(F) === "[appearance]", `step 1 is the appearance: "${crumb(F)}"`);
check(lines(F).some((l) => /1 ● system\s+4 scenes/.test(l)) && lines(F).some((l) => /2   light\s+6 scenes/.test(l)) && lines(F).some((l) => /3   dark\s+8 scenes/.test(l)), "each appearance counts the scenes it lists, and ● marks the saved one");
const SY = createState(fdeps(setFile), lib); SY.gi = SY.groups.indexOf("Themes"); SY.sel = 0; handleKey(SY, "\r", { name: "return" }, fio);
check(visible(SY).filter((i) => i.kind === "themetype").map((i) => `${i.name} ${i.scenes.length}`).join(", ") === "All types 4, Snow pines 2, Sky 1, Markets 1",
  "system lists only the scenes that follow the computer themselves: no one-way Automata or sports, and their types do not appear");
press(F, "3");
check(onDisk().look === "dark" && onDisk().later === 1 && onDisk().kalshi.market === "M1" && F.themeStep === "type" && crumb(F) === "dark  ›  [type]", `3 picks dark, writes it with the other keys kept, and goes on to the type: "${crumb(F)}"`);
check(F.themeTypes.join() === "Snow pines,Automata,Ballgames,Sky,Markets", "the types come from the catalog, once each, in its order");
const typeRows = () => visible(F).filter((i) => i.kind === "themetype").map((i) => `${i.name} ${i.scenes.length}`).join(", ");
check(visible(F)[0].id === "busy" && typeRows() === "All types 8, Snow pines 2, Automata 2, Ballgames 2, Sky 1, Markets 1" && visible(F)[F.sel].name === "All types", `step 2 lists only types with dark scenes, each with a count, under the busy row: ${typeRows()}`);
check(lines(F).some((l) => /4   Ballgames\s+2 scenes\s+football, soccer/.test(l)), "a type's row names its scenes");
press(F, "k"); for (let k = 0; k < 4; k++) press(F, "+");
check(onDisk().busy === 4 && typeRows() === "All types 1, Automata 1" && lines(F).some((l) => /Busy\s+any  1  2  3  \[4\]  5\s+•/.test(l)), `busy 4 is an exact level, written at once, and narrows the types: ${typeRows()}`);
for (let k = 0; k < 4; k++) press(F, "-");
check(onDisk().busy === 0 && typeRows().startsWith("All types 8"), "- goes back to any");
press(F, "4");
check(onDisk().type === "Ballgames" && F.themeStep === "spec" && ids(F) === "which,home,away,live" && teamAsks.join() === "football/nfl" && crumb(F) === "dark  ›  Ballgames  ›  [settings]",
  `a type whose scenes have settings gets step 3, starting on football with ESPN's NFL teams: "${crumb(F)}"`);
let sf = lines(F);
check(sf.some((l) => /Sport\s+\[football\]  soccer/.test(l)) && sf.some((l) => /Home\s+‹ SF  San Francisco 49ers ›\s+•/.test(l)) && sf.some((l) => /Away\s+‹ KC  Kansas City Chiefs ›/.test(l)) && sf.some((l) => /Game\s+simulated/.test(l)),
  "the settings rows show the sport, each side's team from the file, and a simulated game");
F.sel = 1; press(F, "-");
check(onDisk().teams.football.home === "KC" && onDisk().teams.football.away === "KC" && onDisk().teams.soccer.league === "eng.1" && /Home: KC \(Kansas City Chiefs\)/.test(F.msg), `- on Home steps to the team before and writes only that key: "${F.msg}"`);
press(F, "+"); press(F, "+");
check(!("home" in onDisk().teams.football) && onDisk().teams.football.away === "KC" && /scene's own/.test(F.msg), "past the last team is the scene's own, which takes the key out");
press(F, "-");
check(onDisk().teams.football.home === "SF", "and - comes back round to SF");
F.sel = 3; press(F, "+");
check(onDisk().live.football === "SF" && /follows SF's real game/.test(F.msg), `+ on Game follows the home team's real game: "${F.msg}"`);
press(F, "+"); press(F, "+");
check(!("football" in onDisk().live), "then the away team's, then simulated again, which takes the key out");
F.sel = 0; press(F, "+");
check(teamAsks.join() === "football/nfl,soccer/eng.1" && lines(F).some((l) => /Home\s+‹ scene's own ›/.test(l)), "+ on Sport switches to soccer, asks for the league the file names, and shows the scene's own teams");
F.sel = 1; press(F, "+");
check(onDisk().teams.soccer.home === "ARS" && onDisk().teams.soccer.league === "eng.1", "a soccer team goes in beside its league");
press(F, "\r", "return");
check(F.themeStep === "scene" && ids(F) === "football,soccer,off" && visible(F)[F.sel].id === "soccer" && crumb(F) === "dark  ›  Ballgames  ›  soccer ARS v away, simulated  ›  [scene]",
  `Enter goes on to the scenes, on the sport just set, and the breadcrumb carries every choice: "${crumb(F)}"`);
check(lines(F).some((l) => /1   Ballgames: football\s+••••• football/.test(l)) && lines(F).some((l) => /2   Ballgames: soccer/.test(l)), "scene rows keep their numbers and busy dots");
press(F, "\r", "return");
check(choiceWrites.join() === "soccer" && F.theme === "soccer" && lines(F).some((l) => /● Ballgames: soccer/.test(l)), "Enter applies the scene, writes the choice, and ● moves to it");
press(F, undefined, "backspace");
check(F.themeStep === "spec" && /\[settings\]$/.test(crumb(F)), "Backspace steps back to the settings");
press(F, undefined, "left");
check(F.themeStep === "type" && F.groups[F.gi] === "Themes", "left steps back too, to the type, and stays on the shelf");
press(F, undefined, "backspace"); press(F, undefined, "backspace");
check(F.themeStep === "look" && F.groups[F.gi] === "Themes" && /first step/.test(F.msg), "back to the appearance, where Backspace goes nowhere");
press(F, undefined, "left");
check(F.groups[F.gi] === "Synthesized", "left on the first step goes to the shelf before, as on every shelf");
press(F, undefined, "right");
check(F.groups[F.gi] === "Themes" && F.themeStep === "look" && visible(F)[F.sel].id === "dark", "coming back lands on the saved appearance");
press(F, "\r", "return"); press(F, "5");
check(onDisk().type === "Sky" && F.themeStep === "scene" && ids(F) === "sky-constellations,off" && crumb(F) === "dark  ›  Sky  ›  [scene]", `a type with no settings of its own skips step 3: "${crumb(F)}"`);
press(F, undefined, "backspace");
check(F.themeStep === "type", "and Backspace from its scenes goes straight back to the type");
press(F, "6");
check(F.themeStep === "spec" && ids(F) === "format" && /Market: M1/.test(lines(F, 120)[27]), "the Kalshi scene's type has one setting, its format, and shows the market the file holds");
press(F, "+");
check(onDisk().kalshi.format === "board" && onDisk().kalshi.market === "M1" && onDisk().kalshi.event === "E1", "+ sets the format to board and keeps the market");
press(F, "7"); press(F, "1");
check(F.themeStep === "spec" && choiceWrites.join() === "soccer" && /Enter goes on/.test(F.msg), "numbers on the settings step apply nothing");
press(F, "\r", "return"); press(F, "1");
check(choiceWrites.join() === "soccer,kalshi" && crumb(F) === "dark  ›  Markets  ›  kalshi as a board  ›  [scene]", `1 applies the first listed scene: "${crumb(F)}"`);
check(JSON.stringify(F.slots) === slotsF && !dirty(F), "after all of it, no sound event changed and nothing waits on i");
check([100, 60].every((c) => ["look", "type", "spec", "scene"].every((st) => { F.themeStep = st; return renderFrame(F, c, 20).map(strip).every((l) => l.length <= c); })), "every step's frame fits 100 and 60 columns");
// no team list, one sport, no teams yet; the file opened as it was left
const nio = Object.assign({}, io, { loadTeams: (sport, lg, done) => { teamAsks.push("none"); done(null); } });
const G = createState(fdeps(setFile), lib); G.gi = G.groups.indexOf("Themes"); G.sel = themeAt(G);
function themeAt(X) { return visible(X).findIndex((i) => i.id === X.themeView.look); }
handleKey(G, "\r", { name: "return" }, nio); handleKey(G, "4", { name: "4" }, nio);
check(G.themeStep === "spec" && lines(G, 120).some((l) => /no team list from ESPN/.test(l)), "without ESPN the team rows say so");
const asks = teamAsks.length; G.sel = 1; handleKey(G, "+", { name: "+" }, nio);
check(teamAsks.length === asks + 1 && /No team list/.test(G.msg) && onDisk().teams.football.home === "SF", "and - or + asks again, changing nothing");
writeFileSync(setFile, JSON.stringify({ look: "light", type: "Ballgames", busy: 5 }));
const H = createState(fdeps(setFile), lib); H.gi = H.groups.indexOf("Themes"); H.sel = themeAt(H);
check(visible(H)[H.sel].id === "light", "the board opens on the appearance the file holds");
press(H, "\r", "return");
check(visible(H)[H.sel].name === "Ballgames" && visible(H).filter((i) => i.kind === "themetype").map((i) => i.name).join() === "All types,Ballgames", "then on the type it holds, at its busy level");
press(H, "\r", "return");
check(ids(H) === "home,away,live" && teamAsks[teamAsks.length - 1] === "basketball/nba", "one sport at this look has no Sport row");
H.sel = 2; press(H, "+");
check(/Pick a home or away team first/.test(H.msg) && !onDisk().live, "a live game needs a team to follow first");
// the settings file as the board finds it: unknown values, broken, garbled, missing, unwritable
writeFileSync(setFile, JSON.stringify({ look: "sepia", type: "Nope", busy: 9 }));
check(JSON.stringify(createState(fdeps(setFile), lib).themeView) === JSON.stringify({ look: "system", type: "", busy: 0 }), "values the mod would not know open as system, all and any");
writeFileSync(setFile, "{ not json");
const F4 = createState(fdeps(setFile), lib); F4.gi = F4.groups.indexOf("Themes"); F4.sel = 0;
check(F4.themeView.look === "system", "a broken settings file opens as the defaults");
press(F4, "2");
check(JSON.stringify(onDisk()) === JSON.stringify({ look: "light" }), "and the first choice writes a whole file again");
writeFileSync(setFile, JSON.stringify({ teams: "garbled", later: 1 }));
writeThemeSetting(setFile, ["teams", "football", "home"], "SF");
check(onDisk().teams.football.home === "SF" && onDisk().later === 1, "a setting under a garbled key starts that key fresh and keeps the rest");
const missing = join(process.argv[2], "missing-themes-settings.json"); rmSync(missing, { force: true });
const F5 = createState(fdeps(missing), lib); F5.gi = F5.groups.indexOf("Themes"); F5.sel = 0;
press(F5, "3");
check(readThemeSettings(missing).look === "dark", "a missing settings file is made by the first choice");
check(readdirSync(process.argv[2]).every((f) => !f.endsWith(".tmp")), "writes leave no temporary file behind");
const F6 = createState(fdeps(missing, { setThemeSetting: () => { throw new Error("EACCES: permission denied"); } }), lib); F6.gi = F6.groups.indexOf("Themes"); F6.sel = 0;
press(F6, "2");
check(F6.themeView.look === "light" && F6.themeStep === "type" && /Not saved: EACCES/.test(F6.msg), `a write that fails still moves on, and says it was not saved: "${F6.msg}"`);
check(themeShows({ id: "x", theme: "T", busy: 2 }, { look: "dark", type: "", busy: 0 }) && themeShows({ id: "x", theme: "T", busy: 2 }, { look: "light", type: "T", busy: 2 }) && themeShows({ id: "x" }, { look: "system", type: "", busy: 0 }), "a scene with no looks of its own shows in light, dark and system, as the mod's build says");
check(!themeShows({ id: "x", looks: ["dark"] }, { look: "system", type: "", busy: 0 }) && themeShows({ id: "x", looks: ["dark"] }, { look: "dark", type: "", busy: 0 }) && !themeShows({ id: "x", looks: ["dark"] }, { look: "light", type: "", busy: 0 }) && themeShows({ id: "x", looks: ["light", "dark"] }, { look: "light", type: "", busy: 0 }),
  "a dark-only scene shows under dark alone; a two-way one under all three");

process.exit(fails ? 1 : 0);
