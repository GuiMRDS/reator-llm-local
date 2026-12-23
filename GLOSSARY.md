# Reator LLM Local

Painel local para ver e controlar os runtimes de IA instalados na máquina e os modelos que eles gerenciam, sem usar o terminal.

## Runtimes

**Runtime** (_Runtime_):
Software instalado na máquina que executa modelos e expõe uma API local, como Ollama, LM Studio ou llama.cpp server. É o termo que o usuário vê. O llama.cpp é gerenciado pelo Reator com um processo por modelo carregado: não tem "Ligar", liga ao carregar um modelo.
_Avoid_: engine, backend, servidor de IA

**Provider** (_RuntimeProvider_):
A peça do sistema que sabe falar com um tipo de Runtime. Existe um Provider por tipo de Runtime. Não é sinônimo de Runtime: o Provider é quem controla, o Runtime é o que é controlado.
_Avoid_: adapter (como termo de domínio), driver, integração

**Estado do Runtime** (_RuntimeState_):
A situação atual de um Runtime: não instalado, desligado, ligando, ligado, desligando ou em erro. "Ligado" significa que a API do Runtime responde, não importa quem o iniciou.
_Avoid_: status online/offline

**Iniciado externamente** (_externallyStarted_):
Um Runtime que está ligado sem ter sido ligado pelo Daemon (pela bandeja do sistema, pelo boot, por um serviço do sistema ou pelo usuário).

## Modelos

**Modelo** (_Model_):
Um modelo baixado em disco e gerenciado por um Runtime, identificado pelo par Runtime + nome do modelo.
_Avoid_: LLM (como termo genérico), arquivo, peso

**Tipo de modelo** (_ModelKind_):
Classificação de um Modelo pelo que ele produz: de chat (gera texto) ou de embedding (gera vetores).

**Assistente de memória** (_memory assistant_):
Para um modelo do llama.cpp, lê o arquivo GGUF e a memória livre da máquina e propõe Perfis de execução, do mais rápido ao mais econômico, com a memória estimada, a velocidade esperada e o comando exato. Nunca passa da memória livre menos a margem de segurança e mostra ao lado o que os testes mediram.
_Avoid_: otimizador, auto-config

**Perfil de execução** (_ExecutionProfile_):
Como um modelo do llama.cpp é colocado na memória: quantas camadas vão para a GPU, os Experts de quantas camadas ficam na RAM, o tamanho do contexto e o tipo do cache KV. Um conjunto fechado de números; o mesmo perfil gera o comando que roda e o que o usuário vê.
_Avoid_: preset, configuração de carga

**Offload** (_offload_):
Pôr parte de um modelo num lugar diferente do resto: camadas na GPU (VRAM) e o resto na RAM, ou os Experts na RAM enquanto a atenção fica na GPU. É o que o Perfil de execução escolhe.

**Expert** (_expert_):
Num modelo MoE (_mixture of experts_), cada um dos blocos da camada que só alguns tokens usam: o modelo tem muitos (128 no Qwen3-30B-A3B) e ativa poucos por token (8). São a maior parte do arquivo, mas lidos pouco a pouco, por isso podem ficar na RAM ou no disco.

**Instância carregada** (_LoadedInstance_):
Um Modelo que está na memória de um Runtime, pronto para uso, com seu consumo de RAM e VRAM. Hoje existe no máximo uma por Modelo.
_Avoid_: modelo ativo, modelo rodando

## Controle

**Ação** (_Action_):
Uma das operações fixas que o usuário pode pedir: ligar ou desligar um Runtime, carregar ou descarregar um Modelo, apagar um Modelo do disco, baixar de novo um Modelo do Ollama, recuperar um Modelo dos Removidos, ou cancelar. Nenhuma outra operação muda o estado dos Runtimes (o Teste de modelo só faz uma pergunta). Apagar, baixar e recuperar só o usuário pede, nunca um agente.
_Avoid_: comando

**Removidos** (_RemovedLog_):
A lista dos Modelos que saíram do disco, apagados pelo Reator ou sumidos por fora, com Runtime, tamanho, data e o comando para baixar de novo (`ollama pull`, `lms get`, `hf download`). Fica em `removed.json`; nunca guarda o Modelo em si.
_Avoid_: nuvem, lixeira

**Recuperar** (_recover_):
A Ação que traz de volta um Modelo dos Removidos: da lixeira do sistema (GGUF), baixando do Hugging Face (llama.cpp, quando não está mais na Lixeira) ou baixando de novo pelo Ollama. Só o usuário pede; nunca escreve por cima de um arquivo que já existe.
_Avoid_: restaurar (é só um dos caminhos), desfazer

**Teste de modelo** (_ModelTest_):
Uma pergunta curta enviada a um Modelo que já está na memória, para confirmar que ele responde e medir o desempenho: tempo até o primeiro token, tokens por segundo, tokens gerados e tempo total. Num Modelo de embedding, gera o vetor de uma frase fixa e mostra as dimensões. Não é um chat nem uma Ação: não guarda conversa e nunca carrega o Modelo, mas ocupa o Runtime como uma Ação enquanto roda e pode ser cancelado. O Histórico guarda o resultado e os números, nunca o texto. Também dá para testar os modelos de um Servidor local.
_Avoid_: chat, conversa, benchmark

**Cancelar** (_cancel_):
Interromper um Runtime que está ligando ou um Modelo que está carregando, desfazendo o que já começou: o processo iniciado é encerrado, o Modelo sai da memória. Nunca toca nos arquivos do Modelo. Só existe enquanto algo está ligando ou carregando.

**Daemon** (_Daemon_):
O processo local que é o único dono dos Providers. A interface só vê os Runtimes por meio dele.
_Avoid_: servidor, backend, agente

**Evento de estado** (_StateEvent_):
Aviso emitido pelo Daemon sempre que o Estado de um Runtime, seus Modelos ou suas Instâncias carregadas mudam, ou quando uma Ação falha. Transitório: vai para quem está conectado e não é guardado.

**Aviso** (_Notice_):
Mensagem curta para o usuário sobre algo que deu errado ou precisa de atenção (uma Ação falhou, um Runtime parou sozinho). Aparece no canto e some sozinha.

## Uso e histórico

**Agente local** (_RuntimeUsage_):
Os processos de um Runtime vistos pelo sistema operacional: CPU, memória, GPU e VRAM que eles estão usando agora. É como a interface chama os Runtimes na aba Desempenho. Processos filhos contam para o Runtime pai (o `llama-server.exe` do Ollama é do Ollama).
_Avoid_: agente de IA, bot

**Métricas** (_Metrics_):
Uma leitura da máquina num instante, no nível do Gerenciador de Tarefas (CPU, memória, disco, rede, GPU), mais o uso de cada Agente local. O Daemon envia uma a cada ~2,5 s; a aba Desempenho mostra os últimos 60 s.

**Evento de atividade** (_ActivityEvent_):
Uma mudança registrada no Histórico: Runtime ligando, ligado, desligando, desligado ou em erro; Modelo carregando, carregado, saindo da memória ou testado. Traz o Modelo (parâmetros, quantização, tipo) e, quando algo termina, quanto tempo durou.

**Histórico** (_ActivityLog_):
Os últimos 200 Eventos de atividade, guardados pelo Daemon em disco. Sobrevive a recarregar a página e a reiniciar o Daemon; o usuário pode limpar.
_Avoid_: log, eventos da sessão

**Tempo na memória**:
Quanto tempo uma Instância carregada existiu, de "carregado" até "saiu da memória".

**Servidor local** (_LocalServer_):
Qualquer servidor de IA que responde a uma API conhecida (a do Ollama ou a compatível com OpenAI), nesta máquina ou em outra cujo endereço o usuário adicionou. Pode ou não ser um Runtime controlado pelo Reator; os que não são aparecem só para leitura.
_Avoid_: endpoint, host

**Toda a IA**:
A soma de todos os Runtimes na aba Desempenho, comparada com a máquina inteira: que fatia da GPU, da VRAM e da CPU a IA está usando.

**Tempo em uso**:
A parte do Tempo na memória em que o Runtime estava de fato trabalhando (GPU acima de 10% ou CPU acima de 20%). É uma estimativa: com dois Modelos do mesmo Runtime carregados, os dois recebem o mesmo tempo.

## Agentes

**Integração MCP** (_MCP endpoint_):
O Reator como servidor MCP (Model Context Protocol) em `http://127.0.0.1:4317/mcp`, para agentes de IA (Claude Code, Claude Desktop, OpenCode, Cursor, VS Code) consultarem e administrarem esta máquina, conforme o Nível do MCP. Vem desligada; o nível se escolhe na aba Integrações.
_Avoid_: API para agentes, plugin

**Nível do MCP** (_MCP level_):
O que os agentes podem fazer pelo MCP, escolhido pelo usuário e igual para todos: **Desligado** (o endereço responde 404), **Só leitura** (só consultar) ou **Controle** (também as Ações e o Teste de modelo, pelo Supervisor, com as mesmas travas dos botões). Trocar o nível desconecta os agentes.
_Avoid_: permissão de agente, modo admin

**Pedido de agente** (_agent_action_):
O Evento de atividade de um agente que pediu uma Ação ou um Teste de modelo pelo MCP, no nível Controle: "Claude Code pediu: carregar qwen3:8b". Vira também um Aviso na tela e aparece no menu Atividade, porque muda estado. Um evento por pedido, nunca agrupado.
_Avoid_: comando remoto

**Gateway** (_gateway_):
O repasse do Reator em `http://127.0.0.1:4317/gateway/<runtime>` que deixa um agente de código usar um modelo local pelo Reator, que mede cada pedido. Repassa só conversa, embeddings e listagem; nunca liga um Runtime e só carrega modelo se o usuário permitir. Vem desligado.
_Avoid_: proxy, túnel

**Pedido pelo Gateway** (_usage record_):
Um pedido de um agente a um modelo local pelo Gateway: agente, modelo, API, tokens de entrada e saída, tempo até o primeiro token, tokens/s, duração e resultado. Nunca o texto. Fica em `usage.json`, fora do Histórico.
_Avoid_: log de conversa

**Tokens gastos** (_token usage_):
A soma dos tokens de entrada e saída dos Pedidos pelo Gateway, por dia, agente e modelo. Só os modelos locais: tokens de APIs na nuvem não passam pelo Reator.
_Avoid_: custo, consumo de API

**Consulta via MCP** (_queried_):
O Evento de atividade de um agente que leu o Reator pelo MCP: o nome do agente, as ferramentas usadas e quantas chamadas, nunca os parâmetros. Chamadas seguidas do mesmo agente (até 10 min entre elas) viram um evento só. Não aparece no menu Atividade: não muda nada.
_Avoid_: acesso, log de chamadas

## O app

**Atualização** (_update_):
Trocar o app desktop por uma versão nova publicada no GitHub Releases, sempre com o usuário: ele escolhe na primeira abertura se o Reator verifica **automaticamente** (ao abrir e a cada 6 h) ou **só quando pedir**, e cada etapa é um clique (**Baixar**, **Reiniciar e atualizar**). Espera Ações e Testes de modelo em andamento, nunca desliga um Runtime e mantém a pasta de dados. A versão portátil só salva a nova em Downloads.
_Avoid_: auto-update, atualização automática (nada é instalado sozinho)
