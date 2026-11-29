import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain browser module without types
import * as merge from '../../apps/web/src/toolbar-merge.js';

const M = merge as Record<'toolbarAbove' | 'mergeToolbars' | 'onSeveralLines', (...a: any[]) => any>;

// just enough of an element tree
class El {
  tagName: string;
  names: Set<string>;
  children: El[] = [];
  parentElement: El | null = null;
  textContent = '';
  constructor(tag: string, cls = '', ...kids: El[]) {
    this.tagName = tag.toUpperCase();
    this.names = new Set(cls.split(' ').filter(Boolean));
    this.append(...kids);
  }
  classList = {
    contains: (c: string) => this.names.has(c),
    add: (c: string) => void this.names.add(c),
    remove: (c: string) => void this.names.delete(c),
  };
  get previousElementSibling(): El | null {
    const all = this.parentElement?.children ?? [];
    return all[all.indexOf(this) - 1] ?? null;
  }
  get isConnected(): boolean {
    return this.names.has('root') || !!this.parentElement?.isConnected;
  }
  before(k: El): void {
    const parent = this.parentElement!;
    k.remove();
    k.parentElement = parent;
    parent.children.splice(parent.children.indexOf(this), 0, k);
  }
  remove(): void {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }
  append(...kids: El[]): void {
    for (const k of kids) {
      k.remove();
      k.parentElement = this;
      this.children.push(k);
    }
  }
  prepend(k: El): void {
    this.append(k);
    this.children.unshift(this.children.pop()!);
  }
  querySelectorAll(): El[] {
    const found: El[] = [];
    const walk = (e: El) => {
      if (e.names.has('table-tools') && e.parentElement?.names.has('table-block')) found.push(e);
      e.children.forEach(walk);
    };
    walk(this);
    return found;
  }
}
const list = () => {
  const tools = new El('div', 'table-tools');
  const block = new El('div', 'table-block', tools, new El('div', 'table-wrap'));
  return { tools, block };
};
const words = (el: El) => ((el.textContent = 'words'), el);

test('the tools of a list go up into the toolbar above it, through the boxes around the list', () => {
  const bar = new El('div', 'toolbar', new El('button'));
  const { tools, block } = list();
  const root = new El('main', 'root', bar, new El('div', '', new El('div', '', block)));
  M.mergeToolbars(root, new Map());
  assert.equal(tools.parentElement, bar);
  assert.ok(bar.names.has('has-table-tools'));
});

test('a heading or a card between them keeps the list apart', () => {
  const a = list();
  const b = list();
  const root = new El('main', 'root', new El('div', 'toolbar'), words(new El('h3')), a.block, new El('div', 'toolbar'), new El('section', 'card', b.block));
  M.mergeToolbars(root, new Map());
  assert.equal(a.tools.parentElement, a.block);
  assert.equal(b.tools.parentElement, b.block);
});

test('a line of help between them does not', () => {
  const bar = new El('div', 'toolbar');
  const { tools, block } = list();
  M.mergeToolbars(new El('main', 'root', bar, words(new El('p')), block), new Map());
  assert.equal(tools.parentElement, bar);
});

test('a redrawn list replaces its tools in the toolbar instead of adding more', () => {
  const bar = new El('div', 'toolbar');
  const first = list();
  const host = new El('div', '', first.block);
  const root = new El('main', 'root', bar, host);
  const moved = new Map();
  M.mergeToolbars(root, moved);
  first.block.remove();
  const second = list();
  host.append(second.block);
  M.mergeToolbars(root, moved);
  assert.deepEqual(bar.children, [second.tools]);
  assert.equal(moved.size, 1);
});

test('when the toolbar is drawn again the tools move into the new one', () => {
  const old = new El('div', 'toolbar');
  const { tools, block } = list();
  const root = new El('main', 'root', old, block);
  const moved = new Map();
  M.mergeToolbars(root, moved);
  old.remove();
  const fresh = new El('div', 'toolbar');
  root.prepend(fresh);
  M.mergeToolbars(root, moved);
  assert.equal(tools.parentElement, fresh);
});

test('a second list under the same toolbar keeps its own line', () => {
  const bar = new El('div', 'toolbar');
  const a = list();
  const b = list();
  M.mergeToolbars(new El('main', 'root', bar, a.block, b.block), new Map());
  assert.equal(a.tools.parentElement, bar);
  assert.equal(b.tools.parentElement, b.block);
});

test('a button standing alone above a list gets one line with it', () => {
  const button = new El('button', 'btn');
  const { tools, block } = list();
  const root = new El('main', 'root', button, block);
  M.mergeToolbars(root, new Map(), () => new El('div'));
  const line = button.parentElement!;
  assert.deepEqual(line.children, [button, tools]);
  assert.ok(line.names.has('tool-line'));
  assert.equal(root.children[0], line);
});

test('a row of buttons takes the tools; tabs and other rows do not', () => {
  const row = new El('div', 'actions', new El('button'), new El('button'));
  const a = list();
  const tabs = new El('div', 'tabs', new El('button'));
  const b = list();
  M.mergeToolbars(new El('main', 'root', row, a.block, tabs, b.block), new Map());
  assert.equal(a.tools.parentElement, row);
  assert.equal(b.tools.parentElement, b.block);
});

test('a toolbar that empties itself takes the tools in again', () => {
  const bar = new El('div', 'toolbar', new El('button'));
  const { tools, block } = list();
  const root = new El('main', 'root', bar, block);
  const moved = new Map();
  M.mergeToolbars(root, moved);
  for (const child of [...bar.children]) child.remove(); // what replaceChildren() does to a toolbar
  bar.append(new El('button'));
  M.mergeToolbars(root, moved);
  assert.equal(tools.parentElement, bar);
});

test('Columns, Download CSV and the page buttons are pushed to the right end of the line', () => {
  const css = readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', 'flat.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.tool-line\.has-table-tools > \.table-tools > \.col-picker,\s*\.table-tools > \.col-picker\s*\{\s*margin-left:\s*auto/);
  assert.match(css, /:not\(:has\(\.col-picker\)\) > :is\(button, a\.btn, \.row-actions, details\)\s*\{\s*margin-left:\s*auto/);
});

test('buttons of slightly different heights count as one line; a wrapped one does not', () => {
  assert.equal(M.onSeveralLines([100, 104, 99]), false);
  assert.equal(M.onSeveralLines([100, 150]), true);
  assert.equal(M.onSeveralLines([]), false);
});

test('the main action stands last, at the far right of the line', () => {
  const css = readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', 'flat.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.tool-line\.has-table-tools > \.btn\.primary\s*\{\s*order:\s*9/);
});

test("a list's Download CSV is hidden when the page's own toolbar already has one", () => {
  const btn = (text: string) => ({ textContent: text, hidden: false, dataset: {} as Record<string, string> });
  const pageCsv = btn('Download CSV');
  const listCsv = btn('Download CSV');
  const columns = btn('Columns');
  const tools = {
    contains: (b: unknown) => b === listCsv || b === columns,
    querySelectorAll: (sel: string) => (sel.includes('input') ? [] : [listCsv, columns]),
  };
  const bar = { querySelectorAll: (sel: string) => (sel.includes('input') ? [] : [pageCsv, listCsv, columns]) };
  (merge as any).hideTwinButtons(bar, tools);
  assert.equal(listCsv.hidden, true);
  assert.equal(columns.hidden, false);
  assert.equal(pageCsv.hidden, false);
});

test("a list's own search box is hidden when the page already has a search box on that line", () => {
  const pageSearch = { hidden: false, dataset: {} as Record<string, string> };
  const listSearch = { hidden: false, dataset: {} as Record<string, string> };
  const tools = { contains: (x: unknown) => x === listSearch, querySelectorAll: (sel: string) => (sel.includes('table-search') ? [listSearch] : []) };
  const bar = { querySelectorAll: (sel: string) => (sel.includes('search') ? [pageSearch, listSearch] : []) };
  (merge as any).hideTwinButtons(bar, tools);
  assert.equal(listSearch.hidden, true);
  assert.equal(pageSearch.hidden, false);
});
