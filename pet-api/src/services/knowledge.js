// ======================================================
// 寵物健康知識庫（RAG 檢索）
//
// 流程：問題 → Gemini embedding（RETRIEVAL_QUERY）→ pgvector 餘弦距離檢索
//       → 取前幾段相關知識 → 放進健康諮詢的 prompt。
//
// 設計重點：
//   1. 與聊天模型完全分開（聊天用 Groq，向量用 Gemini embedding），
//      所以隊友更換聊天模型或 API key，不會影響知識庫。
//   2. 檢索失敗一律回傳 []，聊天照常運作（降級為原本流程）。
//   3. 向量維度固定 768，必須與 kb_chunks.embedding vector(768) 一致。
//      768 維不是 API 預先正規化的，所以寫入與查詢前都自己做 L2 正規化。
//
// 可用環境變數（都有預設值）：
//   GEMINI_API_KEY          既有
//   GEMINI_EMBEDDING_MODEL  預設 gemini-embedding-001
//   KB_ENABLED              設成 false 可整個關閉檢索
//   KB_HYBRID_ENABLED       設成 true 啟用混合檢索，預設 false（待驗證後再開）
//   KB_TOP_K                最多放進 prompt 的知識段數，預設 4
//   KB_MAX_DISTANCE         餘弦距離上限，預設 0.33。
//                           依 22 題實測：相關題第 1 名最大 0.279；
//                           「與寵物有關但知識庫沒有」的題目第 1 名為 0.357～0.399；
//                           完全無關的題目為 0.456 以上。0.33 落在 0.279 與 0.357 之間。
//                           寧可漏掉（退回沒有檢索的原本流程），也不要把不相關的資料塞進 prompt。
//   KB_RELATIVE_MARGIN      只保留「距離不超過第 1 名 + 此值」的段落，預設 0.07。
//                           實測相關與不相關段落的距離很接近（常差不到 0.1），
//                           只靠上限濾不掉同主題旁邊的雜訊，所以再加相對門檻。
//   KB_KEYWORD_MAX_DISTANCE  關鍵字撈回的語意距離上限，預設 0.40（比 0.33 寬，
//                           但仍擋掉完全不相干的內容）。
//
// 混合檢索（KB_HYBRID_ENABLED=true）說明：
//   中文沒有空格，pg_trgm 的 word_similarity 對長句容易失靈，所以改用
//   STRPOS 子串比對 + IDF 加權：把問題切成 2～4 字 n-gram，出現在超過
//   25% 文件裡的通用詞（貓咪、狗狗、可以…）直接丟棄，稀疏詞（葡萄、
//   尿不出來…）給高權重。再與向量結果做 chunk 級 RRF 融合，最後才按
//   document 去重（保留真正命中的那個切片）。不需要安裝 pg_trgm。
// ======================================================

const { GoogleGenAI } = require('@google/genai')
const pool = require('../db')

const EMBEDDING_MODEL =
  process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-001'
const EMBEDDING_DIM = 768

const DEFAULTS = {
  topK: 4,
  maxDistance: 0.33,
  relativeMargin: 0.07,
  keywordMaxDistance: 0.40
}

function readNum(envVal, fallback) {
  const n = Number(envVal)
  return envVal !== undefined && envVal !== '' && Number.isFinite(n)
    ? n
    : fallback
}

// 每次呼叫時才讀環境變數（方便測試腳本臨時覆寫）
function getConfig() {
  return {
    enabled: process.env.KB_ENABLED !== 'false',
    // 預設關閉：0.33 / 0.07 是純向量實測調出來的，混合檢索要先对照驗證再開
    hybridEnabled: process.env.KB_HYBRID_ENABLED === 'true',
    topK: readNum(process.env.KB_TOP_K, DEFAULTS.topK),
    maxDistance: readNum(process.env.KB_MAX_DISTANCE, DEFAULTS.maxDistance),
    relativeMargin: readNum(
      process.env.KB_RELATIVE_MARGIN,
      DEFAULTS.relativeMargin
    ),
    keywordMaxDistance: readNum(
      process.env.KB_KEYWORD_MAX_DISTANCE,
      DEFAULTS.keywordMaxDistance
    )
  }
}

// 每段知識放進 prompt 時的字數上限，避免 prompt 過長
const MAX_CHARS_PER_ITEM = 600

let ai = null
let auditTableMissingWarned = false

function getAi() {
  if (!ai) {
    ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY })
  }
  return ai
}

function normalize(values) {
  const norm = Math.sqrt(values.reduce((s, v) => s + v * v, 0))
  if (!norm) return values
  return values.map(v => v / norm)
}

function toVectorLiteral(values) {
  return '[' + values.join(',') + ']'
}

// 把問題切成 2～4 字 n-gram。
// 中文沒有空格，不能靠「标点拆短句」；實測整句（13～16 字）的
// word_similarity 只有 0.07～0.13，短詞（葡萄、尿不出來）才有 0.6～1.0。
function extractQueryGrams(text) {
  const s = String(text || '')
    .replace(/\s+/g, '')
    .slice(0, 120)

  const grams = new Set()
  for (let n = 2; n <= 4; n++) {
    for (let i = 0; i + n <= s.length; i++) {
      const gram = s.slice(i, i + n)
      if (/^[\u4e00-\u9fa5a-zA-Z0-9]+$/.test(gram)) grams.add(gram)
    }
  }

  return [...grams].slice(0, 40)
}

// taskType：文件用 RETRIEVAL_DOCUMENT，使用者問題用 RETRIEVAL_QUERY
async function embedTexts(texts, taskType) {
  const res = await getAi().models.embedContent({
    model: EMBEDDING_MODEL,
    contents: texts,
    config: {
      taskType,
      outputDimensionality: EMBEDDING_DIM
    }
  })

  const embeddings = res.embeddings || []

  if (embeddings.length !== texts.length) {
    throw new Error(
      `embedding 數量不符：送出 ${texts.length}，收到 ${embeddings.length}`
    )
  }

  return embeddings.map(e => {
    const values = e.values || []
    if (values.length !== EMBEDDING_DIM) {
      throw new Error(
        `embedding 維度不符：預期 ${EMBEDDING_DIM}，收到 ${values.length}`
      )
    }
    return normalize(values)
  })
}

// 純向量查詢（KB_HYBRID_ENABLED=false 時使用；回傳欄位與混合檢索一致）
async function queryVectorOnly(vecLiteral, speciesFilter, limitCount) {
  const result = await pool.query(
    `
    SELECT
      c.id,
      d.id AS doc_id,
      d.slug,
      d.title,
      d.category,
      d.severity_hint,
      d.source_name,
      d.source_url,
      c.content,
      (c.embedding <=> $1::vector) AS distance,
      0::float8 AS kw_score,
      0::float8 AS max_idf,
      0::int AS gram_hits,
      NULL::bigint AS vec_rank,
      NULL::bigint AS kw_rank,
      0::float8 AS chunk_rrf
    FROM kb_chunks c
    JOIN kb_documents d ON d.id = c.document_id
    WHERE d.is_active
      AND c.embedding IS NOT NULL
      AND ($2::text IS NULL OR d.species IN ($2::text, 'both'))
    ORDER BY c.embedding <=> $1::vector
    LIMIT $3
    `,
    [vecLiteral, speciesFilter, limitCount]
  )
  return result.rows
}

// 混合檢索：STRPOS 子串 + IDF（過濾高頻通用詞）+ chunk 級 RRF，
// 最後才用 DISTINCT ON 取每份文件得分最高的那個切片（不會丟掉命中的段落）。
// 註：目前切片數在百筆等級，CTE 精確掃描耗時 < 10ms；不需要 pg_trgm 與 GIN 索引。
async function queryHybrid(vecLiteral, speciesFilter, grams, cfg, limitCount) {
  const result = await pool.query(
    `
    WITH active_docs AS (
      SELECT id FROM kb_documents WHERE is_active
    ),
    corpus AS (
      SELECT COUNT(*)::int AS total_docs FROM active_docs
    ),
    gram_df AS (
      SELECT g.gram,
             COUNT(DISTINCT c.document_id)::int AS df
      FROM unnest($3::text[]) AS g(gram)
      LEFT JOIN kb_chunks c
        ON c.document_id IN (SELECT id FROM active_docs)
       AND strpos(c.content, g.gram) > 0
      GROUP BY g.gram
    ),
    grams AS (
      SELECT gd.gram,
             LN((SELECT total_docs FROM corpus)::float / NULLIF(gd.df, 0)) AS idf
      FROM gram_df gd
      WHERE gd.df > 0
        AND gd.df <= (SELECT CEIL(total_docs * 0.25) FROM corpus)
    ),
    chunk_kw AS (
      SELECT c.id,
             SUM(g.idf)::float8 AS kw_score,
             MAX(g.idf)::float8 AS max_idf,
             COUNT(*)::int AS gram_hits
      FROM kb_chunks c
      JOIN grams g ON strpos(c.content, g.gram) > 0
      WHERE c.document_id IN (SELECT id FROM active_docs)
      GROUP BY c.id
    ),
    base AS (
      SELECT
        c.id,
        d.id AS doc_id,
        d.slug,
        d.title,
        d.category,
        d.severity_hint,
        d.source_name,
        d.source_url,
        c.content,
        (c.embedding <=> $1::vector) AS distance,
        COALESCE(k.kw_score, 0)::float8 AS kw_score,
        COALESCE(k.max_idf, 0)::float8 AS max_idf,
        COALESCE(k.gram_hits, 0)::int AS gram_hits
      FROM kb_chunks c
      JOIN kb_documents d ON d.id = c.document_id
      LEFT JOIN chunk_kw k ON k.id = c.id
      WHERE d.is_active
        AND c.embedding IS NOT NULL
        AND ($2::text IS NULL OR d.species IN ($2::text, 'both'))
    ),
    vec_chunks AS (
      SELECT id,
             ROW_NUMBER() OVER (ORDER BY distance ASC) AS vec_rank
      FROM base
      ORDER BY distance ASC
      LIMIT $5
    ),
    kw_chunks AS (
      SELECT id,
             ROW_NUMBER() OVER (ORDER BY kw_score DESC, distance ASC) AS kw_rank
      FROM base
      WHERE (gram_hits >= 2
             OR max_idf >= (SELECT LN(total_docs::float / 10) FROM corpus))
        AND distance <= $4::float8
      ORDER BY kw_score DESC, distance ASC
      LIMIT $5
    ),
    scored AS (
      SELECT b.*,
             v.vec_rank,
             k.kw_rank,
             (
               COALESCE(1.0 / (60 + v.vec_rank), 0.0) +
               COALESCE(1.0 / (60 + k.kw_rank), 0.0)
             )::float8 AS chunk_rrf
      FROM base b
      LEFT JOIN vec_chunks v ON v.id = b.id
      LEFT JOIN kw_chunks k ON k.id = b.id
      WHERE v.id IS NOT NULL OR k.id IS NOT NULL
    ),
    dedup AS (
      SELECT DISTINCT ON (doc_id) *
      FROM scored
      ORDER BY doc_id, chunk_rrf DESC, distance ASC
    )
    SELECT
      id, doc_id, slug, title, category, severity_hint,
      source_name, source_url, content, distance,
      kw_score, max_idf, gram_hits, vec_rank, kw_rank, chunk_rrf
    FROM dedup
    ORDER BY chunk_rrf DESC, distance ASC
    LIMIT $5
    `,
    [vecLiteral, speciesFilter, grams, cfg.keywordMaxDistance, limitCount]
  )
  return result.rows
}

// ------------------------------------------------------
// 檢索
//   species：'dog' | 'cat'（其他值或空值則不過濾）
//   傳回每份文件最相關的一段，依距離由近到遠。
//   回傳項目額外附帶 matchSource（'vector' | 'keyword' | 'hybrid'）。
// ------------------------------------------------------
async function retrieveKnowledge({ question, species, limit }) {
  const cfg = getConfig()
  if (!cfg.enabled) return []
  const topK = limit || cfg.topK

  const text = String(question || '').trim()
  if (!text) return []

  try {
    const clippedText = text.slice(0, 600)
    const [vec] = await embedTexts([clippedText], 'RETRIEVAL_QUERY')

    const vecLiteral = toVectorLiteral(vec)
    const speciesFilter =
      species === 'dog' || species === 'cat' ? species : null
    // 混合模式有向量 + 關鍵字兩路候選，放回數要放大，
    // 否則 RRF 排序會把排名稍後的向量結果擠出限制之外
    const limitCount = cfg.hybridEnabled ? topK * 5 : topK * 3

    let rows
    if (cfg.hybridEnabled) {
      rows = await queryHybrid(
        vecLiteral,
        speciesFilter,
        extractQueryGrams(clippedText),
        cfg,
        limitCount
      )
    } else {
      rows = await queryVectorOnly(vecLiteral, speciesFilter, limitCount)
    }

    // 每份文件只留得分最高的一段（混合模式在 SQL 已用 DISTINCT ON 處理；
    // 純向量模式要在這裡按 doc_id 去重，否則同篇不同切片會重複出現）
    const seen = new Set()
    const candidates = []

    for (const row of rows) {
      if (seen.has(row.doc_id)) continue
      seen.add(row.doc_id)

      const distance = Number(row.distance)
      const kwSim = Number(row.kw_score || 0)
      const hitVector = distance <= cfg.maxDistance
      const hitKeyword =
        row.kw_rank !== null &&
        row.kw_rank !== undefined &&
        distance <= cfg.keywordMaxDistance

      if (seen.size <= 5) {
        console.log(
          `[KB] ${row.slug} dist=${distance.toFixed(3)} kw=${kwSim.toFixed(2)} rrf=${Number(row.chunk_rrf || 0).toFixed(4)}`
        )
      }

      // 1) 絕對門檻：向量未過 0.33、關鍵字未過（或語意距離 > 0.40）一律淘汰
      if (!hitVector && !hitKeyword) continue

      const matchSource =
        hitVector && hitKeyword
          ? 'hybrid'
          : hitKeyword
            ? 'keyword'
            : 'vector'

      candidates.push({
        slug: row.slug,
        title: row.title,
        category: row.category,
        severityHint: row.severity_hint,
        sourceName: row.source_name,
        sourceUrl: row.source_url,
        content: row.content,
        distance,
        matchSource
      })
    }

    if (candidates.length === 0) return []

    // 2) 相對門檻：以所有候選中真正的最大向量相似度為基準（不受 RRF 排序干擾）
    //    純向量命中維持 <= best + 0.07；關鍵字命中額外放寬 0.05（仍受 0.40 絕對上限約束）
    const bestDistance = Math.min(...candidates.map(c => c.distance))
    const items = candidates
      .filter(item => {
        const margin =
          item.matchSource === 'vector'
            ? cfg.relativeMargin
            : cfg.relativeMargin + 0.05
        return item.distance <= bestDistance + margin
      })
      .slice(0, topK)

    return items
  } catch (err) {
    console.error('知識庫檢索失敗（已略過，不影響回覆）：', err.message)
    return []
  }
}

// ------------------------------------------------------
// 轉成放進 prompt 的文字；沒有結果時回傳空字串（prompt 與原本完全相同）
// ------------------------------------------------------
const SEVERITY_LABEL = {
  info: '資訊參考',
  urgent: '應儘速就醫',
  emergency: '緊急（需立即送醫）',
  urgent_if_persistent: '症狀持續應儘速就醫',
  urgent_if_ill: '若身體不適應儘速就醫',
  urgent_if_breathing_difficulty: '呼吸困難時應儘速就醫',
  urgent_if_puppy_or_worse: '幼年或惡化時應儘速就醫',
  urgent_if_male_straining:
    '雄性用力排尿應視為緊急',
  emergency_if_suspected:
    '疑似時為緊急',
  emergency_if_male_straining:
    '雄性用力排尿時為緊急',
  urgent_and_emergency_if_cannot_urinate:
    '尿不出來時為緊急'
}

function formatKnowledgeForPrompt(items) {
  if (!Array.isArray(items) || items.length === 0) return ''

  const blocks = items
    .map((item, i) => {
      const text =
        item.content.length > MAX_CHARS_PER_ITEM
          ? item.content.slice(0, MAX_CHARS_PER_ITEM) + '…'
          : item.content

      const severity = item.severityHint
        ? `，分級：${SEVERITY_LABEL[item.severityHint] || item.severityHint}`
        : ''

      return `[${i + 1}] ${item.title}（${item.sourceName}${severity}）\n${text}`
    })
    .join('\n\n')

  return `
【參考資料（獸醫資料庫摘錄，分級以資料庫為準）】

${blocks}

使用參考資料的規則：

- 回答時優先依據上述資料；資料沒有涵蓋的部分不要編造，
  可以說明不確定，並建議就醫。
- 「分級」代表知識庫對該主題的嚴重程度判斷。
  資料分級為「緊急」或「應儘速就醫」時，
  回答必須明確要求立即聯絡獸醫，不得只給飲食調整建議；
  資料為「資訊參考」則可以提供居家照護建議。
  若資料分級為「症狀持續應儘速就醫」，而飼主描述的症狀持續多天，
  以緊急處理為準。
- 資料中的「禁食、限水、用藥」屬於獸醫的處置，
  絕對不要寫成對飼主的直接指示（例如「先禁食 24 小時」「先給某某藥」），
  只能說明「獸醫可能會…，是否需要請依獸醫指示」。
  另外，不要建議飼主自行限制飲水。
- 急救或居家處置只能依上述資料；資料沒有寫的處置
  （例如催吐、餵牛奶或水、餵人用藥），不要自行建議，
  請飼主先聯絡獸醫，由獸醫指示怎麼做。
- 不要在 content 裡寫網址或「參考資料[1]」之類的標記，
  來源會由系統另外顯示。
- 仍要遵守上面的回答格式與字數限制。
`
}

// ------------------------------------------------------
// 依 slug 取得要顯示的來源資料
//
// 前端儲存 AI 回覆時，只傳來源的 slug；來源名稱與網址一律由資料庫查出來，
// 不信任前端傳來的網址（避免被塞入不明連結）。
// 回傳順序與傳入順序相同，並自動去除重複與不存在的 slug。
// ------------------------------------------------------
async function resolveSourceSlugs(slugs) {
  const wanted = [
    ...new Set(
      (Array.isArray(slugs) ? slugs : [])
        .filter(s => typeof s === 'string' && /^[a-z0-9-]{1,80}$/.test(s))
    )
  ].slice(0, 8)

  if (wanted.length === 0) return []

  const result = await pool.query(
    `SELECT slug, title, source_name, source_url
       FROM kb_documents
      WHERE slug = ANY($1::text[])`,
    [wanted]
  )

  const bySlug = new Map(result.rows.map(r => [r.slug, r]))

  return wanted
    .filter(slug => bySlug.has(slug))
    .map(slug => {
      const r = bySlug.get(slug)
      return {
        slug: r.slug,
        title: r.title,
        source: r.source_name,
        url: r.source_url
      }
    })
}

// ------------------------------------------------------
// 審計日誌（Fire-and-forget，不阻塞聊天主流程）
// ------------------------------------------------------
function logKbAuditAsync({
  petId = null,
  species = null,
  userQuery,
  kbItems = [],
  triggeredGuards = [],
  latencyMs = null
}) {
  const matchedSlugs = kbItems.map(i => i.slug).filter(Boolean)
  const matchSources = kbItems.map(i => i.matchSource || 'vector')
  const topDistance =
    kbItems.length > 0
      ? Math.min(...kbItems.map(i => Number(i.distance)))
      : null

  pool
    .query(
      `
      INSERT INTO kb_audit_logs (
        pet_id, species, user_query, matched_slugs,
        match_sources, top_distance, triggered_guards, latency_ms
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `,
      [
        petId ? String(petId) : null,
        species || null,
        String(userQuery || '').slice(0, 1000),
        matchedSlugs,
        matchSources,
        topDistance,
        triggeredGuards,
        Number.isFinite(latencyMs) ? Math.round(latencyMs) : null
      ]
    )
    .catch(err => {
      // migration 還沒跑（42P01）時只警告一次，避免每則回覆都洗版
      if (err.code === '42P01') {
        if (!auditTableMissingWarned) {
          auditTableMissingWarned = true
          console.warn(
            '[KB Audit] 尚無 kb_audit_logs 資料表，已略過審計寫入（請執行 sql/2026-11-kb-hybrid-and-audit.sql）。'
          )
        }
        return
      }
      console.error('[KB Audit] 寫入審計日誌失敗：', err.message)
    })
}

module.exports = {
  DEFAULTS,
  getConfig,
  EMBEDDING_MODEL,
  EMBEDDING_DIM,
  embedTexts,
  toVectorLiteral,
  extractQueryGrams,
  retrieveKnowledge,
  formatKnowledgeForPrompt,
  resolveSourceSlugs,
  logKbAuditAsync
}
