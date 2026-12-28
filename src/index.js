import { HttpError, json } from './http.js';
import { authRoute, currentUser } from './auth.js';
import { resourceRoute } from './resources.js';
import { changeStatus } from './status.js';

export default {
  async fetch(request, env) {
    try {
      const path = new URL(request.url).pathname;

      if (
        path === '/api/health' &&
        request.method === 'GET'
      ) {
        await env.DB.prepare('SELECT 1 AS ok').first();

        return json({ ok: true });
      }

      if (path.startsWith('/api/auth/')) {
        return await authRoute(request, env.DB, path);
      }

      const statusMatch = path.match(
        /^\/api\/tasks\/([^/]+)\/status\/?$/
      );

      if (statusMatch) {
        const user = await currentUser(request, env.DB);

        return await changeStatus(
          request,
          env.DB,
          statusMatch[1],
          user.id
        );
      }

      if (
        /^\/api\/(tasks|projects)(?:\/|$)/.test(path) ||
        path === '/api/statistics'
      ) {
        const user = await currentUser(request, env.DB);

        return await resourceRoute(
          request,
          env.DB,
          path,
          user.id
        );
      }

      if (
        path !== '/api' &&
        !path.startsWith('/api/') &&
        env.ASSETS
      ) {
        return await env.ASSETS.fetch(request);
      }

      return json({ error: 'Not found' }, 404);

    } catch (error) {
      if (error instanceof HttpError) {
        return json(
          { error: error.message },
          error.status
        );
      }

      console.error('Request failed', error.name);

      return json(
        { error: 'Internal server error' },
        500
      );
    }
  }
};