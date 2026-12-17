/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback } from 'react';
import { AgentControlState, Prompt } from './types';
import PromptEditor from './components/PromptEditor';
import ContactsManager from './components/ContactsManager';
import { Database, FileText, Power, Users } from 'lucide-react';

type ActiveView = 'prompt' | 'contacts';

export default function App() {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [isDbConfigured, setIsDbConfigured] = useState<boolean | null>(null);
  const [connectionError, setConnectionError] = useState(false);
  const [activeView, setActiveView] = useState<ActiveView>('prompt');
  const [agentControl, setAgentControl] = useState<AgentControlState | null>(null);
  const [isTogglingAgent, setIsTogglingAgent] = useState(false);
  const [contactsSyncTick, setContactsSyncTick] = useState(0);

  const fetchWithRetry = useCallback(
    async (url: string, options?: RequestInit, retries = 3): Promise<Response | null> => {
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const res = await fetch(url, options);
          return res;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return null;
          }
          if (attempt < retries) {
            await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
          }
        }
      }
      return null;
    },
    []
  );

  const fetchPrompt = useCallback(async () => {
    const res = await fetchWithRetry('/api/prompt', undefined, 2);
    if (res && res.ok) {
      const data = await res.json();
      setPrompt(data);
    }
  }, [fetchWithRetry]);

  const fetchAgentControl = useCallback(async () => {
    const res = await fetchWithRetry('/api/agent-control', undefined, 2);
    if (res && res.ok) {
      const data: AgentControlState = await res.json();
      setAgentControl(data);
    }
  }, [fetchWithRetry]);

  const initializeApp = useCallback(
    async (signal?: AbortSignal) => {
      setConnectionError(false);
      const res = await fetchWithRetry('/api/health', { signal }, 3);
      if (signal?.aborted) return;

      if (!res || !res.ok) {
        setConnectionError(true);
        return;
      }

      const data = await res.json();
      if (signal?.aborted) return;

      setIsDbConfigured(Boolean(data.hasDatabase));
      if (data.hasDatabase) {
        fetchPrompt();
        fetchAgentControl();
      }
    },
    [fetchWithRetry, fetchPrompt, fetchAgentControl]
  );

  useEffect(() => {
    const controller = new AbortController();
    initializeApp(controller.signal);
    return () => controller.abort();
  }, [initializeApp]);

  const handleToggleAgent = useCallback(
    async (nextActive: boolean) => {
      if (isTogglingAgent) return;
      setIsTogglingAgent(true);
      try {
        const res = await fetchWithRetry(
          '/api/agent-control',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ active: nextActive }),
          },
          1
        );
        if (res && res.ok) {
          const updated: AgentControlState = await res.json();
          setAgentControl(updated);
          setContactsSyncTick((t) => t + 1);
        }
      } finally {
        setIsTogglingAgent(false);
      }
    },
    [isTogglingAgent, fetchWithRetry]
  );

  if (connectionError) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-xl shadow-sm border border-slate-200 p-8 text-center space-y-4">
          <div className="w-12 h-12 bg-amber-100 text-amber-600 rounded-full flex items-center justify-center mx-auto mb-4">
            <Database className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">Conectando ao servidor</h1>
          <p className="text-slate-600 text-sm">
            Não foi possível conectar ao backend agora. Tente novamente em instantes.
          </p>
          <button
            onClick={() => initializeApp()}
            className="px-4 py-2 bg-slate-900 text-white rounded-md text-sm font-medium hover:bg-slate-800 transition-colors"
          >
            Tentar novamente
          </button>
        </div>
      </div>
    );
  }

  if (isDbConfigured === null) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="animate-pulse text-slate-400 font-medium">Checking system state...</div>
      </div>
    );
  }

  if (isDbConfigured === false) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-xl shadow-sm border border-slate-200 p-8 text-center space-y-4">
          <div className="w-12 h-12 bg-red-100 text-red-600 rounded-full flex items-center justify-center mx-auto mb-4">
            <Database className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">Database Connection Required</h1>
          <p className="text-slate-600 text-sm">
            Please configure your PostgreSQL connection string in the Secrets panel as <code className="bg-slate-100 px-1.5 py-0.5 rounded text-slate-800 font-mono">DATABASE_URL</code>.
          </p>
          <div className="pt-4 text-xs text-slate-400">
            Once configured, the app will connect automatically.
          </div>
        </div>
      </div>
    );
  }

  const isAgentOn = agentControl ? !agentControl.triggerPresent : false;

  return (
    <div className="flex h-screen w-screen bg-slate-50 text-slate-900 font-sans overflow-hidden">
      <nav
        aria-label="Navegação principal"
        className="w-[72px] shrink-0 bg-white border-r border-slate-200 flex flex-col items-center justify-between py-4"
      >
        <div className="flex flex-col items-center space-y-2">
          <button
            onClick={() => setActiveView('prompt')}
            className={`w-14 py-2.5 rounded-lg flex flex-col items-center justify-center space-y-1 text-[11px] font-medium transition-colors ${
              activeView === 'prompt'
                ? 'bg-indigo-50 text-indigo-600'
                : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
            }`}
            title="Editor de Prompt"
          >
            <FileText className="w-5 h-5" />
            <span>Prompt</span>
          </button>

          <button
            onClick={() => setActiveView('contacts')}
            className={`w-14 py-2.5 rounded-lg flex flex-col items-center justify-center space-y-1 text-[11px] font-medium transition-colors ${
              activeView === 'contacts'
                ? 'bg-indigo-50 text-indigo-600'
                : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
            }`}
            title="Contatos"
          >
            <Users className="w-5 h-5" />
            <span>Contatos</span>
          </button>
        </div>

        {agentControl && (
          <button
            onClick={() => handleToggleAgent(!isAgentOn)}
            disabled={isTogglingAgent}
            className={`w-14 py-2.5 rounded-lg flex flex-col items-center justify-center space-y-1 text-[10px] font-semibold transition-colors disabled:opacity-50 border ${
              agentControl.agentActiveForAll
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                : 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100'
            }`}
            title={
              isAgentOn
                ? `Desativar agente para o público (adiciona ${agentControl.triggerPhoneDigits})`
                : `Ativar agente para todos (remove ${agentControl.triggerPhoneDigits})`
            }
          >
            <Power className="w-4 h-4" />
            <span>{agentControl.agentActiveForAll ? 'Ativo' : 'Pausado'}</span>
          </button>
        )}
      </nav>

      <div className={activeView === 'prompt' ? 'flex flex-1 min-w-0 h-full' : 'hidden'}>
        {prompt ? (
          <PromptEditor
            prompt={prompt}
            onSaveSuccess={(updatedPrompt) => {
              setPrompt(updatedPrompt);
            }}
            onRefresh={fetchPrompt}
          />
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-slate-400 space-y-3">
            <div className="w-12 h-12 bg-slate-100 rounded-full flex items-center justify-center animate-pulse">
              <Database className="w-5 h-5 text-slate-300" />
            </div>
            <p>Loading prompt...</p>
          </div>
        )}
      </div>

      {activeView === 'contacts' && (
        <div className="flex flex-1 min-w-0 h-full">
          <ContactsManager
            agentControl={agentControl}
            isTogglingAgent={isTogglingAgent}
            onToggleAgent={handleToggleAgent}
            onContactsChanged={fetchAgentControl}
            syncTick={contactsSyncTick}
          />
        </div>
      )}
    </div>
  );
}
