/*
 * EmberAudio —— 程序化音乐 / 音效引擎（纯 WebAudio 合成，零音频文件、零依赖）
 * 用法：var audio = window.EmberAudio.create();
 *   button.onclick = function () { audio.unlock(); audio.startMusic(); };
 *   audio.setEnvironment({ timeOfDay: 0.72, weather: 'storm', intensity: 0.4 });
 *   audio.playSfx('pickup'); audio.setVolume('music', 0.6); audio.toggleMute();
 * 乐理层（音阶/和弦/进行/旋律生成）是纯函数，无 AudioContext 也能跑，
 * Node 里可直接 require 本文件做确定性自测（同种子同小节）。
 * 天气命名与 ember-weather.js 对齐：clear / breeze / ember-rain / storm。
 */
(function (root) {
  'use strict';

  /* ---- 基础工具 ---- */
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clamp01(v) { return clamp(isNum(v) ? v : 0, 0, 1); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  /* 平滑趋近系数：dt 秒内指数靠近目标，帧率无关。 */
  function smoothK(dt, rate) {
    return (!isNum(dt) || dt <= 0) ? 0 : 1 - Math.exp(-dt * (isNum(rate) ? rate : 1));
  }
  /* mulberry32 种子随机：旋律生成靠它保证可复现、可测试。 */
  function makeRng(seed) {
    var a = (isNum(seed) ? seed : 1) >>> 0;
    if (a === 0) a = 0x9e3779b9;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hashString(str) {
    var h = 2166136261, s = String(str == null ? '' : str);
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  /* ---- 乐理：音高、音阶、和弦 ---- */
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var LETTER_SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  function midiToFreq(midi) { return 440 * Math.pow(2, ((isNum(midi) ? midi : 69) - 69) / 12); }
  function freqToMidi(freq) {
    return (!isNum(freq) || freq <= 0) ? 69 : 69 + 12 * (Math.log(freq / 440) / Math.LN2);
  }
  function midiToName(midi) {
    var m = Math.round(isNum(midi) ? midi : 60);
    return NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  }
  /* 'F#3' / 'Bb2' -> MIDI；解析不了返回 null，不抛错。 */
  function nameToMidi(name) {
    if (typeof name !== 'string') return null;
    var match = /^\s*([A-Ga-g])([#b]?)(-?\d+)\s*$/.exec(name);
    if (!match) return null;
    var semis = LETTER_SEMITONES[match[1].toUpperCase()];
    if (match[2] === '#') semis += 1;
    if (match[2] === 'b') semis -= 1;
    return semis + (parseInt(match[3], 10) + 1) * 12;
  }
  /* 音阶 = 相对主音的半音偏移，挑的都是适合开放世界氛围配乐的调式。 */
  var SCALES = {
    'major': [0, 2, 4, 5, 7, 9, 11], 'minor': [0, 2, 3, 5, 7, 8, 10],
    'dorian': [0, 2, 3, 5, 7, 9, 10], 'phrygian': [0, 1, 3, 5, 7, 8, 10],
    'lydian': [0, 2, 4, 6, 7, 9, 11], 'mixolydian': [0, 2, 4, 5, 7, 9, 10],
    'harmonic-minor': [0, 2, 3, 5, 7, 8, 11], 'pentatonic-major': [0, 2, 4, 7, 9],
    'pentatonic-minor': [0, 3, 5, 7, 10], 'hirajoshi': [0, 2, 3, 7, 8],
    'whole-tone': [0, 2, 4, 6, 8, 10]
  };
  function scaleNames() { return Object.keys(SCALES); }
  function getScale(name) { return SCALES[name] || SCALES['dorian']; }
  /* 级数（可为负、可跨八度）-> MIDI，degree 0 = 主音。 */
  function degreeToMidi(rootMidi, scaleName, degree) {
    var scale = getScale(scaleName), d = Math.round(isNum(degree) ? degree : 0);
    var octave = Math.floor(d / scale.length);
    return (isNum(rootMidi) ? rootMidi : 57) + octave * 12 + scale[d - octave * scale.length];
  }
  /* 把任意 MIDI 音吸附到最近的音阶音，旋律即兴时防跑调。 */
  function quantizeToScale(midi, rootMidi, scaleName) {
    var scale = getScale(scaleName), root = isNum(rootMidi) ? rootMidi : 57;
    var rel = Math.round(midi) - root, octave = Math.floor(rel / 12), pc = rel - octave * 12;
    var best = scale[0], bestDist = Infinity;
    for (var i = 0; i < scale.length; i++) {
      var dist = Math.abs(scale[i] - pc);
      if (dist < bestDist) { bestDist = dist; best = scale[i]; }
    }
    if (Math.abs(12 - pc) < bestDist) return root + (octave + 1) * 12;
    return root + octave * 12 + best;
  }
  function isInScale(midi, rootMidi, scaleName) {
    return quantizeToScale(midi, rootMidi, scaleName) === Math.round(midi);
  }
  var CHORD_QUALITIES = {
    'maj': [0, 4, 7], 'min': [0, 3, 7], 'dim': [0, 3, 6], 'aug': [0, 4, 8],
    'sus2': [0, 2, 7], 'sus4': [0, 5, 7], 'maj7': [0, 4, 7, 11],
    'min7': [0, 3, 7, 10], 'dom7': [0, 4, 7, 10], 'add9': [0, 4, 7, 14],
    'min9': [0, 3, 7, 14], 'power': [0, 7, 12]
  };
  function chordNotes(rootMidi, quality, inversion) {
    var shape = CHORD_QUALITIES[quality] || CHORD_QUALITIES['min7'];
    var root = isNum(rootMidi) ? rootMidi : 57;
    var notes = shape.map(function (semi) { return root + semi; });
    var inv = clamp(Math.round(isNum(inversion) ? inversion : 0), 0, 3);
    for (var i = 0; i < inv && i < notes.length; i++) notes[i] += 12;
    return notes.sort(function (a, b) { return a - b; });
  }
  /* 从音阶第 degree 级叠三度取和弦，任何调式下都不会出现调外音。 */
  function chordFromDegree(rootMidi, scaleName, degree, seventh) {
    var steps = seventh ? [0, 2, 4, 6] : [0, 2, 4];
    var notes = steps.map(function (s) { return degreeToMidi(rootMidi, scaleName, degree + s); });
    var third = notes[1] - notes[0], fifth = notes[2] - notes[0], quality = 'min';
    if (third === 4 && fifth === 7) quality = seventh ? 'maj7' : 'maj';
    else if (third === 3 && fifth === 7) quality = seventh ? 'min7' : 'min';
    else if (third === 3 && fifth === 6) quality = 'dim';
    else if (third === 4 && fifth === 8) quality = 'aug';
    return { root: notes[0], notes: notes, quality: quality, degree: degree };
  }
  /* 声部进行：在候选转位里挑与上一和弦总移动最小的一组，pad 换和弦不整块跳。 */
  function voiceLead(prevNotes, nextNotes) {
    if (!prevNotes || !prevNotes.length) return (nextNotes || []).slice();
    var best = null, bestCost = Infinity;
    for (var inv = 0; inv < nextNotes.length; inv++) {
      var candidate = nextNotes.map(function (n, i) { return i < inv ? n + 12 : n; })
        .sort(function (a, b) { return a - b; });
      for (var shift = -12; shift <= 12; shift += 12) {
        var cost = 0;
        for (var i = 0; i < candidate.length; i++) {
          cost += Math.abs(candidate[i] + shift - prevNotes[Math.min(i, prevNotes.length - 1)]);
        }
        if (cost < bestCost) {
          bestCost = cost;
          best = candidate.map(function (n) { return n + shift; });
        }
      }
    }
    return best || nextNotes.slice();
  }

  /* ---- 和弦进行与自适应情绪 ---- */
  /* 进行用级数写（0 起），每种情绪两套轮换，避免四小节循环听腻。 */
  var PROGRESSIONS = {
    'dawn': [[0, 3, 5, 4], [0, 5, 3, 4]], 'day': [[0, 4, 5, 3], [0, 3, 4, 4]],
    'dusk': [[0, 5, 3, 4], [5, 3, 0, 4]], 'night': [[0, 5, 2, 4], [0, 3, 5, 5]],
    'storm': [[0, 0, 1, 4], [0, 6, 1, 4]], 'ember': [[0, 2, 5, 4], [0, 5, 6, 4]],
    'boss': [[0, 0, 6, 1], [0, 1, 6, 4]], 'calm': [[0, 3, 0, 4], [0, 5, 3, 3]]
  };
  function progressionFor(mood, barIndex) {
    var sets = PROGRESSIONS[mood] || PROGRESSIONS['calm'];
    var bar = Math.max(0, Math.floor(isNum(barIndex) ? barIndex : 0));
    return sets[Math.floor(bar / sets[0].length) % sets.length][bar % sets[0].length];
  }
  /* timeOfDay 与主游戏一致：0~1 一天，约 0.34 清晨、0.67 黄昏。 */
  function phaseFromTime(timeOfDay) {
    var t = ((isNum(timeOfDay) ? timeOfDay : 0.4) % 1 + 1) % 1;
    if (t >= 0.28 && t < 0.42) return 'dawn';
    if (t >= 0.42 && t < 0.66) return 'day';
    if (t >= 0.66 && t < 0.8) return 'dusk';
    return 'night';
  }
  var WEATHERS = ['clear', 'breeze', 'ember-rain', 'storm'];
  var WEATHER_ALIASES = {
    'sunny': 'clear', 'clear-sky': 'clear', '晴': 'clear', '晴空': 'clear',
    'wind': 'breeze', 'windy': 'breeze', '微风': 'breeze', 'rain': 'ember-rain',
    'ember': 'ember-rain', '余烬雨': 'ember-rain', 'stormy': 'storm',
    'tempest': 'storm', '风暴': 'storm'
  };
  function normalizeWeather(name) {
    if (typeof name !== 'string') return 'clear';
    var key = name.trim().toLowerCase().replace(/[\s_]+/g, '-');
    return WEATHERS.indexOf(key) >= 0 ? key : (WEATHER_ALIASES[key] || 'clear');
  }
  /* 昼夜决定调式与主音（root 为 MIDI，A2=45 做低音根），天气/强度叠加其余参数。
     brightness 是音乐总线低通截止倍率：夜里压暗、战斗打开。 */
  var PHASE_PRESETS = {
    'dawn':  { scale: 'lydian', root: 45, bpm: 72, density: 0.45, brightness: 0.8, melody: 0.5, drums: 0 },
    'day':   { scale: 'mixolydian', root: 47, bpm: 84, density: 0.65, brightness: 1.0, melody: 0.75, drums: 0.25 },
    'dusk':  { scale: 'dorian', root: 45, bpm: 76, density: 0.55, brightness: 0.85, melody: 0.65, drums: 0.15 },
    'night': { scale: 'hirajoshi', root: 43, bpm: 60, density: 0.3, brightness: 0.55, melody: 0.35, drums: 0 }
  };
  var WEATHER_MODS = {
    'clear':      { bpm: 0, density: 0, brightness: 0, wind: 0.08, rain: 0, mood: null },
    'breeze':     { bpm: 3, density: 0.08, brightness: 0.05, wind: 0.35, rain: 0, mood: null },
    'ember-rain': { bpm: -4, density: 0.12, brightness: -0.1, wind: 0.2, rain: 0.4, mood: 'ember' },
    'storm':      { bpm: 10, density: 0.25, brightness: -0.2, wind: 0.8, rain: 0.85, mood: 'storm' }
  };
  /* 环境 -> 完整配乐参数。纯函数；引擎只把当前值平滑推向这里的目标值。
     env: {timeOfDay, weather, intensity(0~1), boss, inCombat, indoors} */
  function resolveMood(env) {
    var e = env || {}, phase = phaseFromTime(e.timeOfDay);
    var weather = normalizeWeather(e.weather);
    var base = PHASE_PRESETS[phase], mod = WEATHER_MODS[weather];
    var intensity = clamp01(e.intensity);
    if (e.inCombat) intensity = Math.max(intensity, 0.55);
    if (e.boss) intensity = Math.max(intensity, 0.9);
    var mood = e.boss ? 'boss' : (mod.mood || phase);
    var scale = base.scale;
    if (e.boss) scale = 'phrygian';
    else if (weather === 'storm') scale = 'harmonic-minor';
    else if (weather === 'ember-rain' && phase !== 'night') scale = 'dorian';
    var indoors = !!e.indoors;
    return {
      phase: phase, weather: weather, mood: mood, scale: scale,
      root: base.root + (e.boss ? -2 : 0),
      bpm: clamp(base.bpm + mod.bpm + intensity * 26, 48, 132),
      density: clamp01(base.density + mod.density + intensity * 0.35),
      melody: clamp01(base.melody * (1 - intensity * 0.45) + (weather === 'clear' ? 0.1 : 0)),
      drums: clamp01(base.drums + intensity * 0.85 + (weather === 'storm' ? 0.2 : 0)),
      brightness: clamp(base.brightness + mod.brightness + intensity * 0.5, 0.25, 1.6),
      /* 环境声目标电平：室内把风雨闷掉大半，只留壁炉感低频。 */
      ambience: {
        wind: mod.wind * (indoors ? 0.25 : 1), rain: mod.rain * (indoors ? 0.35 : 1),
        fire: indoors ? 0.4 : (phase === 'night' ? 0.12 : 0.04),
        crickets: (phase === 'night' && weather === 'clear' && !indoors) ? 0.5 : 0
      },
      intensity: intensity, boss: !!e.boss, indoors: indoors
    };
  }

  /* ---- 小节生成：情绪参数 -> 一小节音符事件（纯逻辑） ---- */
  /* 16 步一小节（4/4 十六分网格），每种乐器一张触发概率/力度表。 */
  var RHYTHMS = {
    kick:  [1, 0, 0, 0, 0, 0, 0.4, 0, 0.9, 0, 0, 0, 0, 0, 0.5, 0],
    snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0.3],
    hat:   [0.7, 0, 0.5, 0, 0.7, 0, 0.5, 0.3, 0.7, 0, 0.5, 0, 0.7, 0, 0.6, 0.4],
    arp:   [1, 0, 0.6, 0, 0.8, 0, 0.6, 0, 1, 0, 0.6, 0, 0.8, 0, 0.7, 0.5],
    bass:  [1, 0, 0, 0, 0, 0, 0.6, 0, 0.9, 0, 0, 0, 0, 0.5, 0, 0]
  };
  /* 旋律级数随机游走：偏向级进、偶尔跳进，活动范围锁在主音上方约一个半八度。 */
  function nextMelodyDegree(prevDegree, rng, scaleLength) {
    var r = rng(), step;
    if (r < 0.42) step = rng() < 0.5 ? -1 : 1;
    else if (r < 0.68) step = rng() < 0.5 ? -2 : 2;
    else if (r < 0.82) step = 0;
    else if (r < 0.94) step = rng() < 0.5 ? -3 : 3;
    else step = rng() < 0.5 ? -4 : 4;
    var next = prevDegree + step, hi = scaleLength + 3;
    if (next > hi) next = hi - Math.floor(rng() * 3);
    if (next < 2) next = 2 + Math.floor(rng() * 3);
    return next;
  }
  /* events: {step, beat, kind, midi, durBeats, velocity}
     kind: pad/bass/arp/melody/kick/snare/hat。同参数+barIndex+seed 必同结果。 */
  function generateBar(params, barIndex, seed, carry) {
    var p = params || resolveMood({});
    var bar = Math.max(0, Math.floor(isNum(barIndex) ? barIndex : 0));
    var rng = makeRng((isNum(seed) ? seed : 1) ^ hashString(p.mood) ^ Math.imul(bar + 1, 2654435761));
    var degree = progressionFor(p.mood, bar);
    var chord = chordFromDegree(p.root + 12, p.scale, degree, true);
    var padNotes = voiceLead(carry && carry.padNotes, chord.notes);
    var events = [], i, step;
    for (i = 0; i < padNotes.length; i++) {
      events.push({ step: 0, beat: 0, kind: 'pad', midi: padNotes[i], durBeats: 4.2, velocity: 0.32 - i * 0.03 });
    }
    for (step = 0; step < 16; step++) { /* Bass：根音为主，末拍偶尔走五度推进 */
      var bassHit = RHYTHMS.bass[step];
      if (!bassHit || rng() > 0.35 + p.density * 0.65) continue;
      var bassMidi = chord.root - 12;
      if (step === 14 && rng() < 0.6) bassMidi += 7;
      if (step === 6 && rng() < 0.35) bassMidi += 12;
      events.push({ step: step, beat: step / 4, kind: 'bass', midi: bassMidi, durBeats: 0.45, velocity: 0.5 * bassHit + 0.2 });
    }
    var arpNotes = chord.notes.concat([chord.notes[0] + 12]); /* Arp：和弦音折返 */
    var arpIdx = Math.floor(rng() * arpNotes.length);
    for (step = 0; step < 16; step++) {
      var arpHit = RHYTHMS.arp[step];
      if (!arpHit || rng() > p.density * 0.9 + 0.1) continue;
      arpIdx = (arpIdx + (rng() < 0.78 ? 1 : -1) + arpNotes.length) % arpNotes.length;
      events.push({ step: step, beat: step / 4, kind: 'arp', midi: arpNotes[arpIdx] + 12, durBeats: 0.32, velocity: 0.22 * arpHit + 0.06 });
    }
    var melDegree = carry && isNum(carry.melodyDegree) ? carry.melodyDegree : 7;
    var scaleLen = getScale(p.scale).length;
    for (step = 0; step < 16; step += 2) { /* Melody：八分网格随机游走，留白随参数走 */
      if (rng() > p.melody * 0.85) continue;
      melDegree = nextMelodyDegree(melDegree, rng, scaleLen);
      if (step === 14 && rng() < 0.55) melDegree = rng() < 0.5 ? 7 : 9; /* 句末回主音/三音 */
      var long = rng() < 0.3;
      events.push({ step: step, beat: step / 4, kind: 'melody', midi: degreeToMidi(p.root + 24, p.scale, melDegree), durBeats: long ? 1.1 : 0.5, velocity: 0.34 + rng() * 0.18 });
      if (long) step += 2;
    }
    var drumKinds = ['kick', 'snare', 'hat']; /* drums=0 时不生成，夜里只剩 pad 与旋律 */
    for (i = 0; i < drumKinds.length; i++) {
      var kind = drumKinds[i];
      for (step = 0; step < 16; step++) {
        var hit = RHYTHMS[kind][step];
        if (!hit || rng() > (kind === 'hat' ? p.drums : Math.min(1, p.drums * 1.4))) continue;
        events.push({ step: step, beat: step / 4, kind: kind, midi: 0, durBeats: kind === 'kick' ? 0.3 : 0.12, velocity: hit * (0.45 + p.intensity * 0.4) });
      }
    }
    events.sort(function (a, b) { return a.step - b.step || (a.kind < b.kind ? -1 : 1); });
    return { barIndex: bar, degree: degree, chord: chord, events: events,
      carry: { padNotes: padNotes, melodyDegree: melDegree } };
  }

  /* ---- 混音与持久化（纯逻辑，存储可注入以便测试） ---- */
  var BUS_NAMES = ['master', 'music', 'sfx', 'ambience'];
  var DEFAULT_VOLUMES = { master: 0.8, music: 0.62, sfx: 0.9, ambience: 0.55 };
  function sanitizeVolumes(input) {
    var out = {};
    for (var i = 0; i < BUS_NAMES.length; i++) {
      var name = BUS_NAMES[i], v = input ? input[name] : null;
      out[name] = isNum(v) ? clamp01(v) : DEFAULT_VOLUMES[name];
    }
    return out;
  }
  function volumeToDb(v) { var x = clamp01(v); return x <= 0.0001 ? -60 : 20 * (Math.log(x) / Math.LN10); }
  function dbToVolume(db) { return (!isNum(db) || db <= -60) ? 0 : clamp01(Math.pow(10, db / 20)); }
  /* 等功率声像律：pan -1~1 时左右增益平方和恒定，移动不忽大忽小。 */
  function panGains(pan) {
    var angle = (clamp(isNum(pan) ? pan : 0, -1, 1) + 1) * Math.PI / 4;
    return { left: Math.cos(angle), right: Math.sin(angle) };
  }
  /* 距离衰减：参考距离内不衰减，之外按 1/d 滚降并截断。 */
  function distanceGain(distance, refDistance, maxDistance) {
    var d = Math.max(0, isNum(distance) ? distance : 0);
    var ref = isNum(refDistance) && refDistance > 0 ? refDistance : 4;
    var max = isNum(maxDistance) && maxDistance > ref ? maxDistance : 60;
    if (d <= ref) return 1;
    if (d >= max) return 0;
    return clamp01(ref / d) * (1 - (d - ref) / (max - ref) * 0.35);
  }
  function defaultStorage() {
    try { if (typeof localStorage !== 'undefined') return localStorage; } catch (e) { /* 隐私模式 */ }
    return null;
  }
  function loadSettings(storage, key) {
    var fallback = { volumes: sanitizeVolumes(null), muted: false };
    if (!storage || typeof storage.getItem !== 'function') return fallback;
    try {
      var raw = storage.getItem(key);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return fallback;
      return { volumes: sanitizeVolumes(parsed.volumes), muted: !!parsed.muted };
    } catch (e) { return fallback; }
  }
  function saveSettings(storage, key, settings) {
    if (!storage || typeof storage.setItem !== 'function') return false;
    try {
      storage.setItem(key, JSON.stringify({
        volumes: sanitizeVolumes(settings && settings.volumes), muted: !!(settings && settings.muted) }));
      return true;
    } catch (e) { return false; }
  }

  /* ---- 合成音效库：配方表（纯数据）+ 播放时解释 ----
     layer 类型：tone 振荡器滑音 / noise 滤波噪声扫频 / notes 一串音高琶音。
     delay 相对触发秒数，gain 峰值，dur 总时长。写成数据便于无音频时校验。 */
  var SFX_RECIPES = {
    'ui-click': { cooldown: 0.03, layers: [
      { type: 'tone', wave: 'sine', freq: 880, freqEnd: 660, dur: 0.07, gain: 0.25, attack: 0.002 }] },
    'ui-confirm': { cooldown: 0.08, layers: [
      { type: 'notes', wave: 'triangle', base: 72, notes: [0, 7], step: 0.07, dur: 0.16, gain: 0.3 }] },
    'ui-cancel': { cooldown: 0.08, layers: [
      { type: 'notes', wave: 'triangle', base: 67, notes: [0, -4], step: 0.08, dur: 0.16, gain: 0.26 }] },
    'footstep': { cooldown: 0.09, vary: 0.18, layers: [
      { type: 'noise', filter: 'lowpass', filterFreq: 420, filterEnd: 180, dur: 0.11, gain: 0.32, attack: 0.004 },
      { type: 'tone', wave: 'sine', freq: 92, freqEnd: 58, dur: 0.09, gain: 0.18, attack: 0.003 }] },
    'jump': { cooldown: 0.12, layers: [
      { type: 'tone', wave: 'sine', freq: 300, freqEnd: 620, dur: 0.18, gain: 0.22, attack: 0.01 },
      { type: 'noise', filter: 'bandpass', filterFreq: 900, filterEnd: 1800, dur: 0.14, gain: 0.08, attack: 0.02 }] },
    'land': { cooldown: 0.12, layers: [
      { type: 'noise', filter: 'lowpass', filterFreq: 520, filterEnd: 140, dur: 0.16, gain: 0.4, attack: 0.003 },
      { type: 'tone', wave: 'sine', freq: 110, freqEnd: 52, dur: 0.15, gain: 0.3, attack: 0.003 }] },
    'swing': { cooldown: 0.1, vary: 0.12, layers: [
      { type: 'noise', filter: 'bandpass', filterFreq: 2400, filterEnd: 700, dur: 0.16, gain: 0.24, attack: 0.03, q: 2.2 }] },
    'hit': { cooldown: 0.05, vary: 0.15, layers: [
      { type: 'noise', filter: 'lowpass', filterFreq: 1600, filterEnd: 300, dur: 0.12, gain: 0.45, attack: 0.002 },
      { type: 'tone', wave: 'triangle', freq: 210, freqEnd: 90, dur: 0.13, gain: 0.36, attack: 0.002 }] },
    'hurt': { cooldown: 0.18, layers: [
      { type: 'tone', wave: 'sawtooth', freq: 340, freqEnd: 170, dur: 0.22, gain: 0.2, attack: 0.005 },
      { type: 'tone', wave: 'square', freq: 172, freqEnd: 86, dur: 0.2, gain: 0.1, attack: 0.005 }] },
    'pickup': { cooldown: 0.06, layers: [
      { type: 'notes', wave: 'sine', base: 76, notes: [0, 4, 7], step: 0.055, dur: 0.22, gain: 0.3 }] },
    'coin': { cooldown: 0.05, layers: [
      { type: 'notes', wave: 'square', base: 88, notes: [0, 7], step: 0.06, dur: 0.24, gain: 0.12 }] },
    'craft': { cooldown: 0.15, layers: [
      { type: 'noise', filter: 'bandpass', filterFreq: 3200, filterEnd: 2400, dur: 0.08, gain: 0.22, attack: 0.002, q: 6 },
      { type: 'noise', filter: 'bandpass', filterFreq: 2600, filterEnd: 2000, dur: 0.08, gain: 0.2, attack: 0.002, q: 6, delay: 0.14 },
      { type: 'notes', wave: 'triangle', base: 69, notes: [0, 7, 12], step: 0.07, dur: 0.3, gain: 0.22, delay: 0.28 }] },
    'heal': { cooldown: 0.2, layers: [
      { type: 'notes', wave: 'sine', base: 64, notes: [0, 4, 7, 12], step: 0.09, dur: 0.5, gain: 0.24 },
      { type: 'tone', wave: 'sine', freq: 1320, freqEnd: 1760, dur: 0.45, gain: 0.06, attack: 0.08 }] },
    'quest-complete': { cooldown: 0.5, layers: [
      { type: 'notes', wave: 'triangle', base: 65, notes: [0, 4, 7, 12, 16], step: 0.11, dur: 0.7, gain: 0.3 },
      { type: 'tone', wave: 'sine', freq: 196, freqEnd: 196, dur: 0.9, gain: 0.16, attack: 0.02 }] },
    'level-up': { cooldown: 0.5, layers: [
      { type: 'notes', wave: 'triangle', base: 60, notes: [0, 4, 7, 12, 16, 19, 24], step: 0.085, dur: 0.6, gain: 0.28 }] },
    'door': { cooldown: 0.25, layers: [
      { type: 'noise', filter: 'bandpass', filterFreq: 380, filterEnd: 720, dur: 0.5, gain: 0.16, attack: 0.12, q: 4 },
      { type: 'tone', wave: 'sine', freq: 74, freqEnd: 62, dur: 0.45, gain: 0.14, attack: 0.05 }] },
    'splash': { cooldown: 0.15, vary: 0.2, layers: [
      { type: 'noise', filter: 'lowpass', filterFreq: 2400, filterEnd: 500, dur: 0.4, gain: 0.34, attack: 0.015 },
      { type: 'noise', filter: 'bandpass', filterFreq: 900, filterEnd: 1600, dur: 0.28, gain: 0.14, attack: 0.03, delay: 0.05 }] },
    'thunder': { cooldown: 1.2, layers: [
      { type: 'noise', filter: 'lowpass', filterFreq: 900, filterEnd: 90, dur: 1.8, gain: 0.65, attack: 0.01 },
      { type: 'noise', filter: 'lowpass', filterFreq: 240, filterEnd: 55, dur: 2.4, gain: 0.5, attack: 0.25, delay: 0.08 }] },
    'explosion': { cooldown: 0.3, layers: [
      { type: 'noise', filter: 'lowpass', filterFreq: 3200, filterEnd: 70, dur: 1.1, gain: 0.8, attack: 0.003 },
      { type: 'tone', wave: 'sine', freq: 140, freqEnd: 34, dur: 0.9, gain: 0.6, attack: 0.004 }] },
    'fire-ignite': { cooldown: 0.3, layers: [
      { type: 'noise', filter: 'lowpass', filterFreq: 700, filterEnd: 2600, dur: 0.55, gain: 0.3, attack: 0.06 },
      { type: 'noise', filter: 'bandpass', filterFreq: 1800, filterEnd: 900, dur: 0.4, gain: 0.12, attack: 0.1, delay: 0.1 }] },
    'bow-release': { cooldown: 0.12, layers: [
      { type: 'tone', wave: 'triangle', freq: 520, freqEnd: 180, dur: 0.14, gain: 0.2, attack: 0.003 },
      { type: 'noise', filter: 'bandpass', filterFreq: 3000, filterEnd: 1200, dur: 0.18, gain: 0.12, attack: 0.01 }] },
    'magic-cast': { cooldown: 0.2, layers: [
      { type: 'tone', wave: 'sine', freq: 620, freqEnd: 1860, dur: 0.42, gain: 0.2, attack: 0.05 },
      { type: 'tone', wave: 'sine', freq: 930, freqEnd: 2480, dur: 0.42, gain: 0.1, attack: 0.07, delay: 0.04 }] },
    'chest-open': { cooldown: 0.4, layers: [
      { type: 'noise', filter: 'bandpass', filterFreq: 500, filterEnd: 980, dur: 0.45, gain: 0.16, attack: 0.1, q: 3 },
      { type: 'notes', wave: 'triangle', base: 72, notes: [0, 7, 12], step: 0.09, dur: 0.5, gain: 0.24, delay: 0.32 }] },
    'death': { cooldown: 0.6, layers: [
      { type: 'notes', wave: 'triangle', base: 57, notes: [0, -2, -5, -12], step: 0.22, dur: 0.8, gain: 0.3 },
      { type: 'tone', wave: 'sine', freq: 110, freqEnd: 55, dur: 1.4, gain: 0.22, attack: 0.03 }] }
  };
  var SFX_ALIASES = {
    'click': 'ui-click', 'confirm': 'ui-confirm', 'cancel': 'ui-cancel', 'step': 'footstep',
    'walk': 'footstep', 'attack': 'swing', 'damage': 'hurt', 'collect': 'pickup',
    'quest': 'quest-complete', 'levelup': 'level-up', 'ignite': 'fire-ignite',
    'bow': 'bow-release', 'magic': 'magic-cast', 'chest': 'chest-open', 'boom': 'explosion'
  };
  function resolveSfxName(name) {
    if (typeof name !== 'string') return null;
    var key = name.trim().toLowerCase().replace(/[\s_]+/g, '-');
    return Object.prototype.hasOwnProperty.call(SFX_RECIPES, key) ? key : (SFX_ALIASES[key] || null);
  }
  function sfxNames() { return Object.keys(SFX_RECIPES); }
  function sfxDuration(name) {
    var key = resolveSfxName(name);
    if (!key) return 0;
    var layers = SFX_RECIPES[key].layers, end = 0;
    for (var i = 0; i < layers.length; i++) {
      var layerEnd = (layers[i].delay || 0) + (layers[i].dur || 0);
      if (layers[i].type === 'notes' && layers[i].notes) layerEnd += layers[i].notes.length * (layers[i].step || 0.08);
      if (layerEnd > end) end = layerEnd;
    }
    return end;
  }

  /* ---- 混音/编曲辅助（纯函数） ---- */
  /* 淡变曲线采样：等功率形状，中点不塌陷；给 fadeVolume 与 UI 预览用。 */
  function fadeCurve(from, to, steps) {
    var n = clamp(Math.floor(isNum(steps) ? steps : 16), 2, 128), out = [];
    for (var i = 0; i < n; i++) {
      var t = i / (n - 1);
      out.push(lerp(from, to, Math.sin(t * Math.PI / 2)));
    }
    return out;
  }
  /* 小节能量估计：按声部权重汇总力度，UI 画强度条/自动配平用。 */
  var KIND_WEIGHTS = { pad: 0.5, bass: 0.8, arp: 0.45, melody: 0.9, kick: 1, snare: 0.85, hat: 0.3 };
  function estimateBarEnergy(events) {
    if (!events || !events.length) return { total: 0, peakStep: -1, byKind: {} };
    var byKind = {}, perStep = {}, total = 0, peakStep = -1, peak = -1;
    for (var i = 0; i < events.length; i++) {
      var ev = events[i], w = (KIND_WEIGHTS[ev.kind] || 0.4) * (ev.velocity || 0);
      byKind[ev.kind] = (byKind[ev.kind] || 0) + w;
      perStep[ev.step] = (perStep[ev.step] || 0) + w;
      total += w;
      if (perStep[ev.step] > peak) { peak = perStep[ev.step]; peakStep = ev.step; }
    }
    return { total: Math.round(total * 1000) / 1000, peakStep: peakStep, byKind: byKind };
  }
  /* 剧情 stinger：短促的标志性乐句，音高相对当前主音的级数序列。
     每项 [级数, 起始拍, 时长拍, 力度]，低音根单独给出。 */
  var STINGERS = {
    'boss-enter': { bassDegree: 0, notes: [[0, 0, 1.5, 0.5], [1, 0.5, 1, 0.45], [0, 1, 2, 0.55], [6, 1.5, 1.5, 0.4]] },
    'victory': { bassDegree: 0, notes: [[7, 0, 0.5, 0.45], [9, 0.25, 0.5, 0.45], [11, 0.5, 0.5, 0.5], [14, 0.75, 1.6, 0.55]] },
    'defeat': { bassDegree: -7, notes: [[7, 0, 0.8, 0.4], [5, 0.6, 0.8, 0.38], [4, 1.2, 1.8, 0.42]] },
    'discovery': { bassDegree: 0, notes: [[11, 0, 0.6, 0.4], [14, 0.3, 1.2, 0.45]] },
    'danger': { bassDegree: 0, notes: [[7, 0, 0.35, 0.5], [7, 0.25, 0.35, 0.5], [8, 0.5, 0.9, 0.52]] }
  };
  function stingerNames() { return Object.keys(STINGERS); }
  /* 把 stinger 展开成绝对 MIDI 事件，纯函数可测音域。 */
  function stingerEvents(name, rootMidi, scaleName, secPerBeat) {
    var def = STINGERS[name];
    if (!def) return null;
    var spb = isNum(secPerBeat) && secPerBeat > 0 ? secPerBeat : 0.75;
    var events = [{ midi: degreeToMidi(rootMidi, scaleName, def.bassDegree),
      delay: 0, dur: spb * 2.4, velocity: 0.5, kind: 'bass' }];
    for (var i = 0; i < def.notes.length; i++) {
      var n = def.notes[i];
      events.push({ midi: degreeToMidi(rootMidi + 24, scaleName, n[0]),
        delay: n[1] * spb, dur: n[2] * spb, velocity: n[3], kind: 'melody' });
    }
    return events;
  }

  /* ---- 引擎：AudioContext 图、合成声部、环境声 ---- */
  function createEngine(opts) {
    var options = opts || {};
    var storage = options.storage !== undefined ? options.storage : defaultStorage();
    var storageKey = options.storageKey || 'ember-audio-v1';
    var settings = loadSettings(storage, storageKey);
    if (options.volumes) settings.volumes = sanitizeVolumes(options.volumes);
    if (typeof options.muted === 'boolean') settings.muted = options.muted;
    var ctx = null, nodes = null, noiseBuffer = null, disposed = false;
    var seed = isNum(options.seed) ? options.seed : 20261224;
    var rng = makeRng(seed ^ 0x51ab);
    var env = { timeOfDay: 0.45, weather: 'clear', intensity: 0, boss: false, inCombat: false, indoors: false };
    var target = resolveMood(env), current = resolveMood(env);
    var musicOn = false, barIndex = 0, nextBarTime = 0, schedulerTimer = null, carry = null;
    var lastSfxAt = {}, activeVoices = 0;
    var maxVoices = isNum(options.maxVoices) ? options.maxVoices : 48;
    var ambienceNodes = null;
    var stats = { barsScheduled: 0, sfxPlayed: 0, sfxDropped: 0 };
    function persist() { saveSettings(storage, storageKey, settings); }
    function effectiveGain(bus) { return settings.muted ? 0 : settings.volumes[bus]; }
    function hasAudio() { return !!ctx && !!nodes; }

    /* 建图：master -> 压缩器 -> destination；music 总线带低通（昼夜亮度）。 */
    function buildGraph() {
      var master = ctx.createGain(), comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18; comp.knee.value = 24; comp.ratio.value = 6;
      comp.attack.value = 0.004; comp.release.value = 0.24;
      master.connect(comp); comp.connect(ctx.destination);
      function bus(name, withFilter) {
        var gain = ctx.createGain();
        gain.gain.value = effectiveGain(name);
        if (!withFilter) { gain.connect(master); return { gain: gain, filter: null }; }
        var filter = ctx.createBiquadFilter();
        filter.type = 'lowpass'; filter.frequency.value = 3200; filter.Q.value = 0.4;
        gain.connect(filter); filter.connect(master);
        return { gain: gain, filter: filter };
      }
      var music = bus('music', true), sfx = bus('sfx', false), ambience = bus('ambience', false);
      /* 程序混响：指数衰减噪声脉冲 2.2 秒，立体声去相关。 */
      var convolver = ctx.createConvolver();
      convolver.buffer = makeImpulse(2.2, 2.6);
      var reverbGain = ctx.createGain(); reverbGain.gain.value = 0.35;
      convolver.connect(reverbGain); reverbGain.connect(master);
      /* 回声延迟线：旋律/琶音少量送入，增加空间纵深。 */
      var delay = ctx.createDelay(1.5); delay.delayTime.value = 0.34;
      var delayFilter = ctx.createBiquadFilter();
      delayFilter.type = 'lowpass'; delayFilter.frequency.value = 2400;
      var delayFeedback = ctx.createGain(); delayFeedback.gain.value = 0.32;
      var delayGain = ctx.createGain(); delayGain.gain.value = 0.22;
      delay.connect(delayFilter); delayFilter.connect(delayFeedback);
      delayFeedback.connect(delay); delayFilter.connect(delayGain); delayGain.connect(master);
      master.gain.value = effectiveGain('master');
      return { master: master, compressor: comp, music: music, sfx: sfx,
        ambience: ambience, convolver: convolver, delay: delay };
    }
    function makeImpulse(durationSec, decay) {
      var rate = ctx.sampleRate, length = Math.max(1, Math.floor(rate * durationSec));
      var buffer = ctx.createBuffer(2, length, rate), impulseRng = makeRng(seed ^ 0x77c3);
      for (var ch = 0; ch < 2; ch++) {
        var data = buffer.getChannelData(ch);
        for (var i = 0; i < length; i++) data[i] = (impulseRng() * 2 - 1) * Math.pow(1 - i / length, decay);
      }
      return buffer;
    }
    function makeNoiseBuffer() {
      var rate = ctx.sampleRate, buffer = ctx.createBuffer(1, rate * 2, rate);
      var data = buffer.getChannelData(0), noiseRng = makeRng(seed ^ 0x19f0), last = 0;
      for (var i = 0; i < data.length; i++) {
        last = last * 0.55 + (noiseRng() * 2 - 1) * 0.45; /* 轻微低通，噪声底不刺耳 */
        data[i] = last * 1.6;
      }
      return buffer;
    }
    /* 解锁音频：须在用户手势内调用。无 AudioContext（Node/自测）返回 false 不抛错，
       乐理/混音/持久化照常可用，只是没声音。 */
    function unlock() {
      if (disposed) return false;
      if (ctx) { if (ctx.state === 'suspended' && ctx.resume) ctx.resume(); return true; }
      var AC = options.AudioContext ||
        (typeof AudioContext !== 'undefined' ? AudioContext : null) ||
        (root && root.webkitAudioContext) || null;
      if (!AC) return false;
      try { ctx = new AC(); } catch (e) { ctx = null; return false; }
      nodes = buildGraph();
      noiseBuffer = makeNoiseBuffer();
      if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
      applyVolumes(0); applyBrightness(0); startAmbience();
      if (musicOn) { musicOn = false; startMusic(); } /* 解锁前记下的播放意图 */
      return true;
    }
    function applyVolumes(rampSec) {
      if (!hasAudio()) return;
      var ramp = isNum(rampSec) ? rampSec : 0.08;
      var pairs = [[nodes.master, 'master'], [nodes.music.gain, 'music'],
        [nodes.sfx.gain, 'sfx'], [nodes.ambience.gain, 'ambience']];
      for (var i = 0; i < pairs.length; i++) {
        var param = pairs[i][0].gain, value = effectiveGain(pairs[i][1]);
        if (ramp > 0 && param.setTargetAtTime) param.setTargetAtTime(value, ctx.currentTime, ramp / 3);
        else param.value = value;
      }
    }
    function applyBrightness(rampSec) {
      if (!hasAudio() || !nodes.music.filter) return;
      var param = nodes.music.filter.frequency;
      var freq = clamp(900 * current.brightness * 2.2, 500, 7200);
      if (rampSec > 0 && param.setTargetAtTime) param.setTargetAtTime(freq, ctx.currentTime, rampSec / 3);
      else param.value = freq;
    }
    /* 通用声部接线：source -> gain -> [声像] -> 总线，并按量送混响/回声。 */
    function connectVoice(source, gainNode, dest, pan, reverbAmt, delayAmt) {
      var tail = gainNode;
      if (pan && ctx.createStereoPanner) {
        var panner = ctx.createStereoPanner();
        panner.pan.value = clamp(pan, -1, 1);
        gainNode.connect(panner); tail = panner;
      }
      tail.connect(dest);
      if (reverbAmt > 0) {
        var send = ctx.createGain(); send.gain.value = reverbAmt;
        tail.connect(send); send.connect(nodes.convolver);
      }
      if (delayAmt > 0) {
        var dSend = ctx.createGain(); dSend.gain.value = delayAmt;
        tail.connect(dSend); dSend.connect(nodes.delay);
      }
      source.connect(gainNode);
    }
    function envelope(gainNode, startAt, attack, peak, dur) {
      var g = gainNode.gain, a = Math.max(0.001, attack || 0.005);
      g.setValueAtTime(0.0001, startAt);
      g.exponentialRampToValueAtTime(Math.max(0.0002, peak), startAt + a);
      g.exponentialRampToValueAtTime(0.0001, startAt + Math.max(a + 0.02, dur));
    }
    function trackVoice(source, stopAt) {
      activeVoices++;
      var done = false;
      source.onended = function () {
        if (!done) { done = true; activeVoices = Math.max(0, activeVoices - 1); }
      };
      try { source.stop(stopAt); } catch (e) { /* 已停止则忽略 */ }
    }
    function toneVoice(cfg) {
      if (!hasAudio() || activeVoices >= maxVoices) return false;
      var startAt = cfg.startAt || ctx.currentTime, dur = Math.max(0.03, cfg.dur || 0.3);
      var osc = ctx.createOscillator();
      osc.type = cfg.wave || 'sine';
      osc.frequency.setValueAtTime(Math.max(20, cfg.freq), startAt);
      if (cfg.freqEnd && cfg.freqEnd !== cfg.freq) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, cfg.freqEnd), startAt + dur);
      }
      if (cfg.detune) osc.detune.value = cfg.detune;
      var gain = ctx.createGain();
      envelope(gain, startAt, cfg.attack, cfg.gain || 0.2, dur);
      connectVoice(osc, gain, cfg.dest || nodes.sfx.gain, cfg.pan || 0, cfg.reverb || 0, cfg.delaySend || 0);
      osc.start(startAt);
      trackVoice(osc, startAt + dur + 0.05);
      return true;
    }
    function noiseVoice(cfg) {
      if (!hasAudio() || activeVoices >= maxVoices) return false;
      var startAt = cfg.startAt || ctx.currentTime, dur = Math.max(0.03, cfg.dur || 0.3);
      var src = ctx.createBufferSource();
      src.buffer = noiseBuffer; src.loop = true; src.playbackRate.value = cfg.rate || 1;
      var filter = ctx.createBiquadFilter();
      filter.type = cfg.filter || 'lowpass'; filter.Q.value = cfg.q || 0.7;
      filter.frequency.setValueAtTime(clamp(cfg.filterFreq || 1200, 40, 16000), startAt);
      if (cfg.filterEnd && cfg.filterEnd !== cfg.filterFreq) {
        filter.frequency.exponentialRampToValueAtTime(clamp(cfg.filterEnd, 40, 16000), startAt + dur);
      }
      var gain = ctx.createGain();
      envelope(gain, startAt, cfg.attack, cfg.gain || 0.2, dur);
      src.connect(filter);
      connectVoice(filter, gain, cfg.dest || nodes.sfx.gain, cfg.pan || 0, cfg.reverb || 0, cfg.delaySend || 0);
      src.start(startAt, rng() * 1.5); /* 随机偏移，噪声纹理不重复 */
      trackVoice(src, startAt + dur + 0.05);
      return true;
    }

    /* 音乐声部：把 generateBar 事件翻译成合成音色。 */
    function scheduleEvent(ev, barStart, secPerBeat) {
      var startAt = barStart + ev.beat * secPerBeat, dur = ev.durBeats * secPerBeat;
      var dest = nodes.music.gain, freq = midiToFreq(ev.midi || 57);
      if (ev.kind === 'pad') { /* 双振荡器微失谐 + 慢起音，像一层雾 */
        toneVoice({ freq: freq, wave: 'triangle', startAt: startAt, dur: dur, gain: ev.velocity * 0.5, attack: secPerBeat * 0.9, dest: dest, reverb: 0.5, detune: -6 });
        toneVoice({ freq: freq, wave: 'sine', startAt: startAt, dur: dur, gain: ev.velocity * 0.42, attack: secPerBeat * 1.1, dest: dest, reverb: 0.5, detune: 6 });
      } else if (ev.kind === 'bass') {
        toneVoice({ freq: freq, wave: 'sine', startAt: startAt, dur: dur, gain: ev.velocity * 0.55, attack: 0.008, dest: dest });
        toneVoice({ freq: freq * 2, wave: 'triangle', startAt: startAt, dur: dur * 0.6, gain: ev.velocity * 0.12, attack: 0.005, dest: dest });
      } else if (ev.kind === 'arp') {
        toneVoice({ freq: freq, wave: 'triangle', startAt: startAt, dur: dur, gain: ev.velocity, attack: 0.004, dest: dest, reverb: 0.35, delaySend: 0.3, pan: ((ev.step % 8) / 7 - 0.5) * 0.7 });
      } else if (ev.kind === 'melody') { /* 基音 + 正弦泛音双层 */
        toneVoice({ freq: freq, wave: 'triangle', startAt: startAt, dur: dur, gain: ev.velocity, attack: 0.02, dest: dest, reverb: 0.45, delaySend: 0.35 });
        toneVoice({ freq: freq * 2, wave: 'sine', startAt: startAt, dur: dur * 0.8, gain: ev.velocity * 0.22, attack: 0.03, dest: dest, reverb: 0.4 });
      } else if (ev.kind === 'kick') {
        toneVoice({ freq: 150, freqEnd: 44, wave: 'sine', startAt: startAt, dur: 0.28, gain: ev.velocity * 0.9, attack: 0.002, dest: dest });
      } else if (ev.kind === 'snare') {
        noiseVoice({ filter: 'bandpass', filterFreq: 1900, filterEnd: 1200, startAt: startAt, dur: 0.16, gain: ev.velocity * 0.5, attack: 0.002, dest: dest, reverb: 0.25 });
        toneVoice({ freq: 196, freqEnd: 150, wave: 'triangle', startAt: startAt, dur: 0.1, gain: ev.velocity * 0.28, attack: 0.002, dest: dest });
      } else if (ev.kind === 'hat') {
        noiseVoice({ filter: 'highpass', filterFreq: 7200, startAt: startAt, dur: ev.step % 4 === 2 ? 0.14 : 0.05, gain: ev.velocity * 0.22, attack: 0.001, dest: dest, pan: 0.18 });
      }
    }
    /* Lookahead 调度：每 90ms 醒一次排好未来 0.28 秒，BPM 变化只影响下一小节。 */
    function schedulerTick() {
      if (!hasAudio() || !musicOn) return;
      var horizon = ctx.currentTime + 0.28, guard = 0;
      while (nextBarTime < horizon && guard++ < 4) {
        var secPerBeat = 60 / clamp(current.bpm, 40, 160);
        var bar = generateBar(current, barIndex, seed, carry);
        carry = bar.carry;
        for (var i = 0; i < bar.events.length; i++) scheduleEvent(bar.events[i], nextBarTime, secPerBeat);
        stats.barsScheduled++; barIndex++; nextBarTime += secPerBeat * 4;
      }
      if (nextBarTime < ctx.currentTime) nextBarTime = ctx.currentTime + 0.06; /* 切后台回来不对齐补排 */
    }
    function startMusic() {
      if (disposed) return false;
      if (!hasAudio() && !unlock()) { musicOn = true; return false; } /* 记住意图，解锁后自动起 */
      if (musicOn && schedulerTimer) return true;
      musicOn = true;
      nextBarTime = ctx.currentTime + 0.08;
      schedulerTick();
      if (typeof setInterval !== 'undefined' && !schedulerTimer) schedulerTimer = setInterval(schedulerTick, 90);
      return true;
    }
    function stopMusic() {
      musicOn = false;
      if (schedulerTimer && typeof clearInterval !== 'undefined') clearInterval(schedulerTimer);
      schedulerTimer = null;
      return true;
    }
    /* 环境声：风/雨/火三条噪声回路 + 虫鸣振荡回路，电平随情绪走。 */
    function makeAmbienceLoop(filterType, freq, q) {
      var src = ctx.createBufferSource();
      src.buffer = noiseBuffer; src.loop = true;
      var filter = ctx.createBiquadFilter();
      filter.type = filterType; filter.frequency.value = freq; filter.Q.value = q || 0.6;
      var gain = ctx.createGain(); gain.gain.value = 0;
      src.connect(filter); filter.connect(gain); gain.connect(nodes.ambience.gain);
      src.start(0, rng() * 1.5);
      return { src: src, filter: filter, gain: gain };
    }
    function startAmbience() {
      if (!hasAudio() || ambienceNodes) return;
      var wind = makeAmbienceLoop('bandpass', 480, 0.45);
      var rain = makeAmbienceLoop('lowpass', 2600, 0.4);
      var fire = makeAmbienceLoop('lowpass', 420, 0.5);
      var lfo = ctx.createOscillator(); /* 风滤波中心慢漂移 = 阵风感 */
      lfo.type = 'sine'; lfo.frequency.value = 0.07;
      var lfoGain = ctx.createGain(); lfoGain.gain.value = 260;
      lfo.connect(lfoGain); lfoGain.connect(wind.filter.frequency); lfo.start();
      var cricket = ctx.createOscillator(); /* 虫鸣：高频正弦被 13Hz 方波门控 */
      cricket.type = 'sine'; cricket.frequency.value = 4300;
      var cricketGate = ctx.createGain(); cricketGate.gain.value = 0;
      var cricketLfo = ctx.createOscillator();
      cricketLfo.type = 'square'; cricketLfo.frequency.value = 13;
      var cricketLfoGain = ctx.createGain(); cricketLfoGain.gain.value = 0.5;
      cricketLfo.connect(cricketLfoGain); cricketLfoGain.connect(cricketGate.gain);
      var cricketLevel = ctx.createGain(); cricketLevel.gain.value = 0;
      cricket.connect(cricketGate); cricketGate.connect(cricketLevel);
      cricketLevel.connect(nodes.ambience.gain);
      cricket.start(); cricketLfo.start();
      ambienceNodes = { wind: wind, rain: rain, fire: fire, lfo: lfo,
        cricket: cricket, cricketLfo: cricketLfo, cricketLevel: cricketLevel };
      applyAmbience(0.5);
    }
    function applyAmbience(rampSec) {
      if (!hasAudio() || !ambienceNodes) return;
      var t = ctx.currentTime, tc = Math.max(0.05, (rampSec || 1) / 3), a = current.ambience;
      ambienceNodes.wind.gain.gain.setTargetAtTime(a.wind * 0.16, t, tc);
      ambienceNodes.rain.gain.gain.setTargetAtTime(a.rain * 0.14, t, tc);
      ambienceNodes.fire.gain.gain.setTargetAtTime(a.fire * 0.2, t, tc);
      ambienceNodes.cricketLevel.gain.setTargetAtTime(a.crickets * 0.035, t, tc);
    }
    function stopAmbience() {
      if (!ambienceNodes) return;
      var sources = [ambienceNodes.wind.src, ambienceNodes.rain.src, ambienceNodes.fire.src,
        ambienceNodes.lfo, ambienceNodes.cricket, ambienceNodes.cricketLfo];
      for (var i = 0; i < sources.length; i++) {
        try { sources[i].stop(); } catch (e) { /* 已停 */ }
      }
      ambienceNodes = null;
    }

    /* 音效播放：解释配方表。opts {volume, pitch, pan, distance, reverb}
       返回 true 已排入；无音频/冷却中/超声部上限返回 false。 */
    function playSfx(name, playOpts) {
      var key = resolveSfxName(name);
      if (!key || disposed) return false;
      if (!hasAudio()) { stats.sfxDropped++; return false; }
      var recipe = SFX_RECIPES[key], o = playOpts || {}, now = ctx.currentTime;
      if (recipe.cooldown && lastSfxAt[key] !== undefined && now - lastSfxAt[key] < recipe.cooldown) {
        stats.sfxDropped++; return false;
      }
      lastSfxAt[key] = now;
      var volume = clamp01(isNum(o.volume) ? o.volume : 1);
      if (isNum(o.distance)) volume *= distanceGain(o.distance);
      if (volume <= 0.001) { stats.sfxDropped++; return false; }
      var pitch = clamp(isNum(o.pitch) ? o.pitch : 1, 0.4, 2.5);
      if (recipe.vary) pitch *= 1 + (rng() * 2 - 1) * recipe.vary; /* 微变防机械重复 */
      var pan = clamp(isNum(o.pan) ? o.pan : 0, -1, 1);
      var reverb = clamp01(isNum(o.reverb) ? o.reverb : 0.18), dest = nodes.sfx.gain, played = false;
      for (var i = 0; i < recipe.layers.length; i++) {
        var layer = recipe.layers[i], startAt = now + (layer.delay || 0);
        if (layer.type === 'tone') {
          played = toneVoice({ freq: layer.freq * pitch, freqEnd: (layer.freqEnd || layer.freq) * pitch,
            wave: layer.wave, startAt: startAt, dur: layer.dur, gain: layer.gain * volume,
            attack: layer.attack, dest: dest, pan: pan, reverb: reverb }) || played;
        } else if (layer.type === 'noise') {
          played = noiseVoice({ filter: layer.filter, filterFreq: layer.filterFreq * pitch,
            filterEnd: (layer.filterEnd || layer.filterFreq) * pitch, q: layer.q, startAt: startAt,
            dur: layer.dur, gain: layer.gain * volume, attack: layer.attack,
            dest: dest, pan: pan, reverb: reverb }) || played;
        } else if (layer.type === 'notes') {
          for (var n = 0; n < layer.notes.length; n++) {
            var midi = layer.base + layer.notes[n] + Math.round(12 * (Math.log(pitch) / Math.LN2));
            played = toneVoice({ freq: midiToFreq(midi), wave: layer.wave || 'sine',
              startAt: startAt + n * (layer.step || 0.08), dur: layer.dur,
              gain: layer.gain * volume, attack: 0.005, dest: dest, pan: pan,
              reverb: Math.max(reverb, 0.3) }) || played;
          }
        }
      }
      if (played) stats.sfxPlayed++; else stats.sfxDropped++;
      return played;
    }
    /* 单音拨弦：给 UI/乐器互动用，音高自动吸附当前调式（opts.raw=true 不吸附）。 */
    function playNote(midi, noteOpts) {
      if (!hasAudio() || disposed || !isNum(midi)) return false;
      var o = noteOpts || {};
      var snapped = o.raw ? Math.round(midi) : quantizeToScale(midi, current.root + 24, current.scale);
      var freq = midiToFreq(snapped), startAt = ctx.currentTime + Math.max(0, o.delay || 0);
      var gain = clamp01(isNum(o.volume) ? o.volume : 0.5) * 0.5;
      var ok = toneVoice({ freq: freq, wave: o.wave || 'triangle', startAt: startAt,
        dur: isNum(o.dur) ? o.dur : 0.8, gain: gain, attack: 0.006,
        dest: nodes.sfx.gain, pan: clamp(isNum(o.pan) ? o.pan : 0, -1, 1), reverb: 0.4 });
      toneVoice({ freq: freq * 2, wave: 'sine', startAt: startAt, dur: 0.5,
        gain: gain * 0.25, attack: 0.01, dest: nodes.sfx.gain, reverb: 0.35 });
      return ok;
    }
    /* 预览接下来 n 小节的事件（不发声）：调试配乐密度/给 UI 画波形用。 */
    function previewBars(count) {
      var n = clamp(Math.floor(isNum(count) ? count : 4), 1, 32), bars = [], c = carry;
      for (var i = 0; i < n; i++) {
        var bar = generateBar(target, barIndex + i, seed, c);
        c = bar.carry;
        bars.push({ barIndex: bar.barIndex, degree: bar.degree,
          chord: bar.chord.quality, rootName: midiToName(bar.chord.root),
          eventCount: bar.events.length, events: bar.events });
      }
      return bars;
    }
    function setSeed(nextSeed) {
      if (!isNum(nextSeed)) return false;
      seed = nextSeed; rng = makeRng(seed ^ 0x51ab); carry = null;
      return true;
    }
    /* 环境更新：离散量（调式/主音/进行）立即切换只影响下一小节，
       数值量在 update 里平滑，避免速度/亮度突变。 */
    function setEnvironment(next) {
      if (!next || typeof next !== 'object') return getState();
      var fields = ['timeOfDay', 'weather', 'intensity', 'boss', 'inCombat', 'indoors'];
      for (var i = 0; i < fields.length; i++) {
        if (next[fields[i]] !== undefined) env[fields[i]] = next[fields[i]];
      }
      target = resolveMood(env);
      current.phase = target.phase; current.weather = target.weather;
      current.mood = target.mood; current.scale = target.scale;
      current.root = target.root; current.boss = target.boss; current.indoors = target.indoors;
      return getState();
    }
    /* 每帧 update(dt)：数值参数指数趋近目标。不调用也不会出错，只是没过渡感。 */
    function update(dt) {
      var k = smoothK(isNum(dt) ? dt : 0.016, 0.55), i;
      var numeric = ['bpm', 'density', 'melody', 'drums', 'brightness', 'intensity'];
      for (i = 0; i < numeric.length; i++) current[numeric[i]] = lerp(current[numeric[i]], target[numeric[i]], k);
      var ambKeys = ['wind', 'rain', 'fire', 'crickets'];
      for (i = 0; i < ambKeys.length; i++) {
        current.ambience[ambKeys[i]] = lerp(current.ambience[ambKeys[i]], target.ambience[ambKeys[i]], k);
      }
      if (hasAudio()) { applyBrightness(0.6); applyAmbience(1.2); }
      return getState();
    }
    /* 音量 / 静音：改动即持久化，静音不丢各路音量。 */
    function setVolume(bus, value) {
      if (BUS_NAMES.indexOf(bus) < 0 || !isNum(value)) return false;
      settings.volumes[bus] = clamp01(value);
      persist(); applyVolumes(0.08);
      return true;
    }
    function getVolume(bus) { return BUS_NAMES.indexOf(bus) >= 0 ? settings.volumes[bus] : null; }
    function setMuted(muted) {
      settings.muted = !!muted;
      persist(); applyVolumes(0.06);
      return settings.muted;
    }
    function getState() {
      return {
        hasAudio: hasAudio(), musicOn: musicOn, muted: settings.muted,
        volumes: sanitizeVolumes(settings.volumes),
        environment: { timeOfDay: env.timeOfDay, weather: normalizeWeather(env.weather),
          intensity: clamp01(env.intensity), boss: !!env.boss,
          inCombat: !!env.inCombat, indoors: !!env.indoors },
        mood: current.mood, phase: current.phase, weather: current.weather,
        scale: current.scale, root: current.root,
        bpm: Math.round(current.bpm * 10) / 10,
        density: Math.round(current.density * 1000) / 1000,
        drums: Math.round(current.drums * 1000) / 1000,
        brightness: Math.round(current.brightness * 1000) / 1000,
        ambience: { wind: current.ambience.wind, rain: current.ambience.rain,
          fire: current.ambience.fire, crickets: current.ambience.crickets },
        barIndex: barIndex, activeVoices: activeVoices,
        stats: { barsScheduled: stats.barsScheduled, sfxPlayed: stats.sfxPlayed, sfxDropped: stats.sfxDropped }
      };
    }
    /* 闪避混音：对白/过场时把音乐压低 amount（0~1），seconds 后自动恢复。
       只动增益参数不改持久化音量，恢复时回到 setVolume 设定的值。 */
    var duckTimer = null;
    function duck(amount, seconds) {
      if (!hasAudio()) return false;
      var depth = clamp01(isNum(amount) ? amount : 0.6);
      var hold = clamp(isNum(seconds) ? seconds : 2, 0.1, 30);
      var param = nodes.music.gain.gain, now = ctx.currentTime;
      var ducked = effectiveGain('music') * (1 - depth);
      if (param.cancelScheduledValues) param.cancelScheduledValues(now);
      if (param.setTargetAtTime) param.setTargetAtTime(ducked, now, 0.06);
      else param.value = ducked;
      if (duckTimer && typeof clearTimeout !== 'undefined') clearTimeout(duckTimer);
      if (typeof setTimeout !== 'undefined') {
        duckTimer = setTimeout(function () {
          duckTimer = null;
          if (hasAudio()) applyVolumes(0.5);
        }, hold * 1000);
      }
      return true;
    }
    /* 音量淡变：seconds 内平滑到目标并持久化，场景切换时用。 */
    function fadeVolume(bus, value, seconds) {
      if (BUS_NAMES.indexOf(bus) < 0 || !isNum(value)) return false;
      var targetValue = clamp01(value);
      settings.volumes[bus] = targetValue;
      persist();
      if (!hasAudio()) return true;
      var ramp = clamp(isNum(seconds) ? seconds : 1, 0.05, 20);
      var node = bus === 'master' ? nodes.master : nodes[bus].gain;
      var param = node.gain, now = ctx.currentTime;
      if (param.cancelScheduledValues) param.cancelScheduledValues(now);
      if (param.setValueAtTime) param.setValueAtTime(param.value, now);
      if (param.linearRampToValueAtTime) {
        param.linearRampToValueAtTime(settings.muted ? 0 : targetValue, now + ramp);
      } else param.value = settings.muted ? 0 : targetValue;
      return true;
    }
    /* 和弦拨奏：按当前调式第 degree 级扫弦，乐器互动/开箱点缀用。 */
    function playChord(degree, chordOpts) {
      if (!hasAudio() || disposed) return false;
      var o = chordOpts || {};
      var chord = chordFromDegree(current.root + 12, current.scale,
        Math.round(isNum(degree) ? degree : 0), true);
      var notes = voiceLead(carry && carry.padNotes, chord.notes);
      var strum = clamp(isNum(o.strum) ? o.strum : 0.045, 0, 0.3);
      var gain = clamp01(isNum(o.volume) ? o.volume : 0.55) * 0.4;
      var played = false;
      for (var i = 0; i < notes.length; i++) {
        played = toneVoice({ freq: midiToFreq(notes[i] + 12), wave: 'triangle',
          startAt: ctx.currentTime + i * strum, dur: isNum(o.dur) ? o.dur : 1.6,
          gain: gain - i * 0.03, attack: 0.008, dest: nodes.sfx.gain,
          pan: (i / Math.max(1, notes.length - 1) - 0.5) * 0.6, reverb: 0.5 }) || played;
      }
      return played;
    }
    /* 播放剧情 stinger，并顺带把音乐闪避一下让乐句站出来。 */
    function playStinger(name, stingerOpts) {
      if (!hasAudio() || disposed) return false;
      var o = stingerOpts || {};
      var events = stingerEvents(name, current.root, current.scale, 60 / clamp(current.bpm, 40, 160));
      if (!events) return false;
      if (o.duck !== false) duck(0.45, 1.6);
      var volume = clamp01(isNum(o.volume) ? o.volume : 1), played = false;
      for (var i = 0; i < events.length; i++) {
        var ev = events[i];
        played = toneVoice({ freq: midiToFreq(ev.midi),
          wave: ev.kind === 'bass' ? 'sine' : 'triangle',
          startAt: ctx.currentTime + ev.delay, dur: ev.dur,
          gain: ev.velocity * volume, attack: ev.kind === 'bass' ? 0.01 : 0.02,
          dest: nodes.sfx.gain, reverb: 0.45 }) || played;
      }
      return played;
    }
    function dispose() {
      stopMusic(); stopAmbience(); disposed = true;
      if (duckTimer && typeof clearTimeout !== 'undefined') clearTimeout(duckTimer);
      duckTimer = null;
      if (ctx && ctx.close) { try { ctx.close(); } catch (e) { /* 已关闭 */ } }
      ctx = null; nodes = null; noiseBuffer = null;
    }
    return {
      unlock: unlock, hasAudio: hasAudio,
      startMusic: startMusic, stopMusic: stopMusic,
      isMusicOn: function () { return musicOn; },
      playSfx: playSfx, playNote: playNote, previewBars: previewBars, setSeed: setSeed,
      duck: duck, fadeVolume: fadeVolume, playChord: playChord, playStinger: playStinger,
      setEnvironment: setEnvironment, update: update,
      setVolume: setVolume, getVolume: getVolume,
      setMuted: setMuted, toggleMute: function () { return setMuted(!settings.muted); },
      isMuted: function () { return settings.muted; },
      getState: getState, dispose: dispose
    };
  }

  /* ---- 导出：纯逻辑层一并暴露，方便游戏侧预览与 Node 自测 ---- */
  var EmberAudio = {
    create: createEngine,
    theory: {
      midiToFreq: midiToFreq, freqToMidi: freqToMidi, midiToName: midiToName,
      nameToMidi: nameToMidi, scaleNames: scaleNames, degreeToMidi: degreeToMidi,
      quantizeToScale: quantizeToScale, isInScale: isInScale, chordNotes: chordNotes,
      chordFromDegree: chordFromDegree, voiceLead: voiceLead,
      progressionFor: progressionFor, phaseFromTime: phaseFromTime,
      normalizeWeather: normalizeWeather
    },
    resolveMood: resolveMood, generateBar: generateBar, makeRng: makeRng,
    mixer: {
      busNames: BUS_NAMES.slice(), defaultVolumes: sanitizeVolumes(null),
      sanitizeVolumes: sanitizeVolumes, volumeToDb: volumeToDb, dbToVolume: dbToVolume,
      panGains: panGains, distanceGain: distanceGain,
      loadSettings: loadSettings, saveSettings: saveSettings
    },
    sfx: { names: sfxNames, resolveName: resolveSfxName, duration: sfxDuration, recipes: SFX_RECIPES },
    stingers: { names: stingerNames, events: stingerEvents },
    analysis: { fadeCurve: fadeCurve, estimateBarEnergy: estimateBarEnergy },
    scales: SCALES, progressions: PROGRESSIONS
  };
  if (root) root.EmberAudio = EmberAudio;
  if (typeof module !== 'undefined' && module.exports) module.exports = EmberAudio;
})(typeof window !== 'undefined' ? window :
  (typeof globalThis !== 'undefined' ? globalThis : null));
