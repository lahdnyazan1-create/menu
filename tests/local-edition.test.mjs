import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalStore } from '../js/ops/data/local-store.js';
import { buildDemoState } from '../js/ops/data/seed.js';
import { createActions } from '../js/ops/ui/actions.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function actionsFor(state) {
    const store = createLocalStore({ initialState: state });
    const app = { store, user: { name: 'test' }, toast() {}, rerender() {}, canWrite: () => true };
    return { store, actions: createActions(app) };
}

test('المنيو: إضافة صنف وتعديله وإخفاؤه وحذفه', () => {
    const state = buildDemoState();
    const { store, actions } = actionsFor(state);
    const before = store.getState().products.length;
    const category = store.getState().categories[0].id;

    actions.saveProduct({ name: 'صنف اختبار', cat: category, price: 12.5, desc: 'وصف', active: true });
    const product = store.getState().products.find(p => p.name === 'صنف اختبار');
    assert.ok(product, 'يجب إضافة الصنف');
    assert.equal(store.getState().products.length, before + 1);
    assert.equal(product.prices['عادي'], 12.5);

    actions.toggleProduct(product.id);
    assert.equal(store.getState().products.find(p => p.id === product.id).active, false);

    actions.saveProduct({ id: product.id, name: 'صنف معدّل', cat: category, price: 15, active: true });
    assert.equal(store.getState().products.find(p => p.id === product.id).name, 'صنف معدّل');

    actions.deleteProduct(product.id);
    assert.equal(store.getState().products.some(p => p.id === product.id), false);
});

test('المنيو: لا يمكن حذف تصنيف يحتوي أصنافاً', () => {
    const state = buildDemoState();
    const { store, actions } = actionsFor(state);
    const category = store.getState().products[0].cat;

    actions.deleteCategory(category);
    assert.ok(store.getState().categories.some(c => c.id === category), 'يجب رفض حذف تصنيف مستخدم');
});

test('النسخة المحلية: منفصلة عن Firebase وفيها كل الميزات والمنيو', () => {
    const boot = readFileSync(path.join(root, 'local', 'boot.js'), 'utf8');
    const html = readFileSync(path.join(root, 'local', 'index.html'), 'utf8');

    assert.doesNotMatch(boot, /from\s+['"][^'"]*(firebase|firestore|cloud)/i);
    assert.match(boot, /localEdition/);
    assert.match(boot, /'menu'|'pos'/);
    assert.match(html, /\/local\/boot\.js/);
    assert.match(html, /manifest\.json/);

    const app = readFileSync(path.join(root, 'js', 'ops', 'ui', 'app.js'), 'utf8');
    assert.match(app, /menu: \{ \.\.\.menu/);
});
