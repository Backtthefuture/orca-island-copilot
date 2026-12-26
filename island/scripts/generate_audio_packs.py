#!/usr/bin/env python3
"""
Generate 3 offline CESP (openpeon.json) audio packs for Orca Island Copilot:
  1. sanguo   - 《三国志》军师包 (Chinese strategist voice + guqin / war drum / bronze bell)
  2. warcraft - 经典魔兽苦工致敬包 (Classic RTS peon voice + anvil / horn / parchment)
  3. zen      - 禅意木鱼 & 心流器乐包 (Zero-voice 528Hz singing bowl, wooden fish, chimes, soft pulse)

All processing is completely offline (zero speaker playback).
"""

import json
import math
import os
import shutil
import struct
import subprocess
import tempfile
import wave
from pathlib import Path

SR = 44100
PACKS_ROOT = Path(__file__).resolve().parent.parent / "packs"


def write_wav(path: Path, samples_l: list[float], samples_r: list[float] | None = None) -> None:
    if samples_r is None:
        samples_r = samples_l
    n = min(len(samples_l), len(samples_r))
    peak = max((max(abs(samples_l[i]), abs(samples_r[i])) for i in range(n)), default=1.0)
    scale = 0.88 / peak if peak > 0.88 else 1.0
    frames = bytearray()
    for i in range(n):
        l = max(-1.0, min(1.0, samples_l[i] * scale))
        r = max(-1.0, min(1.0, samples_r[i] * scale))
        frames.extend(struct.pack("<hh", int(l * 32767), int(r * 32767)))
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(bytes(frames))


def mix_add(buf: list[float], sig: list[float], start_sec: float, gain: float = 1.0) -> None:
    offset = int(start_sec * SR)
    for i, s in enumerate(sig):
        idx = offset + i
        if 0 <= idx < len(buf):
            buf[idx] += s * gain


def synth_guqin_pluck(freq: float, dur: float = 1.2) -> list[float]:
    n = int(dur * SR)
    out = [0.0] * n
    # Warm plucked string with rich odd/even harmonics and subtle pitch glide
    for i in range(n):
        t = i / SR
        env = math.exp(-t * 3.1) * (1.0 - math.exp(-t * 220.0))
        glide = 1.0 + 0.008 * math.exp(-t * 25.0)
        f = freq * glide
        val = (
            1.00 * math.sin(2 * math.pi * f * t)
            + 0.48 * math.sin(2 * math.pi * f * 2 * t) * math.exp(-t * 1.4)
            + 0.22 * math.sin(2 * math.pi * f * 3 * t) * math.exp(-t * 2.5)
            + 0.10 * math.sin(2 * math.pi * f * 4 * t) * math.exp(-t * 4.0)
        )
        out[i] = val * env * 0.45
    return out


def synth_war_drum(dur: float = 0.75, f_start: float = 148.0, f_end: float = 54.0) -> list[float]:
    n = int(dur * SR)
    out = [0.0] * n
    phase = 0.0
    for i in range(n):
        t = i / SR
        f = f_end + (f_start - f_end) * math.exp(-t * 14.0)
        phase += 2 * math.pi * f / SR
        body = math.sin(phase) * math.exp(-t * 5.2)
        punch = math.sin(phase * 2.07) * math.exp(-t * 18.0) * 0.4
        attack = 1.0 - math.exp(-t * 450.0)
        out[i] = (body + punch) * attack * 0.85
    return out


def synth_bronze_bell(freq: float = 587.33, dur: float = 1.6) -> list[float]:
    n = int(dur * SR)
    out = [0.0] * n
    partials = [(1.0, 1.0, 2.0), (2.01, 0.55, 3.2), (2.76, 0.30, 4.5), (4.12, 0.16, 6.2)]
    for i in range(n):
        t = i / SR
        attack = 1.0 - math.exp(-t * 320.0)
        val = 0.0
        for ratio, amp, decay in partials:
            val += amp * math.sin(2 * math.pi * freq * ratio * t) * math.exp(-t * decay)
        out[i] = val * attack * 0.45
    return out


def synth_anvil(dur: float = 0.7) -> list[float]:
    n = int(dur * SR)
    out = [0.0] * n
    partials = [(980.0, 0.7, 7.0), (1470.0, 0.55, 8.5), (2185.0, 0.4, 11.0), (3310.0, 0.25, 14.0)]
    for i in range(n):
        t = i / SR
        attack = 1.0 - math.exp(-t * 900.0)
        val = sum(amp * math.sin(2 * math.pi * f * t) * math.exp(-t * d) for f, amp, d in partials)
        out[i] = val * attack * 0.55
    return out


def synth_brass_horn(freq: float = 220.0, dur: float = 0.9) -> list[float]:
    n = int(dur * SR)
    out = [0.0] * n
    for i in range(n):
        t = i / SR
        env = min(1.0, t / 0.06) * math.exp(-max(0.0, t - 0.18) * 3.4)
        val = (
            0.9 * math.sin(2 * math.pi * freq * t)
            + 0.55 * math.sin(2 * math.pi * freq * 2 * t)
            + 0.30 * math.sin(2 * math.pi * freq * 3 * t)
            + 0.14 * math.sin(2 * math.pi * freq * 4 * t)
        )
        out[i] = val * env * 0.4
    return out


def synth_wooden_fish(freq: float = 415.0, dur: float = 0.42) -> list[float]:
    n = int(dur * SR)
    out = [0.0] * n
    for i in range(n):
        t = i / SR
        attack = 1.0 - math.exp(-t * 600.0)
        # Hollow woodblock resonant cavity
        val = (
            1.0 * math.sin(2 * math.pi * freq * t) * math.exp(-t * 16.0)
            + 0.52 * math.sin(2 * math.pi * (freq * 1.49) * t) * math.exp(-t * 24.0)
            + 0.18 * math.sin(2 * math.pi * (freq * 2.82) * t) * math.exp(-t * 38.0)
        )
        out[i] = val * attack * 0.65
    return out


def synth_singing_bowl(freq: float = 528.0, dur: float = 2.4) -> tuple[list[float], list[float]]:
    n = int(dur * SR)
    l = [0.0] * n
    r = [0.0] * n
    for i in range(n):
        t = i / SR
        attack = 1.0 - math.exp(-t * 90.0)
        env1 = math.exp(-t * 1.15)
        env2 = math.exp(-t * 2.1)
        # Gentle binaural-like warm shimmer between L and R
        base_l = math.sin(2 * math.pi * freq * t) + 0.38 * math.sin(2 * math.pi * (freq + 1.4) * t)
        base_r = math.sin(2 * math.pi * freq * t) + 0.38 * math.sin(2 * math.pi * (freq - 1.4) * t)
        overtone = 0.28 * math.sin(2 * math.pi * (freq * 2.756) * t) * env2
        sparkle = 0.10 * math.sin(2 * math.pi * (freq * 5.404) * t) * math.exp(-t * 4.0)
        l[i] = (base_l * env1 * 0.45 + overtone + sparkle) * attack
        r[i] = (base_r * env1 * 0.45 + overtone + sparkle) * attack
    return l, r


def synth_chime_note(freq: float, dur: float = 1.4) -> list[float]:
    n = int(dur * SR)
    out = [0.0] * n
    for i in range(n):
        t = i / SR
        attack = 1.0 - math.exp(-t * 380.0)
        val = (
            1.0 * math.sin(2 * math.pi * freq * t) * math.exp(-t * 2.6)
            + 0.35 * math.sin(2 * math.pi * freq * 2.0 * t) * math.exp(-t * 4.2)
            + 0.15 * math.sin(2 * math.pi * freq * 3.98 * t) * math.exp(-t * 7.0)
        )
        out[i] = val * attack * 0.42
    return out


def pick_voice(candidates: list[str]) -> str:
    res = subprocess.run(["say", "-v", "?"], capture_output=True, text=True, check=True)
    available = res.stdout
    for c in candidates:
        if c in available:
            return c
    return candidates[-1]


def render_say(text: str, voice: str, rate: int, out_aiff: Path) -> None:
    subprocess.run(["say", "-v", voice, "-r", str(rate), "-o", str(out_aiff), text], check=True)


def read_stereo_wav_floats(wav_path: Path) -> tuple[list[float], list[float]]:
    with wave.open(str(wav_path), "rb") as wf:
        ch = wf.getnchannels()
        n = wf.getnframes()
        raw = wf.readframes(n)
    samples = struct.unpack(f"<{n * ch}h", raw)
    if ch == 1:
        mono = [s / 32767.0 for s in samples]
        return mono, list(mono)
    l = [samples[i * ch] / 32767.0 for i in range(n)]
    r = [samples[i * ch + 1] / 32767.0 for i in range(n)]
    return l, r


def encode_wav_to_m4a_afconvert(wav_path: Path, out_m4a: Path) -> None:
    subprocess.run(
        ["/usr/bin/afconvert", "-f", "m4af", "-d", "aac", "-b", "128000", str(wav_path), str(out_m4a)],
        check=True,
    )


def master_voice_plus_sfx(
    voice_aiff: Path,
    sfx_wav: Path,
    out_m4a: Path,
    voice_filter: str,
    sfx_gain: float = 0.42,
    voice_delay_ms: int = 160,
) -> None:
    if shutil.which("ffmpeg"):
        fc = (
            f"[0:a]aformat=sample_fmts=fltp:sample_rates={SR}:channel_layouts=stereo,"
            f"{voice_filter},adelay={voice_delay_ms}|{voice_delay_ms}[v];"
            f"[1:a]aformat=sample_fmts=fltp:sample_rates={SR}:channel_layouts=stereo,"
            f"volume={sfx_gain}[s];"
            f"[v][s]amix=inputs=2:duration=longest:normalize=0,"
            f"loudnorm=I=-16:TP=-1.5:LRA=11[out]"
        )
        subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-i", str(voice_aiff),
                "-i", str(sfx_wav),
                "-filter_complex", fc,
                "-map", "[out]",
                "-c:a", "aac", "-b:a", "128k", "-ar", str(SR),
                str(out_m4a),
            ],
            check=True,
        )
        return

    # Pure-macOS fallback using built-in /usr/bin/afconvert (zero external tools required)
    voice_wav = voice_aiff.with_suffix(".pcm.wav")
    mixed_wav = voice_aiff.with_suffix(".mix.wav")
    subprocess.run(
        ["/usr/bin/afconvert", "-f", "WAVE", "-d", f"LEI16@{SR}", "-c", "2", str(voice_aiff), str(voice_wav)],
        check=True,
    )
    vl, vr = read_stereo_wav_floats(voice_wav)
    sl, sr = read_stereo_wav_floats(sfx_wav)
    delay_samples = int((voice_delay_ms / 1000.0) * SR)
    total = max(len(sl), delay_samples + len(vl))
    ml = [0.0] * total
    mr = [0.0] * total
    for i in range(len(sl)):
        ml[i] += sl[i] * sfx_gain
        mr[i] += sr[i] * sfx_gain
    for i in range(len(vl)):
        idx = delay_samples + i
        ml[idx] += vl[i] * 0.92
        mr[idx] += vr[i] * 0.92
    write_wav(mixed_wav, ml, mr)
    encode_wav_to_m4a_afconvert(mixed_wav, out_m4a)


def master_instrumental(sfx_wav: Path, out_m4a: Path, extra_filter: str = "aecho=0.8:0.7:35|70:0.22|0.12") -> None:
    if shutil.which("ffmpeg"):
        subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-i", str(sfx_wav),
                "-af", f"{extra_filter},loudnorm=I=-17:TP=-1.5:LRA=11",
                "-c:a", "aac", "-b:a", "128k", "-ar", str(SR),
                str(out_m4a),
            ],
            check=True,
        )
        return
    encode_wav_to_m4a_afconvert(sfx_wav, out_m4a)


def generate_sanguo(tmp: Path) -> dict:
    pack_dir = PACKS_ROOT / "sanguo"
    pack_dir.mkdir(parents=True, exist_ok=True)
    zh_voice = pick_voice([
        "Reed (Chinese (China mainland))",
        "Rocko (Chinese (China mainland))",
        "Eddy (Chinese (China mainland))",
        "Tingting",
    ])
    # Warm strategist baritone EQ + subtle hall echo
    v_filter = "highpass=f=85,equalizer=f=220:width_type=o:width=1.4:g=3.5,equalizer=f=2800:width_type=o:width=1.2:g=2.0,aecho=0.8:0.85:28|55:0.18|0.10"

    specs = [
        ("task_working", "task.working", "主公有令，即刻破阵！", 185, 2.3),
        ("input_required", "input.required", "启禀主公，此事还请定夺！", 178, 2.6),
        ("task_complete", "task.complete", "主公，此战大捷，编译已成！", 182, 2.8),
        ("task_error", "task.error", "粮草告急，速派援军！", 192, 2.4),
    ]

    for stem, _cat, line, rate, dur in specs:
        v_aiff = tmp / f"sg_{stem}.aiff"
        s_wav = tmp / f"sg_{stem}_sfx.wav"
        render_say(line, zh_voice, rate, v_aiff)

        n = int(dur * SR)
        l = [0.0] * n
        r = [0.0] * n
        if stem == "task_working":
            mix_add(l, synth_war_drum(0.7, 155, 56), 0.0, 0.9)
            mix_add(r, synth_war_drum(0.7, 155, 56), 0.0, 0.9)
            mix_add(l, synth_guqin_pluck(293.66, 1.3), 0.06, 0.65)  # D4
            mix_add(r, synth_guqin_pluck(440.00, 1.3), 0.14, 0.65)  # A4
            mix_add(l, synth_guqin_pluck(587.33, 1.4), 0.24, 0.55)  # D5
        elif stem == "input_required":
            mix_add(l, synth_bronze_bell(587.33, 1.6), 0.0, 0.8)
            mix_add(r, synth_bronze_bell(587.33, 1.6), 0.01, 0.78)
            mix_add(r, synth_bronze_bell(880.00, 1.4), 0.18, 0.55)
            mix_add(l, synth_guqin_pluck(440.00, 1.2), 0.30, 0.45)
        elif stem == "task_complete":
            mix_add(l, synth_bronze_bell(523.25, 1.8), 0.0, 0.72)
            mix_add(r, synth_bronze_bell(659.25, 1.7), 0.10, 0.65)
            for idx, freq in enumerate([293.66, 329.63, 440.0, 587.33, 659.25]):
                mix_add(l if idx % 2 == 0 else r, synth_guqin_pluck(freq, 1.2), 0.04 + idx * 0.08, 0.55)
        elif stem == "task_error":
            mix_add(l, synth_war_drum(0.65, 135, 48), 0.0, 0.95)
            mix_add(r, synth_war_drum(0.65, 135, 48), 0.0, 0.95)
            mix_add(l, synth_war_drum(0.65, 145, 50), 0.22, 0.85)
            mix_add(r, synth_war_drum(0.65, 145, 50), 0.22, 0.85)
            mix_add(l, synth_bronze_bell(293.66, 1.8), 0.05, 0.7)
            mix_add(r, synth_bronze_bell(277.18, 1.8), 0.06, 0.65)

        write_wav(s_wav, l, r)
        master_voice_plus_sfx(v_aiff, s_wav, pack_dir / f"{stem}.m4a", v_filter, sfx_gain=0.45, voice_delay_ms=180)

    manifest = {
        "cesp_version": "1.0",
        "name": "sanguo",
        "display_name": "《三国志》军师包",
        "icon": "🪭",
        "version": "1.0.0",
        "language": "zh-CN",
        "description": "默认包：三国军师人声配古琴泛音、战鼓与青铜编钟。",
        "categories": {
            "task.working": {
                "sounds": [{"file": "task_working.m4a", "label": "主公有令，即刻破阵！"}]
            },
            "input.required": {
                "sounds": [{"file": "input_required.m4a", "label": "启禀主公，此事还请定夺！"}]
            },
            "task.complete": {
                "sounds": [{"file": "task_complete.m4a", "label": "主公，此战大捷，编译已成！"}]
            },
            "task.error": {
                "sounds": [{"file": "task_error.m4a", "label": "粮草告急，速派援军！"}]
            },
        },
    }
    (pack_dir / "openpeon.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest


def generate_warcraft(tmp: Path) -> dict:
    pack_dir = PACKS_ROOT / "warcraft"
    pack_dir.mkdir(parents=True, exist_ok=True)
    en_voice = pick_voice([
        "Ralph",
        "Rocko (English (US))",
        "Fred",
        "Daniel",
    ])
    # Slightly gruffer, deeper RTS peon character via pitch-down + resonant mid boost
    v_filter = "asetrate=44100*0.86,aresample=44100,atempo=1.12,equalizer=f=180:width_type=o:width=1.4:g=4.0,equalizer=f=1900:width_type=o:width=1.3:g=2.5,aecho=0.8:0.8:22:0.15"

    specs = [
        ("task_working", "task.working", "Work, work.", 175, 1.5),
        ("input_required", "input.required", "Something need doing?", 172, 1.8),
        ("task_complete", "task.complete", "Job's done!", 182, 1.6),
        ("task_error", "task.error", "Me not that kind of orc!", 175, 2.0),
    ]

    for stem, _cat, line, rate, dur in specs:
        v_aiff = tmp / f"wc_{stem}.aiff"
        s_wav = tmp / f"wc_{stem}_sfx.wav"
        render_say(line, en_voice, rate, v_aiff)

        n = int(dur * SR)
        l = [0.0] * n
        r = [0.0] * n
        if stem == "task_working":
            mix_add(l, synth_anvil(0.55), 0.0, 0.8)
            mix_add(r, synth_anvil(0.55), 0.01, 0.78)
            mix_add(l, synth_anvil(0.50), 0.34, 0.6)
            mix_add(r, synth_anvil(0.50), 0.35, 0.6)
        elif stem == "input_required":
            mix_add(l, synth_brass_horn(220.0, 0.65), 0.0, 0.6)
            mix_add(r, synth_brass_horn(261.63, 0.65), 0.14, 0.55)
        elif stem == "task_complete":
            mix_add(l, synth_brass_horn(261.63, 0.75), 0.0, 0.7)
            mix_add(r, synth_brass_horn(392.00, 0.9), 0.10, 0.75)
            mix_add(l, synth_anvil(0.5), 0.12, 0.45)
        elif stem == "task_error":
            mix_add(l, synth_war_drum(0.5, 120, 46), 0.0, 0.85)
            mix_add(r, synth_war_drum(0.5, 120, 46), 0.0, 0.85)
            mix_add(l, synth_brass_horn(146.83, 0.9), 0.06, 0.75)
            mix_add(r, synth_brass_horn(138.59, 0.9), 0.08, 0.7)

        write_wav(s_wav, l, r)
        master_voice_plus_sfx(v_aiff, s_wav, pack_dir / f"{stem}.m4a", v_filter, sfx_gain=0.40, voice_delay_ms=140)

    manifest = {
        "cesp_version": "1.0",
        "name": "warcraft",
        "display_name": "魔兽苦工致敬包",
        "icon": "🔨",
        "version": "1.0.0",
        "language": "en-US",
        "description": "经典 RTS 苦工英文人声配铁砧、号角与战鼓拟音。",
        "categories": {
            "task.working": {
                "sounds": [{"file": "task_working.m4a", "label": "Work, work."}]
            },
            "input.required": {
                "sounds": [{"file": "input_required.m4a", "label": "Something need doing?"}]
            },
            "task.complete": {
                "sounds": [{"file": "task_complete.m4a", "label": "Job's done!"}]
            },
            "task.error": {
                "sounds": [{"file": "task_error.m4a", "label": "Me not that kind of orc!"}]
            },
        },
    }
    (pack_dir / "openpeon.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest


def generate_zen(tmp: Path) -> dict:
    pack_dir = PACKS_ROOT / "zen"
    pack_dir.mkdir(parents=True, exist_ok=True)

    # 1. task_working: Warm double wooden fish tap (木鱼双声)
    n = int(1.1 * SR)
    l, r = [0.0] * n, [0.0] * n
    mix_add(l, synth_wooden_fish(392.0, 0.42), 0.0, 0.9)
    mix_add(r, synth_wooden_fish(396.0, 0.42), 0.0, 0.85)
    mix_add(l, synth_wooden_fish(523.25, 0.45), 0.22, 0.85)
    mix_add(r, synth_wooden_fish(526.0, 0.45), 0.22, 0.9)
    w1 = tmp / "zen_working.wav"
    write_wav(w1, l, r)
    master_instrumental(w1, pack_dir / "task_working.m4a")

    # 2. input_required: 528Hz singing bowl (528Hz 颂钵清磬)
    bl, br = synth_singing_bowl(528.0, 2.4)
    w2 = tmp / "zen_input.wav"
    write_wav(w2, bl, br)
    master_instrumental(w2, pack_dir / "input_required.m4a", "aecho=0.8:0.75:45|90:0.25|0.15")

    # 3. task_complete: Pentatonic wind chimes (五声音阶风铃)
    n3 = int(2.2 * SR)
    l3, r3 = [0.0] * n3, [0.0] * n3
    notes = [523.25, 587.33, 659.25, 783.99, 880.00, 1046.50]
    for idx, freq in enumerate(notes):
        t0 = idx * 0.11
        note = synth_chime_note(freq, 1.35)
        pan_l = 0.85 - idx * 0.08
        pan_r = 0.45 + idx * 0.08
        mix_add(l3, note, t0, pan_l)
        mix_add(r3, note, t0, pan_r)
    w3 = tmp / "zen_complete.wav"
    write_wav(w3, l3, r3)
    master_instrumental(w3, pack_dir / "task_complete.m4a", "aecho=0.8:0.78:40|85:0.28|0.16")

    # 4. task_error: Soft low pulse + gentle woodblock (低频柔和脉冲)
    n4 = int(1.6 * SR)
    l4, r4 = [0.0] * n4, [0.0] * n4
    for pulse_t in [0.0, 0.42]:
        sig = [
            (0.8 * math.sin(2 * math.pi * 164.81 * (i / SR)) + 0.3 * math.sin(2 * math.pi * 246.94 * (i / SR)))
            * math.exp(-(i / SR) * 4.5)
            * (1.0 - math.exp(-(i / SR) * 140.0))
            for i in range(int(0.8 * SR))
        ]
        mix_add(l4, sig, pulse_t, 0.8)
        mix_add(r4, sig, pulse_t, 0.8)
        mix_add(l4, synth_wooden_fish(311.13, 0.3), pulse_t, 0.35)
        mix_add(r4, synth_wooden_fish(311.13, 0.3), pulse_t, 0.35)
    w4 = tmp / "zen_error.wav"
    write_wav(w4, l4, r4)
    master_instrumental(w4, pack_dir / "task_error.m4a")

    manifest = {
        "cesp_version": "1.0",
        "name": "zen",
        "display_name": "禅意木鱼 & 心流包",
        "icon": "🪵",
        "version": "1.0.0",
        "language": "zxx",
        "description": "零人声纯器乐：温润双声木鱼、528Hz 颂钵清磬、五声音阶风铃与低频柔和脉冲，配 0KB 程序化炉火细雨白噪音。",
        "categories": {
            "task.working": {
                "sounds": [{"file": "task_working.m4a", "label": "木鱼双声（开工）"}]
            },
            "input.required": {
                "sounds": [{"file": "input_required.m4a", "label": "528Hz 颂钵清磬（等你拍板）"}]
            },
            "task.complete": {
                "sounds": [{"file": "task_complete.m4a", "label": "五声音阶风铃（完工）"}]
            },
            "task.error": {
                "sounds": [{"file": "task_error.m4a", "label": "低频柔和脉冲（告警）"}]
            },
        },
    }
    (pack_dir / "openpeon.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest


def main() -> None:
    tmp = Path(tempfile.mkdtemp(prefix="orca-island-audio-"))
    try:
        m1 = generate_sanguo(tmp)
        m2 = generate_warcraft(tmp)
        m3 = generate_zen(tmp)
        print(f"Generated 3 CESP packs: {m1['name']}, {m2['name']}, {m3['name']}")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
