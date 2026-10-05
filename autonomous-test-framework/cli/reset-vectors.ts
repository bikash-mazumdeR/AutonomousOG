'use strict';

/**
 * @fileoverview Clears the vector store (.state/lancedb) and recreates its empty table for the configured embedding
 * model. Needed after the embedding model or its dimensions change: vectors of different models cannot be compared.
 * Project memory (memory.json) and pipeline state (SQLite) are not touched.
 *
 * Usage: npm run memory:reset-vectors
 */

import 'dotenv/config';
import { FRAMEWORK_CONFIG } from '../config/framework.config';
import { vectorStore } from '../core/project-memory/VectorStore';

vectorStore.reset()
  .then((removed) => {
    // eslint-disable-next-line no-console -- CLI output
    console.log(`Vector store cleared: ${removed} record(s) removed; empty ${FRAMEWORK_CONFIG.llm.embedding.dimensions}-dimension table created.`);
    process.exit(0);
  })
  .catch((err: Error) => {
    // eslint-disable-next-line no-console -- CLI output
    console.error(`Vector store reset failed: ${err.message}`);
    process.exit(1);
  });
