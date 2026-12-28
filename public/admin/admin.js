const STATUS_LABELS = {
  pending: '待审核',
  approved: '已通过',
  rejected: '已拒绝',
  processing: '处理中',
};

const STATUS_ACTIONS = {
  pending: ['approve', 'reject', 'reclassify', 'delete'],
  approved: ['reclassify', 'reject', 'delete'],
  rejected: ['delete'],
  processing: ['delete'],
};

const SOURCE_LABELS = {
  qq_group: '群聊收录',
  web: '网络投稿',
  admin: '管理后台',
};

const ERROR_LABELS = {
  unauthorized: '管理令牌无效或已过期',
  admin_disabled: '管理后台尚未启用：请先配置 ADMIN_TOKEN',
  image_missing: '原图已经不存在，无法执行该操作',
  not_found: '这条记录不存在',
  invalid_id: '图片 ID 无效',
  invalid_json: '请求格式无效',
  invalid_url: '图片 URL 无效',
  url_required: '请填写图片 URL',
  image_too_large: '图片超过 5MB 限制',
  unsupported_image_format: '不支持的图片格式（仅支持 PNG/JPG/GIF/WebP）',
  vision_api_key_missing: '未配置视觉模型 API Key',
  workers_ai_not_bound: '未绑定 Workers AI',
  blob_binding_missing: '未绑定图片存储（KV 或 R2）',
  images_not_configured: '未绑定图片存储（KV 或 R2）',
};

const TOKEN_KEY = 'xiba-admin-token';

const state = {
  token: '',
  status: 'pending',
  q: '',
  page: 1,
  totalPages: 1,
  itemImageUrls: new Map(),
  objectUrls: [],
};

const elements = {
  loginPanel: document.querySelector('#login-panel'),
  loginForm: document.querySelector('#login-form'),
  loginError: document.querySelector('#login-error'),
  tokenInput: document.querySelector('#token-input'),
  dashboard: document.querySelector('#dashboard'),
  adminMessage: document.querySelector('#admin-message'),
  adminStatus: document.querySelector('#admin-status'),
  adminGrid: document.querySelector('#admin-grid'),
  adminEmpty: document.querySelector('#admin-empty'),
  adminPagination: document.querySelector('#admin-pagination'),
  adminPrev: document.querySelector('#admin-prev'),
  adminNext: document.querySelector('#admin-next'),
  adminPageLabel: document.querySelector('#admin-page-label'),
  searchForm: document.querySelector('#admin-search-form'),
  searchInput: document.querySelector('#admin-search-input'),
  tabs: document.querySelector('#status-tabs'),
  ingestForm: document.querySelector('#ingest-form'),
  ingestInput: document.querySelector('#ingest-url'),
  refreshQr: document.querySelector('#refresh-qr'),
  refreshList: document.querySelector('#refresh-list'),
  logout: document.querySelector('#logout'),
  lightbox: document.querySelector('#admin-lightbox'),
  lightboxImage: document.querySelector('#admin-lightbox-image'),
  lightboxTags: document.querySelector('#admin-lightbox-tags'),
  lightboxDescription: document.querySelector('#admin-lightbox-description'),
  lightboxClose: document.querySelector('#admin-lightbox-close'),
};

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function errorLabel(code) {
  if (!code) return '操作失败';
  const key = String(code).toLowerCase();
  return ERROR_LABELS[key] || `操作失败（${code}）`;
}

function setLoginError(message) {
  elements.loginError.textContent = message;
  elements.loginError.hidden = !message;
}

function showMessage(message, type = '') {
  elements.adminMessage.textContent = message;
  elements.adminMessage.className = `notice admin-message${type ? ` ${type}` : ''}`;
  elements.adminMessage.hidden = !message;
}

function revokeObjectUrls() {
  for (const url of state.objectUrls) URL.revokeObjectURL(url);
  state.objectUrls = [];
  state.itemImageUrls = new Map();
}

function expireSession(message = '管理令牌无效或已过期，请重新输入。') {
  state.token = '';
  sessionStorage.removeItem(TOKEN_KEY);
  revokeObjectUrls();
  elements.dashboard.hidden = true;
  elements.loginPanel.hidden = false;
  elements.tokenInput.value = '';
  setLoginError(message);
  showMessage('');
  elements.loginPanel.scrollIntoView({ block: 'start', behavior: 'smooth' });
  elements.tokenInput.focus();
}

async function apiFetch(path, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('authorization', `Bearer ${state.token}`);
  headers.set('accept', 'application/json');
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const response = await fetch(path, { ...init, headers });
  if (response.status === 401) {
    expireSession();
    throw new Error('UNAUTHORIZED');
  }
  return response;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', { hour12: false });
}

function addChips(container, tags) {
  container.replaceChildren();
  for (const tag of tags) container.append(make('span', 'chip', tag));
  if (!tags.length) container.append(make('span', 'chip', '暂无标签'));
}

function updateTabs(counts = {}) {
  for (const button of elements.tabs.querySelectorAll('.tab')) {
    const status = button.dataset.status || '';
    const active = status === state.status;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
    const count = status ? counts[status] || 0 : Object.values(counts).reduce((sum, value) => sum + value, 0);
    const badge = button.querySelector('span');
    if (badge) badge.textContent = String(count);
  }
}

async function loadAdminImage(item, img, wrapper) {
  try {
    const response = await apiFetch(`/api/admin/image/${item.id}`);
    if (!response.ok) throw new Error('IMAGE_FETCH_FAILED');
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    state.objectUrls.push(objectUrl);
    state.itemImageUrls.set(item.id, objectUrl);
    img.src = objectUrl;
    img.tabIndex = 0;
    img.setAttribute('role', 'button');
    img.setAttribute('aria-label', `查看大图：${item.tags.join('、') || '表情包'}`);
    const open = () => openLightbox(item, objectUrl);
    img.addEventListener('click', open);
    img.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
  } catch (error) {
    if (error?.message === 'UNAUTHORIZED') return;
    wrapper.replaceChildren(make('div', 'admin-image-placeholder', '图片加载失败，可能已被清理。'));
  }
}

function openLightbox(item, objectUrl) {
  if (!objectUrl) return;
  elements.lightboxImage.src = objectUrl;
  elements.lightboxImage.alt = `西八兔子表情包：${item.tags.join('、') || '未命名'}`;
  addChips(elements.lightboxTags, item.tags);
  elements.lightboxDescription.textContent = item.description || '没有额外描述。';
  if (typeof elements.lightbox.showModal === 'function') elements.lightbox.showModal();
}

async function runAction(action, item) {
  if (action === 'delete' && !window.confirm('永久删除这张图片及其记录？此操作不可恢复。')) return;
  if (action === 'reject' && !window.confirm('拒绝这张图片并删除已保存的图片？')) return;
  if (action === 'reclassify' && !window.confirm('重新调用视觉模型识别这张图？会消耗一次 Workers AI 额度。')) return;

  try {
    const response = await apiFetch('/api/admin/action', {
      method: 'POST',
      body: JSON.stringify({ action, id: item.id }),
    });
    const data = await readJson(response);
    if (response.status === 503) {
      showMessage(errorLabel(data.error), 'error');
      return;
    }
    if (!response.ok) {
      showMessage(errorLabel(data.error), 'error');
      return;
    }
    const labels = { approve: '已通过审核', reject: '已拒绝并删除图片', delete: '已删除', reclassify: '已重新识别' };
    showMessage(labels[action] || '操作完成', 'success');
    await loadList();
  } catch (error) {
    if (error?.message === 'UNAUTHORIZED') return;
    showMessage('请求失败，请检查网络后重试。', 'error');
  }
}

function actionButton(label, className, handler) {
  const button = make('button', `btn btn-small${className ? ` ${className}` : ''}`, label);
  button.type = 'button';
  button.addEventListener('click', handler);
  return button;
}

function renderCard(item) {
  const card = make('article', 'admin-card');

  const top = make('div', 'admin-card-top');
  top.append(
    make('span', `status-badge ${item.status}`, STATUS_LABELS[item.status] || item.status),
    make('span', 'card-id', `#${item.id.slice(0, 10)}`),
  );

  const imageWrap = make('div', 'admin-image-wrap');
  if (item.hasImage) {
    const img = make('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = `西八兔子候选：${item.tags.join('、') || '未命名'}`;
    imageWrap.append(img);
    loadAdminImage(item, img, imageWrap);
  } else {
    imageWrap.append(make('div', 'admin-image-placeholder', '没有保存图片'));
  }

  const body = make('div', 'admin-card-body');
  const chips = make('div', 'chips');
  addChips(chips, item.tags);
  body.append(chips);

  if (item.description) body.append(make('p', 'admin-desc', item.description));

  const confidence = Math.round(Number(item.confidence || 0) * 100);
  body.append(make(
    'p',
    'admin-meta',
    `置信度 ${confidence}% · ${SOURCE_LABELS[item.source] || item.source || '未知来源'} · 创建 ${formatDate(item.createdAt)}`,
  ));
  if (item.reason) body.append(make('p', 'admin-meta', `判断理由：${item.reason}`));

  if (item.ocrText) {
    const details = make('details', 'admin-ocr');
    details.append(make('summary', '', 'OCR 文本'));
    details.append(make('pre', '', item.ocrText));
    body.append(details);
  }

  const actions = make('div', 'admin-actions');
  for (const action of STATUS_ACTIONS[item.status] || []) {
    if (action === 'approve') actions.append(actionButton('通过', 'btn-accent', () => runAction('approve', item)));
    else if (action === 'reject') actions.append(actionButton('拒绝', 'btn-danger', () => runAction('reject', item)));
    else if (action === 'reclassify') actions.append(actionButton('重新识别', '', () => runAction('reclassify', item)));
    else if (action === 'delete') actions.append(actionButton('删除', 'btn-danger', () => runAction('delete', item)));
  }
  if (item.hasImage) {
    const preview = actionButton('查看大图', '', () => {
      const url = state.itemImageUrls.get(item.id);
      if (url) openLightbox(item, url);
    });
    actions.append(preview);
  }
  body.append(actions);

  card.append(top, imageWrap, body);
  return card;
}

function renderList(data) {
  revokeObjectUrls();
  elements.adminGrid.replaceChildren();
  state.page = data.page;
  state.totalPages = data.totalPages;
  updateTabs(data.counts || {});

  if (!data.items.length) {
    elements.adminEmpty.hidden = false;
    elements.adminStatus.hidden = true;
  } else {
    elements.adminEmpty.hidden = true;
    elements.adminStatus.hidden = true;
    const fragment = document.createDocumentFragment();
    for (const item of data.items) fragment.append(renderCard(item));
    elements.adminGrid.append(fragment);
  }

  elements.adminPrev.disabled = state.page <= 1;
  elements.adminNext.disabled = state.page >= state.totalPages;
  elements.adminPageLabel.textContent = `${state.page} / ${state.totalPages}`;
  elements.adminPagination.hidden = data.total === 0;
}

async function loadList() {
  if (!state.token) return;
  elements.adminStatus.hidden = false;
  elements.adminStatus.textContent = '正在读取审核队列……';
  elements.adminEmpty.hidden = true;
  elements.adminPagination.hidden = true;

  const params = new URLSearchParams({
    status: state.status,
    page: String(state.page),
    pageSize: '24',
  });
  if (state.q) params.set('q', state.q);

  try {
    const response = await apiFetch(`/api/admin/list?${params.toString()}`);
    if (response.status === 503) {
      const data = await readJson(response);
      state.token = '';
      sessionStorage.removeItem(TOKEN_KEY);
      elements.dashboard.hidden = true;
      elements.loginPanel.hidden = false;
      setLoginError(errorLabel(data.error));
      return;
    }
    if (!response.ok) {
      const data = await readJson(response);
      elements.adminStatus.hidden = false;
      elements.adminStatus.textContent = errorLabel(data.error);
      return;
    }
    const data = await response.json();
    elements.loginPanel.hidden = true;
    elements.dashboard.hidden = false;
    setLoginError('');
    renderList(data);
  } catch (error) {
    if (error?.message === 'UNAUTHORIZED') return;
    elements.adminStatus.hidden = false;
    elements.adminStatus.textContent = '加载失败，请检查网络后重试。';
  }
}

elements.loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const token = elements.tokenInput.value.trim();
  if (!token) {
    setLoginError('请输入管理员令牌。');
    return;
  }
  state.token = token;
  sessionStorage.setItem(TOKEN_KEY, token);
  state.status = 'pending';
  state.page = 1;
  state.q = '';
  elements.searchInput.value = '';
  await loadList();
  if (!state.token) return;
  elements.tokenInput.value = '';
});

elements.logout.addEventListener('click', () => expireSession('已退出管理后台。'));

elements.refreshList.addEventListener('click', () => {
  showMessage('');
  loadList();
});

elements.tabs.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-status]');
  if (!button) return;
  state.status = button.dataset.status || '';
  state.page = 1;
  showMessage('');
  loadList();
});

elements.searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  state.q = elements.searchInput.value.trim();
  state.page = 1;
  showMessage('');
  loadList();
});

elements.adminPrev.addEventListener('click', () => {
  if (state.page > 1) {
    state.page -= 1;
    loadList();
  }
});

elements.adminNext.addEventListener('click', () => {
  if (state.page < state.totalPages) {
    state.page += 1;
    loadList();
  }
});

elements.ingestForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const url = elements.ingestInput.value.trim();
  if (!url) return;
  const submit = elements.ingestForm.querySelector('button[type="submit"]');
  submit.disabled = true;
  showMessage('正在下载图片并交给视觉模型识别……');
  try {
    const response = await apiFetch('/api/admin/ingest', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
    const data = await readJson(response);
    if (!response.ok) {
      showMessage(errorLabel(data.error), 'error');
      return;
    }
    const labels = {
      approved: '识别通过，已直接入库',
      pending: '已保存，等待人工审核',
      rejected: '判定不相关，未保存图片',
      duplicate: '这张图之前已经收录过',
    };
    showMessage(labels[data.status] || `投稿完成（${data.status}）`, 'success');
    elements.ingestInput.value = '';
    await loadList();
  } catch (error) {
    if (error?.message === 'UNAUTHORIZED') return;
    showMessage('投稿失败，请稍后重试。', 'error');
  } finally {
    submit.disabled = false;
  }
});

elements.refreshQr.addEventListener('click', async () => {
  elements.refreshQr.disabled = true;
  showMessage('正在生成并缓存图库二维码……');
  try {
    const response = await apiFetch('/api/admin/refresh-qr', { method: 'POST', body: '{}' });
    const data = await readJson(response);
    if (!response.ok) {
      showMessage(errorLabel(data.error), 'error');
      return;
    }
    showMessage(`二维码已生成并缓存（${data.bytes} 字节）。`, 'success');
  } catch (error) {
    if (error?.message === 'UNAUTHORIZED') return;
    showMessage('二维码生成失败，请稍后重试。', 'error');
  } finally {
    elements.refreshQr.disabled = false;
  }
});

elements.lightboxClose.addEventListener('click', () => elements.lightbox.close());
elements.lightbox.addEventListener('click', (event) => {
  if (event.target === elements.lightbox) elements.lightbox.close();
});
elements.lightbox.addEventListener('close', () => {
  elements.lightboxImage.removeAttribute('src');
});

window.addEventListener('beforeunload', revokeObjectUrls);

const savedToken = sessionStorage.getItem(TOKEN_KEY);
if (savedToken) {
  state.token = savedToken;
  loadList();
} else {
  elements.tokenInput.focus();
}
