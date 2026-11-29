'use strict';

async function copyURLToClipboard(value,container){
 let copied=false;
 try{if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(value);copied=true;}}catch{}
 // 社内HTTPでもコピーできるようにする。
 if(!copied){const focused=document.activeElement,input=el('textarea');input.value=value;input.style.cssText='position:fixed;left:-9999px;top:0';container.append(input);input.select();try{copied=document.execCommand('copy');}catch{}input.remove();focused?.focus({preventScroll:true});}
 return copied;
}
async function copySearchURL(){
 const url=currentSearchURL();
 url.searchParams.delete('detail');
 const value=url.href;
 if(await copyURLToClipboard(value,document.body)){$('shareMessage').textContent='検索URLをコピーしました。';return;}
 $('shareURL').value=value;$('shareDialog').showModal();$('shareURL').focus();$('shareURL').select();
}

function detailVariant(summary){
 let hash=14695981039346656037n;
 for(const character of summary)hash=BigInt.asUintN(64,(hash^BigInt(character.codePointAt(0)))*1099511628211n);
 return hash.toString(16);
}
const $ = id => document.getElementById(id);
const state = {
  rows: [], detailRows: new Map(),
  loaded: false, busy: false, detail: null, admin: {address: '', issue: ''}
};
const categoryLabel = value => value || '（未設定）';
const majorCategoryLabel = value => value === 'Microsoft 365' ? 'M365' : categoryLabel(value);
const compareJa = (a, b) => a.localeCompare(b, 'ja');
const facets = [
  {parent: 'category', child: 'middle', rootId: 'categoryFacets', clearId: 'clearCategory'},
  {parent: 'source', child: 'type', rootId: 'sourceFacets', clearId: 'clearSource'}
].map(facet => ({...facet, groups: new Map(), chosen: new Map()}));
const sortHeadings = [...document.querySelectorAll('button[data-sort]')];
const sortKeys = new Set(sortHeadings.map(button => button.dataset.sort));
const ratingChoices = ['', '1', '2', '3'];
const ratingFilters = new Set();
const ratingQueryValue = value => value || '-';
const ratingStars = value => '★'.repeat(Math.max(0, ratingChoices.indexOf(value))) || '－';
const ratingDescription = value => 'おすすめ度 ' + (value || '未入力');
const categoryColors = new Map();
const categoryColor = value => categoryColors.get(value) || 'neutral';
const typeColors = new Map([['動画', 'video'], ['Webページ', 'web'], ['資料', 'document']]);
const typeColor = value => typeColors.get(value) || 'neutral';
const filterParams = ['q', 'sort', 'rating', 'kind', ...facets.flatMap(({parent, child}) => [parent, child])];
// 1行のチェックとお気に入りを別々に保存し、別タブからの更新も取り込む。
const markPrefix = 'URL記録台帳:marks:v1:' + location.pathname + ':';
const checkedRows = new Set();
const favoriteRows = new Set();

function storageFlag(set, key, enabled) {
  if (enabled) set.add(key);
  else set.delete(key);
}

function writeMark(set, field, key, enabled) {
  storageFlag(set, key, enabled);
  try {
    const address = markPrefix + field + key;
    if (enabled) window.localStorage.setItem(address, '1');
    else window.localStorage.removeItem(address);
  } catch {}
}

function readMarks(rows) {
  try {
    const storage = window.localStorage;
    for (const row of rows) {
      storageFlag(checkedRows, row.markKey, storage.getItem(markPrefix + 'check:' + row.markKey) === '1');
      storageFlag(favoriteRows, row.markKey, storage.getItem(markPrefix + 'favorite:' + row.markKey) === '1');
    }
  } catch {}
}

function el(tag, css, text) {
  const node = document.createElement(tag);
  if (css) node.className = css;
  if (text !== undefined) node.textContent = text;
  return node;
}

function searchTerms() {
  return ledgerSearch.terms($('query').value);
}

function analyzeRow(row, terms) {
  const label = majorCategoryLabel(row.category);
  if (!row.category || label === row.category) return ledgerSearch.analyze(row, terms);

  // 台帳の分類名も検索対象にし、ハイライト位置は表示名に合わせる。
  const matches = ledgerSearch.analyze({...row, category: label + ' ' + row.category}, terms);
  if (matches?.category) {
    const visibleRanges = matches.category.filter(([, end]) => end <= label.length);
    matches.category = visibleRanges.length ? visibleRanges : [[0, label.length]];
  }
  return matches;
}

function cleanSearchURL() {
  const url = new URL(location.href);
  for (const key of filterParams) url.searchParams.delete(key);
  return url;
}

function currentSearchURL() {
  const url = cleanSearchURL();
  if ($('query').value) url.searchParams.set('q', $('query').value);
  for (const facet of facets) {
    for (const [parent, children] of facet.chosen) {
      url.searchParams.append(facet.parent, parent);
      for (const child of children) url.searchParams.append(facet.child, JSON.stringify([parent, child]));
    }
  }
  for (const rating of ratingFilters) url.searchParams.append('rating', ratingQueryValue(rating));
  if ($('typeFilter').value) url.searchParams.set('kind', $('typeFilter').value);
  if ($('sort').value !== 'original') url.searchParams.set('sort', $('sort').value);
  return url;
}

function updateLocation(url) {
  if (url.href === location.href) return;
  try { history.replaceState(history.state, '', url.href); } catch {}
}

function restoreSearchURL() {
  const params = new URL(location.href).searchParams;
  $('query').value = params.get('q') || '';
  restoreTypeFilter(params.get('kind'));
  const sort = params.get('sort') || '';
  $('sort').value = sortKeys.has(sort.replace(/^-/, '')) ? sort : 'original';
  ratingFilters.clear();
  for (const rating of ratingChoices) {
    if (params.getAll('rating').includes(ratingQueryValue(rating))) ratingFilters.add(rating);
  }
  for (const facet of facets) {
    facet.chosen = new Map(params.getAll(facet.parent).map(value => [value, new Set()]));
    for (const value of params.getAll(facet.child)) {
      try {
        const pair = JSON.parse(value);
        if (Array.isArray(pair) && pair.length === 2 && typeof pair[1] === 'string') facet.chosen.get(pair[0])?.add(pair[1]);
      } catch {}
    }
  }
  if (state.loaded) pruneFilters();
}

function restoreTypeFilter(kind) {
  const select = $('typeFilter');
  select.value = kind || '';
  if (select.selectedIndex < 0) select.value = '';
  select.dataset.valueColor = typeColor(select.value);
}

function populateTypeFilter(rows) {
  const types = new Set(typeColors.keys());
  for (const row of rows) {
    if (row.type) types.add(row.type);
  }
  const canAlignCounts = CSS.supports('appearance', 'base-select') && CSS.supports('selector(::picker(select))');
  const options = ['', ...types].map(type => {
    const label = type || 'すべて';
    const option = el('option');
    option.value = type;
    if (type) option.dataset.valueColor = typeColor(type);
    if (canAlignCounts) option.append(el('span', 'type-option-label', label), el('span', 'type-option-count'));
    else option.textContent = label;
    return option;
  });
  $('typeFilter').replaceChildren(...options);
  restoreTypeFilter(new URL(location.href).searchParams.get('kind'));
}

function updateTypeCounts(select, matches) {
  const counts = new Map();
  for (const {row} of matches) {
    counts.set(row.type, (counts.get(row.type) ?? 0) + 1);
  }
  for (const option of select.options) {
    const type = option.value;
    const count = type ? (counts.get(type) ?? 0) : matches.length;
    const countLabel = '（' + count + '件）';
    const target = option.lastElementChild || option;
    const text = target === option ? (type || 'すべて') + countLabel : countLabel;
    if (target.textContent !== text) target.textContent = text;
  }
}

function pruneFilters() {
  for (const {chosen, groups} of facets) {
    for (const [parent, children] of chosen) {
      const group = groups.get(parent);
      if (!group) {
        chosen.delete(parent);
        continue;
      }
      for (const child of children) {
        if (!group.has(child)) children.delete(child);
      }
    }
  }
}

function toggleParent({chosen}, parent, multiple) {
  const selected = chosen.get(parent);
  const remove = selected && (multiple || (chosen.size === 1 && !selected.size));
  if (!multiple) chosen.clear();
  if (remove) chosen.delete(parent);
  else chosen.set(parent, new Set());
  render();
}

function toggleChild({chosen}, parent, child, multiple) {
  const selected = chosen.get(parent);
  if (!selected) return;
  const remove = selected.has(child) && (multiple || (chosen.size === 1 && selected.size === 1));
  if (!multiple) {
    chosen.clear();
    selected.clear();
    chosen.set(parent, selected);
  }
  if (remove) selected.delete(child);
  else selected.add(child);
  render();
}

function matchesFacet(row, facet) {
  if (!facet.chosen.size) return true;
  const children = facet.chosen.get(row[facet.parent] || '');
  return Boolean(children && (!children.size || children.has(row[facet.child] || '')));
}

function matchesSelection(row) {
  return matchesRating(row) && facets.every(facet => matchesFacet(row, facet));
}

function matchesRating(row) {
  return !ratingFilters.size || ratingFilters.has(row.rating || '');
}

function toggleRating(rating, multiple) {
  const remove = ratingFilters.has(rating) && (multiple || ratingFilters.size === 1);
  if (!multiple) ratingFilters.clear();
  if (remove) ratingFilters.delete(rating);
  else ratingFilters.add(rating);
  render();
}

function facetButton(value, count, selected, action, countSuffix = '') {
  const button = el('button', 'facetbutton');
  button.type = 'button';
  button.setAttribute('aria-pressed', String(selected));
  const tick = el('span', 'tick', selected ? '✓' : '');
  tick.setAttribute('aria-hidden', 'true');
  button.append(tick, el('span', 'facetname', categoryLabel(value)), el('span', 'n', String(count) + countSuffix));
  button.addEventListener('click', action);
  return button;
}

function renderFacet(facet, matches, chips) {
  const root = $(facet.rootId);
  const focusedId = root.contains(document.activeElement) ? document.activeElement.id : '';
  const counts = new Map();
  for (const {row} of matches) {
    const parent = row[facet.parent] || '';
    const child = row[facet.child] || '';
    if (!counts.has(parent)) counts.set(parent, {total: 0, children: new Map()});
    const count = counts.get(parent);
    count.total++;
    count.children.set(child, (count.children.get(child) || 0) + 1);
  }
  const fragment = document.createDocumentFragment();
  for (const [index, [parentValue, children]] of [...facet.groups].entries()) {
    const selected = facet.chosen.get(parentValue);
    const count = counts.get(parentValue);
    const isMajorCategory = facet.parent === 'category';
    const parentLabel = isMajorCategory ? majorCategoryLabel(parentValue) : categoryLabel(parentValue);
    const parent = facetButton(parentLabel, count?.total ?? 0, Boolean(selected), event => toggleParent(facet, parentValue, event.ctrlKey));
    const parentColor = isMajorCategory ? categoryColor(parentValue) : '';
    if (parentColor) parent.dataset.valueColor = parentColor;
    parent.id = facet.parent + '-' + index;
    parent.setAttribute('aria-expanded', String(Boolean(selected)));
    const childList = el('div', 'child-facets');
    childList.id = parent.id + '-children';
    childList.hidden = !selected;
    parent.setAttribute('aria-controls', childList.id);
    const arrow = el('span', 'facet-arrow', selected ? '▾' : '▸');
    arrow.setAttribute('aria-hidden', 'true');
    parent.append(arrow);
    if (selected) {
      chips.append(filterChip(parentLabel, () => toggleParent(facet, parentValue, true), parent.id, parentColor));
      for (const [childIndex, childValue] of [...children].entries()) {
        const child = facetButton(childValue, count?.children.get(childValue) ?? 0, selected.has(childValue),
          event => toggleChild(facet, parentValue, childValue, event.ctrlKey));
        const color = facet.child === 'type' ? typeColor(childValue) : '';
        if (color) child.dataset.valueColor = color;
        child.id = parent.id + '-' + facet.child + '-' + childIndex;
        childList.append(child);
        if (selected.has(childValue)) {
          chips.append(filterChip(parentLabel + ' ／ ' + categoryLabel(childValue),
            () => toggleChild(facet, parentValue, childValue, true), child.id, color));
        }
      }
    }
    fragment.append(parent, childList);
  }
  root.replaceChildren(fragment);
  $(facet.clearId).disabled = !facet.chosen.size;
  if (focusedId) $(focusedId)?.focus({preventScroll: true});
}

function renderRatings(matches, chips) {
  const root = $('ratingFacets');
  const focusedId = root.contains(document.activeElement) ? document.activeElement.id : '';
  const counts = new Map();
  for (const {row} of matches) {
    if (!facets.every(facet => matchesFacet(row, facet))) continue;
    const rating = row.rating || '';
    counts.set(rating, (counts.get(rating) || 0) + 1);
  }
  const buttons = ratingChoices.map((rating, index) => {
    const selected = ratingFilters.has(rating);
    const label = ratingStars(rating);
    const count = counts.get(rating) || 0;
    const button = facetButton(label, count, selected,
      event => toggleRating(rating, event.ctrlKey), '件');
    button.id = 'rating-' + index;
    button.title = ratingDescription(rating);
    button.setAttribute('aria-label', button.title + '、' + count + '件');
    if (selected) chips.append(filterChip('おすすめ度 ' + label, () => toggleRating(rating, true), button.id, 'neutral'));
    return button;
  });
  root.replaceChildren(...buttons);
  $('clearRating').disabled = !ratingFilters.size;
  if (focusedId) $(focusedId)?.focus({preventScroll: true});
}

function filterChip(label, action, focusId, color = '') {
  const chip = el('button', 'chip', label + ' ×');
  chip.type = 'button';
  if (color) chip.dataset.valueColor = color;
  chip.setAttribute('aria-label', label + 'の絞り込みを解除');
  chip.addEventListener('click', () => {
    action();
    const control = $(focusId);
    if ($('filters').open || $('top').contains(control)) control?.focus({preventScroll: true});
    else $('filters').querySelector('summary').focus({preventScroll: true});
  });
  return chip;
}

function resultText(node, row, key, matches, fallback = '') {
  const text = key === 'category' ? majorCategoryLabel(row.category) : row[key] || fallback;
  ledgerSearch.highlight(node, text, matches?.[key]);
  return node;
}

function ratingIndicator(value) {
  const indicator = el('span', 'rating-stars', ratingStars(value));
  indicator.title = ratingDescription(value);
  indicator.setAttribute('role', 'img');
  indicator.setAttribute('aria-label', indicator.title);
  return indicator;
}

function commentExcerpt(node, row, matches) {
  const ranges = matches.comment || [];
  const first = ranges[0];
  if (!first || first[0] < 75) return resultText(node, row, 'comment', matches);
  const offset = Math.max(0, first[0] - 22);
  const excerpt = '…' + row.comment.slice(offset);
  const adjusted = ranges.map(([start, end]) => [start - offset + 1, end - offset + 1]);
  ledgerSearch.highlight(node, excerpt, adjusted);
  return node;
}

function resultRow(row, matches) {
  const tr = el('tr');
  if (checkedRows.has(row.markKey)) tr.className = 'checked-row';
  const checkCell = el('td', 'mark-cell');
  const check = el('input', 'row-check');
  check.type = 'checkbox';
  check.checked = checkedRows.has(row.markKey);
  check.setAttribute('aria-label', row.title + 'をチェック');
  check.title = 'チェック';
  check.addEventListener('change', () => {
    writeMark(checkedRows, 'check:', row.markKey, check.checked);
    tr.classList.toggle('checked-row', check.checked);
  });
  checkCell.append(check);
  const favoriteCell = el('td', 'mark-cell');
  const favorite = el('button', 'favorite-button');
  favorite.type = 'button';
  const showFavorite = active => {
    favorite.textContent = active ? '★' : '☆';
    favorite.setAttribute('aria-pressed', String(active));
    favorite.title = active ? 'お気に入りを解除' : 'お気に入りに追加';
    favorite.setAttribute('aria-label', row.title + '：' + favorite.title);
  };
  showFavorite(favoriteRows.has(row.markKey));
  favorite.addEventListener('click', () => {
    const active = !favoriteRows.has(row.markKey);
    writeMark(favoriteRows, 'favorite:', row.markKey, active);
    if ($('favoritesOnly').checked) {
      render();
      $('favoritesOnly').focus({preventScroll: true});
    } else showFavorite(active);
  });
  favoriteCell.append(favorite);
  const title = el('td', 'title-cell');
  const titleText = resultText(el(row.href ? 'a' : 'span', 'ledger-title'), row, 'title', matches);
  if (row.href) {
    titleText.href = row.href;
    titleText.target = '_blank';
    titleText.rel = 'noopener noreferrer';
    titleText.addEventListener('click', event => {
      if (event.detail > 1) event.preventDefault();
    });
  }
  title.append(titleText);
  const comment = el('td', 'comment-cell list-extra');
  comment.append(commentExcerpt(el('div', 'excerpt'), row, matches));
  const category = el('td', 'category-cell list-extra');
  const categoryText = resultText(el('span', 'ledger-value'), row, 'category', matches, '（未設定）');
  categoryText.dataset.valueColor = categoryColor(row.category);
  category.append(categoryText);
  const middle = resultText(el('td', 'middle-cell list-extra'), row, 'middle', matches, '（未設定）');
  const source = resultText(el('td', 'source-cell list-extra'), row, 'source', matches, '（未設定）');
  const type = el('td', 'type-cell list-extra');
  const typeLabel = resultText(el('span', 'ledger-value'), row, 'type', matches, '—');
  typeLabel.dataset.valueColor = typeColor(row.type);
  type.append(typeLabel);
  const rating = el('td', 'rating-cell list-extra');
  rating.append(ratingIndicator(row.rating));
  const operations = el('td', 'action-cell');
  const actions = el('div', 'row-actions');
  const open = el('a', 'searchlink', '開く ↗');
  if (row.href) {
    open.href = row.href;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    open.setAttribute('aria-label', row.title + 'を別タブで開く');
    actions.append(open);
  } else {
    actions.append(el('span', 'link-unavailable', row.url ? '対象外' : 'URLなし'));
  }
  const details = el('button', 'detailbtn', '詳細');
  details.type = 'button';
  details.setAttribute('aria-label', row.title + 'の詳細');
  details.addEventListener('click', () => openDetail(row));
  actions.append(details);
  operations.append(actions);
  tr.append(checkCell, favoriteCell, title, comment, category, middle, source, type, rating, operations);
  tr.addEventListener('dblclick', event => {
    if (row.href && !event.target.closest('a, button, input')) open.click();
  });
  tr.addEventListener('contextmenu', event => {
    event.preventDefault();
    details.focus({preventScroll: true});
    openDetail(row);
  });
  return tr;
}

function sortResults(rows) {
  const value = $('sort').value;
  const key = value.replace(/^-/, '');
  const descending = value.startsWith('-');
  for (const button of sortHeadings) {
    const heading = button.parentElement;
    if (button.dataset.sort === key) heading.setAttribute('aria-sort', descending ? 'descending' : 'ascending');
    else heading.removeAttribute('aria-sort');
  }
  if (!sortKeys.has(key)) return;
  const sortLabel = key === 'category' ? majorCategoryLabel : value => value;
  rows.sort((a, b) => {
    const left = a.row[key];
    const right = b.row[key];
    if (!left || !right) return Number(!left) - Number(!right) || a.row.index - b.row.index;
    const order = compareJa(sortLabel(left), sortLabel(right));
    return (descending ? -order : order) || a.row.index - b.row.index;
  });
}

function render() {
  if (!state.loaded) return;
  const terms = searchTerms();
  const select = $('typeFilter');
  const type = select.value;
  select.dataset.valueColor = typeColor(type);
  const matches = [];
  for (const row of state.rows) {
    if ($('favoritesOnly').checked && !favoriteRows.has(row.markKey)) continue;
    const fields = analyzeRow(row, terms);
    if (fields) matches.push({row, fields});
  }
  const matchingSelections = matches.filter(({row}) => matchesSelection(row));
  updateTypeCounts(select, matchingSelections);
  const visible = type ? matchingSelections.filter(({row}) => row.type === type) : matchingSelections;
  const facetMatches = type ? matches.filter(({row}) => row.type === type) : matches;
  sortResults(visible);
  const chips = document.createDocumentFragment();
  if (type) {
    chips.append(filterChip('種別 ' + type, () => {
      restoreTypeFilter('');
      render();
    }, 'typeFilter', typeColor(type)));
  }
  for (const facet of facets) {
    const otherSelections = facets.filter(other => other !== facet);
    renderFacet(facet, facetMatches.filter(({row}) => matchesRating(row) && otherSelections.every(other => matchesFacet(row, other))), chips);
  }
  renderRatings(facetMatches, chips);
  $('selected').replaceChildren(chips);
  const rows = document.createDocumentFragment();
  for (const {row, fields} of visible) rows.append(resultRow(row, fields));
  $('results').replaceChildren(rows);
  $('count').replaceChildren(el('strong', '', String(visible.length)), document.createTextNode(' / ' + state.rows.length + ' 件'));
  $('empty').hidden = Boolean(visible.length);
  $('clearQuery').hidden = !$('query').value;
  updateLocation(currentSearchURL());
  $('shareMessage').textContent = '';
}

function indexRows(rows) {
  for (const facet of facets) facet.groups.clear();
  categoryColors.clear();
  state.detailRows = new Map();
  const keys = new Map();
  for (const row of rows) {
    // 台帳での初出順に割り当て、画面の絞り込みや並べ替えで色を変えない。
    if (row.category && !categoryColors.has(row.category)) {
      const colorNumber = (categoryColors.size % 12) + 1;
      categoryColors.set(row.category, 'category-' + colorNumber);
    }
    for (const facet of facets) {
      const parent = row[facet.parent] || '';
      if (!facet.groups.has(parent)) facet.groups.set(parent, new Set());
      facet.groups.get(parent).add(row[facet.child] || '');
    }
    row.key = JSON.stringify([row.title, row.category, row.middle, row.type, row.url]);
    row.markKey = 'g' + detailVariant(JSON.stringify([row.title, row.category, row.middle, row.url]));
    if (!keys.has(row.key)) keys.set(row.key, new Set());
    keys.get(row.key).add(row.comment);
  }
  for (const facet of facets) {
    const label = facet.parent === 'category' ? majorCategoryLabel : value => value;
    facet.groups = new Map([...facet.groups].sort(([a], [b]) => compareJa(label(a), label(b)))
      .map(([parent, children]) => [parent, new Set([...children].sort(compareJa))]));
  }
  for (const row of rows) {
    const groupId = 'g' + detailVariant(row.key);
    row.token = keys.get(row.key).size > 1 ? groupId + '.' + detailVariant(row.comment) : groupId;
    if (!state.detailRows.has(row.token)) state.detailRows.set(row.token, row);
    else {
      const prior = state.detailRows.get(row.token);
      if (prior && (prior.key !== row.key || prior.comment !== row.comment)) state.detailRows.set(row.token, null);
    }
  }
}

function detailShareURL(row) {
  const url = cleanSearchURL();
  url.hash = '';
  url.searchParams.set('detail', row.token);
  return url.href;
}

function setDetailURL(row) {
  const url = new URL(location.href);
  if (row) url.searchParams.set('detail', row.token);
  else url.searchParams.delete('detail');
  updateLocation(url);
}

function mailDraft(address, subject, lines) {
  return 'mailto:' + encodeURIComponent(address).replace('%40', '@')
    + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(lines.join('\r\n'));
}

function emailLink(row, reason) {
  const subject = '【URL記録台帳】' + reason + ' ／ ' + [...row.title.replace(/\s+/gu, ' ')].slice(0, 100).join('');
  return mailDraft(state.admin.address, subject, [
    'URL記録台帳の下記項目について、' + reason + 'の件で連絡します。',
    '',
    'タイトル：' + row.title,
    '大分類：' + majorCategoryLabel(row.category),
    '中分類：' + categoryLabel(row.middle),
    '種別：' + categoryLabel(row.type),
    'ソース元：' + categoryLabel(row.source),
    'URL：' + (row.url || '（未登録）'),
    '台帳の詳細：' + detailShareURL(row),
    '',
    '補足：',
    '',
    '以上、よろしくお願いします。'
  ]);
}

function showContactDraft(href) {
  const mail = new URL(href);
  $('contactTo').value = decodeURIComponent(mail.pathname);
  $('contactSubject').value = mail.searchParams.get('subject') || '';
  $('contactBody').value = mail.searchParams.get('body') || '';
  $('openContactDraft').href = href;
  $('contactCopyStatus').textContent = '';
  $('contactDraft').hidden = false;
}

function introductionLink(row) {
  const title = [...row.title.replace(/\s+/gu, ' ')].slice(0, 100).join('');
  return mailDraft('', '【紹介】' + title, [
    'お世話になっております。生産技術室　技術管理チーム　後藤　健吾です。',
    '',
    '以下の情報をご紹介します。',
    '',
    'タイトル：' + row.title,
    'ソース元：' + categoryLabel(row.source),
    'URL：' + (row.href || row.url || '（未登録）'),
    '',
    '以上、よろしくお願いします。'
  ]);
}

function openDetail(row) {
  const dialog = $('detail');
  state.detail = row;
  const matches = analyzeRow(row, searchTerms());
  for (const [id, key, fallback] of [
    ['detailTitle', 'title', ''], ['detailCategory', 'category', '（未設定）'],
    ['detailMiddle', 'middle', '（未設定）'], ['detailType', 'type', '（未設定）'],
    ['detailSource', 'source', '（未設定）'],
    ['detailComment', 'comment', '（未入力）'], ['detailURL', 'url', '（未登録）']
  ]) resultText($(id), row, key, matches, fallback);
  $('detailRating').replaceChildren(ratingIndicator(row.rating));
  $('emailIntro').href = introductionLink(row);
  const open = $('detailLink');
  open.hidden = !row.href;
  if (row.href) open.href = row.href;
  else open.removeAttribute('href');
  $('detailLinkState').hidden = Boolean(row.href);
  $('detailLinkState').textContent = row.url ? 'HTTP／HTTPSのURLを開けます。' : 'URLが登録されていません。';
  $('detailManualURL').hidden = true;
  $('detailCopyMessage').textContent = '';
  $('contactAdmin').hidden = !state.admin.address;
  $('contactAdmin').setAttribute('aria-expanded', 'false');
  $('contactOptions').hidden = true;
  $('contactDraft').hidden = true;
  $('contactIssue').hidden = true;
  $('contactIssue').textContent = state.admin.issue;
  for (const link of $('contactOptions').querySelectorAll('[data-reason]')) {
    link.href = emailLink(row, link.dataset.reason);
  }
  if (!dialog.open) dialog.showModal();
  dialog.querySelector('.dialogbody').scrollTop = 0;
  setDetailURL(row);
}

function findPriorVideoDetail(token) {
  const match = /^(g[0-9a-f]+)(?:\.([0-9a-f]+))?$/.exec(token);
  if (!match) return null;
  const priorTypes = ['操作解説', '機能解説', '活用事例', '比較', '更新情報'];
  const candidates = state.rows.filter(row => row.type === '動画' &&
    (!match[2] || match[2] === detailVariant(row.comment)) &&
    priorTypes.some(type => 'g' + detailVariant(JSON.stringify([row.title, row.category, row.middle, type, row.url])) === match[1]));
  return candidates.length === 1 ? candidates[0] : null;
}

function restoreDetailURL() {
  const dialog = $('detail');
  const token = new URL(location.href).searchParams.get('detail');
  if (!token) {
    if (dialog.open) dialog.close();
    return;
  }
  const row = state.detailRows.get(token) || findPriorVideoDetail(token);
  if (row) openDetail(row);
  else {
    if (dialog.open) dialog.close();
    setDetailURL(null);
    $('shareMessage').textContent = '指定された項目が見つかりません。最新の台帳から探してください。';
  }
}

async function copyDetailURL() {
  const row = state.detail;
  if (!row) return;
  const url = detailShareURL(row);
  const copied = await copyURLToClipboard(url, $('detail'));
  if (!$('detail').open || state.detail !== row) return;
  const input = $('detailManualURL');
  input.hidden = copied;
  $('detailCopyMessage').textContent = copied ? '詳細URLをコピーしました。' : '下のURLをコピーしてください。';
  if (!copied) {
    input.value = url;
    input.focus();
    input.select();
  }
}

function controls(disabled) {
  for (const id of ['query', 'reset', 'sort', 'copySearchURL', 'favoritesOnly', 'typeFilter']) $(id).disabled = disabled;
  for (const button of sortHeadings) button.disabled = disabled;
}

async function load() {
  if (state.busy) return;
  state.busy = true;
  state.loaded = false;
  controls(true);
  const status = $('status');
  status.hidden = false;
  status.className = 'status';
  status.textContent = 'Googleスプレッドシート読込中…';
  for (const id of ['results', 'selected', 'shareMessage', 'ratingFacets']) $(id).replaceChildren();
  $('empty').hidden = true;
  $('clearRating').disabled = true;
  for (const facet of facets) {
    $(facet.rootId).replaceChildren();
    $(facet.clearId).disabled = true;
  }
  $('clearQuery').hidden = true;
  $('count').textContent = '読込中';
  try {
    if (!/^https?:$/.test(location.protocol)) throw Error('GitHub PagesなどのWebページとして開いてください。');
    const data = await loadGoogleSheets();
    state.rows = data.rows;
    state.admin = data.admin;
    populateTypeFilter(state.rows);
    ledgerSearch.resetCache();
    indexRows(state.rows);
    readMarks(state.rows);
    pruneFilters();
    state.loaded = true;
    status.hidden = true;
    render();
    restoreDetailURL();
  } catch (error) {
    status.className = 'status error';
    const message = error.name === 'AbortError' ? 'データ取得が30秒でタイムアウトしました。' : error.message;
    status.replaceChildren(el('b', '', 'Googleスプレッドシートを読み込めませんでした。'), document.createTextNode(message));
    $('count').textContent = '読込失敗';
  } finally {
    state.busy = false;
    controls(!state.loaded);
  }
}

async function loadReadings() {
  if (!/^https?:$/.test(location.protocol)) return;
  $('searchMessage').textContent = '読み辞書を準備中…';
  $('retryDictionary').hidden = true;
  try {
    await ledgerSearch.loadDictionary();
    $('searchMessage').textContent = '';
    if (state.loaded && searchTerms().some(term => /\p{Script=Hiragana}/u.test(term))) {
      render();
      if (state.detail && $('detail').open) openDetail(state.detail);
    }
  } catch {
    $('searchMessage').textContent = '読み辞書を取得できません。元の表記で検索できます。';
    $('retryDictionary').hidden = false;
  }
}

$('query').addEventListener('input', render);
$('query').addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.isComposing) {
    event.preventDefault();
    $('query').value = '';
    render();
  }
});
$('clearQuery').addEventListener('click', () => {
  $('query').value = '';
  $('query').focus();
  render();
});
$('reset').addEventListener('click', () => {
  $('query').value = '';
  restoreTypeFilter('');
  for (const facet of facets) facet.chosen.clear();
  ratingFilters.clear();
  $('favoritesOnly').checked = false;
  render();
});
$('typeFilter').addEventListener('change', render);
$('favoritesOnly').addEventListener('change', render);
$('clearRating').addEventListener('click', () => {
  ratingFilters.clear();
  render();
  $('rating-0')?.focus({preventScroll: true});
});
for (const facet of facets) {
  $(facet.clearId).addEventListener('click', () => {
    facet.chosen.clear();
    render();
    $('filters').querySelector('summary').focus();
  });
}
for (const button of sortHeadings) {
  const key = button.dataset.sort;
  for (const [value, label] of [[key, '昇順'], ['-' + key, '降順']]) {
    const option = el('option', '', button.textContent.trim() + ' ' + label);
    option.value = value;
    $('sort').append(option);
  }
  button.addEventListener('click', () => {
    $('sort').value = $('sort').value === key ? '-' + key : key;
    render();
  });
}
$('sort').addEventListener('change', render);
$('retryDictionary').addEventListener('click', loadReadings);
$('copySearchURL').addEventListener('click', copySearchURL);
$('copyDetailURL').addEventListener('click', copyDetailURL);
$('contactAdmin').addEventListener('click', () => {
  const button = $('contactAdmin');
  const options = $('contactOptions');
  options.hidden = !options.hidden;
  button.setAttribute('aria-expanded', String(!options.hidden));
  $('contactIssue').hidden = options.hidden || !state.admin.issue;
  if (options.hidden) $('contactDraft').hidden = true;
  if (!options.hidden) options.querySelector('a').focus();
});
for (const link of $('contactOptions').querySelectorAll('[data-reason]')) {
  link.addEventListener('click', () => showContactDraft(link.href));
}
for (const button of $('contactDraft').querySelectorAll('[data-copy-contact]')) {
  button.addEventListener('click', async () => {
    const field = $(button.dataset.copyContact);
    const copied = await copyURLToClipboard(field.value, $('detail'));
    if (copied) {
      $('contactCopyStatus').textContent = 'コピーしました。';
    } else {
      field.focus();
      field.select();
      $('contactCopyStatus').textContent = '選択した内容を Ctrl + C でコピーしてください。';
    }
  });
}
for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => $(button.dataset.close).close());
}
$('detail').addEventListener('close', () => {
  if ($('detail').open) return;
  state.detail = null;
  setDetailURL(null);
});
function isOutsideDetail(point) {
  const box = $('detail').getBoundingClientRect();
  return point.clientX < box.left || point.clientX >= box.right ||
    point.clientY < box.top || point.clientY >= box.bottom;
}

function isDetailBackdrop(event) {
  return event.target === $('detail') && isOutsideDetail(event);
}
let pointerOnBackdrop = false;
$('detail').addEventListener('pointerdown', event => { pointerOnBackdrop = isDetailBackdrop(event); });
$('detail').addEventListener('click', event => {
  if (pointerOnBackdrop && isDetailBackdrop(event)) $('detail').close();
  pointerOnBackdrop = false;
});
// タップは click の送出や、背景タップのイベント対象に依存せずに判定する。
let backdropTouch = null;
function movedFromStart(touch, start) {
  return Math.hypot(touch.clientX - start.clientX, touch.clientY - start.clientY) > 10;
}
document.addEventListener('touchstart', event => {
  const touch = event.touches[0];
  backdropTouch = $('detail').open && event.touches.length === 1 && isOutsideDetail(touch)
    ? touch : null;
}, {capture: true, passive: true});
document.addEventListener('touchmove', event => {
  if (backdropTouch && movedFromStart(event.touches[0], backdropTouch)) backdropTouch = null;
}, {capture: true, passive: true});
document.addEventListener('touchcancel', () => { backdropTouch = null; }, {capture: true, passive: true});
document.addEventListener('touchend', event => {
  const start = backdropTouch;
  backdropTouch = null;
  if (!$('detail').open || !start || event.touches.length) return;
  const end = Array.from(event.changedTouches).find(touch => touch.identifier === start.identifier);
  if (!end || movedFromStart(end, start) || !isOutsideDetail(end)) return;
  if (event.cancelable) event.preventDefault();
  pointerOnBackdrop = false;
  $('detail').close();
}, {capture: true, passive: false});
window.addEventListener('popstate', () => {
  restoreSearchURL();
  if (state.loaded) {
    render();
    restoreDetailURL();
  }
});
window.addEventListener('storage', event => {
  if (!state.loaded || (event.key !== null && !event.key.startsWith(markPrefix))) return;
  readMarks(state.rows);
  render();
});
const mobile = matchMedia('(max-width:760px)');
const quickFilters = $('quickFilters');
const sortBox = $('sort').closest('.sortbox');
const headerControls = sortBox.parentElement;
const searchBar = quickFilters.parentElement;
function placeFilters() {
  $('filters').open = !mobile.matches;
  if (mobile.matches) {
    $('filterBody').prepend(sortBox, quickFilters);
  } else {
    headerControls.append(sortBox);
    searchBar.append(quickFilters);
  }
}
placeFilters();
mobile.addEventListener('change', placeFilters);
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--top-height', $('top').getBoundingClientRect().height + 'px');
}).observe($('top'));
restoreSearchURL();
load();
loadReadings();
