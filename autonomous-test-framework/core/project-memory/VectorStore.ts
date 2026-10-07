'use strict';

/**
 * @fileoverview Vector Storage Engine for the ARIA Framework.
 * Uses LanceDB (embedded) for semantic memory storage and retrieval.
 *
 * @module VectorStore
 * @version 1.0.0
 */

import * as lancedb from 'vectordb';
import * as path from 'path';
import * as fs from 'fs';
import { FRAMEWORK_CONFIG } from '../../config/framework.config';
import { STATE_DIR_ENV, statePath } from '../state-manager/statePaths';
import { llmClient } from '../llm/LLMClient';
import { Logger } from '../logger/Logger';

const logger = new Logger('VectorStore');
const TABLE_NAME = 'memory_records';
/** Row that only exists while the table is created, to give it its schema. */
const SCHEMA_ROW_ID = 'schema_init';

export class VectorStore {
  private _db: lancedb.Connection | null;
  private _table: lancedb.Table | null;
  private _dbPath: string;
  private _initialized: boolean;

  constructor() {
    this._db = null;
    this._table = null;
    // A redirected state directory (tests, a second installation) takes the vector store with it
    this._dbPath = process.env[STATE_DIR_ENV]
      ? statePath('lancedb')
      : path.resolve((FRAMEWORK_CONFIG as any).vectorDbPath || './.state/lancedb');
    this._initialized = false;
  }

  /**
   * Initializes the vector database and ensures the table exists.
   */
  async initialize(): Promise<void> {
    if (this._initialized) return;

    try {
      if (!fs.existsSync(this._dbPath)) {
        fs.mkdirSync(this._dbPath, { recursive: true });
      }

      this._db = await lancedb.connect(this._dbPath);
      
      const tableNames = await this._db.tableNames();
      if (!tableNames.includes(TABLE_NAME)) {
        this._table = await this._createTable(this._db);
      } else {
        this._table = await this._db.openTable(TABLE_NAME);
        await this._assertDimensions(this._table);
      }

      this._initialized = true;
      logger.info('VectorStore initialized', { path: this._dbPath });
    } catch (error: any) {
      logger.error('Failed to initialize VectorStore', { error: error.message });
      throw error;
    }
  }

  /**
   * Creates the empty table. The schema comes from one row, which is removed again: left in place, its zero vector
   * would take a slot among the nearest records of every search.
   */
  private async _createTable(db: lancedb.Connection): Promise<lancedb.Table> {
    const { dimensions } = FRAMEWORK_CONFIG.llm.embedding;
    logger.info('Creating new Vector DB table', { table: TABLE_NAME, dimensions });
    const table = await db.createTable(TABLE_NAME, [{
      id: SCHEMA_ROW_ID,
      vector: Array(dimensions).fill(0),
      text: 'initialization',
      type: 'system',
      metadata: JSON.stringify({}),
      timestamp: new Date().toISOString(),
    }]);
    await table.delete(`id = '${SCHEMA_ROW_ID}'`);
    return table;
  }

  /**
   * Vectors of another length come from another embedding model and cannot be compared with new ones.
   * @throws {Error} When the stored vectors do not have the configured length
   */
  private async _assertDimensions(table: lancedb.Table): Promise<void> {
    const { dimensions } = FRAMEWORK_CONFIG.llm.embedding;
    const schema: any = await (table as any).schema;
    const stored = schema?.fields?.find((field: any) => field.name === 'vector')?.type?.listSize;
    if (stored !== undefined && stored !== dimensions) {
      throw new Error(`The vector store holds ${stored}-dimension vectors but the embedding model produces ${dimensions}. `
        + 'Run "npm run memory:reset-vectors" to clear it.');
    }
  }

  /**
   * Removes every record and recreates the empty table for the configured embedding model.
   * @returns {Promise<number>} Records removed
   */
  async reset(): Promise<number> {
    if (!fs.existsSync(this._dbPath)) fs.mkdirSync(this._dbPath, { recursive: true });
    const db = await lancedb.connect(this._dbPath);
    let removed = 0;
    if ((await db.tableNames()).includes(TABLE_NAME)) {
      removed = await (await db.openTable(TABLE_NAME)).countRows(`id != '${SCHEMA_ROW_ID}'`);
      await db.dropTable(TABLE_NAME);
    }
    this._db = db;
    this._table = await this._createTable(db);
    this._initialized = true;
    logger.info('Vector DB reset', { path: this._dbPath, removed });
    return removed;
  }

  /**
   * Adds a text record to the vector database, replacing the record that already has this id.
   * @param {string} id - Unique identifier.
   * @param {string} text - Text to embed and store.
   * @param {string} type - Category (e.g., 'failure', 'healing', 'rule').
   * @param {Object} metadata - Additional context.
   * @returns {Promise<boolean>} Whether the record was stored
   */
  async addRecord(id: string, text: string, type: string, metadata: Record<string, any> = {}): Promise<boolean> {
    try {
      if (!this._initialized) await this.initialize();
      if (!this._table) return false;
      const vector = await llmClient.createEmbedding(text);
      await this._table.delete(`id = '${String(id).replace(/'/g, "''")}'`);
      const record = {
        id,
        vector,
        text,
        type,
        metadata: JSON.stringify(metadata),
        timestamp: new Date().toISOString()
      };

      await this._table.add([record]);
      logger.info('Record added to Vector DB', { id, type });
      return true;
    } catch (error: any) {
      logger.error('Failed to add record to Vector DB', { id, error: error.message });
      return false;
    }
  }

  /**
   * Performs a semantic similarity search.
   * @param {string} queryText - The text to search for.
   * @param {number} [limit=3] - Max results to return.
   * @param {string} [type] - Optional filter by type.
   * @returns {Promise<Array>} List of similar records.
   */
  async search(queryText: string, limit: number = 3, type: string | null = null): Promise<any[]> {
    if (!this._initialized) await this.initialize();
    if (!this._table) return [];

    try {
      const queryVector = await llmClient.createEmbedding(queryText);
      let queryBuilder = this._table.search(queryVector).limit(limit);
      
      if (type) {
        // Sanitize to prevent SQL injection — only allow safe characters
        const safeType = type.replace(/[^a-zA-Z0-9_\-]/g, '');
        queryBuilder = queryBuilder.where(`type = '${safeType}'`);
      }

      const results = await queryBuilder.execute();
      
      return results.map((r: any) => ({
        id: r.id,
        text: r.text,
        type: r.type,
        metadata: JSON.parse(r.metadata),
        score: (r as any)._distance, // Squared L2 distance (lower is better)
        // Embeddings are unit vectors, so squared L2 distance d and cosine similarity s satisfy d = 2 - 2s
        similarity: 1 - (r as any)._distance / 2,
      })).filter((r: any) => r.id !== SCHEMA_ROW_ID);

    } catch (error: any) {
      logger.error('Vector search failed', { error: error.message });
      return [];
    }
  }
}

export const vectorStore = new VectorStore();

