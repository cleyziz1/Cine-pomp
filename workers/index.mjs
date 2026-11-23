import legacy from '../src/worker.js';
import { createMediaApi, MEDIA_PREFIX } from './media-api.mjs';

export { WatchTogetherRoomDO } from '../src/worker.js';

const media = createMediaApi({
  async authorize(request, env, ctx) {
    const token = request.headers.get('Authorization');
    if (!token?.startsWith('Bearer ')) return false;
    const auth = await legacy.fetch(new Request(new URL('/api/auth/me', request.url), {
      headers: { Authorization: token }
    }), env, ctx);
    return auth.ok && (await auth.json()).role === 'admin';
  }
});

export default {
  ...legacy,
  fetch(request, env, ctx) {
    if (new URL(request.url).pathname.startsWith(MEDIA_PREFIX)) return media(request, env, ctx);
    return legacy.fetch(request, env, ctx);
  }
};
