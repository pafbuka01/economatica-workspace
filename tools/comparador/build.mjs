#!/usr/bin/env node
/**
 * Monta o artefato "Comparador de fundos" a partir dos dados brutos da Economatica.
 *
 *   node tools/comparador/build.mjs
 *
 * Entrada : data/raw/ — catálogo (funds*.json), cotas, patrimônio, índices,
 *           cadastro e carteiras (gravados por extract.py) e rankings (*_peer.json)
 * Saída   : data/economatica-fundos.json e artifacts/comparador-fundos.html
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const RAW = path.join(HERE, 'data', 'raw');
const read = (f) => JSON.parse(fs.readFileSync(path.join(RAW, f), 'utf8'));
const exists = (f) => fs.existsSync(path.join(RAW, f));

/* Último pregão em que TODOS os fundos têm cota. Alguns já publicaram depois
   disso, mas comparar datas finais diferentes daria vantagem a uns. */
const ASOF = '2026-12-18';
const WINDOW_START = '2021-08-01';
const CATEGORIES = ['Multimercado', 'Ações', 'Renda Fixa'];
const DEFAULTS = ['678325', '040177', '010431', '391573'];

/* Fora da base, com motivo explícito: descartar em silêncio esconderia erro de coleta. */
const EXCLUDED = {
  370126: 'Exploritas Alpha LatAm — cisão de cota em out/2026 partiu a série',
  447501: 'Velt Faria Lima II — cota parada desde 2026-10-07',
  336106: 'Studio 15 — cota parada desde 2026-08-06',
  546331: 'Giant Zarathustra — cota parada desde 2026-09-02',
  262854: 'SPX Raptor II — cota parada desde 2026-08-31'
};

/* Fundos que trocaram de nome ou de casa, conforme o cadastro atual. O nome
   antigo continua valendo na busca. */
const RENAMED = {
  391573: { name: 'Leto Corporate', ex: 'JGP Corporate', manager: 'Leto Asset Management' },
  453595: { name: 'Bradesco Reno Macro', ex: 'Gávea Macro', manager: 'Bradesco' },
  550353: { name: 'Itaú Solana Long Only', ex: 'Solana Ações', manager: 'Itaú Asset' },
  540285: { ex: 'Clave Gestora', manager: 'BTG Pactual Asset' },
  497290: { ex: 'Equitas Investimentos', manager: 'Drýs Capital' },
  459356: { manager: 'Ibiuna Ações' },
  530050: { manager: 'Franklin Templeton' },
  509884: { manager: 'AZ Quest' }, 145327: { manager: 'AZ Quest' }, 323683: { manager: 'Bahia Asset' },
  219436: { manager: 'Brasil Capital' }, 109215: { manager: 'SulAmérica' }, 678325: { manager: 'TC Pandhora' },
  258067: { manager: 'Itaú Asset' }, 330191: { manager: 'Itaú Asset' }, 293075: { manager: 'BTG Pactual Asset' },
  391247: { manager: 'Absolute Investimentos' }, 381934: { manager: 'Capitânia' }, 522775: { manager: 'Tarpon' }
};

/* Referência por tipo de fundo. Comparar crédito privado com Ibovespa produzia
   tracking error e captura sem significado. */
const REF_BY_CAT = { Multimercado: 'IHFA', Ações: 'IBOV', 'Renda Fixa': 'CDI' };
const REF_OVERRIDE = {
  160253: 'IBOV', // multimercado no registro, mas ~90% em ações e performance sobre o Ibovespa
  526827: 'CDI', // multimercado no registro, ~90% em crédito privado
  530050: 'IMAB' // debêntures de infraestrutura: o risco é juro real
};

const catalog = [];
for (const file of ['funds.json', 'funds2.json', 'funds3.json'])
  for (const f of read(file).funds)
    if (!EXCLUDED[f.fund_id] && !catalog.some((c) => c.fund_id === f.fund_id)) catalog.push(f);

const cotas = read('cotas.json');
const indices = read('indices.json');
const cadastro = read('cadastro.json');
const patrimonio = read('patrimonio.json');
const carteiras = read('carteiras.json');

const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;
const cut = (s) => s.filter(([d]) => d <= ASOF);

/* Série truncada não dá erro: dá métrica errada. Confere pontas e densidade. */
for (const f of catalog) {
  const s = cut(cotas[f.fund_id] || []);
  const id = `${f.fund_id} (${f.short_name})`;
  if (!s.length) throw new Error(`${id}: sem cotas`);
  const first = s[0][0];
  const last = s[s.length - 1][0];
  const start = f.start_date > WINDOW_START ? f.start_date : WINDOW_START;
  if (days(start, first) > 12) throw new Error(`${id}: série começa tarde, em ${first}`);
  if (last !== ASOF) throw new Error(`${id}: última cota ${last}, esperado ${ASOF}`);
  if (s.length < (days(first, last) * 5 * 0.85) / 7) throw new Error(`${id}: série com buracos`);
  if (s.some(([, v]) => !(v > 0))) throw new Error(`${id}: cota inválida`);
  if (!cadastro[f.fund_id] || !carteiras[f.fund_id]) throw new Error(`${id}: sem cadastro ou carteira`);
}

const masterDates = [
  ...new Set([...Object.values(cotas), ...Object.values(indices)].flatMap((s) => cut(s).map(([d]) => d)))
].sort();
const idxOf = new Map(masterDates.map((d, i) => [d, i]));

function pack(series) {
  const s = cut(series);
  const start = idxOf.get(s[0][0]);
  const v = new Array(idxOf.get(s[s.length - 1][0]) - start + 1).fill(null);
  for (const [d, x] of s) v[idxOf.get(d) - start] = Number(x.toPrecision(9));
  return { s: start, v };
}

const tidy = (m) =>
  (m || '')
    .replace(/\s+(Administradora|Gestora|Gestão|Gestao|Asset Management)\s+(de|e)\s+.*$/i, '')
    .replace(/[\s,]+(Ltda|Lt|S\.?\/?A\.?|Sa|S\/A Dtvm)\.?$/i, '')
    .replace(/\bItau\b/g, 'Itaú').replace(/\bJgp\b/g, 'JGP').replace(/\bAz\b/g, 'AZ').replace(/\bBc\b/, 'BC')
    .trim();

/* Taxa: quando o último regulamento só informou a máxima, o valor "corrente"
   da base é resto de regulamento antigo — mostramos a máxima. */
function fees(c) {
  if (/não capturada/i.test(c.nota_adm)) return { adm: null, max: null, nd: 1 };
  if (/Somente a Taxa Máxima/i.test(c.nota_adm)) return { adm: null, max: c.adm_max };
  return { adm: c.adm, max: c.adm_max };
}
const BENCH_NAME = { 'IBOVESPA FECHAMENTO': 'Ibovespa', IBOVESPA: 'Ibovespa', OUTROS: 'outro índice' };

const peerTotals = read('peer_totals.json').denominators;
const assets = {};
for (const f of catalog) {
  const id = f.fund_id;
  const c = cadastro[id];
  const r = RENAMED[id] || {};
  const cart = carteiras[id];
  const mix = {};
  for (const [, cl, w] of cart.pos) mix[cl] = (mix[cl] || 0) + w;
  if (cart.caixa > 0.001 || mix.Caixa) mix['Caixa e compromissadas'] = (mix.Caixa || 0) + cart.caixa;
  delete mix.Caixa;
  const pl = patrimonio[id];
  const flow = pl[pl.length - 1];
  const a = (assets[id] = {
    name: r.name || f.short_name,
    ex: r.ex || null,
    full: c.nome,
    cat: f.category,
    ref: REF_OVERRIDE[id] || REF_BY_CAT[f.category],
    manager: r.manager || tidy(f.manager),
    ...pack(cotas[id]),
    info: {
      cnpj: c.cnpj,
      inicio: c.inicio,
      publico: c.publico,
      sub: c.sub,
      ...fees(c),
      perf: c.perf == null || c.perf === '' ? null : Number(c.perf),
      perfB: c.perf_bench ? BENCH_NAME[c.perf_bench] || c.perf_bench : null,
      min: c.min,
      d: [c.liq.subscription_days ?? null, c.liq.redemption_conversion_days ?? null, c.liq.redemption_payment_days ?? null],
      lock: c.liq.initial_lockup_days || null,
      exit: Number(c.liq.exit_fee) || null,
      reg: c.reg && /^https?:\/\/(web|sistemas)\.cvm\.gov\.br\//.test(c.reg) ? c.reg : null,
      flow12: flow[1],
      pl: pl.slice(0, -1).filter(([m]) => m <= ASOF.slice(0, 7)).map(([m, v, h]) => [m, Math.round(v / 1e4) / 100, h])
    },
    cart: {
      m: cart.mes,
      net: cart.net,
      short: cart.short,
      mix: Object.entries(mix).map(([k, w]) => [k, Number(w.toFixed(4))]).filter(([, w]) => w >= 0.005).sort((x, y) => y[1] - x[1]),
      pos: cart.pos.filter(([, cl, w]) => w >= 0.001 && cl !== 'Caixa').map(([n, cl, w, code]) => [n, cl, w, code])
    }
  });

  if (!exists(`${id}_peer.json`)) continue;
  const p = read(`${id}_peer.json`);
  const n = peerTotals[p.anbima_class];
  if (!n) continue;
  a.cls = p.anbima_class;
  a.top = {};
  for (const k of ['ret_1m', 'ret_ytd', 'ret_12m', 'sharpe']) {
    const count = p.rank_counts?.[k];
    if (count == null || !n[k]) continue;
    if (count > n[k]) throw new Error(`${id}: contagem ${k} maior que a classe`);
    a.top[k] = Number((count / n[k]).toFixed(4));
  }
  const m = p.metrics || {};
  a.off = { asof: m.metrics_as_of ?? null, beta: m.beta_1y ?? null, corr: m.correlation_12m ?? null, te: m.tracking_error_1y ?? null };
}
assets.IBOV = { name: 'Ibovespa', cat: null, ...pack(indices.IBOV) };
assets.CDI = { name: 'CDI', cat: null, ...pack(indices.CDI_ACUM) };
assets.IHFA = { name: 'IHFA', cat: null, ...pack(indices.IHFA) };
assets.IMAB = { name: 'IMA-B', cat: null, ...pack(indices.IMAB) };

/* ---- métricas usadas só na verificação (mesmas fórmulas da página) ---- */
export function metricsFor(values) {
  const n = values.length;
  const cum = values[n - 1] / values[0] - 1;
  const rets = values.slice(1).map((v, i) => v / values[i] - 1);
  const k = rets.length;
  const mean = rets.reduce((a, b) => a + b, 0) / k;
  const sd = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / (k - 1));
  let peak = values[0];
  let maxdd = 0;
  for (const v of values) {
    if (v > peak) peak = v;
    maxdd = Math.min(maxdd, v / peak - 1);
  }
  return { cum: cum * 100, cagr: (Math.pow(1 + cum, 252 / k) - 1) * 100, vol: sd * Math.sqrt(252) * 100, maxdd: maxdd * 100, days: n };
}
export function windowValues(asset, from, to) {
  return asset.v.filter((v, i) => v !== null && masterDates[asset.s + i] >= from && masterDates[asset.s + i] <= to);
}

const dataset = {
  source: 'Economatica',
  peerTotals,
  asof: ASOF,
  dates: masterDates,
  categories: CATEGORIES,
  defaults: DEFAULTS.filter((id) => assets[id]),
  order: CATEGORIES.flatMap((cat) =>
    catalog.filter((f) => f.category === cat).map((f) => f.fund_id)
      .sort((x, y) => assets[x].name.localeCompare(assets[y].name, 'pt-BR'))),
  assets
};
if (dataset.order.length !== catalog.length) throw new Error('ordem não cobre todos os fundos');

const json = JSON.stringify(dataset);
fs.writeFileSync(path.join(HERE, 'data', 'economatica-fundos.json'), json);
const template = fs.readFileSync(path.join(HERE, 'template.html'), 'utf8');
if (!template.includes('__DATA__')) throw new Error('template sem marcador __DATA__');
const out = path.join(REPO, 'artifacts', 'comparador-fundos.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, template.replace('__DATA__', () => json.replace(/</g, '\\u003c')));
console.log(`${catalog.length} fundos, ${masterDates.length} datas até ${ASOF}, ${(fs.statSync(out).size / 1024).toFixed(0)} KB → ${out}`);

export { assets, masterDates, dataset };
