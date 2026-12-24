/*
 * ember-crafting.js — 采集 / 背包 / 合成 / 烹饪 / 商店经济。纯 JS、无外链、无依赖。
 * 用法：var ec = window.EmberCrafting.create({ seed: 42, coins: 120 });
 *   ec.gather('pine-tree'); ec.craft('iron-pickaxe'); ec.cook('grilled-fish');
 *   ec.buy('harbor-trader', 'salt', 2); ec.sell('harbor-trader', 'ember-ore');
 *   ec.render(document.getElementById('crafting-panel')); ec.serialize(); ec.restore(data);
 * Node 下可 require 独立测试（或跑 EmberCrafting.selfTest()）；localStorage 不可用时降级内存运行。
 * 所有玩法操作返回 { ok, reason?, ... }，不抛异常。
 */
(function (global) {
  'use strict';

  var SERIALIZE_VERSION = 1;
  var DEFAULT_STORAGE_KEY = 'ember-crafting-v1';
  var SKILLS = ['gathering', 'crafting', 'cooking'];
  var RARITY_ORDER = { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 4 };
  var RARITY_LABEL = { common: '普通', uncommon: '优良', rare: '稀有', epic: '史诗', legendary: '传说' };
  var CATEGORY_LABEL = {
    raw: '原料', material: '材料', ingredient: '食材', dish: '料理',
    tool: '工具', valuable: '贵重品', consumable: '消耗品'
  };

  /* 物品表：value 为基准价（余烬币），weight 单件负重，stack 单格上限，
   * perish 为保鲜秒数（0 表示不腐坏），heal/hunger 为食用效果，tool 为工具属性。 */
  var ITEMS = [
    { id: 'pine-wood', name: '松木', category: 'raw', rarity: 'common', value: 4, weight: 0.8, stack: 50, icon: '🪵', desc: '群岛松林随处可见，造东西和生火都靠它。' },
    { id: 'hardwood', name: '硬木芯', category: 'raw', rarity: 'uncommon', value: 14, weight: 1.2, stack: 30, icon: '🌳', desc: '老松树心，斧柄和弓臂的上选。' },
    { id: 'stone', name: '碎石', category: 'raw', rarity: 'common', value: 2, weight: 1.0, stack: 50, icon: '🪨', desc: '敲敲打打总能凑出一堆。' },
    { id: 'flint', name: '燧石', category: 'raw', rarity: 'uncommon', value: 9, weight: 0.4, stack: 30, icon: '◆', desc: '边缘锋利，能打火也能做箭头。' },
    { id: 'iron-ore', name: '铁矿石', category: 'raw', rarity: 'uncommon', value: 16, weight: 1.6, stack: 30, icon: '⛏', desc: '带着锈红纹路的矿石，熔炼后是铁锭。' },
    { id: 'ember-ore', name: '余烬矿', category: 'raw', rarity: 'rare', value: 55, weight: 1.4, stack: 20, icon: '🔶', desc: '摸上去微微发烫，群岛火种的碎屑。' },
    { id: 'crystal-shard', name: '晶簇碎片', category: 'valuable', rarity: 'epic', value: 140, weight: 0.5, stack: 10, icon: '💎', desc: '夜里会自己发光，商人抢着收。' },
    { id: 'fiber', name: '植物纤维', category: 'raw', rarity: 'common', value: 3, weight: 0.2, stack: 80, icon: '🌿', desc: '搓绳、编网、缝补都用得上。' },
    { id: 'herb-mint', name: '薄荷叶', category: 'ingredient', rarity: 'common', value: 5, weight: 0.1, stack: 40, icon: '🍃', perish: 1800, desc: '清凉提神，泡茶或入菜。' },
    { id: 'herb-sage', name: '鼠尾草', category: 'ingredient', rarity: 'uncommon', value: 12, weight: 0.1, stack: 40, icon: '🌱', perish: 2400, desc: '炼金与炖汤都爱用它去腥。' },
    { id: 'mushroom', name: '松茸菇', category: 'ingredient', rarity: 'uncommon', value: 15, weight: 0.3, stack: 30, icon: '🍄', perish: 1500, heal: 4, hunger: 8, desc: '雨后松林的馈赠，生吃也勉强行。' },
    { id: 'berry', name: '绯红浆果', category: 'ingredient', rarity: 'common', value: 6, weight: 0.15, stack: 40, icon: '🫐', perish: 1200, heal: 2, hunger: 6, desc: '酸甜多汁，泉边灌木上结满。' },
    { id: 'apple', name: '野苹果', category: 'ingredient', rarity: 'common', value: 5, weight: 0.25, stack: 30, icon: '🍎', perish: 3600, heal: 3, hunger: 10, desc: '个头不大，胜在脆甜。' },
    { id: 'fish', name: '银鳞鱼', category: 'ingredient', rarity: 'common', value: 11, weight: 0.6, stack: 20, icon: '🐟', perish: 900, hunger: 5, desc: '刚钓上来还蹦跶，得赶紧处理。' },
    { id: 'golden-fish', name: '金鳞锦鲤', category: 'valuable', rarity: 'epic', value: 220, weight: 0.8, stack: 5, icon: '🐠', perish: 900, desc: '传说钓到它的人整年走运。' },
    { id: 'crab', name: '潮汐蟹', category: 'ingredient', rarity: 'uncommon', value: 18, weight: 0.7, stack: 20, icon: '🦀', perish: 900, hunger: 6, desc: '退潮时在礁石缝里横行。' },
    { id: 'meat', name: '野味肉', category: 'ingredient', rarity: 'uncommon', value: 20, weight: 0.9, stack: 20, icon: '🥩', perish: 1200, hunger: 8, desc: '需要烤熟了吃，生吃闹肚子。' },
    { id: 'egg', name: '海鸟蛋', category: 'ingredient', rarity: 'common', value: 7, weight: 0.2, stack: 30, icon: '🥚', perish: 2700, hunger: 4, desc: '崖边巢里摸来的，还温热。' },
    { id: 'salt', name: '海盐', category: 'ingredient', rarity: 'common', value: 4, weight: 0.2, stack: 50, icon: '🧂', desc: '晒盐场出品，提味防腐。' },
    { id: 'wheat', name: '小麦', category: 'ingredient', rarity: 'common', value: 5, weight: 0.3, stack: 50, icon: '🌾', desc: '磨成粉就是面包的灵魂。' },
    { id: 'flour', name: '面粉', category: 'material', rarity: 'common', value: 9, weight: 0.4, stack: 40, icon: '◐', desc: '石磨慢碾，带着麦香。' },
    { id: 'rope', name: '粗绳', category: 'material', rarity: 'common', value: 8, weight: 0.4, stack: 30, icon: '〰', desc: '纤维搓成的绳，结实耐用。' },
    { id: 'plank', name: '木板', category: 'material', rarity: 'common', value: 10, weight: 1.0, stack: 40, icon: '▬', desc: '锯得整整齐齐，搭建必备。' },
    { id: 'charcoal', name: '木炭', category: 'material', rarity: 'common', value: 7, weight: 0.5, stack: 40, icon: '⬛', desc: '闷烧松木得来，炉火更旺。' },
    { id: 'iron-ingot', name: '铁锭', category: 'material', rarity: 'uncommon', value: 38, weight: 1.5, stack: 30, icon: '▭', desc: '锻打成型，泛着冷光。' },
    { id: 'ember-ingot', name: '余烬锭', category: 'material', rarity: 'rare', value: 130, weight: 1.5, stack: 20, icon: '🔥', desc: '内部像封着一小团火。' },
    { id: 'cloth', name: '粗布', category: 'material', rarity: 'common', value: 12, weight: 0.3, stack: 30, icon: '🧵', desc: '纤维织就，缝帆补衣。' },
    { id: 'glass', name: '琉璃片', category: 'material', rarity: 'uncommon', value: 26, weight: 0.6, stack: 20, icon: '◇', desc: '沙丘琉璃烧制，透亮。' },
    { id: 'stone-axe', name: '石斧', category: 'tool', rarity: 'common', value: 25, weight: 1.8, stack: 1, icon: '🪓', tool: { kind: 'axe', power: 1 }, desc: '砍树比徒手快得多。' },
    { id: 'iron-axe', name: '铁斧', category: 'tool', rarity: 'uncommon', value: 95, weight: 2.2, stack: 1, icon: '🪓', tool: { kind: 'axe', power: 2 }, desc: '一斧下去，木屑纷飞。' },
    { id: 'stone-pickaxe', name: '石镐', category: 'tool', rarity: 'common', value: 25, weight: 1.8, stack: 1, icon: '⛏', tool: { kind: 'pickaxe', power: 1 }, desc: '敲矿石的入门家伙。' },
    { id: 'iron-pickaxe', name: '铁镐', category: 'tool', rarity: 'uncommon', value: 95, weight: 2.2, stack: 1, icon: '⛏', tool: { kind: 'pickaxe', power: 2 }, desc: '连余烬矿都敲得动。' },
    { id: 'fishing-rod', name: '竹钓竿', category: 'tool', rarity: 'common', value: 30, weight: 0.9, stack: 1, icon: '🎣', tool: { kind: 'rod', power: 1 }, desc: '线是纤维搓的，钩是燧石磨的。' },
    { id: 'ember-rod', name: '余烬钓竿', category: 'tool', rarity: 'rare', value: 260, weight: 1.0, stack: 1, icon: '🎣', tool: { kind: 'rod', power: 3 }, desc: '竿梢的余烬光专引大鱼。' },
    { id: 'torch', name: '火把', category: 'consumable', rarity: 'common', value: 9, weight: 0.6, stack: 10, icon: '🔦', desc: '照亮洞穴与夜路。' },
    { id: 'bandage', name: '草药绷带', category: 'consumable', rarity: 'uncommon', value: 22, weight: 0.2, stack: 20, icon: '🩹', heal: 25, desc: '鼠尾草捣碎敷在粗布上。' },
    { id: 'healing-potion', name: '回复药剂', category: 'consumable', rarity: 'rare', value: 75, weight: 0.4, stack: 10, icon: '🧪', heal: 60, desc: '炼金台出品，苦得提神。' },
    { id: 'grilled-fish', name: '烤银鳞鱼', category: 'dish', rarity: 'common', value: 26, weight: 0.5, stack: 15, icon: '🍽', perish: 1800, heal: 12, hunger: 35, buff: { id: 'warm', label: '暖身', seconds: 180, gatherBonus: 0.1 }, desc: '盐烤到皮脆，香气四溢。' },
    { id: 'berry-pie', name: '浆果派', category: 'dish', rarity: 'uncommon', value: 42, weight: 0.6, stack: 10, icon: '🥧', perish: 2700, heal: 15, hunger: 45, buff: { id: 'sweet-tooth', label: '甜意', seconds: 240, craftBonus: 0.1 }, desc: '绯红浆果裹进酥皮里。' },
    { id: 'mushroom-stew', name: '松茸炖汤', category: 'dish', rarity: 'uncommon', value: 48, weight: 0.7, stack: 10, icon: '🍲', perish: 1800, heal: 25, hunger: 50, buff: { id: 'focused', label: '专注', seconds: 300, xpBonus: 0.2 }, desc: '慢炖出松林的香气。' },
    { id: 'crab-feast', name: '潮汐蟹宴', category: 'dish', rarity: 'rare', value: 95, weight: 1.0, stack: 8, icon: '🦀', perish: 1800, heal: 35, hunger: 70, buff: { id: 'tide-blessing', label: '潮汐祝福', seconds: 360, gatherBonus: 0.2, xpBonus: 0.1 }, desc: '整蟹清蒸，配薄荷盐。' },
    { id: 'roast-meat', name: '炭烤野味', category: 'dish', rarity: 'uncommon', value: 52, weight: 0.8, stack: 10, icon: '🍖', perish: 1800, heal: 20, hunger: 65, buff: { id: 'hearty', label: '饱足', seconds: 300, staminaBonus: 20 }, desc: '外焦里嫩，汁水丰盈。' },
    { id: 'ember-bread', name: '余烬面包', category: 'dish', rarity: 'rare', value: 68, weight: 0.5, stack: 10, icon: '🍞', perish: 3600, heal: 18, hunger: 55, buff: { id: 'ember-heart', label: '余烬之心', seconds: 420, craftBonus: 0.15, xpBonus: 0.1 }, desc: '炉膛余烬烘烤，表皮金红。' },
    { id: 'burnt-food', name: '烧糊的食物', category: 'dish', rarity: 'common', value: 1, weight: 0.5, stack: 15, icon: '⬛', perish: 900, heal: 0, hunger: 8, desc: '黑乎乎一团，勉强能垫肚子。' }
  ];

  /* 采集点：yields 为加权产出表，toolKind/toolPower 为工具门槛（徒手 power 0），
   * charges 为枯竭前可采次数，respawn 为枯竭后恢复秒数，stamina 为单次体力消耗。 */
  var GATHER_NODES = [
    { id: 'pine-tree', name: '群岛松', icon: '🌲', toolKind: 'axe', toolPower: 0, stamina: 6, charges: 5, respawn: 90, xp: 6,
      yields: [{ item: 'pine-wood', weight: 70, min: 2, max: 4 }, { item: 'fiber', weight: 20, min: 1, max: 2 }, { item: 'hardwood', weight: 10, min: 1, max: 1 }] },
    { id: 'old-pine', name: '百年老松', icon: '🌳', toolKind: 'axe', toolPower: 2, stamina: 10, charges: 3, respawn: 240, xp: 14,
      yields: [{ item: 'hardwood', weight: 55, min: 2, max: 3 }, { item: 'pine-wood', weight: 35, min: 3, max: 5 }, { item: 'mushroom', weight: 10, min: 1, max: 2 }] },
    { id: 'rock-pile', name: '碎石堆', icon: '🪨', toolKind: 'pickaxe', toolPower: 0, stamina: 5, charges: 6, respawn: 75, xp: 5,
      yields: [{ item: 'stone', weight: 75, min: 2, max: 4 }, { item: 'flint', weight: 25, min: 1, max: 2 }] },
    { id: 'iron-vein', name: '铁矿脉', icon: '⛰', toolKind: 'pickaxe', toolPower: 1, stamina: 9, charges: 4, respawn: 180, xp: 12,
      yields: [{ item: 'iron-ore', weight: 70, min: 1, max: 3 }, { item: 'stone', weight: 20, min: 1, max: 2 }, { item: 'flint', weight: 10, min: 1, max: 1 }] },
    { id: 'ember-vein', name: '余烬矿脉', icon: '🌋', toolKind: 'pickaxe', toolPower: 2, stamina: 12, charges: 3, respawn: 360, xp: 22,
      yields: [{ item: 'ember-ore', weight: 65, min: 1, max: 2 }, { item: 'iron-ore', weight: 25, min: 1, max: 2 }, { item: 'crystal-shard', weight: 10, min: 1, max: 1 }] },
    { id: 'crystal-cluster', name: '晶簇', icon: '💎', toolKind: 'pickaxe', toolPower: 2, stamina: 12, charges: 2, respawn: 600, xp: 30,
      yields: [{ item: 'crystal-shard', weight: 60, min: 1, max: 1 }, { item: 'ember-ore', weight: 40, min: 1, max: 2 }] },
    { id: 'herb-patch', name: '草药丛', icon: '🌿', toolKind: null, toolPower: 0, stamina: 3, charges: 5, respawn: 60, xp: 4,
      yields: [{ item: 'herb-mint', weight: 45, min: 1, max: 3 }, { item: 'fiber', weight: 35, min: 2, max: 4 }, { item: 'herb-sage', weight: 20, min: 1, max: 2 }] },
    { id: 'berry-bush', name: '浆果灌木', icon: '🫐', toolKind: null, toolPower: 0, stamina: 3, charges: 4, respawn: 80, xp: 4,
      yields: [{ item: 'berry', weight: 70, min: 2, max: 4 }, { item: 'apple', weight: 30, min: 1, max: 2 }] },
    { id: 'mushroom-ring', name: '松茸圈', icon: '🍄', toolKind: null, toolPower: 0, stamina: 4, charges: 3, respawn: 150, xp: 8,
      yields: [{ item: 'mushroom', weight: 80, min: 1, max: 3 }, { item: 'herb-sage', weight: 20, min: 1, max: 1 }] },
    { id: 'fishing-spot', name: '礁湖钓点', icon: '🎣', toolKind: 'rod', toolPower: 1, stamina: 5, charges: 8, respawn: 45, xp: 7,
      yields: [{ item: 'fish', weight: 78, min: 1, max: 2 }, { item: 'crab', weight: 17, min: 1, max: 1 }, { item: 'golden-fish', weight: 5, min: 1, max: 1 }] },
    { id: 'tide-pool', name: '潮汐池', icon: '🦀', toolKind: null, toolPower: 0, stamina: 4, charges: 4, respawn: 120, xp: 6,
      yields: [{ item: 'crab', weight: 55, min: 1, max: 2 }, { item: 'salt', weight: 45, min: 1, max: 3 }] },
    { id: 'wheat-field', name: '野麦田', icon: '🌾', toolKind: null, toolPower: 0, stamina: 4, charges: 6, respawn: 100, xp: 5,
      yields: [{ item: 'wheat', weight: 75, min: 2, max: 4 }, { item: 'egg', weight: 25, min: 1, max: 2 }] }
  ];

  /* 合成配方：station 为所需工作台（hand 徒手），level 为合成技能门槛。 */
  var CRAFT_RECIPES = [
    { id: 'rope', name: '搓粗绳', station: 'hand', level: 1, xp: 4, stamina: 2, output: { item: 'rope', qty: 1 }, inputs: [{ item: 'fiber', qty: 3 }] },
    { id: 'plank', name: '锯木板', station: 'hand', level: 1, xp: 4, stamina: 3, output: { item: 'plank', qty: 2 }, inputs: [{ item: 'pine-wood', qty: 1 }] },
    { id: 'stone-axe', name: '绑石斧', station: 'hand', level: 1, xp: 8, stamina: 4, output: { item: 'stone-axe', qty: 1 }, inputs: [{ item: 'stone', qty: 2 }, { item: 'pine-wood', qty: 1 }, { item: 'fiber', qty: 2 }] },
    { id: 'stone-pickaxe', name: '绑石镐', station: 'hand', level: 1, xp: 8, stamina: 4, output: { item: 'stone-pickaxe', qty: 1 }, inputs: [{ item: 'stone', qty: 3 }, { item: 'pine-wood', qty: 1 }, { item: 'fiber', qty: 2 }] },
    { id: 'fishing-rod', name: '做钓竿', station: 'hand', level: 1, xp: 8, stamina: 3, output: { item: 'fishing-rod', qty: 1 }, inputs: [{ item: 'pine-wood', qty: 2 }, { item: 'fiber', qty: 3 }, { item: 'flint', qty: 1 }] },
    { id: 'torch', name: '扎火把', station: 'hand', level: 1, xp: 3, stamina: 1, output: { item: 'torch', qty: 2 }, inputs: [{ item: 'pine-wood', qty: 1 }, { item: 'fiber', qty: 1 }] },
    { id: 'cloth', name: '织粗布', station: 'workbench', level: 2, xp: 10, stamina: 4, output: { item: 'cloth', qty: 1 }, inputs: [{ item: 'fiber', qty: 5 }] },
    { id: 'bandage', name: '制草药绷带', station: 'workbench', level: 2, xp: 10, stamina: 3, output: { item: 'bandage', qty: 1 }, inputs: [{ item: 'cloth', qty: 1 }, { item: 'herb-sage', qty: 2 }] },
    { id: 'flour', name: '磨面粉', station: 'workbench', level: 1, xp: 5, stamina: 3, output: { item: 'flour', qty: 1 }, inputs: [{ item: 'wheat', qty: 2 }] },
    { id: 'charcoal', name: '闷木炭', station: 'forge', level: 1, xp: 6, stamina: 3, output: { item: 'charcoal', qty: 3 }, inputs: [{ item: 'pine-wood', qty: 2 }] },
    { id: 'iron-ingot', name: '炼铁锭', station: 'forge', level: 2, xp: 14, stamina: 6, output: { item: 'iron-ingot', qty: 1 }, inputs: [{ item: 'iron-ore', qty: 2 }, { item: 'charcoal', qty: 1 }] },
    { id: 'ember-ingot', name: '炼余烬锭', station: 'forge', level: 4, xp: 30, stamina: 9, output: { item: 'ember-ingot', qty: 1 }, inputs: [{ item: 'ember-ore', qty: 2 }, { item: 'charcoal', qty: 2 }] },
    { id: 'iron-axe', name: '锻铁斧', station: 'forge', level: 3, xp: 24, stamina: 8, output: { item: 'iron-axe', qty: 1 }, inputs: [{ item: 'iron-ingot', qty: 2 }, { item: 'hardwood', qty: 1 }] },
    { id: 'iron-pickaxe', name: '锻铁镐', station: 'forge', level: 3, xp: 24, stamina: 8, output: { item: 'iron-pickaxe', qty: 1 }, inputs: [{ item: 'iron-ingot', qty: 2 }, { item: 'hardwood', qty: 1 }] },
    { id: 'glass', name: '烧琉璃片', station: 'forge', level: 3, xp: 18, stamina: 7, output: { item: 'glass', qty: 1 }, inputs: [{ item: 'stone', qty: 4 }, { item: 'charcoal', qty: 2 }] },
    { id: 'healing-potion', name: '调回复药剂', station: 'alchemy', level: 3, xp: 26, stamina: 6, output: { item: 'healing-potion', qty: 1 }, inputs: [{ item: 'herb-sage', qty: 3 }, { item: 'berry', qty: 2 }, { item: 'crystal-shard', qty: 1 }] },
    { id: 'ember-rod', name: '制余烬钓竿', station: 'workbench', level: 5, xp: 45, stamina: 10, output: { item: 'ember-rod', qty: 1 }, inputs: [{ item: 'hardwood', qty: 2 }, { item: 'ember-ingot', qty: 1 }, { item: 'rope', qty: 1 }] }
  ];

  /* 烹饪配方：difficulty 越高越容易烧糊，烹饪等级与专注类 buff 可抵消。 */
  var COOK_RECIPES = [
    { id: 'grilled-fish', name: '烤银鳞鱼', level: 1, xp: 8, stamina: 3, difficulty: 1, output: { item: 'grilled-fish', qty: 1 }, inputs: [{ item: 'fish', qty: 1 }, { item: 'salt', qty: 1 }] },
    { id: 'roast-meat', name: '炭烤野味', level: 1, xp: 10, stamina: 4, difficulty: 2, output: { item: 'roast-meat', qty: 1 }, inputs: [{ item: 'meat', qty: 1 }, { item: 'salt', qty: 1 }, { item: 'charcoal', qty: 1 }] },
    { id: 'berry-pie', name: '浆果派', level: 2, xp: 14, stamina: 5, difficulty: 2, output: { item: 'berry-pie', qty: 1 }, inputs: [{ item: 'berry', qty: 3 }, { item: 'flour', qty: 1 }, { item: 'egg', qty: 1 }] },
    { id: 'mushroom-stew', name: '松茸炖汤', level: 2, xp: 16, stamina: 5, difficulty: 3, output: { item: 'mushroom-stew', qty: 1 }, inputs: [{ item: 'mushroom', qty: 2 }, { item: 'herb-sage', qty: 1 }, { item: 'salt', qty: 1 }] },
    { id: 'crab-feast', name: '潮汐蟹宴', level: 3, xp: 24, stamina: 7, difficulty: 4, output: { item: 'crab-feast', qty: 1 }, inputs: [{ item: 'crab', qty: 2 }, { item: 'herb-mint', qty: 2 }, { item: 'salt', qty: 1 }] },
    { id: 'ember-bread', name: '余烬面包', level: 3, xp: 22, stamina: 6, difficulty: 3, output: { item: 'ember-bread', qty: 1 }, inputs: [{ item: 'flour', qty: 2 }, { item: 'egg', qty: 1 }, { item: 'ember-ore', qty: 1 }] }
  ];

  var STATION_LABEL = { hand: '徒手', workbench: '工作台', forge: '熔炉', alchemy: '炼金台', campfire: '篝火' };

  /* 商店：markup 为售价倍率，buyback 为收购倍率，stock 为常备货与补货间隔（秒）。
   * wants 为高价收购品类（收购倍率额外 +35%），给玩家跑商留空间。 */
  var SHOPS = [
    { id: 'harbor-trader', name: '港湾杂货商 · 老蔡', markup: 1.25, buyback: 0.55, restockSeconds: 300, wants: ['valuable'],
      stock: [{ item: 'salt', qty: 20 }, { item: 'rope', qty: 8 }, { item: 'torch', qty: 10 }, { item: 'apple', qty: 12 }, { item: 'bandage', qty: 5 }] },
    { id: 'forge-smith', name: '熔炉铁匠 · 铁花', markup: 1.4, buyback: 0.6, restockSeconds: 420, wants: ['raw'],
      stock: [{ item: 'iron-ingot', qty: 6 }, { item: 'charcoal', qty: 20 }, { item: 'stone-pickaxe', qty: 3 }, { item: 'stone-axe', qty: 3 }] },
    { id: 'herb-grandma', name: '草药婆婆', markup: 1.15, buyback: 0.5, restockSeconds: 360, wants: ['ingredient'],
      stock: [{ item: 'herb-sage', qty: 10 }, { item: 'herb-mint', qty: 14 }, { item: 'healing-potion', qty: 3 }, { item: 'wheat', qty: 16 }] }
  ];

  function isPlainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function toInt(v, fallback) { return isNum(v) ? Math.floor(v) : fallback; }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function escapeHtml(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* mulberry32：可注入种子的确定性随机，方便测试与复现掉落。 */
  function makeRng(seed) {
    var state = (toInt(seed, 1) >>> 0) || 1;
    return function () {
      state = (state + 0x6D2B79F5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(text) {
    var h = 2166136261;
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function weightedPick(rng, entries) {
    var total = 0, i;
    for (i = 0; i < entries.length; i++) total += Math.max(0, entries[i].weight || 0);
    if (total <= 0) return entries[0] || null;
    var roll = rng() * total;
    for (i = 0; i < entries.length; i++) {
      roll -= Math.max(0, entries[i].weight || 0);
      if (roll < 0) return entries[i];
    }
    return entries[entries.length - 1];
  }

  function indexById(list) {
    var map = {};
    list.forEach(function (entry) { if (entry && entry.id) map[entry.id] = entry; });
    return map;
  }

  function mergeCatalog(base, extra) {
    var map = indexById(clone(base));
    if (Array.isArray(extra)) {
      extra.forEach(function (entry) {
        if (isPlainObject(entry) && typeof entry.id === 'string' && entry.id) {
          map[entry.id] = Object.assign({}, map[entry.id] || {}, clone(entry));
        }
      });
    }
    return map;
  }

  function xpForLevel(level) { return Math.round(80 * Math.pow(level, 1.45)); }

  function create(opts) {
    var options = isPlainObject(opts) ? opts : {};
    var rng = typeof options.rng === 'function' ? options.rng : makeRng(options.seed);
    var items = mergeCatalog(ITEMS, options.items);
    var nodes = mergeCatalog(GATHER_NODES, options.nodes);
    var craftRecipes = mergeCatalog(CRAFT_RECIPES, options.craftRecipes);
    var cookRecipes = mergeCatalog(COOK_RECIPES, options.cookRecipes);
    var shops = mergeCatalog(SHOPS, options.shops);
    var storageKey = options.storageKey === undefined ? DEFAULT_STORAGE_KEY : options.storageKey;
    var persistenceEnabled = typeof storageKey === 'string' && storageKey.length > 0;
    var maxSlots = clamp(toInt(options.maxSlots, 40), 1, 500);
    var maxWeight = isNum(options.maxWeight) && options.maxWeight > 0 ? options.maxWeight : 80;

    var state = {
      coins: Math.max(0, toInt(options.coins, 60)),
      health: 100, maxHealth: 100,
      stamina: 100, maxStamina: 100,
      hunger: 100, maxHunger: 100,
      reputation: clamp(toInt(options.reputation, 0), -100, 100),
      day: Math.max(1, toInt(options.day, 1)),
      elapsed: 0,
      skills: { gathering: { level: 1, xp: 0 }, crafting: { level: 1, xp: 0 }, cooking: { level: 1, xp: 0 } },
      inventory: {},       /* itemId -> { qty, fresh }，fresh 为 0..1 新鲜度（不腐坏为 null） */
      nodeState: {},       /* nodeId -> { charges, respawnAt } */
      shopState: {},       /* shopId -> { stock: {itemId: qty}, restockAt, haggleUntil } */
      buffs: {},           /* buffId -> { label, until, gatherBonus, craftBonus, xpBonus, staminaBonus } */
      stats: { gathered: 0, crafted: 0, cooked: 0, burnt: 0, bought: 0, sold: 0, earned: 0, spent: 0, eaten: 0, spoiled: 0 }
    };
    var listeners = {};
    var renderTarget = null;
    var renderHandler = null;
    var uiView = 'bag';

    function emit(event, payload) {
      var list = listeners[event] || [];
      list.slice().forEach(function (fn) {
        try { fn(payload); } catch (err) { /* 监听器出错不拖垮玩法 */ }
      });
      if (typeof options.onChange === 'function') {
        try { options.onChange(event, payload); } catch (err) { /* 同上 */ }
      }
    }

    function on(event, fn) {
      if (typeof event !== 'string' || typeof fn !== 'function') return function () {};
      (listeners[event] = listeners[event] || []).push(fn);
      return function () {
        listeners[event] = (listeners[event] || []).filter(function (f) { return f !== fn; });
      };
    }

    function storage() {
      try { return global.localStorage || null; } catch (err) { return null; }
    }

    function save() {
      if (!persistenceEnabled) return false;
      var store = storage();
      if (!store) return false;
      try { store.setItem(storageKey, JSON.stringify(serialize())); return true; }
      catch (err) { return false; }
    }

    function load() {
      if (!persistenceEnabled) return false;
      var store = storage();
      if (!store) return false;
      try {
        var raw = store.getItem(storageKey);
        return raw ? restore(raw) : false;
      } catch (err) { return false; }
    }

    function itemDef(itemId) { return items[itemId] || null; }

    function count(itemId) {
      var entry = state.inventory[itemId];
      return entry ? entry.qty : 0;
    }

    function usedSlots() {
      var slots = 0;
      Object.keys(state.inventory).forEach(function (id) {
        var def = items[id], qty = state.inventory[id].qty;
        if (def && qty > 0) slots += Math.ceil(qty / Math.max(1, def.stack || 99));
      });
      return slots;
    }

    function totalWeight() {
      var weight = 0;
      Object.keys(state.inventory).forEach(function (id) {
        var def = items[id];
        if (def) weight += def.weight * state.inventory[id].qty;
      });
      return Math.round(weight * 100) / 100;
    }

    /* 计算最多能塞进多少件：同时受负重与格子（新堆叠才占格）约束。 */
    function capacityFor(itemId) {
      var def = items[itemId];
      if (!def) return 0;
      var byWeight = def.weight > 0 ? Math.floor((maxWeight - totalWeight()) / def.weight + 1e-9) : 9999;
      var current = count(itemId);
      var stackSize = Math.max(1, def.stack || 99);
      var roomInStacks = Math.ceil(current / stackSize) * stackSize - current;
      var freeSlots = Math.max(0, maxSlots - usedSlots());
      var bySlots = roomInStacks + freeSlots * stackSize;
      return Math.max(0, Math.min(byWeight, bySlots));
    }

    function addItem(itemId, qty, addOpts) {
      var def = items[itemId];
      qty = toInt(qty, 1);
      if (!def) return { ok: false, reason: 'unknown-item', added: 0 };
      if (qty <= 0) return { ok: false, reason: 'invalid-qty', added: 0 };
      var added = (addOpts && addOpts.force) ? qty : Math.min(qty, capacityFor(itemId));
      if (added <= 0) return { ok: false, reason: 'inventory-full', added: 0, overflow: qty };
      var entry = state.inventory[itemId] || (state.inventory[itemId] = { qty: 0, fresh: def.perish ? 1 : null });
      if (def.perish) {
        var incomingFresh = addOpts && isNum(addOpts.fresh) ? clamp(addOpts.fresh, 0, 1) : 1;
        entry.fresh = entry.qty > 0 && isNum(entry.fresh)
          ? (entry.fresh * entry.qty + incomingFresh * added) / (entry.qty + added)
          : incomingFresh;
      }
      entry.qty += added;
      emit('inventory', { action: 'add', item: itemId, qty: added });
      save();
      return { ok: true, added: added, overflow: qty - added, total: entry.qty };
    }

    function removeItem(itemId, qty) {
      qty = toInt(qty, 1);
      if (!items[itemId]) return { ok: false, reason: 'unknown-item', removed: 0 };
      if (qty <= 0) return { ok: false, reason: 'invalid-qty', removed: 0 };
      var entry = state.inventory[itemId];
      if (!entry || entry.qty < qty) {
        return { ok: false, reason: 'not-enough', removed: 0, have: entry ? entry.qty : 0 };
      }
      entry.qty -= qty;
      if (entry.qty <= 0) delete state.inventory[itemId];
      emit('inventory', { action: 'remove', item: itemId, qty: qty });
      save();
      return { ok: true, removed: qty, total: count(itemId) };
    }

    function hasItems(inputs, multiplier) {
      var missing = [];
      (inputs || []).forEach(function (input) {
        var need = input.qty * (multiplier || 1);
        var have = count(input.item);
        if (have < need) missing.push({ item: input.item, need: need, have: have });
      });
      return { ok: missing.length === 0, missing: missing };
    }

    function consumeInputs(inputs, multiplier) {
      var check = hasItems(inputs, multiplier);
      if (!check.ok) return check;
      (inputs || []).forEach(function (input) { removeItem(input.item, input.qty * (multiplier || 1)); });
      return { ok: true, missing: [] };
    }

    function inventoryList(listOpts) {
      var o = isPlainObject(listOpts) ? listOpts : {};
      var list = Object.keys(state.inventory).map(function (id) {
        var def = items[id], entry = state.inventory[id];
        return {
          id: id, name: def.name, icon: def.icon || '•', category: def.category,
          rarity: def.rarity, qty: entry.qty, fresh: entry.fresh,
          unitWeight: def.weight, totalWeight: Math.round(def.weight * entry.qty * 100) / 100,
          unitValue: def.value, totalValue: def.value * entry.qty,
          edible: !!(def.heal || def.hunger), desc: def.desc || ''
        };
      });
      if (o.category) list = list.filter(function (row) { return row.category === o.category; });
      var sort = o.sort || 'rarity';
      list.sort(function (a, b) {
        if (sort === 'name') return a.name < b.name ? -1 : 1;
        if (sort === 'qty') return b.qty - a.qty;
        if (sort === 'value') return b.totalValue - a.totalValue;
        var diff = (RARITY_ORDER[b.rarity] || 0) - (RARITY_ORDER[a.rarity] || 0);
        return diff !== 0 ? diff : (a.name < b.name ? -1 : 1);
      });
      return list;
    }

    function bestTool(kind) {
      var best = null;
      Object.keys(state.inventory).forEach(function (id) {
        var def = items[id];
        if (def && def.tool && def.tool.kind === kind && state.inventory[id].qty > 0) {
          if (!best || def.tool.power > best.power) best = { id: id, name: def.name, power: def.tool.power };
        }
      });
      return best;
    }

    function activeBuffTotals() {
      var totals = { gatherBonus: 0, craftBonus: 0, xpBonus: 0, staminaBonus: 0 };
      Object.keys(state.buffs).forEach(function (id) {
        var buff = state.buffs[id];
        if (buff.until > state.elapsed) {
          totals.gatherBonus += buff.gatherBonus || 0;
          totals.craftBonus += buff.craftBonus || 0;
          totals.xpBonus += buff.xpBonus || 0;
          totals.staminaBonus += buff.staminaBonus || 0;
        }
      });
      return totals;
    }

    function gainXp(skill, amount) {
      if (SKILLS.indexOf(skill) < 0 || !isNum(amount) || amount <= 0) return null;
      var bonus = 1 + activeBuffTotals().xpBonus;
      var gained = Math.max(1, Math.round(amount * bonus));
      var record = state.skills[skill];
      record.xp += gained;
      var leveled = 0;
      while (record.xp >= xpForLevel(record.level)) {
        record.xp -= xpForLevel(record.level);
        record.level += 1;
        leveled += 1;
      }
      if (leveled > 0) emit('level-up', { skill: skill, level: record.level });
      return { skill: skill, gained: gained, level: record.level, xp: record.xp, nextLevelXp: xpForLevel(record.level), leveled: leveled };
    }

    function spendStamina(amount) {
      if (state.stamina < amount) return false;
      state.stamina -= amount;
      return true;
    }

    function addCoins(amount) {
      amount = toInt(amount, 0);
      state.coins = Math.max(0, state.coins + amount);
      emit('coins', { coins: state.coins, delta: amount });
      save();
      return state.coins;
    }

    function nodeRuntime(nodeId) {
      var def = nodes[nodeId];
      if (!state.nodeState[nodeId]) {
        state.nodeState[nodeId] = { charges: def ? def.charges : 0, respawnAt: 0 };
      }
      return state.nodeState[nodeId];
    }

    function nodeStatus(nodeId) {
      var def = nodes[nodeId];
      if (!def) return null;
      var rt = nodeRuntime(nodeId);
      var depleted = rt.charges <= 0;
      return {
        id: nodeId, name: def.name, icon: def.icon || '•', charges: rt.charges,
        maxCharges: def.charges, depleted: depleted,
        respawnIn: depleted ? Math.max(0, Math.ceil(rt.respawnAt - state.elapsed)) : 0,
        toolKind: def.toolKind, toolPower: def.toolPower, stamina: def.stamina,
        yields: clone(def.yields)
      };
    }

    function listNodes() { return Object.keys(nodes).map(nodeStatus); }

    /* 采集：工具越好、采集等级越高，单次产量与稀有产出权重越高；
     * weather 传 'ember-rain'/'storm' 时产量打折，传 'clear' 无影响（与天气模块对齐）。 */
    function gather(nodeId, gatherOpts) {
      var def = nodes[nodeId];
      var o = isPlainObject(gatherOpts) ? gatherOpts : {};
      if (!def) return { ok: false, reason: 'unknown-node' };
      var rt = nodeRuntime(nodeId);
      if (rt.charges <= 0) {
        return { ok: false, reason: 'depleted', respawnIn: Math.max(0, Math.ceil(rt.respawnAt - state.elapsed)) };
      }
      var tool = def.toolKind ? bestTool(def.toolKind) : null;
      var power = tool ? tool.power : 0;
      if (power < def.toolPower) {
        return { ok: false, reason: 'tool-too-weak', needKind: def.toolKind, needPower: def.toolPower, havePower: power };
      }
      if (!spendStamina(def.stamina)) {
        return { ok: false, reason: 'exhausted', stamina: state.stamina, need: def.stamina };
      }
      var level = state.skills.gathering.level;
      var weatherFactor = o.weather === 'storm' ? 0.6 : (o.weather === 'ember-rain' ? 0.85 : 1);
      var bonusFactor = (1 + (level - 1) * 0.06 + Math.max(0, power - def.toolPower) * 0.15
        + activeBuffTotals().gatherBonus) * weatherFactor;
      var entries = def.yields.map(function (y) {
        var item = items[y.item];
        var rareBoost = item && (RARITY_ORDER[item.rarity] || 0) >= 2 ? 1 + (level - 1) * 0.12 : 1;
        return { item: y.item, weight: y.weight * rareBoost, min: y.min, max: y.max };
      });
      var picked = weightedPick(rng, entries);
      var span = Math.max(0, picked.max - picked.min);
      var qty = Math.max(1, Math.round((picked.min + Math.floor(rng() * (span + 1))) * bonusFactor));
      var added = addItem(picked.item, qty);
      var gained = added.added > 0 ? [{ item: picked.item, qty: added.added }] : [];
      var overflow = added.overflow || 0;
      /* 20% 概率顺带捡到第二种产出，让采集不那么单调。 */
      if (rng() < 0.2 && entries.length > 1) {
        var second = weightedPick(rng, entries.filter(function (e) { return e.item !== picked.item; }));
        if (second) {
          var secondQty = Math.max(1, Math.round(second.min * bonusFactor));
          var secondAdded = addItem(second.item, secondQty);
          if (secondAdded.added > 0) gained.push({ item: second.item, qty: secondAdded.added });
          overflow += secondAdded.overflow || 0;
        }
      }
      rt.charges -= 1;
      if (rt.charges <= 0) rt.respawnAt = state.elapsed + def.respawn;
      state.stats.gathered += gained.reduce(function (sum, g) { return sum + g.qty; }, 0);
      var xp = gainXp('gathering', def.xp);
      emit('gather', { node: nodeId, gained: gained, overflow: overflow });
      save();
      return {
        ok: true, node: nodeId, gained: gained, overflow: overflow,
        chargesLeft: rt.charges, stamina: state.stamina, xp: xp,
        tool: tool ? tool.id : null
      };
    }

    function recipeView(recipe, kind) {
      var skill = kind === 'cook' ? 'cooking' : 'crafting';
      var check = hasItems(recipe.inputs, 1);
      return {
        id: recipe.id, name: recipe.name, kind: kind,
        station: recipe.station || 'campfire',
        stationLabel: STATION_LABEL[recipe.station || 'campfire'] || recipe.station,
        level: recipe.level, levelOk: state.skills[skill].level >= recipe.level,
        stamina: recipe.stamina, xp: recipe.xp,
        inputs: recipe.inputs.map(function (input) {
          return { item: input.item, name: items[input.item] ? items[input.item].name : input.item, need: input.qty, have: count(input.item) };
        }),
        output: { item: recipe.output.item, name: items[recipe.output.item] ? items[recipe.output.item].name : recipe.output.item, qty: recipe.output.qty },
        craftable: check.ok && state.skills[skill].level >= recipe.level && state.stamina >= recipe.stamina,
        missing: check.missing
      };
    }

    function listCraftRecipes() {
      return Object.keys(craftRecipes).map(function (id) { return recipeView(craftRecipes[id], 'craft'); });
    }

    function listCookRecipes() {
      return Object.keys(cookRecipes).map(function (id) { return recipeView(cookRecipes[id], 'cook'); });
    }

    function checkRecipe(recipe, kind, qty, station) {
      var skill = kind === 'cook' ? 'cooking' : 'crafting';
      if (state.skills[skill].level < recipe.level) {
        return { ok: false, reason: 'level-too-low', needLevel: recipe.level, haveLevel: state.skills[skill].level };
      }
      var needStation = recipe.station || 'campfire';
      if (station && needStation !== 'hand' && station !== needStation) {
        return { ok: false, reason: 'wrong-station', needStation: needStation, station: station };
      }
      if (state.stamina < recipe.stamina * qty) {
        return { ok: false, reason: 'exhausted', stamina: state.stamina, need: recipe.stamina * qty };
      }
      var check = hasItems(recipe.inputs, qty);
      if (!check.ok) return { ok: false, reason: 'missing-ingredients', missing: check.missing };
      return { ok: true };
    }

    /* 合成：批量制作，craftBonus 与等级带来额外产出概率（每件独立判定，期望可控）。 */
    function craft(recipeId, qty, craftOpts) {
      var recipe = craftRecipes[recipeId];
      var o = isPlainObject(craftOpts) ? craftOpts : {};
      qty = clamp(toInt(qty, 1), 1, 99);
      if (!recipe) return { ok: false, reason: 'unknown-recipe' };
      var gate = checkRecipe(recipe, 'craft', qty, o.station);
      if (!gate.ok) return gate;
      consumeInputs(recipe.inputs, qty);
      spendStamina(recipe.stamina * qty);
      var produced = recipe.output.qty * qty;
      var bonusChance = clamp(0.05 + (state.skills.crafting.level - recipe.level) * 0.03
        + activeBuffTotals().craftBonus, 0, 0.6);
      var bonus = 0;
      for (var i = 0; i < qty; i++) if (rng() < bonusChance) bonus += 1;
      var added = addItem(recipe.output.item, produced + bonus, { force: true });
      state.stats.crafted += qty;
      var xp = gainXp('crafting', recipe.xp * qty);
      emit('craft', { recipe: recipeId, qty: qty, produced: produced, bonus: bonus });
      save();
      return { ok: true, recipe: recipeId, made: qty, produced: produced, bonus: bonus, added: added.added, xp: xp, stamina: state.stamina };
    }

    /* 烹饪：逐份判定烧糊，烧糊产出 burnt-food；难度与等级差决定概率，保底 2%。 */
    function cook(recipeId, qty, cookOpts) {
      var recipe = cookRecipes[recipeId];
      var o = isPlainObject(cookOpts) ? cookOpts : {};
      qty = clamp(toInt(qty, 1), 1, 99);
      if (!recipe) return { ok: false, reason: 'unknown-recipe' };
      var gate = checkRecipe(recipe, 'cook', qty, o.station);
      if (!gate.ok) return gate;
      consumeInputs(recipe.inputs, qty);
      spendStamina(recipe.stamina * qty);
      var burnChance = clamp(0.04 + (recipe.difficulty - state.skills.cooking.level) * 0.09
        - activeBuffTotals().craftBonus * 0.5, 0.02, 0.75);
      var success = 0, burnt = 0;
      for (var i = 0; i < qty; i++) {
        if (rng() < burnChance) burnt += 1; else success += 1;
      }
      if (success > 0) addItem(recipe.output.item, success * recipe.output.qty, { force: true });
      if (burnt > 0) addItem('burnt-food', burnt, { force: true });
      state.stats.cooked += success;
      state.stats.burnt += burnt;
      var xp = gainXp('cooking', recipe.xp * success + Math.ceil(recipe.xp / 3) * burnt);
      emit('cook', { recipe: recipeId, qty: qty, success: success, burnt: burnt });
      save();
      return { ok: true, recipe: recipeId, made: qty, success: success, burnt: burnt, burnChance: Math.round(burnChance * 1000) / 1000, xp: xp, stamina: state.stamina };
    }

    /* 食用/使用：回血回饱食，料理附带限时 buff；新鲜度低时效果打折。 */
    function useItem(itemId) {
      var def = items[itemId];
      if (!def) return { ok: false, reason: 'unknown-item' };
      if (count(itemId) <= 0) return { ok: false, reason: 'not-enough', have: 0 };
      if (!def.heal && !def.hunger && !def.buff) return { ok: false, reason: 'not-usable' };
      var entry = state.inventory[itemId];
      var freshness = isNum(entry.fresh) ? entry.fresh : 1;
      var factor = freshness < 0.25 ? 0.4 : (freshness < 0.6 ? 0.75 : 1);
      removeItem(itemId, 1);
      var healed = Math.min(state.maxHealth - state.health, Math.round((def.heal || 0) * factor));
      var fed = Math.min(state.maxHunger - state.hunger, Math.round((def.hunger || 0) * factor));
      state.health += healed;
      state.hunger += fed;
      state.stamina = clamp(state.stamina + Math.round(fed * 0.4), 0, state.maxStamina + activeBuffTotals().staminaBonus);
      var buff = null;
      if (def.buff) {
        buff = {
          id: def.buff.id, label: def.buff.label, until: state.elapsed + def.buff.seconds,
          gatherBonus: def.buff.gatherBonus || 0, craftBonus: def.buff.craftBonus || 0,
          xpBonus: def.buff.xpBonus || 0, staminaBonus: def.buff.staminaBonus || 0
        };
        state.buffs[buff.id] = buff;
      }
      state.stats.eaten += 1;
      emit('use', { item: itemId, healed: healed, fed: fed, buff: buff });
      save();
      return { ok: true, item: itemId, healed: healed, fed: fed, freshness: freshness, buff: buff, health: state.health, hunger: state.hunger };
    }

    function shopRuntime(shopId) {
      var def = shops[shopId];
      if (!state.shopState[shopId]) {
        var stock = {};
        (def ? def.stock : []).forEach(function (row) { stock[row.item] = row.qty; });
        state.shopState[shopId] = { stock: stock, restockAt: state.elapsed + (def ? def.restockSeconds : 300), haggleUntil: 0, haggleBonus: 0 };
      }
      return state.shopState[shopId];
    }

    /* 每日行情：以（天数 + 物品）为种子的确定性波动 ±18%，同一天内价格稳定，
     * 玩家可以靠「今天什么涨了」决定卖什么；声望与砍价再叠加折扣。 */
    function marketFactor(itemId) {
      var roll = makeRng(hashString(state.day + ':' + itemId))();
      return 0.82 + roll * 0.36;
    }

    function reputationFactor() { return clamp(1 - state.reputation * 0.002, 0.8, 1.2); }

    function priceQuote(shopId, itemId) {
      var shop = shops[shopId], def = items[itemId];
      if (!shop || !def) return null;
      var rt = shopRuntime(shopId);
      var haggle = rt.haggleUntil > state.elapsed ? rt.haggleBonus : 0;
      var market = marketFactor(itemId);
      var buyPrice = Math.max(1, Math.round(def.value * shop.markup * market * reputationFactor() * (1 - haggle)));
      var wanted = (shop.wants || []).indexOf(def.category) >= 0;
      var sellPrice = Math.max(1, Math.floor(def.value * shop.buyback * market * (wanted ? 1.35 : 1) * (2 - reputationFactor()) * (1 + haggle)));
      if (sellPrice >= buyPrice) sellPrice = Math.max(1, buyPrice - 1);
      return {
        shop: shopId, item: itemId, name: def.name, baseValue: def.value,
        buyPrice: buyPrice, sellPrice: sellPrice, market: Math.round(market * 1000) / 1000,
        trend: market > 1.06 ? 'up' : (market < 0.94 ? 'down' : 'flat'),
        wanted: wanted, stock: rt.stock[itemId] || 0, have: count(itemId)
      };
    }

    function shopView(shopId) {
      var shop = shops[shopId];
      if (!shop) return null;
      var rt = shopRuntime(shopId);
      return {
        id: shopId, name: shop.name, wants: (shop.wants || []).slice(),
        restockIn: Math.max(0, Math.ceil(rt.restockAt - state.elapsed)),
        haggleActive: rt.haggleUntil > state.elapsed,
        goods: Object.keys(rt.stock).filter(function (id) { return items[id]; })
          .map(function (id) { return priceQuote(shopId, id); })
      };
    }

    function listShops() { return Object.keys(shops).map(shopView); }

    function buy(shopId, itemId, qty) {
      qty = clamp(toInt(qty, 1), 1, 999);
      var quote = priceQuote(shopId, itemId);
      if (!quote) return { ok: false, reason: 'unknown-shop-or-item' };
      if (quote.stock < qty) return { ok: false, reason: 'out-of-stock', stock: quote.stock };
      var total = quote.buyPrice * qty;
      if (state.coins < total) return { ok: false, reason: 'not-enough-coins', need: total, coins: state.coins };
      if (capacityFor(itemId) < qty) return { ok: false, reason: 'inventory-full', capacity: capacityFor(itemId) };
      var rt = shopRuntime(shopId);
      rt.stock[itemId] -= qty;
      state.coins -= total;
      state.stats.bought += qty;
      state.stats.spent += total;
      addItem(itemId, qty);
      emit('buy', { shop: shopId, item: itemId, qty: qty, total: total });
      save();
      return { ok: true, shop: shopId, item: itemId, qty: qty, unitPrice: quote.buyPrice, total: total, coins: state.coins, stockLeft: rt.stock[itemId] };
    }

    function sell(shopId, itemId, qty) {
      qty = clamp(toInt(qty, 1), 1, 999);
      var quote = priceQuote(shopId, itemId);
      if (!quote) return { ok: false, reason: 'unknown-shop-or-item' };
      if (count(itemId) < qty) return { ok: false, reason: 'not-enough', have: count(itemId) };
      var entry = state.inventory[itemId];
      var freshness = entry && isNum(entry.fresh) ? entry.fresh : 1;
      var unit = Math.max(1, Math.floor(quote.sellPrice * (freshness < 0.25 ? 0.4 : freshness < 0.6 ? 0.75 : 1)));
      var total = unit * qty;
      removeItem(itemId, qty);
      state.coins += total;
      state.stats.sold += qty;
      state.stats.earned += total;
      var rt = shopRuntime(shopId);
      rt.stock[itemId] = (rt.stock[itemId] || 0) + qty;
      if (total >= 100) state.reputation = clamp(state.reputation + 1, -100, 100);
      emit('sell', { shop: shopId, item: itemId, qty: qty, total: total });
      save();
      return { ok: true, shop: shopId, item: itemId, qty: qty, unitPrice: unit, total: total, coins: state.coins, wanted: quote.wanted };
    }

    /* 砍价：成功率随声望提升，成功后 120 秒内买卖价各让 8%；失败则该店 60 秒内拒绝再谈。 */
    function haggle(shopId) {
      var shop = shops[shopId];
      if (!shop) return { ok: false, reason: 'unknown-shop' };
      var rt = shopRuntime(shopId);
      if (rt.haggleUntil > state.elapsed && rt.haggleBonus > 0) {
        return { ok: false, reason: 'already-haggled', until: rt.haggleUntil };
      }
      if (rt.haggleUntil > state.elapsed) return { ok: false, reason: 'shop-annoyed', retryIn: Math.ceil(rt.haggleUntil - state.elapsed) };
      var chance = clamp(0.35 + state.reputation * 0.004, 0.1, 0.8);
      if (rng() < chance) {
        rt.haggleBonus = 0.08;
        rt.haggleUntil = state.elapsed + 120;
        state.reputation = clamp(state.reputation + 1, -100, 100);
        emit('haggle', { shop: shopId, success: true });
        save();
        return { ok: true, shop: shopId, discount: 0.08, seconds: 120 };
      }
      rt.haggleBonus = 0;
      rt.haggleUntil = state.elapsed + 60;
      state.reputation = clamp(state.reputation - 1, -100, 100);
      emit('haggle', { shop: shopId, success: false });
      save();
      return { ok: false, reason: 'haggle-failed', retryIn: 60 };
    }

    /* 时间推进：采集点恢复、商店补货、buff 过期、食物腐坏、饱食与体力自然变化。
     * 游戏主循环每帧或每秒调用 tick(dt) 即可，dt 过大时内部按步长切分防跳变。 */
    function tick(dtSeconds) {
      var dt = isNum(dtSeconds) ? clamp(dtSeconds, 0, 86400) : 0;
      var events = { respawned: [], restocked: [], expiredBuffs: [], spoiled: [] };
      var remaining = dt;
      while (remaining > 0) {
        var step = Math.min(remaining, 10);
        remaining -= step;
        state.elapsed += step;
        Object.keys(nodes).forEach(function (nodeId) {
          var rt = nodeRuntime(nodeId);
          if (rt.charges <= 0 && state.elapsed >= rt.respawnAt) {
            rt.charges = nodes[nodeId].charges;
            if (events.respawned.indexOf(nodeId) < 0) events.respawned.push(nodeId);
          }
        });
        Object.keys(shops).forEach(function (shopId) {
          var rt = shopRuntime(shopId);
          if (state.elapsed >= rt.restockAt) {
            shops[shopId].stock.forEach(function (row) {
              rt.stock[row.item] = Math.max(rt.stock[row.item] || 0, row.qty);
            });
            rt.restockAt = state.elapsed + shops[shopId].restockSeconds;
            if (events.restocked.indexOf(shopId) < 0) events.restocked.push(shopId);
          }
        });
        Object.keys(state.buffs).forEach(function (buffId) {
          if (state.buffs[buffId].until <= state.elapsed) {
            delete state.buffs[buffId];
            if (events.expiredBuffs.indexOf(buffId) < 0) events.expiredBuffs.push(buffId);
          }
        });
        Object.keys(state.inventory).forEach(function (itemId) {
          var def = items[itemId], entry = state.inventory[itemId];
          if (!def || !def.perish || !isNum(entry.fresh)) return;
          entry.fresh -= step / def.perish;
          if (entry.fresh <= 0) {
            events.spoiled.push({ item: itemId, qty: entry.qty });
            state.stats.spoiled += entry.qty;
            delete state.inventory[itemId];
          }
        });
        state.hunger = clamp(state.hunger - step * 0.02, 0, state.maxHunger);
        var staminaCap = state.maxStamina + activeBuffTotals().staminaBonus;
        var regen = state.hunger > 20 ? step * 0.6 : step * 0.15;
        state.stamina = clamp(state.stamina + regen, 0, staminaCap);
        if (state.hunger <= 0) state.health = clamp(state.health - step * 0.05, 1, state.maxHealth);
      }
      if (dt > 0) { emit('tick', events); save(); }
      return events;
    }

    function advanceDay() {
      state.day += 1; state.stamina = state.maxStamina;
      state.hunger = clamp(state.hunger + 30, 0, state.maxHunger);
      Object.keys(state.shopState).forEach(function (id) { state.shopState[id].haggleUntil = 0; state.shopState[id].haggleBonus = 0; });
      emit('day', { day: state.day }); save();
      return { ok: true, day: state.day };
    }
    function snapshot() {
      return { coins: state.coins, day: state.day, elapsed: Math.round(state.elapsed), health: Math.round(state.health), maxHealth: state.maxHealth,
        stamina: Math.round(state.stamina), maxStamina: state.maxStamina + activeBuffTotals().staminaBonus, hunger: Math.round(state.hunger), maxHunger: state.maxHunger,
        reputation: state.reputation, slots: usedSlots(), maxSlots: maxSlots, weight: totalWeight(), maxWeight: maxWeight, skills: clone(state.skills),
        buffs: Object.keys(state.buffs).map(function (id) { return { id: id, label: state.buffs[id].label, secondsLeft: Math.max(0, Math.ceil(state.buffs[id].until - state.elapsed)) }; }),
        stats: clone(state.stats) };
    }
    function serialize() {
      return { version: SERIALIZE_VERSION, coins: state.coins, day: state.day, elapsed: state.elapsed, health: state.health, stamina: state.stamina, hunger: state.hunger,
        reputation: state.reputation, skills: clone(state.skills), inventory: clone(state.inventory), nodeState: clone(state.nodeState),
        shopState: clone(state.shopState), buffs: clone(state.buffs), stats: clone(state.stats) };
    }

    function restore(data) {
      var parsed = data;
      if (typeof data === 'string') {
        try { parsed = JSON.parse(data); } catch (err) { return false; }
      }
      if (!isPlainObject(parsed) || parsed.version !== SERIALIZE_VERSION) return false;
      state.coins = Math.max(0, toInt(parsed.coins, state.coins));
      state.day = Math.max(1, toInt(parsed.day, 1));
      state.elapsed = isNum(parsed.elapsed) ? Math.max(0, parsed.elapsed) : 0;
      state.health = clamp(isNum(parsed.health) ? parsed.health : 100, 1, state.maxHealth);
      state.stamina = clamp(isNum(parsed.stamina) ? parsed.stamina : 100, 0, state.maxStamina);
      state.hunger = clamp(isNum(parsed.hunger) ? parsed.hunger : 100, 0, state.maxHunger);
      state.reputation = clamp(toInt(parsed.reputation, 0), -100, 100);
      SKILLS.forEach(function (skill) {
        var saved = isPlainObject(parsed.skills) ? parsed.skills[skill] : null;
        if (isPlainObject(saved)) state.skills[skill] = { level: clamp(toInt(saved.level, 1), 1, 99), xp: Math.max(0, toInt(saved.xp, 0)) };
      });
      state.inventory = {};
      if (isPlainObject(parsed.inventory)) Object.keys(parsed.inventory).forEach(function (itemId) {
        var entry = parsed.inventory[itemId];
        if (!items[itemId] || !isPlainObject(entry) || toInt(entry.qty, 0) <= 0) return;
        state.inventory[itemId] = { qty: toInt(entry.qty, 0), fresh: items[itemId].perish ? clamp(isNum(entry.fresh) ? entry.fresh : 1, 0.01, 1) : null };
      });
      state.nodeState = {};
      if (isPlainObject(parsed.nodeState)) Object.keys(parsed.nodeState).forEach(function (nodeId) {
        var rt = parsed.nodeState[nodeId];
        if (nodes[nodeId] && isPlainObject(rt)) state.nodeState[nodeId] = { charges: clamp(toInt(rt.charges, nodes[nodeId].charges), 0, nodes[nodeId].charges), respawnAt: isNum(rt.respawnAt) ? rt.respawnAt : 0 };
      });
      state.shopState = {};
      if (isPlainObject(parsed.shopState)) Object.keys(parsed.shopState).forEach(function (shopId) {
        var rt = parsed.shopState[shopId];
        if (!shops[shopId] || !isPlainObject(rt)) return;
        var stock = {};
        if (isPlainObject(rt.stock)) Object.keys(rt.stock).forEach(function (itemId) { if (items[itemId]) stock[itemId] = Math.max(0, toInt(rt.stock[itemId], 0)); });
        state.shopState[shopId] = { stock: stock, restockAt: isNum(rt.restockAt) ? rt.restockAt : state.elapsed + shops[shopId].restockSeconds, haggleUntil: isNum(rt.haggleUntil) ? rt.haggleUntil : 0, haggleBonus: isNum(rt.haggleBonus) ? clamp(rt.haggleBonus, 0, 0.3) : 0 };
      });
      state.buffs = {};
      if (isPlainObject(parsed.buffs)) Object.keys(parsed.buffs).forEach(function (buffId) {
        var buff = parsed.buffs[buffId];
        if (isPlainObject(buff) && isNum(buff.until) && buff.until > state.elapsed) state.buffs[buffId] = clone(buff);
      });
      if (isPlainObject(parsed.stats)) Object.keys(state.stats).forEach(function (key) { state.stats[key] = Math.max(0, toInt(parsed.stats[key], 0)); });
      emit('restore', { day: state.day });
      return true;
    }

    function freshLabel(fresh) {
      if (!isNum(fresh)) return '';
      return fresh >= 0.75 ? '新鲜' : fresh >= 0.4 ? '尚可' : fresh >= 0.15 ? '快坏了' : '濒临腐坏';
    }
    function barHtml(label, value, max, color) {
      var pct = clamp(Math.round(value / Math.max(1, max) * 100), 0, 100);
      return '<div style="display:flex;align-items:center;gap:6px;font-size:12px;margin:2px 0"><span style="width:34px;color:#cbb">' + escapeHtml(label) + '</span>'
        + '<span style="flex:1;height:8px;background:rgba(255,255,255,.12);border-radius:4px;overflow:hidden"><span style="display:block;height:100%;width:' + pct + '%;background:' + color + '"></span></span>'
        + '<span style="width:64px;text-align:right;color:#eee">' + Math.round(value) + '/' + Math.round(max) + '</span></div>';
    }
    function buttonHtml(action, arg, label, disabled) {
      return '<button data-ec-action="' + action + '" data-ec-arg="' + escapeHtml(arg) + '"' + (disabled ? ' disabled' : '')
        + ' style="background:rgba(255,140,60,.18);color:#ffd9b0;border:1px solid rgba(255,140,60,.45);border-radius:6px;padding:3px 10px;font-size:12px;cursor:'
        + (disabled ? 'not-allowed;opacity:.45' : 'pointer') + '">' + escapeHtml(label) + '</button>';
    }
    function rowHtml(left, right) {
      return '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;border-bottom:1px solid rgba(255,255,255,.07);font-size:13px;color:#f3e9dc">'
        + '<span>' + left + '</span><span style="display:flex;gap:6px;align-items:center">' + right + '</span></div>';
    }

    function bagHtml() {
      var list = inventoryList();
      if (list.length === 0) return '<p style="color:#bfae9d;font-size:13px;padding:8px">背包空空如也，去采集点逛逛吧。</p>';
      return list.map(function (row) {
        var left = row.icon + ' <b>' + escapeHtml(row.name) + '</b> ×' + row.qty
          + ' <span style="color:#bfae9d;font-size:11px">' + (RARITY_LABEL[row.rarity] || row.rarity)
          + ' · ' + (CATEGORY_LABEL[row.category] || row.category) + ' · ' + row.totalWeight + 'kg'
          + (isNum(row.fresh) ? ' · ' + freshLabel(row.fresh) : '') + '</span>';
        var right = row.edible ? buttonHtml('use', row.id, '食用', false) : '';
        return rowHtml(left, right);
      }).join('');
    }

    function gatherHtml() {
      return listNodes().map(function (node) {
        var left = node.icon + ' <b>' + escapeHtml(node.name) + '</b>'
          + ' <span style="color:#bfae9d;font-size:11px">余量 ' + node.charges + '/' + node.maxCharges
          + ' · 体力 ' + node.stamina
          + (node.toolKind ? ' · 需' + node.toolKind + ' Lv' + node.toolPower : ' · 徒手')
          + (node.depleted ? ' · ' + node.respawnIn + 's 后恢复' : '') + '</span>';
        return rowHtml(left, buttonHtml('gather', node.id, '采集', node.depleted));
      }).join('');
    }

    function recipesHtml(kind) {
      var list = kind === 'cook' ? listCookRecipes() : listCraftRecipes();
      return list.map(function (recipe) {
        var inputs = recipe.inputs.map(function (input) {
          var color = input.have >= input.need ? '#9fd49f' : '#e08a8a';
          return '<span style="color:' + color + '">' + escapeHtml(input.name) + ' ' + input.have + '/' + input.need + '</span>';
        }).join(' + ');
        var left = '<b>' + escapeHtml(recipe.name) + '</b> → ' + escapeHtml(recipe.output.name) + ' ×' + recipe.output.qty
          + '<br><span style="font-size:11px;color:#bfae9d">' + recipe.stationLabel + ' · Lv' + recipe.level
          + ' · 体力 ' + recipe.stamina + ' · </span>' + '<span style="font-size:11px">' + inputs + '</span>';
        var action = kind === 'cook' ? 'cook' : 'craft';
        var label = kind === 'cook' ? '烹饪' : '合成';
        return rowHtml(left, buttonHtml(action, recipe.id, label, !recipe.craftable));
      }).join('');
    }

    function shopHtml() {
      return listShops().map(function (shop) {
        var head = '<div style="padding:8px 8px 2px;font-size:13px;color:#ffd9b0"><b>' + escapeHtml(shop.name) + '</b>'
          + ' <span style="color:#bfae9d;font-size:11px">' + shop.restockIn + 's 后补货'
          + (shop.haggleActive ? ' · 砍价生效中' : '') + '</span> '
          + buttonHtml('haggle', shop.id, '砍价', shop.haggleActive) + '</div>';
        var goods = shop.goods.map(function (quote) {
          var trend = quote.trend === 'up' ? '↗' : (quote.trend === 'down' ? '↘' : '→');
          var left = '<b>' + escapeHtml(quote.name) + '</b>'
            + ' <span style="color:#bfae9d;font-size:11px">库存 ' + quote.stock + ' · 你有 ' + quote.have
            + ' · 行情 ' + trend + (quote.wanted ? ' · 高价收购' : '') + '</span>';
          var right = buttonHtml('buy', shop.id + ':' + quote.item, '买 ' + quote.buyPrice + '币', quote.stock <= 0 || state.coins < quote.buyPrice)
            + buttonHtml('sell', shop.id + ':' + quote.item, '卖 ' + quote.sellPrice + '币', quote.have <= 0);
          return rowHtml(left, right);
        }).join('');
        return head + goods;
      }).join('');
    }

    function panelHtml() {
      var snap = snapshot();
      var tabs = [['bag', '背包'], ['gather', '采集'], ['craft', '合成'], ['cook', '烹饪'], ['shop', '商店']];
      var tabHtml = tabs.map(function (tab) {
        return '<button data-ec-action="tab" data-ec-arg="' + tab[0] + '" style="flex:1;padding:7px 0;color:#ffe9d2;border:1px solid rgba(255,140,60,.35);border-radius:6px;cursor:pointer;font-size:13px;background:'
          + (uiView === tab[0] ? 'rgba(255,140,60,.35)' : 'rgba(255,255,255,.06)') + '">' + tab[1] + '</button>';
      }).join('');
      var body = uiView === 'gather' ? gatherHtml() : uiView === 'craft' ? recipesHtml('craft') : uiView === 'cook' ? recipesHtml('cook') : uiView === 'shop' ? shopHtml() : bagHtml();
      var skillText = SKILLS.map(function (skill) { return (skill === 'gathering' ? '采集' : skill === 'crafting' ? '合成' : '烹饪') + ' Lv' + snap.skills[skill].level; }).join(' · ');
      var buffText = snap.buffs.length ? ' · ' + snap.buffs.map(function (b) { return b.label + ' ' + b.secondsLeft + 's'; }).join('、') : '';
      return '<div style="font-family:system-ui,sans-serif;background:rgba(24,18,14,.92);border:1px solid rgba(255,140,60,.35);border-radius:12px;padding:12px;max-width:560px;color:#f3e9dc">'
        + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px"><b style="font-size:15px">🔥 余烬工坊</b>'
        + '<span style="font-size:13px;color:#ffd9b0">🪙 ' + snap.coins + ' 余烬币 · 第 ' + snap.day + ' 天</span></div>'
        + barHtml('生命', snap.health, snap.maxHealth, '#e05a4e') + barHtml('体力', snap.stamina, snap.maxStamina, '#e8a13c') + barHtml('饱食', snap.hunger, snap.maxHunger, '#7fb069')
        + '<div style="font-size:11px;color:#bfae9d;margin:4px 0 8px">' + skillText + ' · 背包 ' + snap.slots + '/' + snap.maxSlots + ' 格 · ' + snap.weight + '/' + snap.maxWeight + 'kg · 声望 ' + snap.reputation + escapeHtml(buffText) + '</div>'
        + '<div style="display:flex;gap:6px;margin-bottom:8px">' + tabHtml + '</div><div style="max-height:380px;overflow-y:auto">' + body + '</div></div>';
    }

    function handlePanelClick(event) {
      var target = event.target;
      while (target && !(target.dataset && target.dataset.ecAction)) target = target.parentNode;
      if (!target || target.disabled) return;
      var action = target.dataset.ecAction;
      var arg = target.dataset.ecArg || '';
      if (action === 'tab') uiView = arg;
      else if (action === 'use') useItem(arg);
      else if (action === 'gather') gather(arg);
      else if (action === 'craft') craft(arg, 1);
      else if (action === 'cook') cook(arg, 1);
      else if (action === 'haggle') haggle(arg);
      else if (action === 'buy' || action === 'sell') {
        var parts = arg.split(':');
        if (action === 'buy') buy(parts[0], parts[1], 1); else sell(parts[0], parts[1], 1);
      }
      if (renderTarget) renderTarget.innerHTML = panelHtml();
    }

    function render(element, view) {
      if (!element || typeof element !== 'object') return false;
      if (view && ['bag', 'gather', 'craft', 'cook', 'shop'].indexOf(view) >= 0) uiView = view;
      if (renderTarget !== element) {
        if (renderTarget && renderHandler && renderTarget.removeEventListener) renderTarget.removeEventListener('click', renderHandler);
        renderTarget = element; renderHandler = handlePanelClick;
        if (element.addEventListener) element.addEventListener('click', renderHandler);
      }
      element.innerHTML = panelHtml();
      return true;
    }
    function destroy() {
      if (renderTarget && renderHandler && renderTarget.removeEventListener) renderTarget.removeEventListener('click', renderHandler);
      renderTarget = null; renderHandler = null; listeners = {};
    }
    if (options.loadSaved !== false) load();
    if (isPlainObject(options.startingItems)) Object.keys(options.startingItems).forEach(function (id) { addItem(id, options.startingItems[id], { force: true }); });

    return {
      gather: gather, listNodes: listNodes, nodeStatus: nodeStatus,
      addItem: addItem, removeItem: removeItem, count: count, hasItems: hasItems,
      inventoryList: inventoryList, usedSlots: usedSlots, totalWeight: totalWeight,
      capacityFor: capacityFor, bestTool: bestTool, useItem: useItem,
      craft: craft, cook: cook, listCraftRecipes: listCraftRecipes, listCookRecipes: listCookRecipes,
      buy: buy, sell: sell, haggle: haggle, priceQuote: priceQuote,
      shopView: shopView, listShops: listShops, marketFactor: marketFactor,
      tick: tick, advanceDay: advanceDay, snapshot: snapshot, gainXp: gainXp,
      addCoins: addCoins, on: on, render: render, destroy: destroy,
      serialize: serialize, restore: restore, save: save, load: load,
      itemDef: itemDef,
      catalog: function () {
        return { items: clone(items), nodes: clone(nodes), craftRecipes: clone(craftRecipes), cookRecipes: clone(cookRecipes), shops: clone(shops) };
      }
    };
  }

  function selfTest() {
    var failures = [];
    function check(name, condition) { if (!condition) failures.push(name); }
    var ec = create({ seed: 7, coins: 200, storageKey: null, loadSaved: false });
    check('gather-herb', ec.gather('herb-patch').ok);
    check('gather-tool-gate', ec.gather('iron-vein').reason === 'tool-too-weak');
    ec.addItem('fiber', 10); ec.addItem('stone', 6); ec.addItem('pine-wood', 6);
    check('craft-pickaxe', ec.craft('stone-pickaxe').ok && ec.count('stone-pickaxe') >= 1);
    check('gather-iron', ec.gather('iron-vein').ok);
    check('craft-missing', ec.craft('ember-rod').ok === false);
    ec.addItem('fish', 3); ec.addItem('salt', 3);
    var cooked = ec.cook('grilled-fish', 3);
    check('cook-fish', cooked.ok && cooked.success + cooked.burnt === 3);
    var quote = ec.priceQuote('harbor-trader', 'salt');
    check('quote-spread', quote && quote.sellPrice < quote.buyPrice);
    var coinsBefore = ec.snapshot().coins;
    check('buy-salt', ec.buy('harbor-trader', 'salt', 2).ok && ec.snapshot().coins < coinsBefore);
    ec.addItem('crystal-shard', 1);
    check('sell-crystal', ec.sell('harbor-trader', 'crystal-shard', 1).ok && ec.snapshot().coins > coinsBefore - quote.buyPrice * 2);
    check('sell-not-owned', ec.sell('harbor-trader', 'golden-fish', 1).ok === false);
    var tiny = create({ seed: 1, storageKey: null, loadSaved: false, maxWeight: 2, maxSlots: 2 });
    check('weight-cap', tiny.addItem('iron-ore', 10).added === 1);
    ec.tick(3600);
    check('tick-no-crash', ec.snapshot().elapsed >= 3600);
    var saved = JSON.stringify(ec.serialize());
    var restored = create({ seed: 9, storageKey: null, loadSaved: false });
    check('restore', restored.restore(saved) && restored.snapshot().coins === ec.snapshot().coins);
    check('restore-bad', restored.restore('{broken') === false);
    var fakeEl = { innerHTML: '', addEventListener: function () {}, removeEventListener: function () {} };
    check('render', ec.render(fakeEl, 'shop') && fakeEl.innerHTML.indexOf('余烬工坊') >= 0);
    return { passed: failures.length === 0, failures: failures, total: 15 };
  }

  var api = {
    create: create, selfTest: selfTest,
    ITEMS: clone(ITEMS), GATHER_NODES: clone(GATHER_NODES),
    CRAFT_RECIPES: clone(CRAFT_RECIPES), COOK_RECIPES: clone(COOK_RECIPES),
    SHOPS: clone(SHOPS), RARITY_LABEL: clone(RARITY_LABEL), CATEGORY_LABEL: clone(CATEGORY_LABEL)
  };
  global.EmberCrafting = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
