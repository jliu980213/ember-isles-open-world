/*
 * ember-journal.js — 探索日志 / 地标图鉴
 *
 * 用法：
 *   var journal = window.EmberJournal.create({ storageKey: 'ember-journal-v1' });
 *   journal.record('ashen-lighthouse');          // 解锁预置地标，返回条目副本；已解锁返回 null
 *   journal.record('my-event', '自定义事件');     // 也可记录预置表外的事件
 *   journal.has('ashen-lighthouse');             // true / false
 *   journal.progress();                          // { unlocked, total, ratio, percent }
 *   journal.render(document.getElementById('journal'));
 *   var data = journal.serialize();              // 可 JSON.stringify 的对象
 *   journal.restore(data);                       // 接受对象或 JSON 字符串，返回是否成功
 *
 * 选项（opts，均可选）：
 *   storageKey        localStorage 键名，默认 'ember-journal-v1'；传 null/false 关闭持久化
 *   landmarks         自定义地标表 [{ id, name, hint }]，默认使用内置 12 个地标
 *   revealLockedNames 渲染时是否显示未解锁地标的真名，默认 false（显示「？？？」）
 *   title             渲染标题，默认「探索日志」
 *
 * 纯浏览器 JS，无外链、无依赖。localStorage 不可用（隐私模式、配额满等）时
 * 静默降级为仅内存运行，不抛异常。
 */
(function (global) {
  'use strict';

  var DEFAULT_STORAGE_KEY = 'ember-journal-v1';
  var SERIALIZE_VERSION = 1;

  var DEFAULT_LANDMARKS = [
    { id: 'ashen-lighthouse', name: '灰烬灯塔', hint: '海岸最高处，灯火熄灭多年仍有人守望。' },
    { id: 'emberfall-shrine', name: '落烬神龛', hint: '火山灰飘落的方向，藏着一座小小的神龛。' },
    { id: 'glass-dune', name: '琉璃沙丘', hint: '正午的阳光会让整片沙丘泛起玻璃般的光。' },
    { id: 'sunken-bell-tower', name: '沉钟塔', hint: '退潮时能听见水下传来的闷钟声。' },
    { id: 'windcarved-arch', name: '风蚀拱门', hint: '穿过拱门时，风声像有人在低语。' },
    { id: 'mossbound-ruins', name: '苔痕遗迹', hint: '藤蔓与青苔之下，石墙上刻着旧文字。' },
    { id: 'crimson-spring', name: '绯红泉眼', hint: '泉水映着晚霞，一年四季都温热。' },
    { id: 'starfall-crater', name: '坠星坑', hint: '坑底的石头在夜里会微微发亮。' },
    { id: 'whispering-pines', name: '低语松林', hint: '林子深处没有鸟鸣，只有松针摩擦声。' },
    { id: 'frostbite-pass', name: '霜咬山口', hint: '山口的风一年只停三天。' },
    { id: 'tidal-market-ruin', name: '潮汐市集遗址', hint: '涨潮淹没街道，退潮露出当年的摊位。' },
    { id: 'first-ember-monument', name: '初火纪念碑', hint: '据说群岛的第一簇火种就点在这里。' }
  ];

  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function normalizeLandmarks(input) {
    var source = Array.isArray(input) && input.length > 0 ? input : DEFAULT_LANDMARKS;
    var seen = {};
    var result = [];
    for (var i = 0; i < source.length; i++) {
      var item = source[i];
      if (!isPlainObject(item) || typeof item.id !== 'string' || !item.id) continue;
      if (seen[item.id]) continue;
      seen[item.id] = true;
      result.push({
        id: item.id,
        name: typeof item.name === 'string' && item.name ? item.name : item.id,
        hint: typeof item.hint === 'string' ? item.hint : ''
      });
    }
    return result.length > 0 ? result : DEFAULT_LANDMARKS.slice();
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function parseTimestamp(value) {
    if (typeof value === 'number' && isFinite(value) && value > 0) return value;
    if (typeof value === 'string' && value) {
      var parsed = Date.parse(value);
      if (isFinite(parsed) && parsed > 0) return parsed;
    }
    return null;
  }

  function formatTime(timestamp) {
    var date = new Date(timestamp);
    try {
      return date.toLocaleString('zh-CN', { hour12: false });
    } catch (err) {
      return date.toISOString().slice(0, 19).replace('T', ' ');
    }
  }

  function create(opts) {
    var options = isPlainObject(opts) ? opts : {};
    var landmarks = normalizeLandmarks(options.landmarks);
    var landmarkById = {};
    landmarks.forEach(function (landmark) { landmarkById[landmark.id] = landmark; });

    var storageKey = options.storageKey === undefined ? DEFAULT_STORAGE_KEY : options.storageKey;
    var persistenceEnabled = typeof storageKey === 'string' && storageKey.length > 0;
    var revealLockedNames = options.revealLockedNames === true;
    var title = typeof options.title === 'string' && options.title ? options.title : '探索日志';

    // unlocked: { [eventId]: { label: string, unlockedAt: number } }
    var unlocked = {};

    function storage() {
      try {
        return global.localStorage || null;
      } catch (err) {
        return null;
      }
    }

    function save() {
      if (!persistenceEnabled) return;
      var store = storage();
      if (!store) return;
      try {
        store.setItem(storageKey, JSON.stringify(serialize()));
      } catch (err) {
        /* 配额满 / 隐私模式：忽略，内存状态仍然有效 */
      }
    }

    function load() {
      if (!persistenceEnabled) return;
      var store = storage();
      if (!store) return;
      var raw = null;
      try {
        raw = store.getItem(storageKey);
      } catch (err) {
        return;
      }
      if (raw) applyData(raw);
    }

    function serialize() {
      var copy = {};
      Object.keys(unlocked).forEach(function (id) {
        copy[id] = { label: unlocked[id].label, unlockedAt: unlocked[id].unlockedAt };
      });
      return { version: SERIALIZE_VERSION, unlocked: copy };
    }

    // 校验并整体替换解锁状态；数据不合法时保持原状并返回 false。
    function applyData(data) {
      var parsed = data;
      if (typeof data === 'string') {
        try {
          parsed = JSON.parse(data);
        } catch (err) {
          return false;
        }
      }
      if (!isPlainObject(parsed) || !isPlainObject(parsed.unlocked)) return false;

      var next = {};
      Object.keys(parsed.unlocked).forEach(function (id) {
        if (!id) return;
        var entry = parsed.unlocked[id];
        // 兼容两种形态：{ label, unlockedAt } 或直接是时间戳
        var rawTime = isPlainObject(entry) ? entry.unlockedAt : entry;
        var unlockedAt = parseTimestamp(rawTime);
        if (unlockedAt === null) return;
        var label = isPlainObject(entry) && typeof entry.label === 'string' && entry.label
          ? entry.label
          : (landmarkById[id] ? landmarkById[id].name : id);
        next[id] = { label: label, unlockedAt: unlockedAt };
      });
      unlocked = next;
      return true;
    }

    function restore(data) {
      var ok = applyData(data);
      if (ok) save();
      return ok;
    }

    function has(eventId) {
      return typeof eventId === 'string' &&
        Object.prototype.hasOwnProperty.call(unlocked, eventId);
    }

    // 首次解锁返回条目副本 { id, label, unlockedAt }；已解锁或参数无效返回 null。
    function record(eventId, label) {
      if (typeof eventId !== 'string' || !eventId) return null;
      if (has(eventId)) return null;
      var resolvedLabel = typeof label === 'string' && label
        ? label
        : (landmarkById[eventId] ? landmarkById[eventId].name : eventId);
      var entry = { label: resolvedLabel, unlockedAt: Date.now() };
      unlocked[eventId] = entry;
      save();
      return { id: eventId, label: entry.label, unlockedAt: entry.unlockedAt };
    }

    // 完成率只统计预置地标；自定义事件不计入分母。
    function progress() {
      var count = 0;
      landmarks.forEach(function (landmark) {
        if (has(landmark.id)) count += 1;
      });
      var total = landmarks.length;
      var ratio = total > 0 ? count / total : 0;
      return {
        unlocked: count,
        total: total,
        ratio: ratio,
        percent: Math.round(ratio * 100)
      };
    }

    function render(el) {
      if (!el || typeof el !== 'object' || !('innerHTML' in el)) return null;
      var prog = progress();
      var html = '';
      html += '<div class="journal">';
      html += '<div class="journal-header">';
      html += '<span class="journal-title">' + escapeHtml(title) + '</span>';
      html += '<span class="journal-progress">' + prog.unlocked + ' / ' + prog.total +
        ' · ' + prog.percent + '%</span>';
      html += '</div>';
      html += '<div class="journal-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"' +
        ' aria-valuenow="' + prog.percent + '">';
      html += '<div class="journal-bar-fill" style="width:' + prog.percent + '%"></div>';
      html += '</div>';
      html += '<ul class="journal-list">';

      landmarks.forEach(function (landmark) {
        var entry = unlocked[landmark.id];
        if (entry) {
          var iso = new Date(entry.unlockedAt).toISOString();
          html += '<li class="journal-entry journal-unlocked" data-event-id="' +
            escapeHtml(landmark.id) + '">';
          html += '<span class="journal-icon" aria-hidden="true">◆</span>';
          html += '<span class="journal-name">' + escapeHtml(entry.label || landmark.name) + '</span>';
          if (landmark.hint) {
            html += '<span class="journal-hint">' + escapeHtml(landmark.hint) + '</span>';
          }
          html += '<time class="journal-time" datetime="' + iso + '">' +
            escapeHtml(formatTime(entry.unlockedAt)) + '</time>';
          html += '</li>';
        } else {
          html += '<li class="journal-entry journal-locked" data-event-id="' +
            escapeHtml(landmark.id) + '">';
          html += '<span class="journal-icon" aria-hidden="true">◇</span>';
          html += '<span class="journal-name">' +
            escapeHtml(revealLockedNames ? landmark.name : '？？？') + '</span>';
          if (landmark.hint) {
            html += '<span class="journal-hint">' + escapeHtml(landmark.hint) + '</span>';
          }
          html += '<span class="journal-time journal-time-empty">未解锁</span>';
          html += '</li>';
        }
      });

      // 预置表外的自定义事件，附在列表末尾展示。
      Object.keys(unlocked)
        .filter(function (id) { return !landmarkById[id]; })
        .sort(function (a, b) { return unlocked[a].unlockedAt - unlocked[b].unlockedAt; })
        .forEach(function (id) {
          var entry = unlocked[id];
          var iso = new Date(entry.unlockedAt).toISOString();
          html += '<li class="journal-entry journal-unlocked journal-custom" data-event-id="' +
            escapeHtml(id) + '">';
          html += '<span class="journal-icon" aria-hidden="true">◆</span>';
          html += '<span class="journal-name">' + escapeHtml(entry.label) + '</span>';
          html += '<time class="journal-time" datetime="' + iso + '">' +
            escapeHtml(formatTime(entry.unlockedAt)) + '</time>';
          html += '</li>';
        });

      html += '</ul>';
      html += '</div>';
      el.innerHTML = html;
      return el;
    }

    load();

    return {
      record: record,
      has: has,
      progress: progress,
      render: render,
      serialize: serialize,
      restore: restore
    };
  }

  global.EmberJournal = {
    create: create,
    LANDMARKS: DEFAULT_LANDMARKS.map(function (landmark) {
      return { id: landmark.id, name: landmark.name, hint: landmark.hint };
    }),
    DEFAULT_STORAGE_KEY: DEFAULT_STORAGE_KEY
  };
})(typeof window !== 'undefined' ? window : this);
