import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
// Load the dependency-free client without changing the application's module mode.
const source = await readFile(new URL('../lib/base44-api.js', import.meta.url), 'utf8');
const api = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const property = { id: 'crm-id', custom_id: 'A1149', status: 'available', price: 265000000,
  images: ['https://base44.app/photo.png'], listing_type: 'venta', description: '<script>x</script>' };
function response(t, body, status = 200) {
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.ok(url.startsWith('https://alsasa-crm-9f762688.base44.app/functions/publicApi'));
    return new Response(JSON.stringify(body), { status });
  });
}
test('catalog keeps CRM price/photos and excludes retired, contracted and hidden stock', async t => {
  response(t, {properties: [property, {...property, custom_id:'A1116', status:'off_market'},
    {...property, custom_id:'A1166',status:'under_contract'}, {...property,web_visible:false}]});
  const rows = await api.getBase44Properties();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].price, '265.000.000');
  assert.deepEqual(rows[0].gallery, property.images);
  assert.ok(!rows[0].content.includes('<script>'));
});
test('empty public inventory is valid', async t => {
  response(t, {properties: []}); assert.deepEqual(await api.getBase44Properties(), []);
});
test('malformed upstream data throws rather than publishing an empty catalog', async t => {
  response(t, {error:'unavailable'}); await assert.rejects(api.getBase44Properties());
});
test('upstream outage throws without a WordPress fallback', async t => {
  response(t, {}, 503); await assert.rejects(api.getBase44Properties(), /503/);
});
test('missing property returns null', async t => {
  response(t, {}, 404); assert.equal(await api.getBase44PropertyById('A1167'), null);
});
test('retired property detail is not published even if upstream returns it', async t => {
  response(t, {property:{...property,status:'off_market'}});
  assert.equal(await api.getBase44PropertyById('A1116'), null);
});
test('renta is displayed as Arriendo and old code format is accepted', async t => {
  response(t, {property:{...property,listing_type:'renta'}});
  assert.equal((await api.getBase44PropertyById('ID: A1149')).action,'Arriendo');
  assert.equal(api.normalizePropertyCode('ID%3A%20A1149'),'A1149');
});
test('catalog entry points have no WordPress network or bridge fallback', async () => {
  const entry = await readFile(new URL('../lib/wp-api.js', import.meta.url), 'utf8');
  assert.doesNotMatch(entry, /admin\.alsasa\.co|wordpress-bridge|fetch\(/);
});

test('catalog and detail keep the public code even without a free-text ID', async t => {
  const record = { ...property, custom_id: 'a1175', description: 'Casa finca' };
  response(t, { properties: [record], property: record });
  const [card] = await api.getBase44Properties();
  const detail = await api.getBase44PropertyById('A1175');
  for (const entry of [card, detail]) {
    assert.equal(entry.publicCode, 'A1175');
    assert.equal(entry.content, 'Casa finca');
  }
});
test('only remove standalone matching codes and keep the rest escaped', async t => {
  response(t, { properties: ['ID:A1149', 'ID A 1149', 'D:A1149'].map(label => ({
    ...property, description: label + '\r\n<texto>\nID: A9999\nVisita A1149'
  })) });
  for (const row of await api.getBase44Properties()) {
    assert.equal(row.content, '&lt;texto&gt;<br />ID: A9999<br />Visita A1149');
  }
});
test('never use an internal id as a public label', async t => {
  const id = 'abcdef123456789012345678';
  response(t, { properties: [null, id, 'A1149 extra'].map(custom_id => ({ ...property, id, custom_id })) });
  for (const row of await api.getBase44Properties()) assert.equal(row.publicCode, '');
});

test('A1175: terreno y construcción se muestran separados y no se extrapolan', async t => {
  const farm = { ...property, custom_id: 'A1175', square_feet: 2600,
    description: 'Área del Terreno: 2.600 m²\nÁrea Construida: 600 m²' };
  response(t, { property: farm, properties: [farm, { ...farm, custom_id: 'A1198' }] });
  const [card, other] = await api.getBase44Properties();
  const detail = await api.getBase44PropertyById('A1175');
  assert.deepEqual(card.separateAreas, [
    { label: 'Terreno', value: '2.600 m²' }, { label: 'Área Construida', value: '600 m²' }
  ]);
  assert.deepEqual(detail.separateAreas, card.separateAreas);
  assert.equal(other.separateAreas, null);
});
test('A1175: si cambia la fuente no usar el terreno como área construida', async t => {
  response(t, { property: { ...property, custom_id: 'A1175', square_feet: 2600,
    description: 'Área del Terreno: 2.600 m²\nÁrea Construida: 750 m²' } });
  assert.deepEqual((await api.getBase44PropertyById('A1175')).separateAreas, []);
});

test('A1142: separar lote y construcción aunque la descripción repita ambas medidas', async t => {
  const house = { ...property, custom_id: 'A1142', square_feet: 200,
    description: '🏗️ Área Construida\n192, m²\n🌿 Lote: 200 m²\nArea del lote: 200 M2\nÁrea Construida: 192  M2' };
  response(t, { property: house, properties: [house,
    { ...house, square_feet: 192 },
    { ...house, description: house.description.replace('192  M2', '200 M2') },
    { ...house, description: 'Lote: 200 m²' }] });
  const [card, wrongField, conflict, incomplete] = await api.getBase44Properties();
  const detail = await api.getBase44PropertyById('A1142');
  assert.deepEqual(card.separateAreas, [
    { label: 'Lote', value: '200 m²' }, { label: 'Área Construida', value: '192 m²' }
  ]);
  assert.deepEqual(detail.separateAreas, card.separateAreas);
  assert.doesNotMatch(detail.content, /192, m²/);
  for (const row of [wrongField, conflict, incomplete]) assert.deepEqual(row.separateAreas, []);
});

test('typed lot and built areas reach both catalog and detail without using legacy value', async t => {
  const typed = { ...property, square_feet: 3000, lot_area_m2: 2600, built_area_m2: 600.25 };
  response(t, { properties: [typed], property: typed });
  const [card] = await api.getBase44Properties();
  const detail = await api.getBase44PropertyById('A1149');
  assert.deepEqual(card.separateAreas, [
    { label: 'Área del lote', value: '2.600 m²' },
    { label: 'Área construida', value: '600,25 m²' },
  ]);
  assert.deepEqual(detail.separateAreas, card.separateAreas);
});
test('one typed area never borrows the other from legacy or a prior guarded override', async t => {
  const lot = { ...property, custom_id: 'A1175', square_feet: 2600, lot_area_m2: 2600,
    built_area_m2: null, description: 'Terreno: 2.600 m²\\nÁrea Construida: 600 m²' };
  const apartment = { ...property, lot_area_m2: 0, built_area_m2: 47.71 };
  response(t, { properties: [lot, apartment, { ...property, lot_area_m2: '900', built_area_m2: -1 }] });
  const [land, built, unknown] = await api.getBase44Properties();
  assert.deepEqual(land.separateAreas, [{label:'Área del lote', value:'2.600 m²'}]);
  assert.deepEqual(built.separateAreas, [{label:'Área construida', value:'47,71 m²'}]);
  assert.equal(unknown.separateAreas, null);
});
