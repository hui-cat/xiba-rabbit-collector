import test from 'node:test';
import assert from 'node:assert/strict';
import { handleEvent, autoCollectEnabled, groupCollectionAllowed } from '../functions/_lib/events.js';
import { listGallery } from '../functions/_lib/store.js';
import { approvedAnalysis, createBaseEnv, fakePng } from './helpers/fake-env.js';

function imageEvent(id = 'message-1') {
  return {
    id: 'outer-event-1',
    op: 0,
    t: 'GROUP_MESSAGE_CREATE',
    s: 1,
    d: {
      id,
      group_openid: 'GROUP1',
      content: '',
      author: { member_openid: 'MEMBER1', member_role: 'member', bot: false },
      attachments: [
        {
          url: 'https://qq.example/image',
          content_type: 'image/png',
          width: 128,
          height: 128,
          size: 20,
        },
      ],
    },
  };
}

test('群全量消息中的图片会被下载、识别并收录，不保存群号或发送者', async () => {
  const env = createBaseEnv();
  let fetched = '';
  const fetchImpl = async (url) => {
    fetched = String(url);
    return new Response(fakePng(70), { headers: { 'content-type': 'image/png' } });
  };
  let classified = 0;
  await handleEvent(env, imageEvent(), {
    fetchImpl,
    classify: async () => {
      classified += 1;
      return approvedAnalysis;
    },
    now: new Date('2026-12-29T01:00:00Z'),
  });
  assert.equal(fetched, 'https://qq.example/image');
  assert.equal(classified, 1);
  const gallery = await listGallery(env);
  assert.equal(gallery.total, 1);
  assert.equal(gallery.items[0].width, 128);
  const row = await env.DB.prepare('SELECT * FROM stickers WHERE id = ?').bind(gallery.items[0].id).first();
  assert.equal(row.source, 'qq_group');
  assert.equal(row.width, 128);
  assert.equal('group_openid' in row, false);
  assert.equal('author' in row, false);
});

test('关闭自动收录或用 allowlist 排除群时不下载图片', async () => {
  const env = createBaseEnv();
  env.AUTO_COLLECT = 'false';
  let called = false;
  await handleEvent(env, imageEvent('ignored-1'), {
    fetchImpl: async () => {
      called = true;
      return new Response(fakePng(71), { headers: { 'content-type': 'image/png' } });
    },
    classify: async () => approvedAnalysis,
  });
  assert.equal(called, false);

  env.AUTO_COLLECT = 'true';
  env.COLLECT_GROUP_ALLOWLIST = 'OTHER_GROUP';
  await handleEvent(env, imageEvent('ignored-2'), {
    fetchImpl: async () => {
      called = true;
      return new Response(fakePng(72), { headers: { 'content-type': 'image/png' } });
    },
    classify: async () => approvedAnalysis,
  });
  assert.equal(called, false);
  assert.equal(autoCollectEnabled(env), true);
  assert.equal(groupCollectionAllowed(env, 'OTHER_GROUP'), true);
  assert.equal(groupCollectionAllowed(env, 'GROUP1'), false);
});

test('机器人自己的消息和未知事件不会触发处理', async () => {
  const env = createBaseEnv();
  const payload = imageEvent();
  payload.d.author.bot = true;
  let called = false;
  await handleEvent(env, payload, {
    fetchImpl: async () => {
      called = true;
      return new Response(fakePng(73));
    },
    classify: async () => approvedAnalysis,
  });
  await handleEvent(env, { ...imageEvent(), t: 'GROUP_ADD_ROBOT' }, {});
  assert.equal(called, false);
  assert.equal((await listGallery(env)).total, 0);
});
