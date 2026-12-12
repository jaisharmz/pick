"""Render each spoken-reply voice saying pick's sample lines (voice-lines.json), through both the
tuned model (the speak skill's kokoro-v1.0-prosody.onnx) and the original stock Kokoro, so the
soundboard plays any of them the moment you press a key instead of loading Kokoro (about 3 s).

Run with the speak skill's venv, isolated, by pick.mjs:
    ~/.local/share/speak/.venv/bin/python -I voice-samples.py <out-dir> <speed> <spec> [spec ...]

A spec is a voice (every line, both models, line 1 first), voice:N (line N in both models, the tuned
one first) or voice:N:model (that one file). They render in the order given; pick puts what you just
asked to hear first.

Each line is said the way a real reply is: the text goes through the speak skill's spokenForm
(`speak.mjs spoken`: "Jai" as "Jay", course codes, "Hey!!"), then through kokoro_say's own phonemes,
with the tuned model's hint markers, one sentence at a time. Where the speak skill's kokoro_say
can't be imported it falls back to plain text. It writes only <out-dir>/<voice>@<speed>.<model>.<n>.wav,
each to a temporary name first, so a half-written sample is never played, and skips files that
exist. A line takes about 2 s on the CPU, so pick asks for line 1 ahead and the rest on demand.
"""
import json
import os
import sys
import wave

import numpy as np

MODELS = os.path.expanduser("~/.local/share/speak/models")
MODEL_FILES = [f"{MODELS}/kokoro-v1.0-prosody.onnx", f"{MODELS}/kokoro-v1.0.onnx"]
# Voices made beyond the stock file (am_jai and any made later) are listed in the speak skill's
# registry, each with the .npz that holds its style tensor under its own name.
REGISTRY = f"{MODELS}/extra-voices.json"


def registered():
    """{voice name: path to its .npz}, for registry entries whose file exists."""
    try:
        with open(REGISTRY, encoding="utf-8") as f:
            entries = json.load(f).get("voices", [])
    except (OSError, ValueError):
        entries = [{"name": "am_jai", "file": "voices-jai.npz"}]  # from before the registry existed
    found = {}
    for entry in entries:
        path = entry.get("file") or ""
        path = path if os.path.isabs(path) else os.path.join(MODELS, path)
        if entry.get("name") and os.path.exists(path):
            found[entry["name"]] = path
    return found


def style_for(kokoro, voice, extras):
    """A stock voice by name, else its style tensor from its registered file, else None."""
    if voice in kokoro.voices:
        return voice
    if voice in extras:
        with np.load(extras[voice]) as pack:
            if voice in pack.files:
                return pack[voice]
            if len(pack.files) == 1:
                return pack[pack.files[0]]
    return None


def write_wav(path, samples, rate):
    pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2")
    with wave.open(path, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(pcm.tobytes())


HERE = os.path.dirname(os.path.abspath(__file__))
SPEAK_DIR = os.path.expanduser("~/.claude/skills/speak")
LINES = os.path.join(HERE, "voice-lines.json")
MODELS_BY_NAME = {"tuned": MODEL_FILES[0], "original": MODEL_FILES[1]}


def lines():
    with open(LINES, encoding="utf-8") as f:
        return [line["text"] for line in json.load(f)["lines"]]


def spoken(texts):
    """The texts as the speak skill will say them (speak.mjs spoken), else unchanged."""
    import subprocess
    try:
        out = subprocess.run(["node", os.path.join(SPEAK_DIR, "speak.mjs"), "spoken"], input=json.dumps(texts),
                             capture_output=True, text=True, timeout=20).stdout
        said = json.loads(out)
        return said if isinstance(said, list) and len(said) == len(texts) else texts
    except Exception:
        return texts


def say_path():
    """kokoro_say's sentence splitter and phonemizer, or None where the speak skill isn't installed."""
    try:
        sys.path.insert(0, SPEAK_DIR)
        import kokoro_say
        return kokoro_say
    except Exception as error:
        print(f"kokoro_say not importable ({error!r}); rendering plain text", file=sys.stderr)
        return None


def render(kokoro, ks, text, style, speed, hints):
    """One line the way kokoro_say speaks it: each sentence alone, joined by the short gap between clips."""
    if ks is None:
        return kokoro.create(text, voice=style, speed=speed, lang="en-us")
    parts, rate = [], 24000
    for sentence in ks.sentences(ks.wh_questions_fall(text)):
        samples, rate = kokoro.create(ks.phonemes(kokoro, sentence, hints), voice=style, speed=speed, lang="en-us", is_phonemes=True)
        parts += [samples, np.zeros(int(rate * 0.12), dtype=samples.dtype)]
    return np.concatenate(parts[:-1]), rate


def take_over(out_dir):
    """Newest wins: stop an older renderer writing into the same folder (a second pick, or one that quit
    and left its renderer going), since this run's list leads with what was just asked for."""
    import signal
    import subprocess
    mark = os.path.join(out_dir, ".renderer")
    try:
        with open(mark) as f:
            old = int(f.read().strip() or 0)
        command = subprocess.run(["ps", "-p", str(old), "-o", "command="], capture_output=True, text=True).stdout
        if old != os.getpid() and "voice-samples.py" in command:
            os.kill(old, signal.SIGTERM)
    except (OSError, ValueError):
        pass
    with open(mark, "w") as f:
        f.write(str(os.getpid()))


def main():
    out_dir, speed, specs = sys.argv[1], float(sys.argv[2]), sys.argv[3:]
    os.makedirs(out_dir, exist_ok=True)
    texts = lines()
    target = lambda voice, model, n: os.path.join(out_dir, f"{voice}@{speed:g}.{model}.{n}.wav")
    jobs = []  # (voice, line, model), in the order the specs ask, each once
    for spec in specs:
        voice, *rest = spec.split(":")
        numbers = [int(rest[0])] if rest and rest[0].isdigit() and 1 <= int(rest[0]) <= len(texts) else range(1, len(texts) + 1)
        models = [rest[1]] if len(rest) > 1 and rest[1] in MODELS_BY_NAME else ["tuned", "original"]
        for job in ((voice, n, model) for n in numbers for model in models):
            if job not in jobs and not os.path.exists(target(*job)):
                jobs.append(job)
    if not jobs:
        return
    take_over(out_dir)
    import onnxruntime
    from kokoro_onnx import Kokoro

    sessions = {}

    def kokoro_for(model):
        """The model by name, loaded once; the original stands in where the tuned one is missing."""
        path = MODELS_BY_NAME[model] if os.path.exists(MODELS_BY_NAME[model]) else MODEL_FILES[1]
        if path not in sessions:
            # the CPU loads this model in 0.6 s; CoreML takes 6 s and is no faster after (speak skill's note)
            session = onnxruntime.InferenceSession(path, providers=["CPUExecutionProvider"])
            sessions[path] = Kokoro.from_session(session, f"{MODELS}/voices-v1.0.bin")
        return sessions[path], path == MODEL_FILES[0]

    if not os.path.exists(MODEL_FILES[1]) and not os.path.exists(MODEL_FILES[0]):
        sys.exit("no Kokoro model found")
    ks, extras, said, unknown = say_path(), registered(), {}, set()
    for voice, n, model in jobs:
        final = target(voice, model, n)
        if voice in unknown or os.path.exists(final):
            continue
        kokoro, hints = kokoro_for(model)
        style = style_for(kokoro, voice, extras)
        if style is None:
            print(f"{voice}: not a stock voice and not in {os.path.basename(REGISTRY)}, skipped", file=sys.stderr)
            unknown.add(voice)
            continue
        if voice not in said:
            name = voice.split("_", 1)[-1]
            said[voice] = spoken([text.replace("{name}", name) for text in texts])
        samples, rate = render(kokoro, ks, said[voice][n - 1], style, speed, hints)
        temp = final + ".part"
        write_wav(temp, samples, rate)
        os.replace(temp, final)
        print(os.path.basename(final), flush=True)


if __name__ == "__main__":
    main()
