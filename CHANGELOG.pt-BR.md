# Novidades

[English](CHANGELOG.md)

Todas as mudanças que o usuário percebe, por versão. O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e as versões seguem o [Versionamento Semântico](https://semver.org/lang/pt-BR/). Cada função aponta para a decisão (ADR) que a explica.

## [Unreleased]

### Alterado

- **A pergunta sobre verificar se há versão nova** agora é um cartão no canto, e não mais uma janela por cima da primeira tela. As opções são as mesmas, e nada é verificado antes da sua resposta ([ADR-0018](docs/adr/0018-update-with-consent.md)).

### Adicionado

- **Iniciar com o Windows**, no menu da bandeja do app instalado: desligado até você ligar. O app abre na bandeja, sem janela, e não liga nenhum runtime ([ADR-0007](docs/adr/0007-desktop-packaging-and-tray.md)).
- **Próximo passo**: sem nenhum modelo, o Controle diz o que fazer em seguida em vez de mostrar uma lista vazia: onde instalar um runtime, ligar o Ollama ou baixar por ele o primeiro modelo, com um pequeno já sugerido, o progresso e **Cancelar** ([ADR-0016](docs/adr/0016-delete-and-download-models.md)).
- **Runtimes que não estão instalados** agora têm um link para o site oficial.

### Corrigido

- Sem nenhum modelo, a lista não diz mais "Nenhum modelo neste filtro", como se a culpa fosse do filtro.

## [2.1.2] - 2026-12-31

Uma versão de manutenção, sem funções novas: o topo da tela cabe inteiro no navegador, e ficou mais fácil contar o que deu errado.

### Alterado

- **Linux e macOS agora são apresentados como beta**: testes automáticos instalam e abrem o Reator nos dois, mas falta a confirmação de pessoas em máquinas reais. Nada mudou no app. [Conte como foi na sua](https://github.com/GuiMRDS/reator-llm-local/issues/new?template=real-machine.yml).
- **Relatos em português ou inglês**: o GitHub tem formulários para erros e ideias, e falhas de segurança podem ser relatadas em particular ([SECURITY.md](SECURITY.md)).

### Corrigido

- **O texto da RAM não é mais cortado no navegador** em janelas com cerca de 1.280 px de largura: ali a barra dá lugar aos números, como já acontecia no app desktop. Em algumas larguras menores, o topo da tela também passava um pouco da página.

### Limites conhecidos

- **No Windows, a primeira abertura de cada versão demora alguns segundos**, também depois de atualizar: o Windows verifica o programa, que ainda não é assinado, antes de deixá-lo rodar. As seguintes são rápidas.

## [2.1.1] - 2026-12-30

O Reator ficou **mais leve**: com a janela aberta e a IA ociosa, usa cerca de 12 vezes menos processador na máquina em que foi medido, e ocupa menos espaço.

### Alterado

- **Muito menos uso do processador com a janela aberta**: luzes e feixes agora só se movem enquanto a IA trabalha (respondendo, carregando ou com uma ação em andamento). Com a IA ociosa, ficam acesos e parados.
- **App menor**: só os textos do Chromium em português e inglês vêm junto. No Windows, cerca de 8 MB a menos para baixar e 46 MB a menos no disco.

### Corrigido

- **Ligar não mostra mais um erro** quando o próprio app do Ollama liga o servidor no mesmo instante: o Reator o reconhece e mostra o Ollama como ligado.

## [2.1.0] - 2026-12-26

O Reator agora se atualiza **com um clique, sem passar pelo GitHub**, no Windows, no Linux e no macOS, pelo app desktop ou pelo navegador. Nada é baixado nem instalado sem esse clique, e os runtimes continuam ligados.

Para chegar a esta versão a partir da 2.0.0: no Windows, pelo botão de atualização do app, como antes; no Linux e no macOS, pela página do release, uma última vez; pelo código-fonte, com `git pull`, `npm install` e `npm start`.

### Adicionado

- **Atualizar agora**: um clique baixa a versão nova, confere, espera o que estiver em andamento e reinicia o Reator, sem passar pelo GitHub. **Só baixar** deixa o reinício para depois ([ADR-0024](docs/adr/0024-update-without-leaving-the-reator.md)).
- **Atualizar pelo navegador**: com o app desktop aberto, a aba do navegador mostra o mesmo botão de atualização e recarrega sozinha na versão nova.
- **Atualizar rodando pelo código-fonte**: com o `npm start`, a página atualiza a pasta para o último release e reinicia sozinha. A versão nova é preparada à parte, e a anterior volta se ela não abrir.
- **Atualizar no Linux e no macOS**: o Reator baixa e confere o pacote. O AppImage se substitui e reinicia; o `.deb` abre no instalador do sistema, e depois o Reator oferece reiniciar; no macOS o `.dmg` abre e o Reator fecha, para você arrastar a versão nova para Aplicativos.

## [2.0.0] - 2026-12-24

O Reator agora roda também no **Linux** e no **macOS**, com as mesmas garantias do Windows: fechar o app nunca desliga um runtime, nada liga ou apaga sem você, modelos apagados vão para a lixeira do sistema, e tudo responde só em `127.0.0.1`.

### Adicionado

- **Pacotes para Linux e macOS**: `.deb` (recomendado no Ubuntu) e AppImage, x64; `.dmg` para Apple Silicon e para Intel. No macOS o Reator fica na barra de menus; no Linux, na bandeja, ou minimizado quando a área de trabalho não tem uma ([ADR-0022](docs/adr/0022-linux-and-macos-packages.md)).
- **O app em inglês**, além do português: a tela inteira, os avisos, a bandeja, os menus e o instalador do Windows. Ele segue o idioma do sistema, e o globo no topo da tela troca. Os eventos que já estão no Histórico ficam no idioma em que foram escritos ([ADR-0023](docs/adr/0023-app-in-two-languages.md)).
- **Runtimes que rodam como serviço do sistema** (o Ollama instalado no Linux, por exemplo): o Reator mostra, mede e carrega modelos, mas não desliga o serviço, e a tela explica por quê. Ele nunca pede senha de administrador ([ADR-0019](docs/adr/0019-platform-seam.md)).
- **Desempenho no Linux e no macOS**: CPU, memória, disco, rede, GPU (NVIDIA e AMD no Linux, Apple no macOS) e quanto cada runtime usa.
- **Memória unificada nos Macs com Apple Silicon**: CPU e GPU usam a mesma memória, então o Assistente faz uma conta só. As velocidades previstas ainda não foram conferidas num Mac real; os Testes de modelo as corrigem ([ADR-0020](docs/adr/0020-unified-memory.md)).
- **Lixeira do Linux e Lixo do macOS**: apagar e recuperar arquivos GGUF como no Windows ([ADR-0021](docs/adr/0021-trash-on-every-system.md)).

### Corrigido

- **Janelas estreitas:** entre 900 e 1.100 px as duas partes do Desempenho apareciam uma sobre a outra; agora rolam numa coluna. No Controle, abaixo de ~1.060 px, o título ficava escondido atrás da barra do topo; agora os três runtimes continuam lado a lado. O botão **Atividade** não some mais no navegador em janelas de até ~1.380 px, e "2 modelos" não aparece mais cortado no cartão do runtime.

### Limites conhecidos

- **No Linux e no macOS, versão nova só avisa**: o botão abre a página do release.
- **O app ainda não é assinado.** No macOS é preciso autorizar a primeira abertura em Ajustes do Sistema: veja "Baixar" no README.
- **O AppImage não abre no Ubuntu 24.04 ou mais novo**, que não deixa um AppImage usar o sandbox: use o `.deb`.

## [1.1.0] - 2026-12-16

### Adicionado

- **Atualização dentro do app, só se você deixar.** Na primeira abertura o Reator pergunta "Verificar se há versão nova do Reator?": **Verificar automaticamente** (ao abrir e a cada 6 h) ou **Só quando eu pedir**. Até você responder, nada é verificado. Cada etapa é um clique seu: **Baixar** (o arquivo é conferido pelo SHA-512 do release) e **Reiniciar e atualizar**, que espera terminar um carregamento ou um Teste de modelo e nunca desliga um runtime. A versão portátil salva a nova em Downloads, conferida pelo `SHA256SUMS.txt`. A escolha fica em **Atualizações**, no topo da tela, e "Procurar atualização agora" também está na bandeja ([ADR-0018](docs/adr/0018-update-with-consent.md)).
- **O LM Studio também avisa antes de um modelo que não cabe.** Como no Ollama, antes de carregar o Reator soma os pesos do modelo e o cache do contexto e compara com a memória livre; se não couber, oferece **Carregar assim mesmo** ou **Limitar a N tokens**. Modelos que ele não consegue medir (MLX, ou sem o contexto no arquivo) carregam como antes ([ADR-0017](docs/adr/0017-full-context-by-default.md)).

### Corrigido

- **O Daemon fecha na hora com Ctrl+C**, mesmo com o painel aberto no navegador. Antes, a conexão de atualização ao vivo da página o segurava aberto; agora ele fecha as conexões, e em último caso encerra depois de 3 s.
- **No app, o botão Atividade aparece de novo no tamanho padrão da janela.** Em janelas mais estreitas que ~1.480 px ele encolhia até sumir; agora "LLM LOCAL", a palavra "ao vivo" e o rótulo "RAM" dão lugar a ele.

### Segurança

- **O instalador ainda não é assinado.** O SHA-512 que confere a atualização vem do mesmo release, então protege o download, não o release em si. Com o Controle Inteligente de Aplicativos ligado, o Windows pode bloquear o instalador novo; o Reator então continua aberto na versão atual e explica o que houve. A assinatura (SignPath) resolve isso e está no [ROADMAP](docs/ROADMAP.md).

## [1.0.1] - 2026-12-14

Versão de manutenção, sem funções novas. É a primeira versão publicada para baixar: o release da 1.0.0 não chegou a ser publicado porque o teste de instalação do CI falhou num erro do próprio teste.

### Corrigido

- **O Reator reiniciado não esquece mais que foi ele quem ligou o Ollama.** Se o Windows travasse por um instante o arquivo onde o Reator anota isso (um antivírus examinando o arquivo, por exemplo), o Reator passava a tratar o Ollama como ligado por outro programa, e **Desligar** fechava também o app do Ollama na bandeja. Agora ele lê o arquivo de novo na próxima verificação, e o arquivo é sempre gravado inteiro.
- **Os arquivos do release são conferidos antes de serem publicados**: o CI baixa de volta o instalador e o portátil e confere os SHA-256 com o `SHA256SUMS.txt` antes de tornar o release público ([ADR-0007](docs/adr/0007-desktop-packaging-and-tray.md)).

## [1.0.0] - 2026-12-09

A primeira versão para baixar: um painel local para ver e controlar o Ollama, o LM Studio e o llama.cpp sem usar o terminal. Tudo roda em `127.0.0.1` e nenhum dado sai da máquina.

### Adicionado

- **Instalador e versão portátil para Windows** (x64): o instalador é por usuário, sem pedir administrador; os dois usam a mesma pasta de dados. A desinstalação mantém o histórico, a não ser que você marque "apagar também meu histórico", e nunca toca em modelos nem runtimes. O executável ainda não é assinado: veja "Baixar" no README ([ADR-0007](docs/adr/0007-desktop-packaging-and-tray.md), [ADR-0009](docs/adr/0009-daemon-in-a-utility-process.md)).
- **Controle**: ligar e desligar runtimes, carregar e descarregar modelos e cancelar o que está ligando ou carregando, desfazendo o que começou sem tocar nos arquivos do modelo. Os runtimes rodam sem janelas de terminal e fora da árvore de processos do Reator, então fechar o app nunca desliga um runtime ([ADR-0002](docs/adr/0002-standalone-daemon-on-fixed-localhost-port.md), [ADR-0003](docs/adr/0003-runtime-on-off-semantics.md), [ADR-0006](docs/adr/0006-runtimes-start-outside-the-daemon-tree.md)).
- **Desktop na bandeja**: fechar a janela só a esconde, e o Reator segue medindo métricas e histórico até você clicar em **Sair** ([ADR-0001](docs/adr/0001-electron-as-thin-desktop-shell.md), [ADR-0007](docs/adr/0007-desktop-packaging-and-tray.md)).
- **Desempenho**: CPU, memória, disco, rede e GPU no formato do Gerenciador de Tarefas, ao lado de quanto da máquina cada runtime usa, com gráficos dos últimos 60 s que também viram tabela ([ADR-0005](docs/adr/0005-windows-metrics-from-one-cim-loop.md)).
- **Teste de modelo**: uma pergunta curta a um modelo que já está na memória, com a resposta, o tempo até o primeiro token e os tokens por segundo; em modelos de embedding, as dimensões. Nunca carrega um modelo e o Histórico guarda só os números ([ADR-0010](docs/adr/0010-model-test-one-question.md)).
- **llama.cpp gerenciado pelo Reator**: um `llama-server` por modelo carregado, a partir de um Perfil de execução fechado; o Reator nunca baixa programas ([ADR-0014](docs/adr/0014-llamacpp-managed-runtime.md)).
- **Assistente de memória**: lê o arquivo GGUF e a memória livre e propõe perfis (Tudo na GPU, Experts na RAM, Parcial, Experts no disco), com a memória estimada, a velocidade esperada e o comando exato; nunca passa da memória livre menos uma margem e lembra o que cada perfil mediu ([ADR-0015](docs/adr/0015-memory-assistant.md)).
- **Contexto completo por padrão**: cada modelo usa o contexto máximo dele; limitar é uma escolha sua em Configurar ([ADR-0017](docs/adr/0017-full-context-by-default.md)).
- **Armazenamento**: o espaço de cada disco e quanto os modelos ocupam, **Apagar** com confirmação (Ollama pela própria API, GGUF para a Lixeira) e a lista **Removidos**, com o comando para baixar de novo e **Recuperar** da Lixeira, do Hugging Face ou pelo Ollama, sem nunca escrever por cima de um arquivo ([ADR-0016](docs/adr/0016-delete-and-download-models.md)).
- **Servidores**: todo servidor de IA que responde nesta máquina e os endereços que você adicionar, só para consultar, com **Testar conexão** ([ADR-0008](docs/adr/0008-any-machine-server-optional.md), [ADR-0010](docs/adr/0010-model-test-one-question.md)).
- **Histórico**: a linha do tempo do que aconteceu, o uso de cada modelo e os tokens gastos, guardados pelo Daemon entre reinícios ([ADR-0004](docs/adr/0004-activity-history-kept-by-the-daemon.md)).
- **Servidor MCP** para agentes (Claude Code, Claude Desktop, OpenCode, Cursor, VS Code), desligado por padrão, em três níveis: desligado, só leitura e controle. No nível controle, cada pedido de um agente aparece na tela e no Histórico ([ADR-0011](docs/adr/0011-read-only-mcp-endpoint.md), [ADR-0012](docs/adr/0012-mcp-permission-levels-and-control.md)).
- **Gateway** para agentes de código usarem os modelos locais pelo Reator, com tokens e velocidade medidos por agente e por modelo. Vem desligado, nunca liga um runtime e nunca guarda o texto ([ADR-0013](docs/adr/0013-gateway-for-agents.md)).

[2.1.1]: https://github.com/GuiMRDS/reator-llm-local/releases/tag/v2.1.1
[2.1.0]: https://github.com/GuiMRDS/reator-llm-local/releases/tag/v2.1.0
[2.0.0]: https://github.com/GuiMRDS/reator-llm-local/releases/tag/v2.0.0
[1.1.0]: https://github.com/GuiMRDS/reator-llm-local/releases/tag/v1.1.0
[1.0.1]: https://github.com/GuiMRDS/reator-llm-local/releases/tag/v1.0.1
[1.0.0]: https://github.com/GuiMRDS/reator-llm-local/releases/tag/v1.0.0
