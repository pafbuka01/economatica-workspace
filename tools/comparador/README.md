# Comparador de fundos — pipeline

Gera `artifacts/comparador-fundos.html`: uma página autocontida que compara fundos
brasileiros da base Economatica contra Ibovespa e CDI, com seletor de período
(30 dias, YTD, 12 meses, 5 anos) e as métricas de retorno e risco recalculadas
sobre a janela escolhida.

## O que a tabela mostra

Retorno e categoria são tabelas. Risco e consistência dividem um card com toggle:
seis minigráficos de barras cada, um por métrica e cada um na própria escala, e a
tabela completa no rodapé recolhível.

- **Retorno**: retorno da janela, CAGR, % do CDI, alfa contra o Ibovespa e pregões.
- **Posição na categoria**: percentil na classe ANBIMA em 1 mês, YTD, 12 meses e Sharpe de 1 ano.
- **Risco**: volatilidade, drawdown máximo e corrente, VaR e CVaR 95%, beta, correlação, tracking error e tempo abaixo do topo.
- **Consistência**: Sharpe, Sortino, Calmar, Information Ratio, capturas, meses positivos e % das janelas móveis de 12 meses acima do CDI (histórico inteiro).

Acima deles, o gráfico de risco × retorno posiciona cada ativo contra a linha do CDI.

## Posição na categoria

O percentil sai de contagens, não de paginação: para cada fundo perguntamos ao
`funds_screen` quantos da mesma classe ANBIMA estão no nível dele ou acima
(`min_ret_12m=<valor do fundo>`), e dividimos pelo tamanho da classe. Duas
chamadas por métrica em vez de varrer as ~9 mil classes de multimercado, com
numerador e denominador na mesma fonte e na mesma data.

O denominador é o total **filtrado** (`min_ret_12m=-99`), não o total cru: a
contagem sem filtro inclui fundos sem a métrica e comprimiria todos os
percentis. As classes vão de 3,3 mil (Ações) a 10,5 mil (Multimercados) fundos.

As janelas são as que a base publica, então o bloco não acompanha o seletor de
período. Não há ranking de 5 anos: o `funds_screen` não expõe filtro de 60 meses.

## Convenções deduzidas da base

Três métricas não têm convenção óbvia, e a escolha errada dá número plausível e
incorreto. Elas foram deduzidas comparando com o `funds_indicators` de 62 fundos:

| Métrica | Convenção | Erro médio contra a Economatica |
|---|---|---|
| Beta | retornos **diários** vs Ibovespa | 0,024 |
| Tracking error | retornos **diários** vs Ibovespa | 0,09 p.p. |
| Correlação | retornos **mensais** vs Ibovespa | 0,029 (em diário seria 0,168) |

O `verify.mjs` testa as três contra o `funds_indicators`. Se a Economatica mudar
de convenção, o build quebra em vez de a tela passar a mentir.

Sortino ficou de fora dessa tabela: calculado em diário com alvo no CDI ele fica
a ~0,17 do número da Economatica, e em mensal piora. É uma fórmula padrão sobre
uma série já verificada, mas não é o número oficial deles — por isso não tem
teste de convenção.

## Como o leitor monta a comparação

Os fundos escolhidos aparecem como pills, cada uma com um × para tirar da
comparação. Para adicionar, a busca aceita nome do fundo, nome da gestora ou
categoria, sem exigir acento — "acoes" acha "Ações", "genoa" acha o Genoa Capital
Radar. Setas navegam a lista, Enter adiciona, Esc fecha.

O limite é de seis fundos simultâneos, que é onde a paleta categórica ainda
separa as linhas com segurança para daltonismo. Cada fundo guarda seu slot de cor
enquanto estiver selecionado: remover um da lista não repinta os que ficaram, para
a leitura do gráfico não mudar de significado no meio da análise.

## Rodar

```bash
node tools/comparador/build.mjs     # monta o dataset e o HTML
node tools/comparador/verify.mjs    # confere tudo contra o risk_stats da Economatica
```

`verify.mjs` roda o build antes de comparar, então na prática basta ele.

## Arquivos

```
tools/comparador/
  template.html   página (marcador __DATA__ recebe o dataset)
  build.mjs       consolida os dados brutos e injeta no template
  verify.mjs      compara o resultado com os números oficiais da Economatica
  checks.json     valores de referência do risk_stats (4 janelas)
  data/raw/       dados brutos, como vieram da Economatica
artifacts/
  comparador-fundos.html   saída — abre direto no navegador, sem servidor
```

## Origem dos dados

Todos os números vêm das ferramentas MCP da Economatica, capturados em 2026-08-04
(última cota disponível: 2026-08-03):

| Fonte | Ferramenta | Vira |
|---|---|---|
| Cotas diárias de 67 fundos CVM | `funds_quote_history` | `<fund_id>_a.json`, `<fund_id>_b.json` |
| Cadastro dos fundos | `funds_search` + `funds_indicators` | `funds.json`, `funds2.json`, `funds3.json` |
| Ibovespa diário | `benchmarks_history` | `ibov_1..5.json` |
| Taxa CDI diária | `benchmarks_history` | `cdi.json` |
| Métricas oficiais de risco | `risk_stats` | `checks.json` |
| Métricas de 1 ano por fundo | `funds_indicators` | `<fund_id>_peer.json` |
| Tamanho de cada classe ANBIMA | `funds_screen` | `peer_totals.json` |

O catálogo veio em três rodadas — `funds.json` (19 nomes iniciais), `funds2.json`
(ampliação para 66) e `funds3.json` (inclusões pedidas caso a caso, hoje só o TC
Cosmos). São arquivos separados só para preservar a proveniência; o build mescla
os três e rejeita fund_id repetido.

Todo fundo passou pelo mesmo filtro: cota atualizada, retorno de 60 meses
plausível e volatilidade de 1 ano dentro da faixa. Ficaram de fora nomes cuja
classe ativa tinha cota parada (Tork Long Only, Truxt Valor, XP Macro, Kinea
Absoluto, Charles River, Quasar Advantage, Icatu Vanguarda Crédito) ou que não
apareceram ativos com histórico usável (Garde D'Artagnan, Mauá Macro, Miles Acer,
Empírica Lótus, Organon, Kinea Crédito Privado).

O CDI merece nota: a Economatica publica a **taxa anual** vigente em cada dia útil,
não um índice acumulado. `build.mjs` acumula a curva por `(1 + i)^(1/252)`,
convenção do mercado brasileiro. Como a taxa só muda após decisão do COPOM,
`cdi.json` guarda apenas os 27 pontos de mudança em 5 anos, e o build faz o
forward-fill sobre o calendário de pregões.

## Por que existe o verify

As séries foram transcritas das respostas da API, então erro de cópia é um risco
real — e um ponto errado no meio de 1.250 não aparece no gráfico, mas contamina
volatilidade e drawdown. `verify.mjs` recalcula retorno acumulado, retorno
anualizado, volatilidade, drawdown e número de pregões a partir dos dados
embarcados e compara com o que o `risk_stats` da Economatica devolveu para as
mesmas janelas. Divergência acima de 0,06 p.p. reprova o build. Hoje são 604
comparações cobrindo os 67 fundos, o Ibovespa e o CDI.

O `build.mjs` também barra série truncada antes de chegar lá: confere que a série
começa perto da data de início do fundo, que termina no pregão corrente e que a
densidade de pontos bate com o intervalo. Isso pega o caso silencioso de uma
fatia que voltou pela metade — que não dá erro em lugar nenhum, só produz métrica
errada.

A verificação também fixa duas convenções que não são óbvias:

- **Anualização** usa o número de retornos diários, não de pregões:
  `(1+r)^(252/(n−1)) − 1` para `n` cotas. Foi assim que os números do `risk_stats`
  fecharam nos três casos testados (fundo, índice e CDI).
- **Janela** do `risk_stats` abre um pregão depois da data pedida na chamada. Por
  isso `checks.json` guarda a data real de início de cada janela, e não a que foi
  passada como parâmetro. O artefato usa o corte inclusivo a partir do primeiro
  pregão da janela, que é o que o leitor espera ao escolher "12 meses".

## Fundos que saíram

Cinco caíram na atualização de dezembro, e a exclusão é explícita em
`build.mjs` com o motivo de cada um — descartar em silêncio quem falha nos
guards esconderia erro de coleta no meio de problema real de dado:

- **Exploritas Alpha LatAm** — a Economatica marca `data_quality: "suspect"`. Uma cisão de cota em outubro partiu a série (vol de 114% a.a., beta 4,5, três quebras de nível).
- **Velt Faria Lima II, Studio 15, Giant Zarathustra, SPX Raptor II** — cota parada entre agosto e outubro. O `funds_indicators` devolve 404 para os quatro, o que confirma por uma segunda fonte.

O **UBS Verde** aparecia como CSHG Verde: a UBS assumiu a operação do Credit
Suisse e o cadastro mudou. Dado cadastral envelhece junto com a cota — vale
reconferir nomes a cada atualização.

## Uma divergência conhecida

O Ibovespa tem tolerância própria na verificação (0,25 p.p. contra 0,06 dos
fundos). O `risk_stats` e o `benchmarks_history` servem séries de Ibovespa que
diferem ~0,08% no último pregão; conferimos chamando as duas pontas. A série
embarcada é a do `benchmarks_history`, que é a fonte documentada para o índice.

## Atualizar os dados

Os arquivos em `data/raw/` são um retrato de 2026-12-07 (última cota 2026-12-04).
As fatias `_a`/`_b` vêm da coleta de agosto e a `_c` da atualização de dezembro;
o build as emenda e deduplica por data. Para atualizar, refaça as
chamadas da tabela acima com o novo intervalo, substitua os arquivos mantendo o
formato (`{"count": n, "series": [[data, valor], ...]}`), regrave `checks.json`
com um `risk_stats` novo e rode `verify.mjs`.
