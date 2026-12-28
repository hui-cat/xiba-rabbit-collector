import { json } from './_lib/http.js';

export function onRequestGet({ env }) {
  const imageBackend = env.IMAGES ? 'r2' : env.IMAGE_KV ? 'kv' : null;
  return json({
    ok: true,
    service: 'xiba-rabbit-collector',
    time: new Date().toISOString(),
    configured: {
      qq: Boolean(env.QQ_APP_ID && env.QQ_APP_SECRET),
      admin: Boolean(env.ADMIN_TOKEN),
      db: Boolean(env.DB),
      images: Boolean(imageBackend),
      imageBackend,
      workersAi: Boolean(env.AI),
    },
  });
}
