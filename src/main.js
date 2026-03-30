import './style.css';
import { Buffer } from 'buffer';
import * as monaco from 'monaco-editor';
import sax from 'sax';

if (typeof globalThis.Buffer === 'undefined') {
  globalThis.Buffer = Buffer;
}

/** xmlns:false → attribute values are strings; still unwraps object-shaped values if any. */
function normalizeSaxAttributes(raw) {
  const out = {};
  if (!raw) return out;
  for (const [key, v] of Object.entries(raw)) {
    out[key] = attrToScalar(v);
  }
  return out;
}

function attrToScalar(v) {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
    return String(v);
  }
  if (typeof v === 'object') {
    if ('value' in v && v.value != null && typeof v.value !== 'object') {
      return String(v.value);
    }
    if ('value' in v && typeof v.value === 'object' && v.value !== null) {
      return attrToScalar(v.value);
    }
  }
  return '';
}

function flushPendingText(pendingText, targetEl) {
  if (!targetEl || pendingText.length === 0) return;
  const line = pendingText[0].line;
  const combined = pendingText.map((p) => p.text).join('');
  pendingText.length = 0;
  if (!combined.trim()) return;
  targetEl.children.push({
    kind: 'text',
    name: '#text',
    text: combined,
    line,
    attrs: {},
    children: [],
  });
}

function outlineLayout(node) {
  const kids = node.children || [];
  const textKids = kids.filter((c) => c.kind === 'text');
  const elemKids = kids.filter((c) => c.kind !== 'text');
  if (elemKids.length === 0 && textKids.length === 1) {
    const trimmed = textKids[0].text.trim();
    if (trimmed.length > 0) {
      return { mode: 'inline-text', textNode: textKids[0], trimmed };
    }
  }
  return { mode: 'normal', children: kids };
}

function parseXmlTree(xml) {
  if (!xml.trim()) {
    return { ok: true, error: null, tree: null };
  }

  const parser = sax.parser(true, { trim: false, xmlns: false });
  const stack = [];
  const roots = [];
  let err = null;
  const pendingText = [];

  parser.onopentag = (node) => {
    if (stack.length > 0) {
      flushPendingText(pendingText, stack[stack.length - 1]);
    } else {
      pendingText.length = 0;
    }
    const el = {
      kind: 'element',
      name: node.name,
      attrs: normalizeSaxAttributes(node.attributes),
      line: parser.line,
      column: parser.column,
      children: [],
    };
    if (stack.length === 0) {
      roots.push(el);
    } else {
      stack[stack.length - 1].children.push(el);
    }
    stack.push(el);
  };

  parser.onclosetag = () => {
    if (stack.length === 0) return;
    const el = stack[stack.length - 1];
    flushPendingText(pendingText, el);
    stack.pop();
  };

  parser.ontext = (t) => {
    pendingText.push({ text: t, line: parser.line });
  };

  parser.oncdata = (cdata) => {
    pendingText.push({ text: cdata, line: parser.line });
  };

  parser.onerror = (e) => {
    err = e;
    parser.error = null;
  };

  parser.write(xml);
  parser.close();
  pendingText.length = 0;

  if (err) {
    const message = err.message || String(err);
    return { ok: false, error: message, tree: null };
  }

  let tree;
  if (roots.length === 0) {
    tree = {
      kind: 'element',
      name: '#empty',
      attrs: {},
      line: 1,
      column: 1,
      children: [],
    };
  } else if (roots.length === 1) {
    tree = roots[0];
  } else {
    tree = {
      kind: 'element',
      name: '#document',
      attrs: {},
      line: roots[0].line,
      column: 1,
      children: roots,
    };
  }

  return { ok: true, error: null, tree };
}

function formatAttrValue(v) {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
    return String(v);
  }
  if (typeof v === 'object') {
    if ('value' in v && v.value != null) {
      return typeof v.value === 'object' ? formatAttrValue(v.value) : String(v.value);
    }
    return '';
  }
  return String(v);
}

function formatAttrs(attrs) {
  const keys = Object.keys(attrs || {});
  if (keys.length === 0) return '';
  const parts = keys.map((k) => {
    const s = formatAttrValue(attrs[k]);
    const short = s.length > 40 ? `${s.slice(0, 37)}…` : s;
    return `${k}="${short}"`;
  });
  return ` ${parts.join(' ')}`;
}

function formatDisplayedTextContent(raw) {
  let t = String(raw ?? '').trim();
  t = t.replace(/\s+/g, ' ');
  const max = 100;
  if (t.length <= max) {
    return `"${t}"`;
  }
  return `"${t.slice(0, max - 1)}…"`;
}

function findNodeAtLine(tree, lineNumber) {
  let best = null;
  function walk(node) {
    if (node.line <= lineNumber) {
      if (!best || node.line >= best.line) {
        best = node;
      }
    }
    for (const c of node.children || []) {
      walk(c);
    }
  }
  walk(tree);
  return best;
}

function fileBasename(filePath) {
  if (!filePath) return '';
  const parts = filePath.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || filePath;
}

function mountApp() {
  const root = document.getElementById('app');
  root.innerHTML = `
    <header class="toolbar">
      <span class="path" id="file-path" title=""></span>
    </header>
    <div class="tab-bar" id="tab-bar" role="tablist"></div>
    <div class="workspace" id="workspace">
      <aside class="tree-pane">
        <div class="tree-pane-header">Outline</div>
        <div class="tree-scroll" id="tree-root"></div>
      </aside>
      <div class="gutter" id="gutter" title="Drag to resize"></div>
      <div class="editor-pane">
        <div class="editor-wrap editor-wrap--idle" id="editor-wrap">
          <div id="editor-mount"></div>
        </div>
      </div>
    </div>
  `;

  const treeEl = document.getElementById('tree-root');
  const pathEl = document.getElementById('file-path');
  const gutter = document.getElementById('gutter');
  const tabBarEl = document.getElementById('tab-bar');
  const editorWrapEl = document.getElementById('editor-wrap');

  let tabIdSeq = 0;
  /** @type {{ id: number, filePath: string | null, title: string, model: import('monaco-editor').editor.ITextModel, expanded: Set<number>, selectedLine: number | null }[]} */
  const tabs = [];
  let activeTabId = null;

  function getActiveTab() {
    if (activeTabId == null) return null;
    return tabs.find((t) => t.id === activeTabId) ?? null;
  }

  function updateEditorIdleState() {
    const idle = tabs.length === 0;
    editorWrapEl?.classList.toggle('editor-wrap--idle', idle);
  }

  function createTab(filePath, content) {
    const id = ++tabIdSeq;
    const uri = monaco.Uri.parse(`xmlviewer:///tab/${id}`);
    const model = monaco.editor.createModel(content ?? '', 'xml', uri);
    const title = filePath ? fileBasename(filePath) : `Untitled ${tabs.filter((t) => !t.filePath).length + 1}`;
    const tab = {
      id,
      filePath: filePath ?? null,
      title,
      model,
      expanded: new Set(),
      selectedLine: null,
      dirty: false,
      ignoreDirty: false,
    };
    model.onDidChangeContent(() => {
      if (tab.ignoreDirty) return;
      if (!tab.dirty) {
        tab.dirty = true;
        renderTabBar();
      }
    });
    tabs.push(tab);
    return tab;
  }

  function renderTabBar() {
    tabBarEl.innerHTML = '';
    for (const tab of tabs) {
      const el = document.createElement('div');
      el.className = 'tab' + (tab.id === activeTabId ? ' active' : '');
      el.setAttribute('role', 'tab');
      el.setAttribute('aria-selected', tab.id === activeTabId ? 'true' : 'false');
      el.dataset.tabId = String(tab.id);

      const dot = document.createElement('span');
      dot.className = 'tab-dirty-dot';
      dot.setAttribute('aria-hidden', 'true');
      dot.hidden = !tab.dirty;

      const label = document.createElement('span');
      label.className = 'tab-label';
      label.textContent = tab.title;
      label.title = (tab.filePath || tab.title) + (tab.dirty ? ' (modified)' : '');

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'tab-close';
      closeBtn.setAttribute('aria-label', 'Close tab');
      closeBtn.textContent = '×';

      el.appendChild(dot);
      el.appendChild(label);
      el.appendChild(closeBtn);

      el.addEventListener('click', (e) => {
        if ((e.target).closest('.tab-close')) return;
        selectTab(tab.id);
      });

      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeTab(tab.id);
      });

      tabBarEl.appendChild(el);
    }
  }

  function selectTab(id) {
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return;
    activeTabId = id;
    editor.setModel(tab.model);
    setPathLabel(tab.filePath || '');
    renderTabBar();
    updateEditorIdleState();
  }

  function closeTab(id) {
    const idx = tabs.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const wasActive = activeTabId === id;
    const tab = tabs[idx];
    tab.model.dispose();
    tabs.splice(idx, 1);
    if (tabs.length === 0) {
      activeTabId = null;
      editor.setModel(null);
      setPathLabel('');
      renderTabBar();
      updateEditorIdleState();
      refreshFromEditor();
      return;
    }
    if (wasActive) {
      const next = tabs[Math.min(idx, tabs.length - 1)];
      activeTabId = next.id;
      editor.setModel(next.model);
      setPathLabel(next.filePath || '');
    }
    renderTabBar();
    updateEditorIdleState();
  }

  const editorMountEl = document.getElementById('editor-mount');
  const editor = monaco.editor.create(editorMountEl, {
    model: null,
    theme: 'vs-dark',
    automaticLayout: true,
    minimap: { enabled: true },
    scrollBeyondLastLine: false,
    fontSize: 13,
    lineNumbers: 'on',
    wordWrap: 'on',
    tabSize: 2,
  });

  function layoutEditorSoon() {
    requestAnimationFrame(() => {
      editor.layout();
      requestAnimationFrame(() => editor.layout());
    });
  }
  layoutEditorSoon();

  let treeData = null;
  let treeRowsByLine = new Map();

  function setPathLabel(p) {
    pathEl.textContent = p || '';
    pathEl.title = p || '';
  }

  renderTabBar();
  updateEditorIdleState();

  function ensureExpandedPath(node, targetLine, stack, expandedSet) {
    stack.push(node);
    if (node.line === targetLine) {
      for (let i = 0; i < stack.length - 1; i++) {
        expandedSet.add(stack[i].line);
      }
      return true;
    }
    for (const c of node.children || []) {
      if (ensureExpandedPath(c, targetLine, stack, expandedSet)) {
        return true;
      }
    }
    stack.pop();
    return false;
  }

  function renderTree() {
    treeEl.innerHTML = '';
    treeRowsByLine = new Map();

    const tab = getActiveTab();
    if (!tab) {
      const empty = document.createElement('div');
      empty.className = 'tree-empty';
      empty.textContent = 'No file open.';
      treeEl.appendChild(empty);
      return;
    }

    const expanded = tab.expanded;
    const selectedLine = tab.selectedLine;

    if (!treeData) {
      const empty = document.createElement('div');
      empty.className = 'tree-empty';
      empty.textContent = 'No outline — enter valid XML in the editor.';
      treeEl.appendChild(empty);
      return;
    }

    function renderNode(node, depth) {
      const wrap = document.createElement('div');
      wrap.className = 'tree-node';

      if (node.kind === 'text') {
        const row = document.createElement('div');
        row.className = 'tree-row tree-row--text';
        row.dataset.line = String(node.line);
        if (selectedLine === node.line) {
          row.classList.add('selected');
        }
        row.style.paddingLeft = `${depth * 14 + 6}px`;

        const chev = document.createElement('span');
        chev.className = 'tree-chevron leaf';

        const label = document.createElement('span');
        label.className = 'tree-name tree-name--muted';
        label.textContent = '#text';

        const val = document.createElement('span');
        val.className = 'tree-value tree-value--bare';
        val.textContent = formatDisplayedTextContent(node.text);

        row.appendChild(chev);
        row.appendChild(label);
        row.appendChild(val);
        treeRowsByLine.set(node.line, row);

        row.addEventListener('click', (e) => {
          if (chev.contains(e.target)) return;
          tab.selectedLine = node.line;
          editor.revealLineInCenter(node.line);
          editor.setPosition({ lineNumber: node.line, column: 1 });
          editor.focus();
          renderTree();
        });

        wrap.appendChild(row);
        return wrap;
      }

      const layout = outlineLayout(node);
      const inlineText =
        layout.mode === 'inline-text'
          ? { display: layout.trimmed, textNode: layout.textNode }
          : null;
      const structuralChildren = layout.mode === 'normal' ? layout.children : [];

      const hasKids = structuralChildren.length > 0;
      const isExpanded = !hasKids || expanded.has(node.line);
      const gotoLine = inlineText ? inlineText.textNode.line : node.line;

      const row = document.createElement('div');
      row.className = 'tree-row';
      row.dataset.line = String(gotoLine);
      if (selectedLine === node.line || (inlineText && selectedLine === inlineText.textNode.line)) {
        row.classList.add('selected');
      }
      row.style.paddingLeft = `${depth * 14 + 6}px`;

      const chev = document.createElement('span');
      chev.className = 'tree-chevron';
      if (!hasKids) {
        chev.classList.add('leaf');
      } else if (isExpanded) {
        chev.classList.add('expanded');
      } else {
        chev.classList.add('collapsed');
      }

      const name = document.createElement('span');
      name.className = 'tree-name';
      name.textContent = node.name;

      const attrs = document.createElement('span');
      attrs.className = 'tree-attrs';
      attrs.textContent = formatAttrs(node.attrs);

      row.appendChild(chev);
      row.appendChild(name);
      row.appendChild(attrs);

      if (inlineText) {
        const valSpan = document.createElement('span');
        valSpan.className = 'tree-value';
        valSpan.textContent = formatDisplayedTextContent(inlineText.display);
        row.appendChild(valSpan);
      }

      treeRowsByLine.set(node.line, row);
      if (inlineText) {
        treeRowsByLine.set(inlineText.textNode.line, row);
      }

      chev.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!hasKids) return;
        if (expanded.has(node.line)) {
          expanded.delete(node.line);
        } else {
          expanded.add(node.line);
        }
        renderTree();
      });

      row.addEventListener('click', (e) => {
        if (chev.contains(e.target)) return;
        tab.selectedLine = gotoLine;
        editor.revealLineInCenter(gotoLine);
        editor.setPosition({ lineNumber: gotoLine, column: 1 });
        editor.focus();
        renderTree();
      });

      wrap.appendChild(row);

      if (hasKids && isExpanded) {
        for (const c of structuralChildren) {
          wrap.appendChild(renderNode(c, depth + 1));
        }
      }

      return wrap;
    }

    const frag = document.createElement('div');
    frag.appendChild(renderNode(treeData, 0));
    treeEl.appendChild(frag);
  }

  function refreshFromEditor() {
    const tab = getActiveTab();
    treeEl.innerHTML = '';

    if (!tab || !editor.getModel()) {
      treeData = null;
      const empty = document.createElement('div');
      empty.className = 'tree-empty';
      empty.textContent = 'No file open.';
      treeEl.appendChild(empty);
      return;
    }

    const text = tab.model.getValue();
    const result = parseXmlTree(text);
    treeData = result.ok ? result.tree : null;

    if (!result.ok) {
      const errBox = document.createElement('div');
      errBox.className = 'tree-error';
      errBox.textContent = result.error || 'Invalid XML';
      treeEl.appendChild(errBox);
      return;
    }

    tab.expanded.clear();
    function expandAll(n) {
      if (n.children && n.children.length > 0) {
        tab.expanded.add(n.line);
        for (const c of n.children) {
          expandAll(c);
        }
      }
    }
    if (treeData) {
      expandAll(treeData);
    }

    renderTree();
  }

  let parseTimer = null;
  editor.onDidChangeModelContent(() => {
    if (!editor.getModel() || editor.getModel() !== getActiveTab()?.model) return;
    if (parseTimer) {
      clearTimeout(parseTimer);
    }
    parseTimer = setTimeout(() => {
      parseTimer = null;
      refreshFromEditor();
    }, 200);
  });

  editor.onDidChangeModel(() => {
    if (parseTimer) {
      clearTimeout(parseTimer);
      parseTimer = null;
    }
    refreshFromEditor();
    layoutEditorSoon();
  });

  const editorLayoutObserver = new ResizeObserver(() => {
    editor.layout();
  });
  editorLayoutObserver.observe(editorMountEl);

  editor.onDidChangeCursorPosition(() => {
    const tab = getActiveTab();
    if (!tab || editor.getModel() !== tab.model) return;
    const pos = editor.getPosition();
    if (!pos || !treeData) return;
    const node = findNodeAtLine(treeData, pos.lineNumber);
    if (!node) return;
    if (tab.selectedLine === node.line) return;
    tab.selectedLine = node.line;
    tab.expanded.clear();
    ensureExpandedPath(treeData, node.line, [], tab.expanded);
    renderTree();
    const row = treeRowsByLine.get(node.line);
    if (row) {
      row.scrollIntoView({ block: 'nearest' });
    }
  });

  refreshFromEditor();

  function addOrFocusFile(data) {
    if (!data?.path) return;
    const existing = tabs.find((t) => t.filePath === data.path);
    if (existing) {
      existing.ignoreDirty = true;
      existing.model.setValue(data.content);
      existing.dirty = false;
      queueMicrotask(() => {
        existing.ignoreDirty = false;
      });
      selectTab(existing.id);
      return;
    }
    const t = createTab(data.path, data.content);
    selectTab(t.id);
  }

  async function saveActiveTab() {
    const api = window.electronAPI;
    if (!api?.saveToPath) return;
    const tab = getActiveTab();
    if (!tab) return;
    const content = tab.model.getValue();
    if (tab.filePath) {
      const result = await api.saveToPath(tab.filePath, content);
      if (!result?.ok) {
        window.alert(result?.error || 'Could not save the file.');
      } else {
        tab.dirty = false;
        renderTabBar();
      }
      return;
    }
    await saveActiveTabAs();
  }

  async function saveActiveTabAs() {
    const api = window.electronAPI;
    if (!api?.saveXmlAsDialog || !api?.saveToPath) return;
    const tab = getActiveTab();
    if (!tab) return;
    const defaultName = tab.filePath
      ? fileBasename(tab.filePath)
      : `${tab.title.replace(/\s+/g, '-')}.xml`;
    const targetPath = await api.saveXmlAsDialog(defaultName);
    if (!targetPath) return;
    const content = tab.model.getValue();
    const result = await api.saveToPath(targetPath, content);
    if (result?.ok) {
      tab.filePath = targetPath;
      tab.title = fileBasename(targetPath);
      tab.dirty = false;
      if (tab.id === activeTabId) {
        setPathLabel(targetPath);
      }
      renderTabBar();
    } else {
      window.alert(result?.error || 'Could not save the file.');
    }
  }

  if (window.electronAPI?.onFileOpened) {
    window.electronAPI.onFileOpened((data) => {
      if (!data) return;
      addOrFocusFile(data);
    });
  }

  window.electronAPI?.onMenuSave?.(() => {
    saveActiveTab();
  });

  window.electronAPI?.onMenuSaveAs?.(() => {
    saveActiveTabAs();
  });

  function newBlankTab() {
    const t = createTab(null, '');
    selectTab(t.id);
    layoutEditorSoon();
  }

  window.electronAPI?.onMenuNewFile?.(() => {
    newBlankTab();
  });

  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyN, () => {
    newBlankTab();
  });

  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
    saveActiveTab();
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyS, () => {
    saveActiveTabAs();
  });

  let treeWidth = 280;
  gutter.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = treeWidth;
    const onMove = (e2) => {
      treeWidth = Math.min(520, Math.max(180, startW + (e2.clientX - startX)));
      document.documentElement.style.setProperty('--tree-width', `${treeWidth}px`);
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
}

mountApp();
