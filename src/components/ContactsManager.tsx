import React, { useEffect, useMemo, useState } from 'react';
import {
  Briefcase,
  Check,
  Copy,
  Pause,
  Pencil,
  Phone,
  Play,
  Plus,
  Power,
  Search,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { AgentControlState, Contact, ContactSaveResponse } from '../types';

interface ContactsManagerProps {
  agentControl: AgentControlState | null;
  isTogglingAgent: boolean;
  onToggleAgent: (nextActive: boolean) => Promise<void>;
  onContactsChanged: () => Promise<void>;
  syncTick: number;
}

function formatPhoneMask(rawValue: string): string {
  let digits = rawValue.replace(/\D/g, '');
  if (!digits) return '';

  // Support pasted numbers with Brazil country code (+55)
  if (digits.length > 11 && digits.startsWith('55')) {
    digits = digits.slice(0, 13);
    const ddd = digits.slice(2, 4);
    const local = digits.slice(4);
    if (local.length <= 4) {
      return `+55 (${ddd}) ${local}`;
    }
    const splitAt = local.length - 4;
    return `+55 (${ddd}) ${local.slice(0, splitAt)}-${local.slice(splitAt)}`;
  }

  digits = digits.slice(0, 11);

  if (digits.length <= 2) {
    return `(${digits}`;
  }
  if (digits.length <= 6) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  }
  if (digits.length <= 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

export default function ContactsManager({
  agentControl,
  isTogglingAgent,
  onToggleAgent,
  onContactsChanged,
  syncTick,
}: ContactsManagerProps) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [nameInput, setNameInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [experienceInput, setExperienceInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'warning'; text: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [editingPhone, setEditingPhone] = useState('');
  const [editingExperience, setEditingExperience] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [togglingContactId, setTogglingContactId] = useState<string | null>(null);

  const fetchContacts = async () => {
    setIsLoading(true);
    try {
      const res = await fetch('/api/contacts');
      if (res.ok) {
        const data = await res.json();
        setContacts(data);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchContacts();
  }, [syncTick]);

  const filteredContacts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    if (!q) return contacts;
    return contacts.filter((c) => {
      if (c.name.toLowerCase().includes(q)) return true;
      if (c.phone.toLowerCase().includes(q)) return true;
      if (c.work_experience.toLowerCase().includes(q)) return true;
      if (qDigits && (c.phone_digits || c.phone.replace(/\D/g, '')).includes(qDigits)) return true;
      return false;
    });
  }, [contacts, searchQuery]);

  const activeContactsCount = useMemo(
    () => contacts.filter((c) => c.is_active !== false).length,
    [contacts]
  );
  const inactiveContactsCount = contacts.length - activeContactsCount;

  const showSaveFeedback = (saved: ContactSaveResponse, isEdit: boolean) => {
    const baseText = isEdit
      ? 'Contato atualizado'
      : saved.alreadyExisted
      ? 'Telefone já cadastrado — contato atualizado sem duplicar'
      : 'Contato salvo';

    if (saved.pandape?.synced) {
      setNotice({
        type: 'success',
        text: `${baseText} e sincronizado com o Pandapé.`,
      });
    } else if (saved.pandape?.error) {
      setNotice({
        type: 'warning',
        text: `${baseText} no banco, mas o Pandapé não sincronizou: ${saved.pandape.error}`,
      });
    } else {
      setNotice({ type: 'success', text: `${baseText}.` });
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;

    const digits = phoneInput.replace(/\D/g, '');
    if (digits.length < 10) {
      setError('Informe um telefone completo com DDD.');
      return;
    }

    setIsSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/contacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: nameInput,
          phone: phoneInput,
          work_experience: experienceInput,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        setError(errData?.error || 'Não foi possível salvar o contato.');
        return;
      }

      const saved: ContactSaveResponse = await res.json();
      setContacts((prev) => [saved, ...prev.filter((c) => c.id !== saved.id)]);
      setNameInput('');
      setPhoneInput('');
      setExperienceInput('');
      showSaveFeedback(saved, false);
      onContactsChanged();
    } catch (err) {
      console.error(err);
      setError('Erro de conexão ao salvar o contato.');
    } finally {
      setIsSaving(false);
    }
  };

  const startEdit = (contact: Contact) => {
    setEditingId(contact.id);
    setEditingName(contact.name || '');
    setEditingPhone(formatPhoneMask(contact.phone));
    setEditingExperience(contact.work_experience || '');
    setConfirmDeleteId(null);
    setError(null);
    setNotice(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditingName('');
    setEditingPhone('');
    setEditingExperience('');
  };

  const saveEdit = async (id: string) => {
    if (isUpdating) return;

    const digits = editingPhone.replace(/\D/g, '');
    if (digits.length < 10) {
      setError('Informe um telefone completo com DDD.');
      return;
    }

    setIsUpdating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/contacts/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editingName,
          phone: editingPhone,
          work_experience: editingExperience,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        setError(errData?.error || 'Não foi possível atualizar o contato.');
        return;
      }

      const updated: ContactSaveResponse = await res.json();
      setContacts((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      cancelEdit();
      showSaveFeedback(updated, true);
      onContactsChanged();
    } catch (err) {
      console.error(err);
      setError('Erro de conexão ao atualizar o contato.');
    } finally {
      setIsUpdating(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await fetch(`/api/contacts/${id}`, { method: 'DELETE' });
      if (res.ok) {
        setContacts((prev) => prev.filter((c) => c.id !== id));
        setConfirmDeleteId(null);
        onContactsChanged();
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleToggleContactActive = async (contact: Contact) => {
    if (togglingContactId) return;
    const nextActive = contact.is_active === false;

    setTogglingContactId(contact.id);
    setError(null);
    setNotice(null);
    setConfirmDeleteId(null);
    try {
      const res = await fetch(`/api/contacts/${contact.id}/active`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: nextActive }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        setError(errData?.error || 'Não foi possível alterar o status do contato no banco.');
        return;
      }

      const updated: ContactSaveResponse = await res.json();
      setContacts((prev) => {
        const nextList = prev.map((c) => (c.id === updated.id ? updated : c));
        return nextList.sort((a, b) => {
          const aActive = a.is_active !== false ? 1 : 0;
          const bActive = b.is_active !== false ? 1 : 0;
          if (aActive !== bActive) return bActive - aActive;
          return (
            new Date(b.updated_at || b.created_at).getTime() -
            new Date(a.updated_at || a.created_at).getTime()
          );
        });
      });

      if (!nextActive) {
        setNotice({
          type: 'success',
          text: 'Contato removido do banco e mantido na tela para ativar depois.',
        });
      } else if (updated.pandape?.synced) {
        setNotice({
          type: 'success',
          text: 'Contato ativado novamente no banco e sincronizado com o Pandapé.',
        });
      } else if (updated.pandape?.error) {
        setNotice({
          type: 'warning',
          text: `Contato ativado novamente no banco, mas o Pandapé não sincronizou: ${updated.pandape.error}`,
        });
      } else {
        setNotice({
          type: 'success',
          text: 'Contato ativado novamente no banco.',
        });
      }

      onContactsChanged();
    } catch (err) {
      console.error(err);
      setError('Erro de conexão ao alterar o status do contato.');
    } finally {
      setTogglingContactId(null);
    }
  };

  const handleCopy = async (phone: string, id: string) => {
    try {
      await navigator.clipboard.writeText(phone);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-w-0 h-full bg-white">
      <header className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-white">
        <div className="flex flex-col">
          <h1 className="text-xl font-semibold text-slate-800">Contatos</h1>
          <span className="text-xs text-slate-400 mt-0.5">
            {inactiveContactsCount > 0
              ? `${activeContactsCount} no banco · ${inactiveContactsCount} fora do banco`
              : contacts.length === 1
              ? '1 contato salvo'
              : `${contacts.length} contatos salvos`}
          </span>
        </div>

        {contacts.length > 0 && (
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar nome, telefone ou experiência..."
              className="pl-9 pr-3 py-1.5 w-64 sm:w-72 rounded-md border border-slate-200 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-slate-50 focus:bg-white transition-colors"
            />
          </div>
        )}
      </header>

      <div className="flex-1 overflow-y-auto p-6 bg-slate-50/50">
        <div className="max-w-2xl mx-auto space-y-5">
          {agentControl && (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 flex items-center justify-between gap-4">
              <div className="flex items-start space-x-3 min-w-0">
                <div
                  className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                    agentControl.agentActiveForAll
                      ? 'bg-emerald-50 text-emerald-600'
                      : 'bg-amber-50 text-amber-600'
                  }`}
                >
                  <Power className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-slate-900">
                      {agentControl.agentActiveForAll
                        ? 'Agente de IA ativo para todos'
                        : agentControl.triggerPresent
                        ? 'Agente de IA pausado para o público'
                        : 'Agente de IA restrito a outros contatos'}
                    </h2>
                    <span className="font-mono text-[11px] text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                      {agentControl.triggerPhoneDigits}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {agentControl.agentActiveForAll
                      ? 'Nenhum contato na tabela. Ative o modo restrito para adicionar o contato condicional e pausar respostas para o público.'
                      : agentControl.triggerPresent
                      ? 'Contato condicional presente na tabela — o agente responde apenas aos contatos listados abaixo.'
                      : `Contato condicional removido, mas ainda há ${agentControl.otherContactsCount} outro(s) contato(s) restringindo o agente.`}
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={!agentControl.triggerPresent}
                disabled={isTogglingAgent}
                onClick={() => onToggleAgent(agentControl.triggerPresent)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:opacity-50 ${
                  !agentControl.triggerPresent ? 'bg-emerald-600' : 'bg-slate-300'
                }`}
                title={
                  agentControl.triggerPresent
                    ? 'Ativar agente (remover contato condicional)'
                    : 'Desativar agente para o público (adicionar contato condicional)'
                }
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition ${
                    !agentControl.triggerPresent ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          )}

          <form
            onSubmit={handleAdd}
            className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Nome da pessoa
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    maxLength={200}
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder="Ex: Maria Silva"
                    className="w-full pl-9 pr-3 py-2 rounded-md border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Telefone <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="tel"
                    inputMode="numeric"
                    value={phoneInput}
                    onChange={(e) => {
                      setPhoneInput(formatPhoneMask(e.target.value));
                      if (error) setError(null);
                    }}
                    placeholder="(11) 99999-9999"
                    className="w-full pl-9 pr-3 py-2 rounded-md border border-slate-200 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Experiências de trabalho
              </label>
              <textarea
                rows={2}
                maxLength={3000}
                value={experienceInput}
                onChange={(e) => setExperienceInput(e.target.value)}
                placeholder="Ex: Desenvolvedor Full Stack na Empresa X (2022–2025), Analista de Sistemas..."
                className="w-full px-3 py-2 rounded-md border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 resize-y"
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>{error && <p className="text-xs text-red-600">{error}</p>}</div>
              <button
                type="submit"
                disabled={isSaving || !phoneInput}
                className="flex items-center space-x-1.5 px-4 py-2 bg-slate-900 text-white rounded-md text-sm font-medium hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>{isSaving ? 'Salvando...' : 'Adicionar'}</span>
              </button>
            </div>
          </form>

          {notice && (
            <div
              className={`rounded-lg border px-3.5 py-2.5 text-xs flex items-center justify-between gap-3 ${
                notice.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}
            >
              <span>{notice.text}</span>
              <button
                onClick={() => setNotice(null)}
                className="opacity-70 hover:opacity-100 shrink-0"
                aria-label="Fechar aviso"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {isLoading ? (
            <div className="text-center py-10 text-sm text-slate-400">Carregando contatos...</div>
          ) : contacts.length === 0 ? (
            <div className="text-center py-12 text-sm text-slate-400">
              Nenhum contato cadastrado ainda.
            </div>
          ) : filteredContacts.length === 0 ? (
            <div className="text-center py-10 text-sm text-slate-500">
              Nenhum contato encontrado para "{searchQuery}".
            </div>
          ) : (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm divide-y divide-slate-100 overflow-hidden">
              {filteredContacts.map((contact) => {
                const isContactActive = contact.is_active !== false;
                const isTogglingThis = togglingContactId === contact.id;
                const isTriggerContact =
                  !!agentControl &&
                  (contact.phone_digits === agentControl.triggerPhoneDigits ||
                    contact.phone.replace(/\D/g, '') === agentControl.triggerPhoneDigits);

                return (
                  <div
                    key={contact.id}
                    className={`px-4 py-3.5 transition-colors ${
                      isContactActive
                        ? 'hover:bg-slate-50/70'
                        : 'bg-slate-50/80 hover:bg-slate-100/70'
                    }`}
                  >
                    {editingId === contact.id ? (
                      <div className="space-y-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            maxLength={200}
                            value={editingName}
                            onChange={(e) => setEditingName(e.target.value)}
                            placeholder="Nome da pessoa"
                            className="px-3 py-1.5 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            autoFocus
                          />
                          <input
                            type="tel"
                            inputMode="numeric"
                            value={editingPhone}
                            onChange={(e) => setEditingPhone(formatPhoneMask(e.target.value))}
                            placeholder="(11) 99999-9999"
                            className="px-3 py-1.5 rounded-md border border-indigo-300 font-mono text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          />
                        </div>
                        <textarea
                          rows={2}
                          maxLength={3000}
                          value={editingExperience}
                          onChange={(e) => setEditingExperience(e.target.value)}
                          placeholder="Experiências de trabalho"
                          className="w-full px-3 py-1.5 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            onClick={cancelEdit}
                            disabled={isUpdating}
                            className="flex items-center space-x-1 px-3 py-1.5 rounded-md text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50 transition-colors"
                          >
                            <X className="w-3.5 h-3.5" />
                            <span>Cancelar</span>
                          </button>
                          <button
                            onClick={() => saveEdit(contact.id)}
                            disabled={isUpdating}
                            className="px-3 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 transition-colors"
                          >
                            {isUpdating ? 'Salvando...' : 'Salvar'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            {contact.name && (
                              <div className="flex items-center space-x-2">
                                <User className="w-4 h-4 text-slate-400 shrink-0" />
                                <span
                                  className={`text-sm font-semibold truncate ${
                                    isContactActive ? 'text-slate-900' : 'text-slate-500'
                                  }`}
                                >
                                  {contact.name}
                                </span>
                              </div>
                            )}
                            <div className="flex flex-wrap items-center gap-2">
                              <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span
                                className={`font-mono text-sm ${
                                  isContactActive ? 'text-slate-700' : 'text-slate-500'
                                }`}
                              >
                                {contact.phone}
                              </span>
                              <span
                                className={`text-[10px] font-medium uppercase tracking-wide px-1.5 py-0.5 rounded border ${
                                  isContactActive
                                    ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                                    : 'text-slate-600 bg-slate-200/70 border-slate-300/80'
                                }`}
                              >
                                {isContactActive ? 'No banco' : 'Fora do banco'}
                              </span>
                              {isTriggerContact && (
                                <span className="text-[10px] font-medium uppercase tracking-wide text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                                  Condicional do Agente
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center space-x-1 shrink-0">
                            {isContactActive ? (
                              <button
                                type="button"
                                onClick={() => handleToggleContactActive(contact)}
                                disabled={isTogglingThis}
                                className="flex items-center space-x-1 px-2.5 py-1 rounded-md text-xs font-medium text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 disabled:opacity-50 transition-colors mr-1"
                                title="Remover do banco sem apagar da tela"
                              >
                                <Pause className="w-3 h-3" />
                                <span>{isTogglingThis ? 'Removendo...' : 'Remover do banco'}</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleToggleContactActive(contact)}
                                disabled={isTogglingThis}
                                className="flex items-center space-x-1 px-2.5 py-1 rounded-md text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 transition-colors mr-1"
                                title="Ativar contato novamente no banco"
                              >
                                <Play className="w-3 h-3" />
                                <span>{isTogglingThis ? 'Ativando...' : 'Ativar no banco'}</span>
                              </button>
                            )}

                            <button
                              onClick={() => handleCopy(contact.phone, contact.id)}
                              className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
                              title="Copiar telefone"
                              aria-label="Copiar telefone"
                            >
                              {copiedId === contact.id ? (
                                <Check className="w-4 h-4 text-emerald-600" />
                              ) : (
                                <Copy className="w-4 h-4" />
                              )}
                            </button>

                            <button
                              onClick={() => startEdit(contact)}
                              className="p-1.5 rounded-md text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                              title="Editar contato"
                              aria-label="Editar contato"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>

                            {confirmDeleteId === contact.id ? (
                              <div className="flex items-center space-x-1 bg-red-50 border border-red-200 rounded-md px-2 py-0.5">
                                <button
                                  onClick={() => handleDelete(contact.id)}
                                  className="text-xs font-medium text-red-600 hover:text-red-700"
                                >
                                  Excluir
                                </button>
                                <span className="text-red-300">·</span>
                                <button
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="text-xs text-slate-500 hover:text-slate-700"
                                >
                                  Cancelar
                                </button>
                              </div>
                            ) : (
                              <button
                                onClick={() => setConfirmDeleteId(contact.id)}
                                className="p-1.5 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                                title="Excluir da tela e do banco"
                                aria-label="Excluir da tela e do banco"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>

                        {contact.work_experience && (
                          <div
                            className={`flex items-start space-x-2 border rounded-lg px-3 py-2 text-xs ${
                              isContactActive
                                ? 'bg-slate-50 border-slate-100 text-slate-600'
                                : 'bg-white/70 border-slate-200/80 text-slate-500'
                            }`}
                          >
                            <Briefcase className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                            <p className="whitespace-pre-wrap leading-relaxed">
                              {contact.work_experience}
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
