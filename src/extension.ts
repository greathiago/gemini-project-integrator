import * as vscode from 'vscode';
import * as dotenv from 'dotenv';
import * as path from 'path';
import { GoogleGenerativeAI, HarmCategory, HarmBlockThreshold } from "@google/generative-ai";

// --- Constantes e Configuração ---
const envPath = path.resolve(__dirname, '../../.env'); // Ajustado para subir dois níveis (ex: de 'out/src' para a raiz)
dotenv.config({ path: envPath });
console.log(`Tentando carregar .env de: ${envPath}`);

const MAX_INITIAL_CONTEXT_CHARS = 50000;
const MODEL_NAME = "gemini-flash-latest";
const CHAT_HISTORY_KEY = 'geminiChatHistory_v1';

// --- Tipos e Globais ---
type ChatMessage = { type: 'user' | 'ai' | 'system', content: string };
let genAI: GoogleGenerativeAI | undefined;
let chatPanel: vscode.WebviewPanel | undefined = undefined;
let conversationHistory: ChatMessage[] = [];
let initialWorkspaceContext: string | undefined = undefined;
let isBuildingContext = false;
let extensionContextUri: vscode.Uri;
let apiKeyFromStorage: string | undefined;

// --- Configurações da API ---
const generationConfig = { temperature: 0.7, topK: 1, topP: 1 };
const safetySettings = [
    { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
    { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
    { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
    { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
];

// --- Tipos para Ações da IA ---
interface CreateFolderAction { type: "create_folder"; path: string; }
interface CreateFileAction { type: "create_file"; path: string; content: string; }
interface ModifyFileAction { type: "modify_file"; path: string; content: string; }
type FileSystemAction = CreateFolderAction | CreateFileAction | ModifyFileAction;
interface AIActionResponse { actions: FileSystemAction[]; summary?: string; explanation?: string; }


// --- Função getApiKey ---
async function getApiKey(context: vscode.ExtensionContext): Promise<string | undefined> {
    const secretKey = 'googleApiKey';
    let key = await context.secrets.get(secretKey);
    if (!key) {
        key = await vscode.window.showInputBox({
            prompt: "Digite sua Google AI API Key (Gemini)",
            placeHolder: "Cole sua chave aqui",
            ignoreFocusOut: true, password: true,
            validateInput: text => text && text.length > 10 ? null : "API Key parece inválida."
        });
        if (key) {
            await context.secrets.store(secretKey, key);
            vscode.window.showInformationMessage("Chave da API do Google armazenada com segurança.");
        } else {
            vscode.window.showErrorMessage("Chave da API não fornecida. A extensão Gemini não funcionará.");
            return undefined;
        }
    }
    return key;
}

// --- Ativação da Extensão ---
export async function activate(context: vscode.ExtensionContext) {
    console.log('Extensão "gemini-project-integrator" está ativa!');
    extensionContextUri = context.extensionUri;
    apiKeyFromStorage = await getApiKey(context);

    if (!apiKeyFromStorage) return;

    try {
        genAI = new GoogleGenerativeAI(apiKeyFromStorage);
        console.log("Instância GoogleGenerativeAI inicializada.");
    } catch (error: any) {
        console.error("Falha ao inicializar GoogleGenerativeAI:", error);
        vscode.window.showErrorMessage(`Falha ao inicializar a API do Google: ${error.message}.`);
        return;
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('gemini-project-integrator.analyzeCurrentFile', async () => { await analyzeCurrentFile(); }),
        vscode.commands.registerCommand('gemini-project-integrator.startChat', () => { startChat(context); }),
        vscode.commands.registerCommand('gemini-project-integrator.setApiKey', async () => {
            await context.secrets.delete('googleApiKey');
            apiKeyFromStorage = await getApiKey(context);
            if (apiKeyFromStorage) {
                try {
                    genAI = new GoogleGenerativeAI(apiKeyFromStorage);
                    vscode.window.showInformationMessage("Chave da API atualizada.");
                }
                catch (error: any) {
                    console.error("Falha ao reinicializar GoogleGenerativeAI com nova chave:", error);
                    vscode.window.showErrorMessage(`Falha ao usar a nova chave da API: ${error.message}.`);
                    apiKeyFromStorage = undefined;
                    genAI = undefined;
                }
            } else {
                apiKeyFromStorage = undefined;
                genAI = undefined;
            }
        })
    );
}

// --- Função buildWorkspaceContext ---
async function buildWorkspaceContext(tokenLimit: number = MAX_INITIAL_CONTEXT_CHARS): Promise<string> {
    if (isBuildingContext) {
        console.log("Construção de contexto já em andamento.");
        return initialWorkspaceContext || "";
    }
    isBuildingContext = true;
    console.log("Iniciando construção do contexto inicial do workspace...");

    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders || workspaceFolders.length === 0) {
        isBuildingContext = false;
        console.log("Nenhuma pasta de trabalho aberta para contexto.");
        return "--- Contexto: Nenhuma pasta de trabalho aberta ---";
    }
    console.log(`Folders: ${workspaceFolders}`);
    const workspaceRoot = workspaceFolders[0].uri;

    let collectedContent = "";
    let charCount = 0;
    let filesScanned = 0;
    let filesIncluded = 0;

    try {
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: "Gemini: Analisando workspace...",
            cancellable: true
        }, async (progress, token) => {

            const includePattern = '**/*.{js,ts,py,java,cs,go,rb,php,html,css,json,md,yaml,yml,sh,jsx,tsx}';
            const excludePattern = '**/{node_modules,bower_components,vendor,dist,out,build,target,env,venv,.git,.svn,.hg,*.log,*.lock,*.tmp,*.swp,package-lock.json}/**';

            progress.report({ increment: 0, message: "Buscando arquivos..." });
            console.log("Buscando arquivos com padrões:", includePattern, excludePattern);

            const allFiles = await vscode.workspace.findFiles(includePattern, excludePattern, undefined, token);
            filesScanned = allFiles.length;
            console.log(`Encontrados ${filesScanned} arquivos.`);
            progress.report({ increment: 10, message: `Encontrados ${filesScanned} arquivos. Lendo conteúdo...` });

            collectedContent += `--- Contexto Inicial do Workspace (${workspaceFolders[0].name}) ---\n\n`;
            charCount += collectedContent.length;

            for (let i = 0; i < allFiles.length; i++) {
                if (token.isCancellationRequested) {
                    collectedContent += "\n--- Leitura cancelada pelo usuário ---";
                    console.log("Construção de contexto cancelada.");
                    break;
                }

                const fileUri = allFiles[i];
                const relativePath = path.relative(workspaceRoot.fsPath, fileUri.fsPath).replace(/\\/g, '/');
                const currentProgress = 10 + (i / (filesScanned || 1)) * 80;
                const prevProgress = (i > 0) ? (10 + ((i - 1) / (filesScanned || 1)) * 80) : 10;
                const increment = currentProgress - prevProgress;

                progress.report({ increment: increment > 0 ? increment : 0, message: `Lendo: ${relativePath}` });

                try {
                    if (charCount >= tokenLimit) {
                        collectedContent += `\n--- Limite de contexto (${tokenLimit} caracteres) atingido. Mais arquivos existem no workspace. ---`;
                        console.log("Limite de contexto inicial atingido.");
                        break;
                    }

                    try {
                        await vscode.workspace.fs.stat(fileUri);
                    } catch (statError: any) {
                        if (statError.code === 'FileNotFound') {
                            console.warn(`Arquivo ${relativePath} desapareceu antes da leitura, pulando.`);
                        } else {
                            console.warn(`Erro ao verificar stat de ${relativePath}: ${statError.message}, pulando.`);
                        }
                        continue;
                    }

                    const fileContentBytes = await vscode.workspace.fs.readFile(fileUri);
                    const fileContent = Buffer.from(fileContentBytes).toString('utf-8');
                    const fileChars = fileContent.length;

                    const wrapperLength = `--- Arquivo: ${relativePath} ---\n\`\`\`\n\n\`\`\`\n--- Fim Arquivo: ${relativePath} ---\n\n`.length;

                    if (charCount + fileChars + wrapperLength < tokenLimit) {
                        collectedContent += `--- Arquivo: ${relativePath} ---\n\`\`\`\n${fileContent}\n\`\`\`\n--- Fim Arquivo: ${relativePath} ---\n\n`;
                        charCount += fileChars + wrapperLength;
                        filesIncluded++;
                    } else {
                        console.log(`Arquivo ${relativePath} ignorado (tamanho ${fileChars} excederia limite ${tokenLimit} com ${charCount} já coletados).`);
                    }
                } catch (readError: any) {
                    if (readError instanceof vscode.FileSystemError) {
                        if (readError.code === 'FileNotFound') {
                            console.warn(`Erro ao ler ${relativePath}: Arquivo não encontrado (apesar do stat ter funcionado?).`);
                        } else {
                            console.warn(`Erro de sistema de arquivos ao ler ${relativePath}: ${readError.code} - ${readError.message}`);
                        }
                    } else {
                        console.warn(`Erro genérico ao ler ${relativePath}: ${readError.message}`);
                    }
                }
            } // Fim do loop for

            console.log(`Leitura de arquivos concluída. ${filesIncluded}/${filesScanned} incluídos.`);
            progress.report({ increment: 100, message: `Contexto inicial construído (${filesIncluded}/${filesScanned} arquivos).` });
            await new Promise(resolve => setTimeout(resolve, 1500));
        });

    } catch (error: any) {
        vscode.window.showErrorMessage(`Erro ao construir contexto inicial: ${error.message}`);
        console.error("Erro em buildWorkspaceContext:", error);
        collectedContent += "\n--- Erro ao construir contexto inicial ---";
    } finally {
        isBuildingContext = false;
        console.log("Construção de contexto finalizada.");
    }
    return collectedContent;
}


// --- Função: Analisar Arquivo Atual ---
async function analyzeCurrentFile() {
    if (!genAI) return vscode.window.showErrorMessage('Instância da IA não inicializada. Verifique a API Key.');
    const editor = vscode.window.activeTextEditor;
    if (!editor) return vscode.window.showWarningMessage('Nenhum editor ativo.');

    const document = editor.document;
    const fileContent = document.getText();
    const fileName = path.basename(document.fileName);

    if (!fileContent) return vscode.window.showWarningMessage('O arquivo atual está vazio.');

    try {
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `Analisando ${fileName} com Gemini...`,
            cancellable: false
        }, async () => {
            const model = genAI!.getGenerativeModel({ model: MODEL_NAME });
            const prompt = `Analise o seguinte código do arquivo "${fileName}". Identifique possíveis melhorias, bugs ou sugestões de refatoração:\n\n\`\`\`${document.languageId}\n${fileContent}\n\`\`\`\n\nForneça sua análise de forma clara e concisa.`;

            const result = await model.generateContent({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig, safetySettings });
            const analysis = result.response.text();

            const analysisDoc = await vscode.workspace.openTextDocument({ content: `Análise do Gemini para: ${fileName}\n\n${analysis}`, language: 'markdown' });
            await vscode.window.showTextDocument(analysisDoc, vscode.ViewColumn.Beside);
        });
    } catch (error: any) {
        console.error("Erro ao chamar a API Gemini (analyzeCurrentFile):", error);
        vscode.window.showErrorMessage(`Erro ao analisar com Gemini: ${error.message || error}`);
    }
}

// --- Função: Iniciar/Mostrar Painel de Chat ---
async function startChat(context: vscode.ExtensionContext) {
    if (!extensionContextUri) {
        console.error("extensionContextUri não definido em startChat.");
        vscode.window.showErrorMessage("Erro interno: Caminho da extensão não encontrado.");
        return;
    }
    const currentExtensionUri = extensionContextUri;
    const columnToShowIn = vscode.window.activeTextEditor ? vscode.ViewColumn.Beside : vscode.ViewColumn.One;

    if (chatPanel) {
        chatPanel.reveal(columnToShowIn);
        console.log("Painel de chat existente revelado.");
        return;
    }

    console.log("Criando novo painel de chat...");

    const loadedHistory = context.workspaceState.get<ChatMessage[]>(CHAT_HISTORY_KEY);
    if (loadedHistory && Array.isArray(loadedHistory)) {
        conversationHistory = loadedHistory;
        console.log(`Histórico carregado do workspace: ${loadedHistory.length} mensagens.`);
        initialWorkspaceContext = conversationHistory.find(m => m.type === 'system')?.content;
    } else {
        console.log("Nenhum histórico encontrado no workspace. Iniciando vazio.");
        conversationHistory = [];
        initialWorkspaceContext = undefined;
    }

    chatPanel = vscode.window.createWebviewPanel(
        'geminiChat', 'Gemini Chat', columnToShowIn,
        {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(currentExtensionUri, 'media')],
            retainContextWhenHidden: true
        }
    );

    const shouldShowLoading = conversationHistory.length === 0 && !initialWorkspaceContext && !isBuildingContext;
    console.log(`Definindo HTML inicial. Mostrando carregamento: ${shouldShowLoading}`);
    chatPanel.webview.html = getWebviewContent(chatPanel.webview, currentExtensionUri, shouldShowLoading);

    chatPanel.webview.onDidReceiveMessage(
        message => handleWebviewMessage(message, context),
        undefined,
        context.subscriptions
    );

    chatPanel.onDidDispose(() => {
        chatPanel = undefined;
        isBuildingContext = false;
        console.log("Painel do chat fechado.");
    }, null, context.subscriptions);

    if (conversationHistory.length > 0 && !shouldShowLoading) {
        console.log("Restaurando histórico existente para o webview.");
        const chatMessages = conversationHistory
            .filter(m => m.type !== 'system')
            .map(m => ({ sender: m.type === 'user' ? 'user' : 'IA', text: m.content }));
        chatPanel.webview.postMessage({ command: 'restoreHistory', history: chatMessages });
        chatPanel.webview.postMessage({ command: 'reenableButtons' });

    } else if (shouldShowLoading) {
        console.log("Iniciando construção de contexto para novo painel (histórico vazio).");
        buildWorkspaceContext().then(generatedContext => {
            initialWorkspaceContext = generatedContext;
            conversationHistory = [{ type: 'system', content: initialWorkspaceContext }];
            console.log("Contexto inicial do workspace pronto (histórico estava vazio).");
            context.workspaceState.update(CHAT_HISTORY_KEY, conversationHistory);

            if (chatPanel) {
                console.log("Atualizando webview HTML e enviando msg inicial.");
                chatPanel.webview.html = getWebviewContent(chatPanel.webview, currentExtensionUri, false);
                chatPanel.webview.postMessage({ command: 'restoreHistory', history: [{ sender: 'IA', text: 'Olá! O contexto do workspace foi carregado. Como posso te ajudar?' }] });
                chatPanel.webview.postMessage({ command: 'reenableButtons' });
            }
        }).catch(err => {
            console.error("Falha ao construir contexto inicial:", err);
            if (chatPanel) {
                chatPanel.webview.html = getWebviewContent(chatPanel.webview, currentExtensionUri, false);
                chatPanel.webview.postMessage({ command: 'showError', text: 'Falha ao carregar contexto do workspace.' });
                chatPanel.webview.postMessage({ command: 'reenableButtons' });
            }
        });
    }
}

// --- Função: Lidar com Mensagens do Webview ---
async function handleWebviewMessage(message: any, context: vscode.ExtensionContext) {
    if (!extensionContextUri) {
        console.error("extensionContextUri não definido em handleWebviewMessage.");
        return;
    }
    // const currentExtensionUri = extensionContextUri; // Não usado diretamente aqui, mas bom ter
    console.log("Mensagem recebida do webview:", message.command);

    switch (message.command) {
        case 'sendMessage':
            await handleUserMessage(message.text, context);
            return;
        case 'clearConversation':
            console.log("Limpando histórico da conversa (mantendo sistema).");
            conversationHistory = conversationHistory.filter(m => m.type === 'system');
            await context.workspaceState.update(CHAT_HISTORY_KEY, conversationHistory);
            chatPanel?.webview.postMessage({ command: 'clearMessages' });
            chatPanel?.webview.postMessage({ command: 'addMessage', sender: 'IA', text: 'Chat limpo. O contexto do workspace ainda está carregado (se aplicável).' });
            chatPanel?.webview.postMessage({ command: 'reenableButtons' });
            return;
        case 'webviewReady':
            console.log("Webview sinalizou que está pronto (webviewReady).");
            if (chatPanel) {
                const isCurrentlyLoadingContext = conversationHistory.length === 0 && !initialWorkspaceContext && isBuildingContext;
                if (!isCurrentlyLoadingContext && conversationHistory.length > 0) {
                    console.log("Enviando histórico existente para o webview pronto.");
                    const chatMessages = conversationHistory
                        .filter(m => m.type !== 'system')
                        .map(m => ({ sender: m.type === 'user' ? 'user' : 'IA', text: m.content }));
                    chatPanel.webview.postMessage({ command: 'restoreHistory', history: chatMessages });
                    chatPanel.webview.postMessage({ command: 'reenableButtons' });
                } else if (!isCurrentlyLoadingContext && conversationHistory.length === 0) {
                    console.log("Webview pronto, histórico vazio, enviando mensagem 'Olá'.");
                    chatPanel.webview.postMessage({ command: 'restoreHistory', history: [{ sender: 'IA', text: 'Olá! Como posso te ajudar?' }] });
                    chatPanel.webview.postMessage({ command: 'reenableButtons' });
                } else {
                    console.log("Webview pronto, mas ainda construindo contexto inicial ou histórico já sendo tratado.");
                }
            }
            return;
        case 'reloadWorkspaceContext':
            console.log("Usuário solicitou recarregamento do contexto do workspace.");
            // Limpa o contexto antigo para forçar a reconstrução
            initialWorkspaceContext = undefined;
            conversationHistory = conversationHistory.filter(m => m.type !== 'system'); // Remove contexto system antigo

            // Mostra mensagem de carregamento no webview
            chatPanel?.webview.postMessage({ command: 'showLoading', text: 'Recarregando contexto do workspace...' });
            // Desabilita botões
            chatPanel?.webview.postMessage({ command: 'disableButtons' });


            buildWorkspaceContext().then(async generatedContext => { // Adiciona async aqui
                initialWorkspaceContext = generatedContext;
                // Adiciona novo contexto como system message
                conversationHistory.unshift({ type: 'system', content: initialWorkspaceContext }); // Adiciona no início
                await context.workspaceState.update(CHAT_HISTORY_KEY, conversationHistory); // Salva
                console.log("Contexto do workspace recarregado e salvo.");

                if (chatPanel) {
                    chatPanel.webview.postMessage({ command: 'hideLoading' }); // Esconde loading
                    chatPanel.webview.postMessage({ command: 'addMessage', sender: 'IA', text: 'Contexto do workspace foi recarregado.' });
                    chatPanel.webview.postMessage({ command: 'reenableButtons' });
                }
            }).catch(async err => { // Adiciona async aqui
                console.error("Falha ao recarregar contexto:", err);
                if (chatPanel) {
                    chatPanel.webview.postMessage({ command: 'hideLoading' });
                    chatPanel.webview.postMessage({ command: 'showError', text: 'Falha ao recarregar contexto do workspace.' });
                    chatPanel.webview.postMessage({ command: 'reenableButtons' });
                }
            });
            return;

    }
}

// --- Função: processFileSystemActions ---
async function processFileSystemActions(actions: FileSystemAction[], summaryFromAI?: string) {
    if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
        vscode.window.showErrorMessage("Nenhuma pasta de trabalho aberta para aplicar as ações.");
        return;
    }
    const workspaceRoot = vscode.workspace.workspaceFolders[0].uri;

    let dialogMessage = "A IA propõe as seguintes ações:\n";
    if (summaryFromAI) {
        dialogMessage = `${summaryFromAI}\n\nDetalhes das Ações Propostas:\n`;
    }

    actions.forEach((action, index) => {
        dialogMessage += `\n${index + 1}. ${action.type.replace(/_/g, ' ')}: "${action.path}"`;
        if ((action.type === 'create_file' || action.type === 'modify_file') && action.content) {
            dialogMessage += ` (${action.content.length} caracteres)`;
        }
    });

    console.log("Propondo ações ao usuário:", actions);

    const userChoice = await vscode.window.showInformationMessage(
        dialogMessage,
        { modal: true, detail: "Revise as ações cuidadosamente. Esta operação pode modificar seu projeto." },
        "Aplicar Mudanças",
        "Cancelar"
    );

    if (userChoice === "Aplicar Mudanças") {
        vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: "Aplicando modificações da IA...",
            cancellable: false
        }, async (progress) => {
            let successCount = 0;
            for (let i = 0; i < actions.length; i++) {
                const action = actions[i];
                const absolutePath = path.join(workspaceRoot.fsPath, action.path);
                const fileUri = vscode.Uri.file(absolutePath);
                progress.report({ message: `(${i + 1}/${actions.length}) Processando: ${action.type} em ${action.path}`, increment: (100 / actions.length) });

                try {
                    if (!absolutePath.startsWith(workspaceRoot.fsPath)) {
                        throw new Error(`Acesso fora do workspace negado para: ${action.path}`);
                    }

                    switch (action.type) {
                        case "create_folder":
                            await vscode.workspace.fs.createDirectory(fileUri);
                            console.log(`Pasta criada: ${fileUri.fsPath}`);
                            break;
                        case "create_file":
                        case "modify_file":
                            const parentDirUri = vscode.Uri.file(path.dirname(absolutePath));
                            try {
                                await vscode.workspace.fs.stat(parentDirUri);
                            } catch (e) {
                                console.log(`Diretório pai ${parentDirUri.fsPath} não existe, criando...`);
                                await vscode.workspace.fs.createDirectory(parentDirUri);
                            }
                            await vscode.workspace.fs.writeFile(fileUri, Buffer.from(action.content, 'utf-8'));
                            console.log(`${action.type === 'create_file' ? 'Arquivo criado' : 'Arquivo modificado'}: ${fileUri.fsPath}`);
                            break;
                    }
                    successCount++;
                } catch (error: any) {
                    console.error(`Falha ao executar ação ${action.type} em ${action.path}:`, error);
                    vscode.window.showErrorMessage(`Falha em "${action.type} ${action.path}": ${error.message}`);
                }
            }
            vscode.window.showInformationMessage(`${successCount}/${actions.length} ações da IA aplicadas com sucesso.`);
        });
    } else {
        vscode.window.showInformationMessage("Modificações da IA canceladas.");
    }
}


// --- Função: Lidar com Mensagem do Usuário (Chamada à API) ---
async function handleUserMessage(userMessage: string, context: vscode.ExtensionContext) {
    if (!genAI) {
        vscode.window.showErrorMessage('Instância da IA não inicializada.');
        chatPanel?.webview.postMessage({ command: 'reenableButtons' });
        return;
    }
    if (!chatPanel) return;
    if (isBuildingContext) {
        chatPanel?.webview.postMessage({ command: 'showError', text: 'Aguarde, contexto do workspace carregando.' });
        chatPanel?.webview.postMessage({ command: 'reenableButtons' });
        return;
    }
    if (!userMessage || !userMessage.trim()) {
        chatPanel?.webview.postMessage({ command: 'reenableButtons' });
        return;
    }

    console.log("handleUserMessage: Processando:", userMessage);
    conversationHistory.push({ type: 'user', content: userMessage });
    await context.workspaceState.update(CHAT_HISTORY_KEY, conversationHistory);
    console.log("Histórico salvo após msg do usuário.");

    const historyForAPI = conversationHistory
        .filter(entry => entry.content && entry.content.trim())
        .map(entry => ({
            role: entry.type === 'ai' ? 'model' : 'user',
            parts: [{ text: entry.content }]
        }));

    const systemInstructionForActions = `
INSTRUÇÕES IMPORTANTES:
Se você precisar criar ou modificar arquivos ou pastas, sua resposta DEVE SER APENAS um objeto JSON.
Este JSON deve ter uma chave "actions" contendo um array de objetos. Cada objeto de ação deve ter:
1. "type": uma string ("create_folder", "create_file", "modify_file").
2. "path": uma string com o caminho RELATIVO à raiz do workspace (ex: "src/novoModulo/arquivo.js"). USE APENAS BARRAS NORMAIS (/) PARA CAMINHOS.
3. "content" (para "create_file" e "modify_file"): uma string comum com o conteúdo completo do arquivo. NÃO USE STRING TEMPLATE.
O JSON também PODE incluir chaves opcionais "summary" (resumo breve) e "explanation" (explicação mais longa das ações).

Exemplo de JSON de ações:
{
  "actions": [
    { "type": "create_folder", "path": "src/components" },
    { "type": "create_file", "path": "src/components/Button.js", "content": "export default function Button() { return <button>Click Me</button>; }" }
  ],
  "summary": "Criar componente Button.",
  "explanation": "Será criada uma pasta 'components' e um arquivo 'Button.js' para o novo componente de botão."
}

Se você NÃO for realizar ações no sistema de arquivos (ex: apenas respondendo a uma pergunta, explicando código, etc.), responda normalmente em texto/markdown, SEM o JSON de ações.
NÃO misture JSON de ações com texto normal na mesma resposta. É UM OU OUTRO.
Para "modify_file", o conteúdo fornecido substituirá completamente o arquivo existente.
Crie diretórios pai automaticamente se eles não existirem ao criar um arquivo.
`;

    const fullHistoryForAPI = [
        { role: 'user', parts: [{ text: systemInstructionForActions }] },
        ...historyForAPI
    ];
    const currentMessageToSend = fullHistoryForAPI.pop()?.parts[0].text;
    const historyWithoutCurrentMessage = fullHistoryForAPI;

    if (!currentMessageToSend) {
        console.error("Erro: Mensagem atual do usuário não encontrada para enviar à API.");
        chatPanel.webview.postMessage({ command: 'showError', text: 'Erro interno ao preparar mensagem para API.' });
        chatPanel.webview.postMessage({ command: 'reenableButtons' });
        if (conversationHistory.length > 0 && conversationHistory[conversationHistory.length - 1].type === 'user') {
            conversationHistory.pop();
            await context.workspaceState.update(CHAT_HISTORY_KEY, conversationHistory);
        }
        return;
    }

    console.log(`Enviando para API com ${historyWithoutCurrentMessage.length} mensagens de histórico (excluindo atual, mas incluindo instruções).`);

    try {
        const model = genAI.getGenerativeModel({ model: MODEL_NAME, safetySettings, generationConfig });
        const chat = model.startChat({ history: historyWithoutCurrentMessage });
        const result = await chat.sendMessage(currentMessageToSend);
        const response = result.response;

        if (!response) throw new Error("Resposta da API inválida ou vazia.");

        let finalAiMessageForChat: string | undefined;
        let messageTypeForWebview: 'addMessage' | 'showError' = 'addMessage';
        let aiActionResponse: AIActionResponse | undefined;
        const rawResponseTextFromAPI = response.text();

        console.log("--------------------------------------------------");
        console.log("--- RAW RESPONSE FROM GEMINI API (START) ---");
        console.log(rawResponseTextFromAPI);
        console.log("--- RAW RESPONSE FROM GEMINI API (END)   ---");
        console.log("--------------------------------------------------");

        function tryParseActions(textToParse: string, origin: string): AIActionResponse | undefined {
            console.log(`[tryParseActions from ${origin}] Attempting to parse:`, textToParse.substring(0, 100) + "..."); // Log trecho
            try {
                const cleanTextToParse = textToParse.replace(/^\uFEFF/, '').trim();
                if (!cleanTextToParse.startsWith("{") || !cleanTextToParse.endsWith("}")) {
                    console.log(`[tryParseActions from ${origin}] Cleaned text does not start/end with {}.`);
                    return undefined;
                }

                const parsedJson = JSON.parse(cleanTextToParse) as Partial<AIActionResponse>;
                // console.log(`[tryParseActions from ${origin}] Parsed JSON object:`, JSON.stringify(parsedJson, null, 2)); // Pode ser muito verboso

                if (parsedJson.actions && Array.isArray(parsedJson.actions) && parsedJson.actions.length > 0) {
                    const isValidActions = parsedJson.actions.every(action =>
                        action.type && typeof action.path === 'string' &&
                        ((action.type === 'create_file' || action.type === 'modify_file') ? typeof (action as CreateFileAction | ModifyFileAction).content === 'string' : true)
                    );
                    if (isValidActions) {
                        console.log(`[tryParseActions from ${origin}] Successfully parsed and validated JSON actions.`);
                        return parsedJson as AIActionResponse;
                    } else {
                        console.warn(`[tryParseActions from ${origin}] JSON actions parsed, but internal structure is invalid.`);
                    }
                } else {
                    console.log(`[tryParseActions from ${origin}] Parsed JSON, but no valid 'actions' array or it's empty.`);
                }
            } catch (e: any) {
                console.warn(`[tryParseActions from ${origin}] JSON.parse failed:`, e.message);
            }
            return undefined;
        }

        const markdownBlockRegex = /```(?:json)?\s*([\s\S]+?)\s*```/g;
        let match;
        let extractedJsonTextFromMarkdown: string | undefined;

        console.log("Attempting to extract JSON from Markdown blocks...");
        while ((match = markdownBlockRegex.exec(rawResponseTextFromAPI)) !== null) {
            const blockContent = match[1].trim();
            console.log("Found potential Markdown block content (trimmed):", blockContent.substring(0, 100) + "...");
            const firstBrace = blockContent.indexOf('{');
            const lastBrace = blockContent.lastIndexOf('}');
            if (firstBrace !== -1 && lastBrace > firstBrace) {
                const potentialJsonSubstring = blockContent.substring(firstBrace, lastBrace + 1);
                try {
                    JSON.parse(potentialJsonSubstring);
                    extractedJsonTextFromMarkdown = potentialJsonSubstring;
                    console.log("Validated JSON substring from Markdown block.");
                    break;
                } catch (e) {
                    console.log("Substring from block is not valid JSON, trying next block (if any).");
                }
            } else {
                console.log("Content inside Markdown block does not contain a clear JSON structure.");
            }
        }

        if (extractedJsonTextFromMarkdown) {
            aiActionResponse = tryParseActions(extractedJsonTextFromMarkdown, "MarkdownExtraction");
        }
        if (!aiActionResponse) {
            console.log("No JSON successfully parsed from Markdown. Trying to parse entire response as JSON.");
            const trimmedFullResponse = rawResponseTextFromAPI.trim();
            if (trimmedFullResponse.startsWith("{") && trimmedFullResponse.endsWith("}")) {
                aiActionResponse = tryParseActions(trimmedFullResponse, "FullResponseTrimmed");
            } else {
                console.log("Entire response (trimmed) does not appear to be a JSON object.");
            }
        }

        // Determinar a mensagem final para o chat e se é um erro
        if (response.promptFeedback?.blockReason) {
            const blockReason = response.promptFeedback.blockReason;
            console.warn("Resposta da IA bloqueada. Razão:", blockReason);
            finalAiMessageForChat = `[RESPOSTA BLOQUEADA: ${blockReason}]`;
            messageTypeForWebview = 'showError';
        } else if (aiActionResponse) {
            finalAiMessageForChat = aiActionResponse.explanation || aiActionResponse.summary || "A IA propôs modificações no sistema de arquivos.";
        } else if (rawResponseTextFromAPI && rawResponseTextFromAPI.trim()) {
            finalAiMessageForChat = rawResponseTextFromAPI;
        } else {
            console.warn("Resposta da IA vazia ou inesperada após parse e checagem de bloqueio.");
            finalAiMessageForChat = `[RESPOSTA VAZIA OU INESPERADA]`;
            messageTypeForWebview = 'showError';
        }

        // Adicionar ao histórico e enviar para o webview UMA VEZ
        if (finalAiMessageForChat) {
            conversationHistory.push({ type: 'ai', content: finalAiMessageForChat });
            await context.workspaceState.update(CHAT_HISTORY_KEY, conversationHistory);
            console.log("Histórico salvo após resposta da IA (consolidado).");

            if (messageTypeForWebview === 'addMessage') {
                chatPanel.webview.postMessage({ command: 'addMessage', sender: 'IA', text: finalAiMessageForChat });
            } else { // 'showError'
                chatPanel.webview.postMessage({ command: 'showError', text: finalAiMessageForChat });
            }
        }

        console.log("---------- DEBUG: AI RESPONSE PROCESSING END ----------");

        // Se foram detectadas ações, processa-as
        if (aiActionResponse && aiActionResponse.actions.length > 0) {
            console.log("---------- DEBUG: PROCESSING FILE SYSTEM ACTIONS START ----------");
            await processFileSystemActions(aiActionResponse.actions, aiActionResponse.explanation || aiActionResponse.summary);
            console.log("---------- DEBUG: PROCESSING FILE SYSTEM ACTIONS END ----------");
        } else {
            console.log("Nenhuma ação de sistema de arquivos válida para processar.");
        }

    } catch (error: any) {
        console.error("Erro ao chamar a API Gemini via Chat:", error);
        let errorMessage = `Erro ao contatar a IA: ${error.message || 'Erro desconhecido'}`;
        if (error.details) errorMessage += ` Detalhes: ${error.details}`;
        if (error.code) errorMessage += ` Código: ${error.code}`;
        vscode.window.showErrorMessage(`Erro no chat Gemini: ${errorMessage}`);
        chatPanel.webview.postMessage({ command: 'showError', text: errorMessage });

        if (conversationHistory.length > 0 && conversationHistory[conversationHistory.length - 1].type === 'user') {
            conversationHistory.pop();
            await context.workspaceState.update(CHAT_HISTORY_KEY, conversationHistory);
            console.log("Histórico salvo após remover msg do usuário devido a erro.");
        }
    } finally {
        console.log("handleUserMessage: Reabilitando botões.");
        chatPanel?.webview.postMessage({ command: 'reenableButtons' });
    }
}

// --- Função getWebviewContent ---
function getWebviewContent(webview: vscode.Webview, extensionUri: vscode.Uri, isLoading: boolean = false): string {
    const stylesUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'styles.css'));
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'main.js'));
    const nonce = getNonce();

    const loadingIndicatorHTML = `
        <div id="loading-indicator" class="loading-indicator" style="display: ${isLoading ? 'flex' : 'none'};">
            <div class="spinner"></div>
            <p id="loading-text">Carregando contexto do workspace...</p>
        </div>`;
    const bodyClass = isLoading ? 'is-loading' : '';
    const isDisabled = isLoading ? 'disabled' : '';

    return `<!DOCTYPE html>
    <html lang="pt-br">
    <head>
        <meta charset="UTF-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <link href="${stylesUri}" rel="stylesheet">
        <title>Gemini Chat</title>
    </head>
    <body class="${bodyClass}">
        <div id="messages">
            ${loadingIndicatorHTML}
        </div>
        <div id="input-controls-wrapper">
            <div id="input-area">
                <textarea id="user-input" rows="3" placeholder="Digite sua mensagem..." ${isDisabled}></textarea>
                <button id="send-button" ${isDisabled}>Enviar</button>
            </div>
            <div id="more-options-container">
                <button id="more-options-button" title="Mais Opções" ${isDisabled}>⋮</button>
                <div id="options-dropdown" class="options-dropdown-content" style="display: none;">
                    <button id="reload-context-button" ${isDisabled}>Recarregar Contexto</button>
                    <button id="clear-button" ${isDisabled}>Limpar Chat</button>
                </div>
            </div>
        </div>

        <script nonce="${nonce}" src="${scriptUri}"></script>
    </body>
    </html>`;
}

// --- Função getNonce ---
function getNonce() {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}

// --- Desativação da Extensão ---
export function deactivate() {
    console.log("Extensão Gemini desativada.");
    if (chatPanel) {
        chatPanel.dispose();
    }
}