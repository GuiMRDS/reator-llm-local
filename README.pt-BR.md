# Reator LLM Local

[![ESLint](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/eslint.yml/badge.svg)](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/eslint.yml)
[![Prettier](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/prettier.yml/badge.svg)](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/prettier.yml)
[![Typecheck](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/typecheck.yml/badge.svg)](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/typecheck.yml)
[![Testes](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/test.yml/badge.svg)](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/test.yml)
[![Build](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/build.yml/badge.svg)](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/build.yml)
[![Licença](https://img.shields.io/github/license/GuiMRDS/reator-llm-local)](LICENSE)

[English](README.md) · **Português (Brasil)**

Painel local (web + desktop) para ver e controlar os runtimes de IA instalados na máquina: Ollama, LM Studio e llama.cpp (este gerenciado pelo próprio Reator, um processo por modelo). Tudo roda na sua máquina: nenhum dado sai dela. O Reator só se conecta para fora quando você pede (recuperar um modelo do Hugging Face) ou permite (verificar se há versão nova: veja [Atualizações](#atualizações)).

![Carregar o qwen3:8b no Ollama e testá-lo: a resposta chega com o tempo até o primeiro token e os tokens por segundo](docs/images/demo.gif)

<sub>Carregar um modelo e clicar em **Testar**. Gravado na máquina de referência (Ryzen 5 5600GT, RAM quase cheia, contexto de 40.960 tokens): a carga real levou 66 s e aparece acelerada no GIF, com o aviso na tela.</sub>

A documentação do projeto fica em inglês; este guia existe nos dois idiomas.

- Documentação: [docs/](docs/README.md) — arquitetura e decisões (ADRs)
- Novidades: [CHANGELOG.pt-BR.md](CHANGELOG.pt-BR.md) · próximos passos: [docs/ROADMAP.md](docs/ROADMAP.md)
- Vocabulário: [GLOSSARY.md](GLOSSARY.md)
- Para agentes de código (Claude, Codex, Cursor…): [AGENTS.md](AGENTS.md) — regras, convenções e armadilhas
- Design system (Reator): [design/reator/design-system.html](design/reator/design-system.html) — abra no navegador

## Baixar

**[Última versão](https://github.com/GuiMRDS/reator-llm-local/releases/latest)** (Linux e macOS, em **beta**, a partir da 2.0.0). Escolha o arquivo do seu sistema:

| Sistema                                          | Arquivo                                        | Como usar                                                                                                                                             |
| ------------------------------------------------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Windows** (recomendado)                        | `Reator-LLM-Local-Setup-<versão>.exe`          | Instala só para o seu usuário, sem pedir administrador, com atalhos no menu Iniciar e na área de trabalho.                                            |
| Windows, sem instalar                            | `Reator-LLM-Local-<versão>-portatil.exe`       | Roda direto. Usa a mesma pasta de dados do instalado, então os dois veem o mesmo histórico.                                                           |
| **Ubuntu e Debian** (beta)                       | `Reator-LLM-Local-<versão>-linux-x64.deb`      | Abra com a Central de Programas, ou `sudo apt install ./<arquivo>.deb`. Só o instalador do sistema pede a senha; o Reator nunca pede.                 |
| Outros Linux (beta)                              | `Reator-LLM-Local-<versão>-linux-x64.AppImage` | `chmod +x <arquivo>` e abra. No Ubuntu 24.04 ou mais novo, use o `.deb`: o sistema não deixa um AppImage usar o sandbox, e o Reator não abre sem ele. |
| **macOS, Apple Silicon** (M1 ou mais novo, beta) | `Reator-LLM-Local-<versão>-mac-arm64.dmg`      | Arraste o Reator para Aplicativos.                                                                                                                    |
| **macOS, Intel** (beta)                          | `Reator-LLM-Local-<versão>-mac-x64.dmg`        | Arraste o Reator para Aplicativos.                                                                                                                    |

**Desinstalar no Linux e no macOS:** remova o pacote (`sudo apt remove reator-llm-local`), apague o AppImage, ou mova o app para o Lixo. Seus dados ficam: para apagá-los também, apague a pasta de [Arquivos que o app grava](#arquivos-que-o-app-grava).

**Desinstalar no Windows:** em Configurações → Aplicativos → Aplicativos instalados → Reator LLM Local. Seu histórico e suas configurações ficam guardados para uma próxima instalação, a não ser que você marque **Apagar também meu histórico**. Modelos e runtimes nunca são apagados.

**Atualizações:** na primeira abertura o app pergunta se pode verificar se há versão nova. Veja [Atualizações](#atualizações).

Cada release traz o `SHA256SUMS.txt`. Para conferir o arquivo baixado: `Get-FileHash .\Reator-LLM-Local-Setup-<versão>.exe` no PowerShell, `sha256sum <arquivo>` no Linux ou `shasum -a 256 <arquivo>` no macOS deve dar o mesmo hash.

> [!IMPORTANT]
> **Linux e macOS estão em beta.** Testes automáticos instalam e abrem o Reator nos dois, mas ninguém confirmou ainda numa máquina real com GPU, e as velocidades previstas para Mac vêm de tabelas públicas. Você testou, funcionando ou não? [Conte como foi](https://github.com/GuiMRDS/reator-llm-local/issues/new?template=real-machine.yml).

**Requisitos**

- **Windows 11**, 64 bits (x64). No Windows 10 64 bits deve funcionar, mas ainda não foi testado.
- **Linux** de 64 bits (x64). Testado no Ubuntu 24.04, no CI.
- **macOS** com Apple Silicon, testado no CI. O pacote para Intel é gerado e conferido, mas ainda não foi aberto num Mac Intel.
- Pelo menos um runtime instalado: **[Ollama](https://ollama.com)**, **[LM Studio](https://lmstudio.ai)** ou o **[llama.cpp](https://github.com/ggml-org/llama.cpp)** (`llama-server`). O Reator não instala nem baixa runtimes.

> [!WARNING]
> **O app ainda não é assinado.** No Windows, na primeira vez, o SmartScreen pode mostrar "O Windows protegeu o computador": clique em **Mais informações → Executar assim mesmo**.
>
> Com o **Controle Inteligente de Aplicativos** ligado (Segurança do Windows → Controle de aplicativos e navegador), o Windows decide pela reputação de cada arquivo e **pode bloquear** um executável sem assinatura sem opção de abrir ("Uma política de Controle de Aplicativo bloqueou este arquivo"). Na máquina de referência, com essa proteção ligada, o Reator baixado abriu normalmente, mas o Electron usado por `npm run desktop` é bloqueado. Se o Reator for bloqueado, rode pelo código-fonte e use o navegador: com o [Node 24](https://nodejs.org), `npm install` e `npm start`, e abra http://127.0.0.1:4317 (a mesma interface, só sem a bandeja). Não desligue essa proteção por causa do Reator: ela só volta reinstalando o Windows.
>
> No macOS, na primeira vez, o sistema diz que não conseguiu verificar o app. Tente abrir, vá em **Ajustes do Sistema → Privacidade e Segurança** e clique em **Abrir Mesmo Assim**. É uma vez só.
>
> A assinatura do executável está planejada: veja o [ROADMAP](docs/ROADMAP.md).

### Atualizações

A partir da 1.1.0, o app desktop pergunta na primeira abertura: **Verificar se há versão nova do Reator?**

- **Verificar automaticamente**: ao abrir e a cada 6 horas. **Só quando eu pedir**: só pelo botão **Procurar atualização agora** (em **Atualizações**, no topo da tela, ou na bandeja). Até você responder, nada é verificado. Dá para trocar depois em **Atualizações**.
- **O que sai da máquina:** um pedido ao GitHub Releases, que vê o seu endereço IP como qualquer site. Nada sobre seus modelos, seu histórico ou sua máquina é enviado.
- **Nada é baixado nem instalado sem um clique seu.** Quando há versão nova, **Atualizar agora** baixa, confere (SHA-512) e reinicia o Reator na versão nova, sem passar pelo GitHub. **Só baixar** deixa o reinício para quando você clicar em **Reiniciar e atualizar**, e **Agora não** pula essa versão. O Reator espera terminar um carregamento ou um Teste de modelo antes de reiniciar, nunca desliga um runtime e mantém seu histórico e suas configurações.
- **Versão portátil:** ela não pode se substituir enquanto roda. **Baixar** salva a nova em Downloads, conferida pelo `SHA256SUMS.txt`, e abre a pasta; feche esta e abra a nova.
- **Controle Inteligente de Aplicativos:** como o instalador ainda não é assinado, o Windows pode bloquear a atualização. O Reator continua aberto na versão atual e explica o que houve; baixe a versão nova quando ela for assinada, ou rode pelo código-fonte. Não desligue essa proteção.
- **No Linux e no macOS**, **Atualizar agora** também baixa e confere (SHA-256), e o cartão diz antes o que vem depois. O **AppImage** se substitui e reinicia. O **`.deb`** abre no instalador do sistema, que pede a sua senha (o Reator nunca pede); quando ele terminar, clique em **Reiniciar**. No **macOS** o `.dmg` abre e o Reator fecha: arraste a versão nova para Aplicativos e abra. As versões até a 2.0.0 só abrem a página do release.
- **No navegador, com o app desktop aberto**, a página tem o mesmo botão: ele atualiza o app, e a página recarrega sozinha.
- **Rodando pelo código-fonte (`npm start`)**, a página tem o mesmo botão. Ele baixa o código do release no GitHub e as dependências no npm, compila numa pasta separada e só então troca e reinicia, no mesmo terminal; se a versão nova não abrir, a anterior volta. Precisa ser um clone deste repositório na `main`, sem alterações suas; senão ele diz o motivo, e você atualiza com `git pull` e `npm install`.

## Funções

| Função                      | O que faz                                                                                                                                                                        | Decisões                                                                                                                                                                               |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Controle**                | Liga e desliga runtimes, carrega e descarrega modelos e cancela o que está ligando ou carregando, sem abrir janelas de terminal. Fechar o app nunca desliga um runtime.          | [0002](docs/adr/0002-standalone-daemon-on-fixed-localhost-port.md), [0003](docs/adr/0003-runtime-on-off-semantics.md), [0006](docs/adr/0006-runtimes-start-outside-the-daemon-tree.md) |
| **Teste de modelo**         | Uma pergunta curta a um modelo que já está na memória: a resposta, o tempo até o primeiro token e os tokens por segundo. Nunca carrega um modelo.                                | [0010](docs/adr/0010-model-test-one-question.md)                                                                                                                                       |
| **Assistente de memória**   | Lê o arquivo GGUF e a memória livre e propõe perfis para o llama.cpp (Tudo na GPU, Experts na RAM, Parcial, Experts no disco), com a memória, a velocidade esperada e o comando. | [0014](docs/adr/0014-llamacpp-managed-runtime.md), [0015](docs/adr/0015-memory-assistant.md), [0017](docs/adr/0017-full-context-by-default.md)                                         |
| **Armazenamento**           | Quanto cada disco tem livre e quanto os modelos ocupam; apagar com confirmação (GGUF vai para a Lixeira) e recuperar os Removidos.                                               | [0016](docs/adr/0016-delete-and-download-models.md)                                                                                                                                    |
| **Agentes (MCP e Gateway)** | Um servidor MCP em três níveis (desligado, só leitura, controle) e um Gateway pelo qual agentes de código usam os modelos locais, com os tokens medidos. Os dois vêm desligados. | [0011](docs/adr/0011-read-only-mcp-endpoint.md), [0012](docs/adr/0012-mcp-permission-levels-and-control.md), [0013](docs/adr/0013-gateway-for-agents.md)                               |
| **Histórico**               | A linha do tempo do que aconteceu, o uso de cada modelo e os tokens gastos, guardados pelo Daemon. Só números, nunca o texto das perguntas e respostas.                          | [0004](docs/adr/0004-activity-history-kept-by-the-daemon.md)                                                                                                                           |

## As abas

**Em todas as abas:** o último evento + **Atividade** (histórico rápido com contador de novos), conexão com o daemon e RAM.

- **Tela inteira, sem rolagem** a partir de ~900×600; listas longas rolam dentro do próprio painel. Em telas menores (celular) a página rola normalmente.
- **Português e inglês** (a partir da 2.0.0): o app segue o idioma do sistema, e o globo no topo da tela troca. Os números acompanham: "5,2 GB" ou "5.2 GB".
- **Acessível:** abas navegáveis pelo teclado (setas, Home, End) e anunciadas por leitores de tela, foco visível (anel amarelo), contraste de texto AA, gráficos com versão em tabela.

Os caminhos das pastas do usuário aparecem desfocados nos prints.

### Controle

Cada runtime como um núcleo (anel de memória, estado ao vivo) com **Ligar/Desligar**, e a biblioteca de modelos com **Carregar/Descarregar**, filtros e uso de RAM/VRAM. Enquanto algo liga ou carrega, **Cancelar** interrompe e desfaz (sem tocar nos arquivos do modelo). **Testar** (em modelos na memória) faz uma pergunta curta e mostra a resposta chegando, o tempo até o primeiro token, tokens/s e o tempo total; em modelos de embedding, gera o embedding de uma frase fixa e mostra as dimensões.

Sem nenhum modelo, a lista dá lugar ao **Próximo passo**: onde instalar um runtime, **Ligar o Ollama**, ou um campo para baixar por ele o primeiro modelo, com um pequeno já sugerido. Nada é instalado, baixado ou carregado sem um clique.

![Aba Controle em 1440×900](docs/images/controle.png)

### Desempenho

Duas colunas lado a lado: **Computador** (CPU, Memória, Disco, Rede, GPU, no formato do Gerenciador de Tarefas) e **IA local** ("Toda a IA" — quanto da máquina a IA usa — e cada runtime: GPU, CPU, VRAM e memória dos processos dele). Gráficos dos últimos 60 s; cada um também pode ser visto como **Tabela**.

![Aba Desempenho em 1440×900](docs/images/desempenho.png)

### Armazenamento

Cada disco com modelos (livre, ocupado por modelos, aviso abaixo de 10% ou 20 GB livres), os modelos do maior para o menor com **Apagar** (com confirmação: quanto libera e o comando para baixar de novo; recusa modelo carregado), e **Removidos**: o que saiu do disco, pelo Reator ou fora dele, com **Copiar** (o comando), **Recuperar** (da Lixeira, baixando do Hugging Face ou pelo Ollama, com progresso e Cancelar; também no Histórico) e **Esquecer**.

![Aba Armazenamento em 1440×900](docs/images/armazenamento.png)

### Servidores

Todo servidor de IA que responde nesta máquina (portas conhecidas: Ollama, LM Studio, llama.cpp, vLLM, KoboldCpp, Jan…) e os endereços que você adicionar, inclusive de outras máquinas: endereço para copiar (API do Ollama e compatível com OpenAI) e modelos expostos. Nunca liga, desliga ou carrega nada; **Testar conexão** envia uma pergunta curta ao modelo escolhido.

![Aba Servidores em 1440×900](docs/images/servidores.png)

### Histórico

Uso por modelo (vezes carregado, tempo na memória, tempo em uso, velocidade do último teste) e a linha do tempo de tudo que aconteceu, com detalhes do modelo e durações. Botão **Limpar histórico** (com confirmação). Na visão **Tokens**: os tokens gastos por modelo (pedidos, entrada, saída, tempo, saída/s, agente que mais usou e Testes de modelo) em Hoje, 7, 30 ou 90 dias, com gráfico por dia e botão **Limpar uso**.

![Aba Histórico em 1440×900](docs/images/historico.png)

### Agentes

**Uso:** os pedidos que agentes de código fazem aos modelos locais pelo **Gateway**, ao vivo (agente, modelo, tokens/s), os **tokens gastos** hoje e nos últimos 7 dias por agente e por modelo, e os últimos pedidos. **Configuração:** o **Servidor MCP** (nível **Desligado / Só leitura / Controle**), o Gateway (liga/desliga, recusar ou carregar modelo fora da memória) e a configuração pronta de cada agente com **Copiar configuração**.

![Aba Agentes em 1440×900](docs/images/agentes.png)

### No celular

A mesma interface, abaixo de 900 px de largura. Por enquanto o Reator só responde nesta máquina (127.0.0.1): o celular serve para telas pequenas, e o acesso pela rede está no [ROADMAP](docs/ROADMAP.md).

<img src="docs/images/celular.png" alt="Aba Controle num celular (390×844)" width="390">

## Rodar pelo código-fonte

Requer o Node 24, no Windows 11, no Linux ou no macOS. O acesso pela rede, opcional, está decidido no [ADR-0008](docs/adr/0008-any-machine-server-optional.md) e está no [ROADMAP](docs/ROADMAP.md).

```sh
npm install
npm start          # compila e sobe o daemon em http://127.0.0.1:4317 (abra no navegador)
npm run desktop    # app Electron: usa o daemon se já estiver rodando, senão inicia um
```

**Desktop e bandeja.** Fechar a janela só a esconde: o app fica na bandeja do Windows (ícone do Reator) e segue medindo métricas e histórico. Clique no ícone para abrir de novo; **Sair**, no menu da bandeja, encerra o app e o daemon que ele iniciou. **Iniciar com o Windows**, no mesmo menu, fica desligado até você ligar: o app passa a abrir na bandeja quando você entra no Windows, sem janela e sem ligar nenhum runtime. Só o app instalado tem essa opção.

No macOS o ícone fica na barra de menus, e clicar no Dock também reabre a janela. No Linux, se a sua área de trabalho não mostra ícones de bandeja (o GNOME precisa de uma extensão), fechar minimiza em vez de esconder, e **Sair** fica no menu **Reator** da janela.

**Runtime que roda como serviço do sistema.** O instalador do Ollama no Linux o deixa como serviço do `systemd`. O Reator mostra, mede e carrega modelos nele, mas não o desliga, porque isso pediria a senha de administrador, que ele nunca pede; a tela explica. O mesmo vale para serviços do `launchd` no macOS ([ADR-0019](docs/adr/0019-platform-seam.md)).

**Nada de janelas de terminal.** Ligar um runtime, carregar ou descarregar modelos roda tudo em segundo plano: o daemon dá ao runtime um console oculto, herdado por tudo que ele inicia.

**Os runtimes nunca caem junto.** Fechar o daemon ou o app — inclusive matando a árvore de processos, como alguns terminais fazem — não desliga o Ollama nem o LM Studio: o daemon os inicia fora da sua árvore de processos ([ADR-0006](docs/adr/0006-runtimes-start-outside-the-daemon-tree.md)).

### Rodar um agente de código com um modelo local (Gateway)

O **Gateway** deixa agentes de código (Claude Code, OpenCode, Aider, Continue, Cline…) usarem um modelo local **pelo Reator**, que mede cada pedido: tokens de entrada e saída, tempo até o primeiro token, tokens/s e duração. Esses números aparecem na aba **Agentes** ([ADR-0013](docs/adr/0013-gateway-for-agents.md)).

1. Ligue o Runtime (Ollama ou LM Studio) e carregue o modelo no Reator.
2. Na aba **Agentes › Configuração**, ligue o **Gateway** (vem desligado; desligado, `http://127.0.0.1:4317/gateway` responde 404).
3. Escolha **Gateway**, o Runtime e o agente, clique em **Copiar configuração** e use no agente.

| Agente      | Como                                                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code | `$env:ANTHROPIC_BASE_URL = "http://127.0.0.1:4317/gateway/ollama"`, `$env:ANTHROPIC_AUTH_TOKEN = "claude-code"`, `claude --model qwen3:8b` |
| OpenCode    | provider `@ai-sdk/openai-compatible` com `baseURL` `http://127.0.0.1:4317/gateway/ollama/v1` e `apiKey` `opencode`                         |
| Aider       | `aider --openai-api-base http://127.0.0.1:4317/gateway/ollama/v1 --openai-api-key aider --model openai/qwen3:8b`                           |
| Outro       | API OpenAI em `…/gateway/<runtime>/v1`, API do Ollama e da Anthropic em `…/gateway/<runtime>`                                              |

- A **API key** vira o nome do agente no Reator: não é senha e não é conferida.
- O Gateway **nunca liga um Runtime** (desligado, responde 503) e, por padrão, **recusa modelo fora da memória** (para não carregar sem você querer); escolha **Carregar** para permitir.
- Só passam pedidos de conversa, embeddings e listagem de modelos; baixar, apagar ou criar modelos nunca passa.
- **Só os números** ficam guardados (`usage.json`: pedidos por 7 dias, totais por 90 dias), nunca o texto das perguntas e respostas.
- Os tokens das APIs na nuvem (Anthropic, OpenAI) não passam pelo Reator e não são contados.

### Rodar modelos GGUF com o llama.cpp

O Reator liga o `llama-server` do llama.cpp ele mesmo, um processo por modelo carregado, para você escolher como o modelo ocupa a memória ([ADR-0014](docs/adr/0014-llamacpp-managed-runtime.md), [ADR-0015](docs/adr/0015-memory-assistant.md)).

1. **Tenha um llama-server.** O Reator não baixa programas: instale com `winget install ggml.llamacpp` (no Linux e no macOS, `brew install llama.cpp`) ou aponte um que você já tenha. Com o **Controle Inteligente de Aplicativos** do Windows ligado, o build oficial (não assinado) é bloqueado; aponte então o build assinado que vem com o LM Studio: `%USERPROFILE%\.lmstudio\extensions\backends\llama.cpp-win-x86_64-vulkan-avx2-<versão>\llama-server.exe`.
2. **Configurar**, no cartão do llama.cpp na aba Controle: o caminho do `llama-server` (vazio = procurar no PATH e na pasta do winget ou do Homebrew) e as pastas com seus arquivos `.gguf`.
3. **Assistente de memória** (o ícone de camadas ao lado de Testar): lê o arquivo GGUF e a memória livre e propõe **perfis de execução**, do mais rápido ao mais econômico — **Tudo na GPU**, **Experts na RAM** (modelos MoE: a atenção na GPU, os experts na RAM), **Parcial** (parte das camadas na GPU) e **Experts no disco** (roda com pouca RAM, mas muito devagar) — com a VRAM e a RAM estimadas, a velocidade esperada (alta, média, baixa) e o comando exato do `llama-server` para ver e copiar. O contexto começa no **máximo do modelo**; se não couber inteiro na GPU, o Assistente explica e oferece **o maior contexto que cabe** (ou escolha 32k a 4k). Se quiser, o cache KV menor (q8_0). Nunca propõe passar da memória livre menos uma margem (0,5 GB + 5% da VRAM, 2 GB de RAM); se nada couber, diz quanto falta. Perfis que ocupam mais da metade da RAM livre pedem confirmação. Nos Macs com Apple Silicon, CPU e GPU usam a mesma memória: o Assistente faz uma conta só e não propõe dividir o modelo ([ADR-0020](docs/adr/0020-unified-memory.md)).
4. **Carregar com este perfil** inicia o processo do modelo (não há "Ligar"); **Testar agora** mede os tokens/s reais, que aparecem ao lado do estimado da próxima vez e corrigem as estimativas desta máquina. O **Carregar** da lista usa o último perfil que você escolheu; sem nenhum, carrega no contexto máximo se o modelo couber inteiro na GPU, senão abre o Assistente. **Descarregar** encerra o processo; **Desligar** encerra todos. Fechar o app não desliga nada.

**Contexto sem limite por padrão** ([ADR-0017](docs/adr/0017-full-context-by-default.md)): o Reator não corta o contexto dos modelos. No Ollama (quando o Reator o liga) e no LM Studio, cada modelo usa o contexto máximo dele; para limitar, use **Configurar** no cartão do Runtime → "Contexto" (até 32k, 16k, 8k ou 4k tokens). Um contexto grande ocupa mais memória.

Cada modelo carregado responde em `127.0.0.1`, numa porta entre 4400 e 4499, e pelo Gateway em `http://127.0.0.1:4317/gateway/llamacpp` (só modelos já carregados: o Gateway e os agentes via MCP nunca carregam um modelo do llama.cpp).

### Usar com agentes (MCP)

O Reator também é um **servidor MCP** (Model Context Protocol): agentes como Claude Code, Claude Desktop, OpenCode, Cursor e VS Code podem perguntar o que está instalado, ligado e na memória, quanto da máquina está livre, a velocidade medida de cada modelo e qual modelo já carregado serve para a tarefa. Você escolhe o que eles podem fazer ([ADR-0011](docs/adr/0011-read-only-mcp-endpoint.md), [ADR-0012](docs/adr/0012-mcp-permission-levels-and-control.md)):

| Nível          | O que os agentes podem                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **Desligado**  | nada: `http://127.0.0.1:4317/mcp` responde 404 (o padrão)                                                                      |
| **Só leitura** | consultar; nada liga, desliga, carrega, descarrega ou testa modelos                                                            |
| **Controle**   | também ligar e desligar Runtimes, carregar e descarregar modelos, cancelar e testar, com as mesmas travas dos botões do Reator |

No nível Controle, cada pedido de um agente aparece na tela como aviso ("Claude Code pediu: carregar qwen3:8b") e no Histórico. Trocar o nível desconecta os agentes, que se reconectam com as ferramentas do nível novo.

1. Na aba **Agentes › Configuração**, escolha o nível do **Servidor MCP** (vem desligado).
2. Escolha o agente, clique em **Copiar configuração** e cole no arquivo indicado:

| Agente         | Onde                                                      | Configuração                                                                                         |
| -------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Claude Code    | `.mcp.json` do projeto                                    | `{"mcpServers":{"reator":{"type":"http","url":"http://127.0.0.1:4317/mcp"}}}`                        |
| Claude Desktop | `%APPDATA%\Claude\claude_desktop_config.json`             | `{"mcpServers":{"reator":{"command":"npx","args":["-y","mcp-remote","http://127.0.0.1:4317/mcp"]}}}` |
| OpenCode       | `opencode.json`                                           | `{"mcp":{"servers":{"reator":{"type":"remote","url":"http://127.0.0.1:4317/mcp","oauth":false}}}}`   |
| Cursor         | `~/.cursor/mcp.json`                                      | `{"mcpServers":{"reator":{"url":"http://127.0.0.1:4317/mcp"}}}`                                      |
| VS Code        | `.mcp.json` na raiz do workspace (o mesmo do Claude Code) | `{"mcpServers":{"reator":{"type":"http","url":"http://127.0.0.1:4317/mcp"}}}`                        |

No Claude Code também dá para usar `claude mcp add --transport http reator http://127.0.0.1:4317/mcp`. O arquivo do Claude Desktop só aceita servidores por linha de comando: a ponte `mcp-remote` (pacote de terceiros) precisa do Node.js.

Ferramentas de leitura: `get_status`, `list_models`, `get_resources`, `list_servers`, `get_model_benchmarks` (os últimos Testes de modelo do Histórico) e `recommend_model` (escolhe entre os modelos **já carregados**), além de `get_token_usage` (tokens gastos pelo Gateway, por agente e por modelo). No nível Controle, também `start_runtime`, `stop_runtime`, `load_model`, `unload_model`, `cancel` e `test_model` (só os números, nunca o texto da resposta); carregar leva até um minuto e, depois de 50 s, a ferramenta responde "ainda em andamento" sem cancelar. Recursos: `reator://snapshot` e `reator://metrics`. Cada consulta aparece no **Histórico** como "consultou via MCP", com o nome do agente e as ferramentas, nunca os parâmetros; chamadas seguidas de um mesmo agente viram um evento só. Só programas desta máquina alcançam o endereço.

### Arquivos que o app grava

Os caminhos abaixo são do Windows. Nos outros sistemas:

|                                                | Linux                                   | macOS                                                                                                                                    |
| ---------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Dados (`%LOCALAPPDATA%\reator-llm-local\`)     | `~/.local/share/reator-llm-local/`      | `~/Library/Application Support/reator-llm-local/`, com um `trash.json` a mais: onde foi parar cada modelo que o Reator moveu para o Lixo |
| Logs dos runtimes (`%TEMP%\reator-llm-local\`) | `~/.local/state/reator-llm-local/logs/` | `~/Library/Logs/reator-llm-local/`                                                                                                       |

No Linux valem também `XDG_DATA_HOME` e `XDG_STATE_HOME`.

| Onde                                               | O quê                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `%LOCALAPPDATA%\reator-llm-local\`                 | `cache.json` (última lista de modelos de cada runtime), `activity.json` (histórico, últimos 200 eventos), `servers.json` (endereços de servidores que você adicionou), `settings.json` (o nível do MCP, o Gateway, o llama.cpp: caminho e pastas, o limite de contexto e a escolha das atualizações), `usage.json` (os números dos pedidos pelo Gateway, nunca o texto), `removed.json` (os Removidos: modelos que saíram do disco, com o comando para baixar de novo), `llamacpp.json` (os `llama-server` que o Reator iniciou: modelo, porta, perfil) e `profiles.json` (o que cada perfil do Assistente de memória fez nesta máquina: carregou ou falhou, e os tokens/s medidos). |
| `%LOCALAPPDATA%\@reator-llm-localdesktop-updater\` | A atualização baixada (`pending\`), só no app desktop, depois de você clicar em **Baixar**. Pode ser apagada.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `%TEMP%\reator-llm-local\`                         | `<runtime>.stderr.log` e `.stdout.log`: o que o runtime iniciado pelo daemon escreveu (zerados a cada vez que ele é ligado). No llama.cpp, um por porta: `llama-server-<porta>.stderr.log`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

O projeto se chamava **LLM Local**: na primeira execução depois da troca de nome, a pasta antiga `%LOCALAPPDATA%\llm-local` é movida para a nova, sem perder histórico nem cache.

Apagar `activity.json` ou usar **Limpar histórico** zera o histórico. Nenhum arquivo dos seus modelos ou dos runtimes é tocado: só o botão **Apagar** da aba Armazenamento apaga um modelo, depois que você confirma (Ollama pela própria API; arquivos GGUF vão para a Lixeira do sistema, ou o Lixo no macOS).

### Se algo der errado

- **"A porta 4317 está ocupada"** — outro programa usa a porta: feche-o ou defina `REATOR_LLM_LOCAL_PORT`.
- **Ollama não liga pelo painel** — o motivo aparece no aviso e em `%TEMP%\reator-llm-local\ollama.stderr.log`. A primeira partida pode levar ~40 s (detecção da GPU).
- **"Uma política de Controle de Aplicativo bloqueou este arquivo" ao abrir o Reator ou o `npm run desktop`**: o Controle Inteligente de Aplicativos do Windows pode bloquear executáveis sem assinatura, e nem o Reator nem o Electron são assinados. Use `npm start` e abra http://127.0.0.1:4317 no navegador (veja [Baixar](#baixar)).
- **No Windows, o Reator demora alguns segundos para abrir na primeira vez** (depois de instalar ou atualizar) — o Windows verifica um programa que ainda não conhece antes de deixá-lo rodar, e o do Reator é grande (~240 MB) e ainda não é assinado. Na máquina de referência isso levou de 4 a 11 s, uma vez por versão; depois, a janela abre em cerca de meio segundo. Não é preciso desligar nenhuma proteção.
- **`npm run desktop` diz que o Electron não está instalado** — o Controle Inteligente de Aplicativos do Windows pode bloquear o descompactador nativo que o instalador do Electron usa ("Uma política de Controle de Aplicativo bloqueou este arquivo"). Descompacte o zip oficial que ficou no cache: `Expand-Archive "$env:LOCALAPPDATA\electron\Cache\*\electron-v<versão>-win32-x64.zip" node_modules\electron\dist` e crie `node_modules\electron\path.txt` com o texto `electron.exe`.
- **Atualização: "A versão X não foi instalada"** — o Controle Inteligente de Aplicativos bloqueou o instalador novo, que ainda não é assinado. Abrir pela pasta também é recusado, porque o Windows decide pelo arquivo. Continue na versão atual, que segue funcionando; a próxima pode passar.
- **llama.cpp: "O Windows bloqueou este llama-server"** — o Controle Inteligente de Aplicativos recusa executáveis não assinados, como os builds oficiais do llama.cpp. Em **Configurar**, aponte o `llama-server.exe` assinado do LM Studio (caminho acima). Desligar essa proteção também resolve, mas ela só volta reinstalando o Windows.
- **llama.cpp: "Sem memória para este perfil"** — o modelo não coube como o perfil previa: abra o Assistente de memória e escolha um perfil mais econômico (a falha fica registrada ao lado do perfil). O que o `llama-server` escreveu está em `%TEMP%\reator-llm-local\llama-server-<porta>.stderr.log`.
- **Linux: o Reator em AppImage diz para instalar o `.deb`** — o Ubuntu 24.04 ou mais novo não deixa um AppImage usar o sandbox do Chromium. O `.deb` registra essa permissão.
- **macOS: o llama.cpp é bloqueado** — um `llama-server` baixado pelo navegador fica em quarentena. Instale com `brew install llama.cpp`.
- **macOS: "não deixou o Reator tirar o arquivo do Lixo"** — abra o Lixo no Finder e use **Colocar de volta**.
- **LM Studio não liga** — na máquina de referência, `lms server start` falha por um `llmster-pid.lock` antigo do próprio LM Studio (o app não mexe nele). Enquanto isso, ligue o servidor pelo próprio LM Studio: o painel detecta o servidor ligado e mostra os modelos.

## Desenvolvimento

```sh
npm run dev:daemon        # daemon com reload (tsx watch)
npm run dev:web           # Vite em http://localhost:5173, com proxy de /api para o daemon
npm test                  # testes: lógica, daemon, telas, processos e métricas reais do sistema em que rodam
npm run test:integration  # contra o Ollama real: liga, carrega, descarrega, desliga
npm run typecheck
npm run lint
npm run format            # Prettier (format:check só confere)
npm run build             # web + daemon (o desktop compila no npm run desktop)
npm run dist              # os pacotes do sistema em que roda, em release/ (electron-builder)
```

**Testes:** regras de apresentação e o hook da web; Supervisor, Providers (contra HTTP falso com respostas reais gravadas), métricas e histórico no core; API do daemon e o MCP (com o cliente oficial do SDK); **testes de tela** que renderizam os componentes e os usam como um usuário; e, em cada sistema, testes com **processos reais** (runtime fora da árvore do daemon) e as **métricas reais**.

**Qualidade automática:**

- a cada commit, Husky + lint-staged rodam ESLint (`--max-warnings=0`) e Prettier nos arquivos alterados;
- a cada pull request, o [GitHub Actions](.github/workflows/) roda no Windows, no Ubuntu e no macOS (Node 24), um workflow por verificação: tipos, lint, formatação, testes e build;
- PRs que mexem nos pacotes também os instalam e abrem numa máquina limpa de cada sistema.

Variáveis: `REATOR_LLM_LOCAL_PORT` (padrão 4317), `OLLAMA_MODELS`, `REATOR_LLM_LOCAL_WEB_DIR`, `REATOR_LLM_LOCAL_DAEMON` (desktop), `INTEGRATION=1` (testes contra o Ollama real). Os nomes antigos `LLM_LOCAL_*` continuam aceitos.

## Estrutura

```
apps/daemon      servidor Fastify: Supervisor, métricas, histórico, API, MCP (/mcp) e a UI compilada
apps/web         React + Vite (lógica em hooks/, api/, logic/; visual em components/ + styles.css)
apps/desktop     Electron: janela no estilo Reator, bandeja, ícone em assets/
packages/shared  esquemas zod da API (Snapshot, Action, Metrics, ActivityEvent…) e das ferramentas MCP
packages/core    Supervisor, Providers (Ollama, LM Studio, llama.cpp), CommandRunner, métricas, histórico
design/          design system Reator (HTML/CSS/JS puro, offline)
docs/            arquitetura e decisões (ADRs) — índice em docs/README.md
.github/         CI (GitHub Actions)
```

## Trocar o visual

A lógica fica em `apps/web/src/hooks/useDashboard.ts`, `apps/web/src/api/` e `apps/web/src/logic/` (`present.ts`, `performance.ts`, `history.ts` — regras puras, testadas). Os componentes em `apps/web/src/components/` só recebem props e disparam callbacks, e o visual inteiro está em `styles.css` com os tokens do Reator no topo. Trocar o design é trocar esses dois, sem tocar na lógica; os testes de tela usam papéis e nomes acessíveis (não classes CSS), então continuam valendo.

## Ajuda e segurança

Algo deu errado, ou falta alguma coisa? [Abra uma issue](https://github.com/GuiMRDS/reator-llm-local/issues/new/choose), em português ou inglês. Falhas de segurança são relatadas em particular: veja o [SECURITY.md](SECURITY.md).

## Licença

[Apache-2.0](LICENSE). Copyright 2026 Guilherme Marinho (veja [NOTICE](NOTICE)).
