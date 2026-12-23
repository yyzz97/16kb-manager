import OBR from '@owlbear-rodeo/sdk';
import { LIMIT_BYTES, ACTIVITY_CHANNEL, WRITE_BACK_CHECK_MS } from './constants.js';
import {
  analyzeMetadata,
  analyzeSubtree,
  analyzeItemsMetadata,
  simulateCleanup,
  formatBytes,
  formatPercent,
  utf8Bytes,
  entryBytes,
} from './analyzer.js';
import {
  readProtectedKeys,
  toggleProtectedKey,
  listSnapshots,
  saveSnapshot,
  deleteSnapshot,
  buildExportPayload,
  parseImportPayload,
} from './storage.js';
import {
  executeMetadataCleanup,
  restoreMetadataFromSnapshot,
  executeItemsMetadataCleanup,
  restoreItemsFromSnapshot,
} from './cleaner.js';

const dom = {
  roleBadge: document.querySelector('#role-badge'),
  btnRefresh: document.querySelector('#btn-refresh'),
  quotaScene: document.querySelector('#quota-scene'),
  quotaScenePct: document.querySelector('#quota-scene-pct'),
  quotaSceneBar: document.querySelector('#quota-scene-bar'),
  quotaSceneMeta: document.querySelector('#quota-scene-meta'),
  quotaRoom: document.querySelector('#quota-room'),
  quotaRoomPct: document.querySelector('#quota-room-pct'),
  quotaRoomBar: document.querySelector('#quota-room-bar'),
  quotaRoomMeta: document.querySelector('#quota-room-meta'),
  tabs: [...document.querySelectorAll('.tab')],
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

const state = {
  ready: false,
  busy: false,
  roomId: 'default',
  role: 'PLAYER',
  sceneReady: false,
  activeTab: 'scene', // 'scene' | 'room' | 'items' | 'backups'
  itemsSubTab: 'namespaces', // 'namespaces' | 'heavy'
  itemsSelectedOnly: false,
  search: '',
  filter: 'all', // 'all' | 'large' | 'empty' | 'active' | 'locked'
  sceneMeta: {},
  roomMeta: {},
  items: [],
  selectedItemIds: [],
  activeKeys: { scene: new Set(), room: new Set() },
  protectedKeys: { scene: new Set(), room: new Set() },
  selectedKeys: { scene: new Set(), room: new Set() },
  collapsedGroups: { scene: new Set(), room: new Set() },
  notice: null,
};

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

function renderTopbarAndQuota() {
  dom.roleBadge.textContent = !state.ready ? '连接中' : isGm() ? 'GM 房主' : '玩家只读';
  dom.roleBadge.className = `pill ${!state.ready ? 'pill-muted' : isGm() ? 'pill-gm' : 'pill-readonly'}`;
  dom.btnRefresh.disabled = state.busy || !state.ready;

  const sceneAnalysis = analyzeMetadata(state.sceneMeta, {
    activeKeys: state.activeKeys.scene,
    protectedKeys: state.protectedKeys.scene,
  });
  const roomAnalysis = analyzeMetadata(state.roomMeta, {
    activeKeys: state.activeKeys.room,
    protectedKeys: state.protectedKeys.room,
  });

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
  dom.quotaRoom.classList.toggle('active', state.activeTab === 'room');

  for (const tabBtn of dom.tabs) {
    const active = tabBtn.dataset.tab === state.activeTab;
    tabBtn.classList.toggle('active', active);
    tabBtn.setAttribute('aria-selected', String(active));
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

function renderScopeWorkspace(scope) {
  if (scope === 'scene' && !state.sceneReady) {
    dom.workspace.replaceChildren(
      el('div', { className: 'empty-state', text: '当前尚未打开场景。进入场景后会自动扫描 scene.metadata。' }),
    );
    return;
  }

  const meta = scope === 'scene' ? state.sceneMeta : state.roomMeta;
  const analysis = analyzeMetadata(meta, {
    activeKeys: state.activeKeys[scope],
    protectedKeys: state.protectedKeys[scope],
  });

  // Drop stale selections
  for (const k of [...state.selectedKeys[scope]]) {
    if (!Object.prototype.hasOwnProperty.call(meta, k) || state.protectedKeys[scope].has(k)) {
      state.selectedKeys[scope].delete(k);
    }
  }

  const nodes = [];

  if (!isGm()) {
    nodes.push(el('div', {
      className: 'warn-callout',
      text: '当前为玩家身份：仅支持查看空间占用，清理、裁剪与还原功能仅限房主（GM）使用。',
    }));
  }

  // Search + filter toolbar
  const filters = [
    ['all', `全部 (${analysis.keyCount})`],
    ['large', '超大 (>2KB)'],
    ['empty', '空值/false'],
    ['active', '活跃'],
    ['locked', `已加锁 (${state.protectedKeys[scope].size})`],
  ];

  nodes.push(el('div', { className: 'toolbar' }, [
    el('div', { className: 'toolbar-row' }, [
      el('input', {
        className: 'search-input',
        type: 'search',
        placeholder: '搜索 key、命名空间或内容摘要…',
        value: state.search,
        onInput: e => {
          state.search = e.target.value;
          renderWorkspace();
        },
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-ghost',
        text: '导出',
        title: `导出当前${scope === 'scene' ? '场景' : '房间'}元数据 JSON`,
        onClick: () => {
          const payload = buildExportPayload({ scope, roomId: state.roomId, data: meta });
          downloadJsonFile(`16kb-${scope}-backup-${Date.now()}.json`, payload);
          setNotice('ok', `已导出当前${scope === 'scene' ? '场景' : '房间'}元数据备份（${formatBytes(analysis.totalBytes)}）。`);
        },
      }),
    ]),
    el('div', { className: 'chip-row' }, filters.map(([id, label]) => el('button', {
      type: 'button',
      className: `chip ${state.filter === id ? 'active' : ''}`,
      text: label,
      onClick: () => {
        state.filter = id;
        renderWorkspace();
      },
    }))),
  ]));

  const visibleGroups = analysis.groups
    .map(g => ({ ...g, keys: g.keys.filter(matchesFilter) }))
    .filter(g => g.keys.length > 0);

  if (visibleGroups.length === 0) {
    nodes.push(el('div', {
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
              renderWorkspace();
            },
          }, [
            el('span', { className: 'chevron', text: '▾', 'aria-hidden': 'true' }),
            el('div', { className: 'group-title-wrap' }, [
              el('div', { className: 'group-title', text: group.label }),
              el('div', {
                className: 'group-sub tabular',
                text: `${group.known ? `${group.namespace} · ` : ''}${group.keys.length} 键 · 占 ${formatPercent(group.totalBytes)}`,
              }),
            ]),
          ]),
          el('div', { className: 'group-right' }, [
            el('span', { className: 'group-size tabular', text: formatBytes(group.totalBytes) }),
            isGm() && selectableInGroup.length > 0 && el('button', {
              type: 'button',
              className: 'btn btn-sm btn-ghost',
              text: allSelected ? '取消组' : '选本组',
              onClick: () => {
                for (const item of selectableInGroup) {
                  if (allSelected) state.selectedKeys[scope].delete(item.key);
                  else state.selectedKeys[scope].add(item.key);
                }
                renderAll();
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
                  renderAll();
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
      nodes.push(groupCard);
    }
  }

  dom.workspace.replaceChildren(...nodes);
}

function openSubtreeModal(scope, key) {
  const meta = scope === 'scene' ? state.sceneMeta : state.roomMeta;
  if (!Object.prototype.hasOwnProperty.call(meta, key)) return;
  const value = meta[key];
  const subtree = analyzeSubtree(value);
  const selectedSubKeys = new Set();
  let viewMode = subtree.entries.length > 0 ? 'tree' : 'json';
  let subSearch = '';
  let deleteIfEmpty = false;

  const renderModal = () => {
    const bodyNodes = [];
    const totalKeyBytes = entryBytes(key, value);

    // View switch + search
    bodyNodes.push(el('div', { className: 'toolbar-row' }, [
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
    ]));

    if (viewMode === 'json') {
      bodyNodes.push(el('pre', { className: 'code-box', text: JSON.stringify(value, null, 2) }));
    } else {
      bodyNodes.push(el('input', {
        className: 'search-input',
        type: 'search',
        placeholder: '筛选子项名称或内容…',
        value: subSearch,
        onInput: e => { subSearch = e.target.value; renderModal(); },
      }));

      const q = subSearch.trim().toLowerCase();
      const filtered = subtree.entries.filter(item => !q
        || `${item.label} ${item.pathKey} ${item.preview}`.toLowerCase().includes(q));

      if (filtered.length === 0) {
        bodyNodes.push(el('div', { className: 'empty-state', text: '无匹配子项' }));
      } else {
        bodyNodes.push(el('div', { className: 'check-list' }, filtered.map(item => {
          const checked = selectedSubKeys.has(item.pathKey);
          return el('label', { className: 'check-row' }, [
            isGm() && el('input', {
              className: 'key-check',
              type: 'checkbox',
              checked,
              onChange: e => {
                if (e.target.checked) selectedSubKeys.add(item.pathKey);
                else selectedSubKeys.delete(item.pathKey);
                renderModal();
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
        })));
      }
    }

    const sim = selectedSubKeys.size > 0
      ? simulateCleanup(meta, { pruneMap: { [key]: [...selectedSubKeys] } })
      : null;

    const footNodes = [];
    if (isGm() && viewMode === 'tree') {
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
        el('button', {
          type: 'button',
          className: 'btn btn-danger',
          disabled: selectedSubKeys.size === 0 || state.busy,
          text: sim ? `移除 ${selectedSubKeys.size} 项 (-${formatBytes(sim.savedBytes)})` : '请先勾选子项',
          onClick: async () => {
            closeModal();
            await runCleanup(scope, { pruneMap: { [key]: [...selectedSubKeys] }, deleteIfEmpty });
          },
        }),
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
    if (snapshot.scope === 'items') {
      const res = await restoreItemsFromSnapshot(OBR, { snapshotData: snapshot.data });
      setNotice('ok', `已还原 ${res.restoredItemCount} 个图元的元数据。`);
    } else {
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
    }
  } catch (error) {
    setNotice('danger', `还原失败：${error?.message || String(error)}`);
  } finally {
    state.busy = false;
    await refreshAll(true);
  }
}

function renderItemsWorkspace() {
  if (!state.sceneReady) {
    dom.workspace.replaceChildren(
      el('div', { className: 'empty-state', text: '当前尚未打开场景。进入场景后可扫描全部图元的 16 KB 元数据占用。' }),
    );
    return;
  }

  const report = analyzeItemsMetadata(state.items, { selectedIds: state.selectedItemIds });
  const nodes = [];

  nodes.push(el('div', { className: 'toolbar' }, [
    el('div', { className: 'simple-card-sub tabular', text: `场景共 ${report.totalItems} 个图元 · ${report.itemsWithMetadata} 个含元数据 · 最重单图元 ${formatBytes(report.maxItemBytes)} / 16 KB` }),
    el('div', { className: 'chip-row' }, [
      el('button', {
        type: 'button',
        className: `chip ${state.itemsSubTab === 'namespaces' ? 'active' : ''}`,
        text: `按扩展批量清理 (${report.namespaces.length})`,
        onClick: () => { state.itemsSubTab = 'namespaces'; renderWorkspace(); },
      }),
      el('button', {
        type: 'button',
        className: `chip ${state.itemsSubTab === 'heavy' ? 'active' : ''}`,
        text: `最重图元排行 (${report.heavyItems.length})`,
        onClick: () => { state.itemsSubTab = 'heavy'; renderWorkspace(); },
      }),
      state.itemsSubTab === 'heavy' && el('button', {
        type: 'button',
        className: `chip ${state.itemsSelectedOnly ? 'active' : ''}`,
        text: `仅看已选中 (${state.selectedItemIds.length})`,
        onClick: () => { state.itemsSelectedOnly = !state.itemsSelectedOnly; renderWorkspace(); },
      }),
    ]),
  ]));

  if (state.itemsSubTab === 'namespaces') {
    if (report.namespaces.length === 0) {
      nodes.push(el('div', { className: 'empty-state', text: '当前场景所有图元均未写入扩展元数据。' }));
    } else {
      nodes.push(el('div', { className: 'card-stack' }, report.namespaces.map(ns => el('div', { className: 'simple-card' }, [
        el('div', { className: 'simple-card-head' }, [
          el('div', { className: 'group-title-wrap' }, [
            el('div', { className: 'simple-card-title', text: ns.label }),
            el('div', {
              className: 'simple-card-sub tabular',
              text: `${ns.known ? `${ns.namespace} · ` : ''}${ns.itemCount} 个图元 · ${ns.entryCount} 条键值`,
            }),
          ]),
          el('span', { className: 'group-size tabular', text: formatBytes(ns.totalBytes) }),
        ]),
        el('div', { className: 'simple-card-sub', text: `包含键：${ns.keys.slice(0, 4).join(', ')}${ns.keys.length > 4 ? ` 等 ${ns.keys.length} 个` : ''}` }),
        isGm() && el('div', { className: 'simple-card-actions' }, [
          el('button', {
            type: 'button',
            className: 'btn btn-sm btn-danger-soft',
            disabled: state.busy,
            text: `批量清理全部 ${ns.itemCount} 个图元`,
            onClick: () => openItemNamespaceCleanConfirm(ns),
          }),
        ]),
      ]))));
    }
  } else {
    const list = (state.itemsSelectedOnly ? report.heavyItems.filter(i => i.isSelected) : report.heavyItems).slice(0, 40);
    if (list.length === 0) {
      nodes.push(el('div', {
        className: 'empty-state',
        text: state.itemsSelectedOnly ? '当前未选中任何图元。请在画布上选中图元后点右上角刷新。' : '当前没有含元数据的图元。',
      }));
    } else {
      nodes.push(el('div', { className: 'card-stack' }, list.map(item => el('div', { className: 'simple-card' }, [
        el('div', { className: 'simple-card-head' }, [
          el('div', { className: 'group-title-wrap' }, [
            el('div', { className: 'simple-card-title', text: item.name }),
            el('div', { className: 'simple-card-sub tabular', text: `${item.layer || item.type} · ${item.keyCount} 键 · ${formatPercent(item.bytes)}` }),
          ]),
          el('span', { className: 'group-size tabular', text: formatBytes(item.bytes) }),
        ]),
        el('div', { className: 'meter' }, [
          el('div', {
            className: 'meter-fill',
            dataset: { level: item.level },
            style: `width:${Math.min(100, item.ratio * 100)}%`,
          }),
        ]),
        el('div', { className: 'simple-card-actions' }, [
          item.isSelected && el('span', { className: 'tag tag-active', text: '画布已选中' }),
          el('button', {
            type: 'button',
            className: 'btn btn-sm btn-ghost',
            text: isGm() ? '查看/清理该图元' : '查看元数据',
            onClick: () => openSingleItemModal(item),
          }),
        ]),
      ]))));
    }
  }

  dom.workspace.replaceChildren(...nodes);
}

function openItemNamespaceCleanConfirm(ns) {
  openModal({
    title: '批量清理图元扩展残留',
    subtitle: `${ns.label} · 涉及 ${ns.itemCount} 个图元`,
    bodyNodes: [
      el('div', {
        className: 'warn-callout',
        text: `将从当前场景的 ${ns.itemCount} 个图元中移除命名空间 ${ns.namespace} 下的全部元数据键（共 ${ns.entryCount} 条，累计约 ${formatBytes(ns.totalBytes)}）。仅建议对已卸载或不再使用的扩展执行此操作。`,
      }),
      el('div', { className: 'simple-card-sub', text: '执行前会自动在本地保存这些图元的元数据快照，可随时在「备份」页一键还原。' }),
      el('pre', { className: 'code-box', text: ns.keys.join('\n') }),
    ],
    footNodes: [
      el('button', { type: 'button', className: 'btn btn-ghost', text: '取消', onClick: closeModal }),
      el('button', {
        type: 'button',
        className: 'btn btn-danger',
        text: `确认批量清理 (${ns.itemCount} 个图元)`,
        onClick: async () => {
          closeModal();
          state.busy = true;
          renderAll();
          try {
            const res = await executeItemsMetadataCleanup(OBR, {
              namespace: ns.namespace,
              roomId: state.roomId,
            });
            const actions = res.snapshot
              ? [{ label: '一键撤销', kind: 'btn-primary', onClick: () => runRestoreSnapshot(res.snapshot) }]
              : [];
            setNotice('ok', `已清理 ${res.affectedItemCount} 个图元的 ${res.removedEntriesCount} 条键值（累计释放 ${formatBytes(res.savedBytes)}）。`, actions);
          } catch (error) {
            setNotice('danger', `图元清理失败：${error?.message || String(error)}`);
          } finally {
            state.busy = false;
            await refreshAll(true);
          }
        },
      }),
    ],
  });
}

function openSingleItemModal(item) {
  const keys = Object.keys(item.metadata).sort((a, b) => entryBytes(b, item.metadata[b]) - entryBytes(a, item.metadata[a]));
  const selected = new Set();

  const renderModal = () => {
    const bodyNodes = [
      el('div', { className: 'check-list' }, keys.map(k => {
        const kBytes = entryBytes(k, item.metadata[k]);
        return el('label', { className: 'check-row' }, [
          isGm() && el('input', {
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
              el('span', { className: 'key-bytes tabular', text: formatBytes(kBytes) }),
            ]),
            el('pre', { className: 'code-box', style: 'margin-top:4px;max-height:110px', text: JSON.stringify(item.metadata[k], null, 2) }),
          ]),
        ]);
      })),
    ];

    openModal({
      title: item.name,
      subtitle: `item.metadata · ${formatBytes(item.bytes)} / 16 KB (${formatPercent(item.bytes)})`,
      bodyNodes,
      footNodes: [
        el('button', { type: 'button', className: 'btn btn-ghost', text: '关闭', onClick: closeModal }),
        isGm() && el('button', {
          type: 'button',
          className: 'btn btn-danger',
          disabled: selected.size === 0 || state.busy,
          text: selected.size > 0 ? `移除所选 ${selected.size} 键` : '请先勾选要移除的键',
          onClick: async () => {
            closeModal();
            state.busy = true;
            renderAll();
            try {
              const res = await executeItemsMetadataCleanup(OBR, {
                keys: [...selected],
                itemIds: [item.id],
                roomId: state.roomId,
                label: `清理图元「${item.name}」前备份`,
              });
              const actions = res.snapshot
                ? [{ label: '一键撤销', kind: 'btn-primary', onClick: () => runRestoreSnapshot(res.snapshot) }]
                : [];
              setNotice('ok', `已从「${item.name}」移除 ${res.removedEntriesCount} 个键（释放 ${formatBytes(res.savedBytes)}）。`, actions);
            } catch (error) {
              setNotice('danger', `清理失败：${error?.message || String(error)}`);
            } finally {
              state.busy = false;
              await refreshAll(true);
            }
          },
        }),
      ],
    });
  };

  renderModal();
}

function renderBackupsWorkspace() {
  const snapshots = listSnapshots(state.roomId);
  const nodes = [];

  nodes.push(el('div', { className: 'simple-card' }, [
    el('div', { className: 'simple-card-title', text: '手动快照与备份导入/导出' }),
    el('div', { className: 'simple-card-sub', text: '所有快照仅保存在本机浏览器中，不占用任何 Owlbear 16KB 元数据空间。' }),
    el('div', { className: 'simple-card-actions' }, [
      el('button', {
        type: 'button',
        className: 'btn btn-sm btn-ghost',
        disabled: !state.sceneReady,
        text: '备份当前场景',
        onClick: () => {
          saveSnapshot(state.roomId, { scope: 'scene', label: '手动备份（场景）', data: state.sceneMeta });
          setNotice('ok', '已保存当前场景快照。');
          renderWorkspace();
        },
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-sm btn-ghost',
        text: '备份当前房间',
        onClick: () => {
          saveSnapshot(state.roomId, { scope: 'room', label: '手动备份（房间）', data: state.roomMeta });
          setNotice('ok', '已保存当前房间快照。');
          renderWorkspace();
        },
      }),
      isGm() && el('button', {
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

  if (snapshots.length === 0) {
    nodes.push(el('div', {
      className: 'empty-state',
      text: '暂无本地快照。每次执行清理前都会自动为你生成一份回滚快照，也可点击上方按钮手动备份。',
    }));
  } else {
    nodes.push(el('div', { className: 'card-stack' }, snapshots.map(snap => {
      const scopeName = snap.scope === 'scene' ? '场景' : snap.scope === 'room' ? '房间' : '图元';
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
          isGm() && snap.scope !== 'items' && el('button', {
            type: 'button',
            className: 'btn btn-sm btn-primary',
            disabled: state.busy || (snap.scope === 'scene' && !state.sceneReady),
            text: '按 Key 恢复',
            onClick: () => openCherryPickRestoreModal(snap),
          }),
          isGm() && el('button', {
            type: 'button',
            className: 'btn btn-sm btn-ghost',
            disabled: state.busy || (snap.scope !== 'room' && !state.sceneReady),
            text: snap.scope === 'items' ? '还原图元' : '合并还原全部',
            onClick: () => runRestoreSnapshot(snap, { exact: false }),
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
              renderWorkspace();
            },
          }),
        ]),
      ]);
    })));
  }

  dom.workspace.replaceChildren(...nodes);
}

function openCherryPickRestoreModal(snapshot, { allowScopeChoice = false } = {}) {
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
        el('button', { type: 'button', className: 'btn btn-ghost', text: '取消', onClick: closeModal }),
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

function renderWorkspace() {
  if (!state.ready) {
    dom.workspace.replaceChildren(el('div', { className: 'empty-state', text: '正在连接 Owlbear Rodeo 房间…' }));
    return;
  }
  if (state.activeTab === 'scene') renderScopeWorkspace('scene');
  else if (state.activeTab === 'room') renderScopeWorkspace('room');
  else if (state.activeTab === 'items') renderItemsWorkspace();
  else renderBackupsWorkspace();
}

function renderAll() {
  renderTopbarAndQuota();
  renderNotice();
  renderWorkspace();
  renderSelectionBar();
}

async function refreshAll(silent = false) {
  if (!state.ready) return;
  try {
    const [role, ready, roomMeta, selection] = await Promise.all([
      OBR.player.getRole(),
      OBR.scene.isReady(),
      OBR.room.getMetadata(),
      OBR.player.getSelection().catch(() => []),
    ]);
    state.role = role;
    state.sceneReady = ready;
    state.roomMeta = roomMeta || {};
    state.selectedItemIds = Array.isArray(selection) ? selection : [];

    if (ready) {
      const [sceneMeta, items] = await Promise.all([
        OBR.scene.getMetadata(),
        OBR.scene.items.getItems(),
      ]);
      state.sceneMeta = sceneMeta || {};
      state.items = Array.isArray(items) ? items : [];
    } else {
      state.sceneMeta = {};
      state.items = [];
    }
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

// Wire static DOM listeners
dom.btnRefresh.addEventListener('click', () => { void refreshAll(false); });
dom.quotaScene.addEventListener('click', () => switchTab('scene'));
dom.quotaRoom.addEventListener('click', () => switchTab('room'));
for (const btn of dom.tabs) {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
}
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
      { scope: imported.scope, label: file.name, data: imported.data },
      { allowScopeChoice: true },
    );
  } catch (error) {
    setNotice('danger', `导入失败：${error?.message || String(error)}`);
  }
});

// Boot with OBR SDK
OBR.onReady(async () => {
  try {
    state.roomId = OBR.room.id || 'default';
    state.protectedKeys.scene = readProtectedKeys(state.roomId, 'scene');
    state.protectedKeys.room = readProtectedKeys(state.roomId, 'room');
    state.ready = true;

    const theme = await OBR.theme.getTheme().catch(() => null);
    if (theme) applyTheme(theme);

    OBR.theme.onChange(nextTheme => applyTheme(nextTheme));
    OBR.player.onChange(player => {
      if (player.role !== state.role) {
        state.role = player.role;
        renderAll();
      }
    });
    OBR.scene.onReadyChange(() => { void refreshAll(true); });
    OBR.scene.onMetadataChange(meta => {
      if (!state.sceneReady || state.busy) return;
      state.sceneMeta = meta || {};
      renderAll();
    });
    OBR.room.onMetadataChange(meta => {
      if (state.busy) return;
      state.roomMeta = meta || {};
      renderAll();
    });
    OBR.broadcast.onMessage(ACTIVITY_CHANNEL, ({ data }) => {
      if (data?.kind !== 'activity-state') return;
      state.activeKeys.scene = new Set(Array.isArray(data.sceneKeys) ? data.sceneKeys : []);
      state.activeKeys.room = new Set(Array.isArray(data.roomKeys) ? data.roomKeys : []);
      renderWorkspace();
    });

    void OBR.broadcast.sendMessage(ACTIVITY_CHANNEL, { request: 'activity' }, { destination: 'LOCAL' }).catch(() => {});
    await refreshAll(true);
  } catch (error) {
    setNotice('danger', `初始化失败：${error?.message || String(error)}`);
    renderAll();
  }
});
