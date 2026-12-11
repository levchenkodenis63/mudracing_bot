import type { Env } from './bot/types';
import { logNotifyTick, logOutcome } from './bot/log';
import { handleTelegramWebhook, WEBHOOK_PATH } from './bot/webhook';
import { runNotificationTick } from './notify';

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

  /**
   * Cron-триггер `0 * * * *`: один тик рассылки.
   * Ошибки наружу не возвращаются — Telegram повторяет webhook, а не cron,
   * поэтому тик сам пишет код исхода, а сеть и D1 повторяются следующим часом.
   */
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    try {
      await runNotificationTick({ env, now: new Date(controller.scheduledTime) });
    } catch {
      logNotifyTick({
        code: 'db_error',
        sent: 0,
        failed: 0,
        uncertain: 0,
        skipped: 0,
        db: 0,
        telegram: 0,
      });
    }
  },
} satisfies ExportedHandler<Env>;
