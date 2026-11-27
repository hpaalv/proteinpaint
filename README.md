# ProteinPaint

**Visualizador molecular de desktop para quem faz design de proteínas.** Abre a pasta de saída de
uma campanha de design (tabela de métricas + estruturas), liga cada ponto dos gráficos ao seu
modelo 3D, **ranqueia os designs** por uma nota ponderada e monta figuras de publicação — sem
sair do app e sem passar pelo ChimeraX, PyMOL ou notebooks.

Electron 44 · React 18 · Mol\* 5.13.1 · ECharts 6 · cálculos em Python (PyRosetta, APBS/PDB2PQR,
pydssp, TM-align, MHCXGraph, pyKVFinder) num servidor de jobs local. Roda no notebook com GPU
NVIDIA ou num cluster Slurm, com a interface no navegador.

![Ranqueamento dos designs: barras com a contribuição de cada métrica, estrutura 3D e radar do design selecionado](docs/img/ranqueamento.png)

---

## Sumário

- [Dados de design ligados à estrutura](#dados-de-design-ligados-à-estrutura)
- [Ranqueamento dos designs](#ranqueamento-dos-designs)
- [Painel do design (radar)](#painel-do-design-radar)
- [Painéis e figuras](#painéis-e-figuras)
- [Visualização de estrutura](#visualização-de-estrutura)
- [Estúdio estético](#estúdio-estético)
- [Cálculos integrados](#cálculos-integrados)
- [Integrações](#integrações)
- [Rodar](#rodar) · [HPC (Slurm)](#hpc-slurm) · [Testes](#testes) · [Onde ler](#onde-ler)

---

## Dados de design ligados à estrutura

O modo **Dados** abre a pasta de resultados de um pipeline de design e faz da tabela de métricas
e das estruturas uma coisa só.

![Modo Dados: galeria com os 12 tipos de gráfico, filtros por bloco à esquerda, tabela de designs embaixo e o editor do gráfico à direita](docs/img/dados-galeria.png)

- **Lê a pasta como ela vem.** A tabela (`.csv`/`.tsv`) é achada sozinha, a coluna de id é a que
  mais casa com os nomes dos arquivos de estrutura (PDB/mmCIF), e o resto da pasta vira
  "estruturas de referência" (os alvos). Pastas com **vários protocolos**
  (`results/<protocolo>/metadata.csv` + `structures/`) viram um conjunto só, com uma cor por
  protocolo em todos os gráficos e um seletor "Todos · bc2 · rfd3 · rfd4". Já foi usado em pastas
  de 15 mil designs.
- **Entende as métricas.** Tipos inferidos por coluna (número, categoria, sequência de
  aminoácidos, listas tipo `T4,A5,G6`), agrupadas em blocos: Triagem, AlphaFold initial guess,
  Oráculo (ESMFold/AF2), BindCraft, Campanha, Reprevisto, Rosetta, Especificidade, Sequência.
  O app sabe em quais métricas **menor é melhor** (PAE, RMSD, ΔG, insatisfeitos…) e usa isso no
  ranking e no radar.
- **Tudo ligado.** Passar o mouse num ponto destaca o mesmo design em todos os gráficos e na
  tabela; clicar seleciona e **carrega a estrutura na célula 3D**, já com os papéis das cadeias
  (binder, alvo, MHC, peptídeo), interações e o visual escolhido; arrastar na dispersão seleciona
  em área; "manter só" vira filtro.
- **Filtros** por histograma arrastável, chips de categoria e busca; clicar numa barra do
  histograma filtra aquela faixa. O **funil** mostra quantos designs sobram a cada critério.
- **Backbone medido na estrutura.** "Agrupar pela estrutura 3D" lê os Cα de todos os modelos,
  superpõe e agrupa por RMSD < 2 Å — o nome do arquivo e colunas vazias do pipeline não enganam.
  505 designs agrupados em 1,9 s.

![Clique num ponto: o design vai para a célula 3D e todos os gráficos esmaecem o resto](docs/img/dados-selecao-3d.png)

**15 tipos de gráfico**, todos interativos e exportáveis: dispersão, histograma, violino (KDE +
quartis), caixa (Tukey + enxame), barras, barras empilhadas, linha com banda de erro, heatmap,
matriz de correlação (Pearson/Spearman), dumbbell, coordenadas paralelas, funil, perfil do design,
radar e ranqueamento.

## Ranqueamento dos designs

Botão **Ranquear**: escolha as métricas, a direção de cada uma e o peso; o app devolve a lista
dos melhores com a conta à vista.

![Ranking com filtro de i_pTM ≥ 0,85: o tooltip abre a nota de cada barra em valor, escala, peso e pontos](docs/img/ranqueamento-tooltip.png)

- **Nota transparente.** Cada métrica vira 0–100 (percentil de posto médio, mín–máx ou z-score
  limitado), invertida quando menor é melhor; a nota é a média ponderada. Cada barra é dividida
  pela contribuição de cada métrica, e o tooltip mostra valor, escala, peso e pontos.
- **Só entra quem passa nos filtros**, e a escala é calculada entre eles: cortar os fracos espalha
  os bons pela escala toda.
- **Diversidade por backbone.** No máximo N designs por backbone (padrão 5); os demais ficam
  "fora" do ranking, no fim da tabela, sem mudar a nota de ninguém.
- **Da lista à decisão.** A tabela de designs passa a ler "# · nota"; "Escolher os N primeiros"
  marca os escolhidos (★), que abrem num **painel dos escolhidos** e saem num **pacote `.tar.gz`**
  com a mesma organização da pasta original (tabelas cortadas linha a linha, estruturas e os
  gráficos a 300 dpi). O ranking também sai em CSV.
- Ranking, pesos e filtros entram no **Ctrl+Z** e na **sessão** (`.ppsession`).

## Painel do design (radar)

Um design de cada vez: estrutura 3D com as interações da interface ao lado de um **gráfico de
aranha** em que, em cada eixo, para fora é melhor. Cada eixo mostra o valor bruto e o percentil
contra todos os designs; as médias dos protocolos ficam atrás para comparação. A escolha de
métricas vale para todos os painéis de design da sessão.

![Painel do design: modelo 3D com a interface à esquerda e o radar de 10 métricas à direita](docs/img/design-radar.png)

## Painéis e figuras

Cada painel é uma grade de células (gráficos e **visualizadores 3D independentes**), arrastáveis e
redimensionáveis, com letras A/B/C, tema escuro/claro/papel e paletas Okabe–Ito, Tol e outras.
A exportação redesenha cada gráfico no tamanho final e passa as células 3D pelo render off-screen
com supersampling: PNG em largura (mm) × dpi, fundo do tema, branco ou transparente.

![Painel exportado direto do app, com letras A–L](docs/img/painel-exportado.png)

## Visualização de estrutura

O modo **Estrutura** cobre o que se faz no ChimeraX para olhar um complexo:

![Complexo binder–pMHC: binder em fita, alvo em superfície semitransparente e a interface em sticks](docs/img/estrutura-interface.png)

- **Abrir** PDB, mmCIF, BinaryCIF (também `.gz`), pasta inteira, arrastar e soltar, buscar no
  RCSB e no AlphaFold DB. Modelos múltiplos (NMR, RFdiffusion).
- **Papéis das cadeias** (binder, alvo, MHC, β2m, peptídeo) detectados e editáveis; no modo Dados
  vêm da própria tabela (`n_binder`/`n_target`).
- **Representações** no modelo de 3 camadas do ChimeraX: fita (cartoon, tubo, traço, putty),
  átomos (sticks, bola-vareta, esferas, linhas) e superfície (SES ou gaussiana na GPU), por
  estrutura, cadeia ou seleção, com transparência.
- **Cor** por cadeia, papel, estrutura secundária, elemento, B-factor/pLDDT, hidrofobicidade,
  carga, arco-íris, ou por **qualquer métrica calculada** (com faixa por percentil).
- **Seleção estilo ChimeraX** (`/B:30-45`, `:TYR,PHE`, `/A & sel :<5`), clique, Shift/Ctrl e a
  **trilha de sequência** sincronizada com o 3D. Modo **Explorar** (vizinhança do resíduo).
- **Interface**: H-bonds, pontes salinas, hidrofóbicos, π–π, cátion–π e halogênio entre os papéis
  escolhidos, com os átomos das ligações; "mostrar só a interface" num clique.
- **Medidas** (distância, ângulo, diedro), rótulos com guia, hidrogênios (PDB2PQR + PROPKA).
- **Comparação**: superposição por sequência ou por TM-align, por cadeia, com RMSD/TM-score e
  restauração das coordenadas.
- **Desfazer/refazer** em tudo, e **sessões** que reabrem estrutura, visual, câmera, painéis e
  filtros como estavam.

## Estúdio estético

O visual da cena é um valor só (luz, material, efeitos, fundo), com presets e transição suave.

![Seis presets de visual aplicados ao mesmo complexo](docs/img/presets.png)

- 10 presets: ChimeraX soft, Figura branca, Goodsell, Glossy, Argila, Pôster escuro, Cinema,
  Chapado, Ray tracing e Trabalho.
- Luzes múltiplas com cor e ângulo, materiais (fosco, cetim, brilhante, metálico), oclusão de
  ambiente, sombras, contorno, névoa, profundidade de campo, sombreamento cel.
- **Footprint** do binder projetado na superfície do alvo e **transparência em gradiente** pela
  distância à interface (os efeitos dos scripts de figura do ChimeraX).
- Vistas canônicas derivadas da geometria (topo do sulco, lateral, ¾).
- Exportação: PNG até o limite da GPU com supersampling, transparente; **turntable/rock em MP4,
  GIF ou APNG** (ffmpeg).

![Footprint do binder (laranja) na superfície do MHC, preset ChimeraX soft](docs/img/estudio-footprint.png)

## Cálculos integrados

O painel **Análises** dispara jobs no `ppcore`, um servidor de jobs em Python; cada job é um
processo próprio (um segfault do Rosetta não derruba nada) e o resultado volta como cor,
tracejado ou superfície na cena.

| Cálculo | Ferramenta | O que aparece |
|---|---|---|
| Interface | PyRosetta `InterfaceAnalyzerMover` | ΔG, dSASA, Sc, packstat, ΔUnsat, H-bonds com energia, insatisfeitos enterrados, energia por resíduo, alanine scan |
| Relax | PyRosetta `FastRelax` ref2015 | Modelos relaxados ao lado do original, em paralelo, com cache |
| Eletrostática | PDB2PQR + APBS | Potencial na superfície (±kT/e) |
| Cavidades | pyKVFinder | Cavidades por volume, profundidade e hidropatia |
| Grafos de interface MHC | MHCXGraph | Componentes conservados entre complexos, projetados no 3D |
| Estrutura secundária | pydssp (CUDA quando há GPU) | Atribuição e SS da interface |
| Alinhamento | TM-align | TM-score, RMSD, superposição aplicada |
| Hidrogênios | PDB2PQR + PROPKA | Protonação em pH escolhido |

Os jobs são agendados por classe de recurso (Rosetta limitado pela RAM livre, APBS ≤ 3, GPU 1) e
cada resultado vai para o cache por hash do arquivo.

![Interface Rosetta de um design binder–pMHC: cartões de ΔG, dSASA, Sc, CMS e ΔUnsat, ΔG por resíduo dos dois lados, H-bonds e insatisfeitos](docs/img/calc-rosetta.png)

| Eletrostática (APBS) | Cavidades do sulco (pyKVFinder) |
|---|---|
| ![Potencial eletrostático do HLA-A2 na superfície, vermelho–branco–azul](docs/img/calc-eletrostatica.png) | ![Duas cavidades no sulco do MHC sob a superfície transparente, com volume, profundidade e resíduos de revestimento](docs/img/calc-cavidades.png) |

![MHCXGraph comparando dois complexos MHC: grafo de associação, componentes e projeção dos nós no 3D](docs/img/calc-mhcxgraph.png)

## Integrações

| Entrada / saída | Como |
|---|---|
| **Pipelines de design** | Tabela de métricas (`.csv`/`.tsv`) com as estruturas PDB/mmCIF ao lado; reconhece as colunas de AF2 initial guess, BindCraft, oráculos (AF2/ESMFold), Rosetta, campanha/reprevisto e sequência (pastas de RFdiffusion/RFD3/RFD4 e BindCraft já testadas) |
| **Bancos de estruturas** | RCSB PDB e AlphaFold DB direto da barra de busca |
| **PyRosetta, APBS, PDB2PQR, pydssp, TM-align, MHCXGraph, pyKVFinder, gemmi** | `ppcore/` (Python), um processo por job |
| **ffmpeg** | Vídeos MP4/GIF/APNG da cena |
| **Slurm (HPC)** | `server/main.cjs` + túnel SSH: arquivos e cálculos no cluster, 3D no navegador |
| **Exportação** | PNG (mm × dpi, transparente), CSV filtrado, CSV do ranking, pacote `.tar.gz` dos escolhidos, sessão `.ppsession` |

## Rodar

```bash
source ../.toolchain/env.sh     # node/npm portáteis (ou um Node 22+ do sistema)
npm install
npm run build
(setsid ./scripts/launch.sh >/tmp/proteinpaint.log 2>&1 &)   # GPU NVIDIA via PRIME + EGL
```

Desenvolvimento: `npm run dev` (Vite na porta 5273). Venv dos cálculos: ver `CLAUDE.md`.

## HPC (Slurm)

Tudo o que o app precisa (Node 22, um env conda com PyRosetta, APBS, PDB2PQR, TM-align,
MHCXGraph, pyKVFinder, pydssp/torch e ffmpeg) é instalado em `.hpc/` (fora do git), com
versões fixas em `hpc/environment.yml`. Da raiz do repositório:

```bash
sbatch hpc/setup.sh             # instala/atualiza (ou: bash hpc/setup.sh); log em pp-setup-<id>.log
sbatch hpc/check.sh             # confere ferramentas e limites dentro de um job
source hpc/env.sh               # node/npm/python do app na shell atual
```

Para recomeçar do zero: `rm -rf .hpc && sbatch hpc/setup.sh`.

**Usar o app**: o HPC reserva o nó e roda o servidor; o 3D roda no navegador do seu computador.

```bash
hpc/pp-hpc start                # 8 CPUs, 32 GB, 8 h; imprime o túnel e a URL
hpc/pp-hpc start -c 32 --mem=128G -t 24:00:00     # opções extras vão para o sbatch
hpc/pp-hpc start --gpu          # com uma A100 (short-gpu-big)
hpc/pp-hpc status               # mostra de novo o túnel e a URL
hpc/pp-hpc stop
```

No seu computador, rode o `ssh -N -L 5273:<nó>:<porta> …` impresso, deixe aberto e entre em
`http://localhost:5273/?token=…`. Os arquivos que o app abre e salva são os do HPC (seu `$HOME`);
"Do meu computador…" e "Baixar no meu computador" atravessam o túnel. Depois de um `git pull`
o job recompila sozinho se o código mudou.

## Testes

Testes de ponta a ponta em janela real com GPU (`scripts/selftest*.cjs`, tabela completa em
`docs/HANDOFF.md`). Os do modo Dados usam os dados piloto do repositório:

```bash
export PP_GPU=nvidia __NV_PRIME_RENDER_OFFLOAD=1 \
  __EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/10_nvidia.json
node_modules/electron/dist/electron scripts/selftest10.cjs /tmp/pp-test   # ranqueamento
```

Os prints deste README saíram desses testes.

## Onde ler

- `docs/HANDOFF.md` — onde o trabalho parou e o que vem a seguir
- `docs/PLAN.md` — fases · `docs/STATUS.md` — o que foi feito e verificado · `docs/REVIEW.md` — correções pedidas
- `CLAUDE.md` — regras do código

## Dados

`data/pilot/pmhc_pkg/` — dados piloto do modo Dados (152 designs pMHC NRAS Q61K, 11 estruturas,
3 alvos), usados por `scripts/selftest4.cjs`, `selftest9.cjs` e `selftest10.cjs`.
`data/reference/analysis_part1.py` — os gráficos Bokeh de referência visual.
