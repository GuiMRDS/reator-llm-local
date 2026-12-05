# Documentação

- [ARCHITECTURE.md](ARCHITECTURE.md) — forma do sistema, módulos e suas interfaces, API do daemon, testes e CI, fatias verticais.
- [../GLOSSARY.md](../GLOSSARY.md) — vocabulário do domínio (Runtime, Provider, Ação, Agente local, Histórico…).
- [../design/reator/design-system.html](../design/reator/design-system.html) — design system Reator (abra no navegador).

## Decisões (ADRs)

| #                                                             | Decisão                                                                                                                                               | Situação                                        |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| [0001](adr/0001-electron-as-thin-desktop-shell.md)            | O desktop é uma casca fina do Electron sobre a mesma UI web.                                                                                          | Em vigor                                        |
| [0002](adr/0002-standalone-daemon-on-fixed-localhost-port.md) | Um daemon independente em `127.0.0.1:4317` é o único que fala com os runtimes; o desktop adota ou inicia.                                             | Em vigor                                        |
| [0003](adr/0003-runtime-on-off-semantics.md)                  | "Ligado" = a API responde. Como cada runtime liga/desliga (Ollama por `serve`/kill; LM Studio por `lms`), e observar nunca usa `lms`.                 | Em vigor                                        |
| [0004](adr/0004-activity-history-kept-by-the-daemon.md)       | O histórico é calculado e guardado pelo daemon, em disco, com `lastId` para os ids nunca voltarem.                                                    | Em vigor                                        |
| [0005](adr/0005-windows-metrics-from-one-cim-loop.md)         | Métricas do Windows vêm de um único laço PowerShell/CIM de longa duração.                                                                             | Em vigor                                        |
| [0006](adr/0006-runtimes-start-outside-the-daemon-tree.md)    | Runtimes são iniciados por um lançador com console oculto (sem janelas de terminal), fora da árvore do daemon.                                        | Em vigor                                        |
| [0007](adr/0007-desktop-packaging-and-tray.md)                | Desktop na bandeja (feito) e o plano do instalador: electron-builder, NSIS + portátil, por usuário, updates.                                          | Bandeja feita; instalador adiado                |
| [0008](adr/0008-any-machine-server-optional.md)               | IA local em qualquer máquina (Windows, Linux, macOS); servidor é opção, rede opcional e desligada por padrão.                                         | Decidido; adiado para o final, com o instalador |
| [0009](adr/0009-daemon-in-a-utility-process.md)               | O desktop inicia o daemon num _utility process_ do Electron, sem `ELECTRON_RUN_AS_NODE`; o instalador desliga o Fuse `RunAsNode`.                     | Em vigor; Fuses no instalador                   |
| [0010](adr/0010-model-test-one-question.md)                   | Teste de modelo: uma pergunta e uma resposta com métricas, não um chat; usa a trava do Runtime, nunca carrega modelo, Histórico sem o texto.          | Em vigor                                        |
| [0011](adr/0011-read-only-mcp-endpoint.md)                    | MCP só de leitura no próprio daemon (`/mcp`, Streamable HTTP), desligado por padrão; chamadas no Histórico agrupadas por cliente.                     | Em vigor                                        |
| [0012](adr/0012-mcp-permission-levels-and-control.md)         | MCP em três níveis escolhidos pelo usuário (desligado, só leitura, controle); o controle passa pelo Supervisor e toda Ação de agente aparece na tela. | Em vigor                                        |

Novas decisões difíceis de reverter ganham um ADR novo, numerado em sequência; um ADR substituído continua no histórico e aponta para o que o substitui.
