import * as vscode from 'vscode';
import * as path from 'path';
// REMOVER: import * as dotenv from 'dotenv'; // Não usamos mais .env
import { GoogleGenerativeAI, HarmCategory, HarmBlockThreshold } from "@google/generative-ai";
import { promises as fs } from 'fs'; // Mantido para getContext, mas podemos mudar para workspace.fs

// REMOVER: dotenv.config({ path: path.resolve(__dirname, '../.env') }); // Não usamos mais .env
// REMOVER: const API_KEY = process.env.GOOGLE_API_KEY; // Chave será lida do SecretStorage

let genAI: GoogleGenerativeAI | undefined;
let chatPanel: vscode.WebviewPanel | undefined;
let conversationHistory: { user: string, ai: string }[] = []; // Histórico da conversa

// Configurações globais da API (mantidas)
const generationConfig = {
    temperature: 0.7,
    topK: 1,
    topP: 1,
};

const safetySettings = [
    { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
    { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
    { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
    { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
];

// --- Função Principal de Ativação ---
export async function activate(context: vscode.ExtensionContext) { // Tornada async para await context.secrets
    console.log('Extensão "gemini-project-integrator" está ativa!');

    // --- Carregamento Seguro da API Key ---
    const storedApiKey = await context.secrets.get('googleApiKey');
    if (storedApiKey) {
        try {
            console.log("Chave API encontrada no SecretStorage. Inicializando Gemini...");
            genAI = new GoogleGenerativeAI(storedApiKey);
        } catch (error: any) {
            vscode.window.showErrorMessage(`Erro ao inicializar Gemini com chave armazenada: ${error.message}`);
            console.error("Erro ao inicializar Gemini:", error);
            genAI = undefined; // Garante que não está inicializado se der erro
        }
    } else {
        console.log("Nenhuma chave API encontrada no SecretStorage.");
        vscode.window.showWarningMessage('Chave da API Gemini não configurada. Execute o comando "Gemini: Configurar Chave API".');
    }

    // --- Comando para Configurar a Chave API ---
    context.subscriptions.push(vscode.commands.registerCommand('gemini-project-integrator.setApiKey', async () => {
        const apiKeyInput = await vscode.window.showInputBox({
            prompt: "Digite sua Google AI API Key (Gemini)",
            password: true, // Esconde a chave digitada
            ignoreFocusOut: true, // Mantém a caixa aberta se clicar fora
            placeHolder: "Cole sua chave aqui (ex: AIza...)"
        });
        if (apiKeyInput) {
            try {
                // Tenta inicializar a IA com a nova chave para validar antes de salvar
                const tempGenAI = new GoogleGenerativeAI(apiKeyInput);
                // Simples teste para ver se a chave é minimamente válida (pode falhar depois na chamada real)
                await tempGenAI.getGenerativeModel({ model: "gemini-2.5-flash" }).generateContent("Teste");

                await context.secrets.store('googleApiKey', apiKeyInput);
                vscode.window.showInformationMessage('Chave da API Gemini válida e armazenada com segurança!');
                genAI = tempGenAI; // Atualiza a instância global da IA
            } catch (error: any) {
                vscode.window.showErrorMessage(`Chave API inválida ou erro ao testar: ${error.message}. Chave NÃO foi salva.`);
                console.error("Erro ao validar/salvar chave API:", error);
                genAI = undefined; // Desativa a IA se a chave for inválida
                // Limpa chave inválida se ela já existia no storage (opcional)
                // await context.secrets.delete('googleApiKey');
            }
        } else {
            vscode.window.showWarningMessage('Configuração da chave API cancelada.');
        }
    }));


    // --- Comando para Analisar Arquivo Atual (mantido) ---
    let disposableAnalyze = vscode.commands.registerCommand('gemini-project-integrator.analyzeCurrentFile', async () => {
        if (!genAI) {
            vscode.window.showErrorMessage('Gemini não inicializado. Configure a Chave API primeiro.');
            return;
        }
        await analyzeCurrentFile(genAI); // Passa a instância inicializada
    });
    context.subscriptions.push(disposableAnalyze);

    // --- Comando para Iniciar o Chat (mantido) ---
    let disposableStartChat = vscode.commands.registerCommand('gemini-project-integrator.startChat', () => {
        // A verificação do genAI será feita dentro de handleUserMessage agora
        startChat(context);
    });
    context.subscriptions.push(disposableStartChat);
}

// --- Função analyzeCurrentFile (sem mudanças lógicas significativas) ---
async function analyzeCurrentFile(genAIInstance: GoogleGenerativeAI | undefined) {
    const editor = vscode.window.activeTextEditor;
    // ... (resto da função como estava, mas use genAIInstance em vez de genAI global diretamente)
    if (!editor || !genAIInstance) { /* ... verificações ... */ return; }
    // ...
    try {
        await vscode.window.withProgress({ /* ... */ }, async () => {
            const model = genAIInstance.getGenerativeModel({ model: "gemini-1.5-flash-latest" }); // Modelo de fallback ou configurável
            // ... prompt, chamada API, exibir resultado ...
            const prompt = `Analise o seguinte código do arquivo "${path.basename(editor.document.fileName)}". Identifique possíveis melhorias, bugs ou sugestões de refatoração:\n\n\`\`\`${editor.document.languageId}\n${editor.document.getText()}\n\`\`\`\n\nForneça sua análise de forma clara e concisa.`;

            const result = await model.generateContent({
                contents: [{ role: "user", parts: [{ text: prompt }] }],
                generationConfig,
                safetySettings,
            });
            const analysis = result.response.text();
            const analysisDoc = await vscode.workspace.openTextDocument({
                content: `Análise do Gemini para: ${path.basename(editor.document.fileName)}\n\n${analysis}`,
                language: 'markdown'
            });
            await vscode.window.showTextDocument(analysisDoc, vscode.ViewColumn.Beside);
        });
    } catch (error: any) {
        console.error("Erro ao chamar a API Gemini (analyzeCurrentFile):", error);
        vscode.window.showErrorMessage(`Erro ao analisar com Gemini: ${error.message || error}`);
    }
}


// --- Função startChat (sem mudanças lógicas significativas) ---
function startChat(context: vscode.ExtensionContext) {
    const columnToShowIn = vscode.window.activeTextEditor ? vscode.ViewColumn.Beside : vscode.ViewColumn.One;
    const extensionUri = context.extensionUri;

    if (chatPanel) {
        chatPanel.reveal(columnToShowIn);
        return;
    }

    chatPanel = vscode.window.createWebviewPanel(/* ... como antes ... */
        'geminiChat', 'Gemini Chat', columnToShowIn,
        {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')]
        }
    );

    chatPanel.webview.html = getWebviewContent(chatPanel.webview, extensionUri);

    chatPanel.webview.onDidReceiveMessage(
        message => {
            // --- Verificação da IA movida para cá ---
            if (!genAI) {
                vscode.window.showErrorMessage('Gemini não inicializado. Configure a Chave API primeiro.');
                chatPanel?.webview.postMessage({ command: 'showError', text: 'Gemini não inicializado. Configure a Chave API.' });
                chatPanel?.webview.postMessage({ command: 'reenableButtons' }); // Reabilita botões
                return;
            }

            switch (message.command) {
                case 'sendMessage':
                    handleUserMessage(message.text); // genAI já foi verificado
                    return;
                case 'clearConversation':
                    conversationHistory = [];
                    chatPanel?.webview.postMessage({ command: 'clearMessages' });
                    chatPanel?.webview.postMessage({ command: 'reenableButtons' }); // Reabilita após limpar
                    return;
            }
        },
        undefined,
        context.subscriptions
    );

    chatPanel.onDidDispose(() => {
        chatPanel = undefined;
        conversationHistory = []; // Limpa histórico quando o painel fecha
    }, null, context.subscriptions);
}


// --- Função handleUserMessage (verificação de genAI no início) ---
async function handleUserMessage(userMessage: string) {
    // A verificação principal de genAI agora está em onDidReceiveMessage
    if (!chatPanel) return; // Apenas verifica se o painel existe

    let fileReadContext = "";
    let originalUserMessage = userMessage;

    if (userMessage.trim().startsWith('/read ')) {
        // ... (lógica /read como estava) ...
        const filePathRequested = userMessage.trim().substring(6).trim();
        originalUserMessage = `(Comando para ler o arquivo: ${filePathRequested})`;
        const readFileResult = await securelyReadFile(filePathRequested); // Usa a função segura

        if (readFileResult.success && readFileResult.content) {
            fileReadContext = `\n\n--- Conteúdo Lido (${filePathRequested}) ---\n\`\`\`\n${readFileResult.content}\n\`\`\``;
            chatPanel.webview.postMessage({ command: 'addMessage', sender: 'IA', text: `✅ Arquivo "${filePathRequested}" lido e adicionado ao contexto.` });
        } else {
            chatPanel.webview.postMessage({ command: 'showError', text: `Falha ao ler "${filePathRequested}": ${readFileResult.error}` });
            chatPanel.webview.postMessage({ command: 'reenableButtons' }); // Reabilita botões
            return; // Para se a leitura falhar
        }
    }

    // Adiciona ao histórico antes da chamada
    conversationHistory.push({ user: originalUserMessage, ai: '' });

    try {
        // Confirma que genAI existe antes de usar (dupla verificação não custa)
        if (!genAI) throw new Error("Instância Gemini não está disponível.");

        const autoContext = await getContext();
        const historyForPrompt = buildLimitedHistory(); // Usa a função que limita tokens
        const prompt = `${historyForPrompt}\nUsuário: ${originalUserMessage}${autoContext}${fileReadContext}\nIA:`;

        const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash-latest" });

        const result = await model.generateContent({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig,
            safetySettings,
        });
        const aiResponseText = result.response.text();

        // Atualiza histórico e envia resposta
        if (conversationHistory.length > 0) {
            conversationHistory[conversationHistory.length - 1].ai = aiResponseText;
        }
        chatPanel.webview.postMessage({ command: 'addMessage', sender: 'IA', text: aiResponseText });

    } catch (error: any) {
        console.error("Erro ao chamar a API Gemini (handleUserMessage):", error);
        vscode.window.showErrorMessage(`Erro no chat Gemini: ${error.message || error}`);
        chatPanel.webview.postMessage({ command: 'showError', text: `Erro ao contatar a IA: ${error.message || 'Erro desconhecido'}` });
        // Remove entrada do usuário do histórico se falhar
        if (conversationHistory.length > 0 && conversationHistory[conversationHistory.length - 1].user === originalUserMessage) {
            conversationHistory.pop();
        }
    } finally {
        // Reabilita botões no webview
        if (chatPanel && chatPanel.webview) {
            chatPanel.webview.postMessage({ command: 'reenableButtons' });
        }
    }
}

// --- Função getContext (Alterada para usar workspace.fs) ---
async function getContext(): Promise<string> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return "\n\n--- Contexto: Nenhum arquivo aberto ou selecionado ---";

    const document = editor.document;
    const selection = editor.selection;
    const selectedText = document.getText(selection);
    const fileName = path.basename(document.fileName);
    const fileUri = document.uri; // Usa o Uri do documento diretamente

    if (!selection.isEmpty) {
        return `\n\n--- Contexto (Seleção em ${fileName}) ---\n\`\`\`${document.languageId}\n${selectedText}\n\`\`\``;
    } else {
        try {
            // Usa workspace.fs.readFile que trabalha com URIs
            const fileContentUint8 = await vscode.workspace.fs.readFile(fileUri);
            const fileContent = Buffer.from(fileContentUint8).toString('utf-8');

            const maxSize = 15000; // Aumentei um pouco o limite para o arquivo ativo
            if (fileContent.length > 0 && fileContent.length < maxSize) {
                return `\n\n--- Contexto (Arquivo Ativo: ${fileName}) ---\n\`\`\`${document.languageId}\n${fileContent}\n\`\`\``;
            } else if (fileContent.length >= maxSize) {
                return `\n\n--- Contexto (Arquivo Ativo: ${fileName} - muito grande, truncado) ---\n\`\`\`${document.languageId}\n${fileContent.substring(0, maxSize)}\n[...]\n\`\`\``;
            } else {
                return `\n\n--- Contexto (Arquivo Ativo: ${fileName} - vazio) ---`;
            }
        } catch (error: any) {
            console.error(`Erro lendo arquivo ativo ${fileName} via workspace.fs:`, error);
            if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
                return `\n\n--- Contexto (Erro: Arquivo ativo ${fileName} não encontrado no sistema de arquivos?) ---`;
            }
            return `\n\n--- Contexto (Erro lendo arquivo ativo: ${fileName}) ---`;
        }
    }
}

// --- Função getWebviewContent (sem mudanças) ---
function getWebviewContent(webview: vscode.Webview, extensionUri: vscode.Uri): string {
    const stylesUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'styles.css'));
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'main.js'));
    const nonce = getNonce();

    return `<!DOCTYPE html>
    <html lang="pt-br">
    <head>
        <meta charset="UTF-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <link href="${stylesUri}" rel="stylesheet">
        <title>Gemini Chat</title>
    </head>
    <body>
        <div id="messages">
             <div class="message ia-message">Olá! Como posso te ajudar hoje? (Configure sua Chave API Gemini se ainda não o fez)</div>
        </div>
        <div id="input-area">
            <textarea id="user-input" rows="3" placeholder="Digite sua mensagem ou /read <caminho>..."></textarea>
            <button id="send-button">Enviar</button>
            <button id="clear-button">Limpar</button>
        </div>
        <script nonce="${nonce}" src="${scriptUri}"></script>
    </body>
    </html>`;
}

// --- Função getNonce (sem mudanças) ---
function getNonce() {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}

// --- Função buildLimitedHistory (sem mudanças) ---
function buildLimitedHistory(maxTokens: number = 4000): string {
    let currentTokenCount = 0;
    const limitedHistory: string[] = [];
    for (let i = conversationHistory.length - 1; i >= 0; i--) {
        const entry = conversationHistory[i];
        const entryTokens = (entry.user?.length || 0) + (entry.ai?.length || 0); // Adicionado ? para segurança
        if (currentTokenCount + entryTokens <= maxTokens) {
            limitedHistory.unshift(`Usuário: ${entry.user}\nIA: ${entry.ai}`);
            currentTokenCount += entryTokens;
        } else {
            console.log("Histórico truncado devido ao limite de tokens.");
            break;
        }
    }
    return limitedHistory.join('\n');
}

// --- Função securelyReadFile (sem mudanças lógicas, mas verifica instância de erro) ---
async function securelyReadFile(filePathRequested: string): Promise<{ success: boolean, content?: string, error?: string }> {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders || workspaceFolders.length === 0) {
        return { success: false, error: "Nenhuma pasta de trabalho aberta." };
    }
    const workspaceRootPath = workspaceFolders[0].uri.fsPath;
    const absolutePathAttempt = path.resolve(workspaceRootPath, filePathRequested);

    if (!absolutePathAttempt.startsWith(workspaceRootPath)) {
        return { success: false, error: "Acesso fora da pasta de trabalho não permitido." };
    }

    try {
        const fileUri = vscode.Uri.file(absolutePathAttempt);
        const fileContentUint8 = await vscode.workspace.fs.readFile(fileUri);
        const fileContent = Buffer.from(fileContentUint8).toString('utf-8');
        const maxSize = 50000;
        if (fileContent.length > maxSize) {
            return { success: true, content: fileContent.substring(0, maxSize) + "\n\n[... Arquivo Truncado ...]" };
        }
        return { success: true, content: fileContent };
    } catch (error: any) {
        console.error(`Erro ao ler o arquivo ${absolutePathAttempt}:`, error); // Log detalhado
        if (error instanceof vscode.FileSystemError) { // Verifica tipo específico de erro do VSCode
            if (error.code === 'FileNotFound') {
                return { success: false, error: "Arquivo não encontrado." };
            } else if (error.code === 'EPERM' || error.code === 'EACCES') {
                return { success: false, error: "Permissão negada." };
            } else {
                // Outros erros FileSystemError (ex: FileIsADirectory)
                return { success: false, error: `Erro de sistema de arquivos: ${error.code || error.message}` };
            }
        } else if (error.code === 'ENOENT') { // Erro Node.js se fs fosse usado
            return { success: false, error: "Arquivo não encontrado (ENOENT)." };
        }
        else {
            // Erro genérico
            return { success: false, error: `Erro inesperado ao ler arquivo: ${error.message}` };
        }
    }
}

// --- Função deactivate (sem mudanças) ---
export function deactivate() {
    console.log("Extensão Gemini desativada.");
    if (chatPanel) {
        chatPanel.dispose(); // Garante limpeza do painel
    }
}