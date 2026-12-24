/*
 * EmberWeather —— 独立天气模块（纯浏览器 JS，无外链、无依赖注入之外的全局污染）
 *
 * 用法：
 *   var weather = window.EmberWeather.create(THREE, scene, {
 *     onChange: function (label, state) { console.log('天气变为', label); }
 *   });
 *   // 每帧：
 *   weather.update(dt, elapsedSeconds, player.position);
 *   // 手动切换 / 查询 / 销毁（销毁会恢复 scene.fog 原值）：
 *   weather.setMode('storm');
 *   weather.getState();
 *   weather.dispose();
 *
 * 状态机：clear（晴空）→ breeze（微风）→ ember-rain（余烬雨）→ storm（风暴）→ 循环，
 * 默认自动轮换，可用 opts.autoRotate=false 关闭、opts.durations 覆盖每种天气的持续秒数。
 * 粒子为两套 THREE.Points（余烬 + 雨），始终在玩家周围的盒体内循环包裹，不会越飘越远。
 * THREE / scene 缺失或不完整时不抛错：退化为只跑状态机与回调的空转实例。
 */
(function (root) {
  'use strict';

  var MODES = ['clear', 'breeze', 'ember-rain', 'storm'];

  var LABELS = {
    'clear': '晴空',
    'breeze': '微风',
    'ember-rain': '余烬雨',
    'storm': '风暴'
  };

  var ALIASES = {
    'sunny': 'clear', 'clear-sky': 'clear', '晴': 'clear', '晴空': 'clear',
    'wind': 'breeze', 'windy': 'breeze', '微风': 'breeze',
    'rain': 'ember-rain', 'ember': 'ember-rain', 'emberrain': 'ember-rain',
    '余烬雨': 'ember-rain', '余烬': 'ember-rain',
    'stormy': 'storm', 'tempest': 'storm', '风暴': 'storm', '暴风': 'storm'
  };

  /* 每种天气的目标参数；运行时所有数值都平滑趋近目标，切换不跳变。 */
  var PRESETS = {
    'clear': {
      wind: 0.25, gust: 0.05, emberOpacity: 0.12, rainOpacity: 0,
      emberVy: 0.3, rainVy: -9, emberSize: 0.16, rainSize: 0.1,
      sway: 0.25, tint: 0x232830, tintMix: 0
    },
    'breeze': {
      wind: 1.7, gust: 0.45, emberOpacity: 0.45, rainOpacity: 0,
      emberVy: 0.18, rainVy: -10, emberSize: 0.18, rainSize: 0.11,
      sway: 0.5, tint: 0x2b3038, tintMix: 0.15
    },
    'ember-rain': {
      wind: 0.85, gust: 0.2, emberOpacity: 0.95, rainOpacity: 0.35,
      emberVy: -3.4, rainVy: -11, emberSize: 0.26, rainSize: 0.13,
      sway: 0.3, tint: 0x3a2417, tintMix: 0.45
    },
    'storm': {
      wind: 5.2, gust: 1.8, emberOpacity: 0.85, rainOpacity: 0.85,
      emberVy: -5.5, rainVy: -17, emberSize: 0.24, rainSize: 0.16,
      sway: 0.7, tint: 0x1d212b, tintMix: 0.35
    }
  };

  var DEFAULT_DURATIONS = { 'clear': 50, 'breeze': 38, 'ember-rain': 42, 'storm': 32 };
  var LERP_FIELDS = ['wind', 'gust', 'emberOpacity', 'rainOpacity',
    'emberVy', 'rainVy', 'emberSize', 'rainSize', 'sway'];

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function smoothK(dt, rate) { return 1 - Math.exp(-dt * rate); }

  function normalizeMode(name) {
    if (typeof name !== 'string') return null;
    var key = name.trim().toLowerCase().replace(/[\s_]+/g, '-');
    if (Object.prototype.hasOwnProperty.call(PRESETS, key)) return key;
    return ALIASES[key] || null;
  }

  function hexToRgb(hex) {
    var n = isNum(hex) ? (hex | 0) : 0x232830;
    return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
  }

  /* 程序化生成柔边圆点贴图，避免粒子是生硬的方块；无 document 时返回 null。 */
  function makeSpriteTexture(THREE) {
    try {
      if (typeof document === 'undefined' || !document.createElement) return null;
      if (!THREE || typeof THREE.CanvasTexture !== 'function') return null;
      var canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 64;
      var ctx = canvas.getContext && canvas.getContext('2d');
      if (!ctx || !ctx.createRadialGradient) return null;
      var grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.4, 'rgba(255,255,255,0.6)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 64, 64);
      return new THREE.CanvasTexture(canvas);
    } catch (e) {
      return null;
    }
  }

  function create(THREE, scene, opts) {
    opts = (opts && typeof opts === 'object') ? opts : {};
    var onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
    var autoRotate = opts.autoRotate !== false;
    var hasScene = !!(scene && typeof scene === 'object');
    var hasThree = !!(THREE && typeof THREE === 'object');

    var durations = {};
    MODES.forEach(function (m) {
      var d = DEFAULT_DURATIONS[m];
      if (isNum(opts.duration) && opts.duration > 0) d = opts.duration;
      if (isNum(opts.rotateInterval) && opts.rotateInterval > 0) d = opts.rotateInterval;
      if (opts.durations && isNum(opts.durations[m]) && opts.durations[m] > 0) {
        d = opts.durations[m];
      }
      durations[m] = d;
    });

    var areaSize = isNum(opts.areaSize) ? opts.areaSize
      : (isNum(opts.radius) ? opts.radius * 2 : 64);
    areaSize = clamp(areaSize, 10, 300);
    var halfArea = areaSize / 2;
    var height = clamp(isNum(opts.height) ? opts.height : 34, 8, 120);
    var sizeScale = clamp(isNum(opts.particleSize) ? opts.particleSize : 1, 0.2, 4);
    var totalParticles = isNum(opts.particleCount)
      ? clamp(Math.round(opts.particleCount), 0, 8000) : 1000;

    var mode = normalizeMode(opts.initialMode || opts.mode) || 'clear';
    var cur = {};
    LERP_FIELDS.forEach(function (f) { cur[f] = PRESETS[mode][f]; });
    var elapsed = 0;
    var timeInMode = 0;
    var disposed = false;
    var windAngle = isNum(opts.windAngle) ? opts.windAngle : 0.6;
    var windX = 0;
    var windZ = 0;
    var windStrength = cur.wind;
    var windDirection = windAngle;

    /* ---------- 雾：保存原值，运行中平滑过渡，dispose 时原样恢复 ---------- */
    var originalFog = hasScene && 'fog' in scene ? scene.fog : null;
    var fog = null;
    var fogKind = 'none'; /* 'exp2' | 'linear' | 'none' */
    var createdFog = false;
    var originalDensity = null;
    var originalNear = null;
    var originalFar = null;
    var originalColor = null;

    if (hasScene && originalFog && typeof originalFog === 'object') {
      if (isNum(originalFog.density)) {
        fog = originalFog;
        fogKind = 'exp2';
        originalDensity = originalFog.density;
      } else if (isNum(originalFog.near) || isNum(originalFog.far)) {
        fog = originalFog;
        fogKind = 'linear';
        originalNear = isNum(originalFog.near) ? originalFog.near : 10;
        originalFar = isNum(originalFog.far) ? originalFog.far : 200;
      }
      /* 无法识别的雾对象：不触碰，只在 dispose 时把引用放回去。 */
    } else if (hasScene && hasThree && !originalFog &&
        typeof THREE.FogExp2 === 'function') {
      try {
        fog = new THREE.FogExp2(
          opts.fogColor !== undefined ? opts.fogColor : PRESETS.clear.tint,
          0.0025);
        scene.fog = fog;
        fogKind = 'exp2';
        createdFog = true;
      } catch (e) {
        fog = null;
        fogKind = 'none';
      }
    }
    if (fog && fog.color && isNum(fog.color.r) && isNum(fog.color.g) && isNum(fog.color.b)) {
      originalColor = { r: fog.color.r, g: fog.color.g, b: fog.color.b };
    }

    /* clear 的雾目标即原场景的雾，其余天气在此基础上加浓。 */
    var baseDensity = originalDensity !== null ? originalDensity : 0.0025;
    function fogDensityTarget(m) {
      var d;
      if (m === 'clear') d = baseDensity;
      else if (m === 'breeze') d = Math.max(baseDensity * 1.6, baseDensity + 0.0015);
      else if (m === 'ember-rain') d = Math.max(baseDensity * 3, baseDensity + 0.006);
      else d = Math.max(baseDensity * 5, baseDensity + 0.012);
      return clamp(d, 0, 0.05);
    }
    function fogLinearTarget(m) {
      var near = originalNear !== null ? originalNear : 10;
      var far = originalFar !== null ? originalFar : 200;
      if (m === 'breeze') return { near: near * 0.8, far: far * 0.75 };
      if (m === 'ember-rain') return { near: near * 0.5, far: far * 0.45 };
      if (m === 'storm') return { near: near * 0.3, far: far * 0.28 };
      return { near: near, far: far };
    }
    var baseColor = originalColor || hexToRgb(PRESETS.clear.tint);
    function fogColorTarget(m) {
      var tint = hexToRgb(PRESETS[m].tint);
      var mix = PRESETS[m].tintMix;
      return {
        r: baseColor.r * (1 - mix) + tint.r * mix,
        g: baseColor.g * (1 - mix) + tint.g * mix,
        b: baseColor.b * (1 - mix) + tint.b * mix
      };
    }

    var curFogDensity = fogKind === 'exp2' && isNum(fog.density)
      ? fog.density : fogDensityTarget(mode);
    var linear0 = fogKind === 'linear'
      ? { near: originalNear, far: originalFar } : fogLinearTarget(mode);
    var curNear = linear0.near;
    var curFar = linear0.far;
    var curColor = originalColor
      ? { r: originalColor.r, g: originalColor.g, b: originalColor.b }
      : fogColorTarget(mode);

    /* ---------- 粒子：余烬（加色混合）+ 雨（普通透明）两套 Points ---------- */
    var spriteTexture = hasThree ? makeSpriteTexture(THREE) : null;

    function setAttribute(geometry, name, array, itemSize) {
      var attr = null;
      try {
        if (typeof THREE.Float32BufferAttribute === 'function') {
          attr = new THREE.Float32BufferAttribute(array, itemSize);
        }
      } catch (e) { attr = null; }
      if (!attr) {
        attr = { array: array, itemSize: itemSize,
          count: array.length / itemSize, needsUpdate: false };
      }
      try {
        if (typeof geometry.setAttribute === 'function') geometry.setAttribute(name, attr);
        else if (typeof geometry.addAttribute === 'function') geometry.addAttribute(name, attr);
        else {
          geometry.attributes = geometry.attributes || {};
          geometry.attributes[name] = attr;
        }
      } catch (e) { /* 属性挂载失败不阻断状态机 */ }
      return attr;
    }

    function buildPoints(count, kind) {
      if (count <= 0 || !hasThree || !hasScene) return null;
      if (typeof THREE.Points !== 'function' ||
          typeof THREE.BufferGeometry !== 'function' ||
          typeof THREE.PointsMaterial !== 'function') return null;
      try {
        var positions = new Float32Array(count * 3);
        var colors = new Float32Array(count * 3);
        var speeds = new Float32Array(count);
        var phases = new Float32Array(count);
        for (var i = 0; i < count; i++) {
          positions[i * 3] = (Math.random() - 0.5) * areaSize;
          positions[i * 3 + 1] = Math.random() * height;
          positions[i * 3 + 2] = (Math.random() - 0.5) * areaSize;
          var k = Math.random();
          if (kind === 'ember') {
            /* 深橙 → 金黄 */
            colors[i * 3] = 1;
            colors[i * 3 + 1] = 0.32 + 0.43 * k;
            colors[i * 3 + 2] = 0.05 + 0.2 * k;
          } else {
            /* 灰蓝 → 近白 */
            colors[i * 3] = 0.55 + 0.3 * k;
            colors[i * 3 + 1] = 0.65 + 0.25 * k;
            colors[i * 3 + 2] = 0.8 + 0.2 * k;
          }
          speeds[i] = 0.6 + Math.random() * 0.8;
          phases[i] = Math.random() * Math.PI * 2;
        }

        var geometry = new THREE.BufferGeometry();
        var positionAttr = setAttribute(geometry, 'position', positions, 3);
        setAttribute(geometry, 'color', colors, 3);

        var params = {
          size: (kind === 'ember' ? cur.emberSize : cur.rainSize) * sizeScale,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          vertexColors: true,
          sizeAttenuation: true
        };
        if (kind === 'ember' && THREE.AdditiveBlending !== undefined) {
          params.blending = THREE.AdditiveBlending;
        }
        var material = new THREE.PointsMaterial(params);
        if (spriteTexture) {
          material.map = spriteTexture;
          material.alphaTest = 0.01;
          material.needsUpdate = true;
        }

        var points = new THREE.Points(geometry, material);
        points.frustumCulled = false; /* 位置每帧包裹移动，包围球不可信 */
        points.renderOrder = kind === 'ember' ? 11 : 10;
        points.visible = false;
        if (typeof scene.add === 'function') scene.add(points);

        return {
          points: points, geometry: geometry, material: material,
          positions: positions, positionAttr: positionAttr,
          speeds: speeds, phases: phases, count: count
        };
      } catch (e) {
        return null;
      }
    }

    var emberCount = Math.round(totalParticles * 0.62);
    var emberSystem = buildPoints(emberCount, 'ember');
    var rainSystem = buildPoints(totalParticles - emberCount, 'rain');

    /* 粒子在以玩家为中心的盒体内循环：越界就从对面绕回来，玩家瞬移也能靠取模拉回。 */
    function updateSystem(sys, dt, t, px, py, pz, vy, windFactor) {
      var pos = sys.positions;
      var floorY = py - 2;
      for (var i = 0; i < sys.count; i++) {
        var idx = i * 3;
        var sp = sys.speeds[i];
        var ph = sys.phases[i];
        var x = pos[idx] + (windX * windFactor * sp +
          Math.sin(t * 1.3 + ph) * cur.sway) * dt;
        var y = pos[idx + 1] + vy * sp * dt;
        var z = pos[idx + 2] + (windZ * windFactor * sp +
          Math.cos(t * 1.1 + ph) * cur.sway) * dt;

        var dx = x - px;
        if (dx > halfArea || dx < -halfArea) {
          dx = ((dx + halfArea) % areaSize + areaSize) % areaSize - halfArea;
          x = px + dx;
        }
        var dz = z - pz;
        if (dz > halfArea || dz < -halfArea) {
          dz = ((dz + halfArea) % areaSize + areaSize) % areaSize - halfArea;
          z = pz + dz;
        }
        var dy = y - floorY;
        if (dy < 0 || dy > height) {
          dy = ((dy % height) + height) % height;
          y = floorY + dy;
        }
        pos[idx] = x;
        pos[idx + 1] = y;
        pos[idx + 2] = z;
      }
      if (sys.positionAttr) sys.positionAttr.needsUpdate = true;
    }

    function snapshot() {
      return {
        mode: mode,
        label: LABELS[mode],
        autoRotate: autoRotate,
        timeInMode: timeInMode,
        nextModeIn: autoRotate ? Math.max(0, durations[mode] - timeInMode) : null,
        wind: { x: windX, z: windZ, strength: windStrength, direction: windDirection },
        fogDensity: curFogDensity,
        targetFogDensity: fogDensityTarget(mode),
        emberOpacity: cur.emberOpacity,
        rainOpacity: cur.rainOpacity,
        disposed: disposed
      };
    }

    function notify() {
      if (!onChange) return;
      try {
        onChange(LABELS[mode], snapshot());
      } catch (e) { /* 回调抛错不能拖垮渲染循环 */ }
    }

    function setMode(name) {
      if (disposed) return false;
      var next = normalizeMode(name);
      if (!next) return false;
      timeInMode = 0;
      if (next === mode) return true;
      mode = next;
      notify();
      return true;
    }

    function update(dt, t, playerPos) {
      if (disposed) return snapshot();
      dt = isNum(dt) ? clamp(dt, 0, 0.1) : 0;
      elapsed += dt;
      timeInMode += dt;
      var tt = isNum(t) ? t : elapsed;

      if (autoRotate && timeInMode >= durations[mode]) {
        var idx = MODES.indexOf(mode);
        setMode(MODES[(idx + 1) % MODES.length]);
      }

      /* 参数平滑趋近当前天气目标 */
      var k = smoothK(dt, 0.9);
      var target = PRESETS[mode];
      LERP_FIELDS.forEach(function (f) {
        cur[f] += (target[f] - cur[f]) * k;
      });

      /* 风：方向缓慢旋转 + 阵风起伏，强度随天气变化 */
      var gust = (Math.sin(tt * 0.9) + 0.6 * Math.sin(tt * 2.3 + 1.7)) / 1.6 * cur.gust;
      windStrength = Math.max(0, cur.wind + gust);
      windAngle += dt * (0.015 + windStrength * 0.004);
      windDirection = windAngle + Math.sin(tt * 0.23) * 0.25;
      windX = Math.cos(windDirection) * windStrength;
      windZ = Math.sin(windDirection) * windStrength;

      var px = playerPos && isNum(playerPos.x) ? playerPos.x : 0;
      var py = playerPos && isNum(playerPos.y) ? playerPos.y : 0;
      var pz = playerPos && isNum(playerPos.z) ? playerPos.z : 0;

      if (emberSystem) {
        emberSystem.material.opacity = cur.emberOpacity;
        emberSystem.material.size = cur.emberSize * sizeScale;
        emberSystem.points.visible = cur.emberOpacity > 0.015;
        if (emberSystem.points.visible) {
          updateSystem(emberSystem, dt, tt, px, py, pz, cur.emberVy, 1);
        }
      }
      if (rainSystem) {
        rainSystem.material.opacity = cur.rainOpacity;
        rainSystem.material.size = cur.rainSize * sizeScale;
        rainSystem.points.visible = cur.rainOpacity > 0.015;
        if (rainSystem.points.visible) {
          updateSystem(rainSystem, dt, tt, px, py, pz, cur.rainVy, 0.85);
        }
      }

      /* 雾密度 / 线性雾范围 / 雾色平滑过渡（比粒子更慢，显得自然） */
      var fk = smoothK(dt, 0.45);
      curFogDensity += (fogDensityTarget(mode) - curFogDensity) * fk;
      var lt = fogLinearTarget(mode);
      curNear += (lt.near - curNear) * fk;
      curFar += (lt.far - curFar) * fk;
      var ct = fogColorTarget(mode);
      curColor.r += (ct.r - curColor.r) * fk;
      curColor.g += (ct.g - curColor.g) * fk;
      curColor.b += (ct.b - curColor.b) * fk;

      if (fog && fogKind === 'exp2') {
        fog.density = curFogDensity;
      } else if (fog && fogKind === 'linear') {
        fog.near = curNear;
        fog.far = curFar;
      }
      if (fog && fog.color && isNum(fog.color.r)) {
        fog.color.r = curColor.r;
        fog.color.g = curColor.g;
        fog.color.b = curColor.b;
      }

      return snapshot();
    }

    function disposeSystem(sys) {
      if (!sys) return;
      try {
        if (hasScene && typeof scene.remove === 'function') scene.remove(sys.points);
      } catch (e) { /* 忽略，继续释放其余资源 */ }
      try { if (sys.geometry && sys.geometry.dispose) sys.geometry.dispose(); } catch (e) {}
      try { if (sys.material && sys.material.dispose) sys.material.dispose(); } catch (e) {}
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      disposeSystem(emberSystem);
      disposeSystem(rainSystem);
      emberSystem = null;
      rainSystem = null;
      try { if (spriteTexture && spriteTexture.dispose) spriteTexture.dispose(); } catch (e) {}

      /* 恢复 scene.fog 原值：自建的雾直接摘掉，原有雾还原密度/范围/颜色。 */
      if (hasScene) {
        if (!createdFog && originalFog && typeof originalFog === 'object') {
          if (originalDensity !== null) originalFog.density = originalDensity;
          if (originalNear !== null) originalFog.near = originalNear;
          if (originalFar !== null) originalFog.far = originalFar;
          if (originalColor && originalFog.color && isNum(originalFog.color.r)) {
            originalFog.color.r = originalColor.r;
            originalFog.color.g = originalColor.g;
            originalFog.color.b = originalColor.b;
          }
        }
        scene.fog = originalFog;
      }
      fog = null;
    }

    return {
      update: update,
      setMode: setMode,
      getState: snapshot,
      dispose: dispose
    };
  }

  root.EmberWeather = {
    create: create,
    MODES: MODES.slice(),
    LABELS: {
      'clear': LABELS['clear'],
      'breeze': LABELS['breeze'],
      'ember-rain': LABELS['ember-rain'],
      'storm': LABELS['storm']
    }
  };
})(typeof window !== 'undefined' ? window
  : (typeof globalThis !== 'undefined' ? globalThis : this));
