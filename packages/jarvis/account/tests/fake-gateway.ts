/**
 * A loopback stand-in for the URJARVIS account gateway: `{success, message, data}` bodies, HTTP 401 OpenAI-style
 * `error` bodies for invalid bearer tokens, `urj_session_v2_` session tokens, OAuth 2.0 + PKCE code exchange, and
 * Anthropic-style SSE on `/v1/messages`.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** One request the fake gateway received. */
export interface GatewayRequest {
  readonly method: string
  readonly path: string
  readonly authorization: string | undefined
  readonly body: unknown
}

/** Behaviour knobs and the recorded traffic. */
export interface FakeGateway {
  readonly origin: string
  readonly requests: GatewayRequest[]
  /** Session tokens the gateway accepts. */
  readonly live: Set<string>
  /** Answer for `GET /api/urjarvis/model-catalog`. */
  catalog: unknown
  /** SSE body for a streaming `POST /v1/messages`. */
  messages: string
  /**
   * Answer for a non-streaming `POST /v1/messages`, as the gateway relays a DeepSeek channel's native web search:
   * the HTTP status and the JSON body.
   */
  search: { status: number; body: unknown }
  /** Session lifetime in seconds. */
  ttlSeconds: number
  /** Remaining quota the gateway reports. */
  quota: number
  /** Answer every account route with the rate limiter's bare HTTP 429. */
  busy: boolean
  /** People who registered with this account's invite code. */
  invited: number
  /** The account's password, which `password/change` replaces. */
  password: string
  /** `enterprise_context` of each session response; `membership/redeem` with {@link ENTERPRISE_INVITE} fills it. */
  enterprise: unknown
  /** How a new top-up order is paid: Alipay QR code or an epay page. */
  payment: 'alipay' | 'epay'
  /** Top-up orders by id. */
  readonly orders: Map<string, FakeOrder>
  /** Settle a pending order as paid, crediting its quota, as the payment webhook does. */
  pay(orderId: string): void
  close(): Promise<void>
}

/** One top-up order in the fake gateway. */
export interface FakeOrder {
  status: 'pending' | 'success' | 'failed'
  readonly paidAmount: number
  readonly expectedQuota: number
}

/** Tokens per yuan in the fake gateway's price. */
export const TOKENS_PER_YUAN = 50_000
/** A 1x1 PNG, as the gateway's QR image is a PNG data URL. */
export const QR_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

/** A DeepSeek channel's answer to a native web search request, as the gateway relays it unchanged. */
export const SEARCH_ANSWER = {
  id: 'msg_search_1', type: 'message', role: 'assistant', model: 'deepseek-v4-flash',
  content: [
    { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: '贾维斯' } },
    {
      type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1',
      content: [
        { type: 'web_search_result', url: 'https://a.example.test/', title: 'A', page_age: '2026-11-20', encrypted_content: 'e1' },
        { type: 'web_search_result', url: 'https://b.example.test/', title: 'B', encrypted_content: 'e2' },
      ],
    },
    { type: 'text', text: '找到了。', citations: [{ type: 'web_search_result_location', url: 'https://a.example.test/', title: 'A', cited_text: 'A 的摘录' }] },
  ],
  stop_reason: 'end_turn',
  usage: { input_tokens: 12, output_tokens: 6, server_tool_use: { web_search_requests: 1 } },
}

export const PHONE = '13800001234'
/** The fake account's own invite code, in the gateway's 10-character base32 form. */
export const INVITE = 'MFRGGZDFMZ'
export const PASSWORD = 'correct-horse-1'
/** The gateway user name of the fake account. */
export const USER_ID = 'urj_phone_0123456789abcdef'
/** An enterprise invitation code the fake gateway redeems; `RATELIMITED` is answered as too many attempts. */
export const ENTERPRISE_INVITE = 'ENTINVITE2345ABCDEFGH'
/** `enterprise_context` after redeeming {@link ENTERPRISE_INVITE}. */
export const ENTERPRISE_CONTEXT = { enterprise: { id: 7, code: 'acme', name: '示例科技' }, department: { id: 9, name: '设计部' }, role: 'member' }

export const CATALOG = {
  schema_version: '1.0.0',
  catalog_version: 'test-1',
  price_version: 'p1',
  generated_at: 1,
  default_model_id: 'urj-pro',
  models: [
    { id: 'urj-fast', label: '贾维斯 Fast', description: '快速', sort_order: 2, enabled: true, is_default: false,
      capabilities: ['tools'], supports_reasoning: false, protocol: 'chat_completions', relative_price: 1, price_label: '¥1/2/M', agent_tier: 'structured' },
    { id: 'urj-pro', label: '贾维斯 Pro', description: '旗舰', sort_order: 1, enabled: true, is_default: true,
      capabilities: ['reasoning', 'vision'], supports_reasoning: true, protocol: 'responses', relative_price: 4, price_label: '¥4/16/M', agent_tier: 'full' },
    { id: 'urj-off', label: 'Off', description: '', sort_order: 3, enabled: false, is_default: false,
      capabilities: [], supports_reasoning: false, protocol: 'responses', relative_price: 1, price_label: '未定价', agent_tier: 'minimal' },
  ],
}

const sse = (events: Array<Record<string, unknown>>) =>
  events.map(event => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join('')

export const HELLO_SSE = sse([
  { type: 'message_start', message: { id: 'msg_1', model: 'urj-pro', usage: { input_tokens: 12, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '你好，我是贾维斯' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
  { type: 'message_stop' },
])

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString('utf8')
  if (text === '') return undefined
  try { return JSON.parse(text) } catch { return text }
}

/**
 * Start the fake gateway on an ephemeral loopback port.
 * @returns the running gateway.
 */
export async function startFakeGateway(): Promise<FakeGateway> {
  let issued = 0
  // Tests replace the catalog with other shapes, including malformed ones.
  const catalog: unknown = CATALOG
  const enterprise: unknown = null
  const state = {
    requests: [] as GatewayRequest[],
    live: new Set<string>(),
    catalog,
    messages: HELLO_SSE,
    search: { status: 200, body: SEARCH_ANSWER },
    ttlSeconds: 3600,
    quota: 5_000_000,
    busy: false,
    invited: 0,
    password: PASSWORD,
    enterprise,
    payment: 'alipay' as 'alipay' | 'epay',
    orders: new Map<string, FakeOrder>(),
  }
  let orderCount = 0
  const pay = (orderId: string): void => {
    const order = state.orders.get(orderId)
    if (order === undefined || order.status !== 'pending') return
    order.status = 'success'
    state.quota += order.expectedQuota
  }
  const orderFields = (orderId: string, order: FakeOrder): Record<string, unknown> => ({
    order_id: orderId, status: order.status, paid_amount: order.paidAmount, paid_currency: 'CNY', expected_quota: order.expectedQuota,
    ...order.status === 'success' ? { credited_quota: order.expectedQuota } : {},
  })
  const issue = (): Record<string, unknown> => {
    issued++
    const now = 1_700_000_000 + issued
    const token = `urj_session_v2_${issued}_${now + state.ttlSeconds}_sig${issued}`
    state.live.add(token)
    return {
      user_id: USER_ID, phone: PHONE, account_kind: 'personal', plan: 'free', quota_remaining: state.quota,
      session_token: token, session_expires_at: now + state.ttlSeconds, effective_at: now, api_credential_level: 1,
      enterprise_context: state.enterprise, personal_invite_code: INVITE, personal_invite_redeemed_count: state.invited,
      available_identities: [{ type: 'individual' }],
    }
  }
  const json = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }
  const refuse = (response: ServerResponse, message: string) => { json(response, 200, { success: false, message }) }
  const bearer = (request: IncomingMessage) => {
    const header = request.headers.authorization
    return header?.startsWith('Bearer ') === true ? header.slice(7) : undefined
  }
  const server: Server = createServer((request, response) => {
    void (async () => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname
      const body = await readBody(request)
      state.requests.push({ method: request.method ?? '', path, authorization: request.headers.authorization, body })
      const fields = (typeof body === 'object' && body !== null ? body : {}) as Record<string, string>
      if (state.busy && path.startsWith('/api/urjarvis/')) {
        response.writeHead(429)
        response.end()
        return
      }
      const authenticated = () => {
        const token = bearer(request)
        if (token !== undefined && state.live.has(token)) return token
        json(response, 401, { error: { message: '无效的令牌', type: 'new_api_error' } })
        return undefined
      }
      switch (`${request.method} ${path}`) {
        case 'POST /api/urjarvis/login':
          if (fields.phone !== PHONE || fields.password !== state.password) { refuse(response, '手机号或密码错误'); return }
          json(response, 200, { success: true, message: '', data: issue() })
          return
        case 'POST /api/urjarvis/oauth/exchange': {
          if (!['google', 'microsoft', 'apple'].includes(fields.provider ?? '')) { refuse(response, 'unsupported oauth provider'); return }
          if (fields.code !== 'oauth-valid-code') { refuse(response, 'invalid authorization code'); return }
          if (typeof fields.code_verifier !== 'string' || fields.code_verifier.length < 43) { refuse(response, 'invalid pkce verifier'); return }
          const base = issue()
          delete base.phone
          delete base.personal_invite_code
          json(response, 200, {
            success: true,
            message: '',
            data: {
              ...base,
              user_id: `urj_${fields.provider}_alice`,
              email: 'alice@example.com',
              display_name: 'Alice',
              auth_provider: fields.provider,
              quota_remaining: 0,
            },
          })
          return
        }
        case 'POST /api/urjarvis/register':
        case 'POST /api/urjarvis/password/reset':
          if (fields.sms_code !== '246810') { refuse(response, '验证码错误或已过期'); return }
          json(response, 200, { success: true, message: '', data: issue() })
          return
        case 'POST /api/urjarvis/password/change':
          // As the gateway checks it: the account, then the old password, then the SMS code; no session needed.
          if (fields.user_id !== undefined && fields.user_id !== USER_ID) { refuse(response, 'record not found'); return }
          if (fields.phone !== PHONE) { refuse(response, 'phone already belongs to another urjarvis account'); return }
          if (fields.password !== state.password) { refuse(response, 'old password is incorrect'); return }
          if (fields.sms_code !== '246810') { refuse(response, '验证码错误或已过期'); return }
          state.password = fields.new_password ?? ''
          json(response, 200, { success: true, message: '', data: issue() })
          return
        case 'POST /api/urjarvis/membership/redeem': {
          if (authenticated() === undefined) return
          if (fields.code === 'RATELIMITED') {
            json(response, 429, { success: false, message: 'too many redeem attempts, please try again later', error_code: 'redeem_rate_limited' })
            return
          }
          if (fields.code !== ENTERPRISE_INVITE) {
            json(response, 403, { success: false, message: 'invitation code is not redeemable', error_code: 'invitation_not_redeemable' })
            return
          }
          if (state.enterprise !== null) {
            json(response, 409, { success: false, message: 'user already has an active enterprise membership', error_code: 'already_in_active_enterprise' })
            return
          }
          state.enterprise = ENTERPRISE_CONTEXT
          json(response, 200, { success: true, data: { membership: { id: 1, role: 'member', status: 'active' }, enterprise_context: ENTERPRISE_CONTEXT } })
          return
        }
        case 'POST /api/urjarvis/sms/send':
          json(response, 200, { success: true, message: '', data: { phone: '138****1234', scene: fields.scene } })
          return
        case 'POST /api/urjarvis/status': {
          const token = authenticated()
          if (token === undefined) return
          json(response, 200, { success: true, message: '', data: issue() })
          return
        }
        case 'POST /api/urjarvis/recharge': {
          if (authenticated() === undefined) return
          const amount = Number((body as Record<string, unknown>).paid_amount)
          if (!(amount > 0)) { refuse(response, 'amount must be positive'); return }
          const orderId = `urj_order_${String(++orderCount).padStart(16, '0')}`
          const order: FakeOrder = { status: 'pending', paidAmount: amount, expectedQuota: amount * TOKENS_PER_YUAN }
          state.orders.set(orderId, order)
          const payment = state.payment === 'alipay'
            ? { payment_provider: 'alipay', payment_method: 'alipay', payment_url: 'https://qr.alipay.com/fake-order',
              payment_params: { qr_code: 'https://qr.alipay.com/fake-order', qr_image: QR_PNG } }
            : { payment_provider: 'epay', payment_method: 'alipay', payment_url: 'https://pay.example.test/submit.php',
              payment_params: { pid: '1001', type: 'alipay', out_trade_no: orderId, money: amount.toFixed(2), sign: 'f00d', sign_type: 'MD5' } }
          json(response, 200, { success: true, message: '', data: { ...issue(), ...orderFields(orderId, order), ...payment } })
          return
        }
        case 'POST /api/urjarvis/recharge/status': {
          if (authenticated() === undefined) return
          const order = state.orders.get(fields.order_id ?? '')
          if (order === undefined) { refuse(response, 'record not found'); return }
          json(response, 200, { success: true, message: '', data: { ...issue(), ...orderFields(fields.order_id!, order) } })
          return
        }
        case 'GET /api/urjarvis/model-catalog':
          if (authenticated() === undefined) return
          json(response, 200, { success: true, message: '', data: state.catalog })
          return
        case 'POST /v1/messages':
          if (authenticated() === undefined) return
          if ((body as { stream?: unknown } | undefined)?.stream !== true) {
            json(response, state.search.status, state.search.body)
            return
          }
          response.writeHead(200, { 'content-type': 'text/event-stream' })
          response.end(state.messages)
          return
        default:
          json(response, 404, { success: false, message: 'not found' })
      }
    })()
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address() as AddressInfo
  return Object.assign(state, {
    pay,
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve, reject) => { server.close((error) => { if (error) reject(error); else resolve() }) }),
  })
}
