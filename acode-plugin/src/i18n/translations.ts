import type { UiLanguage } from '../types';

export interface TranslationCatalog {
  appTitle: string;
  newChat: string;
  searchChats: string;
  exportMarkdown: string;
  undoLastTurn: string;
  restoreToHere: string;
  planMode: string;
  actMode: string;
  approveAndRun: string;
  cancelPlan: string;
  permissionAsk: string;
  permissionAutoEdit: string;
  permissionFullAuto: string;
  maxStepsLabel: string;
  continueSteps: string;
  maxStepsReached: string;
  taskListTitle: string;
  sendPrompt: string;
  stopAgent: string;
  attachImage: string;
  voiceInput: string;
  listeningVoice: string;
  settingsTitle: string;
  diagnosticsTitle: string;
  runDiagnostics: string;
  testConnection: string;
  fetchModels: string;
  fallbackProvider: string;
  acceptHunk: string;
  mergeHunk: string;
  rejectHunk: string;
  acceptAllHunks: string;
  mergeAllHunks: string;
  rejectAllHunks: string;
  sideBySideView: string;
  unifiedView: string;
  approvalRequired: string;
  destructiveWarning: string;
  approveAction: string;
  rejectAction: string;
  tokensLabel: string;
  costLabel: string;
  agentsMdLoaded: string;
  explainCode: string;
  fixCode: string;
  commentCode: string;
  signInAccount: string;
  signOutAccount: string;
  deviceCodePrompt: string;
  placeholderInput: string;
  emptyChatHint: string;
}

export const TRANSLATIONS: Record<UiLanguage, TranslationCatalog> = {
  cs: {
    appTitle: 'Code With AI Agent Pro',
    newChat: 'Nový chat',
    searchChats: 'Hledat v chatech...',
    exportMarkdown: 'Exportovat do Markdownu',
    undoLastTurn: 'Vrátit poslední tah',
    restoreToHere: 'Obnovit do tohoto bodu',
    planMode: 'Plánovací režim',
    actMode: 'Přímý režim (Act)',
    approveAndRun: 'Schválit a spustit',
    cancelPlan: 'Zrušit plán',
    permissionAsk: 'Ask (ptát se vždy)',
    permissionAutoEdit: 'Auto-edit (soubory automaticky)',
    permissionFullAuto: 'Full auto (bezpečné automaticky)',
    maxStepsLabel: 'Limit kroků',
    continueSteps: 'Pokračovat dalších 10 kroků',
    maxStepsReached: 'Dosažen limit kroků agenta. Můžete bezpečně pokračovat nebo zvýšit limit.',
    taskListTitle: 'Živý checklist úkolů',
    sendPrompt: 'Odeslat',
    stopAgent: 'Zastavit',
    attachImage: 'Přiložit obrázek',
    voiceInput: 'Hlasový vstup',
    listeningVoice: 'Naslouchám... kliknutím zastavíte',
    settingsTitle: 'Nastavení agenta a poskytovatelů',
    diagnosticsTitle: 'Health & Diagnostics',
    runDiagnostics: 'Spustit diagnostiku',
    testConnection: 'Otestovat klíč / spojení',
    fetchModels: 'Načíst seznam modelů',
    fallbackProvider: 'Záložní poskytovatel (Fallback)',
    acceptHunk: 'Přijmout blok',
    mergeHunk: 'Sloučit (Merge Hunk)',
    rejectHunk: 'Odmítnout blok',
    acceptAllHunks: 'Přijmout vše',
    mergeAllHunks: 'Merge All',
    rejectAllHunks: 'Odmítnout vše',
    sideBySideView: 'Vedle sebe',
    unifiedView: 'Jednotný',
    approvalRequired: 'Vyžadováno potvrzení operace',
    destructiveWarning: 'Pozor: potenciálně destruktivní operace vyžaduje explicitní souhlas.',
    approveAction: 'Povolit',
    rejectAction: 'Zamítnout',
    tokensLabel: 'Tokeny',
    costLabel: 'Odhad ceny',
    agentsMdLoaded: 'Pravidla AGENTS.md aktivní',
    explainCode: 'Vysvětlit kód',
    fixCode: 'Opravit kód',
    commentCode: 'Okomentovat',
    signInAccount: 'Přihlásit účtem',
    signOutAccount: 'Odhlásit a smazat tokeny',
    deviceCodePrompt: 'Otevřete ověřovací URL a zadejte kód zařízení:',
    placeholderInput: 'Popište úkol, použijte @soubor nebo /příkaz...',
    emptyChatHint: 'Začněte popisem úkolu nebo vyberte šablonu pro rychlou analýzu projektu.',
  },
  en: {
    appTitle: 'Code With AI Agent Pro',
    newChat: 'New Chat',
    searchChats: 'Search chats...',
    exportMarkdown: 'Export Markdown',
    undoLastTurn: 'Undo Last Turn',
    restoreToHere: 'Restore to here',
    planMode: 'Plan Mode',
    actMode: 'Act / Auto Mode',
    approveAndRun: 'Approve & run',
    cancelPlan: 'Cancel',
    permissionAsk: 'Ask (confirm every action)',
    permissionAutoEdit: 'Auto-edit (files auto, shell asks)',
    permissionFullAuto: 'Full auto (safe auto, destructive asks)',
    maxStepsLabel: 'Max Steps',
    continueSteps: 'Continue +10 steps',
    maxStepsReached: 'Agent step limit reached. You can continue or increase the limit.',
    taskListTitle: 'Live Task Checklist',
    sendPrompt: 'Send',
    stopAgent: 'Stop',
    attachImage: 'Attach Image',
    voiceInput: 'Voice Input',
    listeningVoice: 'Listening... click to stop',
    settingsTitle: 'Agent & Provider Settings',
    diagnosticsTitle: 'Health & Diagnostics',
    runDiagnostics: 'Run Diagnostics',
    testConnection: 'Test Connection / Key',
    fetchModels: 'Fetch Model List',
    fallbackProvider: 'Fallback Provider',
    acceptHunk: 'Accept Hunk',
    mergeHunk: 'Merge Hunk',
    rejectHunk: 'Reject Hunk',
    acceptAllHunks: 'Accept All',
    mergeAllHunks: 'Merge All',
    rejectAllHunks: 'Reject All',
    sideBySideView: 'Side-by-Side',
    unifiedView: 'Unified',
    approvalRequired: 'Action Approval Required',
    destructiveWarning: 'Warning: potentially destructive operation requires explicit confirmation.',
    approveAction: 'Approve',
    rejectAction: 'Reject',
    tokensLabel: 'Tokens',
    costLabel: 'Est. Cost',
    agentsMdLoaded: 'AGENTS.md rules active',
    explainCode: 'Explain',
    fixCode: 'Fix',
    commentCode: 'Comment',
    signInAccount: 'Sign in with Account',
    signOutAccount: 'Sign out & wipe tokens',
    deviceCodePrompt: 'Open verification URL and enter device code:',
    placeholderInput: 'Describe a task, use @file or /command...',
    emptyChatHint: 'Start by describing a coding task or pick a quick-start template.',
  },
};

export function t(lang: UiLanguage, key: keyof TranslationCatalog): string {
  return TRANSLATIONS[lang]?.[key] ?? TRANSLATIONS.en[key];
}
