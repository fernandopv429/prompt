import type { Pool } from 'pg';
import {
  normalizePhoneDigits,
  syncContactToPandape,
  type PandapeSyncResult,
} from './pandapeSync';

export const AGENT_TRIGGER_PHONE_DIGITS = normalizePhoneDigits(
  process.env.AGENT_TRIGGER_PHONE?.trim() || '5511942029143'
);

export const AGENT_TRIGGER_LOCAL_DIGITS = AGENT_TRIGGER_PHONE_DIGITS.startsWith('55')
  ? AGENT_TRIGGER_PHONE_DIGITS.slice(2)
  : AGENT_TRIGGER_PHONE_DIGITS;

export const AGENT_TRIGGER_DISPLAY_PHONE =
  AGENT_TRIGGER_LOCAL_DIGITS.length === 11
    ? `(${AGENT_TRIGGER_LOCAL_DIGITS.slice(0, 2)}) ${AGENT_TRIGGER_LOCAL_DIGITS.slice(2, 7)}-${AGENT_TRIGGER_LOCAL_DIGITS.slice(7)}`
    : AGENT_TRIGGER_PHONE_DIGITS;

export interface AgentControlState {
  triggerPhoneDigits: string;
  triggerDisplayPhone: string;
  triggerPresent: boolean;
  totalContacts: number;
  otherContactsCount: number;
  agentActiveForAll: boolean;
}

export interface ContactRow {
  id: string;
  name: string;
  phone: string;
  phone_digits: string;
  work_experience: string;
  created_at: string;
  updated_at: string;
}

export function formatPhoneDisplayFromDigits(phoneDigits: string): string {
  const local = phoneDigits.startsWith('55') && phoneDigits.length >= 12 ? phoneDigits.slice(2) : phoneDigits;
  if (local.length === 11) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  }
  if (local.length === 10) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
  }
  return phoneDigits;
}

export async function getAgentControlState(queryable: {
  query: Pool['query'];
}): Promise<AgentControlState> {
  const result = await queryable.query(
    `SELECT
       COUNT(*)::int AS total_contacts,
       COUNT(*) FILTER (
         WHERE phone_digits = $1
            OR regexp_replace(phone, '\\D', '', 'g') IN ($1, $2)
       )::int AS trigger_count
     FROM editor_contacts`,
    [AGENT_TRIGGER_PHONE_DIGITS, AGENT_TRIGGER_LOCAL_DIGITS]
  );

  const totalContacts: number = result.rows[0]?.total_contacts ?? 0;
  const triggerCount: number = result.rows[0]?.trigger_count ?? 0;
  const triggerPresent = triggerCount > 0;
  const otherContactsCount = Math.max(0, totalContacts - triggerCount);

  return {
    triggerPhoneDigits: AGENT_TRIGGER_PHONE_DIGITS,
    triggerDisplayPhone: AGENT_TRIGGER_DISPLAY_PHONE,
    triggerPresent,
    totalContacts,
    otherContactsCount,
    agentActiveForAll: totalContacts === 0,
  };
}

export async function setAgentActive(pool: Pool, active: boolean): Promise<AgentControlState> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [AGENT_TRIGGER_PHONE_DIGITS]);

    if (active) {
      await client.query(
        `DELETE FROM editor_contacts
         WHERE phone_digits = $1
            OR regexp_replace(phone, '\\D', '', 'g') IN ($1, $2)`,
        [AGENT_TRIGGER_PHONE_DIGITS, AGENT_TRIGGER_LOCAL_DIGITS]
      );
    } else {
      const existing = await client.query(
        `SELECT id FROM editor_contacts
         WHERE phone_digits = $1
            OR regexp_replace(phone, '\\D', '', 'g') IN ($1, $2)
         LIMIT 1`,
        [AGENT_TRIGGER_PHONE_DIGITS, AGENT_TRIGGER_LOCAL_DIGITS]
      );

      if (existing.rows.length === 0) {
        await client.query(
          `INSERT INTO editor_contacts (name, phone, phone_digits, work_experience)
           VALUES ($1, $2, $3, '')`,
          ['Fernando', AGENT_TRIGGER_DISPLAY_PHONE, AGENT_TRIGGER_PHONE_DIGITS]
        );
      }
    }

    const state = await getAgentControlState(client);
    await client.query('COMMIT');
    return state;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function upsertContactWithSync(
  pool: Pool,
  params: {
    name: string;
    phone: string;
    phoneDigits: string;
    workExperience: string;
  }
): Promise<{
  contact: ContactRow;
  alreadyExisted: boolean;
  pandape: PandapeSyncResult;
}> {
  const client = await pool.connect();
  let savedContact: ContactRow;
  let alreadyExisted = false;

  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [params.phoneDigits]);

    const existing = await client.query(
      'SELECT id FROM editor_contacts WHERE phone_digits = $1 ORDER BY updated_at DESC LIMIT 1',
      [params.phoneDigits]
    );

    if (existing.rows.length > 0) {
      alreadyExisted = true;
      const updated = await client.query(
        `UPDATE editor_contacts
         SET name = $1, phone = $2, phone_digits = $3, work_experience = $4, updated_at = CURRENT_TIMESTAMP
         WHERE id = $5
         RETURNING id, name, phone, phone_digits, work_experience, created_at, updated_at`,
        [params.name, params.phone, params.phoneDigits, params.workExperience, existing.rows[0].id]
      );
      savedContact = updated.rows[0] as ContactRow;
    } else {
      const inserted = await client.query(
        `INSERT INTO editor_contacts (name, phone, phone_digits, work_experience)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, phone, phone_digits, work_experience, created_at, updated_at`,
        [params.name, params.phone, params.phoneDigits, params.workExperience]
      );
      savedContact = inserted.rows[0] as ContactRow;
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  const pandape = await syncContactToPandape({
    name: savedContact.name,
    phone: savedContact.phone,
    phoneDigits: params.phoneDigits,
    workExperience: savedContact.work_experience,
  });

  return { contact: savedContact, alreadyExisted, pandape };
}
