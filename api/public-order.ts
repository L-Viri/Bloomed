const RATE_WINDOW_MS = 15 * 60 * 1000
const MAX_REQUESTS_PER_IP = 8
const ipRequests = new Map<string, number[]>()

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}

function getClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')
  if (forwarded) {
    return forwarded.split(',')[0].trim() || 'unknown'
  }
  return request.headers.get('x-real-ip')?.trim() || 'unknown'
}

function checkIpRateLimit(ip: string, now: number): boolean {
  const cutoff = now - RATE_WINDOW_MS
  const existing = (ipRequests.get(ip) ?? []).filter((ts) => ts > cutoff)
  if (existing.length >= MAX_REQUESTS_PER_IP) {
    ipRequests.set(ip, existing)
    return false
  }
  existing.push(now)
  ipRequests.set(ip, existing)

  if (ipRequests.size > 500) {
    for (const [key, timestamps] of ipRequests) {
      const fresh = timestamps.filter((ts) => ts > cutoff)
      if (fresh.length === 0) ipRequests.delete(key)
      else ipRequests.set(key, fresh)
    }
  }
  return true
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return jsonResponse({ message: 'Invalid JSON request body.' }, 400)
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ message: 'Invalid order payload.' }, 400)
  }

  const payload = body as Record<string, unknown>
  if (typeof payload.website === 'string' && payload.website.trim().length > 0) {
    return jsonResponse({ message: 'Unable to submit order.' }, 400)
  }

  const clientIp = getClientIp(request)
  if (!checkIpRateLimit(clientIp, Date.now())) {
    return jsonResponse(
      { message: 'Too many order attempts from your connection. Please wait a few minutes.' },
      429,
    )
  }

  const turnstileSecret = process.env.TURNSTILE_SECRET_KEY?.trim()
  if (turnstileSecret) {
    const token = typeof payload.turnstile_token === 'string' ? payload.turnstile_token.trim() : ''
    if (!token) {
      return jsonResponse({ message: 'Please complete the verification check first.' }, 403)
    }
    const verifyForm = new URLSearchParams({
      secret: turnstileSecret,
      response: token,
      remoteip: clientIp,
    })
    const verifyResponse = await fetch(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: verifyForm,
      },
    )
    const verifyData = (await verifyResponse.json().catch(() => null)) as { success?: boolean } | null
    if (!verifyData?.success) {
      return jsonResponse({ message: 'Verification failed. Please refresh and try again.' }, 403)
    }
  }

  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL)?.trim()
  const supabaseAnonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY)?.trim()
  if (!supabaseUrl || !supabaseAnonKey) {
    return jsonResponse({ message: 'Order service is not configured.' }, 503)
  }

  const rpcPayload: Record<string, unknown> = {}
  const allowedRpcKeys = [
    'p_full_name',
    'p_contact_number',
    'p_messenger_account',
    'p_items',
    'p_add_greeting_card',
    'p_add_satin_ribbon',
    'p_gift_message',
    'p_fulfillment_type',
    'p_fulfillment_at',
    'p_delivery_address',
    'p_add_on_ids',
    'p_special_instructions',
  ] as const

  for (const key of allowedRpcKeys) {
    if (key in payload) {
      rpcPayload[key] = payload[key]
    }
  }

  const upstream = await fetch(
    `${supabaseUrl.replace(/\/$/, '')}/rest/v1/rpc/place_public_customer_order`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${supabaseAnonKey}`,
      },
      body: JSON.stringify(rpcPayload),
    },
  )

  const responseText = await upstream.text()
  return new Response(responseText, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('Content-Type') || 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}
