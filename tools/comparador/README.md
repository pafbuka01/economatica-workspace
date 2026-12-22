# Comparador de fundos — pipeline

Gera `artifacts/comparador-fundos.html`: página autocontida que compara até seis
fundos da base Economatica em retorno, risco, crises, diversificação, carteira,
custos e posição na categoria.

## Rodar

```bash
python3 tools/comparador/extract.py <transcript.jsonl> <dir tool-results>  # só ao recoletar
node tools/comparador/verify.mjs   # monta o dataset e o HTML e confere contra a base
```

`extract.py` lê as respostas do MCP Economatica registradas na sessão e grava
`data/raw/`, sem transcrição manual de número. Também monta as janelas de
conferência do `risk_stats` em `checks.json`.

## Arquivos em `data/raw/`

| Arquivo | Origem |
|---|---|
| `cotas.json`, `patrimonio.json` | `funds_quote_history` diário desde ago/2021 |
| `indices.json` | `benchmarks_history`: IBOV, CDI_ACUM, IHFA, IMAB |
| `cadastro.json` | `funds_get` |
| `carteiras.json` | `fund_composition` do fundo e do master, aberto |
| `*_peer.json`, `peer_totals.json` | contagens do `funds_screen` (01 a 03/12/2026) |
| `funds*.json` | catálogo |

## Convenções

- **Corte** em 18/12/2026, última data em que os 62 fundos têm cota.
- **Início da janela**: última cota até a data limite (no ano, a última do ano anterior).
- **Período do próprio fundo**: CDI e referência são sempre medidos nas datas do
  fundo. Antes, um fundo mais novo que a janela era dividido pelo CDI da janela
  inteira (TC Cosmos em 5 anos aparecia com 127% do CDI; o correto era 162% na mesma data).
- **Referência**: Ações → Ibovespa, Multimercado → IHFA, Renda Fixa → CDI. Exceções
  em `REF_OVERRIDE` no `build.mjs`. Contra o CDI, beta e capturas ficam vazios.
- **Beta e tracking error** em retornos diários. O `verify.mjs` testa contra o
  `funds_indicators`, que usa o Ibovespa para todos.
- **Correlação entre fundos** em retornos semanais (blocos de 5 pregões), mínimo de 12 meses.
- **Crises**: cinco piores janelas de 21 pregões do índice, sem sobreposição.
- **Percentil**: quantos da classe Anbima estão no nível do fundo ou acima, sobre o
  total filtrado da classe.

## Carteira

Exposição = `long` + `lent`. Derivativos ficam fora; compromissadas e caixa viram
uma linha só. Competência padrão mai/2026: nos meses seguintes vários masters
omitem posições confidenciais (Moat, por exemplo, mostra 0,4%). A carteira em
comum soma o menor peso de cada papel com código, sem títulos públicos e caixa.
Letras financeiras e CDBs não têm código no CDA e não entram na sobreposição.

## Taxas

Se o último regulamento só informou a taxa máxima, a página mostra "até X%": o
valor corrente da base é resto de regulamento anterior.
