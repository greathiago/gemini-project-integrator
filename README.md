# Gemini Project Integrator

Uma extensão VS Code que integra o Google Gemini (Generative AI) diretamente ao workspace para: analisar arquivos, montar um contexto inicial do projeto, abrir um chat interativo e (quando solicitado) propor e aplicar alterações no sistema de arquivos do projeto.

> Idioma: Português (BR)

**Estado:** Ponto de partida funcional — código fonte em `src/` (TypeScript). Requer compilação com `tsc` antes de usar a versão publicada.

**Principais funcionalidades**

- "Gemini: Iniciar Chat": abre um painel de chat (webview) que usa Gemini para responder perguntas e interagir com o contexto do workspace.
- "Gemini: Analisar Arquivo Atual": envia o arquivo aberto ao modelo Gemini e abre um documento com a análise (melhorias, bugs, refatorações sugeridas).
- Coleta um contexto inicial do workspace (vários arquivos) para dar contexto às respostas da IA.
- A IA pode, quando instruída, devolver um JSON com ações (criar/alterar pastas e arquivos). A extensão apresenta essas ações ao usuário e pede confirmação antes de aplicá-las.
- Segurança: usa o `SecretStorage` do VS Code para guardar a API key; solicita confirmação antes de alterar o sistema de arquivos.

## Requisitos

- Node.js (16+ recomendado) e npm
- VS Code (compatível com `engines.vscode` especificado em `package.json`) — esta extensão declara compatibilidade com `^1.80.0`.
- Chave da API do Google Generative AI (Gemini)

## Instalação (para desenvolvimento)

1. Clone o repositório:

```powershell
git clone <repo-url>
cd gemini-project-integrator
```

2. Instale dependências:

```powershell
npm install
```

3. Compile o TypeScript:

```powershell
npm run compile
```

4. Abra o projeto no VS Code e pressione F5 para executar a extensão em um ambiente de extensão (Window de Extensão). Isso abrirá uma janela de desenvolvimento do VS Code com a extensão carregada.

Configurar a API Key

- Na primeira ativação a extensão tentará recuperar uma chave armazenada no SecretStorage do VS Code. Se não encontrar, ela abrirá um prompt pedindo para colar a chave.
- Você também pode definir a chave executando o comando (se disponível): "Configurar Chave API" (a implementação registra um comando `gemini-project-integrator.setApiKey`).
- Observação: o código também tenta carregar um arquivo `.env` (usar apenas para desenvolvimento). Se desejar, coloque um `.env` na raiz com `GOOGLE_API_KEY=...`. A fonte principal usada pela extensão é o SecretStorage/Prompt.

## Uso

- Iniciar o chat:

  - Execute o comando "Gemini: Iniciar Chat" (Command Palette) — abre o painel de chat.
  - O painel tentará carregar o contexto do workspace (pode demorar dependendo do tamanho do projeto) e, em seguida, estará pronto para receber mensagens.
  - O painel permite recarregar o contexto e limpar a conversa.

- Analisar o arquivo atual:

  - Abra o arquivo que deseja analisar e execute "Gemini: Analisar Arquivo Atual".
  - A análise será exibida em um novo documento Markdown ao lado do editor.

- Aplicação de alterações propostas pela IA:
  - Quando a IA precisar criar/modificar arquivos, ela deve responder COM UM JSON (especificado nas instruções do sistema) contendo uma lista `actions` (cada ação com `type`, `path` e `content` quando aplicável).
  - A extensão detecta esse JSON, mostra as ações propostas ao usuário (mensagem modal) e só aplicará se você confirmar.

## Configurações e customizações

- Modelos e parâmetros de geração estão em `src/extension.ts` (variáveis `MODEL_NAME`, `generationConfig`, `safetySettings`). Você pode ajustar temperatura, topK/topP e o modelo utilizado.
- O tamanho do contexto inicial e padrões de arquivos incluídos podem ser ajustados em `buildWorkspaceContext()`.

## Segurança e limitações

- A extensão salva a chave da API com segurança no SecretStorage do VS Code. Não armazene a chave em repositórios públicos.
- Antes de qualquer modificação no disco, a extensão pede confirmação explícita do usuário.
- A análise e as ações dependem da qualidade/limites do modelo Gemini que por enquanto tá fixo.

## Solução de problemas

- Erro ao inicializar Gemini/API key inválida: verifique se a chave está correta, se tem permissão para usar o endpoint Generative AI e se a máquina tem conectividade de rede.
- Se o painel do chat travar ao carregar contexto: aguarde o processo terminar (há barra de progresso) ou recarregue o contexto pelo botão disponível no menu do webview.
- Se comandos não aparecerem no Command Palette: verifique se `package.json` tem `contributes.commands` correto e se você compilou a extensão (`npm run compile`) antes de rodar em modo de desenvolvimento.

## Contribuição

- Sugestões e PRs são bem-vindas. Antes de enviar PRs, rode `npm install` e `npm run compile` e verifique o funcionamento em modo de desenvolvimento (F5 no VS Code).

## Notas do Desenvolvedor

- A extensão tem como objetivo facilitar operações assistidas por IA, mas as decisões finais sobre alterações no código devem ser sempre revisadas por um humano.
- **A extensão foi criada ANTES da Google fazer a extensão original dela**. E apesar de eu ter conseguido utilizar ela, eu não consegui publicar. E depois que a Google publicou a dela eu descontinuei o projeto. Mas a lição foi boa.
