#!/usr/bin/env node
/**
 * Monta o artefato "Comparador de fundos" a partir dos dados brutos da Economatica.
 *
 *   node tools/comparador/build.mjs [dirDadosBrutos]
 *
 * Entrada  : funds.json (catálogo) + <fund_id>_a|b.json (cotas) + ibov_*.json + cdi.json
 * Saída    : tools/comparador/data/economatica-fundos.json  (dataset consolidado)
 *            artifacts/comparador-fundos.html               (página autocontida)
 *
 * A curva do CDI não vem pronta: a Economatica publica a taxa anual por dia útil,
 * então ela é acumulada aqui por (1 + i)^(1/252), convenção do mercado brasileiro.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const RAW = process.argv[2] || path.join(HERE, 'data', 'raw');

const read = (f) => JSON.parse(fs.readFileSync(path.join(RAW, f), 'utf8'));
const exists = (f) => fs.existsSync(path.join(RAW, f));

/* ------------------------------------------------------------------ *
 * Catálogo
 * ------------------------------------------------------------------ */

const CATEGORIES = ['Multimercado', 'Ações', 'Renda Fixa'];

/* O catálogo foi montado em rodadas: funds2 é a ampliação, funds3 as inclusões
   pedidas caso a caso. Ordem importa só para desempate de fund_id repetido. */
const catalog = [];
const seen = new Set();
for (const file of ['funds.json', 'funds2.json', 'funds3.json']) {
  if (!exists(file)) continue;
  for (const f of read(file).funds) {
    if (seen.has(f.fund_id)) continue;
    if (!CATEGORIES.includes(f.category)) {
      throw new Error(`categoria inválida em ${f.fund_id}: ${f.category}`);
    }
    seen.add(f.fund_id);
    catalog.push(f);
  }
}

/**
 * Fundos que caíram na atualização de dez/2026. A exclusão é explícita e com
 * motivo de propósito: descartar em silêncio quem falha nos guards esconderia
 * erro de coleta no meio de problema real de dado.
 */
const EXCLUDED = {
  '370126':
    'Exploritas Alpha LatAm — a Economatica marca data_quality "suspect": cisão de cota em out/2026 partiu a série (vol 114% a.a., beta 4,5)',
  '447501': 'Velt Faria Lima II — cota parada desde 2026-10-07',
  '336106': 'Studio 15 — cota parada desde 2026-08-06',
  '546331': 'Giant Zarathustra — cota parada desde 2026-09-02',
  '262854': 'SPX Raptor II — cota parada desde 2026-08-31'
};

const dropped = catalog.filter((f) => EXCLUDED[f.fund_id]);
for (let i = catalog.length - 1; i >= 0; i--) {
  if (EXCLUDED[catalog[i].fund_id]) catalog.splice(i, 1);
}
if (dropped.length) {
  console.log(`excluídos  : ${dropped.length} fundos`);
  for (const f of dropped) console.log(`  - ${EXCLUDED[f.fund_id]}`);
}

/* ------------------------------------------------------------------ *
 * Séries brutas
 * ------------------------------------------------------------------ */

/**
 * Concatena fatias, remove duplicatas de data e ordena. Aceita tanto o formato
 * compacto ([data, valor]) quanto o objeto cru da API ({date, close|cota}).
 */
function joinSlices(files) {
  const byDate = new Map();
  for (const f of files) {
    if (!exists(f)) throw new Error(`arquivo ausente: ${f}`);
    for (const point of read(f).series) {
      const [date, value] = Array.isArray(point)
        ? point
        : [point.date, point.close ?? point.cota];
      if (typeof date !== 'string' || typeof value !== 'number' || !isFinite(value)) {
        throw new Error(`ponto inválido em ${f}: ${JSON.stringify(point)}`);
      }
      byDate.set(date, value);
    }
  }
  return [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

const WINDOW_START = '2021-08-01';
const MIN_LAST_DATE = '2026-11-28';

const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;

/**
 * Uma série truncada não dá erro em lugar nenhum: ela só produz métricas
 * silenciosamente erradas. Aqui checamos as duas pontas e a densidade — sem
 * exigir 5 anos de todo mundo, porque fundo novo (TC Cosmos, de nov/2022)
 * legitimamente tem menos pregões.
 */
const funds = new Map();
for (const f of catalog) {
  const series = joinSlices([`${f.fund_id}_a.json`, `${f.fund_id}_b.json`, `${f.fund_id}_c.json`]);
  const id = `${f.fund_id} (${f.short_name})`;
  const first = series[0][0];
  const last = series[series.length - 1][0];

  const expectedStart = f.start_date > WINDOW_START ? f.start_date : WINDOW_START;
  if (first > addDays(expectedStart, 12)) {
    throw new Error(`${id}: série começa em ${first}, tarde demais para um fundo de ${expectedStart}`);
  }
  if (last < MIN_LAST_DATE) {
    throw new Error(`${id}: série termina em ${last} — cota desatualizada ou coleta truncada`);
  }
  const expectedPoints = (daysBetween(first, last) * 5) / 7;
  if (series.length < expectedPoints * 0.85) {
    throw new Error(
      `${id}: ${series.length} pontos entre ${first} e ${last}, esperado ~${Math.round(expectedPoints)} — série com buracos`
    );
  }
  funds.set(f.fund_id, series);
}

const ibov = joinSlices([1, 2, 3, 4, 5, 6].map((n) => `ibov_${n}.json`));

/* ------------------------------------------------------------------ *
 * Calendários
 * ------------------------------------------------------------------ */

/** Dias úteis dos fundos (é o calendário do CDI também). */
const fundDates = [...new Set([...funds.values()].flatMap((s) => s.map(([d]) => d)))].sort();
const masterDates = [...new Set([...fundDates, ...ibov.map(([d]) => d)])].sort();
const idxOf = new Map(masterDates.map((d, i) => [d, i]));

/* ------------------------------------------------------------------ *
 * CDI — acumula a taxa anual publicada em cada dia útil
 * ------------------------------------------------------------------ */

/* As duas coletas de CDI se emendam; pontos de mudança repetidos (a primeira
   data de uma coleta repete a taxa vigente) são colapsados. */
const changes = [];
for (const file of ['cdi.json', 'cdi2.json']) {
  if (!exists(file)) continue;
  for (const [date, rate] of read(file).rate_changes) {
    if (changes.length && changes[changes.length - 1][1] === rate) continue;
    changes.push([date, rate]);
  }
}
changes.sort((a, b) => (a[0] < b[0] ? -1 : 1));

/** Taxa vigente em cada data do calendário dos fundos (forward-fill). */
function rateOn(dates) {
  const out = [];
  let ci = 0;
  let current = changes[0][1];
  for (const d of dates) {
    while (ci < changes.length && changes[ci][0] <= d) {
      current = changes[ci][1];
      ci++;
    }
    out.push(current);
  }
  return out;
}

const cdiDates = fundDates.filter((d) => d >= changes[0][0]);
const rates = rateOn(cdiDates);

/**
 * Duas convenções possíveis para o fator do dia i: a taxa do próprio dia, ou a
 * do dia anterior. Geramos as duas e a verificação escolhe a que bate com o
 * risk_stats da Economatica.
 */
function accumulate(offset) {
  const out = [1];
  for (let i = 1; i < cdiDates.length; i++) {
    const r = rates[Math.max(0, i - offset)];
    out.push(out[i - 1] * Math.pow(1 + r / 100, 1 / 252));
  }
  return out;
}

const cdiVariants = { same: accumulate(0), prev: accumulate(1) };

/* ------------------------------------------------------------------ *
 * Empacotamento
 * ------------------------------------------------------------------ */

const round = (v) => Number(v.toPrecision(10));

/** Alinha uma série ao calendário-mestre: índice inicial + valores (null nos buracos). */
function pack(series) {
  const start = idxOf.get(series[0][0]);
  const end = idxOf.get(series[series.length - 1][0]);
  const v = new Array(end - start + 1).fill(null);
  for (const [date, value] of series) v[idxOf.get(date) - start] = round(value);
  return { s: start, v };
}

function buildAssets(cdiVariant) {
  const assets = {};
  for (const f of catalog) {
    assets[f.fund_id] = {
      name: f.short_name,
      full: f.name,
      cat: f.category,
      manager: (f.manager || '').replace(/\s+(Ltda|S\.?A\.?|Sa)\.?$/i, '').trim(),
      fee: f.admin_fee_pct ?? null,
      ...pack(funds.get(f.fund_id))
    };
  }
  assets.IBOV = { name: 'Ibovespa', full: 'Índice Bovespa', cat: null, ...pack(ibov) };
  assets.CDI = {
    name: 'CDI',
    full: 'CDI acumulado',
    cat: null,
    ...pack(cdiDates.map((d, i) => [d, cdiVariant[i]]))
  };
  return assets;
}

/* ------------------------------------------------------------------ *
 * Métricas (mesmas fórmulas do artefato) — usadas na verificação
 * ------------------------------------------------------------------ */

export function metricsFor(values) {
  const n = values.length;
  const cum = values[n - 1] / values[0] - 1;
  const rets = [];
  for (let i = 1; i < n; i++) rets.push(values[i] / values[i - 1] - 1);
  const k = rets.length;
  const cagr = Math.pow(1 + cum, 252 / k) - 1;
  const mean = rets.reduce((a, b) => a + b, 0) / k;
  const sd = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / (k - 1));
  const vol = sd * Math.sqrt(252);
  let peak = values[0];
  let maxdd = 0;
  for (const v of values) {
    if (v > peak) peak = v;
    maxdd = Math.min(maxdd, v / peak - 1);
  }
  return { cum: cum * 100, cagr: cagr * 100, vol: vol * 100, maxdd: maxdd * 100, days: n };
}

/** Recorta uma série empacotada pelo intervalo fechado [from, to] em datas ISO. */
export function windowValues(asset, from, to) {
  const v = [];
  for (let i = 0; i < asset.v.length; i++) {
    const d = masterDates[asset.s + i];
    if (asset.v[i] !== null && d >= from && d <= to) v.push(asset.v[i]);
  }
  return v;
}

/* ------------------------------------------------------------------ *
 * Escolhe a convenção do CDI comparando com o risk_stats da Economatica
 * ------------------------------------------------------------------ */

const CHECKS = JSON.parse(fs.readFileSync(path.join(HERE, 'checks.json'), 'utf8'));

function cdiError(variant) {
  const assets = buildAssets(variant);
  let worst = 0;
  for (const chk of CHECKS.windows) {
    const vals = windowValues(assets.CDI, chk.from, chk.to);
    if (vals.length < 2) continue;
    const expected = chk.expect.CDI;
    if (!expected) continue;
    worst = Math.max(worst, Math.abs(metricsFor(vals).cum - expected.cum_return_pct));
  }
  return worst;
}

const errSame = cdiError(cdiVariants.same);
const errPrev = cdiError(cdiVariants.prev);
const useSame = errSame <= errPrev;
const cdiChoice = useSame ? 'taxa do próprio dia' : 'taxa do dia anterior';
const assets = buildAssets(useSame ? cdiVariants.same : cdiVariants.prev);

console.log(
  `CDI: convenção "${cdiChoice}" (erro ${Math.min(errSame, errPrev).toFixed(3)} p.p. vs ` +
    `${Math.max(errSame, errPrev).toFixed(3)} p.p. da alternativa)`
);

/* ------------------------------------------------------------------ *
 * Posição na categoria
 * ------------------------------------------------------------------ */

/**
 * O percentil não é calculado aqui — vem de contagens do funds_screen: para
 * cada fundo perguntamos quantos da mesma classe ANBIMA estão no nível dele ou
 * acima, e dividimos pelo tamanho da classe naquela métrica. Contar pelo filtro
 * evita paginar as ~9 mil classes de multimercado e mantém numerador e
 * denominador na mesma fonte, na mesma data.
 */
const peerTotals = exists('peer_totals.json') ? read('peer_totals.json').denominators : null;
const PEER_METRICS = ['ret_1m', 'ret_ytd', 'ret_12m', 'sharpe'];
let withPeer = 0;

for (const f of catalog) {
  const file = `${f.fund_id}_peer.json`;
  if (!peerTotals || !exists(file)) continue;
  const p = read(file);
  if (!p.anbima_class) continue;
  const n = peerTotals[p.anbima_class];
  if (!n) throw new Error(`${f.fund_id}: sem denominador para a classe ${p.anbima_class}`);

  const top = {};
  for (const k of PEER_METRICS) {
    const count = p.rank_counts?.[k];
    if (count === null || count === undefined || !n[k]) continue;
    if (count > n[k]) throw new Error(`${f.fund_id}: contagem ${k} (${count}) maior que a classe (${n[k]})`);
    top[k] = Number((count / n[k]).toFixed(4));
  }

  const m = p.metrics || {};
  const a = assets[f.fund_id];
  a.cls = p.anbima_class;
  a.top = top;
  /* Métricas oficiais de 1 ano, usadas na verificação e no perfil do fundo. */
  a.off = {
    asof: m.metrics_as_of ?? null,
    sortino: m.sortino_1y ?? null,
    alpha: m.alpha_1y ?? null,
    beta: m.beta_1y ?? null,
    corr: m.correlation_12m ?? null,
    te: m.tracking_error_1y ?? null,
    var21: m.var_95_21d_pct ?? null,
    posm: m.pct_months_positive_1y ?? null,
    vol: m.volatility_1y ?? null,
    sharpe: m.sharpe_1y ?? null,
    ret12m: m.ret_12m_pct ?? null,
    aum: m.aum_brl_thousands ?? null,
    flow: m.net_inflow_brl_thousands ?? null,
    holders: m.num_quotaholders ?? null
  };
  withPeer++;
}
console.log(`percentis  : ${withPeer} de ${catalog.length} fundos posicionados na categoria`);

/* ------------------------------------------------------------------ *
 * Dataset + HTML
 * ------------------------------------------------------------------ */

/* Só entram os que existem no dataset: um default apontando para fundo ausente
   quebraria a página na primeira renderização. */
const DEFAULTS = ['678325', '040177', '010431', '391573'].filter((id) => assets[id]);
if (!DEFAULTS.length) throw new Error('nenhum fundo padrão disponível no dataset');

const dataset = {
  source: 'Economatica',
  peerTotals,
  asof: masterDates[masterDates.length - 1],
  dates: masterDates,
  categories: CATEGORIES,
  defaults: DEFAULTS,
  /* Ordem explícita: fund_id como "262773" é chave inteira para o JS e seria
     reordenada em Object.keys, embaralhando a lista de fundos na tela. */
  order: CATEGORIES.flatMap((cat) =>
    catalog
      .filter((f) => f.category === cat)
      .sort((a, b) => a.short_name.localeCompare(b.short_name, 'pt-BR'))
      .map((f) => f.fund_id)
  ),
  assets
};

if (dataset.order.length !== catalog.length) throw new Error('ordem não cobre todos os fundos');

fs.mkdirSync(path.join(HERE, 'data'), { recursive: true });
const datasetPath = path.join(HERE, 'data', 'economatica-fundos.json');
fs.writeFileSync(datasetPath, JSON.stringify(dataset));

const template = fs.readFileSync(path.join(HERE, 'template.html'), 'utf8');
if (!template.includes('__DATA__')) throw new Error('template sem marcador __DATA__');
const html = template.replace('__DATA__', () => JSON.stringify(dataset));

fs.mkdirSync(path.join(REPO, 'artifacts'), { recursive: true });
const htmlPath = path.join(REPO, 'artifacts', 'comparador-fundos.html');
fs.writeFileSync(htmlPath, html);

const kb = (p) => (fs.statSync(p).size / 1024).toFixed(0);
console.log(`calendário : ${masterDates.length} pregões (${masterDates[0]} → ${dataset.asof})`);
console.log(`ativos     : ${Object.keys(assets).length} (${catalog.length} fundos + IBOV + CDI)`);
console.log(`dataset    : ${datasetPath} (${kb(datasetPath)} KB)`);
console.log(`artefato   : ${htmlPath} (${kb(htmlPath)} KB)`);

export { assets, masterDates, dataset };
