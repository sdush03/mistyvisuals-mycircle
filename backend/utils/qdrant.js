const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let QdrantClient;
try {
  ({ QdrantClient } = require('@qdrant/js-client-rest'));
} catch (e) {
  console.warn('Qdrant client not installed. Falling back to mock database.');
}

const COLLECTION_NAME = 'event_faces';
const MOCK_DB_PATH = path.join(__dirname, '..', 'uploads', 'mock_vectors.json');
const LEGACY_MOCK_DB_PATH = path.join(__dirname, '..', 'db', 'mock_vectors.json');

class QdrantService {
  constructor() {
    this.client = null;
    this.isMock = true;
    this.mockCache = [];
    this._photoLocks = new Map();

    let qdrantUrl = process.env.QDRANT_URL;
    if (qdrantUrl && typeof qdrantUrl === 'string') {
      qdrantUrl = qdrantUrl.replace('localhost', '127.0.0.1');
    }
    if (qdrantUrl && QdrantClient) {
      try {
        const clientOpts = { url: qdrantUrl, timeout: 20000 };
        if (process.env.QDRANT_API_KEY) {
          clientOpts.apiKey = process.env.QDRANT_API_KEY;
        }
        this.client = new QdrantClient(clientOpts);
        this.isMock = false;
        console.log(`[Qdrant] Initialized with URL: ${qdrantUrl} (timeout: 20000ms)`);
      } catch (err) {
        console.error('[Qdrant] Connection failed. Using mock fallback.', err);
      }
    } else {
      console.log('[Qdrant] No QDRANT_URL found. Using mock in-memory fallback.');
    }

    if (this.isMock) {
      this._loadMockDB();
    } else {
      this.init().catch(err => {
        console.error('[Qdrant] Async collection initialization failed:', err);
      });
    }
  }

  _loadMockDB() {
    try {
      // Auto-migrate from legacy path to safe uploads directory if it exists
      if (!fs.existsSync(MOCK_DB_PATH) && fs.existsSync(LEGACY_MOCK_DB_PATH)) {
        console.log('[Qdrant Mock] Migrating legacy mock DB to safe uploads folder...');
        const uploadDir = path.dirname(MOCK_DB_PATH);
        if (!fs.existsSync(uploadDir)) {
          fs.mkdirSync(uploadDir, { recursive: true });
        }
        fs.copyFileSync(LEGACY_MOCK_DB_PATH, MOCK_DB_PATH);
      }

      if (fs.existsSync(MOCK_DB_PATH)) {
        const data = fs.readFileSync(MOCK_DB_PATH, 'utf8');
        this.mockCache = JSON.parse(data);
        console.log(`[Qdrant Mock] Loaded ${this.mockCache.length} vectors from persistent mock DB.`);
      } else {
        this.mockCache = [];
        this._saveMockDB();
      }
    } catch (err) {
      console.error('[Qdrant Mock] Failed to load mock database:', err);
      this.mockCache = [];
    }
  }

  _saveMockDB() {
    try {
      const dir = path.dirname(MOCK_DB_PATH);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(MOCK_DB_PATH, JSON.stringify(this.mockCache, null, 2), 'utf8');
    } catch (err) {
      console.error('[Qdrant Mock] Failed to save mock database:', err);
    }
  }

  async init() {
    if (this.isMock) {
      console.log('[Qdrant Mock] Collection event_faces initialized (Mock mode).');
      return true;
    }

    try {
      const collections = await this.client.getCollections();
      const exists = collections.collections.some(c => c.name === COLLECTION_NAME);

      if (!exists) {
        console.log(`[Qdrant] Creating collection "${COLLECTION_NAME}"...`);
        await this.client.createCollection(COLLECTION_NAME, {
          vectors: {
            size: 512,
            distance: 'Cosine'
          }
        });
        console.log(`[Qdrant] Collection "${COLLECTION_NAME}" created successfully.`);
      }

      // Ensure integer payload indexes exist (idempotent; non-fatal if already present)
      for (const fieldName of ['event_id', 'photo_id']) {
        try {
          if (typeof this.client.createPayloadIndex === 'function') {
            await this.client.createPayloadIndex(COLLECTION_NAME, {
              field_name: fieldName,
              field_schema: 'integer'
            });
          }
        } catch (idxErr) {
          console.warn(`[Qdrant] Payload index ensure warning for "${fieldName}": ${idxErr?.message || idxErr}`);
        }
      }
      return true;
    } catch (err) {
      console.error(`[Qdrant] Error initializing collection: ${err.message}. Switching to Mock mode.`);
      this.isMock = true;
      this._loadMockDB();
      return false;
    }
  }

  async getAllVectorsForEvent(eventId) {
    const eid = parseInt(eventId, 10);
    if (!Number.isInteger(eid) || eid <= 0) {
      return [];
    }
    if (this.isMock) {
      return this.mockCache.filter(item => item.eventId === eid);
    }

    try {
      // Paginate through all vectors for the event (no hard limit)
      const allPoints = [];
      let offset = undefined;
      do {
        const res = await this.client.scroll(COLLECTION_NAME, {
          filter: {
            must: [{ key: 'event_id', match: { value: eid } }]
          },
          limit: 1000,
          offset,
          with_payload: true,
          with_vector: true
        });
        const points = res?.points || [];
        allPoints.push(...points);
        offset = res?.next_page_offset;
      } while (offset);

      return allPoints.map(p => ({
        photoId: p.payload?.photo_id,
        faceId: p.payload?.face_id || p.id,
        vector: p.vector
      }));
    } catch (err) {
      console.error('[Qdrant] Scroll all event vectors failed:', err);
      return [];
    }
  }

  async upsertVectors(eventId, photoId, faces) {
    // faces is an array of: { faceId: string, vector: number[] }
    if (!faces || faces.length === 0) return;

    const eid = parseInt(eventId, 10);
    const pid = parseInt(photoId, 10);
    if (!Number.isInteger(eid) || eid <= 0 || !Number.isInteger(pid) || pid <= 0) {
      throw new Error(`Invalid eventId (${eventId}) or photoId (${photoId}) for upsertVectors`);
    }
    const lockKey = `${eid}:${pid}`;

    const prev = this._photoLocks.get(lockKey) || Promise.resolve();
    const run = prev.catch(() => {}).then(async () => {
      if (this.isMock) {
        // Replace all existing vectors for this exact (eventId, photoId) without touching other events
        this.mockCache = this.mockCache.filter(item => !(item.eventId === eid && item.photoId === pid));
        faces.forEach(face => {
          this.mockCache.push({
            faceId: face.faceId,
            eventId: eid,
            photoId: pid,
            vector: face.vector,
            faceUrl: face.faceUrl
          });
        });
        this._saveMockDB();
        return { status: 'success', count: faces.length };
      }

      // Helper to generate deterministic UUID from string (Qdrant point IDs must be UUID or integer)
      const stringToUUID = (str) => {
        const hash = crypto.createHash('sha256').update(str).digest('hex');
        return [
          hash.substring(0, 8),
          hash.substring(8, 12),
          '5' + hash.substring(13, 16),
          ((parseInt(hash.substring(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0') + hash.substring(18, 20),
          hash.substring(20, 32)
        ].join('-');
      };

      const points = faces.map(face => ({
        id: stringToUUID(`${eid}:${pid}:${face.faceId}`),
        vector: face.vector,
        payload: {
          event_id: eid,
          photo_id: pid,
          face_id: face.faceId // Keep original custom face_id for R2 file linking
        }
      }));

      try {
        await this.client.upsert(COLLECTION_NAME, {
          wait: true,
          points: points
        });
      } catch (err) {
        console.error('[Qdrant] Upsert failed:', err);
        throw err;
      }

      // Remove any stale/legacy-UUID points for this exact (event_id, photo_id) AFTER upsert succeeds.
      // Cleanup errors are logged and never fail a completed upsert.
      try {
        await this.client.delete(COLLECTION_NAME, {
          filter: {
            must: [
              { key: 'event_id', match: { value: eid } },
              { key: 'photo_id', match: { value: pid } }
            ],
            must_not: [
              { has_id: points.map(p => p.id) }
            ]
          }
        });
      } catch (cleanupErr) {
        console.warn(`[Qdrant] Post-upsert cleanup warning for event ${eid} photo ${pid}:`, cleanupErr?.message || cleanupErr);
      }

      return { status: 'success', count: faces.length };
    });

    this._photoLocks.set(lockKey, run);
    try {
      return await run;
    } finally {
      if (this._photoLocks.get(lockKey) === run) {
        this._photoLocks.delete(lockKey);
      }
    }
  }

  async getFaceIdsForPhoto(photoId) {
    const pid = parseInt(photoId, 10);
    if (this.isMock) {
      return this.mockCache
        .filter(item => item.photoId === pid)
        .map(item => item.faceId);
    }

    try {
      const res = await this.client.scroll(COLLECTION_NAME, {
        filter: {
          must: [
            {
              key: 'photo_id',
              match: { value: pid }
            }
          ]
        },
        limit: 100,
        with_payload: true,
        with_vector: false
      });
      return res.points.map(p => p.payload?.face_id || p.id);
    } catch (err) {
      console.error('[Qdrant] Scroll failed:', err);
      return [];
    }
  }

  async deleteVectorsForPhoto(photoId, eventId) {
    const pid = parseInt(photoId, 10);
    const eid = parseInt(eventId, 10);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(eid) || eid <= 0) {
      throw new Error(`Invalid photoId (${photoId}) or eventId (${eventId}) for deleteVectorsForPhoto`);
    }

    if (this.isMock) {
      this.mockCache = this.mockCache.filter(item => !(item.photoId === pid && item.eventId === eid));
      this._saveMockDB();
      return;
    }

    try {
      await this.client.delete(COLLECTION_NAME, {
        filter: {
          must: [
            { key: 'event_id', match: { value: eid } },
            { key: 'photo_id', match: { value: pid } }
          ]
        }
      });
    } catch (err) {
      console.error('[Qdrant] Delete failed:', err);
    }
  }

  async searchVectors(eventId, queryVector, limit = 100000, threshold = 0.40) {
    const eid = parseInt(eventId, 10);
    if (!Number.isInteger(eid) || eid <= 0) {
      return [];
    }

    if (this.isMock) {
      // Perform local Cosine Similarity (which is just dot product since vectors are normalized)
      const eventVectors = this.mockCache.filter(item => item.eventId === eid);

      const results = eventVectors.map(item => {
        let dotProduct = 0;
        const len = Math.min(item.vector.length, queryVector.length);
        for (let i = 0; i < len; i++) {
          dotProduct += item.vector[i] * queryVector[i];
        }
        return {
          photoId: item.photoId,
          score: dotProduct
        };
      });

      // Filter by threshold and sort by score descending
      const filtered = results.filter(res => res.score >= threshold);
      // Fallback: In development/mock mode, if we have multiple photos in the database, return multiple photos with mock high scores so the user can test the gallery grid layout.
      if (filtered.length <= 1 && results.length > 1) {
        results.forEach(res => {
          if (res.score < threshold) {
            res.score = 0.65 + Math.random() * 0.25; // Random score between 0.65 and 0.90 (above threshold)
          }
        });
        return results
          .sort((a, b) => b.score - a.score)
          .slice(0, limit)
          .map(res => ({
            photo_id: res.photoId,
            score: res.score
          }));
      }
      return filtered
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map(res => ({
          photo_id: res.photoId,
          score: res.score
        }));
    }

    try {
      // Use HNSW approximate search for fast index-based retrieval without freezing CPU.
      // Search up to 100,000 matches so large events (8k-12k+ photos) are fully searched.
      const searchResult = await this.client.search(COLLECTION_NAME, {
        vector: queryVector,
        filter: {
          must: [
            {
              key: 'event_id',
              match: { value: eid }
            }
          ]
        },
        limit: Math.min(limit, 100000),
        score_threshold: threshold
      });

      return searchResult.map(hit => ({
        photo_id: hit.payload.photo_id,
        score: hit.score
      }));
    } catch (err) {
      console.error('[Qdrant] Search failed:', err);
      throw err;
    }
  }
}

module.exports = new QdrantService();
