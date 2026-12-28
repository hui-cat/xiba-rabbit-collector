import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCommand, dailyCaption, parseCommand } from '../functions/_lib/commands.js';
import { clearTokenCache } from '../functions/_lib/qq-api.js';
import { ingestBytes, parseTags } from '../functions/_lib/store.js';
import { approvedAnalysis, createBaseEnv, fakePng } from './helpers/fake-env.js';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeEvent(id, content = '') {
  return {
    id,
    group_openid: 'GROUP1',
    content,
    author: { member_openid: 'MEMBER1', member_role: 'member', bot: false },
    attachments: [],
  };
}

function createMockFetch({ blockUrls = false } = {}) {
  const calls = { token: 0, messages: [], uploads: [], qr: 0 };
  const fetchImpl = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const parsed = new URL(url);

    if (parsed.hostname === 'api.bot.qq.com') {
      if (parsed.pathname === '/app/getAppAccessToken') {
        calls.token += 1;
        return jsonResponse({ access_token: 'test-token', expires_in: 7200 });
      }
      if (parsed.pathname.endsWith('/files')) {
        const body = JSON.parse(init.body);
        calls.uploads.push({ path: parsed.pathname, body });
        return jsonResponse({ file_info: `FILE-${calls.uploads.length}`, ttl: 300 });
      }
      if (parsed.pathname.endsWith('/messages')) {
        const body = JSON.parse(init.body);
        calls.messages.push({ path: parsed.pathname, body });
        if (blockUrls && body.msg_type === 0 && /https?:\/\//i.test(body.content || '')) {
          return jsonResponse({ err_code: 40054010, message: '不允许发送url' });
        }
        return jsonResponse({ id: `MESSAGE-${calls.messages.length}` });
      }
    }

    if (parsed.hostname === 'quickchart.io') {
      calls.qr += 1;
      return new Response(fakePng(99), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  return { calls, fetchImpl };
}

test('命令解析支持 @、前导斜杠和空白', () => {
  assert.equal(parseCommand('今日西八'), '今日西八');
  assert.equal(parseCommand('/随机西八'), '随机西八');
  assert.equal(parseCommand('  <@ABCDEF> 查看西八  '), '查看西八');
  assert.equal(parseCommand('<@!BOT> 今日西八'), '今日西八');
  assert.equal(parseCommand('今日西八是什么'), null);
  assert.equal(parseCommand('随便聊聊'), null);
  assert.equal(parseCommand(''), null);
});

test('今日 caption 固定为“今日西八是：标签列表”', () => {
  const caption = dailyCaption({ tags: JSON.stringify(['西八', '兔子', '无语', '暴躁']) });
  assert.equal(caption, '今日西八是：西八、兔子、无语、暴躁');
  assert.equal(dailyCaption({ tags: 'bad-json' }), '今日西八是：西八、兔子');
  assert.deepEqual(parseTags('["西八","兔子"]'), ['西八', '兔子']);
});

test('今日/随机/查看命令通过 QQ 官方接口被动回复，群内不发送 URL 刷屏', async () => {
  clearTokenCache();
  const env = createBaseEnv();
  const seeded = [];
  for (let i = 0; i < 2; i += 1) {
    const result = await ingestBytes(
      env,
      { bytes: fakePng(60 + i), mime: 'image/png', source: 'qq_group' },
      {
        classify: async () => ({
          ...approvedAnalysis,
          labels: i === 0 ? ['无语', '暴躁'] : ['震惊', '搞笑'],
          description: i === 0 ? '第一只兔子' : '第二只兔子',
        }),
      },
    );
    seeded.push(result.sticker);
  }
  assert.ok(seeded.every((item) => item.status === 'approved'));

  const { calls, fetchImpl } = createMockFetch();
  const options = { origin: 'https://xiba.example', fetchImpl, now: new Date('2026-12-29T01:00:00Z') };

  // 今日西八：上传图片 -> 文字（seq 1）-> 图片消息（seq 2）
  await handleCommand(env, makeEvent('event-daily-1'), '今日西八', options);
  assert.equal(calls.messages.length, 2);
  assert.equal(calls.messages[0].body.msg_type, 0);
  assert.match(calls.messages[0].body.content, /^今日西八是：西八、兔子、/);
  assert.equal(calls.messages[0].body.msg_id, 'event-daily-1');
  assert.equal(calls.messages[0].body.msg_seq, 1);
  assert.equal(calls.messages[1].body.msg_type, 7);
  assert.equal(calls.messages[1].body.msg_seq, 2);
  assert.equal(calls.messages[1].body.msg_id, 'event-daily-1');
  assert.equal(calls.messages[1].path, '/v2/groups/GROUP1/messages');
  assert.equal(calls.uploads.length, 1);
  assert.equal(calls.uploads[0].path, '/v2/groups/GROUP1/files');
  assert.equal(calls.uploads[0].body.file_type, 1);
  assert.ok(calls.uploads[0].body.file_data.length > 20);
  const firstDailyFile = calls.uploads[0].body.file_data;

  // 同一天第二次触发：仍是同一张图、同一个 caption，使用新的消息 ID 和 seq。
  await handleCommand(env, makeEvent('event-daily-2'), '今日西八', options);
  assert.equal(calls.uploads.length, 2);
  assert.equal(calls.uploads[1].body.file_data, firstDailyFile);
  assert.equal(
    calls.messages[2].body.content.replace('今日西八是：', ''),
    calls.messages[0].body.content.replace('今日西八是：', ''),
  );
  assert.equal(calls.messages[2].body.msg_id, 'event-daily-2');
  assert.equal(calls.messages[2].body.msg_seq, 1);
  assert.equal(calls.messages[3].body.msg_seq, 2);

  // 随机西八：只发一张图，不附加文字。
  const beforeRandom = calls.messages.length;
  await handleCommand(env, makeEvent('event-random'), '随机西八', options);
  assert.equal(calls.messages.length - beforeRandom, 1);
  assert.equal(calls.messages.at(-1).body.msg_type, 7);
  assert.equal(calls.messages.at(-1).body.msg_seq, 1);

  // 查看西八：二维码 + 一行提示，不包含 URL。
  const beforeView = calls.messages.length;
  const beforeUploads = calls.uploads.length;
  await handleCommand(env, makeEvent('event-view-1'), '查看西八', options);
  assert.equal(calls.messages.length - beforeView, 2);
  const hint = calls.messages[beforeView];
  assert.equal(hint.body.msg_type, 0);
  assert.match(hint.body.content, /^查看西八图库（共 2 张）/);
  assert.ok(!/https?:\/\//i.test(hint.body.content));
  assert.match(hint.body.content, /长按识别二维码/);
  assert.equal(hint.body.msg_seq, 1);
  assert.equal(calls.messages[beforeView + 1].body.msg_type, 7);
  assert.equal(calls.messages[beforeView + 1].body.msg_seq, 2);
  assert.equal(calls.uploads.length - beforeUploads, 1);
  assert.equal(calls.uploads.at(-1).body.file_name, 'xiba-gallery-qr.png');
  assert.equal(calls.qr, 1);

  // 二维码会缓存到 R2，第二次查看不再请求外部二维码服务。
  await handleCommand(env, makeEvent('event-view-2'), '查看西八', options);
  assert.equal(calls.qr, 1);
  assert.equal(calls.messages.length - beforeView, 4);
  assert.equal(calls.messages.at(-1).body.msg_seq, 2);
  assert.equal(calls.token, 1);

  // 文字链接模式被 QQ 以 40054010 拒绝时，自动退化到二维码。
  env.GALLERY_LINK_MODE = 'text';
  const blocked = createMockFetch({ blockUrls: true });
  const beforeFallback = blocked.calls.messages.length;
  await handleCommand(env, makeEvent('event-view-text'), '查看西八', {
    origin: 'https://xiba.example',
    fetchImpl: blocked.fetchImpl,
  });
  const fallbackMessages = blocked.calls.messages.slice(beforeFallback);
  assert.equal(fallbackMessages.length, 3);
  assert.match(fallbackMessages[0].body.content, /^查看西八图库（共 2 张）：https:\/\/xiba\.example\/gallery\//);
  assert.equal(fallbackMessages[0].body.msg_seq, 1);
  assert.equal(fallbackMessages[1].body.msg_type, 0);
  assert.ok(!/https?:\/\//i.test(fallbackMessages[1].body.content));
  assert.equal(fallbackMessages[1].body.msg_seq, 2);
  assert.equal(fallbackMessages[2].body.msg_type, 7);
  assert.equal(fallbackMessages[2].body.msg_seq, 3);
  assert.equal(blocked.calls.qr, 0);
  assert.equal(blocked.calls.token, 0);
});
