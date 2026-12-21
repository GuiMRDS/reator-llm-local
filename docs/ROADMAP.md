# Próximos passos

O que ficou de fora da 1.0 e por quê. A 1.0 fechou sem funções novas: ideias que surgiram no caminho entram aqui em vez de virar código. Uma decisão difícil de reverter ganha um ADR antes de ser implementada.

## Logo depois da 1.0

- **Executável assinado.** A 1.0 sai sem assinatura: o SmartScreen pode avisar, e o Controle Inteligente de Aplicativos, que decide pela reputação de cada arquivo, pode bloquear o app (na máquina de referência ele abriu; o Electron de `npm run desktop` é bloqueado). O caminho escolhido é a [SignPath Foundation](https://signpath.org) (gratuita para código aberto, pedido feito depois da licença Apache-2.0); se não houver resposta em cerca de 4 semanas, um certificado OV. A assinatura precisa cobrir também as DLLs do Electron que vêm sem assinatura (`ffmpeg.dll` e outras). Sai numa 1.x, com um ADR novo. Com ela, a atualização dentro do app (1.1.0, [ADR-0018](adr/0018-update-with-consent.md)) passa a conferir a assinatura (`publisherName`) e deixa de ser bloqueada pelo Controle Inteligente de Aplicativos.

## Depois da 2.0

A 2.0 trouxe o Linux e o macOS ([ADR-0019](adr/0019-platform-seam.md) a [ADR-0022](adr/0022-linux-and-macos-packages.md)). Ficou para depois:

- **Linux em ARM (arm64)**: a 2.0 gera só x64.
- **GPU Intel, e memória compartilhada em APUs AMD no Linux**: hoje sem métricas de GPU Intel, e o Assistente trata a APU como uma placa comum.
- **Notarização no macOS**: tira o aviso da primeira abertura e permite atualizar dentro do app. Exige uma conta paga da Apple.
- **Atualização dentro do app no Linux e no macOS**: hoje só avisa e abre a página do release.
- **Velocidade estimada nos Macs**: vem de tabelas públicas; falta conferir numa máquina real.
- **Acesso pela rede, com token** ([ADR-0008](adr/0008-any-machine-server-optional.md)): desligado por padrão; ligado, exige um token e mostra quem está conectado. Hoje o Daemon só responde em `127.0.0.1` e não tem autenticação ([ADR-0002](adr/0002-standalone-daemon-on-fixed-localhost-port.md)).
- **Iniciar com o sistema** ([ADR-0007](adr/0007-desktop-packaging-and-tray.md)): uma opção no menu da bandeja, desligada por padrão, só no app instalado.
- **Windows em ARM (arm64)** e **Windows 10 testado**: a 1.0 gera só x64 e só foi testada no Windows 11.

## Visão

- **Motor próprio**: um motor de inferência do próprio Reator (o Reator Engine), controlado pelo painel como mais um Runtime, pelas mesmas Ações e com as mesmas garantias: nada liga ou apaga sem o usuário, e fechar o app nunca desliga um Runtime.
