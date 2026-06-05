/**
 * EmployeeRepository — CRUD access layer for the `employees` table.
 *
 * All Float32Array embeddings are serialised as Base-64-encoded BLOB columns
 * so they round-trip safely through SQLite's text affinity rules while still
 * being stored efficiently as BLOB.
 *
 * Parameterised queries are used throughout to prevent SQL injection.
 */

import { DatabaseManager } from './DatabaseManager';
import { Buffer } from 'buffer';
import { generateUUID } from '../utils/uuid';
import { Logger } from '../utils/Logger';
import { normalizeRows } from './rows';

// ---------------------------------------------------------------------------
// Domain types
// ---------------------------------------------------------------------------

export type EmployeeRole =
  | 'engineer'
  | 'contractor'
  | 'consultant'
  | 'supervisor';

export interface Employee {
  id: string;
  nhaiId: string;
  name: string;
  role: EmployeeRole;
  embedding: Float32Array;
  faceThumbnail?: Uint8Array;
  enrolledAt: number;
  enrolledByDevice: string;
  enrollmentSignature: string;
  isActive: boolean;
  synced: boolean;
  createdAt: number;
}

export interface EnrollmentData {
  nhaiId: string;
  name: string;
  role: EmployeeRole;
  embedding: Float32Array;
  faceThumbnail?: Uint8Array;
  enrolledAt: number;
  enrolledByDevice: string;
  enrollmentSignature: string;
}

// Lightweight projection used during recognition matching.
export interface EmbeddingRecord {
  id: string;
  nhaiId: string;
  name: string;
  embedding: Float32Array;
}

// ---------------------------------------------------------------------------
// Serialisation helpers
// ---------------------------------------------------------------------------

/**
 * Serialise a Float32Array to a Base-64 string suitable for SQLite BLOB
 * storage via op-sqlite's string parameter binding.
 */
function embeddingToBlob(embedding: Float32Array): string {
  return Buffer.from(
    new Uint8Array(embedding.buffer, embedding.byteOffset, embedding.byteLength),
  ).toString('base64');
}

/**
 * Deserialise a Base-64 string back into a Float32Array.
 */
function blobToEmbedding(base64str: string): Float32Array {
  const bytes = Buffer.from(base64str, 'base64');
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

/**
 * Serialise a Uint8Array (e.g. a JPEG thumbnail) to Base-64.
 */
function bytesToBlob(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

/**
 * Deserialise a Base-64 string back into a Uint8Array.
 */
function blobToBytes(base64str: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64str, 'base64'));
}

// ---------------------------------------------------------------------------
// Row → domain mapper
// ---------------------------------------------------------------------------

// op-sqlite returns rows as plain objects with unknown value types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToEmployee(row: Record<string, any>): Employee {
  return {
    id: row.id as string,
    nhaiId: row.nhai_id as string,
    name: row.name as string,
    role: row.role as EmployeeRole,
    embedding: blobToEmbedding(row.embedding as string),
    faceThumbnail:
      row.face_thumbnail != null
        ? blobToBytes(row.face_thumbnail as string)
        : undefined,
    enrolledAt: row.enrolled_at as number,
    enrolledByDevice: row.enrolled_by_device as string,
    enrollmentSignature: row.enrollment_signature as string,
    isActive: (row.is_active as number) === 1,
    synced: (row.synced as number) === 1,
    createdAt: row.created_at as number,
  };
}

// ---------------------------------------------------------------------------
// EmployeeRepository
// ---------------------------------------------------------------------------

export class EmployeeRepository {
  private static instance: EmployeeRepository | null = null;

  private constructor() {}

  static getInstance(): EmployeeRepository {
    if (!EmployeeRepository.instance) {
      EmployeeRepository.instance = new EmployeeRepository();
    }
    return EmployeeRepository.instance;
  }

  // -------------------------------------------------------------------------
  // Write operations
  // -------------------------------------------------------------------------

  /**
   * Persist a new employee record, returning the generated UUID primary key.
   */
  async enrollEmployee(data: EnrollmentData): Promise<string> {
    const db = DatabaseManager.getInstance().getDB();
    const id = generateUUID();

    try {
      db.execute(
        `INSERT INTO employees (
          id, nhai_id, name, role, embedding, face_thumbnail,
          enrolled_at, enrolled_by_device, enrollment_signature,
          is_active, synced
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0);`,
        [
          id,
          data.nhaiId,
          data.name,
          data.role,
          embeddingToBlob(data.embedding),
          data.faceThumbnail != null ? bytesToBlob(data.faceThumbnail) : null,
          data.enrolledAt,
          data.enrolledByDevice,
          data.enrollmentSignature,
        ],
      );

      return id;
    } catch (error) {
      Logger.error('EmployeeRepository', 'enrollEmployee failed', error);
      throw error;
    }
  }

  /**
   * Mark an employee as inactive (soft-delete).
   */
  async deactivateEmployee(id: string): Promise<void> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      db.execute(
        `UPDATE employees SET is_active = 0, synced = 0 WHERE id = ?;`,
        [id],
      );
    } catch (error) {
      Logger.error('EmployeeRepository', 'deactivateEmployee failed', error);
      throw error;
    }
  }

  /**
   * Mark a previously unsynced employee record as successfully synced.
   */
  async markEmployeeSynced(id: string): Promise<void> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      db.execute(`UPDATE employees SET synced = 1 WHERE id = ?;`, [id]);
    } catch (error) {
      Logger.error('EmployeeRepository', 'markEmployeeSynced failed', error);
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // Read operations
  // -------------------------------------------------------------------------

  /**
   * Fetch a single employee by their internal UUID primary key.
   * Returns `null` if not found.
   */
  async getEmployeeById(id: string): Promise<Employee | null> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      const result = db.execute(
        `SELECT * FROM employees WHERE id = ? LIMIT 1;`,
        [id],
      );

      const rows = normalizeRows<Record<string, unknown>>(result.rows);
      if (rows.length === 0) {
        return null;
      }

      return rowToEmployee(rows[0]);
    } catch (error) {
      Logger.error('EmployeeRepository', 'getEmployeeById failed', error);
      throw error;
    }
  }

  /**
   * Fetch a single employee by their NHAI identifier.
   * Returns `null` if not found.
   */
  async getEmployeeByNhaiId(nhaiId: string): Promise<Employee | null> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      const result = db.execute(
        `SELECT * FROM employees WHERE nhai_id = ? LIMIT 1;`,
        [nhaiId],
      );

      const rows = normalizeRows<Record<string, unknown>>(result.rows);
      if (rows.length === 0) {
        return null;
      }

      return rowToEmployee(rows[0]);
    } catch (error) {
      Logger.error('EmployeeRepository', 'getEmployeeByNhaiId failed', error);
      throw error;
    }
  }

  /**
   * Return all employees whose `is_active` flag is set, ordered by name.
   */
  async getAllActiveEmployees(): Promise<Employee[]> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      const result = db.execute(
        `SELECT * FROM employees WHERE is_active = 1 ORDER BY name ASC;`,
      );

      const rows = normalizeRows<Record<string, unknown>>(result.rows);
      return rows.map(rowToEmployee);
    } catch (error) {
      Logger.error('EmployeeRepository', 'getAllActiveEmployees failed', error);
      throw error;
    }
  }

  /**
   * Retrieve only the embedding BLOB for a given employee.
   * Returns `null` if the employee doesn't exist.
   */
  async getEmbeddingForEmployee(id: string): Promise<Float32Array | null> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      const result = db.execute(
        `SELECT embedding FROM employees WHERE id = ? LIMIT 1;`,
        [id],
      );

      const rows = normalizeRows<{ embedding: string }>(result.rows);
      if (rows.length === 0) {
        return null;
      }

      return blobToEmbedding(rows[0].embedding as string);
    } catch (error) {
      Logger.error('EmployeeRepository', 'getEmbeddingForEmployee failed', error);
      throw error;
    }
  }

  /**
   * Return the minimal projection needed for face-recognition matching:
   * id, nhaiId, name, and the embedding vector.  Only active employees are
   * included.
   */
  async getAllEmbeddingsForMatching(): Promise<EmbeddingRecord[]> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      const result = db.execute(
        `SELECT id, nhai_id, name, embedding
         FROM employees
         WHERE is_active = 1
         ORDER BY enrolled_at ASC;`,
      );

      const rows = normalizeRows<Record<string, unknown>>(result.rows);
      return rows.map(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (row: Record<string, any>): EmbeddingRecord => ({
          id: row.id as string,
          nhaiId: row.nhai_id as string,
          name: row.name as string,
          embedding: blobToEmbedding(row.embedding as string),
        }),
      );
    } catch (error) {
      Logger.error('EmployeeRepository', 'getAllEmbeddingsForMatching failed', error);
      throw error;
    }
  }

  /**
   * Return all employee records that have not yet been synced to the backend.
   */
  async getUnsyncedEmployees(): Promise<Employee[]> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      const result = db.execute(
        `SELECT * FROM employees WHERE synced = 0 ORDER BY created_at ASC;`,
      );

      const rows = normalizeRows<Record<string, unknown>>(result.rows);
      return rows.map(rowToEmployee);
    } catch (error) {
      Logger.error('EmployeeRepository', 'getUnsyncedEmployees failed', error);
      throw error;
    }
  }

  /**
   * Return the total number of enrolled (active) employees.
   */
  async getEmployeeCount(): Promise<number> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      const result = db.execute(
        `SELECT COUNT(*) AS cnt FROM employees WHERE is_active = 1;`,
      );

      const rows = normalizeRows<{ cnt: number }>(result.rows);
      if (rows.length === 0) {
        return 0;
      }

      return (rows[0].cnt as number) ?? 0;
    } catch (error) {
      Logger.error('EmployeeRepository', 'getEmployeeCount failed', error);
      throw error;
    }
  }
}

// Convenience singleton export.
export const employeeRepository = EmployeeRepository.getInstance();
