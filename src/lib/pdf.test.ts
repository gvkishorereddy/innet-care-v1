import { describe, expect, it, vi } from 'vitest'

vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument: vi.fn() }))
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'pdf-worker.js' }))

import { getDocument } from 'pdfjs-dist'
import { extractPdfText, parsePlan } from './pdf'

describe('extractPdfText', () => {
  it.each([false, true])('releases PDF resources after extraction (page error: %s)', async (pageError) => {
    const destroy = vi.fn().mockResolvedValue(undefined)
    const getTextContent = vi.fn()
    if (pageError) getTextContent.mockRejectedValue(new Error('Page unreadable'))
    else getTextContent.mockResolvedValue({ items: [{ str: 'Benefits' }] })
    const task = {
      destroy,
      promise: Promise.resolve({ numPages: 1, getPage: async () => ({ getTextContent }) }),
    }
    vi.mocked(getDocument).mockReturnValue(task as unknown as ReturnType<typeof getDocument>)
    const file = { arrayBuffer: async () => new ArrayBuffer(0) } as File

    if (pageError) await expect(extractPdfText(file)).rejects.toThrow('Page unreadable')
    else await expect(extractPdfText(file)).resolves.toBe('Benefits')
    expect(destroy).toHaveBeenCalledOnce()
  })
})

describe('parsePlan', () => {
  it('rejects an unrelated PDF instead of using sample values', () => {
    const unrelated = 'Software engineer resume with experience in TypeScript, React, APIs, cloud infrastructure, and databases.'

    expect(() => parsePlan(unrelated, 'resume.pdf')).toThrow('does not appear to be a health insurance SBC')
  })

  it('rejects a document when too few plan values can be verified', () => {
    const vague = 'Summary of Benefits and Coverage. This health plan includes a deductible and covered services.'

    expect(() => parsePlan(vague, 'benefits.pdf')).toThrow('could not verify enough plan details')
  })

  it('extracts cited values and leaves missing benefits unknown', () => {
    const valid = [
      'Summary of Benefits and Coverage',
      'Overall deductible: $1,750 individual.',
      'Out-of-pocket limit: $6,900 individual.',
      'Covered services are available through the in-network health plan.',
    ].join('\n')

    const plan = parsePlan(valid, 'real-plan.pdf')

    expect(plan.deductible).toBe(1750)
    expect(plan.outOfPocketMax).toBe(6900)
    expect(plan.specialistCopay).toBeNull()
    expect(plan.specialistCoinsurance).toBeNull()
    expect(plan.citations).toHaveLength(2)
  })

  it('uses the amount following each label instead of reusing the first amount', () => {
    const valid = [
      'Summary of Benefits and Coverage',
      'Overall Deductible: $1,500 individual. Out-of-pocket maximum: $6,000 individual.',
      'Specialist visit: $50 copay. Covered services use the in-network health plan.',
    ].join(' ')

    const plan = parsePlan(valid, 'test-plan.pdf')

    expect(plan.deductible).toBe(1500)
    expect(plan.outOfPocketMax).toBe(6000)
    expect(plan.specialistCopay).toBe(50)
    expect(new Set(plan.citations.map((item) => item.excerpt)).size).toBe(3)
    expect(plan.citations.every((item) => !/\$[\d,]*…$/.test(item.excerpt))).toBe(true)
  })

  it('handles spaced SBC labels, coinsurance, drug subtiers, and a no-referral answer', () => {
    const cigna = [
      [
        'Summary of Benefits and Coverage: What this Plan Covers & What You Pay for Covered Services',
        'Cigna Health and Life Insurance Co.: Connect Silver 3250/4900 Indiv Medical/Rx Deductible',
        'Coverage for: Individual & Family | Plan Type: EPO',
        'What is the overall deductible? $3,250 person/ $6,500 family.',
        'What is the out-of- pocket limit for this plan? $9,200 person/ $18,400 family.',
      ].join(' '),
      [
        'Do you need a referral to see a specialist? No. You can see the specialist you choose without a referral.',
        'Primary care visit to treat an injury or illness $25 copayment/visit, deductible does not apply.',
        'Specialist visit $95 copayment/visit, deductible does not apply.',
      ].join(' '),
      [
        'Generic drugs Preferred Generic: $3 copayment (retail) / $7.50 copayment (home delivery); deductible does not apply.',
        'Generic: $15 copayment (retail) / $37.50 copayment (home delivery); deductible does not apply.',
        'Preferred brand drugs 46% coinsurance (retail/home delivery).',
        'Emergency room care 50% coinsurance.',
        'Urgent care $30 copayment/visit, deductible does not apply.',
      ].join(' '),
    ].join('\n---PAGE_BREAK---\n')

    const plan = parsePlan(cigna, 'opaque-filename.pdf')

    expect(plan.planName).toBe('Connect Silver 3250/4900 Indiv Medical/Rx Deductible')
    expect(plan.networkName).toContain('EPO')
    expect(plan.deductible).toBe(3250)
    expect(plan.familyDeductible).toBe(6500)
    expect(plan.outOfPocketMax).toBe(9200)
    expect(plan.familyOutOfPocketMax).toBe(18400)
    expect(plan.primaryCareCopay).toBe(25)
    expect(plan.specialistCopay).toBe(95)
    expect(plan.urgentCareCopay).toBe(30)
    expect(plan.emergencyRoomCopay).toBeNull()
    expect(plan.emergencyRoomCoinsurance).toBe(50)
    expect(plan.preferredGenericDrugCopay).toBe(3)
    expect(plan.genericDrugCopay).toBe(15)
    expect(plan.preferredBrandDrugCoinsurance).toBe(46)
    expect(plan.referralRequired).toBe(false)
  })
})
