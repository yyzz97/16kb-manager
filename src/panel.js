import OBR from '@owlbear-rodeo/sdk';
import { ACTIVITY_CHANNEL, WRITE_BACK_CHECK_MS } from './constants.js';
import {
  analyzeMetadata,
  analyzeSubtree,
  simulateCleanup,
  formatBytes,
  formatPercent,
  utf8Bytes,
  entryBytes,
} from './analyzer.js';
import {
  readProtectedKeys,
  toggleProtectedKey,
  readRetiredNamespaces,
  toggleRetiredNamespace,
  listSnapshots,
  saveSnapshot,
  deleteSnapshot,
  buildExportPayload,
  parseImportPayload,
} from './storage.js';
import {
  executeMetadataCleanup,
  restoreMetadataFromSnapshot,
} from './cleaner.js';
import {
  buildSmartCleanPlan,
  evaluateSmartCleanSelection,
} from './smart-clean.js';

const dom = {
  roleBadge: document.querySelector('#role-badge'),
  btnBackups: document.querySelector('#btn-backups'),
  btnRefresh: document.querySelector('#btn-refresh'),
  quotaStrip: document.querySelector('.quota-strip'),
  smartStrip: document.querySelector('.smart-strip'),
  quotaScene: document.querySelector('#quota-scene'),
  quotaScenePct: document.querySelector('#quota-scene-pct'),
  quotaSceneBar: document.querySelector('#quota-scene-bar'),
  quotaSceneMeta: document.querySelector('#quota-scene-meta'),
  quotaRoom: document.querySelector('#quota-room'),
  quotaRoomPct: document.querySelector('#quota-room-pct'),
  quotaRoomBar: document.querySelector('#quota-room-bar'),
  quotaRoomMeta: document.querySelector('#quota-room-meta'),
  btnSmartClean: document.querySelector('#btn-smart-clean'),
  smartBtnTitle: document.querySelector('#smart-btn-title'),
  smartBtnMeta: document.querySelector('#smart-btn-meta'),
  notice: document.querySelector('#notice'),
  workspace: document.querySelector('#workspace'),
  selectionBar: document.querySelector('#selection-bar'),
  selectionCount: document.querySelector('#selection-count'),
  selectionImpact: document.querySelector('#selection-impact'),
  btnClearSelection: document.querySelector('#btn-clear-selection'),
  btnOpenClean: document.querySelector('#btn-open-clean'),
  modalBackdrop: document.querySelector('#modal-backdrop'),
  modalTitle: document.querySelector('#modal-title'),
  modalSubtitle: document.querySelector('#modal-subtitle'),
  modalClose: document.querySelector('#modal-close'),
  modalBody: document.querySelector('#modal-body'),
  modalFoot: document.querySelector('#modal-foot'),
  importFileInput: document.querySelector('#import-file-input'),
};

const SUBTREE_PAGE_SIZE = 100;
const RENDER_DEBOUNCE_MS = 150;

const state = {
  ready: false,
  busy: false,
  roomId: 'default',
  role: 'PLAYER',
  sceneReady: false,
  activeTab: 'scene', // 'scene' | 'room'
  search: '',
  filter: 'all', // 'all' | 'large' | 'empty' | 'active' | 'locked'
  sceneMeta: {},
  roomMeta: {},
  snapshotCount: 0,
  activeKeys: { scene: new Set(), room: new Set() },
  protectedKeys: { scene: new Set(), room: new Set() },
  retiredNamespaces: new Set(),
  selectedKeys: { scene: new Set(), room: new Set() },
  collapsedGroups: { scene: new Set(), room: new Set() },
  notice: null,
};

let renderTimer = null;

function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function refreshSnapshotCount() {
  state.snapshotCount = listSnapshots(state.roomId).filter(
    s => s.scope === 'scene' || s.scope === 'room',
  ).length;
}

function scheduleRenderAll(delayMs = RENDER_DEBOUNCE_MS) {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    renderTimer = null;
    renderAll();
  }, delayMs);
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'dataset') {
      for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
    } else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k in node && (k === 'checked' || k === 'disabled' || k === 'value' || k === 'type' || k === 'placeholder' || k === 'title')) {
      node[k] = v;
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function isGm() {
  return state.role === 'GM';
}

function setNotice(tone, message, actions = []) {
  state.notice = { tone, message, actions };
  renderNotice();
}

function clearNotice() {
  state.notice = null;
  renderNotice();
}

function renderNotice() {
  if (!state.notice) {
    dom.notice.hidden = true;
    dom.notice.replaceChildren();
    return;
  }
  dom.notice.hidden = false;
  dom.notice.dataset.tone = state.notice.tone;
  dom.notice.replaceChildren(
    el('div', { className: 'notice-content', text: state.notice.message }),
    el('div', { className: 'notice-actions' }, [
      ...state.notice.actions.map(act => el('button', {
        type: 'button',
        className: `btn btn-sm ${act.kind || 'btn-ghost'}`,
        text: act.label,
        disabled: state.busy,
        onClick: act.onClick,
      })),
      el('button', {
        type: 'button',
        className: 'btn btn-sm btn-ghost',
        text: '×',
        title: '关闭提示',
        onClick: clearNotice,
      }),
    ]),
  );
}

function applyTheme(theme) {
  const mode = theme?.mode === 'LIGHT' ? 'light' : 'dark';
  document.documentElement.dataset.theme = mode;
}

function formatTime(iso) {
  try {
    const d = new Date(iso);
    const pad = n => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return iso || '';
  }
}

function downloadJsonFile(filename, payload) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function openModal({ title, subtitle = '', bodyNodes = [], footNodes = [] }) {
  dom.modalTitle.textContent = title;
  dom.modalSubtitle.textContent = subtitle;
  dom.modalSubtitle.hidden = !subtitle;
  dom.modalBody.replaceChildren(...(Array.isArray(bodyNodes) ? bodyNodes : [bodyNodes]));
  dom.modalFoot.replaceChildren(...(Array.isArray(footNodes) ? footNodes : [footNodes]));
  dom.modalBackdrop.hidden = false;
}

function closeModal() {
  dom.modalBackdrop.hidden = true;
  dom.modalBody.replaceChildren();
  dom.modalFoot.replaceChildren();
}

function computeAnalyses() {
  return {
    scene: analyzeMetadata(state.sceneMeta, {
      activeKeys: state.activeKeys.scene,
      protectedKeys: state.protectedKeys.scene,
    }),
    room: analyzeMetadata(state.roomMeta, {
      activeKeys: state.activeKeys.room,
      protectedKeys: state.protectedKeys.room,
    }),
  };
}

function currentSmartPlan(analyses = null) {
  return buildSmartCleanPlan({
    sceneReady: state.sceneReady,
    sceneMeta: state.sceneMeta,
    roomMeta: state.roomMeta,
    sceneAnalysis: analyses?.scene || null,
    roomAnalysis: analyses?.room || null,
    protectedKeys: state.protectedKeys,
    activeKeys: state.activeKeys,
    retiredNamespaces: state.retiredNamespaces,
  });
}

function renderTopbarAndQuota(analyses = null) {
  const lockedForPlayer = state.ready && !isGm();
  const showRoleBadge = !state.ready || lockedForPlayer;
  dom.roleBadge.hidden = !showRoleBadge;
  dom.roleBadge.textContent = !state.ready ? '连接中' : '仅房主可用';
  dom.roleBadge.className = `pill ${!state.ready ? 'pill-muted' : 'pill-readonly'}`;

  const showGmControls = state.ready && isGm();
  dom.btnBackups.hidden = !showGmControls;
  dom.btnBackups.disabled = state.busy;
  if (showGmControls) {
    dom.btnBackups.textContent = state.snapshotCount > 0 ? `备份 (${state.snapshotCount})` : '备份';
  }

  dom.btnRefresh.hidden = lockedForPlayer;
  dom.btnRefresh.disabled = state.busy || !state.ready || lockedForPlayer;

  dom.quotaStrip.hidden = lockedForPlayer;
  dom.smartStrip.hidden = lockedForPlayer;
  if (lockedForPlayer) {
    return;
  }

  const resolved = analyses || computeAnalyses();
  const sceneAnalysis = resolved.scene;
  const roomAnalysis = resolved.room;

  if (state.sceneReady) {
    dom.quotaScenePct.textContent = formatPercent(sceneAnalysis.totalBytes);
    dom.quotaScenePct.dataset.level = sceneAnalysis.level;
    dom.quotaSceneBar.style.width = `${Math.min(100, sceneAnalysis.ratio * 100)}%`;
    dom.quotaSceneBar.dataset.level = sceneAnalysis.level;
    dom.quotaSceneMeta.textContent = `${formatBytes(sceneAnalysis.totalBytes)} / 16 KB · ${sceneAnalysis.keyCount} 键`;
  } else {
    dom.quotaScenePct.textContent = '未打开';
    dom.quotaScenePct.dataset.level = 'ok';
    dom.quotaSceneBar.style.width = '0%';
    dom.quotaSceneBar.dataset.level = 'ok';
    dom.quotaSceneMeta.textContent = '请先进入一个场景';
  }

  dom.quotaRoomPct.textContent = formatPercent(roomAnalysis.totalBytes);
  dom.quotaRoomPct.dataset.level = roomAnalysis.level;
  dom.quotaRoomBar.style.width = `${Math.min(100, roomAnalysis.ratio * 100)}%`;
  dom.quotaRoomBar.dataset.level = roomAnalysis.level;
  dom.quotaRoomMeta.textContent = `${formatBytes(roomAnalysis.totalBytes)} / 16 KB · ${roomAnalysis.keyCount} 键`;

  dom.quotaScene.classList.toggle('active', state.activeTab === 'scene');
  dom.quotaScene.setAttribute('aria-selected', String(state.activeTab === 'scene'));
  dom.quotaRoom.classList.toggle('active', state.activeTab === 'room');
  dom.quotaRoom.setAttribute('aria-selected', String(state.activeTab === 'room'));

  // Smart one-click clean button state
  if (!state.ready) {
    dom.btnSmartClean.disabled = true;
    dom.btnSmartClean.dataset.hasItems = 'false';
    dom.smartBtnMeta.textContent = '连接中…';
  } else if (!isGm()) {
    dom.btnSmartClean.disabled = true;
    dom.btnSmartClean.dataset.hasItems = 'false';
    dom.smartBtnMeta.textContent = '仅房主可用';
  } else {
    const plan = currentSmartPlan(resolved);
    const count = plan.candidates.length;
    dom.btnSmartClean.disabled = state.busy;
    dom.btnSmartClean.dataset.hasItems = String(count > 0);
    dom.smartBtnMeta.textContent = count > 0
      ? `发现 ${count} 项 · 可释放 ${formatBytes(plan.impact.totalSavedBytes)}`
      : '空间整洁 · 点击查看大项';
  }
}

function renderSelectionBar() {
  if ((state.activeTab !== 'scene' && state.activeTab !== 'room') || !isGm()) {
    dom.selectionBar.hidden = true;
    return;
  }
  const scope = state.activeTab;
  const meta = scope === 'scene' ? state.sceneMeta : state.roomMeta;
  const selected = [...state.selectedKeys[scope]].filter(k => Object.prototype.hasOwnProperty.call(meta, k));
  if (selected.length === 0) {
    dom.selectionBar.hidden = true;
    return;
  }
  const sim = simulateCleanup(meta, { deleteKeys: selected });
  dom.selectionBar.hidden = false;
  dom.selectionCount.textContent = `已选 ${selected.length} 项（${scope === 'scene' ? '场景' : '房间'}）`;
  dom.selectionImpact.textContent = `预计释放 ${formatBytes(sim.savedBytes)} → ${formatBytes(sim.afterBytes)} (${formatPercent(sim.afterBytes)})`;
  dom.btnOpenClean.disabled = state.busy;
  dom.btnClearSelection.disabled = state.busy;
}

function matchesFilter(entry) {
  const q = state.search.trim().toLowerCase();
  if (q) {
    const hay = `${entry.key} ${entry.namespace} ${entry.preview}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  if (state.filter === 'large') return entry.large;
  if (state.filter === 'empty') return entry.emptyOrFalse;
  if (state.filter === 'active') return entry.isActive;
  if (state.filter === 'locked') return entry.isProtected;
  return true;
}

function renderScopeWorkspace(scope, cachedAnalysis = null) {
  if (scope === 'scene' && !state.sceneReady) {
    dom.workspace.replaceChildren(
      el('div', { className: 'empty-state', text: '当前尚未打开场景。进入场景后会自动扫描 scene.metadata。' }),
    );
    return;
  }

  const meta = scope === 'scene' ? state.sceneMeta : state.roomMeta;
  const analysis = cachedAnalysis || analyzeMetadata(meta, {
    activeKeys: state.activeKeys[scope],
    protectedKeys: state.protectedKeys[scope],
  });

  for (const k of [...state.selectedKeys[scope]]) {
    if (!Object.prototype.hasOwnProperty.call(meta, k) || state.protectedKeys[scope].has(k)) {
      state.selectedKeys[scope].delete(k);
    }
  }

  const filters = [
    ['all', `全部 (${analysis.keyCount})`],
    ['large', '超大 (>2KB)'],
    ['empty', '空值/false'],
    ['active', '活跃'],
    ['locked', `已加锁 (${state.protectedKeys[scope].size})`],
  ];

  const groupsContainer = el('div', { className: 'card-stack' });

  const renderGroupsOnly = () => {
    const groupNodes = [];
    const visibleGroups = analysis.groups
      .map(g => ({ ...g, keys: g.keys.filter(matchesFilter) }))
      .filter(g => g.keys.length > 0);

    if (visibleGroups.length === 0) {
      groupNodes.push(el('div', {
        className: 'empty-state',
        text: analysis.keyCount === 0
          ? `当前${scope === 'scene' ? '场景' : '房间'}元数据为空（0 B）。`
          : '没有匹配当前筛选条件的条目。',
      }));
    } else {
      for (const group of visibleGroups) {
        const collapsed = state.collapsedGroups[scope].has(group.namespace) && !state.search.trim();
        const selectableInGroup = group.keys.filter(k => !k.isProtected);
        const allSelected = selectableInGroup.length > 0
          && selectableInGroup.every(k => state.selectedKeys[scope].has(k.key));
        const isRetired = state.retiredNamespaces.has(group.namespace);

        const groupCard = el('section', { className: `group-card ${collapsed ? 'collapsed' : ''}` }, [
          el('div', { className: 'group-head' }, [
            el('button', {
              type: 'button',
              className: 'group-toggle',
              onClick: () => {
                if (state.collapsedGroups[scope].has(group.namespace)) {
                  state.collapsedGroups[scope].delete(group.namespace);
                } else {
                  state.collapsedGroups[scope].add(group.namespace);
                }
                renderGroupsOnly();
              },
            }, [
              el('span', { className: 'chevron', text: '▾', 'aria-hidden': 'true' }),
              el('div', { className: 'group-title-wrap' }, [
                el('div', { className: 'group-title', text: group.label }),
                el('div', {
                  className: 'group-sub tabular',
                  text: `${group.known ? `${group.namespace} · ` : ''}${group.keys.length} 键 · 占 ${formatPercent(group.totalBytes)}${isRetired ? ' · 已标废弃' : ''}`,
                }),
              ]),
            ]),
            el('div', { className: 'group-right' }, [
              el('span', { className: 'group-size tabular', text: formatBytes(group.totalBytes) }),
              isGm() && el('button', {
                type: 'button',
                className: `btn btn-sm ${isRetired ? 'btn-danger-soft' : 'btn-ghost'}`,
                text: isRetired ? '已废弃' : '标废弃',
                title: isRetired ? '取消废弃标记' : '标记为已卸载旧扩展，以后「一键智能清理」会自动勾选清理',
                onClick: () => {
                  state.retiredNamespaces = toggleRetiredNamespace(state.roomId, group.namespace);
                  renderAll();
                },
              }),
              isGm() && selectableInGroup.length > 0 && el('button', {
                type: 'button',
                className: 'btn btn-sm btn-ghost',
                text: allSelected ? '取消组' : '选本组',
                onClick: () => {
                  for (const item of selectableInGroup) {
                    if (allSelected) state.selectedKeys[scope].delete(item.key);
                    else state.selectedKeys[scope].add(item.key);
                  }
                  renderGroupsOnly();
                  renderSelectionBar();
                },
              }),
            ]),
          ]),
          el('div', { className: 'group-body' }, [
            ...group.hints.map(hint => el('div', { className: 'group-hint', text: `⚠ ${hint}` })),
            el('div', { className: 'key-list' }, group.keys.map(entry => {
              const checked = state.selectedKeys[scope].has(entry.key);
              return el('div', { className: `key-row ${checked ? 'selected' : ''}` }, [
                isGm() && el('input', {
                  className: 'key-check',
                  type: 'checkbox',
                  checked,
                  disabled: entry.isProtected || state.busy,
                  title: entry.isProtected ? '已加锁保护，解锁后才可勾选清理' : '勾选此键以清理',
                  onChange: e => {
                    if (e.target.checked) state.selectedKeys[scope].add(entry.key);
                    else state.selectedKeys[scope].delete(entry.key);
                    renderGroupsOnly();
                    renderSelectionBar();
                  },
                }),
                el('div', { className: 'key-main' }, [
                  el('div', { className: 'key-top' }, [
                    el('span', { className: 'key-name', text: entry.key }),
                    el('span', { className: 'key-bytes tabular', text: formatBytes(entry.bytes) }),
                  ]),
                  el('div', { className: 'key-preview', text: `${entry.valueType} · ${entry.preview}` }),
                  el('div', { className: 'key-meta-row' }, [
                    el('div', { className: 'tag-list' }, [
                      isRetired && el('span', { className: 'tag tag-retired', text: '已废弃' }),
                      entry.huge && el('span', { className: 'tag tag-huge', text: '超大' }),
                      entry.isActive && el('span', { className: 'tag tag-active', text: '活跃' }),
                      entry.isFalseValue && el('span', { className: 'tag tag-warn', text: 'false' }),
                      entry.isProtected && el('span', { className: 'tag tag-lock', text: '已加锁' }),
                    ]),
                    el('div', { className: 'key-actions' }, [
                      el('button', {
                        type: 'button',
                        className: 'btn btn-sm btn-ghost',
                        text: entry.canPrune && isGm() ? '查看/裁剪' : '查看',
                        onClick: () => openSubtreeModal(scope, entry.key),
                      }),
                      el('button', {
                        type: 'button',
                        className: 'btn btn-sm btn-ghost',
                        text: entry.isProtected ? '解锁' : '加锁',
                        title: entry.isProtected ? '解除本地保护' : '加入本地保护白名单，防止误删',
                        onClick: () => {
                          state.protectedKeys[scope] = toggleProtectedKey(state.roomId, scope, entry.key);
                          if (state.protectedKeys[scope].has(entry.key)) {
                            state.selectedKeys[scope].delete(entry.key);
                          }
                          renderAll();
                        },
                      }),
                    ]),
                  ]),
                ]),
              ]);
            })),
          ]),
        ]);
        groupNodes.push(groupCard);
      }
    }
    groupsContainer.replaceChildren(...groupNodes);
  };

  const chipRow = el('div', { className: 'chip-row' });
  const renderChips = () => {
    chipRow.replaceChildren(...filters.map(([id, label]) => el('button', {
      type: 'button',
      className: `chip ${state.filter === id ? 'active' : ''}`,
      text: label,
      onClick: () => {
        state.filter = id;
        renderChips();
        renderGroupsOnly();
      },
    })));
  };

  const searchInput = el('input', {
    className: 'search-input',
    type: 'search',
    placeholder: '搜索 key、命名空间或内容摘要…',
    value: state.search,
    onInput: e => {
      state.search = e.target.value;
      renderGroupsOnly();
    },
  });

  renderChips();
  renderGroupsOnly();

  dom.workspace.replaceChildren(
    el('div', { className: 'toolbar' }, [
      el('div', { className: 'toolbar-row' }, [searchInput]),
      chipRow,
    ]),
    groupsContainer,
  );
}

function openSmartCleanModal() {
  const plan = currentSmartPlan();
  const working = plan.candidates.map(item => ({ ...item }));

  const renderModal = () => {
    const bodyNodes = [];

    if (working.length === 0) {
      bodyNodes.push(el('div', {
        className: 'simple-card',
      }, [
        el('div', { className: 'simple-card-title', text: '当前未发现可自动安全清理的垃圾项' }),
        el('div', {
          className: 'simple-card-sub',
          text: '为防止误删，自动清理仅针对：空壳键值、已标记的废弃扩展、被替换的旧扩展残留、无引用孤立封条与可重导词库缓存（且自动跳过已加锁和活跃键）。',
        }),
      ]));

      if (plan.topHeavy.length > 0) {
        bodyNodes.push(el('div', { className: 'simple-card-sub', text: '当前占用最大的条目（可点开子树精细裁剪，或在列表点「标废弃」供下次自动清理）：' }));
        bodyNodes.push(el('div', { className: 'check-list' }, plan.topHeavy.map(item => el('div', { className: 'check-row' }, [
          el('div', { className: 'key-main' }, [
            el('div', { className: 'key-top' }, [
              el('span', { className: 'key-name', text: item.key }),
              el('span', { className: 'key-bytes tabular', text: formatBytes(item.bytes) }),
            ]),
            el('div', { className: 'key-meta-row' }, [
              el('span', { className: 'pill pill-muted', text: item.scope === 'scene' ? '场景' : '房间' }),
              el('button', {
                type: 'button',
                className: 'btn btn-sm btn-ghost',
                text: item.canPrune ? '展开子树裁剪' : '查看',
                onClick: () => {
                  closeModal();
                  openSubtreeModal(item.scope, item.key);
                },
              }),
            ]),
          ]),
        ]))));
      }

      openModal({
        title: '一键智能清理',
        subtitle: '场景与房间实时体检完成',
        bodyNodes,
        footNodes: [
          el('span', { className: 'simple-card-sub', text: `已记住 ${state.retiredNamespaces.size} 个废弃扩展` }),
          el('button', { type: 'button', className: 'btn btn-primary', text: '知道了', onClick: closeModal }),
        ],
      });
      return;
    }

    const impact = evaluateSmartCleanSelection(working, {
      sceneReady: state.sceneReady,
      sceneMeta: state.sceneMeta,
      roomMeta: state.roomMeta,
    });

    bodyNodes.push(el('div', { className: 'impact-box tabular' }, [
      el('div', {}, [
        el('div', { className: 'impact-label', text: '场景释放后' }),
        el('div', {
          className: 'impact-val',
          text: impact.sceneSim ? `${formatBytes(impact.sceneSim.afterBytes)} (${formatPercent(impact.sceneSim.afterBytes)})` : '未打开',
        }),
      ]),
      el('div', {}, [
        el('div', { className: 'impact-label', text: '合计预计释放' }),
        el('div', { className: 'impact-val', style: 'color:var(--ok)', text: `-${formatBytes(impact.totalSavedBytes)}` }),
      ]),
      el('div', {}, [
        el('div', { className: 'impact-label', text: '房间释放后' }),
        el('div', {
          className: 'impact-val',
          text: `${formatBytes(impact.roomSim.afterBytes)} (${formatPercent(impact.roomSim.afterBytes)})`,
        }),
      ]),
    ]));

    bodyNodes.push(el('div', { className: 'simple-card-sub', text: '以下条目已按安全规则自动勾选（执行前会自动保存本地快照，支持一键撤销）：' }));

    bodyNodes.push(el('div', { className: 'check-list' }, working.map(item => el('label', { className: 'check-row' }, [
      el('input', {
        className: 'key-check',
        type: 'checkbox',
        checked: item.checked,
        onChange: e => {
          item.checked = e.target.checked;
          renderModal();
        },
      }),
      el('div', { className: 'key-main' }, [
        el('div', { className: 'key-top' }, [
          el('span', { className: 'key-name', text: item.key }),
          el('span', { className: 'key-bytes tabular', text: formatBytes(item.bytes) }),
        ]),
        el('div', { className: 'key-meta-row' }, [
          el('div', { className: 'tag-list' }, [
            el('span', { className: 'pill pill-muted', text: item.scope === 'scene' ? '场景' : '房间' }),
            el('span', {
              className: `tag ${item.action === 'compact' ? 'tag-authored' : 'tag-active'}`,
              text: item.action === 'compact' ? '无损瘦身' : item.action === 'prune' ? '子树裁剪' : '删除键',
            }),
          ]),
        ]),
        el('div', { className: 'simple-card-sub', style: 'margin-top:3px', text: item.reason }),
      ]),
    ]))));

    openModal({
      title: '一键智能清理',
      subtitle: `共扫描出 ${working.length} 项可安全清理条目`,
      bodyNodes,
      footNodes: [
        el('button', { type: 'button', className: 'btn btn-ghost', text: '取消', onClick: closeModal }),
        el('button', {
          type: 'button',
          className: 'btn btn-danger',
          disabled: impact.selectedCount === 0 || state.busy,
          text: impact.selectedCount > 0 ? `立即一键清理 (-${formatBytes(impact.totalSavedBytes)})` : '请至少勾选 1 项',
          onClick: async () => {
            closeModal();
            await runSmartClean(impact);
          },
        }),
      ],
    });
  };

  renderModal();
}

async function runSmartClean(impact) {
  state.busy = true;
  setNotice('warn', '正在自动备份并执行一键智能清理（含 2 秒防写回检测）…');
  renderAll();

  const undoSnapshots = [];
  let totalSaved = 0;
  const writtenBackAll = [];

  try {
    const hasSceneOps = state.sceneReady
      && (impact.sceneOps.deleteKeys.length > 0
        || Object.keys(impact.sceneOps.pruneMap).length > 0
        || Object.keys(impact.sceneOps.transformMap || {}).length > 0);
    const hasRoomOps = impact.roomOps.deleteKeys.length > 0
      || Object.keys(impact.roomOps.pruneMap).length > 0
      || Object.keys(impact.roomOps.transformMap || {}).length > 0;

    if (hasSceneOps) {
      const res = await executeMetadataCleanup(OBR, {
        scope: 'scene',
        deleteKeys: impact.sceneOps.deleteKeys,
        pruneMap: impact.sceneOps.pruneMap,
        transformMap: impact.sceneOps.transformMap,
        roomId: state.roomId,
        label: '一键智能清理前备份（场景）',
        waitMs: hasRoomOps ? 0 : WRITE_BACK_CHECK_MS,
      });
      if (res.snapshot) undoSnapshots.push(res.snapshot);
      totalSaved += res.savedBytes;
      writtenBackAll.push(...res.writtenBackKeys);
    }

    if (hasRoomOps) {
      const res = await executeMetadataCleanup(OBR, {
        scope: 'room',
        deleteKeys: impact.roomOps.deleteKeys,
        pruneMap: impact.roomOps.pruneMap,
        transformMap: impact.roomOps.transformMap,
        roomId: state.roomId,
        label: '一键智能清理前备份（房间）',
        waitMs: WRITE_BACK_CHECK_MS,
      });
      if (res.snapshot) undoSnapshots.push(res.snapshot);
      totalSaved += res.savedBytes;
      writtenBackAll.push(...res.writtenBackKeys);
    }

    // Re-check scene write-back if both scene and room ran
    if (hasSceneOps && hasRoomOps && impact.sceneOps.deleteKeys.length > 0) {
      const freshScene = (await OBR.scene.getMetadata()) || {};
      for (const k of impact.sceneOps.deleteKeys) {
        if (Object.prototype.hasOwnProperty.call(freshScene, k) && freshScene[k] !== undefined && !writtenBackAll.includes(k)) {
          writtenBackAll.push(k);
        }
      }
    }

    state.selectedKeys.scene.clear();
    state.selectedKeys.room.clear();

    const actions = undoSnapshots.length > 0
      ? [{
          label: '一键撤销',
          kind: 'btn-primary',
          onClick: async () => {
            for (const snap of undoSnapshots) {
              await runRestoreSnapshot(snap, { exact: true });
            }
          },
        }]
      : [];

    if (writtenBackAll.length > 0) {
      setNotice(
        'warn',
        `一键清理完成（释放 ${formatBytes(totalSaved)}），但以下键在 2 秒内被活跃扩展写回：${writtenBackAll.join('、')}。请先停用对应扩展再清理。`,
        actions,
      );
    } else {
      setNotice('ok', `一键智能清理完成！共释放 ${formatBytes(totalSaved)}，2 秒内无扩展写回。`, actions);
    }
  } catch (error) {
    setNotice('danger', `一键清理失败：${error?.message || String(error)}`);
  } finally {
    state.busy = false;
    await refreshAll(true);
  }
}

function openSubtreeModal(scope, key) {
  const meta = scope === 'scene' ? state.sceneMeta : state.roomMeta;
  if (!Object.prototype.hasOwnProperty.call(meta, key)) return;
  const value = meta[key];
  const subtree = analyzeSubtree(value);
  const selectedSubKeys = new Set();
  const totalKeyBytes = entryBytes(key, value);
  let viewMode = subtree.entries.length > 0 ? 'tree' : 'json';
  let subSearch = '';
  let displayLimit = SUBTREE_PAGE_SIZE;
  let deleteIfEmpty = false;

  const listWrap = el('div', { className: 'card-stack' });
  const pruneBtn = el('button', {
    type: 'button',
    className: 'btn btn-danger',
    disabled: true,
    text: '请先勾选子项',
    onClick: async () => {
      closeModal();
      await runCleanup(scope, { pruneMap: { [key]: [...selectedSubKeys] }, deleteIfEmpty });
    },
  });

  const updatePruneButton = () => {
    if (selectedSubKeys.size === 0 || state.busy) {
      pruneBtn.disabled = true;
      pruneBtn.textContent = '请先勾选子项';
      return;
    }
    const sim = simulateCleanup(meta, { pruneMap: { [key]: [...selectedSubKeys] } });
    pruneBtn.disabled = false;
    pruneBtn.textContent = `移除 ${selectedSubKeys.size} 项 (-${formatBytes(sim.savedBytes)})`;
  };

  const renderTreeListOnly = () => {
    const q = subSearch.trim().toLowerCase();
    const filtered = subtree.entries.filter(item => !q
      || `${item.label} ${item.pathKey} ${item.preview}`.toLowerCase().includes(q));

    if (filtered.length === 0) {
      listWrap.replaceChildren(el('div', { className: 'empty-state', text: '无匹配子项' }));
      return;
    }

    const visible = filtered.slice(0, displayLimit);
    const remaining = filtered.length - visible.length;
    const nodes = [
      el('div', { className: 'check-list' }, visible.map(item => {
        const checked = selectedSubKeys.has(item.pathKey);
        return el('label', { className: 'check-row' }, [
          isGm() && el('input', {
            className: 'key-check',
            type: 'checkbox',
            checked,
            onChange: e => {
              if (e.target.checked) selectedSubKeys.add(item.pathKey);
              else selectedSubKeys.delete(item.pathKey);
              updatePruneButton();
            },
          }),
          el('div', { className: 'key-main' }, [
            el('div', { className: 'key-top' }, [
              el('span', { className: 'key-name', text: item.label }),
              el('span', { className: 'key-bytes tabular', text: formatBytes(item.bytes) }),
            ]),
            el('div', { className: 'key-preview', text: `${item.valueType} · ${item.preview}` }),
            item.isAuthored && el('div', { className: 'tag-list', style: 'margin-top:4px' }, [
              el('span', { className: 'tag tag-authored', text: '检测到自制/已编辑标记，谨慎移除' }),
            ]),
          ]),
        ]);
      })),
    ];

    if (remaining > 0) {
      nodes.push(el('button', {
        type: 'button',
        className: 'btn btn-ghost',
        text: `显示更多（还有 ${remaining} 项，或直接搜索定位）`,
        onClick: () => {
          displayLimit += SUBTREE_PAGE_SIZE;
          renderTreeListOnly();
        },
      }));
    }

    listWrap.replaceChildren(...nodes);
  };

  const renderModal = () => {
    const bodyNodes = [
      el('div', { className: 'toolbar-row' }, [
        subtree.entries.length > 0 && el('button', {
          type: 'button',
          className: `btn btn-sm ${viewMode === 'tree' ? 'btn-primary' : 'btn-ghost'}`,
          text: `子项裁剪 (${subtree.count})`,
          onClick: () => { viewMode = 'tree'; renderModal(); },
        }),
        el('button', {
          type: 'button',
          className: `btn btn-sm ${viewMode === 'json' ? 'btn-primary' : 'btn-ghost'}`,
          text: '原始 JSON',
          onClick: () => { viewMode = 'json'; renderModal(); },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-sm btn-ghost',
          text: '复制 JSON',
          onClick: async () => {
            try {
              await navigator.clipboard.writeText(JSON.stringify(value, null, 2));
              setNotice('ok', `已复制 ${key} 的 JSON 到剪贴板。`);
            } catch {
              setNotice('warn', '浏览器限制了剪贴板写入，请在原始 JSON 框内手动复制。');
            }
          },
        }),
      ]),
    ];

    if (viewMode === 'json') {
      bodyNodes.push(el('pre', { className: 'code-box', text: JSON.stringify(value, null, 2) }));
    } else {
      bodyNodes.push(el('input', {
        className: 'search-input',
        type: 'search',
        placeholder: '筛选子项名称或内容…',
        value: subSearch,
        onInput: e => {
          subSearch = e.target.value;
          displayLimit = SUBTREE_PAGE_SIZE;
          renderTreeListOnly();
        },
      }));
      renderTreeListOnly();
      bodyNodes.push(listWrap);
    }

    const footNodes = [];
    if (isGm() && viewMode === 'tree') {
      updatePruneButton();
      footNodes.push(el('label', { className: 'inline-label' }, [
        el('input', {
          type: 'checkbox',
          checked: deleteIfEmpty,
          onChange: e => { deleteIfEmpty = e.target.checked; },
        }),
        '删空后同时移除该键',
      ]));
      footNodes.push(el('div', { className: 'selection-actions' }, [
        el('button', { type: 'button', className: 'btn btn-ghost', text: '关闭', onClick: closeModal }),
        pruneBtn,
      ]));
    } else {
      footNodes.push(el('span', { className: 'simple-card-sub tabular', text: `共 ${formatBytes(totalKeyBytes)}` }));
      footNodes.push(el('button', { type: 'button', className: 'btn btn-ghost', text: '关闭', onClick: closeModal }));
    }

    openModal({
      title: key,
      subtitle: `${scope === 'scene' ? '场景' : '房间'} · ${formatBytes(totalKeyBytes)} (${formatPercent(totalKeyBytes)})`,
      bodyNodes,
      footNodes,
    });
  };

  renderModal();
}

function openCleanConfirmModal(scope) {
  const meta = scope === 'scene' ? state.sceneMeta : state.roomMeta;
  const deleteKeys = [...state.selectedKeys[scope]].filter(k => Object.prototype.hasOwnProperty.call(meta, k));
  if (deleteKeys.length === 0) return;

  const sim = simulateCleanup(meta, { deleteKeys });
  const activeSelected = deleteKeys.filter(k => state.activeKeys[scope].has(k));
  const falseSelectedCount = deleteKeys.filter(k => meta[k] === false).length;

  const bodyNodes = [
    el('div', { className: 'impact-box tabular' }, [
      el('div', {}, [
        el('div', { className: 'impact-label', text: '清理前' }),
        el('div', { className: 'impact-val', text: formatBytes(sim.beforeBytes) }),
      ]),
      el('div', {}, [
        el('div', { className: 'impact-label', text: '预计释放' }),
        el('div', { className: 'impact-val', style: 'color:var(--ok)', text: `-${formatBytes(sim.savedBytes)}` }),
      ]),
      el('div', {}, [
        el('div', { className: 'impact-label', text: '清理后' }),
        el('div', { className: 'impact-val', text: `${formatBytes(sim.afterBytes)} (${formatPercent(sim.afterBytes)})` }),
      ]),
    ]),
  ];

  if (activeSelected.length > 0) {
    bodyNodes.push(el('div', {
      className: 'warn-callout',
      text: `注意：有 ${activeSelected.length} 个选中项在本次会话中发生过变化（活跃扩展数据），删除后可能被插件立刻写回。`,
    }));
  }

  if (falseSelectedCount >= 3) {
    bodyNodes.push(el('div', {
      className: 'warn-callout',
      text: `注意：你选中了 ${falseSelectedCount} 条值为 false 的键。如果某扩展用 false 表示“已删除/隐藏”，删掉它可能会导致旧条目重新显示。`,
    }));
  }

  bodyNodes.push(el('div', { className: 'simple-card-sub', text: '执行前将自动保存本地快照，写入后会等待 2 秒检测是否有扩展写回：' }));
  bodyNodes.push(el('div', { className: 'check-list' }, deleteKeys.map(k => el('div', { className: 'check-row' }, [
    el('div', { className: 'key-main' }, [
      el('div', { className: 'key-top' }, [
        el('span', { className: 'key-name', text: k }),
        el('span', { className: 'key-bytes tabular', text: formatBytes(entryBytes(k, meta[k])) }),
      ]),
    ]),
  ]))));

  openModal({
    title: `确认清理${scope === 'scene' ? '场景' : '房间'}元数据`,
    subtitle: `将移除 ${deleteKeys.length} 个顶层键`,
    bodyNodes,
    footNodes: [
      el('button', { type: 'button', className: 'btn btn-ghost', text: '取消', onClick: closeModal }),
      el('button', {
        type: 'button',
        className: 'btn btn-danger',
        text: `确认清理 (-${formatBytes(sim.savedBytes)})`,
        onClick: async () => {
          closeModal();
          await runCleanup(scope, { deleteKeys });
        },
      }),
    ],
  });
}

async function runCleanup(scope, { deleteKeys = [], pruneMap = {}, deleteIfEmpty = false }) {
  state.busy = true;
  setNotice('warn', '正在备份快照、执行清理并等待 2 秒验证写回…');
  renderAll();
  try {
    const result = await executeMetadataCleanup(OBR, {
      scope,
      deleteKeys,
      pruneMap,
      deleteIfEmpty,
      roomId: state.roomId,
      waitMs: WRITE_BACK_CHECK_MS,
    });

    if (scope === 'scene') state.sceneMeta = result.afterMeta;
    else state.roomMeta = result.afterMeta;
    state.selectedKeys[scope].clear();

    const undoAction = result.snapshot
      ? [{
          label: '一键撤销',
          kind: 'btn-primary',
          onClick: async () => {
            await runRestoreSnapshot(result.snapshot, { exact: true });
          },
        }]
      : [];

    if (result.writtenBackKeys.length > 0) {
      setNotice(
        'warn',
        `已清理（净释放 ${formatBytes(result.savedBytes)}），但以下 ${result.writtenBackKeys.length} 个键在 2 秒内被活跃扩展写回：${result.writtenBackKeys.join('、')}。请先在房间扩展设置中停用对应扩展，再回来清理。`,
        undoAction,
      );
    } else {
      setNotice(
        'ok',
        `清理完成！释放 ${formatBytes(result.savedBytes)}，当前占用 ${formatBytes(result.afterBytes)} (${formatPercent(result.afterBytes)})，2 秒内无扩展写回。`,
        undoAction,
      );
    }
  } catch (error) {
    setNotice('danger', `清理失败：${error?.message || String(error)}`);
  } finally {
    state.busy = false;
    await refreshAll(true);
  }
}

async function runRestoreSnapshot(snapshot, { keys = null, exact = false } = {}) {
  state.busy = true;
  setNotice('warn', '正在还原快照…');
  renderAll();
  try {
    const res = await restoreMetadataFromSnapshot(OBR, {
      scope: snapshot.scope,
      snapshotData: snapshot.data,
      keys,
      exact,
      roomId: state.roomId,
    });
    setNotice(
      'ok',
      `已还原 ${res.restoredKeys.length} 个键到${snapshot.scope === 'scene' ? '场景' : '房间'}，当前占用 ${formatBytes(res.afterBytes)} (${formatPercent(res.afterBytes)})。`,
    );
  } catch (error) {
    setNotice('danger', `还原失败：${error?.message || String(error)}`);
  } finally {
    state.busy = false;
    await refreshAll(true);
  }
}

function openBackupsModal() {
  const renderModal = () => {
    const snapshots = listSnapshots(state.roomId).filter(s => s.scope === 'scene' || s.scope === 'room');
    const retiredList = [...state.retiredNamespaces];
    const bodyNodes = [];

    bodyNodes.push(el('div', { className: 'simple-card' }, [
      el('div', { className: 'simple-card-title', text: '手动快照与导入 / 导出' }),
      el('div', { className: 'simple-card-sub', text: '所有快照仅保存在本机浏览器中，不占用 Owlbear 16KB 空间。' }),
      el('div', { className: 'simple-card-actions' }, [
        el('button', {
          type: 'button',
          className: 'btn btn-sm btn-ghost',
          disabled: !state.sceneReady,
          text: '备份场景',
          onClick: () => {
            saveSnapshot(state.roomId, { scope: 'scene', label: '手动备份（场景）', data: state.sceneMeta });
            refreshSnapshotCount();
            renderTopbarAndQuota();
            renderModal();
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-sm btn-ghost',
          text: '备份房间',
          onClick: () => {
            saveSnapshot(state.roomId, { scope: 'room', label: '手动备份（房间）', data: state.roomMeta });
            refreshSnapshotCount();
            renderTopbarAndQuota();
            renderModal();
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-sm btn-ghost',
          disabled: !state.sceneReady,
          text: '导出场景 JSON',
          onClick: () => {
            const payload = buildExportPayload({ scope: 'scene', roomId: state.roomId, data: state.sceneMeta });
            downloadJsonFile(`16kb-scene-backup-${Date.now()}.json`, payload);
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-sm btn-ghost',
          text: '导出房间 JSON',
          onClick: () => {
            const payload = buildExportPayload({ scope: 'room', roomId: state.roomId, data: state.roomMeta });
            downloadJsonFile(`16kb-room-backup-${Date.now()}.json`, payload);
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-sm btn-primary',
          disabled: state.busy,
          text: '导入 JSON 还原',
          onClick: () => {
            dom.importFileInput.value = '';
            dom.importFileInput.click();
          },
        }),
      ]),
    ]));

    bodyNodes.push(el('div', { className: 'simple-card' }, [
      el('div', { className: 'simple-card-title', text: `已标记的废弃扩展 (${retiredList.length})` }),
      el('div', {
        className: 'simple-card-sub',
        text: '标为废弃的旧扩展会在每次「一键智能清理」时自动勾选清理，点击标签可移出名单。',
      }),
      retiredList.length > 0 && el('div', { className: 'chip-row' }, retiredList.map(ns => el('button', {
        type: 'button',
        className: 'chip active',
        text: `${ns} ×`,
        title: '点击移出废弃扩展名单',
        onClick: () => {
          state.retiredNamespaces = toggleRetiredNamespace(state.roomId, ns);
          renderAll();
          renderModal();
        },
      }))),
    ]));

    if (snapshots.length === 0) {
      bodyNodes.push(el('div', {
        className: 'empty-state',
        text: '暂无本地快照。每次执行清理前都会自动为你生成一份回滚快照，也可点击上方按钮手动备份。',
      }));
    } else {
      bodyNodes.push(el('div', { className: 'card-stack' }, snapshots.map(snap => {
        const scopeName = snap.scope === 'scene' ? '场景' : '房间';
        return el('div', { className: 'simple-card' }, [
          el('div', { className: 'simple-card-head' }, [
            el('div', { className: 'group-title-wrap' }, [
              el('div', { className: 'simple-card-title', text: snap.label }),
              el('div', {
                className: 'simple-card-sub tabular',
                text: `${scopeName} · ${formatTime(snap.createdAt)} · ${snap.keyCount} 项 · ${formatBytes(snap.byteSize)}`,
              }),
            ]),
            el('span', { className: 'pill pill-muted', text: scopeName }),
          ]),
          el('div', { className: 'simple-card-actions' }, [
            el('button', {
              type: 'button',
              className: 'btn btn-sm btn-primary',
              disabled: state.busy || (snap.scope === 'scene' && !state.sceneReady),
              text: '按 Key 恢复',
              onClick: () => openCherryPickRestoreModal(snap, { onBack: openBackupsModal }),
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-sm btn-ghost',
              disabled: state.busy || (snap.scope === 'scene' && !state.sceneReady),
              text: '合并还原全部',
              onClick: async () => {
                closeModal();
                await runRestoreSnapshot(snap, { exact: false });
              },
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-sm btn-ghost',
              text: '下载 JSON',
              onClick: () => {
                const payload = buildExportPayload({ scope: snap.scope, roomId: state.roomId, data: snap.data });
                downloadJsonFile(`16kb-${snap.scope}-${snap.id}.json`, payload);
              },
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-sm btn-danger-soft',
              text: '删除',
              onClick: () => {
                deleteSnapshot(state.roomId, snap.id);
                refreshSnapshotCount();
                renderTopbarAndQuota();
                renderModal();
              },
            }),
          ]),
        ]);
      })));
    }

    openModal({
      title: '备份与恢复',
      subtitle: `本地快照 ${snapshots.length} 份 · 废弃扩展 ${retiredList.length} 个`,
      bodyNodes,
      footNodes: [
        el('span', { className: 'simple-card-sub', text: '关闭后保留当前列表筛选与勾选' }),
        el('button', { type: 'button', className: 'btn btn-ghost', text: '关闭', onClick: closeModal }),
      ],
    });
  };

  renderModal();
}

function openCherryPickRestoreModal(snapshot, { allowScopeChoice = false, onBack = null } = {}) {
  let targetScope = snapshot.scope || (state.sceneReady ? 'scene' : 'room');
  const allKeys = Object.keys(snapshot.data).sort((a, b) => entryBytes(b, snapshot.data[b]) - entryBytes(a, snapshot.data[a]));
  const selected = new Set(allKeys);

  const renderModal = () => {
    const bodyNodes = [];
    if (allowScopeChoice) {
      bodyNodes.push(el('div', { className: 'toolbar-row' }, [
        el('span', { className: 'simple-card-sub', text: '还原目标：' }),
        el('button', {
          type: 'button',
          className: `btn btn-sm ${targetScope === 'scene' ? 'btn-primary' : 'btn-ghost'}`,
          disabled: !state.sceneReady,
          text: '当前场景 (scene)',
          onClick: () => { targetScope = 'scene'; renderModal(); },
        }),
        el('button', {
          type: 'button',
          className: `btn btn-sm ${targetScope === 'room' ? 'btn-primary' : 'btn-ghost'}`,
          text: '当前房间 (room)',
          onClick: () => { targetScope = 'room'; renderModal(); },
        }),
      ]));
    }

    bodyNodes.push(el('div', { className: 'toolbar-row' }, [
      el('button', {
        type: 'button',
        className: 'btn btn-sm btn-ghost',
        text: '全选',
        onClick: () => { for (const k of allKeys) selected.add(k); renderModal(); },
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-sm btn-ghost',
        text: '全不选',
        onClick: () => { selected.clear(); renderModal(); },
      }),
      el('span', { className: 'simple-card-sub tabular', text: `已选 ${selected.size} / ${allKeys.length} 键` }),
    ]));

    bodyNodes.push(el('div', { className: 'check-list' }, allKeys.map(k => el('label', { className: 'check-row' }, [
      el('input', {
        className: 'key-check',
        type: 'checkbox',
        checked: selected.has(k),
        onChange: e => {
          if (e.target.checked) selected.add(k);
          else selected.delete(k);
          renderModal();
        },
      }),
      el('div', { className: 'key-main' }, [
        el('div', { className: 'key-top' }, [
          el('span', { className: 'key-name', text: k }),
          el('span', { className: 'key-bytes tabular', text: formatBytes(entryBytes(k, snapshot.data[k])) }),
        ]),
      ]),
    ]))));

    const restoreBytes = utf8Bytes(Object.fromEntries([...selected].map(k => [k, snapshot.data[k]])));
    openModal({
      title: allowScopeChoice ? '选择要导入还原的键' : '按 Key 精准恢复',
      subtitle: `${snapshot.label || '备份文件'} · 所选约 ${formatBytes(restoreBytes)}`,
      bodyNodes,
      footNodes: [
        el('button', {
          type: 'button',
          className: 'btn btn-ghost',
          text: onBack ? '返回备份' : '取消',
          onClick: onBack || closeModal,
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          disabled: selected.size === 0 || state.busy,
          text: `还原所选 ${selected.size} 键`,
          onClick: async () => {
            closeModal();
            await runRestoreSnapshot({ ...snapshot, scope: targetScope }, { keys: [...selected], exact: false });
          },
        }),
      ],
    });
  };

  renderModal();
}

function renderWorkspace(analyses = null) {
  if (!state.ready) {
    dom.workspace.replaceChildren(el('div', { className: 'empty-state', text: '正在连接 Owlbear Rodeo 房间…' }));
    return;
  }
  if (!isGm()) {
    dom.workspace.replaceChildren(
      el('div', { className: 'gm-gate' }, [
        el('div', { className: 'gm-gate-icon', text: 'GM', 'aria-hidden': 'true' }),
        el('div', { className: 'gm-gate-title', text: '仅限房主（GM）使用' }),
        el('p', {
          className: 'gm-gate-desc',
          text: '16KB 管理器用于房主检查和清理房间与场景的底层元数据。为保护房主敏感数据（如怪物图鉴与隐藏配置），玩家端不读取也不展示任何元数据。',
        }),
      ]),
    );
    return;
  }
  if (state.activeTab === 'scene') renderScopeWorkspace('scene', analyses?.scene || null);
  else renderScopeWorkspace('room', analyses?.room || null);
}

function renderAll() {
  clearTimeout(renderTimer);
  renderTimer = null;
  const analyses = state.ready && isGm() ? computeAnalyses() : null;
  renderTopbarAndQuota(analyses);
  renderNotice();
  renderWorkspace(analyses);
  renderSelectionBar();
}

async function refreshAll(silent = false) {
  if (!state.ready) return;
  try {
    const role = await OBR.player.getRole();
    state.role = role;
    if (role !== 'GM') {
      state.sceneReady = false;
      state.sceneMeta = {};
      state.roomMeta = {};
      state.selectedKeys.scene.clear();
      state.selectedKeys.room.clear();
      closeModal();
      clearNotice();
      renderAll();
      return;
    }

    refreshSnapshotCount();
    const [ready, roomMeta] = await Promise.all([
      OBR.scene.isReady(),
      OBR.room.getMetadata(),
    ]);
    state.sceneReady = ready;
    state.roomMeta = roomMeta || {};
    state.sceneMeta = ready ? ((await OBR.scene.getMetadata()) || {}) : {};
    if (!silent) clearNotice();
  } catch (error) {
    setNotice('danger', `读取房间数据失败：${error?.message || String(error)}`);
  }
  renderAll();
}

function switchTab(tab) {
  state.activeTab = tab;
  state.search = '';
  state.filter = 'all';
  renderAll();
}

dom.btnRefresh.addEventListener('click', () => { void refreshAll(false); });
dom.btnBackups.addEventListener('click', () => {
  if (state.ready && isGm() && !state.busy) openBackupsModal();
});
dom.quotaScene.addEventListener('click', () => switchTab('scene'));
dom.quotaRoom.addEventListener('click', () => switchTab('room'));
dom.btnSmartClean.addEventListener('click', async () => {
  if (!state.ready || !isGm() || state.busy) return;
  await refreshAll(true);
  if (isGm() && !state.busy) openSmartCleanModal();
});
dom.btnClearSelection.addEventListener('click', () => {
  if (state.activeTab === 'scene' || state.activeTab === 'room') {
    state.selectedKeys[state.activeTab].clear();
    renderAll();
  }
});
dom.btnOpenClean.addEventListener('click', () => {
  if (state.activeTab === 'scene' || state.activeTab === 'room') {
    openCleanConfirmModal(state.activeTab);
  }
});
dom.modalClose.addEventListener('click', closeModal);
dom.modalBackdrop.addEventListener('click', e => {
  if (e.target === dom.modalBackdrop) closeModal();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !dom.modalBackdrop.hidden) closeModal();
});
dom.importFileInput.addEventListener('change', async () => {
  const file = dom.importFileInput.files?.[0];
  if (!file) return;
  try {
    const raw = await file.text();
    const imported = parseImportPayload(raw);
    openCherryPickRestoreModal(
      { scope: imported.scope === 'scene' || imported.scope === 'room' ? imported.scope : null, label: file.name, data: imported.data },
      { allowScopeChoice: true },
    );
  } catch (error) {
    setNotice('danger', `导入失败：${error?.message || String(error)}`);
  }
});

OBR.onReady(async () => {
  try {
    state.roomId = OBR.room.id || 'default';
    state.protectedKeys.scene = readProtectedKeys(state.roomId, 'scene');
    state.protectedKeys.room = readProtectedKeys(state.roomId, 'room');
    state.retiredNamespaces = readRetiredNamespaces(state.roomId);
    refreshSnapshotCount();
    state.ready = true;

    const theme = await OBR.theme.getTheme().catch(() => null);
    if (theme) applyTheme(theme);

    OBR.theme.onChange(nextTheme => applyTheme(nextTheme));
    OBR.player.onChange(player => {
      if (player.role !== state.role) {
        state.role = player.role;
        void refreshAll(true);
      }
    });
    OBR.scene.onReadyChange(() => {
      if (!isGm()) return;
      void refreshAll(true);
    });
    OBR.scene.onMetadataChange(meta => {
      if (!isGm() || !state.sceneReady || state.busy) return;
      state.sceneMeta = meta || {};
      scheduleRenderAll();
    });
    OBR.room.onMetadataChange(meta => {
      if (!isGm() || state.busy) return;
      state.roomMeta = meta || {};
      scheduleRenderAll();
    });
    OBR.broadcast.onMessage(ACTIVITY_CHANNEL, ({ data }) => {
      if (data?.kind !== 'activity-state') return;
      const nextScene = new Set(Array.isArray(data.sceneKeys) ? data.sceneKeys : []);
      const nextRoom = new Set(Array.isArray(data.roomKeys) ? data.roomKeys : []);
      if (setsEqual(state.activeKeys.scene, nextScene) && setsEqual(state.activeKeys.room, nextRoom)) {
        return;
      }
      state.activeKeys.scene = nextScene;
      state.activeKeys.room = nextRoom;
      scheduleRenderAll();
    });

    void OBR.broadcast.sendMessage(ACTIVITY_CHANNEL, { request: 'activity' }, { destination: 'LOCAL' }).catch(() => {});
    await refreshAll(true);
  } catch (error) {
    setNotice('danger', `初始化失败：${error?.message || String(error)}`);
    renderAll();
  }
});
