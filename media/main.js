// media/main.js

document.addEventListener("DOMContentLoaded", () => {
  const vscode = acquireVsCodeApi();

  // Elementos da UI principal
  const messagesDiv = document.getElementById("messages");
  const userInput = document.getElementById("user-input");
  const sendButton = document.getElementById("send-button");
  const loadingIndicator = document.getElementById("loading-indicator");
  const loadingText = document.getElementById("loading-text");

  // Elementos do menu "Mais Opções"
  const moreOptionsButton = document.getElementById("more-options-button");
  const optionsDropdown = document.getElementById("options-dropdown");
  const reloadContextButton = document.getElementById("reload-context-button");
  const clearButton = document.getElementById("clear-button"); // Botão de limpar agora está no dropdown

  // Validação dos elementos essenciais
  if (
    !messagesDiv ||
    !userInput ||
    !sendButton ||
    !moreOptionsButton ||
    !optionsDropdown ||
    !reloadContextButton ||
    !clearButton
  ) {
    console.error(
      "[Webview Error] Falha ao encontrar um ou mais elementos da UI! Verifique IDs."
    );
    vscode.postMessage({
      command: "logError",
      text: "Falha ao inicializar UI do Webview (elementos de opções não encontrados)",
    });
    return;
  }

  // --- Funções de Manipulação da UI (addMessage, renderSimpleMarkdown, scrollToBottom - MANTENHA IGUAIS) ---
  function addMessage(sender, text) {
    const messageDiv = document.createElement("div");
    messageDiv.classList.add("message");
    if (sender === "user") {
      messageDiv.classList.add("user-message");
      messageDiv.textContent = text;
    } else {
      messageDiv.classList.add("ia-message");
      if (text.startsWith("Erro:")) {
        // Simples detecção de erro para estilização
        messageDiv.classList.add("error");
      }
      renderSimpleMarkdown(messageDiv, text);
    }
    messagesDiv.appendChild(messageDiv);
    scrollToBottom();
  }

  function renderSimpleMarkdown(element, text) {
    element.innerHTML = "";
    const codeBlockRegex = /```(\w+)?\n([\s\S]*?)\n```/g;
    let lastIndex = 0;
    let match;
    while ((match = codeBlockRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        addTextParagraph(element, text.substring(lastIndex, match.index));
      }
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.textContent = match[2].trim();
      pre.appendChild(code);
      element.appendChild(pre);
      lastIndex = codeBlockRegex.lastIndex;
    }
    if (lastIndex < text.length) {
      addTextParagraph(element, text.substring(lastIndex));
    }
  }

  function addTextParagraph(parentElement, text) {
    const lines = text.split("\n");
    lines.forEach((line, index) => {
      if (line.trim()) {
        const inlineCodeRegex = /`([^`]+)`/g;
        let lastInlineIndex = 0;
        let inlineMatch;
        const lineFragment = document.createDocumentFragment();
        while ((inlineMatch = inlineCodeRegex.exec(line)) !== null) {
          if (inlineMatch.index > lastInlineIndex) {
            lineFragment.appendChild(
              document.createTextNode(
                line.substring(lastInlineIndex, inlineMatch.index)
              )
            );
          }
          const codeElement = document.createElement("code");
          codeElement.textContent = inlineMatch[1];
          lineFragment.appendChild(codeElement);
          lastInlineIndex = inlineCodeRegex.lastIndex;
        }
        if (lastInlineIndex < line.length) {
          lineFragment.appendChild(
            document.createTextNode(line.substring(lastInlineIndex))
          );
        }
        parentElement.appendChild(lineFragment);
      }
      if (index < lines.length - 1) {
        parentElement.appendChild(document.createElement("br"));
      }
    });
  }
  function scrollToBottom() {
    messagesDiv.scrollTop = messagesDiv.scrollHeight;
  }

  // --- Funções de Comunicação com a Extensão ---
  function sendMessage() {
    const text = userInput.value.trim();
    if (text) {
      addMessage("user", text);
      userInput.value = "";
      setControlsDisabled(true); // Desabilita controles
      vscode.postMessage({ command: "sendMessage", text: text });
    }
  }

  function requestClearConversation() {
    setControlsDisabled(true); // Desabilita controles
    optionsDropdown.style.display = "none"; // Esconde dropdown
    vscode.postMessage({ command: "clearConversation" });
  }

  function requestReloadWorkspaceContext() {
    setControlsDisabled(true); // Desabilita controles
    optionsDropdown.style.display = "none"; // Esconde dropdown
    vscode.postMessage({ command: "reloadWorkspaceContext" });
  }

  // --- Lógica do Menu "Mais Opções" ---
  moreOptionsButton.addEventListener("click", (event) => {
    event.stopPropagation(); // Impede que o clique no botão feche o menu imediatamente
    optionsDropdown.style.display =
      optionsDropdown.style.display === "block" ? "none" : "block";
  });

  // Fecha o dropdown se clicar fora dele
  window.addEventListener("click", (event) => {
    if (
      !moreOptionsButton.contains(event.target) &&
      !optionsDropdown.contains(event.target)
    ) {
      optionsDropdown.style.display = "none";
    }
  });

  // --- Funções Auxiliares para UI ---
  function setControlsDisabled(disabled) {
    sendButton.disabled = disabled;
    clearButton.disabled = disabled;
    reloadContextButton.disabled = disabled;
    moreOptionsButton.disabled = disabled;
    userInput.disabled = disabled;
    if (disabled) {
      document.body.classList.add("is-loading");
    } else {
      document.body.classList.remove("is-loading");
    }
  }

  function showLoading(show, text = "Processando...") {
    if (loadingIndicator) {
      if (loadingText && text) {
        loadingText.textContent = text;
      }
      loadingIndicator.style.display = show ? "flex" : "none";
    }
  }

  // --- Configuração dos Event Listeners para botões ---
  sendButton.addEventListener("click", sendMessage);
  clearButton.addEventListener("click", requestClearConversation); // Botão está no dropdown agora
  reloadContextButton.addEventListener("click", requestReloadWorkspaceContext); // Botão está no dropdown agora

  userInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });

  // --- Receber mensagens da extensão ---
  window.addEventListener("message", (event) => {
    const message = event.data;
    console.log(
      "Webview received message: ",
      message.command,
      message.text ||
        (message.history ? `History items: ${message.history.length}` : "")
    );

    switch (message.command) {
      case "addMessage":
        showLoading(false);
        addMessage(message.sender, message.text);
        break;
      case "showError":
        showLoading(false);
        addMessage("IA", `${message.text}`); // Texto já formatado com "Erro:" pela extensão
        break;
      case "clearMessages":
        messagesDiv.innerHTML = "";
        if (loadingIndicator) messagesDiv.appendChild(loadingIndicator); // Readiciona oculto
        showLoading(false); // Garante que o loading principal suma
        break;
      case "reenableButtons":
        setControlsDisabled(false);
        userInput.focus();
        showLoading(false);
        break;
      case "disableButtons":
        setControlsDisabled(true);
        break;
      case "showLoadingWithMessage": // Usado por reloadWorkspaceContext
        showLoading(true, message.text);
        break;
      case "hideLoading": // Usado por reloadWorkspaceContext
        showLoading(false);
        break;
      case "restoreHistory":
        console.log("Restoring history from extension:", message.history);
        showLoading(false);
        messagesDiv.innerHTML = "";
        if (loadingIndicator) messagesDiv.appendChild(loadingIndicator);
        if (message.history && message.history.length > 0) {
          message.history.forEach((msg) => addMessage(msg.sender, msg.text));
        } else {
          addMessage("IA", "Olá! Como posso te ajudar?");
        }
        scrollToBottom();
        break;
    }
  });

  // --- Ações Iniciais ---
  userInput.focus();
  console.log("Webview initialized. Sending 'webviewReady' message.");
  vscode.postMessage({ command: "webviewReady" });
});
