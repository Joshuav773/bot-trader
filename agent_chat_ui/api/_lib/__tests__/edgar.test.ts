import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assessDilutionRisk,
  detectInsiderClusters,
  fetchFresh13DPurpose,
  fetchLatestForm4Refs,
  fetchLatestFresh13DRefs,
  hasEdgarUserAgent,
  parseForm4Xml,
  type Fresh13DRef,
  type InsiderPurchase,
} from '../edgar.js'

// Real Form 4 XML captured live from SEC EDGAR 2026-08-31 (Matador Resources, CIK 0001520006,
// accession 0002020286-26-000008) -- see edgar.ts's file header for the verification note. Used
// verbatim, not hand-constructed, so parseForm4Xml is tested against the actual schema, not a
// guessed one.
const REAL_FORM4_XML = `<?xml version="1.0"?>
<ownershipDocument>
    <schemaVersion>X0609</schemaVersion>
    <documentType>4</documentType>
    <periodOfReport>2026-08-27</periodOfReport>
    <issuer>
        <issuerCik>0001520006</issuerCik>
        <issuerName>Matador Resources Co</issuerName>
        <issuerTradingSymbol>MTDR</issuerTradingSymbol>
    </issuer>
    <reportingOwner>
        <reportingOwnerId>
            <rptOwnerCik>0002020286</rptOwnerCik>
            <rptOwnerName>Calvert Christopher P</rptOwnerName>
        </reportingOwnerId>
        <reportingOwnerRelationship>
            <isDirector>0</isDirector>
            <isOfficer>1</isOfficer>
            <isTenPercentOwner>0</isTenPercentOwner>
            <isOther>0</isOther>
            <officerTitle>EVP and CFO</officerTitle>
        </reportingOwnerRelationship>
    </reportingOwner>
    <nonDerivativeTable>
        <nonDerivativeTransaction>
            <securityTitle><value>Common Stock</value></securityTitle>
            <transactionDate><value>2026-08-27</value></transactionDate>
            <transactionCoding>
                <transactionFormType>4</transactionFormType>
                <transactionCode>P</transactionCode>
                <equitySwapInvolved>0</equitySwapInvolved>
            </transactionCoding>
            <transactionAmounts>
                <transactionShares><value>2500</value></transactionShares>
                <transactionPricePerShare><value>56.64</value></transactionPricePerShare>
                <transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode>
            </transactionAmounts>
            <postTransactionAmounts>
                <sharesOwnedFollowingTransaction><value>44000</value></sharesOwnedFollowingTransaction>
            </postTransactionAmounts>
        </nonDerivativeTransaction>
        <nonDerivativeHolding>
            <securityTitle><value>Common Stock</value></securityTitle>
            <postTransactionAmounts>
                <sharesOwnedFollowingTransaction><value>85624</value></sharesOwnedFollowingTransaction>
            </postTransactionAmounts>
        </nonDerivativeHolding>
    </nonDerivativeTable>
    <derivativeTable></derivativeTable>
</ownershipDocument>`

describe('parseForm4Xml (against a real captured filing)', () => {
  it('extracts issuer, ticker, owner relationship, and the Code-P transaction', () => {
    const parsed = parseForm4Xml(REAL_FORM4_XML)
    expect(parsed.issuerCik).toBe('0001520006')
    expect(parsed.issuerName).toBe('Matador Resources Co')
    expect(parsed.issuerTicker).toBe('MTDR')
    expect(parsed.owners).toHaveLength(1)
    expect(parsed.owners[0]).toEqual({
      cik: '0002020286',
      name: 'Calvert Christopher P',
      isDirector: false,
      isOfficer: true,
      isTenPercentOwner: false,
      officerTitle: 'EVP and CFO',
    })
    expect(parsed.transactions).toHaveLength(1)
    expect(parsed.transactions[0]).toEqual({
      code: 'P',
      acquiredDisposed: 'A',
      shares: 2500,
      pricePerShare: 56.64,
      date: '2026-08-27',
    })
  })

  it('does not pick up nonDerivativeHolding (no transaction) as a transaction', () => {
    // The fixture's nonDerivativeHolding block has its own sharesOwnedFollowingTransaction/value
    // structure that could false-positive-match a naive "find any <value>" extractor -- confirm
    // only the one real nonDerivativeTransaction was counted.
    const parsed = parseForm4Xml(REAL_FORM4_XML)
    expect(parsed.transactions).toHaveLength(1)
  })

  it('returns an empty transactions array for a filing with only holdings, not P transactions', () => {
    const holdingOnly = REAL_FORM4_XML.replace(/<nonDerivativeTransaction>[\s\S]*?<\/nonDerivativeTransaction>/, '')
    const parsed = parseForm4Xml(holdingOnly)
    expect(parsed.transactions).toHaveLength(0)
  })
})

// Trimmed but structurally real atom feed fixtures -- field shapes (title format, category term,
// href, accession-number id, summary Filed: date) match the live captures in edgar.ts's file header.
const FORM4_ATOM_FIXTURE = `<?xml version="1.0" encoding="ISO-8859-1" ?>
<feed xmlns="http://www.w3.org/2005/Atom">
<entry>
<title>424B2 - CITIGROUP INC (0000831001) (Filer)</title>
<link rel="alternate" type="text/html" href="https://www.sec.gov/Archives/edgar/data/831001/000191870426025580/0001918704-26-025580-index.htm"/>
<summary type="html"> &lt;b&gt;Filed:&lt;/b&gt; 2026-08-31 &lt;b&gt;AccNo:&lt;/b&gt; 0001918704-26-025580</summary>
<category scheme="https://www.sec.gov/" label="form type" term="424B2"/>
<id>urn:tag:sec.gov,2008:accession-number=0001918704-26-025580</id>
</entry>
<entry>
<title>4 - Calvert Christopher P (0002020286) (Reporting)</title>
<link rel="alternate" type="text/html" href="https://www.sec.gov/Archives/edgar/data/1520006/000202028626000008/0002020286-26-000008-index.htm"/>
<summary type="html"> &lt;b&gt;Filed:&lt;/b&gt; 2026-08-31 &lt;b&gt;AccNo:&lt;/b&gt; 0002020286-26-000008</summary>
<category scheme="https://www.sec.gov/" label="form type" term="4"/>
<id>urn:tag:sec.gov,2008:accession-number=0002020286-26-000008</id>
</entry>
<entry>
<title>4 - Matador Resources Co (0001520006) (Issuer)</title>
<link rel="alternate" type="text/html" href="https://www.sec.gov/Archives/edgar/data/1520006/000202028626000008/0002020286-26-000008-index.htm"/>
<summary type="html"> &lt;b&gt;Filed:&lt;/b&gt; 2026-08-31 &lt;b&gt;AccNo:&lt;/b&gt; 0002020286-26-000008</summary>
<category scheme="https://www.sec.gov/" label="form type" term="4"/>
<id>urn:tag:sec.gov,2008:accession-number=0002020286-26-000008</id>
</entry>
</feed>`

const SC13D_ATOM_FIXTURE = `<?xml version="1.0" encoding="ISO-8859-1" ?>
<feed xmlns="http://www.w3.org/2005/Atom">
<entry>
<title>SC TO-I - SOME SHELL CORP (0009999999) (Filer)</title>
<link rel="alternate" type="text/html" href="https://www.sec.gov/Archives/edgar/data/9999999/000000000000000000/0000000000-26-000000-index.htm"/>
<summary type="html"> &lt;b&gt;Filed:&lt;/b&gt; 2026-08-31 &lt;b&gt;AccNo:&lt;/b&gt; 0000000000-26-000000</summary>
<category scheme="https://www.sec.gov/" label="form type" term="SC TO-I"/>
<id>urn:tag:sec.gov,2008:accession-number=0000000000-26-000000</id>
</entry>
<entry>
<title>SCHEDULE 13D/A - AMENDED CO (0008888888) (Subject)</title>
<link rel="alternate" type="text/html" href="https://www.sec.gov/Archives/edgar/data/8888888/000000000000000000/0000000000-26-000001-index.htm"/>
<summary type="html"> &lt;b&gt;Filed:&lt;/b&gt; 2026-08-31 &lt;b&gt;AccNo:&lt;/b&gt; 0000000000-26-000001</summary>
<category scheme="https://www.sec.gov/" label="form type" term="SCHEDULE 13D/A"/>
<id>urn:tag:sec.gov,2008:accession-number=0000000000-26-000001</id>
</entry>
<entry>
<title>SCHEDULE 13D - Five Narrow Lane LP (0001927401) (Filed by)</title>
<link rel="alternate" type="text/html" href="https://www.sec.gov/Archives/edgar/data/1927401/000190359626000330/0001903596-26-000330-index.htm"/>
<summary type="html"> &lt;b&gt;Filed:&lt;/b&gt; 2026-08-31 &lt;b&gt;AccNo:&lt;/b&gt; 0001903596-26-000330</summary>
<category scheme="https://www.sec.gov/" label="form type" term="SCHEDULE 13D"/>
<id>urn:tag:sec.gov,2008:accession-number=0001903596-26-000330</id>
</entry>
<entry>
<title>SCHEDULE 13D - Expion Energy, Inc. (0001894954) (Subject)</title>
<link rel="alternate" type="text/html" href="https://www.sec.gov/Archives/edgar/data/1894954/000190359626000330/0001903596-26-000330-index.htm"/>
<summary type="html"> &lt;b&gt;Filed:&lt;/b&gt; 2026-08-31 &lt;b&gt;AccNo:&lt;/b&gt; 0001903596-26-000330</summary>
<category scheme="https://www.sec.gov/" label="form type" term="SCHEDULE 13D"/>
<id>urn:tag:sec.gov,2008:accession-number=0001903596-26-000330</id>
</entry>
</feed>`

function fetchReturning(xml: string): typeof fetch {
  return vi.fn().mockResolvedValue({ ok: true, text: async () => xml }) as unknown as typeof fetch
}

describe('fetchLatestForm4Refs', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('throws a clear error when SEC_EDGAR_USER_AGENT is not set', async () => {
    vi.stubEnv('SEC_EDGAR_USER_AGENT', '')
    await expect(fetchLatestForm4Refs({ fetchImpl: fetchReturning(FORM4_ATOM_FIXTURE) })).rejects.toThrow(/SEC_EDGAR_USER_AGENT/)
  })

  it('excludes the 424B2 prefix-match noise and groups the Issuer/Reporting pair by accession number', async () => {
    vi.stubEnv('SEC_EDGAR_USER_AGENT', 'BotTrader-Test test@example.com')
    const refs = await fetchLatestForm4Refs({ fetchImpl: fetchReturning(FORM4_ATOM_FIXTURE) })
    expect(refs).toHaveLength(1)
    expect(refs[0].issuerCik).toBe('0001520006')
    expect(refs[0].issuerName).toBe('Matador Resources Co')
    expect(refs[0].owners).toEqual([{ cik: '0002020286', name: 'Calvert Christopher P' }])
    expect(refs[0].filedAt).toBe('2026-08-31')
  })
})

describe('fetchLatestFresh13DRefs', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('excludes SC TO-I noise and SCHEDULE 13D/A amendments, keeping only exact original 13Ds', async () => {
    vi.stubEnv('SEC_EDGAR_USER_AGENT', 'BotTrader-Test test@example.com')
    const refs = await fetchLatestFresh13DRefs({ fetchImpl: fetchReturning(SC13D_ATOM_FIXTURE) })
    expect(refs).toHaveLength(1)
    expect(refs[0].subjectName).toBe('Expion Energy, Inc.')
    expect(refs[0].subjectCik).toBe('0001894954')
    expect(refs[0].filers).toEqual([{ cik: '0001927401', name: 'Five Narrow Lane LP' }])
  })
})

describe('hasEdgarUserAgent', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('reflects whether SEC_EDGAR_USER_AGENT is set', () => {
    vi.stubEnv('SEC_EDGAR_USER_AGENT', '')
    expect(hasEdgarUserAgent()).toBe(false)
    vi.stubEnv('SEC_EDGAR_USER_AGENT', 'x y@z.com')
    expect(hasEdgarUserAgent()).toBe(true)
  })
})

function purchase(overrides: Partial<InsiderPurchase> = {}): InsiderPurchase {
  return {
    issuerCik: '0001111111',
    issuerName: 'Test Micro Cap Inc',
    ticker: 'TMCI',
    ownerCik: '0002222222',
    ownerName: 'Insider One',
    isOfficer: true,
    isDirector: false,
    isTenPercentOwner: false,
    officerTitle: 'CEO',
    shares: 1000,
    pricePerShare: 5,
    transactionDate: '2026-08-01',
    accessionNo: 'acc-1',
    filedAt: '2026-08-01',
    ...overrides,
  }
}

describe('detectInsiderClusters (pure sliding window)', () => {
  it('detects a cluster of 3 distinct insiders buying the same issuer within 15 days', () => {
    const purchases = [
      purchase({ ownerCik: 'A', transactionDate: '2026-08-01' }),
      purchase({ ownerCik: 'B', transactionDate: '2026-08-08' }),
      purchase({ ownerCik: 'C', transactionDate: '2026-08-14' }),
    ]
    const clusters = detectInsiderClusters(purchases)
    expect(clusters).toHaveLength(1)
    expect(clusters[0].insiderCount).toBe(3)
    expect(clusters[0].issuerCik).toBe('0001111111')
    expect(clusters[0].totalShares).toBe(3000)
    expect(clusters[0].totalDollars).toBe(15000)
  })

  it('does NOT flag only 2 distinct insiders even within the window', () => {
    const purchases = [purchase({ ownerCik: 'A', transactionDate: '2026-08-01' }), purchase({ ownerCik: 'B', transactionDate: '2026-08-08' })]
    expect(detectInsiderClusters(purchases)).toHaveLength(0)
  })

  it('does NOT flag 3 insiders spanning MORE than the window (e.g. 20 days)', () => {
    const purchases = [
      purchase({ ownerCik: 'A', transactionDate: '2026-08-01' }),
      purchase({ ownerCik: 'B', transactionDate: '2026-08-10' }),
      purchase({ ownerCik: 'C', transactionDate: '2026-08-21' }),
    ]
    expect(detectInsiderClusters(purchases)).toHaveLength(0)
  })

  it('does not cross-contaminate clusters between two different issuers', () => {
    const purchases = [
      purchase({ issuerCik: 'ISS-1', ticker: 'AAA', ownerCik: 'A', transactionDate: '2026-08-01' }),
      purchase({ issuerCik: 'ISS-1', ticker: 'AAA', ownerCik: 'B', transactionDate: '2026-08-05' }),
      purchase({ issuerCik: 'ISS-2', ticker: 'BBB', ownerCik: 'C', transactionDate: '2026-08-01' }),
      purchase({ issuerCik: 'ISS-2', ticker: 'BBB', ownerCik: 'D', transactionDate: '2026-08-05' }),
    ]
    // 2 insiders each, on two different issuers -- neither clears the 3-insider default threshold.
    expect(detectInsiderClusters(purchases)).toHaveLength(0)
  })

  it('respects a custom minDistinctInsiders/windowDays', () => {
    const purchases = [purchase({ ownerCik: 'A', transactionDate: '2026-08-01' }), purchase({ ownerCik: 'B', transactionDate: '2026-08-03' })]
    expect(detectInsiderClusters(purchases, { minDistinctInsiders: 2, windowDays: 5 })).toHaveLength(1)
    expect(detectInsiderClusters(purchases, { minDistinctInsiders: 2, windowDays: 1 })).toHaveLength(0)
  })
})

// Real Item 3/4 text captured live 2026-08-31/09-01 from two independent Schedule 13D
// primary_doc.xml filings -- see edgar.ts's fetchFresh13DPurpose comment. EXPION is a dilutive
// PIPE/convertible-financing deal; LEONABIO is an unrelated IP-licensing strategic collaboration
// that happens to use warrants as consideration -- a real false-positive case for the
// keyword-only dilution flag, kept as a test to document that limitation rather than hide it.
const EXPION_ITEM4_TEXT =
  'The securities were acquired for investment purposes. On August 21, 2026, FNL entered into a securities purchase agreement (the "Purchase Agreement") with Expion Energy, Inc. pursuant to which FNL purchased (i) an 8% Convertible Debenture Due August 21, 2029 in the aggregate principal amount of $4,500,000, and (ii) a Common Stock Purchase Warrant to purchase up to 1,058,609 shares of Common Stock. This was part of a private placement. FNL may also elect to purchase additional shares pursuant to the Additional Investment Right with an aggregate stated value of up to $91,000,000.'

const LEONABIO_ITEM4_TEXT =
  'The acquisition of securities of the issuer is part of a strategic collaboration as previously disclosed between Sermonix Pharmaceuticals, Inc. and the Issuer, as set forth in the previously disclosed License Agreement and Securities Purchase Agreement. Prefunded warrants to purchase shares of Common Stock of Issuer received by Sermonix Pharmaceuticals, Inc. were partial consideration for the licensing of intellectual property.'

describe('assessDilutionRisk (real captured text)', () => {
  it('flags multiple financing-structure terms on a real dilutive PIPE filing (Expion Energy)', () => {
    const flags = assessDilutionRisk(EXPION_ITEM4_TEXT)
    expect(flags).toContain('convertible debenture')
    expect(flags).toContain('warrant')
    expect(flags).toContain('private placement')
    expect(flags).toContain('additional investment right')
  })

  it('flags "warrant" on an unrelated licensing deal -- a disclosed false positive, not a bug', () => {
    const flags = assessDilutionRisk(LEONABIO_ITEM4_TEXT)
    expect(flags).toEqual(['warrant'])
  })

  it('flags nothing on plain, non-financing text', () => {
    expect(assessDilutionRisk('The Reporting Person acquired shares in the open market for investment purposes.')).toEqual([])
  })

  it('returns an empty array for null input', () => {
    expect(assessDilutionRisk(null)).toEqual([])
  })
})

function fresh13DRef(overrides: Partial<Fresh13DRef> = {}): Fresh13DRef {
  return {
    accessionNo: 'acc-1',
    indexUrl: 'https://www.sec.gov/Archives/edgar/data/1894954/000190359626000330/0001903596-26-000330-index.htm',
    filedAt: '2026-08-31',
    subjectCik: '0001894954',
    subjectName: 'Expion Energy, Inc.',
    filers: [{ cik: '0001927401', name: 'Five Narrow Lane LP' }],
    ...overrides,
  }
}

const PRIMARY_DOC_XML_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?><edgarSubmission xmlns="http://www.sec.gov/edgar/schedule13D">
  <formData>
    <items1To7>
      <item3>
        <fundsSource>${EXPION_ITEM4_TEXT}</fundsSource>
      </item3>
      <item4>
        <transactionPurpose>${EXPION_ITEM4_TEXT}</transactionPurpose>
      </item4>
    </items1To7>
  </formData>
</edgarSubmission>`

describe('fetchFresh13DPurpose', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('parses item3/fundsSource and item4/transactionPurpose from a real-shaped primary_doc.xml', async () => {
    vi.stubEnv('SEC_EDGAR_USER_AGENT', 'BotTrader-Test test@example.com')
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, text: async () => PRIMARY_DOC_XML_FIXTURE }) as unknown as typeof fetch
    const result = await fetchFresh13DPurpose(fresh13DRef(), fetchImpl)
    expect(result.transactionPurpose).toBe(EXPION_ITEM4_TEXT)
    expect(result.fundsSource).toBe(EXPION_ITEM4_TEXT)
  })

  it('degrades to nulls (not a throw) when primary_doc.xml is missing (pre-structured-format filing)', async () => {
    vi.stubEnv('SEC_EDGAR_USER_AGENT', 'BotTrader-Test test@example.com')
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, text: async () => '' }) as unknown as typeof fetch
    const result = await fetchFresh13DPurpose(fresh13DRef(), fetchImpl)
    expect(result).toEqual({ fundsSource: null, transactionPurpose: null })
  })

  it('degrades to nulls when the fetch itself throws', async () => {
    vi.stubEnv('SEC_EDGAR_USER_AGENT', 'BotTrader-Test test@example.com')
    const fetchImpl = vi.fn().mockRejectedValue(new Error('network error')) as unknown as typeof fetch
    const result = await fetchFresh13DPurpose(fresh13DRef(), fetchImpl)
    expect(result).toEqual({ fundsSource: null, transactionPurpose: null })
  })
})
