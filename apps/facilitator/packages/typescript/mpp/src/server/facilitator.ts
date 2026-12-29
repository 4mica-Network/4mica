import { SCHEME } from '../methods.js'

export interface GuaranteeReceiptResponse {
  receipt: string
  signature: string
}

export interface FacilitatorExtra {
  retryable?: boolean
  details?: unknown
  receipt?: GuaranteeReceiptResponse
}

export interface VerifyResponse {
  isValid: boolean
  invalidReason?: string
  invalidMessage?: string
  payer?: string
  extra?: FacilitatorExtra
}

export interface SettleResponse {
  success: boolean
  errorReason?: string
  errorMessage?: string
  payer?: string
  network?: string
  extra?: FacilitatorExtra
}

export interface CreditPayment {
  chainId: number
  asset: string
  amount: string
  payTo: string
  validation?: unknown
  payment: Record<string, unknown>
  signature: string
}

export class FacilitatorError extends Error {
  readonly name = 'FacilitatorError'
}

export class Facilitator {
  private readonly url: string

  constructor(
    url: string,
    private readonly fetchFn: typeof fetch = fetch
  ) {
    this.url = url.replace(/\/+$/, '')
  }

  verify(payment: CreditPayment): Promise<VerifyResponse> {
    return this.post<VerifyResponse>('verify', payment)
  }

  settle(payment: CreditPayment): Promise<SettleResponse> {
    return this.post<SettleResponse>('settle', payment)
  }

  private async post<T>(path: string, payment: CreditPayment): Promise<T> {
    const requirements = {
      scheme: SCHEME,
      network: `eip155:${payment.chainId}`,
      asset: payment.asset,
      amount: payment.amount,
      payTo: payment.payTo,
      extra: payment.validation ? { validation: payment.validation } : {},
    }
    const fetchFn = this.fetchFn
    let response: Response
    try {
      response = await fetchFn(`${this.url}/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          x402Version: 2,
          paymentPayload: {
            x402Version: 2,
            accepted: requirements,
            payload: { payload: payment.payment, signature: payment.signature },
          },
          paymentRequirements: requirements,
        }),
      })
    } catch (err) {
      throw new FacilitatorError(
        `facilitator /${path} unreachable: ${err instanceof Error ? err.message : String(err)}`
      )
    }
    const text = await response.text()
    if (!response.ok) {
      throw new FacilitatorError(`facilitator /${path} answered ${response.status}: ${text}`)
    }
    try {
      return JSON.parse(text) as T
    } catch {
      throw new FacilitatorError(`facilitator /${path} answered with invalid JSON`)
    }
  }
}
