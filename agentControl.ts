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
  is_active: boolean;
}

export function formatPhoneDisplayFromDigits(phoneDigits: string): string {
  const local =
    phoneDigits.startsWith('55') && phoneDigits.length >= 12 ? phoneDigits.slice(2) : phoneDigits;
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
      await client.query(
        `DELETE FROM editor_contacts_archive
         WHERE phone_digits = $1
            OR regexp_replace(phone, '\\D', '', 'g') IN ($1, $2)`,
        [AGENT_TRIGGER_PHONE_DIGITS, AGENT_TRIGGER_LOCAL_DIGITS]
      );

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

    // Remove any archived copy of this phone so it becomes active without duplicates
    const archived = await client.query(
      'DELETE FROM editor_contacts_archive WHERE phone_digits = $1 RETURNING id',
      [params.phoneDigits]
    );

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
         RETURNING id, name, phone, phone_digits, work_experience, created_at, updated_at, true AS is_active`,
        [params.name, params.phone, params.phoneDigits, params.workExperience, existing.rows[0].id]
      );
      savedContact = updated.rows[0] as ContactRow;
    } else if (archived.rows.length > 0) {
      alreadyExisted = true;
      const inserted = await client.query(
        `INSERT INTO editor_contacts (id, name, phone, phone_digits, work_experience)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, phone, phone_digits, work_experience, created_at, updated_at, true AS is_active`,
        [archived.rows[0].id, params.name, params.phone, params.phoneDigits, params.workExperience]
      );
      savedContact = inserted.rows[0] as ContactRow;
    } else {
      const inserted = await client.query(
        `INSERT INTO editor_contacts (name, phone, phone_digits, work_experience)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, phone, phone_digits, work_experience, created_at, updated_at, true AS is_active`,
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

/**
 * Moves a contact between editor_contacts (active in DB) and editor_contacts_archive
 * (kept on screen so it can be reactivated later without being in editor_contacts).
 */
export async function setContactDatabaseActive(
  pool: Pool,
  contactId: string,
  active: boolean
): Promise<{ contact: ContactRow; pandape?: PandapeSyncResult } | null> {
  const client = await pool.connect();
  let movedContact: ContactRow | null = null;

  try {
    await client.query('BEGIN');

    if (active) {
      const activeRow = await client.query(
        `SELECT id, name, phone, phone_digits, work_experience, created_at, updated_at, true AS is_active
         FROM editor_contacts WHERE id = $1`,
        [contactId]
      );
      if (activeRow.rows.length > 0) {
        await client.query('COMMIT');
        return { contact: activeRow.rows[0] as ContactRow };
      }

      const archivedRow = await client.query(
        `SELECT id, name, phone, phone_digits, work_experience, created_at, updated_at
         FROM editor_contacts_archive WHERE id = $1`,
        [contactId]
      );
      if (archivedRow.rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }

      const row = archivedRow.rows[0];
      const phoneDigits = row.phone_digits || normalizePhoneDigits(row.phone);
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [phoneDigits]);

      const existingActive = await client.query(
        'SELECT id FROM editor_contacts WHERE phone_digits = $1 LIMIT 1',
        [phoneDigits]
      );

      if (existingActive.rows.length > 0) {
        const updated = await client.query(
          `UPDATE editor_contacts
           SET name = $1, phone = $2, phone_digits = $3, work_experience = $4, updated_at = CURRENT_TIMESTAMP
           WHERE id = $5
           RETURNING id, name, phone, phone_digits, work_experience, created_at, updated_at, true AS is_active`,
          [row.name, row.phone, phoneDigits, row.work_experience, existingActive.rows[0].id]
        );
        movedContact = updated.rows[0] as ContactRow;
      } else {
        const inserted = await client.query(
          `INSERT INTO editor_contacts (id, name, phone, phone_digits, work_experience, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
           RETURNING id, name, phone, phone_digits, work_experience, created_at, updated_at, true AS is_active`,
          [row.id, row.name, row.phone, phoneDigits, row.work_experience, row.created_at]
        );
        movedContact = inserted.rows[0] as ContactRow;
      }

      await client.query('DELETE FROM editor_contacts_archive WHERE id = $1', [contactId]);
      await client.query('COMMIT');
    } else {
      const archivedRow = await client.query(
        `SELECT id, name, phone, phone_digits, work_experience, created_at, updated_at, false AS is_active
         FROM editor_contacts_archive WHERE id = $1`,
        [contactId]
      );
      if (archivedRow.rows.length > 0) {
        await client.query('COMMIT');
        return { contact: archivedRow.rows[0] as ContactRow };
      }

      const activeRow = await client.query(
        `SELECT id, name, phone, phone_digits, work_experience, created_at, updated_at
         FROM editor_contacts WHERE id = $1`,
        [contactId]
      );
      if (activeRow.rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }

      const row = activeRow.rows[0];
      const phoneDigits = row.phone_digits || normalizePhoneDigits(row.phone);
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [phoneDigits]);

      await client.query('DELETE FROM editor_contacts_archive WHERE phone_digits = $1', [
        phoneDigits,
      ]);

      const archived = await client.query(
        `INSERT INTO editor_contacts_archive (id, name, phone, phone_digits, work_experience, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
         RETURNING id, name, phone, phone_digits, work_experience, created_at, updated_at, false AS is_active`,
        [row.id, row.name, row.phone, phoneDigits, row.work_experience, row.created_at]
      );
      await client.query('DELETE FROM editor_contacts WHERE id = $1', [contactId]);

      movedContact = archived.rows[0] as ContactRow;
      await client.query('COMMIT');
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  if (active && movedContact && movedContact.phone_digits !== AGENT_TRIGGER_PHONE_DIGITS) {
    const pandape = await syncContactToPandape({
      name: movedContact.name,
      phone: movedContact.phone,
      phoneDigits: movedContact.phone_digits,
      workExperience: movedContact.work_experience,
    });
    return { contact: movedContact, pandape };
  }

  return movedContact ? { contact: movedContact } : null;
}
