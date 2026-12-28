const state = {
  page: 1,
  q: '',
  totalPages: 1,
};

const elements = {
  grid: document.querySelector('#sticker-grid'),
  status: document.querySelector('#gallery-status'),
  total: document.querySelector('#total-count'),
  empty: document.querySelector('#empty-state'),
  emptyTitle: document.querySelector('#empty-title'),
  emptyText: document.querySelector('#empty-text'),
  pagination: document.querySelector('#pagination'),
  prev: document.querySelector('#prev-page'),
  next: document.querySelector('#next-page'),
  pageLabel: document.querySelector('#page-label'),
  searchForm: document.querySelector('#search-form'),
  searchInput: document.querySelector('#search-input'),
  clearSearch: document.querySelector('#clear-search'),
  lightbox: document.querySelector('#lightbox'),
  lightboxClose: document.querySelector('#lightbox-close'),
  lightboxImage: document.querySelector('#lightbox-image'),
  lightboxTags: document.querySelector('#lightbox-tags'),
  lightboxDescription: document.querySelector('#lightbox-description'),
};

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function addChips(container, tags) {
  container.replaceChildren();
  for (const tag of tags) {
    container.append(make('span', 'chip', tag));
  }
}

function openLightbox(item) {
  elements.lightboxImage.src = item.imageUrl;
  elements.lightboxImage.alt = `西八兔子表情包：${item.tags.join('、') || '未命名'}`;
  addChips(elements.lightboxTags, item.tags);
  elements.lightboxDescription.textContent = item.description || '没有额外描述。';
  if (typeof elements.lightbox.showModal === 'function') {
    elements.lightbox.showModal();
  } else {
    window.open(item.imageUrl, '_blank', 'noopener');
  }
}

function renderCard(item) {
  const card = make('button', 'sticker-card');
  card.type = 'button';
  card.setAttribute('aria-label', `查看表情包：${item.tags.join('、') || '未命名'}`);
  card.addEventListener('click', () => openLightbox(item));

  const imageWrap = make('div', 'sticker-image');
  const img = make('img');
  img.loading = 'lazy';
  img.decoding = 'async';
  img.src = item.imageUrl;
  img.alt = `西八兔子表情包：${item.tags.join('、') || '未命名'}`;
  if (item.width) img.width = item.width;
  if (item.height) img.height = item.height;
  img.addEventListener('error', () => {
    img.classList.add('broken');
    imageWrap.classList.add('is-broken');
  }, { once: true });
  imageWrap.append(img);

  const meta = make('div', 'sticker-meta');
  const chips = make('div', 'chips');
  addChips(chips, item.tags);
  meta.append(chips);
  if (item.description) meta.append(make('p', 'sticker-desc', item.description));
  card.append(imageWrap, meta);
  return card;
}

function updateUrl() {
  const url = new URL(window.location.href);
  if (state.q) url.searchParams.set('q', state.q);
  else url.searchParams.delete('q');
  if (state.page > 1) url.searchParams.set('page', String(state.page));
  else url.searchParams.delete('page');
  window.history.replaceState(null, '', url);
}

async function load() {
  elements.status.textContent = '正在翻找兔子……';
  elements.status.hidden = false;
  elements.empty.hidden = true;
  elements.pagination.hidden = true;

  const params = new URLSearchParams({
    page: String(state.page),
    pageSize: '24',
  });
  if (state.q) params.set('q', state.q);

  let data;
  try {
    const response = await fetch(`/api/gallery?${params.toString()}`, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    data = await response.json();
  } catch {
    elements.grid.replaceChildren();
    elements.total.textContent = '—';
    elements.status.textContent = '图库暂时打不开，请稍后再试。';
    elements.status.hidden = false;
    return;
  }

  state.page = data.page;
  state.totalPages = data.totalPages;
  elements.total.textContent = String(data.total ?? 0);
  elements.status.hidden = true;
  elements.grid.replaceChildren();

  if (!data.items.length) {
    elements.empty.hidden = false;
    elements.emptyTitle.textContent = state.q ? '没有找到匹配的兔子' : '一只西八兔子都没有';
    elements.emptyText.textContent = state.q
      ? '换个关键词试试，或者到管理后台投稿一张。'
      : '先去群里发几张西八兔子，或者到管理后台投稿一张。';
  } else {
    const fragment = document.createDocumentFragment();
    for (const item of data.items) fragment.append(renderCard(item));
    elements.grid.append(fragment);
  }

  elements.prev.disabled = state.page <= 1;
  elements.next.disabled = state.page >= state.totalPages;
  elements.pageLabel.textContent = `${state.page} / ${state.totalPages}`;
  elements.pagination.hidden = data.total === 0;
  elements.clearSearch.hidden = !state.q;
  elements.searchInput.value = state.q;
  updateUrl();
}

function applySearch() {
  const query = elements.searchInput.value.trim();
  state.q = query;
  state.page = 1;
  load();
}

elements.searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  applySearch();
});

elements.clearSearch.addEventListener('click', () => {
  elements.searchInput.value = '';
  applySearch();
});

elements.prev.addEventListener('click', () => {
  if (state.page > 1) {
    state.page -= 1;
    load();
  }
});

elements.next.addEventListener('click', () => {
  if (state.page < state.totalPages) {
    state.page += 1;
    load();
  }
});

elements.lightboxClose.addEventListener('click', () => elements.lightbox.close());
elements.lightbox.addEventListener('click', (event) => {
  if (event.target === elements.lightbox) elements.lightbox.close();
});
elements.lightbox.addEventListener('close', () => {
  elements.lightboxImage.removeAttribute('src');
});

const initial = new URLSearchParams(window.location.search);
state.q = (initial.get('q') || '').slice(0, 60);
state.page = Math.max(1, Number.parseInt(initial.get('page') || '1', 10) || 1);
elements.searchInput.value = state.q;
load();
