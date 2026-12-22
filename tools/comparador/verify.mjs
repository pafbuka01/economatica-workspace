#!/usr/bin/env node
/**
 * Confere o dataset embarcado contra o risk_stats da Economatica.
 *
 *   node tools/comparador/verify.mjs [dirDadosBrutos]
 *
 * Recalcula retorno acumulado, retorno anualizado, volatilidade, drawdown e
 * número de pregões com as mesmas fórmulas do artefato e compara com os valores
 * oficiais gravados em checks.json. Qualquer divergência acima da tolerância
 * indica erro de transcrição da série ou de fórmula — e derruba o build.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assets, masterDates, metricsFor, windowValues } from './build.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECKS = JSON.parse(fs.readFileSync(path.join(HERE, 'checks.json'), 'utf8'));
const TOL = CHECKS.tolerance.pct;

const FIELDS = [
  ['cum_return_pct', 'cum', 'retorno'],
  ['annualized_return_pct', 'cagr', 'CAGR   '],
  ['volatility_annual_pct', 'vol', 'vol    '],
  ['max_drawdown_pct', 'maxdd', 'drawdown']
];

let failures = 0;
let comparisons = 0;

console.log('\nVerificação contra risk_stats (Economatica)\n' + '='.repeat(64));

for (const win of CHECKS.windows) {
  const bad = [];
  let assetsChecked = 0;

  for (const [id, expect] of Object.entries(win.expect)) {
    const asset = assets[id];
    if (!asset) {
      bad.push(`  ${id}: ausente no dataset`);
      failures++;
      continue;
    }
    /* O risk_stats abre a janela um pregão depois para os fundos, mas não para o
       Ibovespa — daí o override por ativo. É diferença de convenção da API, não
       do dataset: a série embarcada é a mesma nos dois casos. */
    const from = (win.from_overrides && win.from_overrides[id]) || win.from;
    const to = (win.to_overrides && win.to_overrides[id]) || win.to;
    const values = windowValues(asset, from, to);
    if (values.length < 2) {
      bad.push(`  ${id}: janela sem dados`);
      failures++;
      continue;
    }
    const got = metricsFor(values);
    assetsChecked++;

    if (got.days !== expect.trading_days) {
      bad.push(`  ${id} pregões: ${got.days} vs ${expect.trading_days} esperados`);
      failures++;
    }

    for (const [key, mine, label] of FIELDS) {
      comparisons++;
      /* O risk_stats devolve o drawdown como magnitude positiva. */
      const ours = key === 'max_drawdown_pct' ? Math.abs(got[mine]) : got[mine];
      const diff = Math.abs(ours - expect[key]);
      const tol = (CHECKS.tolerance.pct_by_asset && CHECKS.tolerance.pct_by_asset[id]) || TOL;
      if (diff > tol) {
        bad.push(
          `  ${id} ${label}: ${ours.toFixed(2)} vs ${expect[key].toFixed(2)} esperado (Δ ${diff.toFixed(2)})`
        );
        failures++;
      }
    }
  }

  const status = bad.length ? 'FALHOU' : 'ok';
  console.log(
    `\n[${status}] janela ${win.id.padEnd(5)} ${win.from} → ${win.to}  ` +
      `(${assetsChecked} ativos)`
  );
  bad.forEach((b) => console.log(b));
}

/* O CDI reconstruído também tem de reproduzir a taxa livre de risco do período. */
console.log('\n' + '-'.repeat(64));
for (const win of CHECKS.windows) {
  const values = windowValues(assets.CDI, win.from, win.to);
  const cagr = metricsFor(values).cagr;
  const diff = Math.abs(cagr - win.risk_free_pct);
  comparisons++;
  const ok = diff <= 0.1;
  if (!ok) failures++;
  console.log(
    `[${ok ? 'ok' : 'FALHOU'}] taxa livre de risco ${win.id.padEnd(5)}: ` +
      `CDI reconstruído ${cagr.toFixed(2)}% vs ${win.risk_free_pct}% do risk_stats`
  );
}

console.log('\n' + '='.repeat(64));
if (failures) {
  console.error(`${failures} divergência(s) em ${comparisons} comparações — build reprovado.`);
  process.exit(1);
}
console.log(`${comparisons} comparações, nenhuma divergência acima de ${TOL} p.p.\n`);

/* ------------------------------------------------------------------ *
 * Bloco 1 — as convenções de beta, correlação e tracking error
 * ------------------------------------------------------------------ *
 * Estas três não são escolha nossa: foram deduzidas comparando com o
 * funds_indicators. Beta e TE batem em retorno DIÁRIO contra o Ibovespa;
 * correlação só bate em retorno MENSAL. Como a dedução é frágil por natureza,
 * ela fica coberta por teste — se a Economatica mudar de convenção, quebra aqui
 * em vez de virar número errado na tela.
 */

const BLOCO1_FROM = '2025-12-02';
const BLOCO1_TO = '2026-12-01';

function denseOf(a) {
  const d = [];
  const v = [];
  for (let i = 0; i < a.v.length; i++) {
    if (a.v[i] !== null) {
      d.push(a.s + i);
      v.push(a.v[i]);
    }
  }
  return { d, v };
}

function clip(x, from, to) {
  const d = [];
  const v = [];
  for (let i = 0; i < x.d.length; i++) {
    const dt = masterDates[x.d[i]];
    if (dt >= from && dt <= to) {
      d.push(x.d[i]);
      v.push(x.v[i]);
    }
  }
  return { d, v };
}

function paired(a, b) {
  const mb = new Map();
  for (let i = 0; i < b.d.length; i++) mb.set(b.d[i], b.v[i]);
  const ra = [];
  const rb = [];
  for (let i = 1; i < a.d.length; i++) {
    if (!mb.has(a.d[i - 1]) || !mb.has(a.d[i])) continue;
    ra.push(a.v[i] / a.v[i - 1] - 1);
    rb.push(mb.get(a.d[i]) / mb.get(a.d[i - 1]) - 1);
  }
  return { ra, rb };
}

function monthlyOf(x) {
  const last = new Map();
  for (let i = 0; i < x.d.length; i++) last.set(masterDates[x.d[i]].slice(0, 7), x.v[i]);
  const ks = [...last.keys()].sort();
  const out = [];
  for (let i = 1; i < ks.length; i++) out.push(last.get(ks[i]) / last.get(ks[i - 1]) - 1);
  return out;
}

const mu = (x) => x.reduce((s, v) => s + v, 0) / x.length;
const sdv = (x) => {
  const m = mu(x);
  return Math.sqrt(x.reduce((s, v) => s + (v - m) ** 2, 0) / (x.length - 1));
};
const cv = (x, y) => {
  const mx = mu(x);
  const my = mu(y);
  let s = 0;
  for (let i = 0; i < x.length; i++) s += (x[i] - mx) * (y[i] - my);
  return s / (x.length - 1);
};

const ibovW = clip(denseOf(assets.IBOV), BLOCO1_FROM, BLOCO1_TO);
const BLOCO1_TOL = { beta: 0.15, corr: 0.12, te: 0.6 };
const worst = { beta: 0, corr: 0, te: 0 };
let checked = 0;
let b1fail = 0;

for (const [id, a] of Object.entries(assets)) {
  if (!a.off || a.off.beta === null || a.off.corr === null || a.off.te === null) continue;
  const f = clip(denseOf(a), BLOCO1_FROM, BLOCO1_TO);
  if (f.v.length < 200) continue;
  const { ra, rb } = paired(f, ibovW);
  if (ra.length < 100) continue;

  const got = {
    beta: cv(ra, rb) / cv(rb, rb),
    te: sdv(ra.map((v, i) => v - rb[i])) * Math.sqrt(252) * 100,
    corr: 0
  };
  const ma = monthlyOf(f);
  const mi = monthlyOf(ibovW);
  const mn = Math.min(ma.length, mi.length);
  const xa = ma.slice(ma.length - mn);
  const xb = mi.slice(mi.length - mn);
  got.corr = cv(xa, xb) / (sdv(xa) * sdv(xb));

  checked++;
  for (const k of ['beta', 'corr', 'te']) {
    const diff = Math.abs(got[k] - a.off[k]);
    if (diff > worst[k]) worst[k] = diff;
    /* No beta a tolerância tem de ser relativa: num fundo de beta 2,8 a mesma
       diferença de borda de janela vale o dobro em valor absoluto do que num
       de beta 1,4 — o erro proporcional é o mesmo. */
    const tol = k === 'beta' ? Math.max(BLOCO1_TOL.beta, 0.12 * Math.abs(a.off[k])) : BLOCO1_TOL[k];
    if (diff > tol) {
      console.log(`  [${k}] ${id}: ${got[k].toFixed(2)} vs ${a.off[k]} do funds_indicators (Δ ${diff.toFixed(2)})`);
      b1fail++;
    }
  }
}

console.log(`\n[${b1fail ? 'FALHOU' : 'ok'}] convenções do Bloco 1 em ${checked} fundos (janela ${BLOCO1_FROM} → ${BLOCO1_TO})`);
console.log(
  `       pior desvio: beta ${worst.beta.toFixed(2)} (tol ${BLOCO1_TOL.beta}) · ` +
    `corr ${worst.corr.toFixed(2)} (tol ${BLOCO1_TOL.corr}) · TE ${worst.te.toFixed(2)} p.p. (tol ${BLOCO1_TOL.te})`
);
if (b1fail) process.exit(1);
