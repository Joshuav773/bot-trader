import type Anthropic from '@anthropic-ai/sdk'
import { fetchEquityLastTradePrice } from './robinhood.js'
import { NUMERIC_SCREEN_THRESHOLDS } from './penny-screen.js'
import { appendEdgarSignals, isDuplicateEdgarSignal, loadEdgarSignals, newEdgarSignalId, type EdgarSignal } from './edgar-signals.js'

// SEC EDGAR pre-catalyst discovery (2026-08-31) -- built after research into "how do we find a
// setup before the catalyst/movers get in" concluded that catalyst-based discovery is structurally
// LATE (by the time news is public, informed money's footprint is already in the filings) and that
// the strongest, most buildable-without-a-paid-vendor leading indicators are: (1) insider CLUSTER
// buys -- 3+ distinct officers/directors/10%-owners making open-market Form 4 purchases of the same
// issuer within a rolling ~15-day window, academically linked (Lakonishok & Lee 2001) to real
// forward excess returns, and (2) fresh Schedule 13D activist-stake filings, which a Harvard Law
// study found generate excess returns starting ~1 month BEFORE the filing date (the position was
// built quietly first). Both are free, public, and -- unlike Robinhood's run_scan -- their real
// schema has been verified against LIVE SEC data (2026-08-31), not guessed:
//   - Form 4: https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=4&output=atom for the
//     real-time filing list, then each filing's own XML (found via its directory's index.json) for
//     structured issuer/owner/transaction fields (issuerCik, issuerTradingSymbol, rptOwnerCik,
//     isOfficer/isDirector/isTenPercentOwner, transactionCode/transactionShares/
//     transactionPricePerShare). VERIFIED GOTCHA: the feed's `type=4` filter is a PREFIX match, not
//     exact -- it also returns 424B2/424B3/424B4/425/497/497J/497K (anything starting with "4").
//     Every entry must be filtered client-side on the atom `<category term="4">` field being
//     EXACTLY "4".
//   - Schedule 13D: same `getcurrent` feed with `type=SC` (also a prefix match -- returns SC 13E3,
//     SC TO-I/-T and their amendments too), filtered to the atom category term being exactly
//     "SCHEDULE 13D" (an ORIGINAL filing; "SCHEDULE 13D/A" is an amendment and excluded -- 13D-to-13G
//     migration tracking and amendment handling are both out of scope for this v1). Ticker/exchange
//     for the subject company (not present in the 13D feed itself) is resolved via
//     https://data.sec.gov/submissions/CIK{10-digit}.json's `tickers`/`exchanges` arrays --
//     independently verified live against a real subject CIK.
//   - Both `www.sec.gov` and `data.sec.gov` reject requests without a compliant identifying
//     User-Agent header (SEC fair-access policy) -- confirmed live: a generic User-Agent gets a 403,
//     `"BotTrader-Research contact@example.com"` gets a 200. See hasEdgarUserAgent()/SEC_EDGAR_USER_AGENT.
//
// SCOPE, disclosed the same way this codebase discloses every other v1 gap: this mechanizes ONLY
// the two signal types above. It does not attempt dark pool prints, options flow/UOA, or gamma
// exposure (those research findings pointed at Unusual Whales' MCP connector, a separate paid
// integration, not SEC EDGAR data, and are a deliberately separate follow-up). It does not track
// 13D→13G migrations (a passive holder declaring activist intent is, per the same research, often
// MORE informative than the initial 13D itself) -- v1 only surfaces fresh original 13Ds. Multi-owner
// Form 4 filings (a joint filing by e.g. an individual AND a trust) attribute every Code-P
// transaction in the filing to EVERY listed owner, which double-counts in the rare case a joint
// filing's owners made genuinely different, unrelated purchases -- disclosed, not fixed, since
// SEC's own XML schema does not tie a specific transaction to a specific owner in a multi-owner
// filing.

export type FetchImpl = typeof fetch

export function hasEdgarUserAgent(): boolean {
  return !!process.env.SEC_EDGAR_USER_AGENT
}

function requireEdgarUserAgent(): string {
  const ua = process.env.SEC_EDGAR_USER_AGENT
  if (!ua) {
    throw new Error(
      'SEC_EDGAR_USER_AGENT is not set. SEC requires every request to carry an identifying User-Agent ' +
        '(e.g. "BotTrader admin@yourdomain.com") -- requests without one return 403. See CLAUDE.md.',
    )
  }
  return ua
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms))
}

function padCik(cik: string): string {
  return cik.replace(/\D/g, '').padStart(10, '0')
}

// ── Low-level XML/Atom parsing (regex-based -- no XML parser dependency exists in this repo, and
// the shapes involved are simple enough, and now VERIFIED against live data, that a small
// hand-written extractor is more auditable than adding a new dependency for it) ─────────────────

function tag(xml: string, name: string): string | undefined {
  const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`))
  return m ? m[1].trim() : undefined
}

function nestedValue(xml: string, name: string): string | undefined {
  const block = tag(xml, name)
  return block === undefined ? undefined : tag(block, 'value')
}

function allBlocks(xml: string, name: string): string[] {
  const re = new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`, 'g')
  const out: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) out.push(m[1])
  return out
}

function unescapeHtml(s: string): string {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

interface RawFeedEntry {
  title: string
  href: string
  term: string
  accessionNo: string
  filedAt: string | null
}

function parseAtomEntries(xml: string): RawFeedEntry[] {
  const blocks = xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? []
  return blocks.map((block) => {
    const title = block.match(/<title>([\s\S]*?)<\/title>/)?.[1]?.trim() ?? ''
    const href = block.match(/<link rel="alternate"[^>]*href="([^"]*)"/)?.[1] ?? ''
    const term = block.match(/label="form type" term="([^"]*)"/)?.[1] ?? ''
    const accessionNo = block.match(/accession-number=([^<]*)</)?.[1]?.trim() ?? ''
    const summaryRaw = block.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] ?? ''
    const filedAt = unescapeHtml(summaryRaw).match(/Filed:\s*([\d-]+)/)?.[1] ?? null
    return { title, href, term, accessionNo, filedAt }
  })
}

function parseTitleEntry(e: RawFeedEntry): { name: string; cik: string; role: string } | null {
  // e.g. "4 - Matador Resources Co (0001520006) (Issuer)" or
  // "SCHEDULE 13D - Expion Energy, Inc. (0001894954) (Subject)"
  const m = e.title.match(/^.*?\s+-\s+(.*)\s+\((\d+)\)\s+\(([^)]+)\)$/)
  if (!m) return null
  return { name: m[1].trim(), cik: m[2], role: m[3] }
}

async function fetchCurrentFeedEntries(typePrefix: string, count: number, fetchImpl: FetchImpl = fetch): Promise<RawFeedEntry[]> {
  const ua = requireEdgarUserAgent()
  const url = `https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=${encodeURIComponent(typePrefix)}&company=&dateb=&owner=include&count=${count}&output=atom`
  const res = await fetchImpl(url, { headers: { 'User-Agent': ua } })
  if (!res.ok) throw new Error(`SEC EDGAR getcurrent ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`)
  return parseAtomEntries(await res.text())
}

// ── Form 4 (insider transactions) ───────────────────────────────────────

export interface Form4FilingRef {
  accessionNo: string
  indexUrl: string
  filedAt: string | null
  issuerCik: string
  issuerName: string
  owners: { cik: string; name: string }[]
}

export async function fetchLatestForm4Refs(opts: { count?: number; fetchImpl?: FetchImpl } = {}): Promise<Form4FilingRef[]> {
  const entries = await fetchCurrentFeedEntries('4', opts.count ?? 100, opts.fetchImpl)
  // VERIFIED: type=4 prefix-matches 424B2/425/497K etc too -- exact-match the category term.
  const exact = entries.filter((e) => e.term === '4' && e.accessionNo)
  const byAccession = new Map<string, { entry: RawFeedEntry; parsed: { name: string; cik: string; role: string } }[]>()
  for (const e of exact) {
    const parsed = parseTitleEntry(e)
    if (!parsed) continue
    const list = byAccession.get(e.accessionNo) ?? []
    list.push({ entry: e, parsed })
    byAccession.set(e.accessionNo, list)
  }
  const refs: Form4FilingRef[] = []
  for (const [accessionNo, parts] of byAccession) {
    const issuerPart = parts.find((p) => p.parsed.role === 'Issuer')
    const ownerParts = parts.filter((p) => p.parsed.role === 'Reporting')
    if (!issuerPart || ownerParts.length === 0) continue
    refs.push({
      accessionNo,
      indexUrl: issuerPart.entry.href,
      filedAt: issuerPart.entry.filedAt,
      issuerCik: issuerPart.parsed.cik,
      issuerName: issuerPart.parsed.name,
      owners: ownerParts.map((p) => ({ cik: p.parsed.cik, name: p.parsed.name })),
    })
  }
  return refs
}

export interface Form4Owner {
  cik: string
  name: string
  isDirector: boolean
  isOfficer: boolean
  isTenPercentOwner: boolean
  officerTitle: string | null
}

export interface Form4TransactionRaw {
  code: string
  acquiredDisposed: string | null
  shares: number | null
  pricePerShare: number | null
  date: string | null
}

export interface ParsedForm4 {
  issuerCik: string
  issuerName: string
  issuerTicker: string | null
  owners: Form4Owner[]
  transactions: Form4TransactionRaw[]
}

// Pure -- exported for unit testing against a real captured Form 4 XML fixture, no network.
export function parseForm4Xml(xml: string): ParsedForm4 {
  const issuerBlock = tag(xml, 'issuer') ?? ''
  const issuerCik = tag(issuerBlock, 'issuerCik') ?? ''
  const issuerName = tag(issuerBlock, 'issuerName') ?? ''
  const issuerTicker = tag(issuerBlock, 'issuerTradingSymbol') || null

  const owners: Form4Owner[] = allBlocks(xml, 'reportingOwner').map((ownerBlock) => {
    const idBlock = tag(ownerBlock, 'reportingOwnerId') ?? ''
    const relBlock = tag(ownerBlock, 'reportingOwnerRelationship') ?? ''
    return {
      cik: tag(idBlock, 'rptOwnerCik') ?? '',
      name: tag(idBlock, 'rptOwnerName') ?? '',
      isDirector: tag(relBlock, 'isDirector') === '1',
      isOfficer: tag(relBlock, 'isOfficer') === '1',
      isTenPercentOwner: tag(relBlock, 'isTenPercentOwner') === '1',
      officerTitle: tag(relBlock, 'officerTitle') || null,
    }
  })

  const nonDerivativeTable = tag(xml, 'nonDerivativeTable') ?? ''
  const transactions: Form4TransactionRaw[] = allBlocks(nonDerivativeTable, 'nonDerivativeTransaction').map((t) => {
    const codingBlock = tag(t, 'transactionCoding') ?? ''
    const sharesRaw = nestedValue(t, 'transactionShares')
    const priceRaw = nestedValue(t, 'transactionPricePerShare')
    return {
      code: tag(codingBlock, 'transactionCode') ?? '',
      acquiredDisposed: nestedValue(t, 'transactionAcquiredDisposedCode') ?? null,
      shares: sharesRaw !== undefined ? Number(sharesRaw) : null,
      pricePerShare: priceRaw !== undefined ? Number(priceRaw) : null,
      date: nestedValue(t, 'transactionDate') ?? null,
    }
  })

  return { issuerCik, issuerName, issuerTicker, owners, transactions }
}

export async function fetchForm4Detail(ref: Form4FilingRef, fetchImpl: FetchImpl = fetch): Promise<ParsedForm4 | null> {
  const ua = requireEdgarUserAgent()
  const dir = ref.indexUrl.replace(/\/[^/]*-index\.htm$/, '')
  const idxRes = await fetchImpl(`${dir}/index.json`, { headers: { 'User-Agent': ua } })
  if (!idxRes.ok) return null
  const idx = (await idxRes.json()) as { directory?: { item?: { name: string }[] } }
  const xmlName = idx.directory?.item?.find((i) => i.name.endsWith('.xml'))?.name
  if (!xmlName) return null
  const xmlRes = await fetchImpl(`${dir}/${xmlName}`, { headers: { 'User-Agent': ua } })
  if (!xmlRes.ok) return null
  return parseForm4Xml(await xmlRes.text())
}

export interface InsiderPurchase {
  issuerCik: string
  issuerName: string
  ticker: string | null
  ownerCik: string
  ownerName: string
  isOfficer: boolean
  isDirector: boolean
  isTenPercentOwner: boolean
  officerTitle: string | null
  shares: number
  pricePerShare: number
  transactionDate: string
  accessionNo: string
  filedAt: string | null
}

// SEC fair-access guidance caps requests at 10/sec; this fetches sequentially (index.json + xml per
// filing) with a throttle well under that, not for correctness but to be a good citizen of a free
// public feed everyone shares.
export async function scanRecentInsiderPurchases(opts: { count?: number; fetchImpl?: FetchImpl; throttleMs?: number } = {}): Promise<InsiderPurchase[]> {
  const refs = await fetchLatestForm4Refs({ count: opts.count ?? 60, fetchImpl: opts.fetchImpl })
  const throttle = opts.throttleMs ?? 150
  const purchases: InsiderPurchase[] = []
  for (const ref of refs) {
    const detail = await fetchForm4Detail(ref, opts.fetchImpl)
    if (throttle > 0) await sleep(throttle)
    if (!detail) continue
    // Code P = open-market purchase (the "new conviction" signal per the research); A = acquired,
    // confirming direction rather than a disposal miscoded oddly. Grants/exercises/gifts/tax
    // withholding (codes A/M/F/G etc.) are deliberately excluded -- not a purchase decision.
    const codeP = detail.transactions.filter((t) => t.code === 'P' && t.acquiredDisposed === 'A' && t.shares !== null && t.pricePerShare !== null)
    if (codeP.length === 0) continue
    for (const owner of detail.owners) {
      for (const t of codeP) {
        purchases.push({
          issuerCik: detail.issuerCik,
          issuerName: detail.issuerName,
          ticker: detail.issuerTicker,
          ownerCik: owner.cik,
          ownerName: owner.name,
          isOfficer: owner.isOfficer,
          isDirector: owner.isDirector,
          isTenPercentOwner: owner.isTenPercentOwner,
          officerTitle: owner.officerTitle,
          shares: t.shares!,
          pricePerShare: t.pricePerShare!,
          transactionDate: t.date ?? ref.filedAt ?? '',
          accessionNo: ref.accessionNo,
          filedAt: ref.filedAt,
        })
      }
    }
  }
  return purchases
}

export interface InsiderCluster {
  issuerCik: string
  issuerName: string
  ticker: string | null
  insiderCount: number
  insiders: { ownerCik: string; ownerName: string; officerTitle: string | null }[]
  totalShares: number
  totalDollars: number
  windowStartDate: string
  windowEndDate: string
  purchases: InsiderPurchase[]
}

// Pure, unit-testable with fixture data -- a sliding window per issuer over sorted purchase dates.
// Threshold and window (3 insiders / 15 days) are the exact figures the research cited
// (Lakonishok & Lee 2001-derived cluster-buy studies), not arbitrary.
export function detectInsiderClusters(
  purchases: InsiderPurchase[],
  opts: { windowDays?: number; minDistinctInsiders?: number } = {},
): InsiderCluster[] {
  const windowDays = opts.windowDays ?? 15
  const minDistinctInsiders = opts.minDistinctInsiders ?? 3

  const byIssuer = new Map<string, InsiderPurchase[]>()
  for (const p of purchases) {
    if (!p.transactionDate) continue
    const list = byIssuer.get(p.issuerCik) ?? []
    list.push(p)
    byIssuer.set(p.issuerCik, list)
  }

  const clusters: InsiderCluster[] = []
  for (const [issuerCik, list] of byIssuer) {
    const sorted = [...list].sort((a, b) => new Date(a.transactionDate).getTime() - new Date(b.transactionDate).getTime())
    let left = 0
    const emittedEndDates = new Set<string>()
    for (let right = 0; right < sorted.length; right++) {
      while ((new Date(sorted[right].transactionDate).getTime() - new Date(sorted[left].transactionDate).getTime()) / 86_400_000 > windowDays) {
        left++
      }
      const windowSlice = sorted.slice(left, right + 1)
      const distinctOwners = new Set(windowSlice.map((p) => p.ownerCik))
      if (distinctOwners.size < minDistinctInsiders) continue
      const endDate = sorted[right].transactionDate
      if (emittedEndDates.has(endDate)) continue
      emittedEndDates.add(endDate)
      const insidersMap = new Map(windowSlice.map((p) => [p.ownerCik, { ownerCik: p.ownerCik, ownerName: p.ownerName, officerTitle: p.officerTitle }]))
      clusters.push({
        issuerCik,
        issuerName: windowSlice[0].issuerName,
        ticker: windowSlice[0].ticker,
        insiderCount: distinctOwners.size,
        insiders: [...insidersMap.values()],
        totalShares: windowSlice.reduce((s, p) => s + p.shares, 0),
        totalDollars: windowSlice.reduce((s, p) => s + p.shares * p.pricePerShare, 0),
        windowStartDate: sorted[left].transactionDate,
        windowEndDate: endDate,
        purchases: windowSlice,
      })
    }
  }
  return clusters
}

// ── Schedule 13D (fresh activist-stake filings) ─────────────────────────

export interface Fresh13DRef {
  accessionNo: string
  indexUrl: string
  filedAt: string | null
  subjectCik: string
  subjectName: string
  filers: { cik: string; name: string }[]
}

export async function fetchLatestFresh13DRefs(opts: { count?: number; fetchImpl?: FetchImpl } = {}): Promise<Fresh13DRef[]> {
  const entries = await fetchCurrentFeedEntries('SC', opts.count ?? 60, opts.fetchImpl)
  // VERIFIED: type=SC prefix-matches SC 13E3/SC TO-I/SC TO-T and their amendments too.
  // "SCHEDULE 13D" (exact) is an ORIGINAL filing; "SCHEDULE 13D/A" is an amendment, excluded --
  // 13D<->13G migration tracking is out of scope for this v1 (see file header).
  const exact = entries.filter((e) => e.term === 'SCHEDULE 13D' && e.accessionNo)
  const byAccession = new Map<string, { entry: RawFeedEntry; parsed: { name: string; cik: string; role: string } }[]>()
  for (const e of exact) {
    const parsed = parseTitleEntry(e)
    if (!parsed) continue
    const list = byAccession.get(e.accessionNo) ?? []
    list.push({ entry: e, parsed })
    byAccession.set(e.accessionNo, list)
  }
  const refs: Fresh13DRef[] = []
  for (const [accessionNo, parts] of byAccession) {
    const subjectPart = parts.find((p) => p.parsed.role === 'Subject')
    const filerParts = parts.filter((p) => p.parsed.role === 'Filed by')
    if (!subjectPart || filerParts.length === 0) continue
    refs.push({
      accessionNo,
      indexUrl: subjectPart.entry.href,
      filedAt: subjectPart.entry.filedAt,
      subjectCik: subjectPart.parsed.cik,
      subjectName: subjectPart.parsed.name,
      filers: filerParts.map((p) => ({ cik: p.parsed.cik, name: p.parsed.name })),
    })
  }
  return refs
}

export async function resolveTicker(cik: string, fetchImpl: FetchImpl = fetch): Promise<{ ticker: string | null; exchange: string | null }> {
  const ua = requireEdgarUserAgent()
  try {
    const res = await fetchImpl(`https://data.sec.gov/submissions/CIK${padCik(cik)}.json`, { headers: { 'User-Agent': ua } })
    if (!res.ok) return { ticker: null, exchange: null }
    const data = (await res.json()) as { tickers?: string[]; exchanges?: string[] }
    return { ticker: data.tickers?.[0] ?? null, exchange: data.exchanges?.[0] ?? null }
  } catch {
    return { ticker: null, exchange: null }
  }
}

export interface Fresh13DPurpose {
  fundsSource: string | null
  transactionPurpose: string | null
}

// Schedule 13D's structured XML (primary_doc.xml, schemaVersion X0202 as of this writing) --
// VERIFIED live against two independent real filings (2026-08-31): a dilutive PIPE/convertible-
// financing deal (Expion Energy -- $4.5M convertible debenture + warrants + a $91M "Additional
// Investment Right" against a company with under 1M shares outstanding) and an unrelated
// IP-licensing strategic collaboration (LeonaBio) -- same field names
// (<item3><fundsSource>, <item4><transactionPurpose>) in both, confirming this is SEC's
// standardized schema, not a one-off, and `primary_doc.xml` a fixed filename across every original
// 13D checked (5 independent filers). Still degrades to nulls rather than throwing if a filing
// predates the structured format or the file is missing for any reason -- this is a bonus
// enrichment, not something the rest of the pipeline depends on.
export async function fetchFresh13DPurpose(ref: Fresh13DRef, fetchImpl: FetchImpl = fetch): Promise<Fresh13DPurpose> {
  const ua = requireEdgarUserAgent()
  try {
    const dir = ref.indexUrl.replace(/\/[^/]*-index\.htm$/, '')
    const res = await fetchImpl(`${dir}/primary_doc.xml`, { headers: { 'User-Agent': ua } })
    if (!res.ok) return { fundsSource: null, transactionPurpose: null }
    const xml = await res.text()
    const item3 = tag(xml, 'item3') ?? ''
    const item4 = tag(xml, 'item4') ?? ''
    return {
      fundsSource: tag(item3, 'fundsSource') ?? null,
      transactionPurpose: tag(item4, 'transactionPurpose') ?? null,
    }
  } catch {
    return { fundsSource: null, transactionPurpose: null }
  }
}

// Disclosed, keyword-based flag -- NOT a confident activist-vs-financing classifier. Item 4's
// boilerplate ("acquired for investment purposes") appears on nearly every 13D regardless of real
// intent, and a bare "warrant" mention alone can't distinguish a dilutive PIPE from an unrelated
// licensing deal that happened to use warrants as consideration (LeonaBio's real filing does
// exactly this and would still flag on "warrant" -- a disclosed false-positive, not a bug: the
// point is "read this before assuming it's bullish", never "this is bad"). Terms are transcribed
// verbatim from the real Expion Energy filing that motivated this (convertible debenture, warrant,
// private placement, additional investment right all appear in its actual Item 3/4 text) plus
// standard toxic-financing vocabulary already named in 02_RISK_AND_LIQUIDITY.md.
export const DILUTION_RISK_TERMS = [
  'convertible debenture',
  'convertible note',
  'convertible preferred',
  'warrant',
  'private placement',
  'additional investment right',
  'pipe financing',
  'variable rate conversion',
  'toxic',
  'death spiral',
] as const

export function assessDilutionRisk(text: string | null): string[] {
  if (!text) return []
  const lower = text.toLowerCase()
  return DILUTION_RISK_TERMS.filter((term) => lower.includes(term))
}

export interface Fresh13D {
  accessionNo: string
  subjectCik: string
  subjectName: string
  ticker: string | null
  exchange: string | null
  filers: { cik: string; name: string }[]
  filedAt: string | null
  indexUrl: string
  // From primary_doc.xml's Item 4 (falling back to Item 3) when resolvable -- null otherwise, never
  // guessed. Truncated to 500 chars; the full text is one more fetch away via indexUrl.
  purposeSummary: string | null
  // Terms from DILUTION_RISK_TERMS found in the purpose/funds-source text -- see assessDilutionRisk's
  // comment for why this is a "read closely" flag, not a verdict.
  dilutionRiskTerms: string[]
}

export async function scanRecentFresh13Ds(opts: { count?: number; fetchImpl?: FetchImpl; throttleMs?: number } = {}): Promise<Fresh13D[]> {
  const refs = await fetchLatestFresh13DRefs({ count: opts.count ?? 40, fetchImpl: opts.fetchImpl })
  const throttle = opts.throttleMs ?? 150
  const out: Fresh13D[] = []
  for (const ref of refs) {
    const { ticker, exchange } = await resolveTicker(ref.subjectCik, opts.fetchImpl)
    if (throttle > 0) await sleep(throttle)
    const purpose = await fetchFresh13DPurpose(ref, opts.fetchImpl)
    if (throttle > 0) await sleep(throttle)
    const purposeText = purpose.transactionPurpose ?? purpose.fundsSource
    out.push({
      accessionNo: ref.accessionNo,
      subjectCik: ref.subjectCik,
      subjectName: ref.subjectName,
      ticker,
      exchange,
      filers: ref.filers,
      filedAt: ref.filedAt,
      indexUrl: ref.indexUrl,
      purposeSummary: purposeText ? purposeText.slice(0, 500) : null,
      dilutionRiskTerms: assessDilutionRisk(purposeText),
    })
  }
  return out
}

// ── Discovery orchestration (shared by the live chat tool and the scheduled scan) ──────────────

export interface EdgarDiscoveryResult {
  clusters: (InsiderCluster & { price: number | null })[]
  fresh13Ds: (Fresh13D & { price: number | null; inPennyRange: boolean })[]
  candidates: EdgarSignal[]
}

// Price-filters both signal types to penny-stock range (reusing penny-screen.ts's own thresholds,
// not a second hardcoded band) before they're eligible to become journal candidates. A cluster with
// no resolvable ticker/price is dropped outright (nothing to filter against). A 13D with no
// resolvable ticker is NOT dropped -- unlike Form 4's issuerTradingSymbol (always present in the
// XML when the issuer is a reporting company), 13D subjects are disproportionately thin OTC/shell
// companies precisely because that's where activist accumulation is most consequential relative to
// float, so silently filtering out the unresolved ones would hide the exact category this detector
// is most useful for. It's flagged (inPennyRange stays false, price stays null), not filtered.
export async function discoverEdgarSignals(
  opts: {
    minInsiders?: number
    windowDays?: number
    now?: Date
    fetchImpl?: FetchImpl
    fetchPrice?: (ticker: string) => Promise<number | undefined>
  } = {},
): Promise<EdgarDiscoveryResult> {
  const now = opts.now ?? new Date()
  const fetchPrice = opts.fetchPrice ?? fetchEquityLastTradePrice

  const [purchases, fresh13DRefs] = await Promise.all([
    scanRecentInsiderPurchases({ fetchImpl: opts.fetchImpl }),
    scanRecentFresh13Ds({ fetchImpl: opts.fetchImpl }),
  ])
  const clustersRaw = detectInsiderClusters(purchases, { minDistinctInsiders: opts.minInsiders ?? 3, windowDays: opts.windowDays ?? 15 })

  const clusters: (InsiderCluster & { price: number | null })[] = []
  const candidates: EdgarSignal[] = []
  for (const c of clustersRaw) {
    const resolvedPrice = c.ticker ? ((await fetchPrice(c.ticker).catch(() => undefined)) ?? null) : null
    clusters.push({ ...c, price: resolvedPrice })
    const inRange = resolvedPrice !== null && resolvedPrice >= NUMERIC_SCREEN_THRESHOLDS.priceMin && resolvedPrice <= NUMERIC_SCREEN_THRESHOLDS.priceMax
    if (!inRange) continue
    candidates.push({
      id: newEdgarSignalId(),
      at: now.toISOString(),
      kind: 'insider_cluster',
      ticker: c.ticker,
      issuerName: c.issuerName,
      issuerCik: c.issuerCik,
      price: resolvedPrice,
      summary: `${c.insiderCount} insiders bought ${c.ticker ?? c.issuerName} between ${c.windowStartDate} and ${c.windowEndDate} ($${c.totalDollars.toFixed(0)} total)`,
      details: c as unknown as Record<string, unknown>,
      notified: false,
    })
  }

  const fresh13Ds: (Fresh13D & { price: number | null; inPennyRange: boolean })[] = []
  for (const d of fresh13DRefs) {
    const resolvedPrice = d.ticker ? ((await fetchPrice(d.ticker).catch(() => undefined)) ?? null) : null
    const inRange = resolvedPrice !== null && resolvedPrice >= NUMERIC_SCREEN_THRESHOLDS.priceMin && resolvedPrice <= NUMERIC_SCREEN_THRESHOLDS.priceMax
    fresh13Ds.push({ ...d, price: resolvedPrice, inPennyRange: inRange })
    if (resolvedPrice !== null && !inRange) continue
    candidates.push({
      id: newEdgarSignalId(),
      at: now.toISOString(),
      kind: 'fresh_13d',
      ticker: d.ticker,
      issuerName: d.subjectName,
      issuerCik: d.subjectCik,
      price: resolvedPrice,
      summary:
        `Fresh Schedule 13D on ${d.ticker ?? d.subjectName} filed by ${d.filers.map((f) => f.name).join(', ')}` +
        (d.dilutionRiskTerms.length > 0
          ? ` -- financing-structure terms in Item 3/4: ${d.dilutionRiskTerms.join(', ')} (read the filing before assuming this is bullish -- may be dilutive financing, not activism)`
          : ''),
      details: d as unknown as Record<string, unknown>,
      notified: false,
    })
  }

  return { clusters, fresh13Ds, candidates }
}

// ── Live chat tool (penny-stock-trader only) ────────────────────────────

export const EDGAR_SCAN_TOOLS: Anthropic.Tool[] = [
  {
    name: 'scan_insider_activity',
    description:
      'Live scan of SEC EDGAR real-time filing feeds for pre-catalyst signals: insider CLUSTER buys (3+ distinct ' +
      'officers/directors/10%-owners making open-market Form 4 purchases of the SAME issuer within a rolling ' +
      '15-day window -- academically linked to real forward excess returns) and fresh Schedule 13D activist-stake ' +
      'filings (a new 5%+ stake with activist intent -- historically visible starting ~1 month before the filing ' +
      'date, since the position was built quietly first). Results are filtered to penny-stock price range ' +
      '($1-$20) when a live price was resolvable. Each 13D hit includes purposeSummary (the filing\'s own Item ' +
      '3/4 text -- source of funds and stated purpose, straight from SEC, usually the fastest catalyst check ' +
      'available) and dilutionRiskTerms (a disclosed, keyword-only flag -- NOT every 13D is bullish activism; some ' +
      'are dilutive PIPE/convertible financing that happens to cross 5%, and this flags financing-structure terms ' +
      'worth reading closely before assuming the former). This reads PUBLIC SEC filings directly -- it is NOT a ' +
      'catalyst or news check on its own, and a hit means "a real filing exists, worth investigating", never ' +
      '"confirmed setup". New hits are also written to the persistent journal (get_recent_edgar_signals). ' +
      'Slow -- 10-30 seconds of real, ' +
      "sequential, rate-limited requests to SEC EDGAR, not a cached lookup -- don't call it reflexively every turn.",
    input_schema: {
      type: 'object' as const,
      properties: {
        minInsiders: { type: 'number', description: 'Minimum distinct insiders for a cluster hit. Default 3 (the academically-studied threshold).' },
        windowDays: { type: 'number', description: 'Rolling window in days for cluster detection. Default 15.' },
      },
      required: [],
    },
  },
]

export async function executeEdgarScanTool(name: string, input: Record<string, unknown>): Promise<{ content: string; is_error?: boolean }> {
  if (name !== 'scan_insider_activity') return { content: `Unknown tool: ${name}`, is_error: true }
  if (!hasEdgarUserAgent()) {
    return {
      content:
        'SEC_EDGAR_USER_AGENT is not set -- SEC requires an identifying User-Agent header on every request. ' +
        'Set it (e.g. "BotTrader admin@yourdomain.com") to enable this tool.',
      is_error: true,
    }
  }
  try {
    const minInsiders = input.minInsiders !== undefined ? Number(input.minInsiders) : undefined
    const windowDays = input.windowDays !== undefined ? Number(input.windowDays) : undefined
    const now = new Date()

    const result = await discoverEdgarSignals({ minInsiders, windowDays, now })

    const existing = await loadEdgarSignals()
    const fresh = result.candidates.filter((c) => !isDuplicateEdgarSignal(existing, { kind: c.kind, issuerCik: c.issuerCik }, now))
    if (fresh.length > 0) await appendEdgarSignals(fresh)

    return {
      content: JSON.stringify({
        insiderClusters: result.clusters,
        fresh13Ds: result.fresh13Ds,
        newJournaled: fresh.length,
      }),
    }
  } catch (err) {
    return { content: `EDGAR scan error: ${err instanceof Error ? err.message : String(err)}`, is_error: true }
  }
}

const EDGAR_SCAN_AGENTS = new Set(['penny-stock-trader'])

export function getEdgarScanTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!EDGAR_SCAN_AGENTS.has(agentId)) return undefined
  return EDGAR_SCAN_TOOLS
}
