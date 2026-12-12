# pick

One terminal board for Claude Code: the sound on each hook event, the voice replies are read in, and the Claude app's theme. Its sounds are Night Guard: Five Nights at Freddy's sounds for Claude Code, in the spirit of [sounds.sh](https://www.sounds.sh/): pick a sound for each of the four hook events, tune it, install it with one command.

The sounds and the board work on their own. The Voices, Teach and Settings shelves drive a separate speak skill (spoken replies through Kokoro, not part of this repo) and show nothing to change without it, and the Themes shelf needs the Claude app themes mod, also not part of this repo.

Every sound is synthesized by `engine.js`; none comes from the games. The page and the installer run that same file, so a theme code from the page renders the same samples on your Mac (checked: identical sample sums in Chrome and Node).

## Use it

Open the page, build a theme, copy its install command. Or start from a preset:

```bash
node ~/Documents/pick/pick.mjs preview night1
```

```bash
node ~/Documents/pick/pick.mjs install night1
```

`install` renders four WAVs into `~/.claude/sounds/fnaf/` and adds one hook per event to `~/.claude/settings.json`. Other hooks are left alone, the old file is kept as `settings.json.fnaf-backup`, and `uninstall` puts the file back byte for byte. Each hook runs `afplay` in the background, so Claude Code never waits for a sound.

| Event | Hook | Plays when |
| --- | --- | --- |
| Prompt | `UserPromptSubmit` | you send a message |
| Alert | `Notification` | Claude needs you |
| Done | `TaskCompleted` | a background task finishes |
| Reply | `Stop` | Claude finishes replying |

Every install records what it put on each event in `~/.claude/sounds/fnaf/installed.json`, and the theme code in `~/.claude/sounds/fnaf/theme` when a code can express it (codes carry synthesized sounds only, so a clip on any event means no code). `status --json` prints that record with the live files, the mute state and the speak skill's per-event volumes. `install --spec file.json` installs a record in the same shape, clips included, which is how another tool applies a theme with clips in it.

Other commands: `list`, `play <sound> knob=value`, `render <sound> -o file.wav`, `status`, `mute`, `unmute`, `uninstall`. Flags: `--project` installs into `.claude/settings.json` of the current repo, `--use reply=~/clip.mp3` plays your own file on an event, `--off prompt` turns an event off, `--max 6` caps every sound at six seconds.

Presets: `night1` (nose honk, Phone Guy's "Hello, hello?", power out into the music box, 6 AM), `night2` (Balloon Boy, Mangle, Prize Corner box, laugh), `quiet` (monitor, light, power out, door), `nightmare` (laugh, Foxy, Golden Freddy, jumpscare).

## Terminal soundboard

```bash
pick
```

`pick` (the board, and every installer command too, as in `pick status`) and `fnaf-sounds` (the same installer under this repo's old name) are small scripts in `bin/`, linked into `~/.local/bin`. They expect the repo at `~/Documents/pick`; link them with `ln -s ~/Documents/pick/bin/pick ~/Documents/pick/bin/fnaf-sounds ~/.local/bin/`.

It lists the audio files in your clips folder (`~/Music/fnaf-clips` unless you pass `--clips <dir>`), grouped into shelves by file-name prefix, next to the 23 synthesized sounds. Press Enter to hear one, 1 to 4 to put it on Prompt, Alert, Done or Reply, and i to install. **No sound** sits at the top of every shelf: put it on an event and that event plays nothing. The **Voices** shelf at the end picks the voice for spoken replies. Each voice has six sample lines (`voice-lines.json`): a hello, a question, "oh, my bad" with acronyms, course codes, everyday talk, and the opening of Pride and Prejudice read as a book. The first five each show something the speak skill's tuned model changes.
- **Hearing them:** Enter plays the chosen line, 1 to 5 picks another, and a plays all five. o flips between the **tuned** model (the speak skill's adjusted Kokoro: questions rise, calmer pitch, your taught words) and the **original** stock Kokoro, so you can compare.
- **How they're made:** `voice-samples.py` renders each line on the speak skill's own Python, the way a real reply is said. That means its spokenForm (`speak.mjs spoken`), then kokoro_say's phonemes and hint markers. A line takes about 2 s, so pick makes ahead line 1 of the voice in use, your favorites and made voices, plus the whole set for the voice in use, and makes the rest when you ask.
- **The cache:** samples live in `~/.cache/fnaf-sounds/voices/<key>/`, keyed on the models, voice files, taught words, kokoro_say, the sampler and the lines as speak says them. A rebuilt model or a new pronunciation starts fresh samples, and the old folder is deleted.
- **Keeping it:** i makes the voice the reply voice through `speak.mjs voice <name>`, and the model through `speak.mjs prosody tuned|original`.
- **Books:** b makes the highlighted voice the one [Läsa](https://github.com/jaisharmz/lasa) reads audiobooks in, right away and apart from the reply voice. It writes `voice` into Läsa's `settings.json` beside the audio (`~/Library/Application Support/Lasa/Audio/`, or `LASA_AUDIO_ROOT`), and that voice's row is tagged books. Books already started keep their voice; `lasa listen --voice <name>` switches one.

The **Settings** shelf, last in the row (one left arrow from All), is how things play: each event's level against the spoken voice, all four together, how far the sounds drop while a mic is recording, the voice speed (0.7x to 1.6x), the voice model (tuned or original), and whether replies are spoken in every session. `-` and `+` change the highlighted row, and levels and speed play a short preview once you stop pressing. Sound effects and Everything (speech and sounds together, like `shh`) mute right away. On a synthesized sound, `t` opens its knobs (pitch, length, its own settings) with the same `-`, `+` and Enter.

The **Teach** shelf, just before Settings, teaches the voices a word the way you say it. Pick the word (Enter on Word; it starts as "hey"), press r and say it into your microphone for three seconds, press Space to hear the take, and press i: the speak skill's `teach` command measures the take and rebuilds the voice model, in the background, so every voice says it your way. pick records from the input macOS uses by default, by name, because AVFoundation's first device is often a virtual one, such as Zoom's. The first recording asks macOS for microphone access for your terminal. Words you've taught are listed with whether the voices have learned them yet; takes stay in `~/.cache/fnaf-sounds/teach`.

The **Themes** shelf, between Teach and Settings, switches the Claude app's look: the themes mod in `~/Documents/claude-mods` (its scenes, such as Snow pines: Friends, Cabin, and Night bus, then Off). Appearance, Type, Options, and then whatever the highlighted option holds sit side by side as columns, as in Finder's column view, as far as the terminal is wide. ↑ and ↓ change the focused column's choice, and the columns to its right follow at once. ← and → move between columns, and from the first or the last column they move on to the next shelf, as Tab does. Each column keeps its place when you leave it.
- **Appearance:** system, light, or dark, each with how many scenes it lists. System lists only the scenes that follow the computer's light or dark themselves. Light lists the light scenes and the ones that can show either, shown light, and dark does the same for dark.
- **Type:** Every type, then each theme with scenes for the appearance, with its count.
- **Options:** Scene (the type's scenes, each with five dots for how busy it is and ● on the one on show, then Off), Busy (any, or an exact level from 1 to 5), and Shuffle (a new scene every 5 minutes to 2 hours, from the type, anything for the appearance, or everything). A sports type adds the sport, the league (soccer by country, then the league or the World Cup's national teams), each side's team, and the game: its own simulated one or the real game of one of its teams. The US leagues' teams sit under their conference and division. The teams come from ESPN, kept a week in `~/.cache/fnaf-sounds/teams`, and `/` finds one by name. The Kalshi scene's type adds how it shows its market (chart, board, ticker, or field). The market itself is picked in the app's theme picker.
- **Random** ends most columns: Enter on it picks another appearance, type, busy level, or scene. As a team it is a setting of its own, a fresh team at each game.

Enter or a scene's number applies it, with no install step: pick writes the scene's id to `~/Documents/claude-mods/.themes-choice`, and every open desktop chat switches within a second. Every other choice is written as you make it to `~/Documents/claude-mods/.themes-settings.json`, one key at a time, and the file's other keys stay as they were. Type and busy only narrow what is listed and never switch the scene by themselves. The list comes from the mod's `themes/catalog.json`, which its build writes along with the scenes. A new theme shows up there without a change to pick.

The board opens on what is installed. Nothing you change is kept until you press i: the header says "● not installed" while you have changes, q asks once before dropping them, and r puts everything back to how it was when you opened the board, reinstalling the original if you installed in between. An install reaches open Claude Code sessions too, from their next event.

| Key | Does |
| --- | --- |
| ↑ ↓ or j k, PgUp PgDn | move (on Themes, change the focused column's choice) |
| ← → or Tab | change shelf (on Themes, ← → move between columns, and on to the next shelf from either end) |
| / | filter by name; Enter keeps it, Esc clears it (on Themes, find a team) |
| Enter or Space | play or stop the highlighted sound (on Themes, apply the scene, open the next column, or make a Random pick) |
| 1 2 3 4 | put it on Prompt, Alert, Done or Reply |
| - + | change the highlighted setting or knob |
| Backspace | on Themes, back one column |
| t | knobs for a synthesized sound (Esc closes) |
| r (on Teach) | record the word; R resets there |
| p | play the four events in order |
| i | install |
| m | mute or unmute the installed hooks |
| r | reset to how it was when you opened the board |
| q | quit (asks first if you have changes not installed) |

Each event's hook names a slot, `"~/.claude/sounds/fnaf"/<event>.*`, and the shell fills it with whatever file is there when the event fires. Claude Code keeps the hooks a session started with, so this fixed command is what lets an install reach open sessions: after the first install, installing only swaps the files in the slots and leaves `settings.json` alone, and an event that is off has an empty slot. Pressing i also hands every setting that changed to the speak skill through its own commands (`voice <name> --quiet`, `speed <x> --quiet`, `sounds level`, `sounds shift`, `sounds duck`, `always` or `never`), in one background run that finishes even if you quit. Installing copies each chosen clip into its slot and writes the hook format the speak skill expects: each hook skips the skill's child processes and asks its `sound-gain` helper for the volume (the event's level under the voice, ducked to a tenth while a mic is recording), falling back to `fnaf/volumes` and then to 1. It then asks the skill to re-measure the volumes so the new sounds sit under the voice. It measures WAV files, so an M4A clip plays at full volume. Your clips never enter this repo.

Another program can run the board as a child process: `spawn(node, ["pick.mjs", "pick", "--quiet"], { stdio: "inherit" })` after releasing the terminal (raw mode off, its own key listeners paused). The board restores the terminal and exits 0 on `q` or Ctrl-C, and 143 or 129 on SIGTERM or SIGHUP; `--quiet` skips its closing summary.

## Files

- `engine.js`: the synthesizer, the sound catalog, presets, theme codes and the WAV writer. Runs in the browser and in Node.
- `index.html`: the page. Published as an artifact with `engine.js` beside it.
- `pick.mjs`: the board's entry and the installer.
- `tools/check.mjs`: renders every sound and flags silent, clipped or overlong ones. `node tools/check.mjs out/` also writes the WAVs.
- `board.mjs`: the terminal soundboard behind `pick`.
- `voice-samples.py` and `voice-lines.json`: render each spoken-reply voice's sample lines through both models, on the speak skill's Python, so previews start at once. Made voices come from the speak skill's registry, `~/.local/share/speak/models/extra-voices.json`, so a new one needs no change here.
- `tools/board-test.mjs`: drives the soundboard with keypresses against a fake clips folder, no terminal needed.
- `tools/serve.mjs`: serves the page on port 7799 wrapped the way the artifact host wraps it.

## How the sounds are made

- Music boxes: struck steel tines, with overtones at 6.27x and 17.55x the pitch (a cantilever beam's modes), playing public-domain melodies: Bizet's Toreador March (1875), Henry Clay Work's My Grandfather's Clock (1876) and Pop Goes the Weasel. The notes come from published scores: the refrain as it appears in Bizet's Prelude to Carmen (Schirmer 1895 edition, engraved by the [Mutopia Project](https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=635)), and the 1876 sheet music of My Grandfather's Clock and the Pop Goes the Weasel melody as embedded in their Wikipedia articles. `tune=custom notes="..."` plays anything else.
- Voices (Phone Guy, Balloon Boy, Freddy's laugh, the 6 AM kids): formant synthesis. A buzz at the voice's pitch goes through four band-pass filters that move between vowel targets.
- Everything else: oscillators, filtered noise, plate and bell partials, a Freeverb room, tanh drive and a bit crusher.

Unofficial fan project. Five Nights at Freddy's and its characters belong to Scott Cawthon.
