/**
 * Optional, decoupled display-name dictionary for common Owlbear Rodeo extensions.
 * Never affects cleanup eligibility — unknown namespaces are handled identically.
 */
const KNOWN_NAMESPACES = Object.freeze({
  'rodeo.owlbear.weather': '官方 · Weather 天气',
  'rodeo.owlbear.outliner': '官方 · Outliner 大纲',
  'rodeo.owlbear.prefabs': '官方 · Prefabs 预设',
  'rodeo.owlbear.dice': '官方 · Dice 骰子',
  'rodeo.owlbear.dynamic-fog': '官方 · Dynamic Fog 动态迷雾',
  'rodeo.owlbear.smoke': 'Smoke & Spectre',
  'com.battle-system.smoke': 'Battle System · Smoke 迷雾',
  'com.battle-system.mark': 'Battle System · Mark 状态标记',
  'com.battle-system.flip': 'Battle System · Flip 翻转',
  'com.battle-system.clash': 'Battle System · Clash 战斗',
  'com.battle-system.rumble': 'Battle System · Rumble',
  'com.owlbear-rodeo-bubbles-extension': 'Stat Bubbles 血条气泡',
  'com.initiative-tracker': 'Initiative Tracker 先攻追踪',
  'de.resident-uhlig.portals': 'Portals 传送门',
  'uk.co.davidsev.owlbear-aoe2': 'AOE2 范围模板',
  'com.tempest': 'Tempest 天气/区域',
  'com.obr-suite': '枭熊套件 (OBR Suite)',
  'com.bestiary': '怪物图鉴 (Bestiary)',
  'com.character-cards': '人物卡 (Character Cards)',
  'com.owltrackers': 'Owl Trackers 追踪器',
  'com.pretty-sordid': 'Pretty Sordid 先攻',
  'com.kenku': 'Kenku FM 音频',
  'com.colored-rings': 'Colored Rings 脚底光环',
});

export function extractNamespace(key) {
  if (typeof key !== 'string' || !key) return '(未命名)';
  const slash = key.indexOf('/');
  if (slash > 0) return key.slice(0, slash);
  return key;
}

export function describeNamespace(namespace) {
  const friendly = KNOWN_NAMESPACES[namespace];
  if (friendly) {
    return { namespace, label: friendly, known: true };
  }
  return { namespace, label: namespace, known: false };
}
