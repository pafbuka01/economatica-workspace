#!/usr/bin/env python3
"""Extrai as respostas do MCP Economatica já registradas na sessão para data/raw/,
sem transcrição manual. Uso: extract.py <transcript.jsonl> <dir tool-results>"""
import json, sys, os, re, glob
TR, TD = sys.argv[1], sys.argv[2]
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'raw')
use, res = {}, {}
for line in open(TR):
    try: m = json.loads(line).get('message') or {}
    except Exception: continue
    c = m.get('content')
    if not isinstance(c, list): continue
    for b in c:
        if not isinstance(b, dict): continue
        if b.get('type') == 'tool_use': use[b['id']] = (b['name'], b['input'])
        elif b.get('type') == 'tool_result': res[b['tool_use_id']] = b.get('content')
def payload(c):
    parts = [c] if isinstance(c, str) else [p.get('text', '') for p in c or [] if isinstance(p, dict)]
    for t in parts:
        s = t.strip()
        if s.startswith('{'):
            try: return json.loads(s)
            except Exception: pass
        m = re.search(r'saved to:? (\S+?\.(?:txt|json))', s)
        if m:
            t2 = open(m.group(1)).read()
            try: return json.loads(t2)
            except Exception: pass
    return None
cad, comp, hist, bench, risk = {}, {}, {}, {}, {}
for i, (n, a) in use.items():
    if i not in res or 'conomatica' not in n: continue
    k = n.split('__')[-1]
    if k not in ('funds_get', 'fund_composition', 'funds_quote_history', 'benchmarks_history', 'risk_stats'): continue
    j = payload(res[i])
    if not j: continue
    if k == 'funds_get': cad[str(a['id'])] = j
    elif k == 'fund_composition': comp[(re.sub(r'\D', '', a['cnpj']), j.get('comptc'))] = j
    elif k == 'funds_quote_history' and a.get('metric') == 'all' and a.get('granularity') == 'daily': hist[j['fund_id']] = j
    elif k == 'risk_stats' and a.get('to') == '2026-12-18': risk.setdefault(a['from'], []).append(j)
    elif k == 'benchmarks_history': bench.setdefault(json.dumps(a, sort_keys=True), j)

# ---------------------------------------------------------------- carteiras
def digits(s): return re.sub(r'\D', '', s or '')
MES = '2026-05'  # última competência sem omissão de posições confidenciais
by_cnpj = {}
for (c, m), j in comp.items(): by_cnpj.setdefault(c, {})[m] = j
def pick(c):
    ms = by_cnpj.get(c)
    return ms.get(MES) or ms[max(ms)] if ms else None

CAIXA = re.compile(r'LIQUIDEZ|TESOURO SELIC|SOBERANO|CUST[ÓO]DIA|CURTO PRAZO|CDB PLUS|CAIXA|REFERENCIADO DI|CASH|YIELD DI|ZERAGEM', re.I)
def classe(x):
    ap, at, d = x.get('tp_aplic') or '', x.get('tp_ativo') or '', x.get('asset_desc') or ''
    if ap == 'Títulos Públicos' or at == 'Título público federal': return 'Títulos públicos'
    if x.get('block') == 'BLC_7': return 'Exterior'
    if 'BDR' in at: return 'Exterior'
    if at == 'FIDC': return 'Crédito privado'
    if at == 'FI Imobiliário': return 'Outros'
    if at == 'Fundos de Índice' or (x['leg'] == 'lent' and re.match(r'(BOVA|SMAL)11', d)): return 'Ações'
    if ap == 'Cotas de Fundos': return 'Caixa' if CAIXA.search(d) else 'Outros fundos'
    if 'Ação' in at or 'depósito de ações' in at or 'ubscrição' in at: return 'Ações'
    if re.search(r'Deb|Letra|CDB|DPGE|receb[íi]veis|Promiss|Cédula|Crédito|Dep[óo]sito', at + ap): return 'Crédito privado'
    return 'Outros'
TIT = {'LETRAS FINANCEIRAS DO TESOURO': 'Tesouro Selic (LFT)', 'LETRAS DO TESOURO NACIONAL': 'Prefixado (LTN)',
       'NOTAS DO TESOURO NACIONAL SERIE B': 'IPCA+ (NTN-B)', 'NOTAS DO TESOURO NACIONAL - SERIE F': 'Prefixado (NTN-F)',
       'NOTAS DO TESOURO NACIONAL SERIE C': 'IGP-M (NTN-C)'}
def titulo(s):
    s = re.sub(r'\b(FUNDO DE INVESTIMENTOS? EM DIREITOS CREDIT[ÓO]RIOS)\b', 'FIDC', s, flags=re.I)
    s = re.sub(r'\bFUNDO DE INVESTIMENTO (FINANCEIRO )?(EM |DE )?', 'FI ', s, flags=re.I)
    s = re.sub(r'[\s-]*(DE )?RESP(ONSABILIDADE|\.)?\s*(LIMITADA|LTDA|LIMITA).*$', '', s, flags=re.I).strip(' -')
    s = ' '.join(w if re.fullmatch(r'(FIDC|FI|FIF|BTG|XP|BV|FII|SP|SPC|LLC|S\.?A\.?|S/A|II|III|IV|VI?|INC|LTD|CORP|BRF|ARX|DI|RF|NU|ETF|US|USD|[A-Z]{1,2}\d+)', w) else w.capitalize() for w in s.split())
    return s.split(',')[0][:46].strip()
def nome(x):
    d, at = x.get('asset_desc') or '', x.get('tp_ativo') or ''
    cl = classe(x)
    if cl == 'Títulos públicos':
        return TIT.get(d.strip(), titulo(d)) + ((' ' + x['dt_venc'][:4]) if x.get('dt_venc') else '')
    code = x.get('asset_code') or ''
    if re.fullmatch(r'[A-Z][A-Z0-9]{3}\d{1,2}', code) and cl in ('Ações', 'Exterior'): return code
    if x.get('block') == 'BLC_7':
        e = x.get('emissor') or d
        p = [q.strip() for q in e.split(' - ')]
        return titulo(p[1] if len(p) > 1 and p[0].startswith('3') else e) + (' (fundo no exterior)' if at == 'Fundos Offshore' else '')
    if 'Deb' in at:
        return 'Debênture ' + code if code else 'Debênture ' + titulo(x.get('emissor') or d)
    if at in ('Letra Financeira', 'CDB/ RDB', 'DPGE'):
        return at.replace('CDB/ RDB', 'CDB').replace('Letra Financeira', 'LF') + ' ' + titulo(x.get('emissor') or d)
    if 'receb' in at: return ('CRI ' if 'imobi' in at else 'CRA ') + (code or titulo(x.get('emissor') or d))
    m = re.match(r'([A-Z]{4}\d{1,2})\b', d) or re.match(r'[A-Z0-9]{4}/([A-Z0-9]{4,5}\d{1,2})/', d)
    if m and cl in ('Ações', 'Exterior'): return m.group(1)
    if 'Promiss' in at: return 'Nota comercial ' + titulo(x.get('emissor') or d)
    return titulo(d)

def abrir(c, peso=1.0, prof=0, acc=None):
    """Abre o fundo e, quando ele só compra cotas de um master já coletado, o master."""
    acc = acc if acc is not None else {'pos': {}, 'net': 0.0, 'meses': {}, 'short': 0.0, 'caixa': 0.0}
    j = pick(c)
    for x in j['holdings']:
        w = (x.get('pct_pl') or 0) * peso
        code = x.get('asset_code') or ''
        if x['leg'] in ('long', 'lent') and prof < 3 and len(code) == 14 and code in by_cnpj and w > 1e-4:
            abrir(code, w, prof + 1, acc)
            continue
        acc['net'] += -w if x['leg'] in ('borrowed', 'liability') else w
        if x['leg'] == 'borrowed': acc['short'] += w
        if x['leg'] in ('repo', 'cash'): acc['caixa'] += w
        acc['meses'][j['comptc']] = acc['meses'].get(j['comptc'], 0) + abs(w)
        if x['leg'] not in ('long', 'lent') or w <= 0: continue
        n, cl = nome(x), classe(x)
        p = acc['pos'].setdefault((n, cl), [0.0, bool(code) or n == code])
        p[0] += w
    return acc

NOTA_MAX = 'Somente a Taxa Máxima foi informada'
def ficha(j):
    r = j.get('registry') or {}; fe = r.get('fees') or {}; lq = r.get('liquidity') or {}
    h = fe.get('admin_pct_history') or []
    nota = (h[-1].get('note') or h[-1].get('value_note') or '') if h else ''
    return {'nome': j.get('name'), 'cnpj': digits(j.get('cnpj')), 'gestora': j.get('management_company') or j.get('manager'),
            'bench': j.get('benchmark'), 'inicio': j.get('start_date'), 'sub': j.get('anbima_subcategory'), 'cat': j.get('anbima_category'),
            'adm': fe.get('admin_pct'), 'adm_max': fe.get('admin_max_pct'), 'nota_adm': nota, 'adm_hist': h[-1:] ,
            'perf': j.get('composite_fee'), 'perf_txt': j.get('performance_fee'), 'perf_bench': j.get('performance_fee_benchmark'),
            'min': j.get('min_initial_investment'), 'publico': (j.get('cvm_registry') or {}).get('target_audience'),
            'liq': lq, 'reg': (r.get('regulation') or {}).get('url')}

if __name__ == '__main__':
    def dump(f, o): json.dump(o, open(os.path.join(OUT, f), 'w'), ensure_ascii=False, separators=(',', ':'))
    cotas, pl = {}, {}
    for i, j in sorted(hist.items()):
        s = sorted(j['series'], key=lambda r: r['date'])
        cotas[i] = [[r['date'], r['cota']] for r in s]
        mm = {}
        for r in s:
            m = mm.setdefault(r['date'][:7], [0, 0, 0.0])
            m[0], m[1] = r['patrimonio_liquido'], r['cotistas']
            m[2] += (r['captacao'] or 0) - (r['resgate_total'] or 0)
        pl[i] = [[k, round(v[0] or 0), v[1], round(v[2])] for k, v in sorted(mm.items())]
        # fluxo dos últimos 12 meses pela data exata, não por mês cheio
        fim = s[-1]['date']; ini = str(int(fim[:4]) - 1) + fim[4:]
        pl[i].append(['12m', round(sum((r['captacao'] or 0) - (r['resgate_total'] or 0) for r in s if r['date'] > ini)), fim])
    dump('cotas.json', cotas); dump('patrimonio.json', pl)
    dump('cadastro.json', {i: ficha(j) for i, j in sorted(cad.items())})
    idx = {}
    for k, j in bench.items():
        a = json.loads(k)
        if a.get('from') == '2021-08-01' and a['code'] in ('IBOV', 'CDI_ACUM', 'IHFA', 'IMAB'):
            idx[a['code']] = [[r['date'], r['close']] for r in sorted(j['series'], key=lambda r: r['date'])]
    dump('indices.json', idx)
    cart = {}
    for i, j in sorted(cad.items()):
        a = abrir(digits(j['cnpj']))
        mes = max(a['meses'], key=a['meses'].get)
        pos = sorted(([n, cl, round(v[0], 5), int(v[1])] for (n, cl), v in a['pos'].items() if v[0] >= 0.0003), key=lambda p: -p[2])
        cart[i] = {'mes': mes, 'net': round(a['net'], 3), 'short': round(a['short'], 3), 'caixa': round(a['caixa'], 3), 'pos': pos}
    dump('carteiras.json', cart)
    print({k: (len(v), v[0][0], v[-1][0]) for k, v in idx.items()}, len(cotas), len(cart))

    # janelas de conferência: o início efetivo é deduzido pelo nº de pregões
    CK = os.path.join(os.path.dirname(OUT), '..', 'checks.json')
    ck = json.load(open(CK)); ck['windows'] = [w for w in ck['windows'] if w['to'] != '2026-12-18']
    series = dict(cotas, IBOV=idx['IBOV'], CDI=idx['CDI_ACUM'])
    for ini, js in sorted(risk.items()):
        w = {'id': '12m18' if ini > '2025' else '5a18', 'from': None, 'to': '2026-12-18', 'risk_free_pct': js[0]['risk_free_pct'], 'expect': {}, 'from_overrides': {}}
        for j in js:
            for a in j['assets']:
                ds = [d for d, _ in series[a['asset']] if d <= '2026-12-18']
                w['expect'][a['asset']] = {k: a[k] for k in ('cum_return_pct', 'annualized_return_pct', 'volatility_annual_pct', 'max_drawdown_pct', 'trading_days')}
                w['from_overrides'][a['asset']] = ds[-a['trading_days']]
        v = list(w['from_overrides'].values()); w['from'] = max(set(v), key=v.count)
        w['from_overrides'] = {k: x for k, x in w['from_overrides'].items() if x != w['from']}
        ck['windows'].append(w); print(w['id'], w['from'], w['from_overrides'], len(w['expect']))
    json.dump(ck, open(CK, 'w'), ensure_ascii=False, indent=1)
