// اختبار وحدة parseImportPayload و validateTenant من tenant-editor.js
// (يستبدل استيراد Firebase بوكيل محلي لأن CDN غير متاح في Node)
import fs from 'node:fs';

// محاكاة DOM بسيطة لتشغيل injectSharedStyles داخل Node
globalThis.document = {
  getElementById: () => null,
  createElement: () => ({ set textContent(v) {}, style: {} }),
  head: { appendChild: () => {} }
};

let src = fs.readFileSync('js/tenant-editor.js', 'utf8');
src = src.replace(
  /import \{[\s\S]*?\} from "https:\/\/www\.gstatic\.com[^"]*";/,
  'const collection=()=>{},doc=()=>{},getDoc=async()=>({exists:false}),getDocs=async()=>({forEach(){}}),setDoc=()=>{},updateDoc=()=>{},deleteDoc=()=>{},addDoc=()=>{},writeBatch=()=>({set(){},delete(){},commit(){}}),query=()=>{},where=()=>{};'
);
src = src.replace(
  /import \{ toast, chunkArray, esc, isValidSlug, copyText \} from "\.\/ui-utils\.js";/,
  `import { chunkArray, esc, isValidSlug } from "${process.cwd()}/js/ui-utils.js";`
);
fs.writeFileSync('/tmp/tenant-editor-test.mjs', src);
const m = await import('file:///tmp/tenant-editor-test.mjs');

const sample = JSON.stringify({
  slug: 'test-cafe', name: 'كافيه تجريبي', whatsapp: '+972 50 000 0000', currency: '₪',
  categories: [{ name: 'قهوة', products: [
    { name: 'اسبريسو', price: 8 },
    { title: 'لاتيه', sizes: { 'M': 12, 'L': 15 }, image: 'http://x.com/a.jpg', description: 'حليب' },
    { name: 'كولد برو', price: 14, extra: { name: 'فانيلا', price: 3 } }
  ]}],
  products: [{ name: 'صنف خارج الأقسام', cat: 'قسم غير موجود', price: 20 }]
});
const r = m.parseImportPayload(sample);
console.log('slug:', r.tenant.slug, '| whatsapp:', r.tenant.whatsapp);
console.log('categories:', r.categories.map(c => c.name).join(', '));
console.log('products:', r.products.length);
const latte = r.products.find(p => p.name === 'لاتيه');
console.log('لاتيه:', JSON.stringify({ hasSizes: latte.hasSizes, prices: latte.prices, img: latte.img, desc: latte.desc }));
console.log('اسبريسو:', JSON.stringify(r.products.find(p => p.name === 'اسبريسو').prices));
const cold = r.products.find(p => p.name === 'كولد برو');
console.log('كولد برو:', JSON.stringify({ extra: cold.extraData, hasExtras: cold.hasExtras }));
console.log('warnings:', JSON.stringify(r.warnings));
console.log('validate (requireSlug):', JSON.stringify(m.validateTenant(r.tenant, { requireSlug: true })));
const tj = m.tenantToJson({ slug: 's', name: 'X', whatsapp: '972', currency: '₪', active: true }, r.categories, r.products);
console.log('tenantToJson keys:', Object.keys(tj).join(','));
console.log('bad slug rejected:', m.validateTenant({ ...r.tenant, slug: 'BAD SLUG' }, { requireSlug: true }).length > 0);
console.log('no whatsapp rejected:', m.validateTenant({ ...r.tenant, whatsapp: '' }, { requireSlug: true }).length > 0);
console.log('bad logo rejected:', m.validateTenant({ ...r.tenant, logo: 'notaurl' }, { requireSlug: true }).length > 0);

// ملفات الأمثلة يجب أن تكون JSON صالحة وتقبلها المحلل
for (const f of ['examples/restaurant-template.json', 'examples/example-full.json', 'examples/example-coffee-shop.json']) {
  const raw = fs.readFileSync(f, 'utf8');
  const parsed = JSON.parse(raw); // template يحوي مفتاح _تعليمات لكن JSON صالح
  const res = m.parseImportPayload(raw);
  const errs = m.validateTenant(res.tenant, { requireSlug: true });
  console.log(f, '→ cats:', res.categories.length, '| prods:', res.products.length, '| validateErrors:', errs.length ? errs.join(';') : 'none');
}
