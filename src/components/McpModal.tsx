import React, { useEffect, useState } from 'react';
import { Check, Copy, Plug, ShieldCheck, ShieldAlert, X } from 'lucide-react';
import { McpInfo } from '../types';

interface McpModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type ConfigTab = 'http' | 'sse' | 'curl';

export default function McpModal({ isOpen, onClose }: McpModalProps) {
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [activeTab, setActiveTab] = useState<ConfigTab>('http');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    fetch('/api/mcp/info')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setInfo(data);
      })
      .catch((err) => console.error(err));
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const httpUrl = `${origin}${info?.streamableHttpPath ?? '/mcp'}`;
  const sseUrl = `${origin}${info?.ssePath ?? '/mcp/sse'}`;

  const httpConfigSnippet = JSON.stringify(
    {
      mcpServers: {
        'prompt-editor': {
          url: httpUrl,
          headers: {
            Authorization: 'Bearer SEU_MCP_API_KEY',
          },
        },
      },
    },
    null,
    2
  );

  const sseConfigSnippet = JSON.stringify(
    {
      mcpServers: {
        'prompt-editor': {
          url: sseUrl,
          headers: {
            Authorization: 'Bearer SEU_MCP_API_KEY',
          },
        },
      },
    },
    null,
    2
  );

  const curlSnippet = `curl -X POST "${httpUrl}" \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer SEU_MCP_API_KEY" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;

  const activeSnippet =
    activeTab === 'http'
      ? httpConfigSnippet
      : activeTab === 'sse'
      ? sseConfigSnippet
      : curlSnippet;

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] bg-white rounded-xl border border-slate-200 shadow-xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <Plug className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">Conectar IA via MCP</h2>
              <p className="text-xs text-slate-500">
                Permita que agentes e IDEs leiam e atualizem este prompt com histórico de versões
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
            aria-label="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5">
          {info && (
            <div
              className={`rounded-lg border p-3.5 flex items-start space-x-3 text-sm ${
                info.configured
                  ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50/80 border-amber-200 text-amber-900'
              }`}
            >
              {info.configured ? (
                <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              )}
              <div className="space-y-1">
                <p className="font-medium">
                  {info.configured
                    ? 'Autenticação MCP ativa'
                    : 'Configure a variável MCP_API_KEY no servidor'}
                </p>
                <p className="text-xs opacity-90">
                  {info.configured
                    ? 'Use o token definido em MCP_API_KEY no header Authorization: Bearer para conectar sua IA.'
                    : 'Por segurança, o endpoint MCP só aceita conexões quando a variável de ambiente MCP_API_KEY estiver definida no Coolify ou em Secrets.'}
                </p>
              </div>
            </div>
          )}

          <div className="space-y-2.5">
            <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Endpoints MCP
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-slate-500">Streamable HTTP (Recomendado)</div>
                  <div className="text-xs font-mono text-slate-800 truncate">{httpUrl}</div>
                </div>
                <button
                  onClick={() => handleCopy(httpUrl, 'http-url')}
                  className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 rounded transition-colors shrink-0"
                  title="Copiar URL"
                >
                  {copiedKey === 'http-url' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
              <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-slate-500">SSE (Clientes legados)</div>
                  <div className="text-xs font-mono text-slate-800 truncate">{sseUrl}</div>
                </div>
                <button
                  onClick={() => handleCopy(sseUrl, 'sse-url')}
                  className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 rounded transition-colors shrink-0"
                  title="Copiar URL SSE"
                >
                  {copiedKey === 'sse-url' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-1 bg-slate-100 p-1 rounded-lg">
                <button
                  onClick={() => setActiveTab('http')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                    activeTab === 'http'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Streamable HTTP
                </button>
                <button
                  onClick={() => setActiveTab('sse')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                    activeTab === 'sse'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  SSE
                </button>
                <button
                  onClick={() => setActiveTab('curl')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                    activeTab === 'curl'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Teste cURL
                </button>
              </div>
              <button
                onClick={() => handleCopy(activeSnippet, 'snippet')}
                className="flex items-center space-x-1.5 text-xs font-medium text-indigo-600 hover:text-indigo-700 px-2.5 py-1 rounded-md hover:bg-indigo-50 transition-colors"
              >
                {copiedKey === 'snippet' ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Copiado</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copiar configuração</span>
                  </>
                )}
              </button>
            </div>
            <pre className="p-3.5 rounded-lg bg-slate-900 text-slate-100 font-mono text-xs overflow-x-auto leading-relaxed">
              {activeSnippet}
            </pre>
          </div>

          {info && info.tools.length > 0 && (
            <div className="space-y-2.5">
              <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Ferramentas disponíveis para a IA
              </label>
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                {info.tools.map((tool) => (
                  <div key={tool.name} className="px-3.5 py-2.5 bg-white">
                    <div className="font-mono text-xs font-semibold text-indigo-700">
                      {tool.name}
                    </div>
                    <p className="text-xs text-slate-600 mt-0.5">{tool.description}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
