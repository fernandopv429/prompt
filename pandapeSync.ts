const PANDAPE_BASE_URL = 'https://pandape.nexusdevhub.com';
const DIGITS_ONLY_REGEX = /^\d{10,15}$/;
const REQUEST_TIMEOUT_MS = 10_000;

export interface PandapeSyncResult {
  synced: boolean;
  action?: 'created' | 'updated';
  skipped?: boolean;
  error?: string;
}

export interface PandapeCandidatePayload {
  nome: string;
  telefone: string;
  descricao: string;
}

/**
 * Normalizes a Brazilian phone number to digits-only with country code 55
 * (e.g. "(11) 99999-8888" -> "5511999998888").
 */
export function normalizePhoneDigits(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  return digits;
}

export function isPandapeConfigured(): boolean {
  return Boolean(process.env.PANDAPE_API_KEY?.trim());
}

async function patchCandidate(
  apiKey: string,
  targetDigits: string,
  payload: PandapeCandidatePayload
): Promise<Response> {
  if (!DIGITS_ONLY_REGEX.test(targetDigits)) {
    throw new Error('Invalid phone digits for Pandapé ID');
  }
  return fetch(`${PANDAPE_BASE_URL}/candidatos/manual-${targetDigits}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': apiKey,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

async function postCandidate(
  apiKey: string,
  payload: PandapeCandidatePayload
): Promise<Response> {
  return fetch(`${PANDAPE_BASE_URL}/candidatos`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': apiKey,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

/**
 * Syncs a contact to Pandapé without duplicating:
 * - On edit with changed phone, tries PATCH on previous manual-<oldDigits> first.
 * - Otherwise tries PATCH on manual-<digits>; if 404 (not found), inserts via POST.
 * - If POST returns 409 (conflict/already exists), falls back to PATCH.
 */
export async function syncContactToPandape(params: {
  name: string;
  phone: string;
  phoneDigits: string;
  workExperience: string;
  previousPhoneDigits?: string;
}): Promise<PandapeSyncResult> {
  const apiKey = process.env.PANDAPE_API_KEY?.trim();
  if (!apiKey) {
    return {
      synced: false,
      skipped: true,
      error: 'PANDAPE_API_KEY não configurada no servidor.',
    };
  }

  if (!DIGITS_ONLY_REGEX.test(params.phoneDigits)) {
    return {
      synced: false,
      error: 'Número de telefone inválido para sincronização.',
    };
  }

  const payload: PandapeCandidatePayload = {
    nome: params.name.trim() || params.phone.trim(),
    telefone: params.phoneDigits,
    descricao: params.workExperience.trim(),
  };

  try {
    // If editing an existing contact whose phone number changed, try updating the old ID first
    if (
      params.previousPhoneDigits &&
      params.previousPhoneDigits !== params.phoneDigits &&
      DIGITS_ONLY_REGEX.test(params.previousPhoneDigits)
    ) {
      const oldPatchRes = await patchCandidate(apiKey, params.previousPhoneDigits, payload);
      if (oldPatchRes.ok) {
        return { synced: true, action: 'updated' };
      }
      if (oldPatchRes.status !== 404) {
        return {
          synced: false,
          error: `Pandapé retornou status ${oldPatchRes.status} ao atualizar contato.`,
        };
      }
    }

    // Try PATCH by deterministic ID manual-<digits> first to prevent duplicates
    const patchRes = await patchCandidate(apiKey, params.phoneDigits, payload);
    if (patchRes.ok) {
      return { synced: true, action: 'updated' };
    }

    if (patchRes.status !== 404) {
      return {
        synced: false,
        error: `Pandapé retornou status ${patchRes.status} ao atualizar contato.`,
      };
    }

    // Not found -> insert via POST
    const postRes = await postCandidate(apiKey, payload);
    if (postRes.ok) {
      return { synced: true, action: 'created' };
    }

    // Race-condition safety: if created concurrently (409), retry PATCH once
    if (postRes.status === 409) {
      const retryPatchRes = await patchCandidate(apiKey, params.phoneDigits, payload);
      if (retryPatchRes.ok) {
        return { synced: true, action: 'updated' };
      }
    }

    return {
      synced: false,
      error: `Pandapé retornou status ${postRes.status} ao inserir contato.`,
    };
  } catch (err) {
    console.error('Pandapé sync error:', err);
    return {
      synced: false,
      error: 'Não foi possível conectar ao servidor Pandapé.',
    };
  }
}
