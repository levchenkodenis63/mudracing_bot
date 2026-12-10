import type { Env } from './bot/types';
import { logOutcome } from './bot/log';
import { handleTelegramWebhook, WEBHOOK_PATH } from './bot/webhook';

function plainResponse(status: number, body: Record<string, unknown>, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname !== WEBHOOK_PATH) {
      logOutcome('not_found');
      return plainResponse(404, { ok: false, error: 'not_found' });
    }

    if (request.method !== 'POST') {
      logOutcome('unsupported_method');
      return plainResponse(405, { ok: false, error: 'method_not_allowed' }, { allow: 'POST' });
    }

    return handleTelegramWebhook(request, env);
  },
} satisfies ExportedHandler<Env>;
